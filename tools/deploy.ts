// Sends a package to Cloudflare, and checks it before and after it gets
// traffic.
//
//   1. Ask which version is live.
//   2. Upload the package as a new version.
//   3. Add the new version to the deployment with no traffic.
//   4. Compare it with the package. A request can ask for one version by
//      header, as long as that version is in the deployment.
//   5. Send it all the traffic.
//   6. Compare the live site with the package.
//
// If anything fails after step 2, the old version is given all the
// traffic again, and the run fails.
//
// While the site is locked behind a password, steps 4 and 6 check the
// lock in place of the files: every address must answer 401 with no
// password. site-lock.ts holds that check.
//
// This file holds the steps and no more. deploy-site.ts hands it a way to
// run Cloudflare's tool, wrangler, and a way to ask the site for a file.
//
// The job's log is public. Wrangler can print the email address of the
// Cloudflare account, so every line of its output is printed through
// hideAddresses, and its answer about the live version is never printed.

import { hideAddresses } from "./hide-addresses.ts";
import { checkLiveFiles, inputProblem, type GetBytes } from "./live-files.ts";
import { checkLockedFiles } from "./site-lock.ts";

/** What one run of Cloudflare's tool, wrangler, gave back. */
export interface Ran {
  /** Its exit code. */
  code: number;
  /** Everything it printed. */
  out: string;
  /** What it printed on standard output alone. Its warnings are not in this. */
  stdout: string;
  /** What it wrote to its record file during this run. */
  record: string;
}

export interface DeployInput {
  /** The commit the package was built from. */
  commit: string;
  /** The list of hashes from the package, the file named SHA256SUMS. */
  sums: string;
  /** Where the site is served, such as https://jeremiahcarreon.com. */
  origin: string;
  /** Runs wrangler with these arguments. */
  wrangler: (args: string[]) => Promise<Ran>;
  /** One request to the site. */
  get: GetBytes;
  /** Waits this many seconds. */
  wait: (seconds: number) => Promise<void>;
  /** Prints one line. */
  say: (line: string) => void;
  /** How long to wait before each new try of a whole comparison, in seconds. */
  waits: readonly number[];
  /**
   * True while the site's settings lock it behind a password. The deploy
   * has no password, so it then checks that every address asks for one,
   * in place of comparing the files. Record 34 says why.
   */
  locked: boolean;
}

export type Found<T> = ({ ok: true } & T) | { ok: false; why: string };

// A request names the version it wants with this header.
const VERSION_HEADER = "Cloudflare-Workers-Version-Overrides";

// These three go into commands and into a header, so each is held to its
// exact form.
const FULL_COMMIT = /^[0-9a-f]{40}$/;
const VERSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WORKER_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The version that has all the traffic, from what "wrangler deployments
 * status --json" prints on standard output. The reason for a refusal
 * holds nothing from that answer.
 *
 * Wrangler prints the answer over several lines, from a line that is one
 * opening brace to a line that is one closing brace. Other lines before
 * and after it are let be.
 */
export function liveVersion(printed: string): Found<{ id: string }> {
  const unknown: Found<{ id: string }> = {
    ok: false,
    why: "Cloudflare's answer about the live version is not in a shape this tool knows.",
  };

  const lines = printed.split(/\r?\n/);
  const from = lines.indexOf("{");
  const to = lines.lastIndexOf("}");
  let answer: unknown;
  try {
    // An answer on one line has no such pair of lines, and is read whole.
    answer = JSON.parse(
      from >= 0 && to > from ? lines.slice(from, to + 1).join("\n") : printed,
    );
  } catch {
    return unknown;
  }
  if (!isRecord(answer) || !Array.isArray(answer.versions)) return unknown;

  const shares: { id: string; percentage: number }[] = [];
  for (const one of answer.versions as unknown[]) {
    if (!isRecord(one)) return unknown;
    const { version_id: id, percentage } = one;
    if (typeof id !== "string" || !VERSION_ID.test(id)) return unknown;
    if (typeof percentage !== "number") return unknown;
    if (!(percentage >= 0 && percentage <= 100)) return unknown;
    shares.push({ id, percentage });
  }

  // One version, or two that are not the same, with shares that add up.
  if (shares.length < 1 || shares.length > 2) return unknown;
  if (new Set(shares.map((share) => share.id)).size !== shares.length) {
    return unknown;
  }
  if (shares.reduce((sum, share) => sum + share.percentage, 0) !== 100) {
    return unknown;
  }

  const full = shares.find((share) => share.percentage === 100);
  if (!full) {
    return {
      ok: false,
      why: "The traffic is split between two versions, and this tool does not know which one to keep.",
    };
  }
  return { ok: true, id: full.id };
}

