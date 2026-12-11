import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addressOf } from "./live-files.ts";
import { lockIsOn } from "./site-lock.ts";

// deploy.test.ts holds the rules of a deploy. These tests run the command
// for real. In place of Cloudflare there are two stand-ins: a program
// named pnpm that plays wrangler, and a small server that plays the site.
// Both read and write one file that holds the versions and who has the
// traffic. No test uses the network, and no test touches the built site.

const repo = join(import.meta.dirname, "..");
const command = join(import.meta.dirname, "deploy-site.ts");

// The command reads the lock from the site's real settings, as wrangler
// does. The stand-in for the site follows the same settings, the way
// Cloudflare would: while the lock is on, the version this command
// uploads asks every request for a password. So these tests hold in
// either state, and the day the site opens changes none of them.
const lockOn =
  lockIsOn(readFileSync(join(repo, "site", "wrangler.jsonc"), "utf8")) === true;
/** An address that gets past the lock, for the test of a leak. */
let leak = "";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const sumsFor = (files: Record<string, string>) =>
  Object.entries(files)
    .map(([path, text]) => `${hash(text)}  ${path}\n`)
    .join("");

const site: Record<string, string> = {
  "index.html": "<h1>Home</h1>\n",
  "short.html": "<h1>Short</h1>\n",
  "404.html": "<h1>Not here</h1>\n",
  "resume.txt": "A resume.\n",
  _headers: "/*\n  X-Content-Type-Options: nosniff\n",
};
const before = { ...site, "index.html": "<h1>Home, as it was</h1>\n" };

const WORKER = "example-site";
const HEADER = "cloudflare-workers-version-overrides";
const OLD = "11111111-1111-4111-8111-111111111111";
const NEW = "22222222-2222-4222-8222-222222222222";

// Made-up values. They stand for the three things that must never reach a
// public log: the token, the account's ID, and the account's address.
const TOKEN = "made-up-token-0123456789abcdefghij";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const PRIVATE = "jane.doe@example.com";

interface Share {
  id: string;
  percentage: number;
}
interface Call {
  args: string[];
  cwd: string;
  token: string | null;
  account: string | null;
  metrics: string | null;
  record: string | null;
}
interface State {
  versions: Record<string, Record<string, string>>;
  deployment: Share[];
  history: Share[][];
  calls: Call[];
}

// The stand-in for pnpm. The command runs "pnpm exec wrangler ...", so
// this plays wrangler. It writes down how it was called.
const fakePnpm = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const file = process.env.FAKE_STATE;
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
state.calls.push({
  args,
  cwd: process.cwd(),
  token: process.env.CLOUDFLARE_API_TOKEN ?? null,
  account: process.env.CLOUDFLARE_ACCOUNT_ID ?? null,
  metrics: process.env.WRANGLER_SEND_METRICS ?? null,
  record: process.env.WRANGLER_OUTPUT_FILE_PATH ?? null,
});
const done = (code) => {
  fs.writeFileSync(file, JSON.stringify(state));
  process.exit(code);
};
const filesIn = (folder, inside = "") =>
  fs.readdirSync(path.join(folder, inside), { withFileTypes: true }).flatMap((entry) => {
    const here = inside === "" ? entry.name : inside + "/" + entry.name;
    return entry.isDirectory() ? filesIn(folder, here) : [here];
  });
