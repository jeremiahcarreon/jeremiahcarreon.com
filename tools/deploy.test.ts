import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  deploy,
  liveVersion,
  uploadedVersion,
  type DeployInput,
  type Ran,
} from "./deploy.ts";
import { addressOf, type GetBytes } from "./live-files.ts";

// The deploy sends a package to Cloudflare in steps, so that a version
// reaches visitors only after it has been compared with the package on
// the real domain:
//
//   1. Ask which version is live.
//   2. Upload the package as a new version.
//   3. Add the new version to the deployment with no traffic.
//   4. Compare it with the package. A request can ask for one version by
//      header, as long as that version is in the deployment.
//   5. Send it all the traffic.
//   6. Compare the live site with the package.
//
// If anything fails after step 2, the old version gets all the traffic
// back, and the run fails.
//
// These tests run the real flow against a stand-in for Cloudflare. The
// stand-in keeps versions and deployments, and it answers requests the
// way Cloudflare's docs say it does. It can't prove Cloudflare behaves
// that way. The first real deploy does that.

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

/** The list of hashes for some files, the way the packager writes it. */
const sumsFor = (files: Record<string, string>) =>
  Object.entries(files)
    .map(([path, text]) => `${hash(text)}  ${path}\n`)
    .join("");

/** The package that is being deployed. */
const site: Record<string, string> = {
  "index.html": "<h1>Home</h1>\n",
  "short.html": "<h1>Short</h1>\n",
  "404.html": "<h1>Not here</h1>\n",
  "resume.txt": "A resume.\n",
  _headers: "/*\n  X-Content-Type-Options: nosniff\n",
};

/** The same files with one left out. */
const without = (files: Record<string, string>, gone: string) =>
  Object.fromEntries(Object.entries(files).filter(([path]) => path !== gone));

/** What the live version holds before the deploy. One page differs. */
const before: Record<string, string> = {
  ...site,
  "index.html": "<h1>Home, as it was</h1>\n",
};

const origin = "https://example.test";
const commit = "0123456789abcdef0123456789abcdef01234567";
const WORKER = "example-site";
const HEADER = "Cloudflare-Workers-Version-Overrides";
const OLD = "11111111-1111-4111-8111-111111111111";
const NEW = "22222222-2222-4222-8222-222222222222";

// A made-up address. It stands for the private address of the Cloudflare
// account, which Cloudflare's tool can print.
const PRIVATE = "jane.doe@example.com";

interface Share {
  id: string;
  percentage: number;
}

/**
 * What one run of wrangler gave back, as a test writes it. Where a test
 * does not say what was on standard output alone, it is all of the output.
 */
type Answer = Omit<Ran, "stdout"> & { stdout?: string };

/** A stand-in for Cloudflare, with one Worker that already serves a version. */
class Cloudflare {
  /** Each version's files. */
  readonly versions = new Map<string, Record<string, string>>([[OLD, before]]);
  /** Every deployment, oldest first, with the time it was made. */
  readonly deployments: { at: number; shares: Share[] }[] = [
    { at: -1000, shares: [{ id: OLD, percentage: 100 }] },
  ];
  /** Every call to wrangler. */
  readonly calls: string[][] = [];
  /** Every request to the site: the address, the header sent, and the version that answered. */
  readonly asked: { address: string; header: string; answered: string }[] = [];
  /** Every wait, in seconds. */
  readonly waited: number[] = [];
  /** Every line printed. */
  readonly said: string[] = [];

  /** The files in the folder that wrangler uploads. */
  folder: Record<string, string> = site;
  /** Seconds until a new deployment reaches the location that answers. */
  lag = 0;
  /** False for a Cloudflare that ignores the version header. */
  honorsHeader = true;
  /** Changes a file on its way to a visitor who asked for no version. */
  onTheWay = (_path: string, text: string) => text;
  /** Answers one call to wrangler in place of the stand-in. */
  instead: (args: string[]) => Answer | undefined = () => undefined;
  /** True for a request the site answers with "in trouble", by the header it came with. */
  inTrouble: (header: string) => boolean = () => false;
  /** True when each upload from now on is locked behind a password. */
  lockUploads = false;
  /** The versions that are locked. */
  readonly lockedVersions = new Set<string>();
  /** True for an address that gets past the lock, by the header it came with. */
  leaks: (address: string, header: string) => boolean = () => false;

  private clock = 0;
  private uploads = 0;

  private newest() {
    const last = this.deployments.at(-1);
    if (!last) throw new Error("The stand-in has no deployment.");
    return last;
  }

  /** The deployment that the answering location has heard of. */
  private known() {
    const heard = this.deployments.filter(
      (deployment) => deployment.at + this.lag <= this.clock,
    );
    return heard.at(-1) ?? this.deployments[0] ?? this.newest();
  }

  wrangler = (args: string[]): Promise<Ran> => {
    this.calls.push(args);
    const answer = this.instead(args) ?? this.run(args);
    return Promise.resolve({ stdout: answer.out, ...answer });
  };

