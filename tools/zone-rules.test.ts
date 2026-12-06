import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import {
  checkZone,
  readWanted,
  type Answer,
  type Wanted,
  type ZoneInput,
} from "./zone.ts";
import { runZoneCommand } from "./zone-command.ts";
import type { Rule } from "./zone-rules.ts";

// A zone has rules that run before a request reaches the site: a rewrite
// of an address, a redirect. Cloudflare keeps them in phases. Each phase
// has one list, behind one address, and a change replaces the whole list.
//
//   GET /zones/{zone}/rulesets/phases/{phase}/entrypoint  -> result: { rules: [...] }
//   PUT /zones/{zone}/rulesets/phases/{phase}/entrypoint  with { rules: [...] }
//
// The file names the rules a phase has to hold. A phase the file names
// may hold those rules and no other. A rule made by hand in Cloudflare's
// dashboard shows up as a difference.
//
// The stand-in answers in the shape of Cloudflare's API reference. It
// can't prove Cloudflare answers that way. The first real report does.

const ZONE = "example.test";
const PHASE = "http_request_transform";
const PATH = `/rulesets/phases/${PHASE}/entrypoint`;

const card: Rule = {
  ref: "curl_gets_the_card",
  name: "Give curl the text card",
  why: "The brief says so.",
  expression: '(http.request.uri.path eq "/")',
  action: "rewrite",
  parameters: { uri: { path: { value: "/card.txt" } } },
};
const second: Rule = {
  ref: "second_rule",
  name: "A second rule",
  why: "It is made up.",
  expression: '(http.request.uri.path eq "/old")',
  action: "rewrite",
  parameters: { uri: { path: { value: "/new" } } },
};

const wanted: Wanted = {
  zone: ZONE,
  settings: [
    { id: "email_obfuscation", value: "off", why: "It rewrites addresses." },
  ],
  rules: [{ phase: PHASE, rules: [card, second] }],
};

const ok = (result: unknown): Answer => ({
  status: 200,
  body: { success: true, errors: [], messages: [], result },
});

const refused = (status: number, code: number, message: string): Answer => ({
  status,
  body: { success: false, errors: [{ code, message }], messages: [] },
});

type Method = "GET" | "PATCH" | "PUT" | "POST";
type Live = Record<string, unknown>;

/** A rule as Cloudflare answers with it. */
const live = (rule: Rule, more: Live = {}): Live => ({
  id: `id-of-${rule.ref}`,
  version: "1",
  last_updated: "2026-12-05T10:00:00Z",
  ref: rule.ref,
  description: rule.name,
  expression: rule.expression,
  action: rule.action,
  action_parameters: rule.parameters,
  enabled: true,
  ...more,
});

/** A stand-in for one zone at Cloudflare, with its rules. */
class Zone {
  name = ZONE;
  email = "off";
  /** Each phase's rules as they are live. A phase that is not here has no list yet. */
  readonly phases = new Map<string, Live[]>([
    [PHASE, [live(card), live(second)]],
  ]);
  /** Every call, as text. */
  readonly calls: string[] = [];
  /** The body of every change. */
  readonly sent: unknown[] = [];
  readonly waited: number[] = [];
  readonly said: string[] = [];
  /** Answers one call in place of the stand-in. */
  instead: (method: Method, path: string, tries: number) => Answer | undefined =
    () => undefined;

  private tries = new Map<string, number>();

  call = (method: Method, path: string, body?: unknown) => {
    this.calls.push(`${method} ${path}`);
    if (method !== "GET") this.sent.push(body);
    const key = `${method} ${path}`;
    const tries = (this.tries.get(key) ?? 0) + 1;
    this.tries.set(key, tries);
    return Promise.resolve(
      this.instead(method, path, tries) ?? this.answer(method, path, body),
    );
  };

