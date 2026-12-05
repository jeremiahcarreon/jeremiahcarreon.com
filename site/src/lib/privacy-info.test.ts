import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { describePrivacyCheck, UNWANTED } from "./privacy-info";

// The privacy note says no answer from this site sets a cookie, and that
// a page asks no other site for anything. The note's own tests hold that
// on the machine that builds the site. They can't see what Cloudflare
// adds to an answer on the live site, and a header is not part of any
// file the deploy compares.
//
// So the note prints one command. It asks the live site for each page
// and reads the headers of each answer. After each deploy, and every
// day, CI runs it exactly as printed.
//
// These tests run the command exactly as printed too, in sh, bash, and
// zsh, with the real grep. Only curl is a stand-in. It answers from a
// made-up world in a file and never touches the network.

const SITE = "https://jeremiahcarreon.com";
const PAGES = ["/", "/how-this-was-built", "/privacy", "/resume", "/verify"];
const FINE = "No page set a cookie, and none named a place to send reports.";

interface Answer {
  status: number;
  headers?: Record<string, string>;
  /** The body, in base64. */
  body?: string;
}

const scratch = mkdtempSync(join(tmpdir(), "privacy-command-"));
const bin = join(scratch, "bin");
let scenes = 0;

beforeAll(() => {
  mkdirSync(bin);
  const script = join(import.meta.dirname, "fixtures", "standin-curl.ts");
  writeFileSync(
    join(bin, "curl"),
    `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
  );
  chmodSync(join(bin, "curl"), 0o755);
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const body = (text: string) => Buffer.from(text).toString("base64");

/** The headers a page of this site comes with when all is well. */
const plain = (): Record<string, string> => ({
  "content-type": "text/html; charset=utf-8",
  "x-content-type-options": "nosniff",
  "cf-ray": "8f1c2d3e4f5a6b7c-LAX",
  server: "cloudflare",
});

interface Scene {
  answers: Record<string, Answer>;
  folder: string;
  work: string;
}

/** A world where every page answers, with nothing unwanted. */
function scene(pages: readonly string[] = PAGES): Scene {
  scenes += 1;
  const folder = join(scratch, `scene-${String(scenes)}`);
  const work = join(folder, "work");
  mkdirSync(work, { recursive: true });
  const answers: Record<string, Answer> = {};
  for (const page of pages) {
    answers[`${SITE}${page}`] = {
      status: 200,
      headers: plain(),
      body: body(`<!doctype html><title>${page}</title>\n`),
    };
  }
  return { answers, folder, work };
}

function run(at: Scene, shell = "sh", pages: readonly string[] = PAGES) {
  const { command } = describePrivacyCheck({ site: SITE, pages });
  writeFileSync(
    join(at.folder, "world.json"),
    JSON.stringify({ answers: at.answers }),
  );
  const ran = spawnSync(
    shell,
    shell === "zsh" ? ["-f", "-c", command] : ["-c", command],
    {
      cwd: at.work,
      encoding: "utf8",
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

/** Every request a scene's command made. */
function requests(at: Scene): { url: string; headers: string[] }[] {
  const log = join(at.folder, "asked.jsonl");
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as { url: string; headers: string[] });
}

/** Gives one page's answer one more header. */
function send(at: Scene, page: string, name: string, value: string): void {
  const url = `${SITE}${page}`;
  expect(Object.keys(at.answers)).toContain(url);
  const answer = at.answers[url];
  at.answers[url] = {
    ...answer,
    headers: { ...answer.headers, [name]: value },
  };
}

const shells = ["sh", "bash", "zsh"].filter(
  (shell) =>
    spawnSync("sh", ["-c", `command -v ${shell}`], { encoding: "utf8" })
      .status === 0,
);

describe("the check, when every page is as the note says", () => {
  test("sh and bash are on this machine, so the loop below has something to run", () => {
    expect(shells).toContain("sh");
    expect(shells).toContain("bash");
  });

  for (const shell of shells) {
    test(`prints its one line and ends well, in ${shell}`, () => {
      const ran = run(scene(), shell);
      expect(ran.out).toEqual([FINE]);
      expect(ran.err).toBe("");
      expect(ran.code).toBe(0);
    });
  }

  test("says to expect that one line", () => {
    expect(describePrivacyCheck({ site: SITE, pages: PAGES }).expect).toEqual([
      FINE,
    ]);
  });

  test("asks this site for each page once, in order, as a caller that wants HTML, and asks for nothing else", () => {
    const at = scene();
    run(at);
    expect(requests(at)).toEqual(
      PAGES.map((page) => ({
        url: `${SITE}${page}`,
        headers: ["Accept: text/html"],
      })),
    );
  });

  test("leaves one file in the folder it ran in: the headers of the last answer", () => {
    const at = scene();
    run(at);
    expect(readdirSync(at.work)).toEqual(["headers"]);
  });
});

describe("the check, when an answer carries something the note says it doesn't", () => {
  test("a cookie: the page is named, the line for all is well is not printed, and the cookie's value is not shown", () => {
    const at = scene();
    send(at, "/resume", "set-cookie", "__cf_bm=a-made-up-value; path=/");
    const ran = run(at);
    expect(ran.out).toEqual(["set-cookie:", "SENT BY: /resume"]);
    expect(ran.code).not.toBe(0);
    expect(ran.out.join("\n")).not.toContain("a-made-up-value");
  });

  test.each([
    [
      "report-to",
      '{"group":"cf-nel","endpoints":[{"url":"https://a.nel.example/report"}]}',
    ],
    ["reporting-endpoints", 'default="https://reports.example/in"'],
    ["nel", '{"report_to":"cf-nel","max_age":604800}'],
  ])("a header that names a place to send reports, %s", (name, value) => {
    const at = scene();
    send(at, "/", name, value);
    const ran = run(at);
    expect(ran.out).toEqual([`${name}:`, "SENT BY: /"]);
    expect(ran.code).not.toBe(0);
  });

  test("the list of such headers is these four, and each is caught in any mix of capitals", () => {
    expect([...UNWANTED].sort()).toEqual([
      "nel",
      "report-to",
      "reporting-endpoints",
      "set-cookie",
    ]);
    for (const name of [
      "Set-Cookie",
      "REPORT-TO",
      "Reporting-Endpoints",
      "NEL",
    ]) {
      const at = scene();
      send(at, "/verify", name, "x");
      const ran = run(at);
      expect(ran.out, name).toEqual([`${name}:`, "SENT BY: /verify"]);
    }
  });

  test("two pages, and two headers on one of them: each is named, and the other pages are still asked", () => {
    const at = scene();
    send(at, "/", "set-cookie", "a=1");
    send(at, "/privacy", "nel", "{}");
    send(at, "/privacy", "report-to", "{}");
    const ran = run(at);
    expect(ran.out).toEqual([
      "set-cookie:",
      "SENT BY: /",
      "nel:",
      "report-to:",
      "SENT BY: /privacy",
    ]);
    expect(requests(at)).toHaveLength(PAGES.length);
    expect(ran.code).not.toBe(0);
  });

  test("a page that can't be fetched is not passed over: it is named, and the check does not hold", () => {
    for (const status of [404, 500]) {
      const at = scene();
      at.answers[`${SITE}/resume`] = { status };
      const ran = run(at);
      expect(ran.out, String(status)).toEqual(["COULD NOT FETCH: /resume"]);
      expect(ran.err).toContain(`error: ${String(status)}`);
      expect(ran.code).not.toBe(0);
      expect(requests(at)).toHaveLength(PAGES.length);
    }
  });
});

describe("what the check does not count", () => {
  test.each([
    ["a header whose name only ends like one of them", "funnel", "x"],
    ["a header whose name only starts like one of them", "nel-policy", "x"],
    ["a header whose name holds one of them", "x-set-cookie-seen", "no"],
    ["a header whose value names one of them", "vary", "set-cookie"],
    ["a header whose value starts a line of its own", "x-note", "a\nnel: b"],
  ])("%s", (_label, name, value) => {
    const at = scene();
    send(at, "/", name, value.replace("\n", " "));
    const ran = run(at);
    expect(ran.out).toEqual([FINE]);
    expect(ran.code).toBe(0);
  });
});

describe("the command as text", () => {
  const { command } = describePrivacyCheck({ site: SITE, pages: PAGES });

  test("is plain text a terminal takes as it is: ASCII, no tabs, no spaces at a line's end, no line over 94 characters", () => {
    expect(command).toMatch(/^[\x20-\x7e\n]+$/);
    // It is the whole command, and not a line that stands in for one.
    expect(command.split("\n").length).toBeGreaterThan(8);
    for (const line of command.split("\n")) {
      expect(line.length, line).toBeLessThanOrEqual(94);
      expect(line, line).not.toMatch(/\s$/);
    }
  });

  test("with many pages it still has no line over 94 characters, and still works", () => {
    const many = Array.from(
      { length: 40 },
      (_, at) => `/a-page-with-a-long-name-${String(at)}`,
    );
    const long = describePrivacyCheck({ site: SITE, pages: many }).command;
    for (const line of long.split("\n")) {
      expect(line.length, line).toBeLessThanOrEqual(94);
    }
    const at = scene(many);
    send(at, many[39] ?? "", "set-cookie", "a=1");
    const ran = run(at, "sh", many);
    expect(ran.out).toEqual(["set-cookie:", `SENT BY: ${many[39] ?? ""}`]);
    expect(requests(at)).toHaveLength(40);
  });

  test("talks only to this site, over https, and uses only curl and grep", () => {
    const addresses = command.match(/https?:\/\/[^\s"']+/g) ?? [];
    expect(addresses).toEqual([SITE]);
    // The first word of each line, with what is in quotes taken out, and
    // the word after "if !", "elif", or "&&". What is left after the
    // shell's own words are the programs the command runs.
    const bare = command.replace(/'[^']*'|"[^"]*"/g, "");
    const firsts = bare
      .split("\n")
      .flatMap((line) => [
        line.trim().replace(/^(if ! |elif )/, ""),
        ...line.split("&&").slice(1),
      ])
      .map((part) => part.trim().split(/\s+/)[0] ?? "");
    const programs = new Set(
      firsts.filter(
        (word) =>
          !word.includes("=") &&
          !["for", "fi", "done", "[", "echo", ""].includes(word),
      ),
    );
    expect([...programs].sort()).toEqual(["curl", "grep"]);
    // It changes nothing on the machine but the one file it names.
    expect(command).not.toMatch(/\b(rm|sudo|eval|sh -c|bash|source)\b/);
    expect(command).not.toContain(">>");
  });

  test("ShellCheck finds nothing in it, read as plain sh", () => {
    const found = spawnSync("sh", ["-c", "command -v shellcheck"]).status === 0;
    // CI's machine has ShellCheck. Without it this test would prove nothing.
    if (process.env.CI !== undefined) expect(found).toBe(true);
    if (!found) return;
    expect(command).toContain("curl ");
    const ran = spawnSync("shellcheck", ["--shell=sh", "-"], {
      input: `#!/bin/sh\n${command}\n`,
      encoding: "utf8",
    });
    expect(ran.stdout).toBe("");
    expect(ran.status).toBe(0);
  });
});

describe("what goes into the command", () => {
  test.each([
    ["a site that is not https", "http://jeremiahcarreon.com", PAGES],
    ["a site with a path", "https://jeremiahcarreon.com/x", PAGES],
    ["a site with a space", "https://jeremiah carreon.com", PAGES],
    ["a site with a quote", 'https://jeremiahcarreon.com"', PAGES],
    ["no pages", SITE, []],
    ["a page that does not start with a slash", SITE, ["resume"]],
    ["a page with a space", SITE, ["/a b"]],
    ["a page with a quote", SITE, ['/a"b']],
    ["a page with a dollar sign", SITE, ["/$HOME"]],
    ["a page with a semicolon", SITE, ["/a;b"]],
    ["a page with two slashes", SITE, ["//other.example"]],
    ["a page with two slashes in the middle", SITE, ["/a//b"]],
    ["a site over plain http, with a host only", "http://example.com", PAGES],
    ["the same page twice", SITE, ["/resume", "/resume"]],
  ])("%s stops the build", (_label, site, pages) => {
    expect(() => describePrivacyCheck({ site, pages })).toThrow();
  });
});