  private run(args: string[]): Answer {
    const command = args.slice(0, 2).join(" ");

    if (command === "deployments status") {
      // Wrangler prints the whole deployment, and that names its author.
      return {
        code: 0,
        out: JSON.stringify(
          {
            id: "33333333-3333-4333-8333-333333333333",
            source: "wrangler",
            strategy: "percentage",
            versions: this.newest().shares.map((share) => ({
              version_id: share.id,
              percentage: share.percentage,
            })),
            annotations: { "workers/message": "A message" },
            author_email: PRIVATE,
            created_on: "2026-12-05T00:00:00.000000Z",
          },
          null,
          2,
        ),
        record: "",
      };
    }

    if (command === "versions upload") {
      this.uploads += 1;
      const id = this.uploads === 1 ? NEW : NEW.replaceAll("2", "4");
      this.versions.set(id, { ...this.folder });
      if (this.lockUploads) this.lockedVersions.add(id);
      return {
        code: 0,
        out: `Uploaded ${WORKER} (1.00 sec)\nWorker Version ID: ${id}\n`,
        record: [
          JSON.stringify({ type: "wrangler-session", version: 1 }),
          JSON.stringify({
            type: "version-upload",
            version: 1,
            worker_name: WORKER,
            worker_tag: "a-tag",
            version_id: id,
            preview_url: null,
            timestamp: "2026-12-05T00:00:01.000Z",
          }),
          "",
        ].join("\n"),
      };
    }

    if (command === "versions deploy") {
      const specs = args.slice(2).filter((arg) => /^[0-9a-f-]{36}@/.test(arg));
      const shares = specs.map((spec): Share => {
        const [id = "", share = ""] = spec.split("@");
        return { id, percentage: Number(share.replace("%", "")) };
      });
      const total = shares.reduce((sum, share) => sum + share.percentage, 0);
      if (
        shares.length === 0 ||
        shares.length > 2 ||
        total !== 100 ||
        shares.some((share) => !this.versions.has(share.id))
      ) {
        return { code: 1, out: "That is not a deployment.\n", record: "" };
      }
      this.deployments.push({ at: this.clock, shares });
      return { code: 0, out: `Deployed ${WORKER} (0.50 sec)\n`, record: "" };
    }

    return { code: 1, out: `Unknown command: ${args.join(" ")}\n`, record: "" };
  }

  get: GetBytes = (url, headers) => {
    const address = new URL(url).pathname;
    const header = headers[HEADER] ?? "";
    const shares = this.known().shares;
    let id = shares.find((share) => share.percentage === 100)?.id ?? OLD;
    let byHeader = false;
    // The header names the Worker and one version. It counts only for a
    // version that is in the deployment this location has heard of.
    const named = /^([a-z0-9-]+)="([0-9a-f-]{36})"$/.exec(header);
    if (
      this.honorsHeader &&
      named?.[1] === WORKER &&
      shares.some((share) => share.id === named[2])
    ) {
      id = named[2] ?? id;
      byHeader = true;
    }
    const files = this.versions.get(id) ?? {};
    this.asked.push({ address, header, answered: id });
    if (this.inTrouble(header)) {
      return Promise.resolve({ status: 503, body: Buffer.from("") });
    }
    // A locked version asks every request for the password. The deploy
    // never sends one.
    if (this.lockedVersions.has(id) && !this.leaks(address, header)) {
      return Promise.resolve({
        status: 401,
        body: Buffer.from("This site is not open yet."),
      });
    }
    for (const [path, text] of Object.entries(files)) {
      if (addressOf(path) === address) {
        const sent = byHeader ? text : this.onTheWay(path, text);
        return Promise.resolve({ status: 200, body: Buffer.from(sent) });
      }
    }
    return Promise.resolve({
      status: 404,
      body: Buffer.from(files["404.html"] ?? ""),
    });
  };

  wait = (seconds: number): Promise<void> => {
    this.waited.push(seconds);
    this.clock += seconds;
    return Promise.resolve();
  };

  say = (line: string): void => {
    this.said.push(line);
  };

  /** Each deployment the run made, as text: the old and the new version with their shares. */
  traffic(): string[] {
    const name = (id: string) =>
      id === OLD ? "old" : id === NEW ? "new" : "another";
    return this.deployments
      .slice(1)
      .map((deployment) =>
        deployment.shares
          .map((share) => `${name(share.id)}@${String(share.percentage)}`)
          .join(" "),
      );
  }

  /** Who has the traffic now. */
  live(): string {
    return this.traffic().at(-1) ?? "old@100";
  }

  /** The calls to wrangler that change something, as text. */
  changes(): string[] {
    return this.calls
      .filter((args) => args[0] === "versions")
      .map((args) => args.slice(1).join(" "));
  }
}

const waits = [5, 10, 15];

function input(cloudflare: Cloudflare, more: Partial<DeployInput> = {}) {
  return {
    commit,
    sums: sumsFor(site),
    origin,
    wrangler: cloudflare.wrangler,
    get: cloudflare.get,
    wait: cloudflare.wait,
    say: cloudflare.say,
    waits,
    locked: false,
    ...more,
  };
}

const failed = (out: string): Answer => ({ code: 1, out, record: "" });

