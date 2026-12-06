import { readFileSync } from "node:fs";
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

// Mail for the site's one public address goes on to the owner's own
// inbox. Cloudflare's Email Routing does that, with one rule.
//
//   GET  /zones/{zone}/email/routing                  -> result: { enabled, status }
//   POST /zones/{zone}/email/routing/enable           turns it on, and adds and locks its records
//   GET  /zones/{zone}/email/routing/rules            -> result: [rule, ...], result_info: { total_count }
//   POST /zones/{zone}/email/routing/rules            with { name, enabled, priority, matchers, actions }
//   PUT  /zones/{zone}/email/routing/rules/{id}       the same
//   GET  /zones/{zone}/email/routing/rules/catch_all  -> result: { enabled, matchers, actions }
//   PUT  /zones/{zone}/email/routing/rules/catch_all  the same
//
// The file names the public address. Where its mail goes is a secret of
// the job: MAIL_FORWARD_TO. It is never in the repo, and never in the
// log. Cloudflare's answers hold it in plain text, so no answer's words
// about a rule are ever printed.
//
// The catch-all rule stays off, so mail to any other address is refused.
// A rule the file does not name is a difference. The tool never takes
// one out.
//
// The stand-in answers in the shape of Cloudflare's API reference. It
// can't prove Cloudflare answers that way. The first real report does.

const ZONE = "example.test";
const PUBLIC = `me@${ZONE}`;
// Made up. No line of the log may ever hold it.
const INBOX = "the-owners-inbox@elsewhere.example";
const OTHER = "someone-else@elsewhere.example";

const ROUTING = "/email/routing";
const RULES = "/email/routing/rules";
const CATCH_ALL = "/email/routing/rules/catch_all";

const why = "It is the site's one public address.";

const wanted: Wanted = {
  zone: ZONE,
  settings: [
    { id: "email_obfuscation", value: "off", why: "It rewrites addresses." },
  ],
  mail: { address: PUBLIC, why },
};

const ok = (result: unknown, more: Record<string, unknown> = {}): Answer => ({
  status: 200,
  body: { success: true, errors: [], messages: [], result, ...more },
});

const refused = (status: number, code: number, message: string): Answer => ({
  status,
  body: { success: false, errors: [{ code, message }], messages: [] },
});

type Method = "GET" | "PATCH" | "PUT" | "POST";
type Live = Record<string, unknown>;

/** A list as Cloudflare answers with it when it holds every rule. */
const whole = (list: Live[]): Answer =>
  ok(list, {
    result_info: {
      page: 1,
      per_page: 20,
      count: list.length,
      total_count: list.length,
      total_pages: 1,
    },
  });

const idOf = (count: number) => count.toString(16).padStart(32, "a");

/** The body the tool sends for the file's rule. */
const ruleBody = {
  name: `Forward mail for ${PUBLIC}`,
  enabled: true,
  priority: 0,
  matchers: [{ type: "literal", field: "to", value: PUBLIC }],
  actions: [{ type: "forward", value: [INBOX] }],
};

/** A stand-in for one zone's Email Routing at Cloudflare. */
class Zone {
  enabled = true;
  status = "ready";
  private count = 0;
  rules: Live[] = [];
  catchAll: Live = {
    id: "c".repeat(32),
    enabled: false,
    matchers: [{ type: "all" }],
    actions: [{ type: "drop" }],
    name: "",
  };
  readonly calls: string[] = [];
  readonly sent: unknown[] = [];
  readonly waited: number[] = [];
  readonly said: string[] = [];
  instead: (method: Method, path: string, tries: number) => Answer | undefined =
    () => undefined;
  private tries = new Map<string, number>();

  constructor() {
    this.rules = [this.rule(PUBLIC, [INBOX])];
  }

  /** A rule as Cloudflare answers with it. Its name holds the address it sends to, as in Cloudflare's own example. */
  rule(to: string, forward: string[], more: Live = {}): Live {
    this.count += 1;
    const id = idOf(this.count);
    return {
      id,
      tag: id,
      name: `Send to ${forward.join(", ")} rule.`,
      enabled: true,
      priority: 0,
      source: "api",
      matchers: [{ type: "literal", field: "to", value: to }],
      actions: [{ type: "forward", value: forward }],
      ...more,
    };
  }

