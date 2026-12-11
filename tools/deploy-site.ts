// Deploys the unpacked package to Cloudflare, and compares the site with
// the package before and after the new version gets traffic.
//
//   node tools/deploy-site.ts <SHA256SUMS file> <origin> [--waits 5,10,15,30,60]
//
// The list is the file named SHA256SUMS from the package. The origin is
// the site, such as https://jeremiahcarreon.com. The folder that gets
// uploaded is the one site/wrangler.jsonc names, and unpack-site.ts has
// already filled it from the package.
//
// It needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the
// environment. It hands them to Cloudflare's tool, wrangler, and prints
// neither. If wrangler prints one, it is taken out before the line is
// printed.
//
// --waits says how many seconds to wait before each new try of a
// comparison. A change to a deployment takes a moment to reach every
// Cloudflare location.
//
// It exits with 0 when the new version is live and matches the package.
// It exits with 1 when the deploy failed and the old version has all the
// traffic. It exits with 2 when it could not start. It exits with 3 when
// the deploy failed and Cloudflare did not confirm that the old version
// is back.
//
// While site/wrangler.jsonc locks the site behind a password, the
// comparisons check the lock in place of the files. Record 34 says why.
//
// The steps are in deploy.ts.

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deploy, type Ran } from "./deploy.ts";
import { hideValues } from "./hide-addresses.ts";
import { requestBytesWithin } from "./request.ts";
import { lockIsOn } from "./site-lock.ts";

const USAGE =
  "Give the list of hashes and the site, like: node tools/deploy-site.ts SHA256SUMS https://example.com [--waits 5,10,15,30,60]";

const NOT_SET_UP =
  "This job holds no Cloudflare token yet, so nothing was deployed. Add CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID as secrets of the environment named production, and then run this job again.";

// Six tries of each comparison, over two minutes.
const DEFAULT_WAITS = [5, 10, 15, 30, 60];

// Wrangler reads site/wrangler.jsonc from the folder it runs in.
const SITE = join(import.meta.dirname, "..", "site");

// Five minutes for one run of wrangler.
const TIME_LIMIT = 5 * 60 * 1000;

/** The waits named with --waits, or the usual ones. Undefined if they are not in shape. */
function waitsFrom(rest: string[]): number[] | undefined {
  if (rest.length === 0) return DEFAULT_WAITS;
  const [flag, value = "", ...more] = rest;
  if (flag !== "--waits" || more.length > 0) return undefined;
  if (!/^\d{1,3}(,\d{1,3})*$/.test(value)) return undefined;
  const waits = value.split(",").map(Number);
  // At most ten waits, of at most ten minutes each.
  if (waits.length > 10 || waits.some((wait) => wait > 600)) return undefined;
  return waits;
}

function textOf(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** A way to run wrangler that keeps each run's record in a file of its own. */
function wranglerIn(scratch: string) {
  let runs = 0;
  return (args: string[]): Promise<Ran> => {
    runs += 1;
    const recordFile = join(scratch, `record-${String(runs)}.txt`);
    return new Promise((resolve) => {
      let out = "";
      let stdout = "";
      const child = spawn("pnpm", ["exec", "wrangler", ...args], {
        cwd: SITE,
        env: {
          ...process.env,
          // Wrangler sends Cloudflare nothing about its use.
          WRANGLER_SEND_METRICS: "false",
          // It writes what it did here, one JSON entry on each line.
          WRANGLER_OUTPUT_FILE_PATH: recordFile,
          NO_COLOR: "1",
          FORCE_COLOR: "0",
        },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: TIME_LIMIT,
      });
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        out += chunk;
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => (out += chunk));
      child.on("error", () => {
        resolve({
          code: 127,
          out: "pnpm could not be started.\n",
          stdout: "",
          record: "",
        });
      });
      child.on("close", (code) => {
        resolve({
          // No exit code means it was stopped, by the time limit or from
          // outside.
          code: code ?? 124,
          // Wrangler prints the account's ID in the address of a request
          // that failed. Neither that nor the token may reach the log.
          out: hideValues(
            code === null ? `${out}\nwrangler was stopped.\n` : out,
            {
              "the Cloudflare token": process.env.CLOUDFLARE_API_TOKEN ?? "",
              "the Cloudflare account ID":
                process.env.CLOUDFLARE_ACCOUNT_ID ?? "",
            },
          ),
          // The flow reads answers from this, and never prints it.
          stdout,
          record: textOf(recordFile) ?? "",
        });
      });
    });
  };
}

function commitNow(): string | undefined {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
}

const [sumsFile, origin, ...rest] = process.argv.slice(2);
const waits = waitsFrom(rest);
const sums = sumsFile === undefined ? undefined : textOf(sumsFile);
// The same settings wrangler uploads with say whether the site is locked.
const locked = lockIsOn(textOf(join(SITE, "wrangler.jsonc")) ?? "");

if (sums === undefined || origin === undefined || waits === undefined) {
  console.error(USAGE);
  process.exitCode = 2;
} else if (locked === undefined) {
  console.error(
    "site/wrangler.jsonc can't be read, so it is not clear whether the site is locked. Nothing was deployed.",
  );
  process.exitCode = 2;
} else if (
  !process.env.CLOUDFLARE_API_TOKEN ||
  !process.env.CLOUDFLARE_ACCOUNT_ID
) {
  // A secret that is not there reaches a job as an empty value.
  console.error(NOT_SET_UP);
  process.exitCode = 2;
} else {
  const scratch = mkdtempSync(join(tmpdir(), "deploy-site-"));
  if (locked) {
    console.log(
      "The lock is on in site/wrangler.jsonc. So every address must ask for the password, and the files are not compared.",
    );
  }
  try {
    process.exitCode = await deploy({
      locked,
      // A commit that git can't name fails the check in deploy.ts.
      commit: commitNow() ?? "",
      sums,
      origin,
      wrangler: wranglerIn(scratch),
      // Ten seconds for one whole answer.
      get: requestBytesWithin(10_000),
      wait: (seconds) => sleep(seconds * 1000),
      say: (line) => {
        console.log(line);
      },
      waits,
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
