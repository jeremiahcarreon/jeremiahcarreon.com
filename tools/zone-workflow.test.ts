import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

// The zone's settings are held against the file every day, and changed
// only when someone starts the job by hand and asks for that. These tests
// read the real workflow file.

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const record = (value: unknown): Json => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";

const tools = import.meta.dirname;
const workflows = join(tools, "..", ".github", "workflows");

const source = (name: string) =>
  existsSync(join(workflows, name))
    ? readFileSync(join(workflows, name), "utf8")
    : "";
const workflow = (name: string): Json => {
  const parsed: unknown = parse(source(name));
  return record(parsed);
};
const zone = () => workflow("zone.yml");
const job = (name: string) => record(record(zone().jobs)[name]);
const steps = (name: string) => list(job(name).steps).map(record);

const secrets = {
  CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN }}",
  CLOUDFLARE_ZONE_ID: "${{ secrets.CLOUDFLARE_ZONE_ID }}",
  // Where the site's mail goes. It is a secret, like the token.
  MAIL_FORWARD_TO: "${{ secrets.MAIL_FORWARD_TO }}",
};

describe("when the zone workflow runs", () => {
  test("once a day, and when it is started by hand, and on nothing else", () => {
    const on = record(zone().on);
    expect(Object.keys(on)).toEqual(["schedule", "workflow_dispatch"]);
    const schedule = list(on.schedule).map(record);
    expect(schedule.length).toBe(1);
    expect(text(schedule[0]?.cron)).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
  });

  test("by hand it takes one choice, to apply, and that is off unless it is ticked", () => {
    const inputs = record(record(record(zone().on).workflow_dispatch).inputs);
    expect(Object.keys(inputs)).toEqual(["apply"]);
    expect(record(inputs.apply).type).toBe("boolean");
    expect(record(inputs.apply).default).toBe(false);
  });

  test("its token for GitHub may read the code, and no more", () => {
    expect(zone().permissions).toEqual({ contents: "read" });
  });
});

describe("its two jobs", () => {
  test("are the report and the apply", () => {
    expect(Object.keys(record(zone().jobs))).toEqual(["report", "apply"]);
  });

  test("the report runs unless apply was asked for, so it runs on every day's run", () => {
    expect(job("report").if).toBe("${{ !inputs.apply }}");
  });

  test("the apply runs only when it was asked for, which a day's run never does", () => {
    expect(job("apply").if).toBe("${{ inputs.apply }}");
  });

  test("each has an environment of its own, so the report's token can be one that only reads", () => {
    expect(job("report").environment).toBe("zone-report");
    expect(job("apply").environment).toBe("zone-apply");
  });

  test.each(["report", "apply"])(
    "the %s job runs on a pinned image, with a time limit, and can't fail quietly",
    (name) => {
      expect(job(name)["runs-on"]).toBe("ubuntu-24.04");
      expect(job(name)["timeout-minutes"]).toBe(5);
      expect(Object.keys(job(name))).not.toContain("continue-on-error");
      for (const step of steps(name)) {
        expect(Object.keys(step)).not.toContain("continue-on-error");
        expect(Object.keys(step)).not.toContain("if");
      }
    },
  );
});

describe("the steps of each job", () => {
  const ciSteps = () =>
    list(record(record(workflow("ci.yml").jobs).ci).steps).map(record);
  const pinOf = (all: Json[], action: string) =>
    text(all.find((step) => text(step.uses).startsWith(`${action}@`))?.uses);

  test.each(["report", "apply"])(
    "the %s job checks out the code, sets up Node.js, and runs one command",
    (name) => {
      const all = steps(name);
      expect(all.length).toBe(3);
      expect(text(all[0]?.uses)).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
      expect(all[0]?.with).toEqual({ "persist-credentials": false });
      expect(text(all[1]?.uses)).toMatch(/^actions\/setup-node@[0-9a-f]{40}$/);
      expect(all[1]?.with).toEqual({
        "node-version-file": ".node-version",
        "package-manager-cache": false,
      });
      expect(all[2]?.run).toBe(`node tools/check-zone.ts ${name}`);
      // The same pins as CI.
      for (const action of ["actions/checkout", "actions/setup-node"]) {
        expect(pinOf(all, action)).toBe(pinOf(ciSteps(), action));
      }
    },
  );

  test.each(["report", "apply"])(
    "in the %s job, only the last step is handed the token and the zone's ID",
    (name) => {
      const all = steps(name);
      expect(all.at(-1)?.env).toEqual(secrets);
      for (const step of all.slice(0, -1)) {
        expect(JSON.stringify(step)).not.toContain("secrets");
        expect(Object.keys(step)).not.toContain("env");
      }
    },
  );

  test("the workflow reads those three secrets in those two steps, and no secret anywhere else", () => {
    const reads = source("zone.yml").match(/\$\{\{[^}]*\bsecrets\b[^}]*\}\}/g);
    expect(reads).toEqual([
      secrets.CLOUDFLARE_API_TOKEN,
      secrets.CLOUDFLARE_ZONE_ID,
      secrets.MAIL_FORWARD_TO,
      secrets.CLOUDFLARE_API_TOKEN,
      secrets.CLOUDFLARE_ZONE_ID,
      secrets.MAIL_FORWARD_TO,
    ]);
  });

  test("no value is written into a script", () => {
    for (const name of ["report", "apply"]) {
      for (const step of steps(name)) {
        expect(text(step.run)).not.toContain("${{");
      }
    }
    expect(steps("report").length + steps("apply").length).toBe(6);
  });
});

// The jobs install no packages. So the command has to run on Node.js
// alone, and nothing but this repo's own code runs next to the token.
describe("the command's own code", () => {
  test("needs nothing but Node.js itself and files in this folder", () => {
    const files = [
      "check-zone.ts",
      "zone-command.ts",
      "zone.ts",
      "zone-answers.ts",
      "zone-rules.ts",
      "zone-dns.ts",
      "zone-mail.ts",
      "cloudflare-api.ts",
      "hide-addresses.ts",
    ];
    let imports = 0;
    for (const file of files) {
      const code = readFileSync(join(tools, file), "utf8");
      const imported = [
        ...code.matchAll(/\bfrom\s+"([^"]+)"|\bimport\s*\(\s*"([^"]+)"/g),
      ].map((match) => match[1] ?? match[2] ?? "");
      for (const name of imported) {
        imports += 1;
        expect(name, `${file} imports ${name}`).toMatch(
          /^(node:[a-z_/]+|\.\/(zone-command|zone|zone-answers|zone-rules|zone-dns|zone-mail|cloudflare-api|hide-addresses)\.ts)$/,
        );
      }
      expect(code).not.toMatch(/\brequire\s*\(/);
    }
    // The command has to import the rules, or this test holds nothing.
    expect(imports).toBeGreaterThan(4);
  });
});