  add(to: string, forward: string[], more: Live = {}): Live {
    const made = this.rule(to, forward, more);
    this.rules.push(made);
    return made;
  }

  call = (method: Method, path: string, body?: unknown) => {
    this.calls.push(`${method} ${path}`);
    if (method !== "GET") this.sent.push(body);
    const tried = `${method} ${path}`;
    const tries = (this.tries.get(tried) ?? 0) + 1;
    this.tries.set(tried, tries);
    return Promise.resolve(
      this.instead(method, path, tries) ?? this.answer(method, path, body),
    );
  };

  private answer(method: Method, path: string, body: unknown): Answer {
    if (path === "") return ok({ id: "a-zone-id", name: ZONE });
    if (path === "/settings/email_obfuscation") {
      return ok({ id: "email_obfuscation", value: "off", editable: true });
    }
    const settings = () =>
      ok({
        id: "r".repeat(32),
        name: ZONE,
        enabled: this.enabled,
        status: this.status,
      });
    if (path === ROUTING && method === "GET") return settings();
    if (path === `${ROUTING}/enable` && method === "POST") {
      this.enabled = true;
      this.status = "ready";
      return settings();
    }
    if (path === RULES && method === "GET") return whole(this.rules);
    if (path === RULES && method === "POST") {
      const made = { ...this.rule("", []), ...(body as Live) };
      this.rules.push(made);
      return ok(made);
    }
    if (path === CATCH_ALL && method === "GET") return ok(this.catchAll);
    if (path === CATCH_ALL && method === "PUT") {
      Object.assign(this.catchAll, body);
      return ok(this.catchAll);
    }
    const id = /^\/email\/routing\/rules\/([0-9a-f]{32})$/.exec(path)?.[1];
    const found = this.rules.find((one) => one.id === id);
    if (method === "PUT" && found !== undefined) {
      Object.assign(found, body);
      return ok(found);
    }
    return refused(404, 7003, "No route for that URI");
  }

  wait = (milliseconds: number): Promise<void> => {
    this.waited.push(milliseconds);
    return Promise.resolve();
  };

  say = (line: string): void => {
    this.said.push(line);
  };

  changes(): string[] {
    return this.calls.filter((call) => !call.startsWith("GET"));
  }

  log(): string {
    return this.said.join("\n");
  }
}

const input = (zone: Zone, more: Partial<ZoneInput> = {}): ZoneInput => ({
  wanted,
  mode: "report",
  call: zone.call,
  wait: zone.wait,
  say: zone.say,
  mailTo: INBOX,
  ...more,
});

const apply = (zone: Zone, more: Partial<ZoneInput> = {}) =>
  checkZone(input(zone, { mode: "apply", ...more }));

/** The lines about mail: what comes after the zone's name and its one setting. */
const lines = (zone: Zone) => zone.said.slice(2);

const ALL_FINE =
  "All 1 settings are as the file says. Mail forwarding is as the file says.";
const NEVER =
  "This tool never takes a mail rule out. A person does that, or writes it into the file.";