/**
 * The version an upload made, from the record file that wrangler writes
 * during "wrangler versions upload". The file holds one JSON entry on
 * each line, and exactly one of them records an upload.
 */
export function uploadedVersion(
  record: string,
): Found<{ id: string; worker: string }> {
  const unknown: Found<{ id: string; worker: string }> = {
    ok: false,
    why: "Wrangler's record of the upload is not in a shape this tool knows.",
  };

  const uploads: Record<string, unknown>[] = [];
  for (const line of record.split("\n")) {
    if (line.trim() === "") continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      return unknown;
    }
    if (!isRecord(entry)) return unknown;
    if (entry.type === "version-upload") uploads.push(entry);
  }

  const [upload] = uploads;
  if (upload === undefined) {
    return { ok: false, why: "Wrangler did not record a new version." };
  }
  if (uploads.length > 1) return unknown;

  const { version_id: id, worker_name: worker } = upload;
  if (id === null) {
    // Wrangler asks before it uploads over settings that were changed in
    // the dashboard. A job can't answer, so it stops with no version.
    return {
      ok: false,
      why: "Wrangler made no new version. It stops like this when the Worker was changed outside of it, in Cloudflare's dashboard.",
    };
  }
  if (typeof id !== "string" || !VERSION_ID.test(id)) return unknown;
  if (typeof worker !== "string" || !WORKER_NAME.test(worker)) return unknown;
  return { ok: true, id, worker };
}

/**
 * Deploys the package.
 *
 * It ends with 0 when the new version is live and matches the package. It
 * ends with 1 when it failed and the old version has all the traffic. It
 * ends with 2 when it could not start. It ends with 3 when it failed and
 * Cloudflare did not confirm that the old version is back.
 */
