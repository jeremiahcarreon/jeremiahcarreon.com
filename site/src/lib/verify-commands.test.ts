import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addressOf } from "../../../tools/live-files.ts";
import { packFolder } from "../../../tools/package.ts";
import { describeChecks, type Check, type VerifyInput } from "./verify-info";

// These tests run each command from the verify page exactly as the page
// prints it, in a real shell, with the real jq, tar, cmp, grep, and
// ssh-keygen. Only the network is a stand-in: curl and gh answer from a
// made-up world that each test sets up. The package in that world is made
// by the repo's own packager, and the signed statement is signed with a
// key the test makes.
//
// So they show what a visitor would see when the site is as it should
// be, and what they would see when one thing is wrong.

const SITE = "https://jeremiahcarreon.com";
const REPO = "https://github.com/jeremiahcarreon/jeremiahcarreon.com";
const API = "https://api.github.com/repos/jeremiahcarreon/jeremiahcarreon.com";
const KEYS = "https://api.github.com/users/jeremiahcarreon/ssh_signing_keys";
const ASSETS = "https://release-assets.githubusercontent.com/made-up";
const SLUG = "jeremiahcarreon/jeremiahcarreon.com";
const PURPOSE = "jeremiahcarreon.com";

const commit = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const other = "1111111111111111111111111111111111111111";
const head = "88b8161b4f3abfcf40487807c2a582694fdc1190";
const older = "2222222222222222222222222222222222222222";
const number = 34;
const packageName = `jeremiahcarreon.com-${commit}.tar.gz`;

const top = join(import.meta.dirname, "../../..");
const headersFile = readFileSync(join(top, "site/public/_headers"), "utf8");

interface Answer {
  status: number;
  headers?: Record<string, string>;
  /** The body, in base64. */
  body?: string;
  /** What a caller that does not ask for HTML gets instead, in base64. */
  plain?: string;
  location?: string;
}

interface World {
  answers: Record<string, Answer>;
  attested?: {
    sha256: string;
    bundleSha256: string;
    repo: string;
    workflow: string;
    ref: string;
    commit: string;
    runner: string;
  };
}

const scratch = mkdtempSync(join(tmpdir(), "verify-commands-"));
const bin = join(scratch, "bin");
let mine: { secret: string; line: string };
let stranger: { secret: string; line: string };
let scenes = 0;

/** A new signing key: where its secret half is, and its public line. */
function newKey(name: string) {
  const secret = join(scratch, name);
  execFileSync("ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    "",
    "-C",
    "",
    "-f",
    secret,
  ]);
  return { secret, line: readFileSync(`${secret}.pub`, "utf8").trim() };
}