describe("a report on mail that is as the file says", () => {
  test("ends with 0, and reads the routing, the rules, and the catch-all once each, after the settings", async () => {
    const zone = new Zone();
    expect(await checkZone(input(zone))).toBe(0);
    expect(zone.calls).toEqual([
      "GET ",
      "GET /settings/email_obfuscation",
      `GET ${ROUTING}`,
      `GET ${RULES}`,
      `GET ${CATCH_ALL}`,
    ]);
  });

  // Routine.
  test("prints one line for each, and a sentence at the end", async () => {
    const zone = new Zone();
    await checkZone(input(zone));
    expect(lines(zone)).toEqual([
      "ok       Email Routing is on, and ready",
      `ok       mail to ${PUBLIC} goes to the address in this job's secret`,
      "ok       the catch-all rule is off, so mail to any other address is refused",
      ALL_FINE,
    ]);
  });

  test.each([
    [
      "the public address in capitals",
      { to: PUBLIC.toUpperCase(), inbox: INBOX },
    ],
    ["the inbox in capitals", { to: PUBLIC, inbox: INBOX.toUpperCase() }],
  ])("a rule holds with %s", async (_, { to, inbox }) => {
    const zone = new Zone();
    zone.rules = [zone.rule(to, [inbox])];
    expect(await checkZone(input(zone))).toBe(0);
    expect(lines(zone)).toContain(
      `ok       mail to ${PUBLIC} goes to the address in this job's secret`,
    );
  });

  test("the catch-all rule that Cloudflare lists among the rules is not one too many", async () => {
    const zone = new Zone();
    zone.rules.push({ ...zone.catchAll });
    expect(await checkZone(input(zone))).toBe(0);
    expect(zone.said.at(-1)).toBe(ALL_FINE);
  });

  test("a rule with no word on whether it is on counts as on", async () => {
    const zone = new Zone();
    delete zone.rules[0]?.enabled;
    expect(await checkZone(input(zone))).toBe(0);
    expect(lines(zone)).toContain(
      `ok       mail to ${PUBLIC} goes to the address in this job's secret`,
    );
  });

  test("a file with no mail section asks about no mail", async () => {
    const zone = new Zone();
    const plain: Wanted = { zone: ZONE, settings: wanted.settings };
    expect(await checkZone(input(zone, { wanted: plain }))).toBe(0);
    expect(zone.calls).toEqual(["GET ", "GET /settings/email_obfuscation"]);
  });
});

describe("a report on mail that differs", () => {
  test.each([
    ["off", { enabled: false, status: "unconfigured" }, "off"],
    [
      "on but not ready",
      { enabled: true, status: "misconfigured" },
      "misconfigured",
    ],
    [
      "on, with its records unlocked",
      { enabled: true, status: "unlocked" },
      "unlocked",
    ],
    [
      "in a state this tool does not know",
      { enabled: true, status: "x<y" },
      "in a state this tool does not know",
    ],
  ])(
    "Email Routing is %s: the run ends with 1, and nothing is changed",
    async (_, state, word) => {
      const zone = new Zone();
      Object.assign(zone, state);
      expect(await checkZone(input(zone))).toBe(1);
      expect(zone.changes()).toEqual([]);
      expect(lines(zone)[0]).toBe(
        `DIFFERS  Email Routing is ${word}. It should be on, and ready.`,
      );
    },
  );

  test("no rule for the public address: the run ends with 1", async () => {
    const zone = new Zone();
    zone.rules = [];
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      `MISSING  no rule sends mail for ${PUBLIC} on. ${why}`,
    );
    expect(zone.said.at(-1)).toBe(
      "All 1 settings are as the file says. 1 thing about mail forwarding differs from the file.",
    );
  });

  test.each<[string, Live, string]>([
    [
      "it sends the mail somewhere else",
      { actions: [{ type: "forward", value: [OTHER] }] },
      "it sends the mail somewhere else",
    ],
    [
      "it sends the mail to two places",
      { actions: [{ type: "forward", value: [INBOX, OTHER] }] },
      "it sends the mail somewhere else",
    ],
    [
      "it drops the mail",
      { actions: [{ type: "drop" }] },
      "it sends the mail somewhere else",
    ],
    [
      "it drops the mail, though it names the inbox",
      { actions: [{ type: "drop", value: [INBOX] }] },
      "it sends the mail somewhere else",
    ],
    [
      "it has a second action",
      {
        actions: [
          { type: "forward", value: [INBOX] },
          { type: "worker", value: ["w"] },
        ],
      },
      "it sends the mail somewhere else",
    ],
    ["it is off", { enabled: false }, "it is switched off"],
    [
      "it is off and sends elsewhere",
      { enabled: false, actions: [{ type: "forward", value: [OTHER] }] },
      "it sends the mail somewhere else, it is switched off",
    ],
  ])(
    "the rule for the public address differs, %s: the run ends with 1, and where it sends is not printed",
    async (_, change, part) => {
      const zone = new Zone();
      zone.rules = [zone.rule(PUBLIC, [INBOX], change)];
      expect(await checkZone(input(zone))).toBe(1);
      expect(lines(zone)).toContain(
        `DIFFERS  the rule for ${PUBLIC} is not as it should be: ${part}. ${why}`,
      );
      expect(zone.log()).not.toContain(OTHER);
      expect(zone.log()).not.toContain(INBOX);
    },
  );

  test("two rules for the public address: the tool says it will not choose", async () => {
    const zone = new Zone();
    zone.add(PUBLIC, [OTHER]);
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      `DIFFERS  2 rules match mail for ${PUBLIC}. This tool does not choose between them. ${why}`,
    );
  });

  test("a rule the file does not name: the run ends with 1, and neither what it matches nor where it sends is printed", async () => {
    const zone = new Zone();
    zone.add(`sales@${ZONE}`, [OTHER]);
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      "EXTRA    a mail rule the file does not name. What it matches and where it sends are not printed here.",
    );
    expect(zone.log()).not.toContain("sales");
    expect(zone.log()).not.toContain(OTHER);
    expect(zone.said.at(-1)).toBe(
      `All 1 settings are as the file says. 1 thing about mail forwarding differs from the file. ${NEVER}`,
    );
  });

  test("a rule that matches the public address as the sender, and not as where the mail goes, is not the file's rule", async () => {
    const zone = new Zone();
    zone.rules = [
      zone.rule(PUBLIC, [INBOX], {
        matchers: [{ type: "literal", field: "from", value: PUBLIC }],
      }),
    ];
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      `MISSING  no rule sends mail for ${PUBLIC} on. ${why}`,
    );
  });

  test("a rule that matches the public address and something more is not the file's rule", async () => {
    const zone = new Zone();
    zone.rules = [
      zone.rule(PUBLIC, [INBOX], {
        matchers: [
          { type: "literal", field: "to", value: PUBLIC },
          { type: "literal", field: "from", value: OTHER },
        ],
      }),
    ];
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      `MISSING  no rule sends mail for ${PUBLIC} on. ${why}`,
    );
    expect(lines(zone)).toContain(
      "EXTRA    a mail rule the file does not name. What it matches and where it sends are not printed here.",
    );
  });

  test("the catch-all rule is on: the run ends with 1, and where it sends is not printed", async () => {
    const zone = new Zone();
    zone.catchAll.enabled = true;
    zone.catchAll.actions = [{ type: "forward", value: [OTHER] }];
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      "DIFFERS  the catch-all rule is on. It should be off, so mail to any other address is refused.",
    );
    expect(zone.log()).not.toContain(OTHER);
  });

  test("the catch-all rule with no word on whether it is on counts as on", async () => {
    const zone = new Zone();
    delete zone.catchAll.enabled;
    expect(await checkZone(input(zone))).toBe(1);
  });
});