  private answer(method: Method, path: string, body: unknown): Answer {
    if (path === "") return ok({ id: "a-zone-id", name: this.name });
    if (path === "/settings/email_obfuscation") {
      return ok({ id: "email_obfuscation", value: this.email, editable: true });
    }
    const phase = /^\/rulesets\/phases\/([a-z_]+)\/entrypoint$/.exec(path)?.[1];
    if (phase === undefined || method === "PATCH") {
      return refused(404, 7003, "No route for that URI");
    }
    if (method === "PUT") {
      const rules = (body as { rules?: Live[] } | undefined)?.rules ?? [];
      this.phases.set(
        phase,
        rules.map((rule, at) => ({
          id: `id-${String(at)}`,
          version: "1",
          last_updated: "2026-12-05T10:00:00Z",
          ...rule,
        })),
      );
    }
    const rules = this.phases.get(phase);
    // Cloudflare's reference does not say what a phase with no list
    // answers. The tool takes a plain "not found" to mean no list yet.
    if (rules === undefined) {
      return refused(404, 10003, "could not find the entry point");
    }
    return ok({ id: "a-ruleset-id", kind: "zone", phase, rules });
  }

  wait = (milliseconds: number): Promise<void> => {
    this.waited.push(milliseconds);
    return Promise.resolve();
  };

  say = (line: string): void => {
    this.said.push(line);
  };

  /** The calls that change something. */
  changes(): string[] {
    return this.calls.filter((call) => !call.startsWith("GET"));
  }

  rules(): Live[] {
    return this.phases.get(PHASE) ?? [];
  }
}

const input = (zone: Zone, more: Partial<ZoneInput> = {}): ZoneInput => ({
  wanted,
  mode: "report",
  call: zone.call,
  wait: zone.wait,
  say: zone.say,
  ...more,
});

/** What an apply has to send for the file's two rules. */
const body = {
  rules: [card, second].map((rule) => ({
    ref: rule.ref,
    description: rule.name,
    expression: rule.expression,
    action: rule.action,
    action_parameters: rule.parameters,
    enabled: true,
  })),
};

describe("a report on a zone whose rules are as the file says", () => {
  test("ends with 0, and reads each phase once, after the settings", async () => {
    const zone = new Zone();
    expect(await checkZone(input(zone))).toBe(0);
    expect(zone.calls).toEqual([
      "GET ",
      "GET /settings/email_obfuscation",
      `GET ${PATH}`,
    ]);
  });

  // Routine.
  test("prints one line for each rule, and counts them", async () => {
    const zone = new Zone();
    await checkZone(input(zone));
    expect(zone.said).toEqual([
      `The zone is ${ZONE}.`,
      'ok       email_obfuscation is "off"',
      "ok       rule curl_gets_the_card is as the file says",
      "ok       rule second_rule is as the file says",
      "All 1 settings are as the file says. All 2 rules are as the file says.",
    ]);
  });

  test("a rule holds when Cloudflare's answer says more about it than the file does", async () => {
    const zone = new Zone();
    const plain = live(card, {
      action_parameters: {
        uri: { path: { value: "/card.txt" }, origin: false },
      },
      categories: [],
    });
    delete plain.enabled;
    zone.phases.set(PHASE, [plain, live(second)]);
    expect(await checkZone(input(zone))).toBe(0);
    expect(zone.said).toContain(
      "ok       rule curl_gets_the_card is as the file says",
    );
  });

  test("a file with no rules asks about none", async () => {
    const zone = new Zone();
    const plain: Wanted = { zone: ZONE, settings: wanted.settings };
    expect(await checkZone(input(zone, { wanted: plain }))).toBe(0);
    expect(zone.calls).toEqual(["GET ", "GET /settings/email_obfuscation"]);
    expect(zone.said.at(-1)).toBe("All 1 settings are as the file says.");
  });
});