const [exec, tool, first, second, ...rest] = args;
if (exec !== "exec" || tool !== "wrangler") done(64);
if (first === "deployments" && second === "status") {
  // Wrangler prints warnings apart from its answer.
  console.error("▲ [WARNING] Something to know");
  console.log(JSON.stringify({
    versions: state.deployment.map((share) => ({ version_id: share.id, percentage: share.percentage })),
    author_email: ${JSON.stringify(PRIVATE)},
  }, null, 2));
  done(0);
}
if (first === "versions" && second === "upload") {
  const files = {};
  for (const name of filesIn(process.env.FAKE_DIST)) {
    files[name] = fs.readFileSync(path.join(process.env.FAKE_DIST, name), "utf8");
  }
  state.versions[${JSON.stringify(NEW)}] = files;
  fs.appendFileSync(
    process.env.WRANGLER_OUTPUT_FILE_PATH,
    JSON.stringify({ type: "wrangler-session", version: 1 }) + "\\n" +
      JSON.stringify({ type: "version-upload", version: 1, worker_name: ${JSON.stringify(WORKER)}, version_id: ${JSON.stringify(NEW)} }) + "\\n",
  );
  console.log("Uploaded ${WORKER} (1.00 sec)");
  // Both of these stand for a line that names the account's owner.
  console.log("Uploaded by ${PRIVATE}");
  console.error("Account: ${PRIVATE}'s Account");
  // Wrangler really prints the account's ID, in the address of a request.
  console.log("A request to /accounts/" + process.env.CLOUDFLARE_ACCOUNT_ID + "/workers was made.");
  console.error("Token: " + process.env.CLOUDFLARE_API_TOKEN);
  done(0);
}
if (first === "versions" && second === "deploy") {
  const shares = rest
    .filter((arg) => /^[0-9a-f-]{36}@/.test(arg))
    .map((arg) => ({ id: arg.split("@")[0], percentage: Number(arg.split("@")[1].replace("%", "")) }));
  state.deployment = shares;
  state.history.push(shares);
  console.log("Deployed ${WORKER} (0.50 sec)");
  done(0);
}
done(64);
`;

let root = "";
let server: Server | undefined;
let port = 0;
let stateFile = "";

const readState = (): State =>
  JSON.parse(readFileSync(stateFile, "utf8")) as State;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "deploy-site-test-"));
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "pnpm"), fakePnpm);
  chmodSync(join(root, "bin", "pnpm"), 0o755);

  // The stand-in for the site. It answers by the deployment in the file,
  // and by the header, the way deploy.test.ts describes.
  server = createServer((request, response) => {
    const state = readState();
    const address = new URL(request.url ?? "/", "http://site").pathname;
    const header = request.headers[HEADER]?.toString() ?? "";
    const named = /^([a-z0-9-]+)="([0-9a-f-]{36})"$/.exec(header);
    let id =
      state.deployment.find((share) => share.percentage === 100)?.id ?? OLD;
    if (
      named?.[1] === WORKER &&
      state.deployment.some((share) => share.id === named[2])
    ) {
      id = named[2] ?? id;
    }
    const files = state.versions[id] ?? {};
    if (lockOn && id === NEW && address !== leak) {
      response.writeHead(401);
      response.end("This site is not open yet.");
      return;
    }
    for (const [path, text] of Object.entries(files)) {
      if (addressOf(path) === address) {
        response.writeHead(200);
        response.end(text);
        return;
      }
    }
    response.writeHead(404);
    response.end(files["404.html"] ?? "");
  });
  await new Promise<void>((resolve) => {
    server?.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  port = typeof address === "object" && address ? address.port : 0;
});

afterAll(() => {
  server?.close();
  rmSync(root, { recursive: true, force: true });
});

/** A fresh Cloudflare, a folder to upload, and the package's list. */
function arrange(folder: Record<string, string> = site) {
  leak = "";
  const dir = mkdtempSync(join(root, "run-"));
  stateFile = join(dir, "state.json");
  const state: State = {
    versions: { [OLD]: before },
    deployment: [{ id: OLD, percentage: 100 }],
    history: [],
    calls: [],
  };
  writeFileSync(stateFile, JSON.stringify(state));
  const dist = join(dir, "dist");
  for (const [path, text] of Object.entries(folder)) {
    mkdirSync(dirname(join(dist, path)), { recursive: true });
    writeFileSync(join(dist, path), text);
  }
  const sums = join(dir, "SHA256SUMS");
  writeFileSync(sums, sumsFor(site));
  return { dir, dist, sums };
}

const origin = () => `http://127.0.0.1:${String(port)}`;

