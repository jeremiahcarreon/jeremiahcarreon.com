import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// wrangler.jsonc tells Cloudflare how to serve the site. The deploy reads
// it, and the browser tests serve the built files by it. These tests pin
// the settings a visitor depends on. tests/serving.spec.ts shows what the
// settings do.

const path = join(import.meta.dirname, "..", "..", "wrangler.jsonc");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The settings in the file. The file is JSON with two extras, and this
 * reads both. A note is a whole line that starts with two slashes. The
 * last entry in a list may end with a comma, which is how the formatter
 * writes this kind of file. Anything else makes this fail, on purpose.
 */
function settings(): Record<string, unknown> {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n")
    .replace(/,(\s*[}\]])/g, "$1");
  const parsed: unknown = JSON.parse(text);
  return isRecord(parsed) ? parsed : {};
}

describe("how Cloudflare is told to serve the site", () => {
  test("the file holds these settings and no others", () => {
    // A new setting here, such as a Worker script or a store, has to
    // change this test too.
    expect(Object.keys(settings()).sort()).toEqual([
      "assets",
      "compatibility_date",
      "dependencies_instrumentation",
      "main",
      "name",
      "preview_urls",
      "routes",
      "vars",
      "workers_dev",
    ]);
  });

  // Record 34. The lock runs before any file is served, so no address
  // gets past it.
  test("the lock runs first, for every address", () => {
    expect(settings().main).toBe("./src/lock/worker.ts");
    const assets = settings().assets;
    expect(isRecord(assets) && assets.binding).toBe("ASSETS");
    expect(isRecord(assets) && assets.run_worker_first).toBe(true);
  });

  // The hash of the owner's password. It is not a secret. An empty value
  // opens the site, so this test changes the day the site opens.
  test("the lock is on, with the hash of the owner's password, and nothing else is set", () => {
    expect(settings().vars).toEqual({
      LOCK_PASSWORD_SHA256:
        "0ebfe4fde2490fb16ac00e5d6ca896cfe636543f2fab9d3ecdaf217d2bed8504",
    });
  });

  // Wrangler would otherwise send Cloudflare the names and versions of
  // this folder's packages with every upload.
  test("an upload sends the site's files and no list of the repo's packages", () => {
    expect(settings().dependencies_instrumentation).toEqual({ enabled: false });
  });

  test("every page is a static file, served with no slash at the end, and a missing one gets the 404 page", () => {
    expect(settings().assets).toEqual({
      directory: "./dist",
      binding: "ASSETS",
      run_worker_first: true,
      html_handling: "drop-trailing-slash",
      not_found_handling: "404-page",
    });
  });

  test("the site is served at the bare domain and at no other address", () => {
    expect(settings().routes).toEqual([
      { pattern: "jeremiahcarreon.com", custom_domain: true },
    ]);
    expect(settings().workers_dev).toBe(false);
    expect(settings().preview_urls).toBe(false);
  });

  test("it has a name, and a date for the runtime's behaviour", () => {
    expect(settings().name).toBe("jeremiahcarreon-com");
    expect(settings().compatibility_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