describe("a report on a zone where the rules differ", () => {
  test("a phase with no list yet: each rule is missing, the run ends with 1, and nothing is changed", async () => {
    const zone = new Zone();
    zone.phases.clear();
    expect(await checkZone(input(zone))).toBe(1);
    expect(zone.changes()).toEqual([]);
    expect(zone.said.slice(2)).toEqual([
      "MISSING  rule curl_gets_the_card is not in the zone. The brief says so.",
      "MISSING  rule second_rule is not in the zone. It is made up.",
      "All 1 settings are as the file says. 2 things about the rules differ from the file.",
    ]);
  });

  test("a list that Cloudflare answers with no rules in it is an empty list", async () => {
    const zone = new Zone();
    zone.instead = (method, path) =>
      method === "GET" && path === PATH
        ? ok({ id: "a-ruleset-id", phase: PHASE })
        : undefined;
    expect(await checkZone(input(zone))).toBe(1);
    expect(zone.said).toContain(
      "MISSING  rule curl_gets_the_card is not in the zone. The brief says so.",
    );
  });

  test.each<[string, Live]>([
    ["its expression", { expression: '(http.request.uri.path eq "/x")' }],
    ["its action", { action: "redirect" }],
    [
      "what its action does",
      { action_parameters: { uri: { path: { value: "/other.txt" } } } },
    ],
    ["what its action does", { action_parameters: {} }],
    ["its name", { description: "Another name" }],
    ["that it is switched off", { enabled: false }],
  ])(
    "a rule differs in %s: the run ends with 1 and says so",
    async (part, change) => {
      const zone = new Zone();
      zone.phases.set(PHASE, [live(card, change), live(second)]);
      expect(await checkZone(input(zone))).toBe(1);
      expect(zone.said).toContain(
        `DIFFERS  rule curl_gets_the_card is not as the file says: ${part}. The brief says so.`,
      );
      expect(zone.said).toContain(
        "ok       rule second_rule is as the file says",
      );
      expect(zone.changes()).toEqual([]);
    },
  );

  test("a rule that differs in two ways has both named", async () => {
    const zone = new Zone();
    zone.phases.set(PHASE, [
      live(card, { expression: "(true)", description: "x" }),
      live(second),
    ]);
    await checkZone(input(zone));
    expect(zone.said).toContain(
      "DIFFERS  rule curl_gets_the_card is not as the file says: its expression, its name. The brief says so.",
    );
  });

  test("a rule the file does not name: the run ends with 1, and the log says an apply would take it out", async () => {
    const zone = new Zone();
    zone.phases.set(PHASE, [
      live(card),
      live(second),
      live({ ...second, ref: "made_by_hand" }),
    ]);
    expect(await checkZone(input(zone))).toBe(1);
    expect(zone.said).toContain(
      `EXTRA    ${PHASE} holds a rule the file does not name: made_by_hand. An apply would take it out.`,
    );
    expect(zone.said.at(-1)).toBe(
      "All 1 settings are as the file says. 1 thing about the rules differs from the file.",
    );
  });

  test("the file's rules in another order: the run ends with 1", async () => {
    const zone = new Zone();
    zone.phases.set(PHASE, [live(second), live(card)]);
    expect(await checkZone(input(zone))).toBe(1);
    expect(zone.said).toContain(
      `DIFFERS  ${PHASE} runs its rules in another order than the file's.`,
    );
  });
});

