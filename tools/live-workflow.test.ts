import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

// The deploy runs every command the verify page prints, once, after each
// deploy. Between deploys nothing held the live site against its package.
// So one more job runs the same commands every day. These tests read the
// real workflow files. No test uses the network or starts a container.
//
// commands-workflow.test.ts holds the deploy's own job, step by step.
// This file holds that the daily job's steps are those very steps.

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const record = (value: unknown): Json => (isRecord(value) ? value : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";

const top = join(import.meta.dirname, "..");
const workflows = join(top, ".github", "workflows");
const read = (path: string) =>
  existsSync(join(top, path)) ? readFileSync(join(top, path), "utf8") : "";
const workflow = (name: string): Json => {
  const parsed: unknown = parse(read(`.github/workflows/${name}`));
  return record(parsed);
};

const file = () => workflow("live.yml");
const jobs = () => record(file().jobs);
const job = () => record(jobs().commands);
const steps = () => list(job().steps).map(record);

describe("the daily run of the printed commands", () => {
  test("runs once a day and when started by hand, and on nothing else", () => {
    const on = record(file().on);
    expect(Object.keys(on).sort()).toEqual(["schedule", "workflow_dispatch"]);
    const crons = list(on.schedule).map((entry) => text(record(entry).cron));
    expect(crons).toHaveLength(1);
    expect(crons[0]).toMatch(/^[0-5]?[0-9] ([01]?[0-9]|2[0-3]) \* \* \*$/);
  });

  test("does not start in the same minute as another scheduled job", () => {
    const mine = text(record(list(record(file().on).schedule)[0]).cron);
    expect(mine).toMatch(/^[0-9]+ [0-9]+ \* \* \*$/);
    const others = readdirSync(workflows)
      .filter((name) => name !== "live.yml")
      .flatMap((name) =>
        list(record(workflow(name).on).schedule).map((entry) =>
          text(record(entry).cron),
        ),
      );
    expect(others.length).toBeGreaterThanOrEqual(1);
    expect(others).not.toContain(mine);
  });

  test("may read the repo, and nothing more", () => {
    expect(file().permissions).toEqual({ contents: "read" });
    expect(job().permissions).toBeUndefined();
  });

  test("is one job on a pinned image, with the deploy job's time limit, and no condition", () => {
    const theirs = record(record(workflow("deploy.yml").jobs).commands);
    expect(Object.keys(jobs())).toEqual(["commands"]);
    expect(job()["runs-on"]).toBe("ubuntu-24.04");
    expect(job()["timeout-minutes"]).toBe(20);
    expect(job()["timeout-minutes"]).toBe(theirs["timeout-minutes"]);
    expect(job().if).toBeUndefined();
    expect(job().needs).toBeUndefined();
  });

  test("uses no environment and no secret, so it can't reach a Cloudflare token", () => {
    expect(steps()).toHaveLength(6);
    expect(job().environment).toBeUndefined();
    const all = read(".github/workflows/live.yml");
    expect(all).not.toContain("secrets.");
    expect(all).not.toContain("CLOUDFLARE");
  });

  test("has the very steps of the job that runs after a deploy, so the two can't drift apart", () => {
    const theirs = list(
      record(record(workflow("deploy.yml").jobs).commands).steps,
    ).map(record);
    expect(theirs).toHaveLength(6);
    expect(steps()).toEqual(theirs);
  });

  test("no step may fail quietly, and none has a condition", () => {
    expect(steps()).toHaveLength(6);
    for (const step of steps()) {
      expect(Object.keys(step)).not.toContain("continue-on-error");
      expect(Object.keys(step)).not.toContain("if");
      expect(text(step.run)).not.toMatch(/\|\|/);
    }
  });

  test("only the step for the verify page is handed a token, and it is this run's own, which may only read", () => {
    expect(steps()).toHaveLength(6);
    for (const step of [...steps().slice(0, 3), ...steps().slice(4)]) {
      expect(step.env).toBeUndefined();
    }
    expect(steps()[3]?.env).toEqual({ GITHUB_TOKEN: "${{ github.token }}" });
    expect(text(steps()[3]?.run)).toBe(
      "node tools/run-printed-commands.ts https://jeremiahcarreon.com/verify 6",
    );
    expect(text(steps()[4]?.run)).toBe(
      "node tools/run-printed-commands.ts https://jeremiahcarreon.com/ 1",
    );
    expect(text(steps()[5]?.run)).toBe(
      "node tools/run-printed-commands.ts https://jeremiahcarreon.com/privacy 1",
    );
  });
});