describe("a package that matches", () => {
  test("goes live: the run ends with 0, and the new version has all the traffic", async () => {
    const cloudflare = new Cloudflare();
    expect(await deploy(input(cloudflare))).toBe(0);
    expect(cloudflare.live()).toBe("new@100");
  });

  test("gets no traffic until it has been compared with the package", async () => {
    const cloudflare = new Cloudflare();
    await deploy(input(cloudflare));
    expect(cloudflare.traffic()).toEqual(["old@100 new@0", "new@100"]);
    // Every request before the second deployment asked for the new
    // version by header, and the new version answered each one.
    const first = cloudflare.asked.slice(0, cloudflare.asked.length / 2);
    expect(first.length).toBe(5);
    for (const request of first) {
      expect(request).toEqual({
        address: request.address,
        header: `${WORKER}="${NEW}"`,
        answered: NEW,
      });
    }
  });

  test("is compared again once it is live, this time with no header", async () => {
    const cloudflare = new Cloudflare();
    await deploy(input(cloudflare));
    const second = cloudflare.asked.slice(cloudflare.asked.length / 2);
    expect(second.length).toBe(5);
    for (const request of second) {
      expect(request).toEqual({
        address: request.address,
        header: "",
        answered: NEW,
      });
    }
  });

  test("asks for every file the package lists, at the address Cloudflare serves it", async () => {
    const cloudflare = new Cloudflare();
    await deploy(input(cloudflare));
    const addresses = cloudflare.asked.slice(0, 5).map((one) => one.address);
    expect(addresses[0]).toBe("/");
    expect(addresses[1]).toBe("/short");
    expect(addresses[2]).toMatch(/^\/no-file-[0-9a-f]{32}$/);
    expect(addresses[3]).toBe("/resume.txt");
    expect(addresses[4]).toBe("/_headers");
  });

  test("runs wrangler with exactly these arguments, in this order", async () => {
    const cloudflare = new Cloudflare();
    await deploy(input(cloudflare));
    expect(cloudflare.calls).toEqual([
      ["deployments", "status", "--json"],
      ["versions", "upload", "--message", `Commit ${commit}`],
      [
        "versions",
        "deploy",
        `${OLD}@100%`,
        `${NEW}@0%`,
        "--yes",
        "--message",
        `Commit ${commit}, with no traffic, for its check`,
      ],
      [
        "versions",
        "deploy",
        `${NEW}@100%`,
        "--yes",
        "--message",
        `Commit ${commit}`,
      ],
    ]);
  });

  test("waits for nothing when both comparisons pass at once", async () => {
    const cloudflare = new Cloudflare();
    expect(await deploy(input(cloudflare))).toBe(0);
    expect(cloudflare.asked.length).toBe(10);
    expect(cloudflare.waited).toEqual([]);
  });

  test("goes live on a second run too, when the live version already holds the same files", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.versions.set(OLD, site);
    expect(await deploy(input(cloudflare))).toBe(0);
    expect(cloudflare.traffic()).toEqual(["old@100 new@0", "new@100"]);
  });

  // Routine. The lines are for a reader of the job's log.
  test("prints each step, what wrangler said, and what each comparison found", async () => {
    const cloudflare = new Cloudflare();
    await deploy(input(cloudflare));
    const compared = [
      "  https://example.test serves all 3 files as the package lists them.",
      "  An address with no file gets the 404 page, with the status 404.",
      "  The file _headers is not served.",
    ];
    expect(cloudflare.said).toEqual([
      "Asking Cloudflare which version is live.",
      `The live version is ${OLD}.`,
      "Uploading the package as a new version.",
      `  wrangler | Uploaded ${WORKER} (1.00 sec)`,
      `  wrangler | Worker Version ID: ${NEW}`,
      `The new version is ${NEW}.`,
      "Adding the new version to the deployment, with no traffic.",
      `  wrangler | Deployed ${WORKER} (0.50 sec)`,
      "Comparing the new version with the package, before it gets any traffic.",
      ...compared,
      "Sending all the traffic to the new version.",
      `  wrangler | Deployed ${WORKER} (0.50 sec)`,
      "Comparing the live site with the package.",
      ...compared,
      "The new version is live, and every file matches the package.",
    ]);
  });
});

// A change to a deployment takes a moment to reach every Cloudflare
// location. Until it does, a location answers by the deployment it knows,
// and it ignores a header that names a version it has not heard of.
describe("a change that takes a while to arrive", () => {
  test("the first comparison is tried again until the new version answers", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.lag = 12;
    expect(await deploy(input(cloudflare))).toBe(0);
    expect(cloudflare.live()).toBe("new@100");
    // Two failed tries before each comparison passed: 5 and 10 seconds.
    expect(cloudflare.waited).toEqual([5, 10, 5, 10]);
  });

  test("the new version still gets no traffic before a comparison has passed", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.lag = 12;
    await deploy(input(cloudflare));
    expect(cloudflare.traffic()).toEqual(["old@100 new@0", "new@100"]);
    const promoted = cloudflare.deployments.at(-1)?.at ?? 0;
    expect(promoted).toBe(15);
  });

  test("a change that arrives right at the last try still passes", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.lag = 30;
    expect(await deploy(input(cloudflare))).toBe(0);
    expect(cloudflare.waited).toEqual([5, 10, 15, 5, 10, 15]);
  });

  test("a change that never arrives fails after the last try, with no wait after it", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.lag = 10_000;
    expect(await deploy(input(cloudflare))).toBe(1);
    expect(cloudflare.waited).toEqual(waits);
    expect(cloudflare.traffic()).toEqual(["old@100 new@0", "old@100"]);
  });

  test("with no waits given, each comparison gets one try", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.lag = 1;
    expect(await deploy(input(cloudflare, { waits: [] }))).toBe(1);
    expect(cloudflare.waited).toEqual([]);
  });

  // Routine.
  test("each failed try prints its last line and how long the wait is", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.lag = 3;
    await deploy(input(cloudflare));
    const at = cloudflare.said.indexOf(
      "Comparing the new version with the package, before it gets any traffic.",
    );
    expect(cloudflare.said.slice(at + 1, at + 4)).toEqual([
      "  Try 1: 1 of 5 checks failed. The site does not serve the package.",
      "  A change takes a moment to reach every Cloudflare location. Trying again in 5 seconds.",
      "  https://example.test serves all 3 files as the package lists them.",
    ]);
  });
});

