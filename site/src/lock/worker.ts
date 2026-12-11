// The file Cloudflare starts, as wrangler.jsonc names it. lock.ts holds
// the lock. This file holds only the default export, because Cloudflare
// reads every named export of this file as a way in.
import { answer, type Env } from "./lock";

export default {
  fetch: (request: Request, env: Env): Promise<Response> =>
    answer(request, env),
};
