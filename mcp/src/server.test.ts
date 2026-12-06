import { describe, expect, test } from "vitest";
import { handle, VERSIONS } from "./server.ts";

// The MCP server, over Streamable HTTP, with no session and no login. It
// speaks the protocol versions that start with an initialize handshake.
// A client that also knows the newer kind falls back to these: the spec
// says so for an answer of 400 that is not one of the newer kind's errors.
//
// These tests send real HTTP requests to the Worker's own handler.

const URL_ = "https://mcp.jeremiahcarreon.com/mcp";
const LATEST = "2025-11-25";

function post(
  body: unknown,
  headers: Record<string, string> = {},
  url = URL_,
): Request {
  return new Request(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": LATEST,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const rpc = (method: string, params?: unknown, id: number | string = 1) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params === undefined ? {} : { params }),
});

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

async function result(request: Request): Promise<Record<string, unknown>> {
  const response = await handle(request);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toMatch(/^application\/json/);
  const body = await json(response);
  expect(body.error).toBeUndefined();
  return body.result as Record<string, unknown>;
}

async function callTool(args: unknown) {
  const out = await result(
    post(
      rpc("tools/call", { name: "build_prior_authorization", arguments: args }),
    ),
  );
  const content = out.content as { type: string; text: string }[];
  return {
    isError: out.isError === true,
    text: content.map((one) => one.text).join("\n"),
  };
}