describe("a version that does not match the package", () => {
  const cases: [string, (cloudflare: Cloudflare) => void][] = [
    [
      "one file was changed before the upload",
      (cloudflare) => {
        cloudflare.folder = { ...site, "resume.txt": "Another resume.\n" };
      },
    ],
    [
      "one file is missing from the upload",
      (cloudflare) => {
        cloudflare.folder = without(site, "short.html");
      },
    ],
    [
      "the upload has no 404 page",
      (cloudflare) => {
        cloudflare.folder = without(site, "404.html");
      },
    ],
    [
      "Cloudflare ignores the header, so the old version answers",
      (cloudflare) => {
        cloudflare.honorsHeader = false;
      },
    ],
  ];

  test.each(cases)(
    "%s: it never gets any traffic, and the run fails",
    async (_label, arrange) => {
      const cloudflare = new Cloudflare();
      arrange(cloudflare);
      expect(await deploy(input(cloudflare))).toBe(1);
      expect(cloudflare.traffic()).toEqual(["old@100 new@0", "old@100"]);
      expect(cloudflare.live()).toBe("old@100");
    },
  );

  test.each(cases)(
    "%s: every try is used before it gives up",
    async (_label, arrange) => {
      const cloudflare = new Cloudflare();
      arrange(cloudflare);
      await deploy(input(cloudflare));
      expect(cloudflare.waited).toEqual(waits);
    },
  );

  test("the new version is taken out of the deployment, so no header can reach it", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.folder = { ...site, "resume.txt": "Another resume.\n" };
    await deploy(input(cloudflare));
    expect(cloudflare.changes().at(-1)).toBe(
      `deploy ${OLD}@100% --yes --message Back to the version before commit ${commit}`,
    );
    const answer = await cloudflare.get(`${origin}/resume.txt`, {
      [HEADER]: `${WORKER}="${NEW}"`,
    });
    expect(Buffer.from(answer.body).toString()).toBe("A resume.\n");
  });

  // Routine.
  test("the log names the file that differs and says the version got no traffic", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.folder = { ...site, "resume.txt": "Another resume.\n" };
    await deploy(input(cloudflare, { waits: [] }));
    const at = cloudflare.said.indexOf(
      "Comparing the new version with the package, before it gets any traffic.",
    );
    expect(cloudflare.said.slice(at + 1)).toEqual([
      `  /resume.txt does not match resume.txt in the package. It was sent with the hash ${hash("Another resume.\n")}. The package lists ${hash("A resume.\n")}.`,
      "  1 of 5 checks failed. The site does not serve the package.",
      "The new version does not match the package. It gets no traffic.",
      "Making sure the old version has all the traffic.",
      `  wrangler | Deployed ${WORKER} (0.50 sec)`,
      `The old version, ${OLD}, has all the traffic.`,
    ]);
  });
});

describe("a site that stops matching once the new version is live", () => {
  // Something between Cloudflare's files and a visitor changes a page,
  // and only for requests that name no version.
  const changedOnTheWay = () => {
    const cloudflare = new Cloudflare();
    cloudflare.onTheWay = (path, text) =>
      path === "index.html" ? `${text}<script>added</script>` : text;
    return cloudflare;
  };

  test("the old version is put back, and the run fails", async () => {
    const cloudflare = changedOnTheWay();
    expect(await deploy(input(cloudflare))).toBe(1);
    expect(cloudflare.traffic()).toEqual([
      "old@100 new@0",
      "new@100",
      "old@100",
    ]);
  });

  test("every try is used before the old version is put back", async () => {
    const cloudflare = changedOnTheWay();
    await deploy(input(cloudflare));
    expect(cloudflare.waited).toEqual(waits);
  });

  // Routine.
  test("the log says what differed and that the old version is back", async () => {
    const cloudflare = changedOnTheWay();
    await deploy(input(cloudflare, { waits: [] }));
    expect(cloudflare.said.slice(-5)).toEqual([
      "  1 of 5 checks failed. The site does not serve the package.",
      "The live site does not match the package.",
      "Making sure the old version has all the traffic.",
      `  wrangler | Deployed ${WORKER} (0.50 sec)`,
      `The old version, ${OLD}, has all the traffic.`,
    ]);
  });
});

// Record 34. While wrangler.jsonc holds the lock's hash, every address
// asks for a password, and the deploy has none. So it checks the lock in
// place of the files: every address in the package must answer 401, on
// the new version before it gets traffic and again once it is live.
describe("a package with the lock on", () => {
  const lockedSite = () => {
    const cloudflare = new Cloudflare();
    cloudflare.lockUploads = true;
    return cloudflare;
  };

  test("goes live when every address asks for the password, before and after it gets traffic", async () => {
    const cloudflare = lockedSite();
    expect(await deploy(input(cloudflare, { locked: true }))).toBe(0);
    expect(cloudflare.traffic()).toEqual(["old@100 new@0", "new@100"]);
    const asked = cloudflare.asked.map((one) => one.address);
    // Every file of the package, asked once with the header and once without.
    expect(asked).toHaveLength(2 * Object.keys(site).length);
    expect(cloudflare.asked.every((one) => one.answered === NEW)).toBe(true);
  });

  test("says that it checks the lock, and that the lock holds", async () => {
    const cloudflare = lockedSite();
    await deploy(input(cloudflare, { locked: true }));
    expect(cloudflare.said).toContain(
      "Checking that the new version asks for the password at every address, before it gets any traffic.",
    );
    expect(cloudflare.said).toContain(
      "Checking that the live site asks for the password at every address.",
    );
    expect(cloudflare.said.at(-1)).toBe(
      "The new version is live, and every address asks for the password.",
    );
  });

  test("a new version that leaks one address never gets traffic, and the run fails", async () => {
    const cloudflare = lockedSite();
    cloudflare.leaks = (address) => address === "/resume.txt";
    expect(await deploy(input(cloudflare, { locked: true }))).toBe(1);
    expect(cloudflare.traffic()).toEqual(["old@100 new@0", "old@100"]);
    expect(cloudflare.waited).toEqual(waits);
    expect(cloudflare.said).toContain(
      "  /resume.txt answered with the status 200 to a request with no password. It should be 401.",
    );
    expect(cloudflare.said).toContain(
      "The new version does not ask for the password at every address. It gets no traffic.",
    );
  });

  test("a live site that leaks one address gets the old version back, and the run fails", async () => {
    const cloudflare = lockedSite();
    cloudflare.leaks = (address, header) => header === "" && address === "/";
    expect(await deploy(input(cloudflare, { locked: true }))).toBe(1);
    expect(cloudflare.traffic()).toEqual([
      "old@100 new@0",
      "new@100",
      "old@100",
    ]);
    expect(cloudflare.said).toContain(
      "The live site does not ask for the password at every address.",
    );
  });

  test("a locked version fails the usual comparison, when the lock is not on in the settings", async () => {
    const cloudflare = lockedSite();
    expect(await deploy(input(cloudflare, { locked: false }))).toBe(1);
    expect(cloudflare.live()).toBe("old@100");
  });

  test("an open version fails the lock check, when the lock is on in the settings", async () => {
    const cloudflare = new Cloudflare();
    expect(await deploy(input(cloudflare, { locked: true }))).toBe(1);
    expect(cloudflare.live()).toBe("old@100");
  });
});