describe("applying the file's mail forwarding", () => {
  test("Email Routing that is off is turned on, with one call", async () => {
    const zone = new Zone();
    zone.enabled = false;
    zone.status = "unconfigured";
    expect(await apply(zone)).toBe(0);
    expect(zone.changes()).toEqual([`POST ${ROUTING}/enable`]);
    expect(lines(zone)[0]).toBe(
      "CHANGED  Email Routing was off. It is on now.",
    );
  });

  test("a missing rule is made, with one call, to the address in the job's secret", async () => {
    const zone = new Zone();
    zone.rules = [];
    expect(await apply(zone)).toBe(0);
    expect(zone.changes()).toEqual([`POST ${RULES}`]);
    expect(zone.sent).toEqual([ruleBody]);
    expect(lines(zone)).toContain(
      `CHANGED  mail to ${PUBLIC} now goes to the address in this job's secret.`,
    );
    expect(zone.log()).not.toContain(INBOX);
  });

  test("a rule that differs is changed where it is, with one call", async () => {
    const zone = new Zone();
    const old = zone.rule(PUBLIC, [OTHER], { enabled: false });
    zone.rules = [old];
    expect(await apply(zone)).toBe(0);
    expect(zone.changes()).toEqual([`PUT ${RULES}/${String(old.id)}`]);
    expect(zone.sent).toEqual([ruleBody]);
    expect(zone.rules).toHaveLength(1);
  });

  test("the catch-all rule that is on is turned off, with one call", async () => {
    const zone = new Zone();
    zone.catchAll.enabled = true;
    expect(await apply(zone)).toBe(0);
    expect(zone.changes()).toEqual([`PUT ${CATCH_ALL}`]);
    expect(zone.sent).toEqual([
      {
        enabled: false,
        matchers: [{ type: "all" }],
        actions: [{ type: "drop" }],
      },
    ]);
    expect(lines(zone)).toContain("CHANGED  the catch-all rule is off now.");
  });

  test("mail that is as the file says gets no change", async () => {
    const zone = new Zone();
    expect(await apply(zone)).toBe(0);
    expect(zone.changes()).toEqual([]);
    expect(zone.said.at(-1)).toBe(ALL_FINE);
  });

  test("a rule the file does not name is never taken out or changed: the run ends with 1", async () => {
    const zone = new Zone();
    zone.add(`sales@${ZONE}`, [OTHER]);
    expect(await apply(zone)).toBe(1);
    expect(zone.changes()).toEqual([]);
    expect(zone.said.at(-1)).toBe(
      `All 1 settings are as the file says. 1 thing about mail forwarding still differs from the file. ${NEVER}`,
    );
  });

  test("two rules for the public address: nothing is changed, and the run ends with 1", async () => {
    const zone = new Zone();
    zone.add(PUBLIC, [OTHER]);
    expect(await apply(zone)).toBe(1);
    expect(zone.changes()).toEqual([]);
  });

  test("a change Cloudflare refuses ends the run with 1, and the log gives its words, with no address in them", async () => {
    const zone = new Zone();
    zone.rules = [];
    zone.instead = (method) =>
      method === "POST"
        ? refused(400, 2020, `Destination address ${INBOX} is not verified`)
        : undefined;
    expect(await apply(zone)).toBe(1);
    expect(lines(zone)).toContain(
      `MISSING  no rule sends mail for ${PUBLIC} on. The rule was not made. Cloudflare answered with the status 400: Destination address [an email address] is not verified (code 2020).`,
    );
    expect(zone.log()).not.toContain(INBOX);
  });

  test.each<[string, (zone: Zone) => Answer]>([
    ["sends elsewhere", (zone) => ok(zone.rule(PUBLIC, [OTHER]))],
    [
      "is switched off",
      (zone) => ok(zone.rule(PUBLIC, [INBOX], { enabled: false })),
    ],
    ["matches another address", (zone) => ok(zone.rule(`x@${ZONE}`, [INBOX]))],
    ["says nothing", () => ok({})],
  ])("an answer to a new rule that %s is not trusted", async (_, answer) => {
    const zone = new Zone();
    zone.rules = [];
    zone.instead = (method) => (method === "POST" ? answer(zone) : undefined);
    expect(await apply(zone)).toBe(1);
  });

  test("an answer to a change that names another rule is not trusted", async () => {
    const zone = new Zone();
    zone.rules = [zone.rule(PUBLIC, [OTHER])];
    zone.instead = (method) =>
      method === "PUT" ? ok(zone.rule(PUBLIC, [INBOX])) : undefined;
    expect(await apply(zone)).toBe(1);
  });

  test("an answer to turning Email Routing on that says it is still off is not trusted", async () => {
    const zone = new Zone();
    zone.enabled = false;
    zone.instead = (method) =>
      method === "POST"
        ? ok({ id: "r".repeat(32), enabled: false, status: "unconfigured" })
        : undefined;
    expect(await apply(zone)).toBe(1);
    expect(lines(zone)[0]).toBe(
      "DIFFERS  Email Routing is off. It was not turned on. Cloudflare answered with the status 200.",
    );
  });

  test("an answer to turning the catch-all off that says it is still on is not trusted", async () => {
    const zone = new Zone();
    zone.catchAll.enabled = true;
    zone.instead = (method) =>
      method === "PUT" ? ok({ ...zone.catchAll, enabled: true }) : undefined;
    expect(await apply(zone)).toBe(1);
  });

  test("a change is sent once, and never sent again by this tool", async () => {
    const zone = new Zone();
    zone.rules = [];
    zone.instead = (method) =>
      method === "POST" ? { status: 500, body: undefined } : undefined;
    expect(await apply(zone)).toBe(1);
    expect(zone.changes()).toEqual([`POST ${RULES}`]);
    expect(zone.waited).toEqual([]);
  });

  // Routine.
  test("says what it changed", async () => {
    const zone = new Zone();
    zone.enabled = false;
    zone.rules = [];
    zone.catchAll.enabled = true;
    await apply(zone);
    expect(zone.said.at(-1)).toBe(
      "All 1 settings are as the file says. 3 mail settings were changed. Mail forwarding is now as the file says.",
    );
  });
});

