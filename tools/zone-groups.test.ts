import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { cloudflareApi } from "./cloudflare-api.ts";
import {
  checkZone,
  readWanted,
  type Answer,
  type Wanted,
  type ZoneInput,
} from "./zone.ts";
import { runZoneCommand } from "./zone-command.ts";

// Some of a zone's settings are not behind the address that zone.test.ts
// plays. Cloudflare keeps them in groups: one address that answers with
// all of a group's settings at once. This tool knows two.
//
//   GET /zones/{zone}/bot_management     -> result: { fight_mode, enable_js, ... }
//   PUT /zones/{zone}/bot_management     with the settings to change
//   GET /zones/{zone}/url_normalization  -> result: { scope, type }
//   PUT /zones/{zone}/url_normalization  with both settings
//
// The stand-in answers in the shape of Cloudflare's API reference. It
// can't prove Cloudflare answers that way. The first real report does.

const ZONE = "example.test";

const wanted: Wanted = {
  zone: ZONE,
  settings: [
    { id: "email_obfuscation", value: "off", why: "It rewrites addresses." },
  ],
  groups: [
    {
      name: "bot_management",
      settings: [
        { id: "fight_mode", value: false, why: "It adds a script." },
        {
          id: "crawler_protection",
          value: "disabled",
          why: "It adds hidden links.",
        },
      ],
    },
    {
      name: "url_normalization",
      settings: [
        { id: "scope", value: "incoming", why: "It is the default." },
        { id: "type", value: "rfc3986", why: "It is the default too." },
      ],
    },
  ],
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

/** A stand-in for one zone at Cloudflare, with its two groups. */
class Zone {
  name = ZONE;
  email = "off";
  /** Each group as it is live. A group holds more than the file names. */
  readonly groups: Record<string, Record<string, unknown>> = {
    bot_management: {
      fight_mode: false,
      crawler_protection: "disabled",
      enable_js: false,
      using_latest_model: true,
      ai_agents: { openai_agent: "disabled" },
    },
    url_normalization: { scope: "incoming", type: "rfc3986" },
  };
  /** Every call, as text. */
  readonly calls: string[] = [];
  readonly waited: number[] = [];
  readonly said: string[] = [];
  /** Answers one call in place of the stand-in. */
  instead: (method: Method, path: string, tries: number) => Answer | undefined =
    () => undefined;

  private tries = new Map<string, number>();

  call = (method: Method, path: string, body?: unknown) => {
    this.calls.push(
      body === undefined
        ? `${method} ${path}`
        : `${method} ${path} ${JSON.stringify(body)}`,
    );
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
      if (method === "PATCH") {
        this.email = String((body as { value?: unknown } | undefined)?.value);
      }
      return ok({ id: "email_obfuscation", value: this.email, editable: true });
    }
    const group = this.groups[path.slice(1)];
    if (group === undefined || method === "PATCH") {
      return refused(404, 7003, "No route for that URI");
    }
    if (method === "PUT") {
      const sent = (body ?? {}) as Record<string, unknown>;
      // Cloudflare's reference gives both of this group's settings as
      // needed in a change.
      if (
        path === "/url_normalization" &&
        !(typeof sent.scope === "string" && typeof sent.type === "string")
      ) {
        return refused(400, 20120, "scope and type are both needed");
      }
      Object.assign(group, sent);
    }
    return ok({ ...group });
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
}

const input = (zone: Zone, more: Partial<ZoneInput> = {}): ZoneInput => ({
  wanted,
  mode: "report",
  call: zone.call,
  wait: zone.wait,
  say: zone.say,
  ...more,
});

const bots = (zone: Zone) => zone.groups.bot_management ?? {};
const urls = (zone: Zone) => zone.groups.url_normalization ?? {};

/** A zone where one setting of each group is not as the file says. */
const drifted = () => {
  const zone = new Zone();
  bots(zone).fight_mode = true;
  urls(zone).type = "cloudflare";
  return zone;
};

describe("a report on a zone whose groups are as the file says", () => {
  test("ends with 0, and reads each group once, after the settings, in the file's order", async () => {
    const zone = new Zone();
    expect(await checkZone(input(zone))).toBe(0);
    expect(zone.calls).toEqual([
      "GET ",
      "GET /settings/email_obfuscation",
      "GET /bot_management",
      "GET /url_normalization",
    ]);
  });

  // Routine.
  test("prints one line for each setting of a group, and counts them all", async () => {
    const zone = new Zone();
    await checkZone(input(zone));
    expect(zone.said).toEqual([
      `The zone is ${ZONE}.`,
      'ok       email_obfuscation is "off"',
      "ok       bot_management.fight_mode is false",
      'ok       bot_management.crawler_protection is "disabled"',
      'ok       url_normalization.scope is "incoming"',
      'ok       url_normalization.type is "rfc3986"',
      "All 5 settings are as the file says.",
    ]);
  });

  test("a file with no groups asks about none", async () => {
    const zone = new Zone();
    const plain: Wanted = { zone: ZONE, settings: wanted.settings };
    expect(await checkZone(input(zone, { wanted: plain }))).toBe(0);
    expect(zone.calls).toEqual(["GET ", "GET /settings/email_obfuscation"]);
    expect(zone.said.at(-1)).toBe("All 1 settings are as the file says.");
  });
});

describe("a report on a zone where a setting in a group differs", () => {
  test("ends with 1, and changes nothing", async () => {
    const zone = drifted();
    expect(await checkZone(input(zone))).toBe(1);
    expect(zone.changes()).toEqual([]);
    expect(bots(zone).fight_mode).toBe(true);
    expect(urls(zone).type).toBe("cloudflare");
  });

  // Routine.
  test("says what each one is, what it should be, and why", async () => {
    const zone = drifted();
    await checkZone(input(zone));
    expect(zone.said).toEqual([
      `The zone is ${ZONE}.`,
      'ok       email_obfuscation is "off"',
      "DIFFERS  bot_management.fight_mode is true. It should be false. It adds a script.",
      'ok       bot_management.crawler_protection is "disabled"',
      'ok       url_normalization.scope is "incoming"',
      'DIFFERS  url_normalization.type is "cloudflare". It should be "rfc3986". It is the default too.',
      "2 of 5 settings differ from the file.",
    ]);
  });
});

describe("applying the file to a zone where a setting in a group differs", () => {
  test("the bot settings get one change, with only the settings that differ", async () => {
    const zone = new Zone();
    bots(zone).fight_mode = true;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(0);
    expect(zone.changes()).toEqual([
      'PUT /bot_management {"fight_mode":false}',
    ]);
    expect(bots(zone).fight_mode).toBe(false);
    // What the file does not name is left as it was.
    expect(bots(zone).enable_js).toBe(false);
    expect(bots(zone).using_latest_model).toBe(true);
  });

  test("two settings of one group that differ go out in one change", async () => {
    const zone = new Zone();
    bots(zone).fight_mode = true;
    bots(zone).crawler_protection = "enabled";
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(0);
    expect(zone.changes()).toEqual([
      'PUT /bot_management {"fight_mode":false,"crawler_protection":"disabled"}',
    ]);
  });

  test("URL clean-up is sent whole, because Cloudflare takes it only whole", async () => {
    const zone = new Zone();
    urls(zone).type = "cloudflare";
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(0);
    expect(zone.changes()).toEqual([
      'PUT /url_normalization {"scope":"incoming","type":"rfc3986"}',
    ]);
    expect(urls(zone)).toEqual({ scope: "incoming", type: "rfc3986" });
  });

  test("a group where nothing differs is read, and gets no change", async () => {
    const zone = new Zone();
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(0);
    expect(zone.calls).toContain("GET /bot_management");
    expect(zone.calls).toContain("GET /url_normalization");
    expect(zone.changes()).toEqual([]);
  });

  test("a change Cloudflare refuses ends the run with 1, and the other group is still changed", async () => {
    const zone = drifted();
    zone.instead = (method, path) =>
      method === "PUT" && path === "/bot_management"
        ? refused(403, 9109, "Unauthorized to access requested resource")
        : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(1);
    expect(bots(zone).fight_mode).toBe(true);
    expect(urls(zone).type).toBe("rfc3986");
    expect(zone.said).toContain(
      "DIFFERS  bot_management.fight_mode is true. It should be false. The change was not made. Cloudflare answered with the status 403: Unauthorized to access requested resource (code 9109).",
    );
  });

  test("a change that Cloudflare accepts but does not make ends the run with 1", async () => {
    const zone = drifted();
    zone.instead = (method, path) =>
      method === "PUT" && path === "/bot_management"
        ? ok({ fight_mode: true, crawler_protection: "disabled" })
        : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(1);
    expect(zone.said).toContain(
      "DIFFERS  bot_management.fight_mode is true. It should be false. The change was not made. Cloudflare answered with the status 200.",
    );
  });

  test("of two settings sent, the one Cloudflare's answer does not show as changed counts as not changed", async () => {
    const zone = new Zone();
    bots(zone).fight_mode = true;
    bots(zone).crawler_protection = "enabled";
    zone.instead = (method, path) =>
      method === "PUT" && path === "/bot_management"
        ? ok({ fight_mode: false })
        : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(1);
    expect(zone.said).toContain(
      "CHANGED  bot_management.fight_mode was true. It is now false.",
    );
    expect(zone.said.at(-1)).toBe(
      "1 setting was changed. 1 of 5 settings still differs from the file.",
    );
  });

  test("a change is sent once, and never sent again by this tool", async () => {
    const zone = drifted();
    zone.instead = (method) =>
      method === "PUT" ? { status: 500, body: undefined } : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(1);
    expect(zone.changes()).toHaveLength(2);
    expect(zone.waited).toEqual([]);
  });

  // Routine.
  test("says what it changed, in the file's order", async () => {
    const zone = drifted();
    await checkZone(input(zone, { mode: "apply" }));
    expect(zone.said).toEqual([
      `The zone is ${ZONE}.`,
      'ok       email_obfuscation is "off"',
      "CHANGED  bot_management.fight_mode was true. It is now false.",
      'ok       bot_management.crawler_protection is "disabled"',
      'ok       url_normalization.scope is "incoming"',
      'CHANGED  url_normalization.type was "cloudflare". It is now "rfc3986".',
      "2 settings were changed. All 5 settings are now as the file says.",
    ]);
  });
});

describe("a group that can't be read", () => {
  test("the run ends with 2, each of its settings counts as unread, and the rest is still read", async () => {
    const zone = new Zone();
    zone.instead = (_method, path) =>
      path === "/bot_management"
        ? refused(403, 9109, "Unauthorized to access requested resource")
        : undefined;
    expect(await checkZone(input(zone))).toBe(2);
    expect(zone.said).toEqual([
      `The zone is ${ZONE}.`,
      'ok       email_obfuscation is "off"',
      "UNKNOWN  bot_management and its 2 settings could not be read. Cloudflare answered with the status 403: Unauthorized to access requested resource (code 9109).",
      'ok       url_normalization.scope is "incoming"',
      'ok       url_normalization.type is "rfc3986"',
      "2 of 5 settings could not be read, so the zone was not fully checked.",
    ]);
  });

  test("it is never changed, and it is never counted as fine", async () => {
    const zone = drifted();
    zone.instead = (method, path) =>
      method === "GET" && path === "/bot_management"
        ? refused(403, 9109, "Unauthorized to access requested resource")
        : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(2);
    expect(zone.changes()).toEqual([
      'PUT /url_normalization {"scope":"incoming","type":"rfc3986"}',
    ]);
    expect(zone.said.join("\n")).not.toContain("All 5 settings");
  });

  test("an answer that says it failed is not trusted, whatever comes with it", async () => {
    const zone = new Zone();
    zone.instead = (_method, path) =>
      path === "/bot_management"
        ? {
            status: 200,
            body: {
              success: false,
              errors: [],
              result: { fight_mode: false, crawler_protection: "disabled" },
            },
          }
        : undefined;
    expect(await checkZone(input(zone))).toBe(2);
  });

  test.each([
    ["no answer", { status: 0, body: undefined }],
    ["a server in trouble", { status: 502, body: undefined }],
    ["a server that asks for patience", { status: 429, body: undefined }],
  ])(
    "%s is asked three times, and then the run ends with 2",
    async (_label, answer) => {
      const zone = new Zone();
      zone.instead = (_method, path) =>
        path === "/url_normalization" ? answer : undefined;
      expect(await checkZone(input(zone))).toBe(2);
      expect(
        zone.calls.filter((call) => call === "GET /url_normalization"),
      ).toHaveLength(3);
      expect(zone.waited).toEqual([2000, 4000]);
    },
  );

  test("one failed try and then an answer is fine", async () => {
    const zone = new Zone();
    zone.instead = (_method, path, tries) =>
      path === "/bot_management" && tries === 1
        ? { status: 0, body: undefined }
        : undefined;
    expect(await checkZone(input(zone))).toBe(0);
    expect(zone.waited).toEqual([2000]);
  });
});

describe("a setting that a group's answer does not name", () => {
  const without = (key: string) => {
    const zone = new Zone();
    // The property is taken out of the live group, as on a plan that
    // does not have it.
    zone.groups.bot_management = Object.fromEntries(
      Object.entries(bots(zone)).filter(([name]) => name !== key),
    );
    return zone;
  };

  test("is unknown, not fine and not different, and the run ends with 2", async () => {
    const zone = without("crawler_protection");
    expect(await checkZone(input(zone))).toBe(2);
    expect(zone.said).toContain(
      "UNKNOWN  bot_management.crawler_protection could not be read. Cloudflare's answer does not name it.",
    );
    expect(zone.said).toContain("ok       bot_management.fight_mode is false");
    expect(zone.said.at(-1)).toBe(
      "1 of 5 settings could not be read, so the zone was not fully checked.",
    );
  });

  test("is unknown even when its name is one that every object answers to", async () => {
    const zone = new Zone();
    const odd: Wanted = {
      zone: ZONE,
      settings: wanted.settings,
      groups: [
        {
          name: "bot_management",
          settings: [
            { id: "constructor", value: false, why: "It is made up." },
          ],
        },
      ],
    };
    expect(await checkZone(input(zone, { wanted: odd }))).toBe(2);
    expect(zone.said).toContain(
      "UNKNOWN  bot_management.constructor could not be read. Cloudflare's answer does not name it.",
    );
  });

  test("is never sent in a change, and the settings next to it that differ still are", async () => {
    const zone = without("crawler_protection");
    bots(zone).fight_mode = true;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(2);
    expect(zone.changes()).toEqual([
      'PUT /bot_management {"fight_mode":false}',
    ]);
  });

  test("in a group that Cloudflare takes only whole, nothing is sent, and the log says why", async () => {
    const zone = new Zone();
    zone.groups.url_normalization = { type: "cloudflare" };
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(2);
    expect(zone.changes()).toEqual([]);
    expect(zone.said).toContain(
      "UNKNOWN  url_normalization.scope could not be read. Cloudflare's answer does not name it.",
    );
    expect(zone.said).toContain(
      'DIFFERS  url_normalization.type is "cloudflare". It should be "rfc3986". It was not changed, because Cloudflare takes this group only whole, and part of it could not be read.',
    );
    // It still counts as a setting that differs.
    expect(zone.said.at(-1)).toBe(
      "1 of 5 settings still differs from the file. 1 of 5 settings could not be read, so the zone was not fully checked.",
    );
  });
});

describe("what reaches the log from a group", () => {
  test("only the settings the file names are printed, and an address in Cloudflare's words is hidden", async () => {
    const zone = new Zone();
    bots(zone).note = "ask someone@example.com";
    bots(zone).fight_mode = true;
    zone.instead = (method, path) =>
      method === "PUT" && path === "/bot_management"
        ? refused(400, 1000, "Ask someone@example.com about this zone")
        : undefined;
    await checkZone(input(zone, { mode: "apply" }));
    const log = zone.said.join("\n");
    expect(log).toContain("bot_management.fight_mode is true");
    expect(log).not.toContain("example.com");
    expect(log).not.toContain("using_latest_model");
    expect(log).not.toContain("openai_agent");
  });

  test("of a live value that is an object, only the parts the file names are printed", async () => {
    const zone = new Zone();
    bots(zone).ai_agents = {
      openai_agent: "block",
      note: "ask someone@example.com",
      other_agent: "block",
    };
    const agents: Wanted = {
      zone: ZONE,
      settings: wanted.settings,
      groups: [
        {
          name: "bot_management",
          settings: [
            {
              id: "ai_agents",
              value: { openai_agent: "disabled" },
              why: "It is made up.",
            },
          ],
        },
      ],
    };
    expect(await checkZone(input(zone, { wanted: agents }))).toBe(1);
    expect(zone.said).toContain(
      'DIFFERS  bot_management.ai_agents is {"openai_agent":"block"}. It should be {"openai_agent":"disabled"}. It is made up.',
    );
  });

  test("a live value that is a list, or nothing, is not printed", async () => {
    const zone = new Zone();
    bots(zone).fight_mode = ["a", "list"];
    bots(zone).crawler_protection = null;
    expect(await checkZone(input(zone))).toBe(1);
    expect(zone.said).toContain(
      "DIFFERS  bot_management.fight_mode is something else. It should be false. It adds a script.",
    );
    expect(zone.said).toContain(
      'DIFFERS  bot_management.crawler_protection is something else. It should be "disabled". It adds hidden links.',
    );
  });
});

describe("reading a file that has groups", () => {
  const one = { id: "email_obfuscation", value: "off", why: "A reason." };
  const mode = { id: "fight_mode", value: false, why: "A reason." };
  const file = (groups: unknown) =>
    JSON.stringify({ zone: ZONE, settings: [one], groups });

  test("the zone, its settings, and each group's name and settings", () => {
    expect(readWanted(JSON.stringify(wanted))).toEqual({ ok: true, wanted });
  });

  test("a file with no groups is read as before, with no groups", () => {
    const read = readWanted(JSON.stringify({ zone: ZONE, settings: [one] }));
    expect(read).toEqual({ ok: true, wanted: { zone: ZONE, settings: [one] } });
  });

  test.each([
    ["groups that are not a list", file({ bot_management: [mode] })],
    ["an empty list of groups, which would pass on nothing", file([])],
    ["a group that is not an object", file(["bot_management"])],
    ["a group with no name", file([{ settings: [mode] }])],
    [
      "a group this tool does not know",
      file([{ name: "dns_records", settings: [mode] }]),
    ],
    [
      "a group named like a part that every object has",
      file([{ name: "constructor", settings: [mode] }]),
    ],
    [
      "a key it does not know at the top, next to the groups",
      JSON.stringify({
        zone: ZONE,
        settings: [one],
        groups: [{ name: "bot_management", settings: [mode] }],
        more: 1,
      }),
    ],
    [
      "a group whose name is a path",
      file([{ name: "bot_management/../dns_records", settings: [mode] }]),
    ],
    ["a group with no settings", file([{ name: "bot_management" }])],
    [
      "a group with an empty list of settings",
      file([{ name: "bot_management", settings: [] }]),
    ],
    [
      "the same group twice",
      file([
        { name: "bot_management", settings: [mode] },
        { name: "bot_management", settings: [mode] },
      ]),
    ],
    [
      "the same setting twice in one group",
      file([{ name: "bot_management", settings: [mode, mode] }]),
    ],
    [
      "a key it does not know in a group",
      file([{ name: "bot_management", settings: [mode], path: "/x" }]),
    ],
    [
      "a setting in a group with a name that has a slash",
      file([{ name: "bot_management", settings: [{ ...mode, id: "a/b" }] }]),
    ],
    [
      "a setting in a group with no reason",
      file([{ name: "bot_management", settings: [{ id: "x", value: false }] }]),
    ],
    [
      "a setting in a group whose value is a list",
      file([{ name: "bot_management", settings: [{ ...mode, value: [1] }] }]),
    ],
    [
      "a setting in a group with a key it does not know",
      file([{ name: "bot_management", settings: [{ ...mode, note: "x" }] }]),
    ],
  ])("%s is refused", (_label, text) => {
    expect(readWanted(text)).toEqual({
      ok: false,
      why: "The file of zone settings is not in the shape this tool reads.",
    });
  });
});

// The wiring: which address is asked, how, and with which token.
describe("the command, for a group", () => {
  const TOKEN = "made-up-token-0123456789abcdefghij";
  const ZONE_ID = "0123456789abcdef0123456789abcdef";
  const API = `https://api.cloudflare.com/client/v4/zones/${ZONE_ID}`;
  const repo = join(import.meta.dirname, "..");

  const run = async (args: string[], live: Record<string, unknown>) => {
    const asked: {
      method: string;
      url: string;
      token: string;
      body: string;
    }[] = [];
    const said: string[] = [];
    const fetchIt = ((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : "";
      asked.push({
        method,
        url,
        token: new Headers(init?.headers).get("authorization") ?? "",
        body,
      });
      const reply = (result: unknown) =>
        Promise.resolve(
          new Response(JSON.stringify({ success: true, result }), {
            status: 200,
          }),
        );
      if (url === API) return reply({ name: ZONE });
      if (url === `${API}/settings/email_obfuscation`) {
        return reply({ id: "email_obfuscation", value: "off" });
      }
      if (url === `${API}/bot_management`) {
        if (method === "PUT") {
          Object.assign(live, JSON.parse(body) as Record<string, unknown>);
        }
        return reply({ ...live });
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    }) as typeof fetch;
    const code = await runZoneCommand({
      args,
      env: { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ZONE_ID: ZONE_ID },
      readFile: (path) =>
        path === join(repo, "infra", "zone", "settings.json")
          ? JSON.stringify({
              zone: ZONE,
              settings: wanted.settings,
              groups: wanted.groups?.slice(0, 1),
            })
          : undefined,
      fetchIt,
      wait: () => Promise.resolve(),
      say: (line) => {
        said.push(line);
      },
    });
    return { code, asked, said };
  };

  test("a report reads the group from Cloudflare's API with the token, and sends no change", async () => {
    const live = { fight_mode: false, crawler_protection: "disabled" };
    const { code, asked } = await run(["report"], live);
    expect(code).toBe(0);
    expect(asked.at(-1)).toEqual({
      method: "GET",
      url: `${API}/bot_management`,
      token: `Bearer ${TOKEN}`,
      body: "",
    });
    expect(asked.every((request) => request.method === "GET")).toBe(true);
  });

  test("an apply sends one change to the group's own address, as JSON, with the token", async () => {
    const live = { fight_mode: true, crawler_protection: "disabled" };
    const { code, asked, said } = await run(["apply"], live);
    expect(code).toBe(0);
    expect(asked.filter((request) => request.method !== "GET")).toEqual([
      {
        method: "PUT",
        url: `${API}/bot_management`,
        token: `Bearer ${TOKEN}`,
        body: '{"fight_mode":false}',
      },
    ]);
    expect(live.fight_mode).toBe(false);
    expect(said).toContain(
      "CHANGED  bot_management.fight_mode was true. It is now false.",
    );
  });

  test("a change goes out with the kind of its body named, and follows no redirect", async () => {
    let seen: RequestInit | undefined;
    const call = cloudflareApi(TOKEN, ZONE_ID, ((
      _url: string,
      init?: RequestInit,
    ) => {
      seen = init;
      return Promise.resolve(new Response("{}", { status: 200 }));
    }) as typeof fetch);
    await call("PUT", "/bot_management", { fight_mode: false });
    expect(seen?.method).toBe("PUT");
    expect(new Headers(seen?.headers).get("content-type")).toBe(
      "application/json",
    );
    expect(seen?.redirect).toBe("manual");
    expect(seen?.body).toBe('{"fight_mode":false}');
  });
});

// The file that says what this site's zone has to be.
describe("the groups in infra/zone/settings.json", () => {
  const read = () =>
    readWanted(
      readFileSync(
        join(import.meta.dirname, "..", "infra", "zone", "settings.json"),
        "utf8",
      ),
    );
  const groups = () => {
    const result = read();
    return result.ok ? (result.wanted.groups ?? []) : [];
  };
  const valuesOf = (name: string) =>
    Object.fromEntries(
      (groups().find((group) => group.name === name)?.settings ?? []).map(
        (one) => [one.id, one.value],
      ),
    );

  test("pin exactly these bot settings, so a change to the list must change this test too", () => {
    expect(valuesOf("bot_management")).toEqual({
      // Each of these would add something to a page.
      fight_mode: false,
      enable_js: false,
      crawler_protection: "disabled",
      // Each of these would put lines of Cloudflare's into robots.txt.
      is_robots_txt_managed: false,
      bot_preference_sync_enabled: false,
      // Each of these would turn some visitors away.
      ai_bots_protection: "disabled",
      content_bots_protection: "disabled",
    });
  });

  test("pin both settings of URL clean-up, at Cloudflare's own defaults", () => {
    expect(valuesOf("url_normalization")).toEqual({
      scope: "incoming",
      type: "rfc3986",
    });
  });

  test("are these two groups and no other, and the file now holds 35 settings in all", () => {
    expect(groups().map((group) => group.name)).toEqual([
      "bot_management",
      "url_normalization",
    ]);
    const result = read();
    const plain = result.ok ? result.wanted.settings.length : 0;
    const grouped = groups().reduce(
      (sum, group) => sum + group.settings.length,
      0,
    );
    expect([plain, grouped]).toEqual([26, 9]);
  });

  // Routine. The reasons are words a reader will see in the job's log.
  test("every setting in a group has a reason of one or two plain sentences", () => {
    const all = groups().flatMap((group) => group.settings);
    expect(all.length).toBeGreaterThan(0);
    for (const one of all) {
      expect(one.why, one.id).toMatch(/^[A-Z][^;]{10,160}\.$/);
      expect(one.why.includes(String.fromCharCode(0x2014)), one.id).toBe(false);
    }
  });
});