export async function deploy(input: DeployInput): Promise<number> {
  const { commit, sums, origin, wrangler, say } = input;

  /** Prints what wrangler printed: marked as wrangler's, with no address in it. */
  const relay = (out: string) => {
    for (const line of hideAddresses(out).split(/\r\n|\r|\n/)) {
      // The mark at the front also keeps GitHub from reading a line as a
      // command to its log.
      if (line.trim() !== "") say(`  wrangler | ${line}`);
    }
  };

  const problem = FULL_COMMIT.test(commit)
    ? inputProblem(sums, origin)
    : "The commit is not a full commit ID.";
  if (problem !== undefined) {
    say(problem);
    say("Nothing was changed.");
    return 2;
  }

  // 1. Which version is live?
  say("Asking Cloudflare which version is live.");
  const status = await wrangler(["deployments", "status", "--json"]);
  if (status.code !== 0) {
    relay(status.out);
    say("Cloudflare did not say which version is live.");
    say("Nothing was changed.");
    return 1;
  }
  // The answer names the address of whoever made the deployment, so it is
  // read here and never printed.
  const live = liveVersion(status.stdout);
  if (!live.ok) {
    say(live.why);
    say("Nothing was changed.");
    return 1;
  }
  const old = live.id;
  say(`The live version is ${old}.`);

  // 2. Upload.
  say("Uploading the package as a new version.");
  const upload = await wrangler([
    "versions",
    "upload",
    "--message",
    `Commit ${commit}`,
  ]);
  relay(upload.out);
  if (upload.code !== 0) {
    say("The upload failed. The live site was not changed.");
    return 1;
  }
  const made = uploadedVersion(upload.record);
  if (!made.ok || made.id === old) {
    say(
      made.ok
        ? "Wrangler recorded the live version's own ID for the upload."
        : made.why,
    );
    say("The live site was not changed.");
    return 1;
  }
  say(`The new version is ${made.id}.`);

  /** Gives the old version all the traffic, after a failure. */
  const putBack = async (): Promise<number> => {
    say("Making sure the old version has all the traffic.");
    const back = await wrangler([
      "versions",
      "deploy",
      `${old}@100%`,
      "--yes",
      "--message",
      `Back to the version before commit ${commit}`,
    ]);
    relay(back.out);
    if (back.code === 0) {
      say(`The old version, ${old}, has all the traffic.`);
      return 1;
    }
    say(
      "Cloudflare did not confirm that the old version has all the traffic. Look at the deployment before anything else.",
    );
    say(
      `To put the old version back by hand, run this in the folder named site: pnpm exec wrangler versions deploy ${old}@100% --yes`,
    );
    return 3;
  };

  /**
   * Compares the site with the package. A change to a deployment takes a
   * moment to reach every Cloudflare location, so a comparison that fails
   * is tried again after each of the waits.
   */
  const matches = async (headers: Record<string, string>) => {
    for (let round = 0; ; round += 1) {
      const check = input.locked ? checkLockedFiles : checkLiveFiles;
      const result = await check({
        sums,
        origin,
        headers,
        get: input.get,
        wait: (milliseconds) => input.wait(milliseconds / 1000),
      });
      const wait = input.waits[round];
      if (result.exitCode === 0 || wait === undefined) {
        for (const line of result.lines) say(`  ${line}`);
        return result.exitCode === 0;
      }
      say(`  Try ${String(round + 1)}: ${result.lines.at(-1) ?? ""}`);
      say(
        `  A change takes a moment to reach every Cloudflare location. Trying again in ${String(wait)} ${wait === 1 ? "second" : "seconds"}.`,
      );
      await input.wait(wait);
    }
  };

  // 3. Into the deployment, with no traffic.
  say("Adding the new version to the deployment, with no traffic.");
  const added = await wrangler([
    "versions",
    "deploy",
    `${old}@100%`,
    `${made.id}@0%`,
    "--yes",
    "--message",
    `Commit ${commit}, with no traffic, for its check`,
  ]);
  relay(added.out);
  if (added.code !== 0) {
    say("Cloudflare did not confirm that the new version was added.");
    return putBack();
  }

  // 4. Compare, asking for the new version by header.
  // With the lock on, every address must ask for the password instead.
  const { locked } = input;
  say(
    locked
      ? "Checking that the new version asks for the password at every address, before it gets any traffic."
      : "Comparing the new version with the package, before it gets any traffic.",
  );
  if (!(await matches({ [VERSION_HEADER]: `${made.worker}="${made.id}"` }))) {
    say(
      locked
        ? "The new version does not ask for the password at every address. It gets no traffic."
        : "The new version does not match the package. It gets no traffic.",
    );
    return putBack();
  }

  // 5. All the traffic.
  say("Sending all the traffic to the new version.");
  const sent = await wrangler([
    "versions",
    "deploy",
    `${made.id}@100%`,
    "--yes",
    "--message",
    `Commit ${commit}`,
  ]);
  relay(sent.out);
  if (sent.code !== 0) {
    say("Cloudflare did not confirm that the new version has the traffic.");
    return putBack();
  }

  // 6. Compare again, as any visitor would ask.
  say(
    locked
      ? "Checking that the live site asks for the password at every address."
      : "Comparing the live site with the package.",
  );
  if (!(await matches({}))) {
    say(
      locked
        ? "The live site does not ask for the password at every address."
        : "The live site does not match the package.",
    );
    return putBack();
  }

  say(
    locked
      ? "The new version is live, and every address asks for the password."
      : "The new version is live, and every file matches the package.",
  );
  return 0;
}