describe("the address in the job's secret", () => {
  test.each([
    ["not there", undefined],
    ["empty", ""],
  ])(
    "%s: the rule is not checked, the rest is, and the run ends with 2",
    async (_, mailTo) => {
      const zone = new Zone();
      zone.rules = [];
      expect(await apply(zone, { mailTo })).toBe(2);
      expect(zone.changes()).toEqual([]);
      expect(lines(zone)).toEqual([
        "ok       Email Routing is on, and ready",
        `UNKNOWN  the rule for ${PUBLIC} was not checked. This job holds no forwarding address. Add MAIL_FORWARD_TO as a secret of its environment.`,
        "ok       the catch-all rule is off, so mail to any other address is refused",
        "All 1 settings are as the file says. Mail forwarding could not be fully checked, so the zone was not fully checked.",
      ]);
    },
  );

  test.each([
    ["no at sign", "the-owners-inbox"],
    ["a space", "the owner@elsewhere.example"],
    ["two addresses", `${INBOX},${OTHER}`],
    ["a line break", `${INBOX}\n`],
    // The log's mask for addresses would cut these in two, and leave a
    // part of the address in the log.
    ["an equals sign", "owner=inbox@elsewhere.example"],
    ["a quote", "owner'inbox@elsewhere.example"],
    ["a domain that ends in digits", "owner@elsewhere.123"],
  ])(
    "with %s: the rule is not checked, the address is not printed, and the run ends with 2",
    async (_, mailTo) => {
      const zone = new Zone();
      expect(await apply(zone, { mailTo })).toBe(2);
      expect(zone.changes()).toEqual([]);
      expect(lines(zone)).toContain(
        `UNKNOWN  the rule for ${PUBLIC} was not checked. The forwarding address this job holds is not in the form of one.`,
      );
      expect(zone.log()).not.toContain("owner");
    },
  );

  test("the site's own address: mail would go round in a loop, so the rule is not checked", async () => {
    const zone = new Zone();
    expect(await apply(zone, { mailTo: PUBLIC.toUpperCase() })).toBe(2);
    expect(zone.changes()).toEqual([]);
    expect(lines(zone)).toContain(
      `UNKNOWN  the rule for ${PUBLIC} was not checked. The forwarding address this job holds is the site's own address.`,
    );
  });
});