describe("applying the file's rules", () => {
  test("a phase with no list yet gets one change: the file's rules, whole, in the file's order", async () => {
    const zone = new Zone();
    zone.phases.clear();
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(0);
    expect(zone.changes()).toEqual([`PUT ${PATH}`]);
    expect(zone.sent).toEqual([body]);
    expect(zone.rules().map((rule) => rule.ref)).toEqual([
      "curl_gets_the_card",
      "second_rule",
    ]);
  });

  test("what is sent for a rule is Cloudflare's own fields, and not the file's reason", async () => {
    const zone = new Zone();
    zone.phases.clear();
    await checkZone(input(zone, { mode: "apply" }));
    const [first] = (zone.sent[0] as { rules: Live[] }).rules;
    expect(Object.keys(first ?? {}).sort()).toEqual([
      "action",
      "action_parameters",
      "description",
      "enabled",
      "expression",
      "ref",
    ]);
    expect(first?.enabled).toBe(true);
  });

  test("one rule that differs: the whole list is sent again, because a change replaces the list", async () => {
    const zone = new Zone();
    zone.phases.set(PHASE, [live(card, { enabled: false }), live(second)]);
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(0);
    expect(zone.sent).toEqual([body]);
    expect(zone.rules()[0]?.enabled).toBe(true);
  });

  test("a rule the file does not name is taken out", async () => {
    const zone = new Zone();
    zone.phases.set(PHASE, [
      live({ ...second, ref: "made_by_hand" }),
      live(card),
      live(second),
    ]);
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(0);
    expect(zone.rules().map((rule) => rule.ref)).toEqual([
      "curl_gets_the_card",
      "second_rule",
    ]);
  });

  test("a phase where nothing differs is read, and gets no change", async () => {
    const zone = new Zone();
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(0);
    expect(zone.calls).toContain(`GET ${PATH}`);
    expect(zone.changes()).toEqual([]);
  });

  test("a change Cloudflare refuses ends the run with 1, and the log gives its words", async () => {
    const zone = new Zone();
    zone.phases.clear();
    zone.instead = (method) =>
      method === "PUT"
        ? refused(403, 10000, "Authentication error")
        : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(1);
    expect(zone.said).toContain(
      `DIFFERS  ${PHASE} still differs from the file. The change was not made. Cloudflare answered with the status 403: Authentication error (code 10000).`,
    );
    expect(zone.said.join("\n")).not.toContain("CHANGED");
  });

  test("a change that Cloudflare accepts but does not make ends the run with 1", async () => {
    const zone = new Zone();
    zone.phases.clear();
    zone.instead = (method) =>
      method === "PUT"
        ? ok({ id: "a-ruleset-id", phase: PHASE, rules: [live(card)] })
        : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(1);
    expect(zone.said).toContain(
      `DIFFERS  ${PHASE} still differs from the file. The change was not made. Cloudflare answered with the status 200.`,
    );
  });

  test("a change is sent once, and never sent again by this tool", async () => {
    const zone = new Zone();
    zone.phases.clear();
    zone.instead = (method) =>
      method === "PUT" ? { status: 500, body: undefined } : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(1);
    expect(zone.changes()).toEqual([`PUT ${PATH}`]);
    expect(zone.waited).toEqual([]);
  });

  // Routine.
  test("says what it changed", async () => {
    const zone = new Zone();
    zone.phases.clear();
    await checkZone(input(zone, { mode: "apply" }));
    expect(zone.said.slice(2)).toEqual([
      `CHANGED  ${PHASE} now holds the file's 2 rules.`,
      "All 1 settings are as the file says. The rules of 1 phase were changed. All 2 rules are now as the file says.",
    ]);
  });
});

describe("a phase that can't be read", () => {
  test("the run ends with 2, each of its rules counts as unread, and nothing is changed", async () => {
    const zone = new Zone();
    zone.instead = (method, path) =>
      method === "GET" && path === PATH
        ? refused(403, 10000, "Authentication error")
        : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(2);
    expect(zone.changes()).toEqual([]);
    expect(zone.said.slice(2)).toEqual([
      `UNKNOWN  ${PHASE} and its 2 rules could not be read. Cloudflare answered with the status 403: Authentication error (code 10000).`,
      "All 1 settings are as the file says. 2 of 2 rules could not be read, so the zone was not fully checked.",
    ]);
  });

  test.each<[string, Answer]>([
    [
      "an answer that says it failed, whatever comes with it",
      {
        status: 200,
        body: { success: false, errors: [], result: { rules: [live(card)] } },
      },
    ],
    ["rules that are not a list", ok({ rules: "none" })],
    ["a rule that is not an object", ok({ rules: ["curl_gets_the_card"] })],
    ["a rule with no name of its own", ok({ rules: [{ expression: "x" }] })],
    ["a not found with a status of 200", ok(undefined)],
  ])("%s is not trusted: the run ends with 2", async (_label, answer) => {
    const zone = new Zone();
    zone.instead = (method, path) =>
      method === "GET" && path === PATH ? answer : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(2);
    expect(zone.changes()).toEqual([]);
    expect(zone.said.join("\n")).toContain(`UNKNOWN  ${PHASE} and its 2 rules`);
  });

  test.each([
    ["no answer", { status: 0, body: undefined }],
    ["a server in trouble", { status: 502, body: undefined }],
    ["a server that asks for patience", { status: 429, body: undefined }],
  ])(
    "%s is asked three times, and then the run ends with 2",
    async (_label, answer) => {
      const zone = new Zone();
      zone.instead = (_method, path) => (path === PATH ? answer : undefined);
      expect(await checkZone(input(zone))).toBe(2);
      expect(zone.calls.filter((call) => call === `GET ${PATH}`)).toHaveLength(
        3,
      );
      expect(zone.waited).toEqual([2000, 4000]);
    },
  );
});

