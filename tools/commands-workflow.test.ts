import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

// After a deploy, one more job runs every command the verify page prints,
// exactly as printed, on a clean machine, against the live site. These
// tests read the real workflow file and the real file that builds that
// machine. No test uses the network or starts a container.

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const record = (value: unknown): Json => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";

const top = join(import.meta.dirname, "..");
const read = (path: string) =>
  existsSync(join(top, path)) ? readFileSync(join(top, path), "utf8") : "";

const deploy = (): Json => {
  const parsed: unknown = parse(read(".github/workflows/deploy.yml"));
  return record(parsed);
};
const jobs = () => record(deploy().jobs);
const job = () => record(jobs().commands);
const steps = () => list(job().steps).map(record);
const needsOf = (value: Json): unknown[] =>
  typeof value.needs === "string" ? [value.needs] : list(value.needs);
const pinned = (action: string) => new RegExp(`^${action}@[0-9a-f]{40}$`);

describe("the job that runs the printed commands", () => {
  test("is the last of five, and waits for the deploy to end well", () => {
    expect(Object.keys(jobs())).toEqual([
      "gate",
      "checks",
      "publish",
      "deploy",
      "commands",
    ]);
    expect(needsOf(job())).toEqual(["gate", "checks", "publish", "deploy"]);
    // No condition of its own. If the deploy fails or is skipped, so is this.
    expect(job().if).toBeUndefined();
  });

  test("runs on a pinned image, with a time limit", () => {
    expect(job()["runs-on"]).toBe("ubuntu-24.04");
    expect(job()["timeout-minutes"]).toBe(20);
  });

  test("may read the repo, and nothing more", () => {
    expect(job().permissions).toEqual({ contents: "read" });
  });

  test("uses no environment, so it can't reach the Cloudflare token", () => {
    // The job is there, so the lines below have something to read.
    expect(steps()).toHaveLength(6);
    expect(job().environment).toBeUndefined();
    const all = JSON.stringify(job());
    expect(all).not.toContain("secrets.");
    expect(all).not.toContain("CLOUDFLARE");
  });

  test("has six steps: check out, install Node.js, build the clean machine, and run each of the three pages' commands", () => {
    const kinds = steps().map((step) => {
      const uses = text(step.uses);
      const run = text(step.run);
      if (uses.startsWith("actions/checkout@")) return "check out";
      if (uses.startsWith("actions/setup-node@")) return "install Node.js";
      if (run.startsWith("docker build ")) return "build the clean machine";
      if (run.includes("tools/run-printed-commands.ts")) return "run";
      return "something else";
    });
    expect(kinds).toEqual([
      "check out",
      "install Node.js",
      "build the clean machine",
      "run",
      "run",
      "run",
    ]);
  });

  test("sets up its tools with the same pinned actions as the deploy job, and leaves no token on disk", () => {
    const [checkout, node] = steps();
    const theirs = list(record(jobs().deploy).steps).map(record);
    const usedBy = (prefix: string) =>
      text(theirs.find((step) => text(step.uses).startsWith(prefix))?.uses);
    expect(text(checkout?.uses)).toMatch(pinned("actions/checkout"));
    expect(text(checkout?.uses)).toBe(usedBy("actions/checkout@"));
    expect(record(checkout?.with)["persist-credentials"]).toBe(false);
    expect(text(node?.uses)).toMatch(pinned("actions/setup-node"));
    expect(text(node?.uses)).toBe(usedBy("actions/setup-node@"));
    expect(record(node?.with)).toEqual({
      "node-version-file": ".node-version",
      "package-manager-cache": false,
    });
  });

  test("installs no packages: the tool runs on Node.js alone", () => {
    expect(steps()).toHaveLength(6);
    const all = steps()
      .map((step) => text(step.run))
      .join("\n");
    expect(all).not.toMatch(/pnpm|npm |npx|yarn/);
  });

  test("builds the clean machine from the file in the repo, with no cache from anywhere else", () => {
    expect(text(steps()[2]?.run)).toBe(
      "docker build --tag printed-commands tools/clean-machine",
    );
    expect(steps()[2]?.env).toBeUndefined();
  });

  test("the fourth step is one command: the tool, the verify page on the real domain, and six", () => {
    expect(text(steps()[3]?.run)).toBe(
      "node tools/run-printed-commands.ts https://jeremiahcarreon.com/verify 6",
    );
  });

  test("the fifth step is one command: the tool, the home page on the real domain, and one", () => {
    expect(text(steps()[4]?.run)).toBe(
      "node tools/run-printed-commands.ts https://jeremiahcarreon.com/ 1",
    );
  });

  test("the sixth step is one command: the tool, the privacy note on the real domain, and one", () => {
    expect(text(steps()[5]?.run)).toBe(
      "node tools/run-printed-commands.ts https://jeremiahcarreon.com/privacy 1",
    );
  });

  test("only the step for the verify page is handed a token, and it is this run's own, which may only read", () => {
    expect(steps()).toHaveLength(6);
    // The other two pages' commands ask GitHub nothing, so their steps
    // get none.
    for (const step of [...steps().slice(0, 3), ...steps().slice(4)]) {
      expect(step.env).toBeUndefined();
      expect(JSON.stringify(step)).not.toContain("token");
    }
    expect(steps()[3]?.env).toEqual({ GITHUB_TOKEN: "${{ github.token }}" });
  });

  test("the pages it checks are at the address the deploy job deploys to", () => {
    const url = text(record(record(jobs().deploy).environment).url);
    expect(url).toBe("https://jeremiahcarreon.com");
    expect(text(steps()[3]?.run)).toContain(` ${url}/verify `);
    expect(text(steps()[4]?.run)).toContain(` ${url}/ `);
    expect(text(steps()[5]?.run)).toContain(` ${url}/privacy `);
  });
});

