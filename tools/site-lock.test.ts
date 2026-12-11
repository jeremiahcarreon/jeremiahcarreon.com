import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { GetBytes } from "./live-files.ts";
import { checkLockedFiles, lockIsOn } from "./site-lock.ts";

// While the site is locked, every address answers 401 to a request with no
// password. The deploy has no password. So, with the lock on, it checks
// the lock in place of the files: every address in the package must
// answer 401. Record 34 says why.

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

const sumsFor = (files: Record<string, string>) =>
  Object.entries(files)
    .map(([path, text]) => `${hash(text)}  ${path}\n`)
    .join("");

const site = {
  "index.html": "<h1>Home</h1>\n",
  "short.html": "<h1>Short</h1>\n",
  "404.html": "<h1>Not here</h1>\n",
  "resume.txt": "A resume.\n",
  "fonts/a.woff2": "not really a font",
  _headers: "/*\n  X-Content-Type-Options: nosniff\n",
};
const sums = sumsFor(site);
const origin = "https://example.test";

/** A locked site. `leaks` gives the answer for addresses that get past the lock. */
function locked(
  leaks: Record<string, { status: number; body: string } | Error> = {},
) {
  const asked: { address: string; headers: Record<string, string> }[] = [];
  const get: GetBytes = (url, headers) => {
    const address = new URL(url).pathname;
    asked.push({ address, headers });
    const leak = leaks[address];
    if (leak instanceof Error) return Promise.reject(leak);
    const answer = leak ?? { status: 401, body: "This site is not open yet." };
    return Promise.resolve({
      status: answer.status,
      body: Buffer.from(answer.body),
    });
  };
  return { get, asked };
}

const waited: number[] = [];
const run = (get: GetBytes, headers: Record<string, string> = {}) =>
  checkLockedFiles({
    sums,
    origin,
    headers,
    get,
    wait: (milliseconds) => {
      waited.push(milliseconds);
      return Promise.resolve();
    },
  });

describe("a site where every address is locked", () => {
  test("passes, and says how many addresses it asked", async () => {
    const { get } = locked();
    expect(await run(get)).toEqual({
      exitCode: 0,
      lines: [
        `Every address of the package's 6 files at ${origin} asks for the password.`,
      ],
    });
  });

  test("asks for every file in the package, an address with no file, and the files that are never served", async () => {
    const { get, asked } = locked();
    await run(get);
    expect(asked.map((one) => one.address).sort()).toEqual(
      [
        "/",
        "/short",
        `/no-file-${hash(site["404.html"]).slice(0, 32)}`,
        "/resume.txt",
        "/fonts/a.woff2",
        "/_headers",
      ].sort(),
    );
  });

  test("sends no password, and sends the given headers, so the deploy can ask for one version", async () => {
    const { get, asked } = locked();
    await run(get, { "A-Header": "a value" });
    for (const one of asked) {
      expect(one.headers).toEqual({ "A-Header": "a value" });
    }
  });
});

describe("a site that leaks", () => {
  test.each([
    ["a page", "/short", { status: 200, body: "<h1>Short</h1>\n" }],
    ["a font", "/fonts/a.woff2", { status: 200, body: "not really a font" }],
    ["the home page, sent on elsewhere", "/", { status: 307, body: "" }],
    [
      "an address with no file, as the 404 page",
      `/no-file-${hash(site["404.html"]).slice(0, 32)}`,
      { status: 404, body: "<h1>Not here</h1>\n" },
    ],
    [
      "a forbidden answer in place of the lock",
      "/resume.txt",
      { status: 403, body: "" },
    ],
  ])(
    "%s: fails with 1, and names the address and its status",
    async (_label, address, answer) => {
      const { get } = locked({ [address]: answer });
      const result = await run(get);
      expect(result.exitCode).toBe(1);
      expect(result.lines).toEqual([
        `${address} answered with the status ${String(answer.status)} to a request with no password. It should be 401.`,
        "1 of 6 addresses did not ask for the password. The site is not locked.",
      ]);
    },
  );
});

describe("a site that gives no clear answer", () => {
  test("fails with 2 after three tries, and is not a pass", async () => {
    const { get } = locked({ "/short": new Error("Connection reset.") });
    const result = await run(get);
    expect(result.exitCode).toBe(2);
    expect(result.lines.at(-1)).toBe(
      "No clear answer for /short after 3 tries, so the lock was not checked.",
    );
  });

  test.each([500, 503, 429])(
    "the status %i is tried again, and is never a pass",
    async (status) => {
      const { get } = locked({ "/": { status, body: "" } });
      expect((await run(get)).exitCode).toBe(2);
    },
  );
});

describe("a list or an address that can't be used", () => {
  test("an empty list fails with 2", async () => {
    const { get } = locked();
    const result = await checkLockedFiles({
      sums: "",
      origin,
      headers: {},
      get,
      wait: () => Promise.resolve(),
    });
    expect(result.exitCode).toBe(2);
  });
});

describe("whether site/wrangler.jsonc turns the lock on", () => {
  const config = (vars: string) =>
    `// A note.\n{\n  "name": "a-site",\n${vars}  "assets": { "directory": "./dist", },\n}\n`;

  test.each([
    [
      "a hash",
      `  "vars": { "LOCK_PASSWORD_SHA256": "${"a".repeat(64)}" },\n`,
      true,
    ],
    [
      "any text that is not empty, which the lock reads as a hash that lets nobody in",
      `  "vars": { "LOCK_PASSWORD_SHA256": "x" },\n`,
      true,
    ],
    ["an empty hash", `  "vars": { "LOCK_PASSWORD_SHA256": "" },\n`, false],
    ["no hash among the vars", `  "vars": { "ANOTHER": "x" },\n`, false],
    ["no vars", "", false],
  ])("%s: %s", (_label, vars, on) => {
    expect(lockIsOn(config(vars))).toBe(on);
  });

  test.each([
    ["a file that is not JSON", "{ name: a-site }"],
    [
      "a hash that is not text",
      config(`  "vars": { "LOCK_PASSWORD_SHA256": 1 },\n`),
    ],
    ["vars that are not a set of names", config(`  "vars": [],\n`)],
  ])("%s: it can't tell, so the deploy does not start", (_label, text) => {
    expect(lockIsOn(text)).toBeUndefined();
  });

  test("the site's own file has the lock on", () => {
    const text = readFileSync(
      join(import.meta.dirname, "..", "site", "wrangler.jsonc"),
      "utf8",
    );
    expect(lockIsOn(text)).toBe(true);
  });
});