beforeAll(() => {
  // curl and gh are the stand-ins. Everything else is the machine's own.
  mkdirSync(bin);
  for (const tool of ["curl", "gh"]) {
    const script = join(import.meta.dirname, "fixtures", `standin-${tool}.ts`);
    writeFileSync(
      join(bin, tool),
      `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
    );
    chmodSync(join(bin, tool), 0o755);
  }
  mine = newKey("mine");
  stranger = newKey("stranger");
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

const STATEMENT = `This statement ties three things together.\n\nThe site: ${SITE}\nMy GitHub account: https://github.com/jeremiahcarreon\n\nSigned for a test.\n`;

/** Signs a statement with a key, for a purpose. Gives the signature file's bytes. */
function sign(statement: string, secret: string, purpose: string): Buffer {
  const folder = mkdtempSync(join(scratch, "sign-"));
  const file = join(folder, "proof.txt");
  writeFileSync(file, statement);
  execFileSync("ssh-keygen", [
    "-q",
    "-Y",
    "sign",
    "-f",
    secret,
    "-n",
    purpose,
    file,
  ]);
  return readFileSync(`${file}.sig`);
}

const page = (title: string) =>
  Buffer.from(
    `<!doctype html><title>${title}</title><p>Built from <a href="${REPO}/commit/${commit}">${commit.slice(0, 7)}</a>.</p>\n`,
  );

/** The files CI built and packed, as paths and bytes. */
function builtFiles(): Map<string, Buffer> {
  return new Map<string, Buffer>([
    ["index.html", page("Home")],
    ["verify.html", page("Verify")],
    ["short.html", page("Short")],
    ["sub/index.html", page("Sub")],
    ["sub/deep/page.html", page("Deep")],
    ["styles/site.css", Buffer.from("body { margin: 0 }\n")],
    // Bytes no text file holds: zero, 255, and a lone carriage return.
    [
      "fonts/a.woff2",
      Buffer.from([0x77, 0x4f, 0x46, 0x32, 0x00, 0xff, 0x0d, 0x0a, 0x00]),
    ],
    [
      ".well-known/security.txt",
      Buffer.from("Contact: mailto:me@jeremiahcarreon.com\n"),
    ],
    ["card.txt", Buffer.from("FROM\n  Jeremiah Carreon\n")],
    ["empty.txt", Buffer.alloc(0)],
    ["404.html", page("No such address")],
    ["_headers", Buffer.from(headersFile)],
    ["proof.txt", Buffer.from(STATEMENT)],
    ["proof.txt.sig", sign(STATEMENT, mine.secret, PURPOSE)],
  ]);
}

/** The headers Cloudflare would send with a file, in small letters, with some of its own. */
function sentHeaders(): Record<string, string> {
  const sent: Record<string, string> = {
    date: "Sat, 05 Dec 2026 12:00:00 GMT",
    "content-type": "text/html; charset=utf-8",
    server: "cloudflare",
    "cf-ray": "8f0000000000made-LAX",
  };
  for (const line of headersFile.split("\n")) {
    const found = /^ {2}([A-Za-z-]+): (.+)$/.exec(line);
    if (found !== null) sent[found[1].toLowerCase()] = found[2];
  }
  return sent;
}

interface Scene {
  /** What the site and GitHub answer. A test changes it before it runs a command. */
  world: World;
  /** The package CI made, as a visitor downloads it. */
  tarGz: Buffer;
  input: VerifyInput;
  /** The empty folder the commands run in. */
  work: string;
  folder: string;
}

const body = (bytes: Buffer | string) => Buffer.from(bytes).toString("base64");
const json = (value: unknown): Answer => ({
  status: 200,
  headers: { "content-type": "application/json; charset=utf-8" },
  body: body(JSON.stringify(value)),
});

/** A world where everything is as it should be. */
function scene(): Scene {
  scenes += 1;
  const folder = join(scratch, `scene-${String(scenes)}`);
  const built = join(folder, "built");
  const work = join(folder, "work");
  mkdirSync(work, { recursive: true });
  const files = builtFiles();
  for (const [path, bytes] of files) {
    mkdirSync(dirname(join(built, path)), { recursive: true });
    writeFileSync(join(built, path), bytes);
  }
  const { tarGz } = packFolder(built);
  const bundle = Buffer.from('{"mediaType":"a made-up attestation"}\n');

  const answers: Record<string, Answer> = {};
  // The site: each file at the address Cloudflare serves it from, and a
  // redirect from the address a file's own name would suggest.
  for (const [path, bytes] of files) {
    const address = addressOf(path);
    if (address === undefined) continue;
    answers[`${SITE}${address}`] = {
      status: 200,
      headers: sentHeaders(),
      body: body(bytes),
    };
    if (path.endsWith(".html")) {
      answers[`${SITE}/${path}`] = {
        status: 307,
        location: `${SITE}${address}`,
      };
    }
  }
  // The front door. Cloudflare's rule gives a plain curl the text card
  // there, and the page only to a caller that asks for HTML.
  const card = files.get("card.txt");
  if (card === undefined) throw new Error("The test's site has no card.");
  answers[`${SITE}/`] = { ...answers[`${SITE}/`], plain: body(card) };
  // GitHub: the release's two files, behind the redirect GitHub puts in
  // front of every release file.
  const release = `${REPO}/releases/download/site-${commit}`;
  for (const [name, bytes] of [
    [packageName, tarGz],
    [`${packageName}.sigstore.json`, bundle],
  ] as const) {
    answers[`${release}/${name}`] = {
      status: 302,
      location: `${ASSETS}/${name}`,
    };
    answers[`${ASSETS}/${name}`] = { status: 200, body: body(bytes) };
  }
  // GitHub's API, in the shapes it answered with on 5 December 2026.
  answers[`${API}/compare/main...${commit}`] = json({
    status: "identical",
    ahead_by: 0,
    behind_by: 0,
    total_commits: 0,
  });
  answers[`${API}/pulls/${String(number)}`] = json({
    number,
    state: "closed",
    merged: true,
    user: { login: "agent-jeremiah" },
    head: {
      sha: head,
      repo: { full_name: "agent-jeremiah/jeremiahcarreon.com" },
    },
    base: { ref: "main" },
    merge_commit_sha: commit,
  });
  answers[`${API}/pulls/${String(number)}/reviews`] = json([
    {
      state: "DISMISSED",
      user: { login: "jeremiahcarreon" },
      commit_id: older,
    },
    { state: "APPROVED", user: { login: "jeremiahcarreon" }, commit_id: head },
  ]);
  answers[KEYS] = json([
    {
      id: 1,
      key: mine.line,
      title: "signing",
      created_at: "2026-12-04T00:00:00Z",
    },
  ]);

  return {
    world: {
      answers,
      attested: {
        sha256: sha256(tarGz),
        bundleSha256: sha256(bundle),
        repo: SLUG,
        workflow: `${SLUG}/.github/workflows/deploy.yml`,
        ref: "refs/heads/main",
        commit,
        runner: "github-hosted",
      },
    },
    tarGz,
    input: {
      site: SITE,
      repo: REPO,
      agent: "agent-jeremiah",
      commit,
      merge: { number, head },
      signingKey: mine.line,
      purpose: PURPOSE,
      headersFile,
    },
    work,
    folder,
  };
}

interface Ran {
  /** What the command printed, line by line. */
  out: string[];
  /** What it printed as errors. */
  err: string;
  code: number | null;
}

/** One check of a scene. The test fails if there is no such check or it has no command. */
function checkOf(at: Scene, id: string): Check & { command: string } {
  const found = describeChecks(at.input).find((check) => check.id === id);
  if (found?.command === undefined) throw new Error(`${id} has no command.`);
  return { ...found, command: found.command };
}

/** Runs a command the way a pasted block runs: as it is, in a shell, in the work folder. */
function runText(at: Scene, command: string, shell = "sh"): Ran {
  writeFileSync(join(at.folder, "world.json"), JSON.stringify(at.world));
  const ran = spawnSync(
    shell,
    shell === "zsh" ? ["-f", "-c", command] : ["-c", command],
    {
      cwd: at.work,
      encoding: "utf8",
      // A command that waits for input would wait for ever. It gets none,
      // and it is stopped after half a minute. Then it has not ended well.
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      env: {
        PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`,
        HOME: at.work,
        LC_ALL: "C",
        STANDIN_WORLD: join(at.folder, "world.json"),
        STANDIN_LOG: join(at.folder, "asked.jsonl"),
      },
    },
  );
  const out = ran.stdout.split("\n");
  if (out.at(-1) === "") out.pop();
  return { out, err: ran.stderr, code: ran.status };
}

const run = (at: Scene, id: string, shell = "sh") =>
  runText(at, checkOf(at, id).command, shell);

/** Every address a scene's commands asked for, in order. */
function asked(at: Scene): string[] {
  const log = join(at.folder, "asked.jsonl");
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => (JSON.parse(line) as { url: string }).url);
}

/** Every request a scene's commands made: the address, and the headers sent. */
function requests(at: Scene): { url: string; headers: string[] }[] {
  const log = join(at.folder, "asked.jsonl");
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { url: string; headers: string[] });
}

/** Puts the package in the work folder, the way the build check leaves it. */
function withPackage(at: Scene): Scene {
  writeFileSync(join(at.work, packageName), at.tarGz);
  return at;
}

/** Changes one answer of a scene. The test fails if the scene had no such answer. */
function change(at: Scene, url: string, to: Answer): void {
  expect(Object.keys(at.world.answers)).toContain(url);
  at.world.answers[url] = to;
}

const IDS = ["source", "build", "live-files", "identity", "review", "headers"];
const shells = ["sh", "bash", "zsh"].filter(
  (shell) =>
    spawnSync("sh", ["-c", `command -v ${shell}`], { encoding: "utf8" })
      .status === 0,
);

describe("the machine these tests run on", () => {
  test("has the real tools the commands use, and sh and bash to run them", () => {
    for (const tool of [
      "jq",
      "tar",
      "cmp",
      "grep",
      "sort",
      "find",
      "tr",
      "ssh-keygen",
    ]) {
      expect(spawnSync("sh", ["-c", `command -v ${tool}`]).status, tool).toBe(
        0,
      );
    }
    expect(shells).toContain("sh");
    expect(shells).toContain("bash");
  });
});

describe("when everything is as it should be", () => {
  for (const shell of shells) {
    test(`each command prints exactly the lines the page says to expect, and ends well, in ${shell}`, () => {
      const at = scene();
      for (const id of IDS) {
        const ran = run(at, id, shell);
        expect(ran.out, id).toEqual(checkOf(at, id).expect);
        expect(ran.err, id).toBe("");
        expect(ran.code, id).toBe(0);
      }
    });
  }

  test("the six commands ask only for what they need, and only from this site and GitHub", () => {
    const at = scene();
    for (const id of IDS) run(at, id);
    const release = `${REPO}/releases/download/site-${commit}`;
    // The files in the order the command reads them: sorted by path.
    const served = [...builtFiles().keys()]
      .sort()
      .map((path) => addressOf(path))
      .filter((address) => address !== undefined)
      .map((address) => `${SITE}${address}`);
    expect(asked(at)).toEqual([
      // Source
      `${SITE}/verify`,
      `${API}/compare/main...${commit}`,
      // Build, with the redirect GitHub puts in front of each file
      `${release}/${packageName}`,
      `${ASSETS}/${packageName}`,
      `${release}/${packageName}.sigstore.json`,
      `${ASSETS}/${packageName}.sigstore.json`,
      // Live files: each file once, at the address Cloudflare serves it from
      ...served,
      // Identity
      `${SITE}/proof.txt`,
      `${SITE}/proof.txt.sig`,
      KEYS,
      // Review
      `${API}/pulls/${String(number)}`,
      `${API}/pulls/${String(number)}/reviews`,
      // Headers
      `${SITE}/verify`,
    ]);
    // 12 files have an address. The settings file and the page for a
    // missing address have none.
    expect(served).toHaveLength(12);
  });

  test("they leave their files in the folder they ran in, and nothing they did not say", () => {
    const at = scene();
    for (const id of IDS) run(at, id);
    expect(readdirSync(at.work).sort()).toEqual(
      [
        packageName,
        `${packageName}.sigstore.json`,
        "package",
        "live",
        "proof.txt",
        "proof.txt.sig",
        "allowed_signers",
        "pull.json",
        "reviews.json",
      ].sort(),
    );
  });
});

describe("source, when something is wrong", () => {
  test("the live page names another commit: nothing is printed, and GitHub is not asked", () => {
    const at = scene();
    change(at, `${SITE}/verify`, {
      status: 200,
      body: body(`<a href="${REPO}/commit/${other}">another</a>`),
    });
    const ran = run(at, "source");
    expect(ran.out).toEqual([]);
    expect(ran.code).not.toBe(0);
    expect(asked(at)).toEqual([`${SITE}/verify`]);
  });

  test("the commit is not on main: the command says so", () => {
    for (const answer of [
      { status: "ahead", ahead_by: 1, behind_by: 0 },
      { status: "diverged", ahead_by: 2, behind_by: 5 },
      // An answer in some other shape is not taken for a yes.
      { status: "identical" },
      {},
    ]) {
      const at = scene();
      change(at, `${API}/compare/main...${commit}`, json(answer));
      expect(run(at, "source").out).toEqual([
        `commit/${commit}`,
        "NOT on main",
      ]);
    }
  });

  test("the commit is behind main, because a newer change has merged: it is still on main", () => {
    const at = scene();
    change(
      at,
      `${API}/compare/main...${commit}`,
      json({ status: "behind", ahead_by: 0, behind_by: 3 }),
    );
    expect(run(at, "source").out).toEqual(checkOf(at, "source").expect);
  });

  test("GitHub refuses the question: the second line is missing", () => {
    for (const status of [403, 404, 429, 500]) {
      const at = scene();
      change(at, `${API}/compare/main...${commit}`, { status });
      const ran = run(at, "source");
      expect(ran.out).toEqual([`commit/${commit}`]);
      expect(ran.err).toContain(`error: ${String(status)}`);
    }
  });
});

describe("build, when something is wrong", () => {
  const refused = (alter: (at: Scene) => void) => {
    const at = scene();
    alter(at);
    const ran = run(at, "build");
    expect(ran.out).toEqual([]);
    return ran;
  };

  test("the package was changed after it was attested", () => {
    const ran = refused((at) => {
      const changed = Buffer.from(at.tarGz);
      changed[changed.length - 1] ^= 1;
      change(at, `${ASSETS}/${packageName}`, {
        status: 200,
        body: body(changed),
      });
    });
    expect(ran.err).toContain("no attestations found");
  });

  test("the attestation file is not the one that was published", () => {
    refused((at) => {
      change(at, `${ASSETS}/${packageName}.sigstore.json`, {
        status: 200,
        body: body('{"mediaType":"some other attestation"}\n'),
      });
    });
  });

  test("the package was attested by another workflow, on another branch, at another commit, or in another repo", () => {
    for (const wrong of [
      { workflow: `${SLUG}/.github/workflows/ci.yml` },
      {
        workflow:
          "someone-else/jeremiahcarreon.com/.github/workflows/deploy.yml",
      },
      { ref: "refs/heads/some-branch" },
      { ref: "refs/pull/99/merge" },
      { commit: other },
      { repo: "someone-else/jeremiahcarreon.com" },
    ]) {
      refused((at) => {
        if (at.world.attested === undefined) throw new Error("No attestation.");
        Object.assign(at.world.attested, wrong);
      });
    }
  });

  test("the package was attested on a machine GitHub does not run", () => {
    refused((at) => {
      if (at.world.attested === undefined) throw new Error("No attestation.");
      at.world.attested.runner = "self-hosted";
    });
  });

  test("there is no attestation at all", () => {
    refused((at) => {
      delete at.world.attested;
    });
  });

  test("there is no release for this commit: the download fails and gh is never run", () => {
    const ran = refused((at) => {
      const release = `${REPO}/releases/download/site-${commit}`;
      change(at, `${release}/${packageName}`, { status: 404 });
    });
    expect(ran.err).toContain("error: 404");
    expect(ran.code).toBe(22);
  });

  test("the stand-in release redirects, as GitHub's does: the same command without -L gets no package", () => {
    const at = scene();
    const command = checkOf(at, "build").command;
    expect(command).toContain("curl -fsSL -O");
    const ran = runText(at, command.replace("curl -fsSL -O", "curl -fsS -O"));
    expect(ran.out).toEqual([]);
    expect(readFileSync(join(at.work, packageName))).toHaveLength(0);
  });
});

describe("live files, when something is wrong", () => {
  const expected = "Every file in the package is what the site serves.";

  test("one page is not the one in the package", () => {
    const at = withPackage(scene());
    change(at, `${SITE}/short`, { status: 200, body: body(page("Changed")) });
    const ran = run(at, "live-files");
    expect(ran.out).toEqual(["DIFFERENT: /short"]);
    expect(ran.code).not.toBe(0);
  });

  test("one file is missing from the site", () => {
    const at = withPackage(scene());
    change(at, `${SITE}/styles/site.css`, { status: 404 });
    const ran = run(at, "live-files");
    expect(ran.out).toEqual(["DIFFERENT: /styles/site.css"]);
    expect(ran.err).toContain("error: 404");
    expect(ran.code).not.toBe(0);
  });

  test("an empty file is missing from the site: no answer is not the same as an empty answer", () => {
    const at = withPackage(scene());
    change(at, `${SITE}/empty.txt`, { status: 404 });
    expect(run(at, "live-files").out).toEqual(["DIFFERENT: /empty.txt"]);
  });

  test("a file that is not text differs by one byte, or lacks its last byte", () => {
    const font = builtFiles().get("fonts/a.woff2");
    if (font === undefined)
      throw new Error("The font is not in the test's files.");
    const flipped = Buffer.from(font);
    flipped[4] ^= 0x80;
    for (const served of [
      flipped,
      font.subarray(0, -1),
      Buffer.concat([font, Buffer.from([0])]),
    ]) {
      const at = withPackage(scene());
      change(at, `${SITE}/fonts/a.woff2`, { status: 200, body: body(served) });
      expect(run(at, "live-files").out).toEqual(["DIFFERENT: /fonts/a.woff2"]);
    }
  });

  test("the home page differs: it is asked for at /, not at /index.html", () => {
    const at = withPackage(scene());
    change(at, `${SITE}/`, { status: 200, body: body(page("Changed")) });
    expect(run(at, "live-files").out).toEqual(["DIFFERENT: /"]);
    expect(asked(at)).not.toContain(`${SITE}/index.html`);
  });

  test("several files differ: each is named, and the last line is not printed", () => {
    const at = withPackage(scene());
    change(at, `${SITE}/sub`, { status: 200, body: body("x") });
    change(at, `${SITE}/sub/deep/page`, { status: 500 });
    change(at, `${SITE}/.well-known/security.txt`, {
      status: 200,
      body: body("x"),
    });
    const ran = run(at, "live-files");
    expect(ran.out).toEqual([
      "DIFFERENT: /.well-known/security.txt",
      "DIFFERENT: /sub/deep/page",
      "DIFFERENT: /sub",
    ]);
    expect(ran.out).not.toContain(expected);
  });

  test("the site answers a page's address with a redirect: that is not the page", () => {
    const at = withPackage(scene());
    change(at, `${SITE}/short`, { status: 307, location: `${SITE}/` });
    expect(run(at, "live-files").out).toEqual(["DIFFERENT: /short"]);
  });

  test("the package was not fetched first: the command stops and prints nothing", () => {
    const at = scene();
    const ran = run(at, "live-files");
    expect(ran.out).toEqual([]);
    expect(ran.code).not.toBe(0);
    expect(asked(at)).toEqual([]);
  });

  test("it does not notice a file the site serves that the package does not hold, and the page says so", () => {
    const at = withPackage(scene());
    at.world.answers[`${SITE}/extra`] = { status: 200, body: body("extra") };
    expect(run(at, "live-files").out).toEqual([expected]);
    expect(checkOf(at, "live-files").doesNot).toContain(
      "That the site serves nothing more.",
    );
  });

  test("run a second time in the same folder, it gives the same answer", () => {
    const at = withPackage(scene());
    expect(run(at, "live-files").out).toEqual([expected]);
    expect(run(at, "live-files").out).toEqual([expected]);
  });
});

// Cloudflare's rule answers a plain curl at the site's front door with
// the text card. The page is still there for a caller that asks for HTML.
describe("the front door, which gives a plain curl the text card", () => {
  const expected = "Every file in the package is what the site serves.";
  const ASK = " -H 'Accept: text/html'";
  const cardText = () => builtFiles().get("card.txt")?.toString() ?? "";

  test("the stand-in plays the rule: a plain curl gets the card, and one that asks for HTML gets the page", () => {
    const at = scene();
    const plain = runText(at, `curl -fsS ${SITE}/`, "sh");
    expect(`${plain.out.join("\n")}\n`).toBe(cardText());
    const asking = runText(
      at,
      `curl -fsS -H 'Accept: text/html' ${SITE}/`,
      "sh",
    );
    expect(asking.out.join("\n")).toContain("<title>Home</title>");
    // A wish for something else than HTML still gets the card.
    const text = runText(
      at,
      `curl -fsS -H 'Accept: text/plain' ${SITE}/`,
      "sh",
    );
    expect(`${text.out.join("\n")}\n`).toBe(cardText());
    // Only the front door has the rule.
    const other = runText(at, `curl -fsS ${SITE}/short`, "sh");
    expect(other.out.join("\n")).toContain("<title>Short</title>");
  });

  test("the live files command asks for HTML with every request, so the front door gives it the page", () => {
    const at = withPackage(scene());
    expect(run(at, "live-files").out).toEqual([expected]);
    const made = requests(at);
    expect(made.map((request) => request.url)).toContain(`${SITE}/`);
    expect(made.length).toBeGreaterThan(5);
    for (const request of made) {
      expect(request.headers, request.url).toEqual(["Accept: text/html"]);
    }
  });

  test("without that, the command would call the home page different, and no other file", () => {
    const at = withPackage(scene());
    const command = checkOf(at, "live-files").command;
    expect(command.split(ASK)).toHaveLength(2);
    const bare = runText(at, command.replace(ASK, ""), "sh");
    expect(bare.out).toEqual(["DIFFERENT: /"]);
  });

  test("no other command asks the front door for anything", () => {
    const at = scene();
    for (const id of IDS.filter((one) => one !== "live-files")) run(at, id);
    expect(asked(at).length).toBeGreaterThan(5);
    expect(asked(at)).not.toContain(`${SITE}/`);
  });
});

describe("identity, when something is wrong", () => {
  const failed = (alter: (at: Scene) => void) => {
    const at = scene();
    alter(at);
    const ran = run(at, "identity");
    const [good] = checkOf(at, "identity").expect;
    expect(ran.out).not.toContain(good);
    expect(ran.out.join("\n")).not.toContain("Good");
    expect(ran.code).not.toBe(0);
    return ran;
  };

  test("GitHub lists another key for my account, and not the one that signed", () => {
    failed((at) => {
      change(at, KEYS, json([{ id: 2, key: stranger.line }]));
    });
  });

  test("GitHub lists no signing key for my account", () => {
    failed((at) => {
      change(at, KEYS, json([]));
    });
  });

  test("GitHub refuses the question", () => {
    failed((at) => {
      change(at, KEYS, { status: 403 });
    });
  });

  test("the statement on the site was changed after it was signed", () => {
    failed((at) => {
      change(at, `${SITE}/proof.txt`, {
        status: 200,
        body: body(STATEMENT.replace("jeremiahcarreon", "someone-else")),
      });
    });
  });

  test("the statement was signed for another purpose, as a commit is", () => {
    failed((at) => {
      change(at, `${SITE}/proof.txt.sig`, {
        status: 200,
        body: body(sign(STATEMENT, mine.secret, "git")),
      });
    });
  });

  test("the statement was signed by a key GitHub does not list for me", () => {
    failed((at) => {
      change(at, `${SITE}/proof.txt.sig`, {
        status: 200,
        body: body(sign(STATEMENT, stranger.secret, PURPOSE)),
      });
    });
  });

  test("the site has no statement", () => {
    const ran = failed((at) => {
      change(at, `${SITE}/proof.txt`, { status: 404 });
    });
    expect(ran.out).toEqual([]);
  });

  test("GitHub lists the key that signed and one more: the signature is still good", () => {
    const at = scene();
    change(
      at,
      KEYS,
      json([
        { id: 2, key: stranger.line },
        { id: 1, key: mine.line },
      ]),
    );
    expect(run(at, "identity").out).toEqual(checkOf(at, "identity").expect);
  });
});

describe("review, when something is wrong", () => {
  const pull = `${API}/pulls/${String(number)}`;
  const good = {
    number,
    merged: true,
    user: { login: "agent-jeremiah" },
    head: { sha: head },
    merge_commit_sha: commit,
  };

  test("someone else's account approved the last commit", () => {
    const at = scene();
    change(
      at,
      `${pull}/reviews`,
      json([
        { state: "APPROVED", user: { login: "someone-else" }, commit_id: head },
      ]),
    );
    const ran = run(at, "review");
    expect(ran.out[1]).toBe(`someone-else approved ${head}.`);
    expect(ran.out).not.toEqual(checkOf(at, "review").expect);
  });

  test("my account approved an older commit, and not the last one", () => {
    const at = scene();
    change(
      at,
      `${pull}/reviews`,
      json([
        {
          state: "APPROVED",
          user: { login: "jeremiahcarreon" },
          commit_id: older,
        },
      ]),
    );
    const ran = run(at, "review");
    expect(ran.out[1]).toBe(`jeremiahcarreon approved ${older}.`);
    expect(ran.out).not.toContain(checkOf(at, "review").expect[1]);
  });

  test("there is no approval: a comment, a request for changes, and a dismissed approval don't count", () => {
    const at = scene();
    change(
      at,
      `${pull}/reviews`,
      json([
        {
          state: "COMMENTED",
          user: { login: "jeremiahcarreon" },
          commit_id: head,
        },
        {
          state: "CHANGES_REQUESTED",
          user: { login: "jeremiahcarreon" },
          commit_id: head,
        },
        {
          state: "DISMISSED",
          user: { login: "jeremiahcarreon" },
          commit_id: head,
        },
      ]),
    );
    expect(run(at, "review").out).toEqual([checkOf(at, "review").expect[0]]);
  });

  test("another account opened the pull request", () => {
    const at = scene();
    change(at, pull, json({ ...good, user: { login: "someone-else" } }));
    expect(run(at, "review").out[0]).toBe(
      `someone-else opened it. Its last commit is ${head}. It merged as ${commit}.`,
    );
  });

  test("the pull request merged as another commit, or its last commit is another", () => {
    for (const wrong of [
      { merge_commit_sha: other },
      { head: { sha: older } },
    ]) {
      const at = scene();
      change(at, pull, json({ ...good, ...wrong }));
      expect(run(at, "review").out[0]).not.toBe(
        checkOf(at, "review").expect[0],
      );
    }
  });

  test("the pull request has not merged: the command says so", () => {
    const at = scene();
    change(at, pull, json({ ...good, merged: false }));
    expect(run(at, "review").out[0]).toBe("It has not merged.");
  });

  test("GitHub refuses the first question: nothing is printed, and the second is not asked", () => {
    const at = scene();
    change(at, pull, { status: 403 });
    const ran = run(at, "review");
    expect(ran.out).toEqual([]);
    expect(asked(at)).toEqual([pull]);
  });
});

describe("headers, when something is wrong", () => {
  const without = (name: string) => {
    const sent = sentHeaders();
    expect(Object.keys(sent)).toContain(name);
    return Object.fromEntries(
      Object.entries(sent).filter(([header]) => header !== name),
    );
  };

  test("one of the seven is not sent: its line is missing", () => {
    for (const name of [
      "x-frame-options",
      "content-security-policy",
      "strict-transport-security",
    ]) {
      const at = scene();
      change(at, `${SITE}/verify`, {
        status: 200,
        headers: without(name),
        body: "",
      });
      const ran = run(at, "headers");
      expect(ran.out).toHaveLength(6);
      expect(ran.out).toEqual(
        checkOf(at, "headers").expect.filter(
          (line) => !line.startsWith(`${name}:`),
        ),
      );
    }
  });

  test("one is sent with another value: its line differs", () => {
    const at = scene();
    change(at, `${SITE}/verify`, {
      status: 200,
      headers: {
        ...sentHeaders(),
        "content-security-policy":
          "default-src 'none'; script-src 'unsafe-inline'",
      },
      body: "",
    });
    const ran = run(at, "headers");
    expect(ran.out).toHaveLength(7);
    expect(ran.out).not.toEqual(checkOf(at, "headers").expect);
    expect(ran.out[0]).toBe(
      "content-security-policy: default-src 'none'; script-src 'unsafe-inline'",
    );
  });

  test("the lines Cloudflare adds of its own are left out", () => {
    const at = scene();
    const ran = run(at, "headers");
    expect(ran.out.join("\n")).not.toMatch(/cf-ray|server|date|content-type:/);
    expect(ran.out).toHaveLength(7);
  });

  test("a line carries no carriage return, though the headers arrive with them", () => {
    const at = scene();
    expect(run(at, "headers").out.join("\n")).not.toContain("\r");
  });
});

describe("the commands as shell", () => {
  test("ShellCheck finds nothing in any of them, read as plain sh", () => {
    const found = spawnSync("sh", ["-c", "command -v shellcheck"]).status === 0;
    // CI's machine has ShellCheck. Without it this test would prove nothing.
    if (process.env.GITHUB_ACTIONS === "true") expect(found).toBe(true);
    if (!found) return;
    const at = scene();
    for (const id of IDS) {
      const ran = spawnSync(
        "shellcheck",
        ["--shell=sh", "--severity=style", "-"],
        {
          input: `#!/bin/sh\n${checkOf(at, id).command}\n`,
          encoding: "utf8",
        },
      );
      expect(ran.stdout, id).toBe("");
      expect(ran.status, id).toBe(0);
    }
  });

  test("ShellCheck is really reading them: it objects to a command with a fault", () => {
    if (spawnSync("sh", ["-c", "command -v shellcheck"]).status !== 0) return;
    const ran = spawnSync(
      "shellcheck",
      ["--shell=sh", "--severity=style", "-"],
      {
        input: "#!/bin/sh\necho $unquoted\n",
        encoding: "utf8",
      },
    );
    expect(ran.status).not.toBe(0);
  });
});