describe("what reaches the log from the rules", () => {
  test("a live rule's own words are never printed", async () => {
    const zone = new Zone();
    zone.phases.set(PHASE, [
      live(card, {
        expression:
          '(http.host eq "private.example" and http.cookie contains "a-secret-word")',
        description: "For someone@example.com",
      }),
      live(second),
      live({
        ...second,
        ref: "made_by_hand",
        name: "Ask someone@example.com",
        expression: '(http.host eq "private.example")',
      }),
    ]);
    expect(await checkZone(input(zone))).toBe(1);
    const log = zone.said.join("\n");
    expect(log).toContain("made_by_hand");
    expect(log).not.toContain("example.com");
    expect(log).not.toContain("private.example");
    expect(log).not.toContain("a-secret-word");
  });

  test("a name of a rule that is not plain is not printed", async () => {
    for (const ref of [
      "x\n::error::made up",
      "##[error]made up",
      "a".repeat(65),
      "",
    ]) {
      const zone = new Zone();
      zone.phases.set(PHASE, [
        live(card),
        live(second),
        live({ ...second, ref }),
      ]);
      expect(await checkZone(input(zone)), JSON.stringify(ref)).toBe(1);
      expect(zone.said).toContain(
        `EXTRA    ${PHASE} holds a rule the file does not name: one whose name this tool does not print. An apply would take it out.`,
      );
      for (const line of zone.said) {
        expect(line.includes("\n")).toBe(false);
        expect(line.includes("##[")).toBe(false);
      }
    }
  });
});

describe("reading a file that has rules", () => {
  const one = { id: "email_obfuscation", value: "off", why: "A reason." };
  const file = (rules: unknown) =>
    JSON.stringify({ zone: ZONE, settings: [one], rules });
  const phase = (rules: unknown, name: unknown = PHASE) => ({
    phase: name,
    rules,
  });

  test("the zone, its settings, and each phase's rules", () => {
    expect(readWanted(JSON.stringify(wanted))).toEqual({ ok: true, wanted });
  });

  test("a file with no rules is read as before, with no rules", () => {
    const read = readWanted(JSON.stringify({ zone: ZONE, settings: [one] }));
    expect(read).toEqual({ ok: true, wanted: { zone: ZONE, settings: [one] } });
  });

  test.each([
    ["rules that are not a list", file({ [PHASE]: [card] })],
    ["an empty list of phases, which would pass on nothing", file([])],
    ["a phase that is not an object", file([PHASE])],
    ["a phase with no name", file([{ rules: [card] }])],
    [
      "a phase this tool does not know",
      file([phase([card], "http_request_firewall_custom")]),
    ],
    [
      "a phase named like a part that every object has",
      file([phase([card], "constructor")]),
    ],
    ["the same phase twice", file([phase([card]), phase([second])])],
    ["a phase with no rules", file([{ phase: PHASE }])],
    ["a phase with an empty list of rules", file([phase([])])],
    [
      "a key it does not know in a phase",
      file([{ phase: PHASE, rules: [card], more: 1 }]),
    ],
    ["a rule that is not an object", file([phase(["curl"])])],
    ["a rule with no name of its own", file([phase([{ ...card, ref: "" }])])],
    [
      "a rule whose own name has a space",
      file([phase([{ ...card, ref: "curl gets it" }])]),
    ],
    [
      "a rule whose own name is longer than 64 characters",
      file([phase([{ ...card, ref: "a".repeat(65) }])]),
    ],
    ["the same rule twice", file([phase([card, card])])],
    ["a rule with no name to show", file([phase([{ ...card, name: " " }])])],
    ["a rule with no reason", file([phase([{ ...card, why: "" }])])],
    ["a rule with no expression", file([phase([{ ...card, expression: "" }])])],
    [
      "an expression with a line break in it",
      file([phase([{ ...card, expression: "(true)\n" }])]),
    ],
    [
      "an expression longer than Cloudflare takes",
      file([phase([{ ...card, expression: `(${"a".repeat(4096)})` }])]),
    ],
    [
      "an action that is not this phase's",
      file([phase([{ ...card, action: "redirect" }])]),
    ],
    [
      "an action's settings that are not an object",
      file([phase([{ ...card, parameters: "/card.txt" }])]),
    ],
    [
      "an action's settings with a list inside",
      file([phase([{ ...card, parameters: { uri: ["/card.txt"] } }])]),
    ],
    [
      "a key it does not know in a rule",
      file([phase([{ ...card, enabled: false }])]),
    ],
    [
      "a rule with a key missing",
      file([
        phase([
          {
            ref: card.ref,
            name: card.name,
            why: card.why,
            expression: card.expression,
            action: card.action,
          },
        ]),
      ]),
    ],
    [
      "a key it does not know at the top, next to the rules",
      JSON.stringify({
        zone: ZONE,
        settings: [one],
        rules: [phase([card])],
        more: 1,
      }),
    ],
  ])("%s is refused", (_label, text) => {
    expect(readWanted(text)).toEqual({
      ok: false,
      why: "The file of zone settings is not in the shape this tool reads.",
    });
  });
});