describe("the clean machine", () => {
  const file = () => read("tools/clean-machine/Dockerfile");
  /** The file's instructions, with each one's lines joined. */
  const instructions = () =>
    file()
      .replace(/\\\n\s*/g, " ")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));

  test("starts from an image named by its digest, never by a tag alone", () => {
    const from = instructions().filter((line) => line.startsWith("FROM "));
    expect(from).toHaveLength(1);
    expect(from[0]).toMatch(/^FROM [a-z0-9./-]+@sha256:[0-9a-f]{64}$/);
  });

  test("adds two tools, each one file from its own release, each held to a hash before it is used", () => {
    const runs = instructions().filter((line) => line.startsWith("RUN "));
    const fetches = runs.filter((line) => line.includes("curl "));
    expect(fetches).toHaveLength(2);
    for (const line of fetches) {
      // Over https, from GitHub's releases, at a version written out.
      const address = /https:\/\/\S+/.exec(line)?.[0] ?? "";
      expect(address).toMatch(
        /^https:\/\/github\.com\/(jqlang\/jq|cli\/cli)\/releases\/download\/[a-z]*-?v?[0-9]+\.[0-9]+\.[0-9]+\//,
      );
      expect(line).not.toMatch(/latest/);
      // The hash is checked before the file is unpacked or made runnable.
      const check = line.indexOf("sha256sum -c -");
      expect(check).toBeGreaterThan(-1);
      expect(line).toMatch(/echo "[0-9a-f]{64} {2}\S+" \| sha256sum -c -/);
      for (const later of ["chmod ", "tar ", "mv "]) {
        const at = line.indexOf(later);
        if (at !== -1) expect(at).toBeGreaterThan(check);
      }
      // Each step is joined with &&, so a failed check stops the build.
      expect(line).not.toMatch(/;|\|\|/);
    }
  });

  test("installs nothing from a package list, where versions move", () => {
    expect(file()).toContain("FROM ");
    expect(file()).not.toMatch(/apt-get|apt |apk |yum |dnf |pip |npm /);
  });

  test("ends as a plain user in an empty folder, not as root", () => {
    const lines = instructions();
    expect(lines.at(-2)).toBe("USER visitor");
    expect(lines.at(-1)).toBe("WORKDIR /home/visitor/work");
    expect(lines).toContain("RUN useradd --create-home visitor");
  });

  test("holds no login and no secret: nothing is copied in, and no value is set", () => {
    expect(instructions().length).toBeGreaterThan(3);
    for (const line of instructions()) {
      expect(line).not.toMatch(/^(COPY|ADD|ENV|ARG|ENTRYPOINT|CMD|VOLUME) /);
    }
    expect(file()).not.toMatch(/token|password|secret|netrc/i);
  });

  test("has the five tools the verify page names: three come with the base image, and two are added", () => {
    const page = read("site/src/lib/verify-info.ts");
    const tools = /export const TOOLS: readonly string\[\] = \[([^\]]+)\]/.exec(
      page,
    );
    expect(tools).not.toBeNull();
    const named = [...(tools?.[1] ?? "").matchAll(/"([a-z-]+)"/g)].map(
      (found) => found[1],
    );
    expect(named).toEqual(["curl", "jq", "tar", "ssh-keygen", "gh"]);
    expect(file()).toContain("/usr/local/bin/jq");
    expect(file()).toContain("/usr/local/bin/gh");
  });
});

describe("the tool the job runs", () => {
  test("is in the repo, with the file that holds its rules", () => {
    expect(existsSync(join(top, "tools/run-printed-commands.ts"))).toBe(true);
    expect(existsSync(join(top, "tools/printed-commands.ts"))).toBe(true);
  });

  test("imports nothing but Node.js and files next to it, so the job needs no install", () => {
    const seen = new Set<string>();
    const follow = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = read(`tools/${file}`);
      expect(source, file).not.toBe("");
      for (const [, from] of source.matchAll(
        /^import (?:type )?[^;]*? from "([^"]+)";$/gms,
      )) {
        if (from === undefined) continue;
        if (from.startsWith("node:")) continue;
        expect(from, `${file} imports ${from}`).toMatch(/^\.\/[a-z-]+\.ts$/);
        follow(from.slice(2));
      }
    };
    follow("run-printed-commands.ts");
    expect([...seen].sort()).toEqual([
      "hide-addresses.ts",
      "printed-commands.ts",
      "run-printed-commands.ts",
    ]);
  });
});