describe("mail that can't be read", () => {
  const UNREAD =
    "All 1 settings are as the file says. Mail forwarding could not be fully checked, so the zone was not fully checked.";

  test("Email Routing refused: the run ends with 2, and nothing is changed", async () => {
    const zone = new Zone();
    zone.rules = [];
    zone.instead = (method, path) =>
      method === "GET" && path === ROUTING
        ? refused(403, 10000, "Authentication error")
        : undefined;
    expect(await apply(zone)).toBe(2);
    expect(lines(zone)[0]).toBe(
      "UNKNOWN  Email Routing could not be read. Cloudflare answered with the status 403: Authentication error (code 10000).",
    );
    expect(zone.said.at(-1)).toBe(UNREAD);
  });

  test("the rules refused: the run ends with 2, and no rule is made", async () => {
    const zone = new Zone();
    zone.rules = [];
    zone.instead = (method, path) =>
      method === "GET" && path === RULES
        ? refused(403, 10000, "Authentication error")
        : undefined;
    expect(await apply(zone)).toBe(2);
    expect(zone.changes()).toEqual([]);
    expect(lines(zone)).toContain(
      "UNKNOWN  the mail rules could not be read. Cloudflare answered with the status 403: Authentication error (code 10000).",
    );
  });

  test("a first page of more: the run ends with 2, because a rule on a later page would go unseen", async () => {
    const zone = new Zone();
    zone.instead = (method, path) =>
      method === "GET" && path === RULES
        ? ok(zone.rules, { result_info: { total_count: 21 } })
        : undefined;
    expect(await apply(zone)).toBe(2);
    expect(zone.changes()).toEqual([]);
    expect(lines(zone)).toContain(
      "UNKNOWN  the mail rules could not be read whole. Cloudflare's answer holds 1 of 21 rules, and this tool reads one answer.",
    );
  });

  test.each<[string, (zone: Zone) => Answer]>([
    ["no count", (zone) => ok(zone.rules)],
    [
      "a count lower than the list",
      (zone) => ok(zone.rules, { result_info: { total_count: 0 } }),
    ],
    ["no list", () => ok({ rules: [] }, { result_info: { total_count: 0 } })],
    [
      "a rule with no ID in shape",
      (zone) => whole([zone.rule(PUBLIC, [INBOX], { id: "../x" })]),
    ],
    [
      "a rule whose matchers are no list",
      (zone) => whole([zone.rule(PUBLIC, [INBOX], { matchers: {} })]),
    ],
    [
      "a rule whose actions are no list",
      (zone) => whole([zone.rule(PUBLIC, [INBOX], { actions: "forward" })]),
    ],
    [
      "an answer that says no",
      (zone) => {
        const answer = whole(zone.rules);
        (answer.body as Live).success = false;
        return answer;
      },
    ],
  ])(
    "rules with %s: the run ends with 2, and nothing is changed",
    async (_, answer) => {
      const zone = new Zone();
      zone.catchAll.enabled = true;
      zone.instead = (method, path) =>
        method === "GET" && path === RULES ? answer(zone) : undefined;
      expect(await apply(zone)).toBe(2);
      expect(zone.changes()).toEqual([`PUT ${CATCH_ALL}`]);
      expect(zone.said.at(-1)).toBe(
        "All 1 settings are as the file says. 1 mail setting was changed. Mail forwarding could not be fully checked, so the zone was not fully checked.",
      );
    },
  );

  test("the catch-all refused: the run ends with 2", async () => {
    const zone = new Zone();
    zone.instead = (method, path) =>
      method === "GET" && path === CATCH_ALL
        ? refused(403, 10000, "Authentication error")
        : undefined;
    expect(await apply(zone)).toBe(2);
    expect(lines(zone)).toContain(
      "UNKNOWN  the catch-all rule could not be read. Cloudflare answered with the status 403: Authentication error (code 10000).",
    );
  });

  test("a read is tried again when Cloudflare gave no clear answer", async () => {
    const zone = new Zone();
    zone.instead = (method, path, tries) =>
      method === "GET" && path === RULES && tries < 3
        ? { status: 503, body: undefined }
        : undefined;
    expect(await checkZone(input(zone))).toBe(0);
    expect(zone.waited).toEqual([2000, 4000]);
  });
});

