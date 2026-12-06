import { describe, expect, test } from "vitest";
import {
  checkZone,
  holds,
  readWanted,
  type Answer,
  type Value,
  type Wanted,
  type ZoneInput,
} from "./zone.ts";

// Cloudflare turns on features for a zone that can change what a visitor
// gets: a script added to a page, an address rewritten, a header sent
// that the repo does not define. infra/zone/settings.json says what each
// such setting has to be. This tool holds the live zone against that
// file. Its report only reads. Its apply also changes what differs.
//
// These tests run it against a stand-in for Cloudflare's API. The
// stand-in answers in the shape of Cloudflare's API reference:
//
//   GET   /zones/{zone}                   -> result: { name, ... }
//   GET   /zones/{zone}/settings/{id}     -> result: { id, value, editable }
//   PATCH /zones/{zone}/settings/{id}     with { value }
//
// It can't prove Cloudflare answers that way. The first real report does.

const ZONE = "example.test";

const wanted: Wanted = {
  zone: ZONE,
  settings: [
    { id: "email_obfuscation", value: "off", why: "It rewrites addresses." },
    { id: "min_tls_version", value: "1.2", why: "Older versions are weak." },
    { id: "nel", value: { enabled: false }, why: "It names another host." },
  ],
};

interface Live {
  value: unknown;
  editable?: boolean;
}

const ok = (result: unknown): Answer => ({
  status: 200,
  body: { success: true, errors: [], messages: [], result },
});

const refused = (status: number, code: number, message: string): Answer => ({
  status,
  body: { success: false, errors: [{ code, message }], messages: [] },
});

/** A stand-in for one zone at Cloudflare. */
class Zone {
  name = ZONE;
  /** Each setting as it is live. */
  readonly settings = new Map<string, Live>([
    ["email_obfuscation", { value: "off" }],
    ["min_tls_version", { value: "1.2" }],
    ["nel", { value: { enabled: false } }],
  ]);
  /** Every call, as text. */
  readonly calls: string[] = [];
  readonly waited: number[] = [];
  readonly said: string[] = [];
  /** Answers one call in place of the stand-in. */
  instead: (method: string, path: string, tries: number) => Answer | undefined =
    () => undefined;

  private tries = new Map<string, number>();