// A site that is in trouble has not answered the question. That is never
// read as a match.
describe("a site that gives no clear answer", () => {
  test("while the new version is compared: it gets no traffic, and the run fails", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.inTrouble = (header) => header !== "";
    expect(await deploy(input(cloudflare))).toBe(1);
    expect(cloudflare.traffic()).toEqual(["old@100 new@0", "old@100"]);
  });

  test("once the new version is live: the old version is put back, and the run fails", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.inTrouble = (header) => header === "";
    expect(await deploy(input(cloudflare))).toBe(1);
    expect(cloudflare.traffic()).toEqual([
      "old@100 new@0",
      "new@100",
      "old@100",
    ]);
  });

  test("every try of the comparison is used, and each try asks the same address three times", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.inTrouble = (header) => header !== "";
    await deploy(input(cloudflare));
    // Four tries. In each, the first address is asked three times, 2 and
    // 4 seconds apart. Between the tries are the waits of the deploy.
    expect(cloudflare.waited).toEqual([2, 4, 5, 2, 4, 10, 2, 4, 15, 2, 4]);
    expect(cloudflare.asked.length).toBe(12);
  });

  // Routine.
  test("the log says that the site was not compared", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.inTrouble = (header) => header !== "";
    await deploy(input(cloudflare, { waits: [] }));
    const at = cloudflare.said.indexOf(
      "Comparing the new version with the package, before it gets any traffic.",
    );
    expect(cloudflare.said.slice(at + 1, at + 6)).toEqual([
      "  Try 1 for /: It answered with the status 503.",
      "  Try 2 for /: It answered with the status 503.",
      "  Try 3 for /: It answered with the status 503.",
      "  No clear answer for / after 3 tries, so the site was not compared with the package.",
      "The new version does not match the package. It gets no traffic.",
    ]);
  });
});

describe("when Cloudflare does not say which version is live", () => {
  test.each([
    ["wrangler fails", failed("A request to the Cloudflare API failed.\n")],
    [
      "wrangler prints something that is not JSON",
      { code: 0, out: "Not JSON", record: "" },
    ],
    [
      "the Worker has no deployment yet",
      failed("The Worker example-site has no deployments.\n"),
    ],
  ])(
    "%s: the run fails, and nothing is uploaded or changed",
    async (_label, ran) => {
      const cloudflare = new Cloudflare();
      cloudflare.instead = (args) =>
        args[0] === "deployments" ? ran : undefined;
      expect(await deploy(input(cloudflare))).toBe(1);
      expect(cloudflare.calls).toEqual([["deployments", "status", "--json"]]);
      expect(cloudflare.asked).toEqual([]);
      expect(cloudflare.said.at(-1)).toBe("Nothing was changed.");
    },
  );

  // Wrangler prints its warnings apart from its answers. A warning must
  // not stop a deploy, and it must not be taken for the answer.
  test("a warning printed next to the answer does not get in the way", async () => {
    const cloudflare = new Cloudflare();
    const answer = JSON.stringify({
      versions: [{ version_id: OLD, percentage: 100 }],
      author_email: PRIVATE,
    });
    cloudflare.instead = (args) =>
      args[0] === "deployments"
        ? {
            code: 0,
            out: `▲ [WARNING] Something to know\n${answer}\nOne more line\n`,
            stdout: `${answer}\n`,
            record: "",
          }
        : undefined;
    expect(await deploy(input(cloudflare))).toBe(0);
    expect(cloudflare.said[1]).toBe(`The live version is ${OLD}.`);
  });

  test("the answer is read from standard output alone, whatever else was printed", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.instead = (args) =>
      args[0] === "deployments"
        ? {
            code: 0,
            // Everything printed names another version. Standard output
            // names the live one.
            out: JSON.stringify({
              versions: [{ version_id: NEW, percentage: 100 }],
            }),
            stdout: JSON.stringify({
              versions: [{ version_id: OLD, percentage: 100 }],
            }),
            record: "",
          }
        : undefined;
    await deploy(input(cloudflare, { waits: [] }));
    expect(cloudflare.said[1]).toBe(`The live version is ${OLD}.`);
  });

  test("the traffic is split between two versions: the run fails, and nothing is changed", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.versions.set(NEW, site);
    cloudflare.deployments.push({
      at: -500,
      shares: [
        { id: OLD, percentage: 50 },
        { id: NEW, percentage: 50 },
      ],
    });
    expect(await deploy(input(cloudflare))).toBe(1);
    expect(cloudflare.changes()).toEqual([]);
    expect(cloudflare.said.slice(-2)).toEqual([
      "The traffic is split between two versions, and this tool does not know which one to keep.",
      "Nothing was changed.",
    ]);
  });

  test("a version left at no traffic by an earlier run does not get in the way", async () => {
    const cloudflare = new Cloudflare();
    const stale = "55555555-5555-4555-8555-555555555555";
    cloudflare.versions.set(stale, before);
    cloudflare.deployments.push({
      at: -500,
      shares: [
        { id: OLD, percentage: 100 },
        { id: stale, percentage: 0 },
      ],
    });
    expect(await deploy(input(cloudflare))).toBe(0);
    expect(cloudflare.traffic().slice(1)).toEqual(["old@100 new@0", "new@100"]);
  });
});