describe("the public log", () => {
  test("never holds the address in the job's secret, or any address a rule holds, in a report or an apply", async () => {
    for (const mode of ["report", "apply"] as const) {
      const zone = new Zone();
      zone.rules = [
        zone.rule(PUBLIC, [OTHER], { enabled: false }),
        zone.rule(`sales@${ZONE}`, [OTHER]),
      ];
      zone.catchAll.enabled = true;
      zone.catchAll.actions = [{ type: "forward", value: [OTHER] }];
      await checkZone(input(zone, { mode }));
      expect(zone.log()).not.toContain(INBOX);
      expect(zone.log()).not.toContain(OTHER);
      expect(zone.log()).not.toContain("sales");
      expect(zone.log()).toContain(PUBLIC);
    }
  });
});

describe("the whole command, down to the address it asks", () => {
  // Made-up values.
  const TOKEN = "made-up-token-0123456789abcdefghij";
  const ZONE_ID = "0123456789abcdef0123456789abcdef";
  const API = `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}`;
  const settingsFile = JSON.stringify({
    zone: ZONE,
    settings: wanted.settings,
    mail: wanted.mail,
  });

  async function run(zone: Zone, mode: string, forward: string | undefined) {
    const asked: string[] = [];
    const fetchIt = (async (
      url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const address =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      const method = (init?.method ?? "GET") as Method;
      asked.push(`${method} ${address}`);
      if (!address.startsWith(API)) return new Response("{}", { status: 404 });
      const answer = await zone.call(
        method,
        address.slice(API.length),
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as unknown)
          : undefined,
      );
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
      });
    }) as typeof fetch;
    const code = await runZoneCommand({
      args: [mode],
      env: {
        CLOUDFLARE_API_TOKEN: TOKEN,
        CLOUDFLARE_ZONE_ID: ZONE_ID,
        MAIL_FORWARD_TO: forward,
      },
      readFile: (path) =>
        path.endsWith(join("infra", "zone", "settings.json"))
          ? settingsFile
          : undefined,
      fetchIt,
      wait: zone.wait,
      say: zone.say,
    });
    return { code, asked };
  }

  test("takes the forwarding address from MAIL_FORWARD_TO, and makes the rule at Cloudflare's address for it", async () => {
    const zone = new Zone();
    zone.rules = [];
    const { code, asked } = await run(zone, "apply", INBOX);
    expect(code).toBe(0);
    expect(asked.filter((one) => !one.startsWith("GET"))).toEqual([
      `POST ${API}/email/routing/rules`,
    ]);
    expect(zone.sent).toEqual([ruleBody]);
  });

  test("prints the site's public address, and never the forwarding address, even when Cloudflare's words hold it", async () => {
    const zone = new Zone();
    zone.rules = [];
    zone.instead = (method) =>
      method === "POST"
        ? refused(400, 2020, `Destination ${INBOX} is not verified`)
        : undefined;
    const { code } = await run(zone, "apply", INBOX);
    expect(code).toBe(1);
    expect(zone.log()).toContain(`no rule sends mail for ${PUBLIC} on`);
    expect(zone.log()).toContain(
      "Destination [an email address] is not verified",
    );
    expect(zone.log()).not.toContain(INBOX);
  });

  test("with no MAIL_FORWARD_TO, it still checks the rest, and ends with 2", async () => {
    const zone = new Zone();
    const { code } = await run(zone, "report", undefined);
    expect(code).toBe(2);
    expect(zone.log()).toContain("Add MAIL_FORWARD_TO as a secret");
    expect(zone.log()).toContain("ok       Email Routing is on, and ready");
  });
});

