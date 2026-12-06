// The MCP server's Worker. It has no bindings, so it can read nothing and
// keep nothing. server.ts holds all it does.
import { handle } from "./server.ts";

export default {
  fetch(request: Request): Promise<Response> {
    return handle(request);
  },
};