describe("when the upload fails", () => {
  test("wrangler fails: the run fails, and the deployment is not touched", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.instead = (args) =>
      args[1] === "upload" ? failed("The upload failed.\n") : undefined;
    expect(await deploy(input(cloudflare))).toBe(1);
    expect(cloudflare.changes()).toEqual([`upload --message Commit ${commit}`]);
    expect(cloudflare.traffic()).toEqual([]);
    expect(cloudflare.said.at(-1)).toBe(
      "The upload failed. The live site was not changed.",
    );
  });

  test.each([
    ["wrangler records nothing", ""],
    [
      "wrangler records only the session",
      `${JSON.stringify({ type: "wrangler-session" })}\n`,
    ],
    [
      "wrangler records a version with no ID",
      `${JSON.stringify({ type: "version-upload", worker_name: WORKER, version_id: null })}\n`,
    ],
    [
      "wrangler records an ID that is not a version ID",
      `${JSON.stringify({ type: "version-upload", worker_name: WORKER, version_id: "latest" })}\n`,
    ],
    [
      "wrangler records the ID of the live version",
      `${JSON.stringify({ type: "version-upload", worker_name: WORKER, version_id: OLD })}\n`,
    ],
  ])(
    "%s: the run fails, and the deployment is not touched",
    async (_label, record) => {
      const cloudflare = new Cloudflare();
      cloudflare.instead = (args) =>
        args[1] === "upload"
          ? { code: 0, out: "Uploaded.\n", record }
          : undefined;
      expect(await deploy(input(cloudflare))).toBe(1);
      expect(cloudflare.traffic()).toEqual([]);
      expect(cloudflare.said.at(-1)).toBe("The live site was not changed.");
    },
  );
});

describe("when a change to the deployment is not confirmed", () => {
  test("adding the new version fails: the old version is given all the traffic, and the run fails", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.instead = (args) =>
      args.includes(`${NEW}@0%`) ? failed("Cloudflare is busy.\n") : undefined;
    expect(await deploy(input(cloudflare))).toBe(1);
    expect(cloudflare.asked).toEqual([]);
    expect(cloudflare.traffic()).toEqual(["old@100"]);
  });

  test("sending the traffic fails: the old version is given all the traffic, and the run fails", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.instead = (args) =>
      args.includes(`${NEW}@100%`)
        ? failed("Cloudflare is busy.\n")
        : undefined;
    expect(await deploy(input(cloudflare))).toBe(1);
    expect(cloudflare.traffic()).toEqual(["old@100 new@0", "old@100"]);
    // The live site is not compared, because the change was not confirmed.
    expect(cloudflare.asked.length).toBe(5);
  });

  test("the old version can't be put back: the run ends with 3, and says what to run by hand", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.folder = { ...site, "resume.txt": "Another resume.\n" };
    cloudflare.instead = (args) =>
      args.includes(`${OLD}@100%`) && !args.includes(`${NEW}@0%`)
        ? failed("Cloudflare is busy.\n")
        : undefined;
    expect(await deploy(input(cloudflare, { waits: [] }))).toBe(3);
    expect(cloudflare.said.slice(-4)).toEqual([
      "Making sure the old version has all the traffic.",
      "  wrangler | Cloudflare is busy.",
      "Cloudflare did not confirm that the old version has all the traffic. Look at the deployment before anything else.",
      `To put the old version back by hand, run this in the folder named site: pnpm exec wrangler versions deploy ${OLD}@100% --yes`,
    ]);
  });

  test("the old version can't be put back after the new one went live: the run ends with 3", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.onTheWay = (path, text) =>
      path === "index.html" ? `${text}<script>added</script>` : text;
    cloudflare.instead = (args) =>
      args.includes(`${OLD}@100%`) && !args.includes(`${NEW}@0%`)
        ? failed("Cloudflare is busy.\n")
        : undefined;
    expect(await deploy(input(cloudflare, { waits: [] }))).toBe(3);
    expect(cloudflare.live()).toBe("new@100");
  });
});