describe("the mail section of the file", () => {
  const file = (section: unknown) =>
    JSON.stringify({ zone: ZONE, settings: wanted.settings, mail: section });

  test("is read", () => {
    const read = readWanted(file({ address: PUBLIC, why }));
    expect(read.ok && read.wanted.mail).toEqual({ address: PUBLIC, why });
  });

  test.each<[string, unknown]>([
    ["a list in place of the section", [PUBLIC]],
    ["no address", { why }],
    ["no reason", { address: PUBLIC }],
    ["an empty reason", { address: PUBLIC, why: " " }],
    [
      "a part this tool does not know",
      { address: PUBLIC, why, forward_to: OTHER },
    ],
    ["an address at another domain", { address: "me@elsewhere.example", why }],
    [
      "an address at a name under the zone",
      { address: `me@mail.${ZONE}`, why },
    ],
    ["an address with capitals", { address: PUBLIC.toUpperCase(), why }],
    ["an address with a space", { address: `m e@${ZONE}`, why }],
    [
      "an address with no name before the at sign",
      { address: `@${ZONE}`, why },
    ],
    ["an address with a star", { address: `*@${ZONE}`, why }],
    ["an address that is no text", { address: 7, why }],
  ])("is refused with %s", (_, section) => {
    expect(readWanted(file(section)).ok).toBe(false);
  });
});

describe("the real file", () => {
  const root = join(import.meta.dirname, "..");
  const read = readWanted(
    readFileSync(join(root, "infra", "zone", "settings.json"), "utf8"),
  );

  test("forwards mail for the one address the site shows, and names no other address", () => {
    expect(read.ok).toBe(true);
    const mail = read.ok ? read.wanted.mail : undefined;
    expect(mail?.address).toBe("me@jeremiahcarreon.com");
    const text = readFileSync(
      join(root, "infra", "zone", "settings.json"),
      "utf8",
    );
    expect(text.match(/[^\s"@]+@[^\s"@]+/g)).toEqual([
      "me@jeremiahcarreon.com",
    ]);
  });

  test("has its records from Email Routing in the list of what Cloudflare keeps", () => {
    const kept = read.ok ? (read.wanted.dns?.cloudflare_keeps ?? []) : [];
    const mx = kept.filter((one) => one.types.includes("MX"));
    expect(mx).toHaveLength(3);
    expect(
      kept.some((one) => one.name.startsWith("cf2024-1._domainkey.")),
    ).toBe(true);
  });
});