// The wiring: which address is asked, how, and with which token.
describe("the command, for the rules", () => {
  const TOKEN = "made-up-token-0123456789abcdefghij";
  const ZONE_ID = "0123456789abcdef0123456789abcdef";
  const API = `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}`;
  const repo = join(import.meta.dirname, "..");
  const address = `${API}${PATH}`;

  const run = async (args: string[], rules: Live[] | undefined) => {
    const asked: {
      method: string;
      url: string;
      token: string;
      body: string;
    }[] = [];
    const said: string[] = [];
    let held = rules;
    const fetchIt = ((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const sent = typeof init?.body === "string" ? init.body : "";
      asked.push({
        method,
        url,
        token: new Headers(init?.headers).get("authorization") ?? "",
        body: sent,
      });
      const reply = (status: number, value: unknown) =>
        Promise.resolve(new Response(JSON.stringify(value), { status }));
      const yes = (result: unknown) => reply(200, { success: true, result });
      if (url === API) return yes({ name: ZONE });
      if (url === `${API}/settings/email_obfuscation`) {
        return yes({ id: "email_obfuscation", value: "off" });
      }
      if (url === address) {
        if (method === "PUT") {
          held = (JSON.parse(sent) as { rules: Live[] }).rules;
        }
        return held === undefined
          ? reply(404, {
              success: false,
              errors: [{ code: 10003, message: "could not find it" }],
            })
          : yes({ phase: PHASE, rules: held });
      }
      return reply(404, {});
    }) as typeof fetch;
    const code = await runZoneCommand({
      args,
      env: { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ZONE_ID: ZONE_ID },
      readFile: (path) =>
        path === join(repo, "infra", "zone", "settings.json")
          ? JSON.stringify(wanted)
          : undefined,
      fetchIt,
      wait: () => Promise.resolve(),
      say: (line) => {
        said.push(line);
      },
    });
    return { code, asked, said, held: () => held };
  };

  test("a report reads the phase's list from Cloudflare's API with the token, and sends no change", async () => {
    const { code, asked } = await run(["report"], [live(card), live(second)]);
    expect(code).toBe(0);
    expect(asked.at(-1)).toEqual({
      method: "GET",
      url: address,
      token: `Bearer ${TOKEN}`,
      body: "",
    });
    expect(asked.every((request) => request.method === "GET")).toBe(true);
  });

  test("an apply sends one change to the phase's own address, as JSON, with the token", async () => {
    const { code, asked, said, held } = await run(["apply"], undefined);
    expect(code).toBe(0);
    expect(asked.filter((request) => request.method !== "GET")).toEqual([
      {
        method: "PUT",
        url: address,
        token: `Bearer ${TOKEN}`,
        body: JSON.stringify(body),
      },
    ]);
    expect(held()?.map((rule) => rule.ref)).toEqual([
      "curl_gets_the_card",
      "second_rule",
    ]);
    expect(said).toContain(`CHANGED  ${PHASE} now holds the file's 2 rules.`);
  });
});

