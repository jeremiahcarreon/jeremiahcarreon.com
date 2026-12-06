// An MCP server over Streamable HTTP, with no session, no login, and no
// storage. One POST holds one JSON-RPC message, and the answer is one
// JSON object. Nothing a caller sends is kept.
//
// It speaks the protocol versions that start with an initialize
// handshake. The spec of 2026-07-28 says a client that also knows those
// falls back to them when a request of the newer kind gets a 400 that is
// not one of the newer kind's own errors. So a version it does not speak
// gets -32600, and never -32022.

import { checkAnswers, stepText } from "./flow.ts";

export const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

const PATH = "/mcp";
const SITE = "https://jeremiahcarreon.com";
/** The largest body it reads, in bytes. A call to its one tool is small. */
const LIMIT = 16 * 1024;
const TOOL = "build_prior_authorization";
const PROMPT = "build-prior-authorization";

const INSTRUCTIONS = [
  "This server walks a visitor through building their own prior authorization flow, one step at a time, with Jeremiah Carreon's defaults.",
  `Call ${TOOL} with step 1, ask the visitor each question in your own words, and call it again with the next step and the answers so far.`,
  "Never paste a key or patient data into a call, and never ask the visitor to paste one into the chat. Keys and patient details stay in a file or a terminal on the visitor's own machine.",
].join(" ");

const TOOLS = [
  {
    name: TOOL,
    title: "Build your own prior authorization flow",
    description:
      "One step of a guided build of a prior authorization flow: which EHR, its API, a safely saved key, one test patient, earlier letters, and the size of the job. Then a plan with Jeremiah Carreon's defaults. It takes no key and no patient data.",
    inputSchema: {
      type: "object",
      properties: {
        step: {
          type: "integer",
          minimum: 1,
          maximum: 7,
          description: "Which step to show, from 1 to 7.",
        },
        answers: {
          type: "object",
          description: "The visitor's answers so far. Short choices only.",
          properties: {
            ehr: {
              type: "string",
              maxLength: 40,
              description: "The EHR's name, in plain words.",
            },
            has_api: { type: "string", enum: ["yes", "no", "not sure"] },
            key_saved: {
              type: "string",
              enum: ["yes", "no"],
              description:
                "Whether the visitor saved their API credential on their own machine.",
            },
            test_patient_ready: { type: "string", enum: ["yes", "no"] },
            earlier_letters: { type: "string", enum: ["yes", "no"] },
            size: { type: "string", enum: ["small", "large"] },
          },
          additionalProperties: false,
        },
      },
      required: ["step"],
      additionalProperties: false,
    },
  },
];

const PROMPTS = [
  {
    name: PROMPT,
    title: "Build your own prior authorization flow",
    description: "Starts the guided build at step 1.",
  },
];

const HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

type Id = string | number | null;

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...HEADERS },
  });
}

const ok = (id: Id, result: unknown) =>
  reply(200, { jsonrpc: "2.0", id, result });

const fail = (status: number, id: Id, code: number, message: string) =>
  reply(status, { jsonrpc: "2.0", id, error: { code, message } });

function plain(
  status: number,
  text: string,
  more: Record<string, string> = {},
) {
  return new Response(text, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      ...HEADERS,
      ...more,
    },
  });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** One JSON-RPC request, answered. */
function answer(
  id: Id,
  method: string,
  params: Record<string, unknown>,
): Response {
  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const version =
        typeof asked === "string" && VERSIONS.includes(asked)
          ? asked
          : VERSIONS[0];
      return ok(id, {
        protocolVersion: version,
        capabilities: { tools: {}, prompts: {} },
        serverInfo: {
          name: "jeremiahcarreon.com",
          title: "Build your own, from jeremiahcarreon.com",
          version: "1.0.0",
        },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, { tools: TOOLS });
    case "tools/call": {
      if (params.name !== TOOL) {
        return fail(200, id, -32602, `This server has one tool, ${TOOL}.`);
      }
      const checked = checkAnswers(params.arguments ?? {});
      const text = checked.ok
        ? stepText(checked.step, checked.answers)
        : checked.reason;
      return ok(id, {
        content: [{ type: "text", text }],
        isError: !checked.ok,
      });
    }
    case "prompts/list":
      return ok(id, { prompts: PROMPTS });
    case "prompts/get": {
      if (params.name !== PROMPT) {
        return fail(200, id, -32602, `This server has one prompt, ${PROMPT}.`);
      }
      return ok(id, {
        description: PROMPTS[0]?.description,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Walk the visitor through building their own prior authorization flow. Call ${TOOL} with step 1, ask each question in turn, and never ask for a key or patient data in the chat.`,
            },
          },
        ],
      });
    }
    default:
      return fail(200, id, -32601, `This server does not know ${method}.`);
  }
}

/** The Worker's whole handler. */
export async function handle(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== PATH) {
    return plain(404, `This server answers at ${PATH}.`);
  }
  // A browser page may call it only from this site.
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== SITE) {
    return plain(403, "This server does not answer pages on other sites.");
  }
  if (request.method !== "POST") {
    return plain(405, "This server takes POST only. It opens no stream.", {
      allow: "POST",
    });
  }

  const text = await request.text();
  if (new TextEncoder().encode(text).length > LIMIT) {
    return plain(413, "That message is too large for this server.");
  }

  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return fail(400, null, -32700, "The body is not JSON.");
  }
  if (!isRecord(message) || message.jsonrpc !== "2.0") {
    return fail(400, null, -32600, "Send one JSON-RPC 2.0 message per POST.");
  }

  const { id, method } = message;
  // A notification, or a client's answer: taken, with nothing to say.
  if (!("id" in message) || typeof method !== "string") {
    return new Response(null, { status: 202, headers: HEADERS });
  }
  const theId: Id =
    typeof id === "string" || typeof id === "number" ? id : null;

  // After the handshake, the client names its version on every request.
  const version = request.headers.get("mcp-protocol-version") ?? "";
  if (
    method !== "initialize" &&
    version !== "" &&
    !VERSIONS.includes(version)
  ) {
    return fail(
      400,
      theId,
      -32600,
      `This server speaks MCP ${VERSIONS.join(", ")}. Start with initialize.`,
    );
  }

  const params = isRecord(message.params) ? message.params : {};
  return answer(theId, method, params);
}