// The job's log is public. hide-addresses.test.ts says where wrangler can
// print the account's email address.
describe("what reaches the log", () => {
  const everything = (cloudflare: Cloudflare) => cloudflare.said.join("\n");

  test("the answer about the live version is never printed, because it names its author", async () => {
    const cloudflare = new Cloudflare();
    expect(await deploy(input(cloudflare))).toBe(0);
    expect(cloudflare.said).toContain(`The live version is ${OLD}.`);
    expect(everything(cloudflare)).not.toContain("jane");
    expect(everything(cloudflare)).not.toContain("author_email");
    expect(everything(cloudflare)).not.toContain("created_on");
  });

  test("not even when it can't be read", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.instead = (args) =>
      args[0] === "deployments"
        ? {
            code: 0,
            out: `{"author_email": "${PRIVATE}", "versions": "?"}`,
            record: "",
          }
        : undefined;
    expect(await deploy(input(cloudflare))).toBe(1);
    expect(everything(cloudflare)).not.toContain("jane");
    expect(cloudflare.said.slice(-2)).toEqual([
      "Cloudflare's answer about the live version is not in a shape this tool knows.",
      "Nothing was changed.",
    ]);
  });

  test.each([
    ["the first call", "deployments"],
    ["the upload", "upload"],
    ["a change to the deployment", "deploy"],
  ])(
    "when %s is refused and wrangler prints who is logged in, the address is hidden",
    async (_label, word) => {
      const cloudflare = new Cloudflare();
      cloudflare.instead = (args) =>
        args.includes(word)
          ? failed(
              [
                "✘ [ERROR] A request to the Cloudflare API failed. Authentication error [code: 10000]",
                `👋 You are logged in with an User API Token, associated with the email ${PRIVATE}.`,
                "┌──────────────────────────────┬──────────────────────────────────┐",
                "│ Account Name                 │ Account ID                       │",
                `│ ${PRIVATE}'s Account │ 0123456789abcdef0123456789abcdef │`,
                "",
              ].join("\n"),
            )
          : undefined;
      expect(await deploy(input(cloudflare))).not.toBe(0);
      expect(everything(cloudflare)).not.toContain("jane");
      expect(everything(cloudflare)).not.toContain("example.com");
      expect(cloudflare.said).toContain(
        "  wrangler | 👋 You are logged in with an User API Token, associated with the email [an email address].",
      );
      expect(cloudflare.said).toContain(
        "  wrangler | │ [an email address]'s Account │ 0123456789abcdef0123456789abcdef │",
      );
    },
  );

  // What wrangler 4.166.0 really printed when Cloudflare refused a made-up
  // token, for a made-up account and a made-up Worker. The color codes are
  // there although wrangler was told to print none.
  test("what a refused login really prints comes out line by line, with no color codes", async () => {
    const real = [
      "",
      "\u001b[31m✘ \u001b[41;31m[\u001b[41;97mERROR\u001b[41;31m]\u001b[0m \u001b[1mA request to the Cloudflare API (/accounts/0123456789abcdef0123456789abcdef/workers/scripts/example-worker-name/deployments) failed.\u001b[0m",
      "",
      "  Authentication error [code: 10000]",
      "",
      "",
      "📎 It looks like you are authenticating Wrangler via a custom API token set in an environment variable.",
      "Please ensure it has the correct permissions for this operation.",
      "",
      "Getting User settings...",
      "",
      "\u001b[31m✘ \u001b[41;31m[\u001b[41;97mERROR\u001b[41;31m]\u001b[0m \u001b[1mA request to the Cloudflare API (/accounts) failed.\u001b[0m",
      "",
      "  Invalid access token [code: 9109]",
      "  ",
      "  If you think this is a bug, please open an issue at: \u001b[4mhttps://github.com/cloudflare/workers-sdk/issues/new/choose\u001b[0m",
      "",
      "",
      '🪵  Logs were written to "/home/runner/.config/.wrangler/logs/wrangler-2026-12-05_08-56-22_745.log"',
    ].join("\n");
    const cloudflare = new Cloudflare();
    cloudflare.instead = (args) =>
      args[0] === "deployments" ? failed(real) : undefined;
    expect(await deploy(input(cloudflare))).toBe(1);
    expect(cloudflare.said).toEqual([
      "Asking Cloudflare which version is live.",
      "  wrangler | ✘ [ERROR] A request to the Cloudflare API (/accounts/0123456789abcdef0123456789abcdef/workers/scripts/example-worker-name/deployments) failed.",
      "  wrangler |   Authentication error [code: 10000]",
      "  wrangler | 📎 It looks like you are authenticating Wrangler via a custom API token set in an environment variable.",
      "  wrangler | Please ensure it has the correct permissions for this operation.",
      "  wrangler | Getting User settings...",
      "  wrangler | ✘ [ERROR] A request to the Cloudflare API (/accounts) failed.",
      "  wrangler |   Invalid access token [code: 9109]",
      "  wrangler |   If you think this is a bug, please open an issue at: https://github.com/cloudflare/workers-sdk/issues/new/choose",
      '  wrangler | 🪵  Logs were written to "/home/runner/.config/.wrangler/logs/wrangler-2026-12-05_08-56-22_745.log"',
      "Cloudflare did not say which version is live.",
      "Nothing was changed.",
    ]);
  });

  // GitHub reads a line that starts with two colons as a command, such as
  // one that marks the run as failed or stops later lines from being read.
  test("a line from wrangler can't act as a command to GitHub's log", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.instead = (args) =>
      args[1] === "upload"
        ? failed("::error::Made up\n   ::stop-commands::x\n##[group]Made up\n")
        : undefined;
    await deploy(input(cloudflare));
    expect(cloudflare.said).toContain("  wrangler | ::error::Made up");
    expect(cloudflare.said).toContain("  wrangler |    ::stop-commands::x");
    for (const line of cloudflare.said) {
      expect(line.trimStart().startsWith("::")).toBe(false);
      expect(line.trimStart().startsWith("##[")).toBe(false);
    }
  });

  test("every line from wrangler is marked as wrangler's, and empty lines are dropped", async () => {
    const cloudflare = new Cloudflare();
    cloudflare.instead = (args) =>
      args[1] === "upload"
        ? failed("\n ⛅️ wrangler 4.166.0\n\n\r\nTotal Upload: 1 KiB\r\n")
        : undefined;
    await deploy(input(cloudflare));
    expect(cloudflare.said.slice(2, 5)).toEqual([
      "Uploading the package as a new version.",
      "  wrangler |  ⛅️ wrangler 4.166.0",
      "  wrangler | Total Upload: 1 KiB",
    ]);
  });
});

describe("input that can't be used", () => {
  test.each([
    ["an empty list of hashes", { sums: "" }],
    ["a list that is not in the packager's shape", { sums: "not a list\n" }],
    ["a site with a path", { origin: "https://example.test/path" }],
    ["a site that is not an address", { origin: "example.test" }],
    ["a short commit ID", { commit: "0123456" }],
    ["a commit ID with a capital letter", { commit: commit.toUpperCase() }],
  ])(
    "%s: the run ends with 2, and Cloudflare is not asked anything",
    async (_label, more) => {
      const cloudflare = new Cloudflare();
      expect(await deploy(input(cloudflare, more))).toBe(2);
      expect(cloudflare.calls).toEqual([]);
      expect(cloudflare.asked).toEqual([]);
      expect(cloudflare.said.at(-1)).toBe("Nothing was changed.");
    },
  );
});