describe("the handshake", () => {
  test("answers initialize with the version the client asked for, and names itself", async () => {
    const out = await result(
      post(
        rpc("initialize", {
          protocolVersion: LATEST,
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        }),
        { "mcp-protocol-version": "" },
      ),
    );
    expect(out.protocolVersion).toBe(LATEST);
    expect(out.capabilities).toEqual({ tools: {}, prompts: {} });
    expect(out.serverInfo).toMatchObject({ name: "jeremiahcarreon.com" });
    expect(String(out.instructions)).toMatch(
      /never paste a key or patient data/i,
    );
  });

  test("offers its newest version when the client asks for one it does not know", async () => {
    const out = await result(
      post(
        rpc("initialize", {
          protocolVersion: "1900-01-01",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        }),
        { "mcp-protocol-version": "" },
      ),
    );
    expect(out.protocolVersion).toBe(VERSIONS[0]);
  });

  test("speaks the three handshake versions", () => {
    expect(VERSIONS).toEqual(["2025-11-25", "2025-06-18", "2025-03-26"]);
  });

  test("gives no session: no session header on any answer", async () => {
    const response = await handle(
      post(
        rpc("initialize", {
          protocolVersion: LATEST,
          capabilities: {},
          clientInfo: { name: "t", version: "1" },
        }),
      ),
    );
    expect(response.headers.get("mcp-session-id")).toBeNull();
  });

  test("takes a notification with 202 and no body", async () => {
    const response = await handle(
      post({ jsonrpc: "2.0", method: "notifications/initialized" }),
    );
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  test("answers ping", async () => {
    expect(await result(post(rpc("ping")))).toEqual({});
  });
});

describe("the tool and the prompt", () => {
  test("lists one tool, with a schema that has no place for a key or patient data", async () => {
    const out = await result(post(rpc("tools/list")));
    const tools = out.tools as {
      name: string;
      inputSchema: Record<string, unknown>;
    }[];
    expect(tools.map((tool) => tool.name)).toEqual([
      "build_prior_authorization",
    ]);
    const schema = JSON.stringify(tools[0]?.inputSchema);
    expect(schema).not.toMatch(
      /key"|token|secret|password|patient_id|letter_text/i,
    );
    expect(tools[0]?.inputSchema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["step"],
    });
  });

  test("a call gives the step's text", async () => {
    const { isError, text } = await callTool({ step: 1 });
    expect(isError).toBe(false);
    expect(text).toContain("Step 1 of 7");
    expect(text).toMatch(/Which EHR/);
  });

  test("a call with a key in it is refused, as a tool error, and the key is not said back", async () => {
    const key = "sk-live-0123456789abcdefABCDEF";
    const { isError, text } = await callTool({
      step: 2,
      answers: { ehr: key },
    });
    expect(isError).toBe(true);
    expect(text).toMatch(/not into this chat/i);
    expect(text).not.toContain(key);
  });

  test("a call to a tool it does not have is an error", async () => {
    const response = await handle(
      post(rpc("tools/call", { name: "read_files", arguments: {} })),
    );
    const body = await json(response);
    expect(body.error).toMatchObject({ code: -32602 });
  });

  test("lists one prompt, and gives its text", async () => {
    const list = await result(post(rpc("prompts/list")));
    expect((list.prompts as { name: string }[]).map((one) => one.name)).toEqual(
      ["build-prior-authorization"],
    );
    const got = await result(
      post(rpc("prompts/get", { name: "build-prior-authorization" })),
    );
    const messages = got.messages as {
      role: string;
      content: { text: string };
    }[];
    expect(messages[0]?.role).toBe("user");
    expect(messages[0]?.content.text).toMatch(/build_prior_authorization/);
  });
});

describe("what it refuses", () => {
  test("a method it does not know: -32601", async () => {
    const body = await json(await handle(post(rpc("resources/list"))));
    expect(body.error).toMatchObject({ code: -32601 });
    expect(body.id).toBe(1);
  });

  test("a body that is not JSON: 400, with -32700", async () => {
    const response = await handle(post("{not json"));
    expect(response.status).toBe(400);
    expect((await json(response)).error).toMatchObject({ code: -32700 });
  });

  test.each([
    ["a batch", [rpc("ping"), rpc("ping", undefined, 2)]],
    ["not JSON-RPC 2.0", { jsonrpc: "1.0", id: 1, method: "ping" }],
  ])("%s: 400, with -32600", async (_, body) => {
    const response = await handle(post(body));
    expect(response.status).toBe(400);
    expect((await json(response)).error).toMatchObject({ code: -32600 });
  });

  test("a version it does not speak, after the handshake: 400, and not the newer kind's error", async () => {
    const response = await handle(
      post(rpc("tools/list"), { "mcp-protocol-version": "2026-07-28" }),
    );
    expect(response.status).toBe(400);
    const body = await json(response);
    // -32022 would tell a client of the newer kind to retry in its own
    // kind. Any other code tells it to fall back to the handshake.
    expect(body.error).toMatchObject({ code: -32600 });
  });

  test("a GET: 405, because it opens no stream", async () => {
    const response = await handle(new Request(URL_, { method: "GET" }));
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });

  test("a DELETE: 405, because there is no session to end", async () => {
    const response = await handle(new Request(URL_, { method: "DELETE" }));
    expect(response.status).toBe(405);
  });

  test("a page on another site calling it from a browser: 403", async () => {
    const response = await handle(
      post(rpc("ping"), { origin: "https://elsewhere.example" }),
    );
    expect(response.status).toBe(403);
  });

  test("its own site may call it from a browser", async () => {
    const response = await handle(
      post(rpc("ping"), { origin: "https://jeremiahcarreon.com" }),
    );
    expect(response.status).toBe(200);
  });

  test("another path: 404, with a pointer to /mcp", async () => {
    const response = await handle(
      post(rpc("ping"), {}, "https://mcp.jeremiahcarreon.com/"),
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("/mcp");
  });

  test("a body over 16 KB: 413", async () => {
    const response = await handle(
      post(rpc("ping", { pad: "x".repeat(17_000) })),
    );
    expect(response.status).toBe(413);
  });
});

describe("what it keeps", () => {
  test("nothing: the same call gives the same answer, whatever came before", async () => {
    const first = await callTool({ step: 7, answers: { size: "small" } });
    await callTool({ step: 7, answers: { size: "large" } });
    const again = await callTool({ step: 7, answers: { size: "small" } });
    expect(again).toEqual(first);
  });

  test("the Worker's settings bind nothing: no storage, no secrets, no logs", async () => {
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(
      new URL("../wrangler.jsonc", import.meta.url),
      "utf8",
    ).replace(/^\s*\/\/.*$/gm, "");
    const config = JSON.parse(text.replace(/,(\s*[}\]])/g, "$1")) as Record<
      string,
      unknown
    >;
    for (const binding of [
      "kv_namespaces",
      "d1_databases",
      "r2_buckets",
      "durable_objects",
      "vars",
      "secrets",
      "services",
      "queues",
      "ai",
      "analytics_engine_datasets",
    ]) {
      expect(config[binding], binding).toBeUndefined();
    }
    expect(config.observability).toEqual({ enabled: false });
    expect(config.workers_dev).toBe(false);
  });
});