  call = (method: "GET" | "PATCH" | "PUT", path: string, body?: unknown) => {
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

  private answer(method: string, path: string, body: unknown): Answer {
    if (path === "") return ok({ id: "a-zone-id", name: this.name });
    const id = /^\/settings\/([a-z0-9_]+)$/.exec(path)?.[1];
    const live = id === undefined ? undefined : this.settings.get(id);
    if (id === undefined || live === undefined) {
      return refused(400, 1006, "Unrecognized zone setting name");
    }
    if (method === "PATCH") {
      if (live.editable === false) {
        return refused(403, 1015, "This setting is not editable on your plan");
      }
      const value = (body as { value?: unknown } | undefined)?.value;
      live.value = value;
    }
    return ok({ id, value: live.value, editable: live.editable ?? true });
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
    return this.calls.filter((call) => call.startsWith("PATCH"));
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

describe("a report on a zone that is as the file says", () => {
  test("ends with 0", async () => {
    expect(await checkZone(input(new Zone()))).toBe(0);
  });

  test("asks which zone this is, and then reads each setting once, in the file's order", async () => {
    const zone = new Zone();
    await checkZone(input(zone));
    expect(zone.calls).toEqual([
      "GET ",
      "GET /settings/email_obfuscation",
      "GET /settings/min_tls_version",
      "GET /settings/nel",
    ]);
  });

  // Routine.
  test("prints one line for each setting, and the count", async () => {
    const zone = new Zone();
    await checkZone(input(zone));
    expect(zone.said).toEqual([
      `The zone is ${ZONE}.`,
      'ok       email_obfuscation is "off"',
      'ok       min_tls_version is "1.2"',
      'ok       nel is {"enabled":false}',
      "All 3 settings are as the file says.",
    ]);
  });
});

describe("a report on a zone where a setting differs", () => {
  const drifted = () => {
    const zone = new Zone();
    zone.settings.set("email_obfuscation", { value: "on" });
    zone.settings.set("nel", { value: { enabled: true } });
    return zone;
  };

  test("ends with 1", async () => {
    expect(await checkZone(input(drifted()))).toBe(1);
  });

  test("changes nothing", async () => {
    const zone = drifted();
    expect(await checkZone(input(zone))).toBe(1);
    expect(zone.calls.length).toBe(4);
    expect(zone.changes()).toEqual([]);
    expect(zone.settings.get("email_obfuscation")?.value).toBe("on");
  });

  // Routine.
  test("says what each one is, what it should be, and why", async () => {
    const zone = drifted();
    await checkZone(input(zone));
    expect(zone.said).toEqual([
      `The zone is ${ZONE}.`,
      'DIFFERS  email_obfuscation is "on". It should be "off". It rewrites addresses.',
      'ok       min_tls_version is "1.2"',
      'DIFFERS  nel is {"enabled":true}. It should be {"enabled":false}. It names another host.',
      "2 of 3 settings differ from the file.",
    ]);
  });
});

describe("applying the file to a zone where a setting differs", () => {
  const drifted = () => {
    const zone = new Zone();
    zone.settings.set("email_obfuscation", { value: "on" });
    zone.settings.set("nel", { value: { enabled: true } });
    return zone;
  };

  test("changes each setting that differs, and no other", async () => {
    const zone = drifted();
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(0);
    expect(zone.changes()).toEqual([
      'PATCH /settings/email_obfuscation {"value":"off"}',
      'PATCH /settings/nel {"value":{"enabled":false}}',
    ]);
    expect(zone.settings.get("email_obfuscation")?.value).toBe("off");
    expect(zone.settings.get("nel")?.value).toEqual({ enabled: false });
  });

  test("changes nothing when nothing differs", async () => {
    const zone = new Zone();
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(0);
    expect(zone.changes()).toEqual([]);
  });

  test("a setting Cloudflare says can't be changed on this plan is not sent, and the run ends with 1", async () => {
    const zone = drifted();
    zone.settings.set("email_obfuscation", { value: "on", editable: false });
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(1);
    expect(zone.changes()).toEqual([
      'PATCH /settings/nel {"value":{"enabled":false}}',
    ]);
  });

  test("a change Cloudflare refuses ends the run with 1, and the others are still made", async () => {
    const zone = drifted();
    zone.instead = (method, path) =>
      method === "PATCH" && path === "/settings/email_obfuscation"
        ? refused(403, 9109, "Unauthorized to access requested resource")
        : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(1);
    expect(zone.settings.get("nel")?.value).toEqual({ enabled: false });
  });

  test("a change that Cloudflare accepts but does not make ends the run with 1", async () => {
    const zone = drifted();
    zone.instead = (method, path) =>
      method === "PATCH" && path === "/settings/email_obfuscation"
        ? ok({ id: "email_obfuscation", value: "on", editable: true })
        : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(1);
  });

  // Routine.
  test("says what it changed, and what it could not change", async () => {
    const zone = drifted();
    zone.settings.set("nel", { value: { enabled: true }, editable: false });
    await checkZone(input(zone, { mode: "apply" }));
    expect(zone.said).toEqual([
      `The zone is ${ZONE}.`,
      'CHANGED  email_obfuscation was "on". It is now "off".',
      'ok       min_tls_version is "1.2"',
      'DIFFERS  nel is {"enabled":true}. It should be {"enabled":false}. Cloudflare does not let this plan change it.',
      "1 setting was changed. 1 of 3 settings still differs from the file.",
    ]);
  });
});

// A wrong zone ID would read, and with apply change, some other zone.
describe("the zone the job points at", () => {
  test("another zone: nothing is read or changed, the run ends with 2, and the other zone is not named", async () => {
    const zone = new Zone();
    zone.name = "another-zone.example";
    zone.settings.set("email_obfuscation", { value: "on" });
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(2);
    expect(zone.calls).toEqual(["GET "]);
    expect(zone.said).toEqual([
      `The zone ID this job was given is not for ${ZONE}. Nothing was read or changed.`,
    ]);
  });

  test.each([
    [
      "Cloudflare refuses the token",
      refused(403, 9109, "Invalid access token"),
    ],
    [
      "Cloudflare does not know the zone",
      refused(404, 7003, "Could not route to /zones/x"),
    ],
    ["an answer with no name in it", ok({ id: "a-zone-id" })],
    [
      "an answer that is not in Cloudflare's shape",
      { status: 200, body: "<html>" },
    ],
  ])(
    "%s: nothing is read or changed, and the run ends with 2",
    async (_label, answer) => {
      const zone = new Zone();
      zone.instead = (_method, path) => (path === "" ? answer : undefined);
      expect(await checkZone(input(zone, { mode: "apply" }))).toBe(2);
      expect(zone.calls.filter((call) => call !== "GET ")).toEqual([]);
      expect(zone.said.at(-1)).toBe("Nothing was read or changed.");
    },
  );

  // Routine.
  test("the reason Cloudflare gives is printed, with its code", async () => {
    const zone = new Zone();
    zone.instead = (_method, path) =>
      path === "" ? refused(403, 9109, "Invalid access token") : undefined;
    await checkZone(input(zone));
    expect(zone.said).toEqual([
      "Cloudflare did not say which zone this is. It answered with the status 403: Invalid access token (code 9109).",
      "Nothing was read or changed.",
    ]);
  });
});

describe("a setting that can't be read", () => {
  test("a setting Cloudflare does not know: the run ends with 2, and the others are still read", async () => {
    const zone = new Zone();
    zone.settings.delete("min_tls_version");
    expect(await checkZone(input(zone))).toBe(2);
    expect(zone.said).toEqual([
      `The zone is ${ZONE}.`,
      'ok       email_obfuscation is "off"',
      "UNKNOWN  min_tls_version could not be read. Cloudflare answered with the status 400: Unrecognized zone setting name (code 1006).",
      'ok       nel is {"enabled":false}',
      "1 of 3 settings could not be read, so the zone was not fully checked.",
    ]);
  });

  test("it is never changed, and it is never counted as fine", async () => {
    const zone = new Zone();
    zone.settings.delete("min_tls_version");
    zone.settings.set("nel", { value: { enabled: true } });
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(2);
    expect(zone.changes()).toEqual([
      'PATCH /settings/nel {"value":{"enabled":false}}',
    ]);
  });

  test("an answer for another setting than the one asked for is not trusted", async () => {
    const zone = new Zone();
    zone.instead = (_method, path) =>
      path === "/settings/nel"
        ? ok({ id: "email_obfuscation", value: { enabled: false } })
        : undefined;
    expect(await checkZone(input(zone))).toBe(2);
  });

  test("an answer that says it failed is not trusted, whatever value comes with it", async () => {
    const zone = new Zone();
    zone.instead = (_method, path) =>
      path === "/settings/nel"
        ? {
            status: 200,
            body: {
              success: false,
              errors: [],
              result: { id: "nel", value: { enabled: false } },
            },
          }
        : undefined;
    expect(await checkZone(input(zone))).toBe(2);
  });

  test("a difference and a setting that can't be read: the run ends with 2, and both are listed", async () => {
    const zone = new Zone();
    zone.settings.delete("min_tls_version");
    zone.settings.set("email_obfuscation", { value: "on" });
    expect(await checkZone(input(zone))).toBe(2);
    expect(zone.said.at(-1)).toBe(
      "1 of 3 settings differs from the file. 1 of 3 settings could not be read, so the zone was not fully checked.",
    );
  });
});

describe("when Cloudflare gives no clear answer", () => {
  const down: Answer = { status: 0, body: undefined };

  test.each([
    ["no answer at all", down],
    ["a server in trouble", refused(503, 0, "Service unavailable")],
    ["a request to slow down", refused(429, 971, "Rate limited")],
  ])(
    "%s for a setting: it is asked three times, 2 and 4 seconds apart, and then counted as not read",
    async (_label, answer) => {
      const zone = new Zone();
      zone.instead = (_method, path) =>
        path === "/settings/nel" ? answer : undefined;
      expect(await checkZone(input(zone))).toBe(2);
      expect(
        zone.calls.filter((call) => call === "GET /settings/nel").length,
      ).toBe(3);
      expect(zone.waited).toEqual([2000, 4000]);
    },
  );

  test("one failed try and then an answer is fine", async () => {
    const zone = new Zone();
    zone.instead = (_method, path, tries) =>
      path === "/settings/nel" && tries === 1 ? down : undefined;
    expect(await checkZone(input(zone))).toBe(0);
    expect(zone.waited).toEqual([2000]);
  });

  test("a refusal is a clear answer, and is not asked again", async () => {
    const zone = new Zone();
    zone.instead = (_method, path) =>
      path === "/settings/nel"
        ? refused(403, 9109, "Unauthorized to access requested resource")
        : undefined;
    expect(await checkZone(input(zone))).toBe(2);
    expect(
      zone.calls.filter((call) => call === "GET /settings/nel").length,
    ).toBe(1);
    expect(zone.waited).toEqual([]);
  });

  test("a change is sent once, and never sent again by this tool", async () => {
    const zone = new Zone();
    zone.settings.set("nel", { value: { enabled: true } });
    zone.instead = (method, path) =>
      method === "PATCH" && path === "/settings/nel" ? down : undefined;
    expect(await checkZone(input(zone, { mode: "apply" }))).toBe(1);
    expect(zone.changes().length).toBe(1);
  });
});

// The job's log is public. Nothing from an answer is printed but a
// setting's own value, and the status, code, and words of a refusal.
describe("what reaches the log", () => {
  const PRIVATE = "jane.doe@example.com";

  test("an email address in Cloudflare's words is hidden", async () => {
    const zone = new Zone();
    zone.instead = (_method, path) =>
      path === ""
        ? refused(403, 9109, `The token of ${PRIVATE} may not read this zone`)
        : undefined;
    await checkZone(input(zone));
    expect(zone.said.join("\n")).not.toContain("jane");
    expect(zone.said[0]).toBe(
      "Cloudflare did not say which zone this is. It answered with the status 403: The token of [an email address] may not read this zone (code 9109).",
    );
  });

  test("of a live value that is an object, only the parts the file names are printed", async () => {
    const zone = new Zone();
    zone.settings.set("nel", {
      value: { enabled: true, report_to: PRIVATE, more: { deep: "x" } },
    });
    await checkZone(input(zone));
    expect(zone.said.join("\n")).not.toContain("jane");
    expect(zone.said[3]).toBe(
      'DIFFERS  nel is {"enabled":true}. It should be {"enabled":false}. It names another host.',
    );
  });

  test("a line break in Cloudflare's words can't start a line of its own", async () => {
    const zone = new Zone();
    zone.instead = (_method, path) =>
      path === "/settings/nel"
        ? refused(400, 1, "Bad\n::error::Made up\r\n::stop-commands::x")
        : undefined;
    await checkZone(input(zone));
    expect(zone.said[3]).toBe(
      "UNKNOWN  nel could not be read. Cloudflare answered with the status 400: Bad ::error::Made up ::stop-commands::x (code 1).",
    );
    for (const line of zone.said) {
      expect(line).not.toMatch(/[\r\n]/);
      expect(line.trimStart().startsWith("::")).toBe(false);
    }
  });

  test("a value that is not text, a number, a yes or no, or a plain object is not printed", async () => {
    const zone = new Zone();
    zone.settings.set("email_obfuscation", { value: ["on", PRIVATE] });
    await checkZone(input(zone));
    expect(zone.said.join("\n")).not.toContain("jane");
    expect(zone.said[1]).toBe(
      'DIFFERS  email_obfuscation is something else. It should be "off". It rewrites addresses.',
    );
  });
});

describe("whether a live value holds the wanted one", () => {
  test.each<[string, unknown, Value, boolean]>([
    ["the same text", "off", "off", true],
    ["other text", "on", "off", false],
    ["text in another case", "OFF", "off", false],
    ["a number and the same number", 0, 0, true],
    ["a number and the same digits as text", 1.2, "1.2", false],
    ["yes and yes", true, true, true],
    ["no and nothing", null, false, false],
    ["nothing at all", undefined, "off", false],
    [
      "an object with the wanted part",
      { enabled: false },
      { enabled: false },
      true,
    ],
    [
      "an object with the wanted part and more",
      { enabled: false, x: 1 },
      { enabled: false },
      true,
    ],
    [
      "an object with the wanted part changed",
      { enabled: true, x: 1 },
      { enabled: false },
      false,
    ],
    ["an object without the wanted part", { x: 1 }, { enabled: false }, false],
    [
      "an object inside an object",
      { a: { b: false, c: 1 } },
      { a: { b: false } },
      true,
    ],
    [
      "an object inside an object, changed",
      { a: { b: true } },
      { a: { b: false } },
      false,
    ],
    ["text where an object is wanted", "off", { enabled: false }, false],
    ["an object where text is wanted", { enabled: false }, "off", false],
    ["a list where an object is wanted", [false], { 0: false }, false],
  ])("%s", (_label, live, want, expected) => {
    expect(holds(live, want)).toBe(expected);
  });
});

describe("reading the file of wanted settings", () => {
  const file = (settings: unknown, zone: unknown = ZONE) =>
    JSON.stringify({ zone, settings });
  const one = { id: "email_obfuscation", value: "off", why: "A reason." };

  test("a zone and its settings", () => {
    expect(
      readWanted(
        file([one, { id: "nel", value: { enabled: false }, why: "Why." }]),
      ),
    ).toEqual({
      ok: true,
      wanted: {
        zone: ZONE,
        settings: [one, { id: "nel", value: { enabled: false }, why: "Why." }],
      },
    });
  });

  test.each([
    ["text that is not JSON", "not JSON"],
    ["a list", "[]"],
    ["no zone", JSON.stringify({ settings: [one] })],
    ["a zone that is not a domain", file([one], "https://example.test/")],
    ["a zone with a capital letter", file([one], "Example.test")],
    ["no settings", JSON.stringify({ zone: ZONE })],
    ["an empty list of settings, which would pass on nothing", file([])],
    ["a setting with no name", file([{ value: "off", why: "A reason." }])],
    ["a name with a slash in it", file([{ ...one, id: "a/b" }])],
    ["a name with a dot in it", file([{ ...one, id: "../zones" }])],
    ["a name with a capital letter", file([{ ...one, id: "Email" }])],
    ["a setting with no value", file([{ id: "nel", why: "A reason." }])],
    ["a value that is a list", file([{ ...one, value: ["off"] }])],
    ["a value that is nothing", file([{ ...one, value: null }])],
    ["a value with a list inside", file([{ ...one, value: { a: [1] } }])],
    ["a setting with no reason", file([{ id: "nel", value: "off" }])],
    ["an empty reason", file([{ ...one, why: " " }])],
    ["the same setting twice", file([one, one])],
    ["a key it does not know in a setting", file([{ ...one, note: "x" }])],
    [
      "a key it does not know at the top",
      JSON.stringify({ zone: ZONE, settings: [one], more: 1 }),
    ],
  ])("%s is refused", (_label, text) => {
    expect(readWanted(text)).toEqual({
      ok: false,
      why: "The file of zone settings is not in the shape this tool reads.",
    });
  });
});

// Seen on the live zone on 6 December 2026: GET /settings/transformations
// answers with the id image_resizing, and the value off. Cloudflare's
// reference names the setting transformations. So the tool takes an
// answer under that one older name, for that one setting, and no other.
describe("a setting that Cloudflare answers under an older name", () => {
  const media: Wanted = {
    zone: ZONE,
    settings: [
      { id: "transformations", value: "off", why: "It serves changed media." },
      { id: "nel", value: { enabled: false }, why: "It names another host." },
    ],
  };
  const answersAs = (zone: Zone, value: () => unknown) => {
    zone.instead = (method, path) =>
      path === "/settings/transformations"
        ? ok({ id: "image_resizing", value: value(), editable: true })
        : undefined;
  };

  test("transformations, answered as image_resizing: it is read, and it holds", async () => {
    const zone = new Zone();
    answersAs(zone, () => "off");
    expect(await checkZone(input(zone, { wanted: media }))).toBe(0);
    expect(zone.said).toEqual([
      `The zone is ${ZONE}.`,
      'ok       transformations is "off"',
      'ok       nel is {"enabled":false}',
      "All 2 settings are as the file says.",
    ]);
  });

  test("transformations, answered as image_resizing and on: a report says it differs", async () => {
    const zone = new Zone();
    answersAs(zone, () => "on");
    expect(await checkZone(input(zone, { wanted: media }))).toBe(1);
    expect(zone.said[1]).toBe(
      'DIFFERS  transformations is "on". It should be "off". It serves changed media.',
    );
  });

  test("an apply changes it at its own address, and trusts an answer under the older name", async () => {
    const zone = new Zone();
    let live = "on";
    zone.instead = (method, path) => {
      if (path !== "/settings/transformations") return undefined;
      if (method === "PATCH") live = "off";
      return ok({ id: "image_resizing", value: live, editable: true });
    };
    expect(await checkZone(input(zone, { wanted: media, mode: "apply" }))).toBe(
      0,
    );
    expect(zone.changes()).toEqual([
      'PATCH /settings/transformations {"value":"off"}',
    ]);
    expect(zone.said[1]).toBe(
      'CHANGED  transformations was "on". It is now "off".',
    );
  });

  test.each([
    ["nel, answered as image_resizing", "/settings/nel", "image_resizing"],
    [
      "transformations, answered as polish",
      "/settings/transformations",
      "polish",
    ],
    [
      "transformations, answered as transformations_allowed_origins",
      "/settings/transformations",
      "transformations_allowed_origins",
    ],
  ])("%s: not trusted", async (_label, asked, answered) => {
    const zone = new Zone();
    zone.settings.set("transformations", { value: "off" });
    zone.instead = (_method, path) =>
      path === asked ? ok({ id: answered, value: "off" }) : undefined;
    expect(await checkZone(input(zone, { wanted: media }))).toBe(2);
  });

  test("the older name works one way only: image_resizing, answered as transformations, is not trusted", async () => {
    const zone = new Zone();
    const wanted: Wanted = {
      zone: ZONE,
      settings: [{ id: "image_resizing", value: "off", why: "It resizes." }],
    };
    zone.instead = (_method, path) =>
      path === "/settings/image_resizing"
        ? ok({ id: "transformations", value: "off" })
        : undefined;
    expect(await checkZone(input(zone, { wanted }))).toBe(2);
  });

  test("a change answered under another name than the setting's own or its older one is not trusted", async () => {
    const zone = new Zone();
    zone.settings.set("transformations", { value: "on" });
    zone.instead = (method, path) =>
      method === "PATCH" && path === "/settings/transformations"
        ? ok({ id: "polish", value: "off" })
        : undefined;
    expect(await checkZone(input(zone, { wanted: media, mode: "apply" }))).toBe(
      1,
    );
    expect(zone.said[1]).toBe(
      'DIFFERS  transformations is "on". It should be "off". The change was not made. Cloudflare answered for another setting, "polish".',
    );
  });
});

// Routine. On the live zone the line said only "answered with the status
// 200", which did not say what was wrong.
describe("the line for an answer about another setting", () => {
  test("it names the setting Cloudflare answered for", async () => {
    const zone = new Zone();
    zone.instead = (_method, path) =>
      path === "/settings/nel"
        ? ok({ id: "email_obfuscation", value: { enabled: false } })
        : undefined;
    await checkZone(input(zone));
    expect(zone.said[3]).toBe(
      'UNKNOWN  nel could not be read. Cloudflare answered for another setting, "email_obfuscation".',
    );
  });

  test.each([
    ["a name that is not plain", "Not A Name; jane.doe@example.com"],
    ["no name", undefined],
    ["a name that is no text", 7],
  ])("%s: the name is not printed", async (_label, id) => {
    const zone = new Zone();
    zone.instead = (_method, path) =>
      path === "/settings/nel"
        ? ok({ id, value: { enabled: false } })
        : undefined;
    await checkZone(input(zone));
    expect(zone.said[3]).toBe(
      id === undefined
        ? "UNKNOWN  nel could not be read. Cloudflare's answer does not say which setting it is."
        : "UNKNOWN  nel could not be read. Cloudflare answered for another setting.",
    );
  });
});