// The file that says what this site's zone has to be.
describe("the rules in infra/zone/settings.json", () => {
  const top = join(import.meta.dirname, "..");
  const read = () =>
    readWanted(
      readFileSync(join(top, "infra", "zone", "settings.json"), "utf8"),
    );
  const phases = () => {
    const result = read();
    return result.ok ? (result.wanted.rules ?? []) : [];
  };
  const all = () => phases().flatMap((one) => one.rules);

  test("are two phases: the rewrite, and then the redirect", () => {
    expect(phases().map((one) => one.phase)).toEqual([
      PHASE,
      "http_request_dynamic_redirect",
    ]);
  });

  test("the rewrite phase holds one rule: curl and wget get the text card at the front door", () => {
    expect(
      (phases().find((one) => one.phase === PHASE)?.rules ?? []).map(
        (rule) => ({
          ref: rule.ref,
          action: rule.action,
          parameters: rule.parameters,
          expression: rule.expression,
        }),
      ),
    ).toEqual([
      {
        ref: "curl_gets_the_card",
        action: "rewrite",
        parameters: { uri: { path: { value: "/card.txt" } } },
        expression:
          '(http.request.uri.path eq "/" and (starts_with(http.user_agent, "curl/") or starts_with(http.user_agent, "Wget/")) and not any(http.request.headers["accept"][*] contains "text/html"))',
      },
    ]);
  });

  test("the rule sends them to a file the site builds", () => {
    const [rule] = all();
    expect(rule?.parameters).toEqual({ uri: { path: { value: "/card.txt" } } });
    expect(existsSync(join(top, "site", "src", "pages", "card.txt.ts"))).toBe(
      true,
    );
  });

  test("the file still holds its 35 settings", () => {
    const result = read();
    const plain = result.ok ? result.wanted.settings.length : 0;
    const grouped = result.ok
      ? (result.wanted.groups ?? []).reduce(
          (sum, group) => sum + group.settings.length,
          0,
        )
      : 0;
    expect([plain, grouped]).toEqual([26, 9]);
  });

  // Routine. The name shows in Cloudflare's dashboard, and the reason in
  // the job's log.
  test("each rule has a short name, and a reason of one or two plain sentences", () => {
    expect(all().length).toBeGreaterThan(0);
    for (const rule of all()) {
      expect(rule.name.length, rule.ref).toBeLessThanOrEqual(80);
      expect(rule.name, rule.ref).toMatch(/^[A-Z][^;.]+$/);
      expect(rule.why, rule.ref).toMatch(/^[A-Z][^;]{10,220}\.$/);
      expect(rule.why.includes(String.fromCharCode(0x2014)), rule.ref).toBe(
        false,
      );
    }
  });
});

// The www redirect. Cloudflare's single redirects are one more phase,
// with the action redirect:
//
//   GET /zones/{zone}/rulesets/phases/http_request_dynamic_redirect/entrypoint
//   PUT the same address with { rules: [...] }
const REDIRECT = "http_request_dynamic_redirect";
const REDIRECT_PATH = `/rulesets/phases/${REDIRECT}/entrypoint`;
const www: Rule = {
  ref: "www_goes_to_the_bare_domain",
  name: "Send www to the bare domain",
  why: "The site is served at the bare domain alone.",
  expression: `(http.host eq "www.${ZONE}")`,
  action: "redirect",
  parameters: {
    from_value: {
      target_url: {
        expression: `concat("https://${ZONE}", http.request.uri.path)`,
      },
      status_code: 301,
      preserve_query_string: true,
    },
  },
};
const withRedirect: Wanted = {
  ...wanted,
  rules: [...(wanted.rules ?? []), { phase: REDIRECT, rules: [www] }],
};

