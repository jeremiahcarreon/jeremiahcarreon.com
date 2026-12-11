// Compares what a site serves with the list of hashes in a built package,
// file by file. The deploy runs it before a new version gets any traffic,
// and anyone can run it against the live site.
//
// It has to know where Cloudflare serves each file. site/wrangler.jsonc
// sets those rules, and tests/serving.spec.ts in the site shows them at
// work.

import { createHash } from "node:crypto";

/** One request. It gives the status and the body as bytes, or fails if no answer came. */
export type GetBytes = (
  url: string,
  headers: Record<string, string>,
) => Promise<{ status: number; body: Uint8Array }>;

export interface LiveCheckInput {
  /** The list of hashes from the package, the file named SHA256SUMS. */
  sums: string;
  /** Where the site is served, such as https://jeremiahcarreon.com. */
  origin: string;
  /** Sent with every request. The deploy uses one to ask for a single version. */
  headers: Record<string, string>;
  get: GetBytes;
  /** Waits this many milliseconds between tries. */
  wait: (milliseconds: number) => Promise<void>;
}

export interface LiveCheckResult {
  /** 0: every file matches. 1: something differs. 2: it could not be checked. */
  exitCode: number;
  /** What to print. */
  lines: string[];
}

// One line of the list, as the packager writes it: a SHA-256 in small hex
// letters, two spaces, and a plain path.
const LINE = /^([0-9a-f]{64}) {2}([A-Za-z0-9._/-]+)$/;

// Cloudflare reads these two as settings and does not serve them.
const NOT_SERVED = new Set(["_headers", "_redirects"]);

// An address with no file gets this page, with the status 404.
const NOT_FOUND_PAGE = "404.html";

// Three tries, with these waits between them.
const WAITS = [2000, 4000];

const BAD_LIST = "The list of hashes is not in the shape the packager writes.";
const BAD_ORIGIN =
  "Give the site as an origin, like https://example.com, with no path.";

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * Where Cloudflare serves a file of the package: short.html at /short, and
 * index.html at /. A file with no address of its own gives undefined.
 */
export function addressOf(path: string): string | undefined {
  if (NOT_SERVED.has(path) || path === NOT_FOUND_PAGE) return undefined;
  if (path === "index.html") return "/";
  if (path.endsWith("/index.html")) {
    return `/${path.slice(0, -"/index.html".length)}`;
  }
  if (path.endsWith(".html")) return `/${path.slice(0, -".html".length)}`;
  return `/${path}`;
}

/** The files in the list, each with its hash. Undefined if the list is not in shape. */
export function filesIn(sums: string): Map<string, string> | undefined {
  // An empty list is refused. The check can't pass on nothing.
  if (!sums.endsWith("\n")) return undefined;
  const files = new Map<string, string>();
  for (const line of sums.slice(0, -1).split("\n")) {
    const match = LINE.exec(line);
    if (!match) return undefined;
    const [, hash = "", path = ""] = match;
    // A path stays inside the site: no part of it is empty, ".", or "..".
    if (path.split("/").some((part) => [".", "..", ""].includes(part))) {
      return undefined;
    }
    if (files.has(path)) return undefined;
    files.set(path, hash);
  }
  return files;
}

/** True for an origin and nothing more: no path, no query, no name and password. */
function isOrigin(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  return ["https:", "http:"].includes(url.protocol) && url.origin === text;
}

/**
 * What is wrong with a list and an origin, if anything. The deploy asks
 * this before it changes anything, so a bad one is found at the start.
 */
export function inputProblem(sums: string, origin: string): string | undefined {
  if (!isOrigin(origin)) return BAD_ORIGIN;
  if (!filesIn(sums)) return BAD_LIST;
  return undefined;
}

/**
 * Compares the site with the list. It asks for each file once, at the
 * address Cloudflare serves it, and never follows a redirect. It stops at
 * the first address that gives no clear answer after three tries.
 */
export async function checkLiveFiles(
  input: LiveCheckInput,
): Promise<LiveCheckResult> {
  const problem = inputProblem(input.sums, input.origin);
  const files = filesIn(input.sums);
  if (problem !== undefined || !files) {
    return { exitCode: 2, lines: [problem ?? BAD_LIST] };
  }

  const tries: string[] = [];

  /** One address, tried up to three times. Undefined if no clear answer came. */
  const ask = async (address: string) => {
    for (let attempt = 1; attempt <= WAITS.length + 1; attempt += 1) {
      let reason: string;
      try {
        const answer = await input.get(
          `${input.origin}${address}`,
          input.headers,
        );
        // A server in trouble, or one that asks for patience, has not
        // answered the question.
        if (answer.status < 500 && answer.status !== 429) return answer;
        reason = `It answered with the status ${String(answer.status)}.`;
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error);
      }
      tries.push(`Try ${String(attempt)} for ${address}: ${reason}`);
      const wait = WAITS[attempt - 1];
      if (wait !== undefined) await input.wait(wait);
    }
    return undefined;
  };

  const noAnswer = (address: string): LiveCheckResult => ({
    exitCode: 2,
    lines: [
      ...tries,
      `No clear answer for ${address} after ${String(WAITS.length + 1)} tries, so the site was not compared with the package.`,
    ],
  });

  const problems: string[] = [];
  let served = 0;

  for (const [path, listed] of files) {
    if (path === NOT_FOUND_PAGE) {
      // A long address that no site would hold by chance.
      const address = `/no-file-${listed.slice(0, 32)}`;
      const answer = await ask(address);
      if (!answer) return noAnswer(address);
      if (answer.status !== 404) {
        problems.push(
          `An address with no file answered with the status ${String(answer.status)}. It should be 404.`,
        );
      } else if (sha256(answer.body) !== listed) {
        problems.push(
          `An address with no file did not get ${path} from the package. It was sent with the hash ${sha256(answer.body)}. The package lists ${listed}.`,
        );
      }
      continue;
    }

    if (NOT_SERVED.has(path)) {
      const address = `/${path}`;
      const answer = await ask(address);
      if (!answer) return noAnswer(address);
      if (answer.status !== 404) {
        problems.push(
          `${address} answered with the status ${String(answer.status)}. That file should not be served.`,
        );
      }
      continue;
    }

    const address = addressOf(path) ?? `/${path}`;
    served += 1;
    const answer = await ask(address);
    if (!answer) return noAnswer(address);
    if (answer.status !== 200) {
      problems.push(
        `${address} answered with the status ${String(answer.status)}. The package has ${path}, so it should be 200.`,
      );
    } else if (sha256(answer.body) !== listed) {
      problems.push(
        `${address} does not match ${path} in the package. It was sent with the hash ${sha256(answer.body)}. The package lists ${listed}.`,
      );
    }
  }

  if (problems.length > 0) {
    return {
      exitCode: 1,
      lines: [
        ...tries,
        ...problems,
        `${String(problems.length)} of ${String(files.size)} checks failed. The site does not serve the package.`,
      ],
    };
  }

  return {
    exitCode: 0,
    lines: [
      ...tries,
      served === 1
        ? `${input.origin} serves the 1 file as the package lists it.`
        : `${input.origin} serves all ${String(served)} files as the package lists them.`,
      ...(files.has(NOT_FOUND_PAGE)
        ? ["An address with no file gets the 404 page, with the status 404."]
        : []),
      ...[...NOT_SERVED]
        .filter((path) => files.has(path))
        .map((path) => `The file ${path} is not served.`),
    ],
  };
}
