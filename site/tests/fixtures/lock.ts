import { createHash } from "node:crypto";

// The browser tests serve the built site twice. Most tests use the copy
// with the lock off, so they see the site as it will be once it opens.
// lock.spec.ts uses a second copy, locked with this made-up password. The
// owner's password is not in the repo, and no test needs it.

export const TEST_PASSWORD = "a made-up password, only for the browser tests";

export const TEST_HASH = createHash("sha256")
  .update(TEST_PASSWORD)
  .digest("hex");

/** Where the locked copy is served. */
export const LOCKED_ORIGIN = "http://127.0.0.1:4322";