describe("the redirect phase", () => {
  test("is read at its own address, after the rewrite phase", async () => {
    const zone = new Zone();
    zone.phases.set(REDIRECT, [live(www)]);
    expect(await checkZone(input(zone, { wanted: withRedirect }))).toBe(0);
    expect(zone.calls.filter((call) => call.includes("rulesets"))).toEqual([
      `GET ${PATH}`,
      `GET ${REDIRECT_PATH}`,
    ]);
    expect(zone.said).toContain(
      "ok       rule www_goes_to_the_bare_domain is as the file says",
    );
  });

  test("with no list yet: the rule is missing, and an apply sends it to the phase's own address", async () => {
    const zone = new Zone();
    expect(await checkZone(input(zone, { wanted: withRedirect }))).toBe(1);
    expect(zone.said).toContain(
      `MISSING  rule www_goes_to_the_bare_domain is not in the zone. ${www.why}`,
    );
    const again = new Zone();
    expect(
      await checkZone(input(again, { wanted: withRedirect, mode: "apply" })),
    ).toBe(0);
    expect(again.calls.filter((call) => call.startsWith("PUT"))).toEqual([
      `PUT ${REDIRECT_PATH}`,
    ]);
    expect(again.phases.get(REDIRECT)).toMatchObject([
      {
        ref: www.ref,
        description: www.name,
        expression: www.expression,
        action: "redirect",
        action_parameters: www.parameters,
        enabled: true,
      },
    ]);
  });

  test("a redirect that sends elsewhere differs, and its target is not printed", async () => {
    const zone = new Zone();
    zone.phases.set(REDIRECT, [
      live(www, {
        action_parameters: {
          from_value: {
            target_url: { expression: '"https://elsewhere.example"' },
            status_code: 301,
            preserve_query_string: true,
          },
        },
      }),
    ]);
    expect(await checkZone(input(zone, { wanted: withRedirect }))).toBe(1);
    expect(zone.said).toContain(
      `DIFFERS  rule www_goes_to_the_bare_domain is not as the file says: what its action does. ${www.why}`,
    );
    expect(zone.said.join("\n")).not.toContain("elsewhere");
  });

  const file = (rules: unknown) =>
    JSON.stringify({
      zone: ZONE,
      settings: [{ id: "email_obfuscation", value: "off", why: "A reason." }],
      rules,
    });

  test("is read from a file, with its rule", () => {
    const read = readWanted(file([{ phase: REDIRECT, rules: [www] }]));
    expect(read.ok && read.wanted.rules).toEqual([
      { phase: REDIRECT, rules: [www] },
    ]);
  });

  test("a rewrite in the redirect phase is refused", () => {
    expect(
      readWanted(
        file([{ phase: REDIRECT, rules: [{ ...www, action: "rewrite" }] }]),
      ).ok,
    ).toBe(false);
  });
});

describe("the redirect in infra/zone/settings.json", () => {
  const top = join(import.meta.dirname, "..");
  const result = readWanted(
    readFileSync(join(top, "infra", "zone", "settings.json"), "utf8"),
  );
  const real = result.ok ? result.wanted : undefined;
  const zone = real?.zone ?? "";
  const rules = real?.rules?.find((one) => one.phase === REDIRECT)?.rules ?? [];

  test("is one rule: a request for www goes to the same path at the bare domain, over https, for good", () => {
    expect(
      rules.map((rule) => ({
        ref: rule.ref,
        expression: rule.expression,
        action: rule.action,
        parameters: rule.parameters,
      })),
    ).toEqual([
      {
        ref: "www_goes_to_the_bare_domain",
        expression: `(http.host eq "www.${zone}")`,
        action: "redirect",
        parameters: {
          from_value: {
            target_url: {
              expression: `concat("https://${zone}", http.request.uri.path)`,
            },
            status_code: 301,
            preserve_query_string: true,
          },
        },
      },
    ]);
  });

  test("the name it sends on has a record of the file's own, with Cloudflare in front", () => {
    expect(
      real?.dns?.records.find((one) => one.name === `www.${zone}`),
    ).toMatchObject({ type: "CNAME", content: zone, proxied: true });
  });
});