describe("reading which version is live", () => {
  const status = (versions: unknown) =>
    JSON.stringify({ id: "a-deployment", author_email: PRIVATE, versions });

  test("one version with all the traffic", () => {
    expect(liveVersion(status([{ version_id: OLD, percentage: 100 }]))).toEqual(
      {
        ok: true,
        id: OLD,
      },
    );
  });

  test("one version with all the traffic and one with none: the one with all of it", () => {
    expect(
      liveVersion(
        status([
          { version_id: NEW, percentage: 0 },
          { version_id: OLD, percentage: 100 },
        ]),
      ),
    ).toEqual({ ok: true, id: OLD });
  });

  test("lines before and after the answer are fine, as long as the answer is whole", () => {
    const answer = JSON.stringify(
      { versions: [{ version_id: OLD, percentage: 100 }] },
      null,
      2,
    );
    expect(
      liveVersion(`A line before the answer.\n${answer}\nA line after it.\n`),
    ).toEqual({ ok: true, id: OLD });
    expect(liveVersion(`\n\n${answer}\n\n`)).toEqual({ ok: true, id: OLD });
  });

  test("two versions that share the traffic are refused", () => {
    expect(
      liveVersion(
        status([
          { version_id: OLD, percentage: 90 },
          { version_id: NEW, percentage: 10 },
        ]),
      ),
    ).toEqual({
      ok: false,
      why: "The traffic is split between two versions, and this tool does not know which one to keep.",
    });
  });

  test.each([
    ["text that is not JSON", "Not JSON"],
    [
      "two answers, one after the other",
      `${JSON.stringify({ versions: [{ version_id: OLD, percentage: 100 }] }, null, 2)}\n`.repeat(
        2,
      ),
    ],
    ["an answer that is cut short", '{\n  "versions": [\n'],
    ["a list", "[]"],
    ["nothing", ""],
    ["no versions", status([])],
    ["versions that are not a list", status("one")],
    ["a version with no ID", status([{ percentage: 100 }])],
    [
      "an ID that is not a version ID",
      status([{ version_id: "latest", percentage: 100 }]),
    ],
    [
      "an ID with a line break in it",
      status([{ version_id: `${OLD}\n`, percentage: 100 }]),
    ],
    [
      "an ID with capital letters",
      status([{ version_id: OLD.replace("1", "A"), percentage: 100 }]),
    ],
    [
      "a share that is not a number",
      status([{ version_id: OLD, percentage: "100" }]),
    ],
    [
      "shares that do not add up to 100",
      status([{ version_id: OLD, percentage: 60 }]),
    ],
    [
      "three versions",
      status([
        { version_id: OLD, percentage: 100 },
        { version_id: NEW, percentage: 0 },
        { version_id: NEW.replaceAll("2", "4"), percentage: 0 },
      ]),
    ],
    [
      "the same version twice",
      status([
        { version_id: OLD, percentage: 100 },
        { version_id: OLD, percentage: 0 },
      ]),
    ],
  ])(
    "%s is refused, and the reason holds nothing from the answer",
    (_label, text) => {
      expect(liveVersion(text)).toEqual({
        ok: false,
        why: "Cloudflare's answer about the live version is not in a shape this tool knows.",
      });
    },
  );
});

describe("reading the version an upload made", () => {
  const line = (entry: unknown) => `${JSON.stringify(entry)}\n`;
  const session = line({ type: "wrangler-session", version: 1 });
  const upload = (more: Record<string, unknown> = {}) =>
    line({
      type: "version-upload",
      version: 1,
      worker_name: WORKER,
      version_id: NEW,
      ...more,
    });

  test("the version's ID and the Worker's name, from the one line that records an upload", () => {
    expect(uploadedVersion(session + upload())).toEqual({
      ok: true,
      id: NEW,
      worker: WORKER,
    });
    expect(uploadedVersion(upload())).toEqual({
      ok: true,
      id: NEW,
      worker: WORKER,
    });
  });

  // The two lines wrangler 4.166.0 really wrote for a dry run of this
  // site's upload, with a version ID put where a dry run has none.
  test("the record a real run writes, with keys this tool does not use", () => {
    const real = [
      '{"type":"wrangler-session","version":1,"wrangler_version":"4.166.0","command_line_args":["versions","upload","--message","Commit 0123"],"log_file_path":"/home/runner/.config/.wrangler/logs/wrangler-2026-12-05_08-56-11_612.log","timestamp":"2026-12-05T08:56:11.662Z"}',
      `{"type":"version-upload","version":1,"worker_name":"jeremiahcarreon-com","worker_tag":null,"version_id":"${NEW}","worker_name_overridden":false,"bundle_size":{"raw_bytes":456,"gzip_bytes":313},"timestamp":"2026-12-05T08:56:11.802Z"}`,
      "",
    ].join("\n");
    expect(uploadedVersion(real)).toEqual({
      ok: true,
      id: NEW,
      worker: "jeremiahcarreon-com",
    });
  });

  test("a failed command leaves a record of its own kind, and that is not an upload", () => {
    const real =
      '{"type":"command-failed","version":1,"code":9109,"message":"A request to the Cloudflare API (/accounts) failed.","timestamp":"2026-12-05T08:56:23.243Z"}\n';
    expect(uploadedVersion(session + real)).toEqual({
      ok: false,
      why: "Wrangler did not record a new version.",
    });
  });

  test.each([
    ["nothing", ""],
    ["the session alone", session],
    [
      "a record of a deployment, not of an upload",
      line({ type: "version-deploy", version_id: NEW }),
    ],
  ])("%s: no version", (_label, record) => {
    expect(uploadedVersion(record)).toEqual({
      ok: false,
      why: "Wrangler did not record a new version.",
    });
  });

  // Wrangler asks before it uploads over settings that were changed in
  // the dashboard. A job can't answer, so wrangler stops, and it records
  // an upload with no version.
  test("an upload that made no version: the reason says where to look", () => {
    expect(uploadedVersion(session + upload({ version_id: null }))).toEqual({
      ok: false,
      why: "Wrangler made no new version. It stops like this when the Worker was changed outside of it, in Cloudflare's dashboard.",
    });
  });

  test.each([
    ["two uploads", upload() + upload()],
    ["a line that is not JSON", `${session}Not JSON\n${upload()}`],
    ["a line that is a list", `[]\n${upload()}`],
    ["an ID that is not a version ID", upload({ version_id: "latest" })],
    ["an ID with something after it", upload({ version_id: `${NEW}"; x="` })],
    ["no Worker name", upload({ worker_name: null })],
    ["a Worker name with a quote in it", upload({ worker_name: 'a"b' })],
    ["a Worker name with a space in it", upload({ worker_name: "a b" })],
    ["a Worker name with a capital letter", upload({ worker_name: "Example" })],
    ["a Worker name with a line break in it", upload({ worker_name: "a\nb" })],
  ])(
    "%s: refused, so nothing odd goes into a command or a header",
    (_label, record) => {
      expect(uploadedVersion(record)).toEqual({
        ok: false,
        why: "Wrangler's record of the upload is not in a shape this tool knows.",
      });
    },
  );
});
