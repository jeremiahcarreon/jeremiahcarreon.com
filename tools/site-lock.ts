// The lock in front of the whole site, as the deploy sees it. Record 34
// says why it is there.
//
// While site/wrangler.jsonc holds the hash of a password, every address
// answers 401 to a request with no password. The deploy has no password,
// so it can't compare the files. It checks the lock in their place: every
// address in the package must answer 401. One that answers with anything
// else has got past the lock.

import {
  addressOf,
  filesIn,
  inputProblem,
  type LiveCheckInput,
  type LiveCheckResult,
} from "./live-files.ts";

// The name of the hash in the settings. An empty value opens the site.
const HASH_NAME = "LOCK_PASSWORD_SHA256";

// Three tries, with these waits between them, as for the files.
const WAITS = [2000, 4000];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether the settings turn the lock on: true for a hash that is not
 * empty, false for an empty one or none. Undefined when it can't tell.
 *
 * The file is JSON with two extras. A note is a whole line that starts
 * with two slashes. The last entry in a list may end with a comma.
 */
export function lockIsOn(settings: string): boolean | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      settings
        .split("\n")
        .filter((line) => !line.trimStart().startsWith("//"))
        .join("\n")
        .replace(/,(\s*[}\]])/g, "$1"),
    );
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  if (parsed.vars === undefined) return false;
  if (!isRecord(parsed.vars)) return undefined;
  const hash = parsed.vars[HASH_NAME];
  if (hash === undefined) return false;
  if (typeof hash !== "string") return undefined;
  return hash !== "";
}

/**
 * Asks for every file in the package with no password, at the address
 * Cloudflare would serve it, and expects 401 for each. It also asks for
 * an address with no file. It never follows a redirect.
 */
export async function checkLockedFiles(
  input: LiveCheckInput,
): Promise<LiveCheckResult> {
  const problem = inputProblem(input.sums, input.origin);
  const files = filesIn(input.sums);
  if (problem !== undefined || !files) {
    return { exitCode: 2, lines: [problem ?? "The list can't be read."] };
  }

  const tries: string[] = [];
  const problems: string[] = [];

  for (const [path, listed] of files) {
    const address =
      addressOf(path) ??
      // A long address that no site would hold by chance.
      (path === "404.html" ? `/no-file-${listed.slice(0, 32)}` : `/${path}`);

    let status: number | undefined;
    for (let attempt = 1; attempt <= WAITS.length + 1; attempt += 1) {
      let reason: string;
      try {
        const answer = await input.get(
          `${input.origin}${address}`,
          input.headers,
        );
        // A server in trouble, or one that asks for patience, has not
        // answered the question.
        if (answer.status < 500 && answer.status !== 429) {
          status = answer.status;
          break;
        }
        reason = `It answered with the status ${String(answer.status)}.`;
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error);
      }
      tries.push(`Try ${String(attempt)} for ${address}: ${reason}`);
      const wait = WAITS[attempt - 1];
      if (wait !== undefined) await input.wait(wait);
    }

    if (status === undefined) {
      return {
        exitCode: 2,
        lines: [
          ...tries,
          `No clear answer for ${address} after ${String(WAITS.length + 1)} tries, so the lock was not checked.`,
        ],
      };
    }
    if (status !== 401) {
      problems.push(
        `${address} answered with the status ${String(status)} to a request with no password. It should be 401.`,
      );
    }
  }

  if (problems.length > 0) {
    return {
      exitCode: 1,
      lines: [
        ...tries,
        ...problems,
        `${String(problems.length)} of ${String(files.size)} addresses did not ask for the password. The site is not locked.`,
      ],
    };
  }
  return {
    exitCode: 0,
    lines: [
      ...tries,
      `Every address of the package's ${String(files.size)} files at ${input.origin} asks for the password.`,
    ],
  };
}
