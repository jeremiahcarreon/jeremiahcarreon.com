import { defineConfig } from "@playwright/test";
import { LOCKED_ORIGIN, TEST_HASH } from "./tests/fixtures/lock";

// The tests run against the built site, served the way a visitor gets it.
// Run `pnpm run build` and then `pnpm run print` first. The print adds the
// link preview picture, and the tests for it fail without it.
//
// The server is wrangler, Cloudflare's own tool. It serves the built files
// with the runtime Cloudflare uses and the settings in wrangler.jsonc. It
// runs on this machine and needs no Cloudflare login.
//
// The site is served twice. The first copy has the lock off, so the tests
// see the site as it will be once it opens. The second is locked with a
// password made up for the tests, and lock.spec.ts asks it.

// Wrangler sends Cloudflare nothing about how it is used. It also adds
// addresses of its own for people who build Workers. Cloudflare does not
// serve them, so they are switched off.
const env = {
  WRANGLER_SEND_METRICS: "false",
  X_LOCAL_EXPLORER: "false",
  X_LOCAL_OBSERVABILITY: "false",
};

const lockedPort = new URL(LOCKED_ORIGIN).port;

export default defineConfig({
  testDir: "tests",
  outputDir: "test-results",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4321",
    browserName: "chromium",
  },
  webServer: [
    {
      // An empty hash turns the lock off.
      command:
        "pnpm exec wrangler dev --ip 127.0.0.1 --port 4321 --var LOCK_PASSWORD_SHA256:",
      url: "http://127.0.0.1:4321",
      reuseExistingServer: false,
      env,
    },
    {
      command: `pnpm exec wrangler dev --ip 127.0.0.1 --port ${lockedPort} --var LOCK_PASSWORD_SHA256:${TEST_HASH}`,
      // A locked site answers 401, and Playwright counts that as ready.
      url: LOCKED_ORIGIN,
      reuseExistingServer: false,
      env,
    },
  ],
});