/** Runs the command, without holding up the server in this same process. */
function run(
  args: string[],
  more: Record<string, string | undefined> = {},
  dist = "",
) {
  const env: Record<string, string | undefined> = {
    PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
    HOME: root,
    FAKE_STATE: stateFile,
    FAKE_DIST: dist,
    CLOUDFLARE_API_TOKEN: TOKEN,
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    ...more,
  };
  return new Promise<{ status: number | null; out: string }>((resolve) => {
    const child = spawn(process.execPath, [command, ...args], {
      cwd: repo,
      env: Object.fromEntries(
        Object.entries(env).filter(([, value]) => value !== undefined),
      ),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.on("close", (status) => {
      resolve({ status, out });
    });
  });
}

const shares = (deployment: Share[]) =>
  deployment
    .map(
      (share) =>
        `${share.id === OLD ? "old" : "new"}@${String(share.percentage)}`,
    )
    .join(" ");

describe("the deploy command, run for real against stand-ins", () => {
  test("a folder that matches the package goes live", async () => {
    const { dist, sums } = arrange();
    const result = await run([sums, origin(), "--waits", "0,0"], {}, dist);
    expect(result.out).toContain(
      lockOn
        ? "The new version is live, and every address asks for the password."
        : "The new version is live, and every file matches the package.",
    );
    expect(result.status).toBe(0);
    expect(readState().history.map(shares)).toEqual([
      "old@100 new@0",
      "new@100",
    ]);
  });

  test("it runs wrangler through pnpm, in the site's folder, four times", async () => {
    const { dist, sums } = arrange();
    await run([sums, origin(), "--waits", "0,0"], {}, dist);
    const commit = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    const calls = readState().calls;
    expect(calls.map((call) => call.args)).toEqual([
      ["exec", "wrangler", "deployments", "status", "--json"],
      [
        "exec",
        "wrangler",
        "versions",
        "upload",
        "--message",
        `Commit ${commit}`,
      ],
      [
        "exec",
        "wrangler",
        "versions",
        "deploy",
        `${OLD}@100%`,
        `${NEW}@0%`,
        "--yes",
        "--message",
        `Commit ${commit}, with no traffic, for its check`,
      ],
      [
        "exec",
        "wrangler",
        "versions",
        "deploy",
        `${NEW}@100%`,
        "--yes",
        "--message",
        `Commit ${commit}`,
      ],
    ]);
    for (const call of calls) expect(call.cwd).toBe(join(repo, "site"));
  });

  test("wrangler gets the token and the account, is told to send no usage data, and is given a file to record in", async () => {
    const { dist, sums } = arrange();
    await run([sums, origin(), "--waits", "0,0"], {}, dist);
    const calls = readState().calls;
    expect(calls.length).toBe(4);
    for (const call of calls) {
      expect(call.token).toBe(TOKEN);
      expect(call.account).toBe(ACCOUNT);
      expect(call.metrics).toBe("false");
      expect(call.record).toMatch(/\S/);
    }
    // Each call records in a file of its own.
    expect(new Set(calls.map((call) => call.record)).size).toBe(4);
  });

  // Record 34. With the lock on, the command has no password, so it can't
  // read the files. It checks the lock in their place.
  test("it says which check it makes, by the lock in the site's settings", async () => {
    const { dist, sums } = arrange();
    const result = await run([sums, origin(), "--waits", "0,0"], {}, dist);
    const line =
      "The lock is on in site/wrangler.jsonc. So every address must ask for the password, and the files are not compared.";
    if (lockOn) expect(result.out).toContain(line);
    else expect(result.out).not.toContain(line);
  });

  test.runIf(lockOn)(
    "with the lock on, a new version that leaks one address never gets any traffic, and the command ends with 1",
    async () => {
      const { dist, sums } = arrange();
      leak = "/resume.txt";
      const result = await run([sums, origin(), "--waits", "0,0"], {}, dist);
      expect(result.status).toBe(1);
      expect(readState().history.map(shares)).toEqual([
        "old@100 new@0",
        "old@100",
      ]);
      expect(result.out).toContain(
        "  /resume.txt answered with the status 200 to a request with no password. It should be 401.",
      );
    },
  );

  // With the lock on, the files can't be read, so this runs once the site
  // is open. deploy.test.ts holds the same rule with the lock either way.
  test.skipIf(lockOn)(
    "a folder with one changed file never gets any traffic, and the command ends with 1",
    async () => {
      const { dist, sums } = arrange({
        ...site,
        "resume.txt": "Another resume.\n",
      });
      const result = await run([sums, origin(), "--waits", "0,0"], {}, dist);
      expect(result.status).toBe(1);
      expect(readState().history.map(shares)).toEqual([
        "old@100 new@0",
        "old@100",
      ]);
      expect(result.out).toContain(
        "The new version does not match the package. It gets no traffic.",
      );
    },
  );

  test("the log never holds the token, the account's ID, or the address, whichever way wrangler printed them", async () => {
    const { dist, sums } = arrange();
    const result = await run([sums, origin(), "--waits", "0,0"], {}, dist);
    expect(result.status).toBe(0);
    expect(result.out).not.toContain(TOKEN);
    expect(result.out).not.toContain(ACCOUNT);
    expect(result.out).not.toContain("jane");
    expect(result.out).not.toContain("example.com");
    // What wrangler printed is there, on both of its channels, with the
    // address taken out.
    expect(result.out).toContain("  wrangler | Uploaded by [an email address]");
    expect(result.out).toContain(
      "  wrangler | Account: [an email address]'s Account",
    );
    expect(result.out).toContain(
      "  wrangler | A request to /accounts/[the Cloudflare account ID]/workers was made.",
    );
    expect(result.out).toContain("  wrangler | Token: [the Cloudflare token]");
  });
});

describe("when the job holds no token yet", () => {
  const notSetUp =
    "This job holds no Cloudflare token yet, so nothing was deployed. Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID as secrets of the environment named production, and then run this job again.";

  test.each([
    ["no token", { CLOUDFLARE_API_TOKEN: undefined }],
    [
      "an empty token, which is what a missing secret gives",
      { CLOUDFLARE_API_TOKEN: "" },
    ],
    ["no account ID", { CLOUDFLARE_ACCOUNT_ID: undefined }],
    ["an empty account ID", { CLOUDFLARE_ACCOUNT_ID: "" }],
  ])(
    "%s: it ends with 2, says what to do, and runs nothing",
    async (_label, more) => {
      const { dist, sums } = arrange();
      const result = await run([sums, origin()], more, dist);
      expect(result).toEqual({ status: 2, out: `${notSetUp}\n` });
      expect(readState().calls).toEqual([]);
    },
  );
});

describe("when the command is not given what it needs", () => {
  const usage =
    "Give the list of hashes and the site, like: node tools/deploy-site.ts SHA256SUMS https://example.com [--waits 5,10,15,30,60]";

  test.each([
    ["nothing", () => []],
    ["the list alone", (sums: string) => [sums]],
    ["a list that is not there", () => ["/no/such/file", origin()]],
    [
      "an option it doesn't know",
      (sums: string) => [sums, origin(), "--force"],
    ],
    [
      "an option it doesn't know, with a value",
      (sums: string) => [sums, origin(), "--force", "5"],
    ],
    [
      "waits, and then one thing more",
      (sums: string) => [sums, origin(), "--waits", "5", "6"],
    ],
    ["waits with no value", (sums: string) => [sums, origin(), "--waits"]],
    [
      "waits that are not numbers",
      (sums: string) => [sums, origin(), "--waits", "soon"],
    ],
    [
      "a wait below zero",
      (sums: string) => [sums, origin(), "--waits", "5,-1"],
    ],
    [
      "a wait of more than ten minutes",
      (sums: string) => [sums, origin(), "--waits", "601"],
    ],
    [
      "more than ten waits",
      (sums: string) => [sums, origin(), "--waits", "1,1,1,1,1,1,1,1,1,1,1"],
    ],
  ])("%s: it ends with 2 and runs nothing", async (_label, args) => {
    const { dist, sums } = arrange();
    const result = await run(args(sums), {}, dist);
    expect(result).toEqual({ status: 2, out: `${usage}\n` });
    expect(readState().calls).toEqual([]);
  });

  test("a site with a path: it ends with 2 and runs nothing", async () => {
    const { dist, sums } = arrange();
    const result = await run([sums, `${origin()}/path`], {}, dist);
    expect(result.status).toBe(2);
    expect(readState().calls).toEqual([]);
  });
});

describe("when wrangler can't be run at all", () => {
  test("it ends with 1 and says so in plain words, with nothing changed", async () => {
    const { dist, sums } = arrange();
    // A folder of programs that holds git, which the command needs to
    // name the commit, and no pnpm.
    const onlyGit = mkdtempSync(join(root, "only-git-"));
    const git = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    symlinkSync(git, join(onlyGit, "git"));
    const result = await run([sums, origin()], { PATH: onlyGit }, dist);
    expect(result.status).toBe(1);
    expect(result.out).toContain("  wrangler | pnpm could not be started.");
    expect(result.out).toContain("Nothing was changed.");
    expect(readState().history).toEqual([]);
  });
});
