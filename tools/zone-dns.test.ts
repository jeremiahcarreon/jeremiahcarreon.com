import { createHash } from "node:crypto";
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
import { textOf, type Dns } from "./zone-dns.ts";

// A zone's DNS records are one list at Cloudflare.
//
//   GET   /zones/{zone}/dns_records       -> result: [record, ...], result_info: { total_count, ... }
//   POST  /zones/{zone}/dns_records       with { type, name, content, ttl, comment }
//   PATCH /zones/{zone}/dns_records/{id}  with { type, name, content, ttl }
//
// The file names two kinds of records. Some it keeps: this tool makes
// them and changes them. Some Cloudflare keeps, such as the ones its mail
// service adds and locks: this tool only looks whether they are there.
// The zone may hold those two kinds and no other record. A record made by
// hand in Cloudflare's dashboard shows up as a difference.
//
// This tool never takes a record out. A record that should not be there
// could also be one somebody needs, and a wrong guess breaks mail.
//
// The job's log is public. What a live record holds is never printed.
// Its name is printed only when the file itself holds that name.
//
// The stand-in answers in the shape of Cloudflare's API reference. It
// can't prove Cloudflare answers that way. The first real report does.

const ZONE = "example.test";
const PATH = "/dns_records";

const dmarc = {
  type: "TXT" as const,
  name: `_dmarc.${ZONE}`,
  content: "v=DMARC1; p=reject",
  why: "No mail comes from this domain.",
};
const key = {
  type: "TXT" as const,
  name: `_signing-key.${ZONE}`,
  content: "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  why: "It ties the domain to the key.",
};
const site = {
  types: ["A", "AAAA"],
  name: ZONE,
  proxied: true,
  why: "The site answers here.",
};
const mailOne = {
  types: ["MX"],
  name: ZONE,
  content: "route1.mx.example.net",
  why: "Mail comes in here.",
};
const mailTwo = {
  types: ["MX"],
  name: ZONE,
  content: "route2.mx.example.net",
  why: "Mail comes in here too.",
};
const mailKey = {
  types: ["TXT"],
  name: `mail1._domainkey.${ZONE}`,
  why: "The mail service signs with this key.",
};

const dns: Dns = {
  records: [dmarc, key],
  cloudflare_keeps: [site, mailOne, mailTwo, mailKey],
};

const wanted: Wanted = {
  zone: ZONE,
  settings: [
    { id: "email_obfuscation", value: "off", why: "It rewrites addresses." },
  ],
  dns,
};

const ok = (result: unknown, more: Record<string, unknown> = {}): Answer => ({
  status: 200,
  body: { success: true, errors: [], messages: [], result, ...more },
});

const refused = (status: number, code: number, message: string): Answer => ({
  status,
  body: { success: false, errors: [{ code, message }], messages: [] },
});

type Method = "GET" | "PATCH" | "PUT" | "POST" | "DELETE";
type Live = Record<string, unknown>;

/** A list as Cloudflare answers with it when it holds every record. */
const whole = (list: Live[]): Answer =>
  ok(list, {
    result_info: {
      page: 1,
      per_page: 100,
      count: list.length,
      total_count: list.length,
      total_pages: 1,
    },
  });

/** A record's ID, as Cloudflare gives it: 32 characters. */
const idOf = (count: number) => count.toString(16).padStart(32, "0");

// Something a live record holds that the file does not. No line of the
// log may ever hold it.
const UNLISTED = "unlisted-content-that-nobody-wrote-down";
const HIDDEN_NAME = `quiet.${ZONE}`;

/** A stand-in for one zone at Cloudflare, with its DNS records. */
class Zone {
  name = ZONE;
  private count = 0;
  /** The zone's records as they are live. */
  records: Live[] = [];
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

  constructor() {
    this.records = [
      this.record("AAAA", ZONE, "something Cloudflare made", { proxied: true }),
      this.record("MX", ZONE, mailOne.content, { priority: 12 }),
      this.record("MX", ZONE, mailTwo.content, { priority: 34 }),
      this.record("TXT", mailKey.name, '"v=DKIM1; k=rsa; p=AAAA"'),
      this.record("TXT", dmarc.name, `"${dmarc.content}"`),
      this.record("TXT", key.name, `"${key.content}"`),
    ];
  }

  /** A record as Cloudflare answers with it. */
  record(type: string, name: string, content: string, more: Live = {}): Live {
    this.count += 1;
    return {
      id: idOf(this.count),
      type,
      name,
      content,
      proxied: false,
      proxiable: type !== "TXT" && type !== "MX",
      ttl: 1,
      meta: {},
      created_on: "2026-12-05T10:00:00Z",
      modified_on: "2026-12-05T10:00:00Z",
      ...more,
    };
  }

  /** Puts one more record into the live zone. */
  add(type: string, name: string, content: string, more: Live = {}): Live {
    const made = this.record(type, name, content, more);
    this.records.push(made);
    return made;
  }

  /** Takes the live records of one type at one name out of the stand-in. */
  drop(type: string, name: string, content?: string): void {
    this.records = this.records.filter(
      (one) =>
        !(
          one.type === type &&
          one.name === name &&
          (content === undefined || one.content === content)
        ),
    );
  }

  find(type: string, name: string): Live[] {
    return this.records.filter((one) => one.type === type && one.name === name);
  }

  /** The whole list, as Cloudflare answers with it. */
  list(): Answer {
    return whole(this.records);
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
    if (path === "") return ok({ id: "a-zone-id", name: this.name });
    if (path === "/settings/email_obfuscation") {
      return ok({ id: "email_obfuscation", value: "off", editable: true });
    }
    if (path === PATH && method === "GET") return this.list();
    if (path === PATH && method === "POST") {
      const { type, name, content, proxied } = body as Record<string, unknown>;
      // Cloudflare's rule: a CNAME shares its name with no other record.
      const taken = this.records.some(
        (one) =>
          one.name === name && (type === "CNAME" || one.type === "CNAME"),
      );
      if (taken) {
        return refused(
          400,
          81053,
          "An A, AAAA, or CNAME record with that host already exists.",
        );
      }
      return ok(
        this.add(String(type), String(name), String(content), {
          proxied: proxied === true,
        }),
      );
    }
    const id = /^\/dns_records\/([0-9a-f]{32})$/.exec(path)?.[1];
    const found = this.records.find((one) => one.id === id);
    if (method === "PATCH" && found !== undefined) {
      Object.assign(found, body);
      return ok(found);
    }
    if (method === "DELETE" && found !== undefined) {
      this.records = this.records.filter((one) => one !== found);
      return ok({ id });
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

  /** The calls that change something. */
  changes(): string[] {
    return this.calls.filter((call) => !call.startsWith("GET"));
  }

  /** Everything that was printed, as one text. */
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
  ...more,
});

const apply = (zone: Zone) => checkZone(input(zone, { mode: "apply" }));

/** The lines about the DNS records: what comes after the zone's name and its one setting. */
const lines = (zone: Zone) => zone.said.slice(2);

const ALL_FINE =
  "All 1 settings are as the file says. All 6 DNS records are as the file says, and the zone holds no other.";

describe("a report on a zone whose DNS records are as the file says", () => {
  test("ends with 0, and reads the list of records once, after the settings", async () => {
    const zone = new Zone();
    expect(await checkZone(input(zone))).toBe(0);
    expect(zone.calls).toEqual([
      "GET ",
      "GET /settings/email_obfuscation",
      `GET ${PATH}`,
    ]);
  });

  // Routine.
  test("prints one line for each record the file names, and counts them", async () => {
    const zone = new Zone();
    await checkZone(input(zone));
    expect(lines(zone)).toEqual([
      `ok       TXT ${dmarc.name} holds what the file says`,
      `ok       TXT ${key.name} holds what the file says`,
      `ok       A or AAAA ${ZONE} is there. Cloudflare keeps it.`,
      `ok       MX ${ZONE} (${mailOne.content}) is there. Cloudflare keeps it.`,
      `ok       MX ${ZONE} (${mailTwo.content}) is there. Cloudflare keeps it.`,
      `ok       TXT ${mailKey.name} is there. Cloudflare keeps it.`,
      ALL_FINE,
    ]);
  });

  test.each([
    ["with no quotes", dmarc.content],
    ["in quotes", `"${dmarc.content}"`],
    ["cut into two quoted pieces", '"v=DMARC1; " "p=reject"'],
  ])("a text record holds when Cloudflare gives it %s", async (_, content) => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.add("TXT", dmarc.name, content);
    expect(await checkZone(input(zone))).toBe(0);
    expect(lines(zone)).toContain(
      `ok       TXT ${dmarc.name} holds what the file says`,
    );
  });

  test.each([
    ["an A record", ["A"]],
    ["an AAAA record", ["AAAA"]],
    ["one of each", ["A", "AAAA"]],
  ])("the record Cloudflare keeps for the site may be %s", async (_, types) => {
    const zone = new Zone();
    zone.drop("AAAA", ZONE);
    for (const type of types) {
      zone.add(type, ZONE, "something Cloudflare made", { proxied: true });
    }
    expect(await checkZone(input(zone))).toBe(0);
    expect(lines(zone)).toContain(
      `ok       A or AAAA ${ZONE} is there. Cloudflare keeps it.`,
    );
  });

  test("a name holds in any mix of capitals, and with a dot at its end", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.add("TXT", `_DMARC.${ZONE.toUpperCase()}.`, `"${dmarc.content}"`);
    zone.drop("MX", ZONE, mailOne.content);
    zone.add("MX", ZONE, "Route1.MX.example.net.");
    expect(await checkZone(input(zone))).toBe(0);
    expect(zone.said.at(-1)).toBe(ALL_FINE);
  });

  test("a file with no DNS section asks about no record", async () => {
    const zone = new Zone();
    const plain: Wanted = { zone: ZONE, settings: wanted.settings };
    expect(await checkZone(input(zone, { wanted: plain }))).toBe(0);
    expect(zone.calls).toEqual(["GET ", "GET /settings/email_obfuscation"]);
    expect(zone.said.at(-1)).toBe("All 1 settings are as the file says.");
  });
});

describe("a report on a zone where the DNS records differ", () => {
  test("a record of the file that is not in the zone: the run ends with 1, and nothing is changed", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    expect(await checkZone(input(zone))).toBe(1);
    expect(zone.changes()).toEqual([]);
    expect(lines(zone)).toContain(
      `MISSING  TXT ${dmarc.name} is not in the zone. ${dmarc.why}`,
    );
    expect(zone.said.at(-1)).toBe(
      "All 1 settings are as the file says. 1 thing about the DNS records differs from the file.",
    );
  });

  test("a record that holds something else: the run ends with 1, and what it holds is not printed", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.add("TXT", dmarc.name, '"v=DMARC1; p=none"');
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      `DIFFERS  TXT ${dmarc.name} does not hold what the file says. ${dmarc.why}`,
    );
    expect(zone.log()).not.toContain("p=none");
  });

  test("a second record next to one of the file's: the file's is fine, and the other is one too many", async () => {
    const zone = new Zone();
    zone.add("TXT", dmarc.name, `"${UNLISTED}"`);
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      `ok       TXT ${dmarc.name} holds what the file says`,
    );
    expect(lines(zone)).toContain(
      `EXTRA    a record of type TXT at ${dmarc.name} is in the zone, and the file does not name it.`,
    );
  });

  test("two records where the file has one, and none is the file's: the tool says it will not choose", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.add("TXT", dmarc.name, '"v=DMARC1; p=none"');
    zone.add("TXT", dmarc.name, '"v=DMARC1; p=quarantine"');
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      `DIFFERS  TXT ${dmarc.name}: the zone holds 2 records of this type at this name, and none holds what the file says. This tool does not choose between them. ${dmarc.why}`,
    );
    // The two are named once, in that line, and not again as one too many.
    expect(zone.log()).not.toContain("EXTRA");
  });

  test("a record Cloudflare keeps that is not there: the run ends with 1", async () => {
    const zone = new Zone();
    zone.drop("TXT", mailKey.name);
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      `MISSING  TXT ${mailKey.name} is not in the zone. Cloudflare makes it, and this tool does not. ${mailKey.why}`,
    );
  });

  test("one more mail server at the bare domain, next to Cloudflare's: the run ends with 1", async () => {
    const zone = new Zone();
    zone.add("MX", ZONE, "mail.elsewhere.example", { priority: 1 });
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      `EXTRA    a record of type MX at ${ZONE} is in the zone, and the file does not name it.`,
    );
    expect(zone.log()).not.toContain("elsewhere");
  });

  test("a mail server of Cloudflare's replaced by another: one is missing, and one is too many", async () => {
    const zone = new Zone();
    zone.drop("MX", ZONE, mailTwo.content);
    zone.add("MX", ZONE, "mail.elsewhere.example", { priority: 1 });
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      `MISSING  MX ${ZONE} (${mailTwo.content}) is not in the zone. Cloudflare makes it, and this tool does not. ${mailTwo.why}`,
    );
    expect(lines(zone)).toContain(
      `EXTRA    a record of type MX at ${ZONE} is in the zone, and the file does not name it.`,
    );
    expect(zone.said.at(-1)).toBe(
      "All 1 settings are as the file says. 2 things about the DNS records differ from the file. This tool never takes a record out. A person does that, or writes the record into the file.",
    );
  });

  test.each<[string, Live]>([
    ["one of two records is not", { proxied: false }],
    ["a record's setting is no plain yes", { proxied: "true" }],
  ])(
    "the site's records with Cloudflare in front of only some: %s, and the run ends with 1",
    async (_, change) => {
      const zone = new Zone();
      zone.add("A", ZONE, "something Cloudflare made", change);
      expect(await checkZone(input(zone))).toBe(1);
      expect(lines(zone)).toContain(
        `DIFFERS  A or AAAA ${ZONE} is in the zone, but Cloudflare is not in front of it as the file says. ${site.why}`,
      );
    },
  );

  test("the site's record with Cloudflare not in front of it: the run ends with 1", async () => {
    const zone = new Zone();
    zone.drop("AAAA", ZONE);
    zone.add("AAAA", ZONE, "something else", { proxied: false });
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      `DIFFERS  A or AAAA ${ZONE} is in the zone, but Cloudflare is not in front of it as the file says. ${site.why}`,
    );
  });

  test("a record nobody wrote down: the run ends with 1, and neither its name nor what it holds is printed", async () => {
    const zone = new Zone();
    zone.add("CNAME", HIDDEN_NAME, "elsewhere.example", { proxied: true });
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      "EXTRA    a record of type CNAME is in the zone, and the file does not name it. Its name is not printed here.",
    );
    expect(zone.log()).not.toContain("quiet");
    expect(zone.log()).not.toContain("elsewhere");
  });

  test("a record whose type is no plain word: its type is not printed either", async () => {
    const zone = new Zone();
    zone.add("TXT; see quiet.example", HIDDEN_NAME, UNLISTED);
    expect(await checkZone(input(zone))).toBe(1);
    expect(lines(zone)).toContain(
      "EXTRA    a record is in the zone, and the file does not name it. Its type and its name are not printed here.",
    );
    expect(zone.log()).not.toContain("quiet");
  });

  test("three things that differ are counted as three", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.drop("TXT", mailKey.name);
    zone.add("CNAME", HIDDEN_NAME, "elsewhere.example");
    expect(await checkZone(input(zone))).toBe(1);
    expect(zone.said.at(-1)).toBe(
      "All 1 settings are as the file says. 3 things about the DNS records differ from the file. This tool never takes a record out. A person does that, or writes the record into the file.",
    );
  });
});

describe("applying the file's DNS records", () => {
  test("a record of the file that is missing is made, with one call", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    expect(await apply(zone)).toBe(0);
    expect(zone.changes()).toEqual([`POST ${PATH}`]);
    expect(zone.sent).toEqual([
      {
        type: "TXT",
        name: dmarc.name,
        // Cloudflare's reference asks for text in quotes.
        content: `"${dmarc.content}"`,
        // 1 is Cloudflare's word for "automatic".
        ttl: 1,
        comment: "Kept by infra/zone/settings.json in the site's repo.",
      },
    ]);
    expect(zone.find("TXT", dmarc.name)).toHaveLength(1);
  });

  test("a record that holds something else is changed where it is, with one call", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    const old = zone.add("TXT", dmarc.name, '"v=DMARC1; p=none"');
    expect(await apply(zone)).toBe(0);
    expect(zone.changes()).toEqual([`PATCH ${PATH}/${String(old.id)}`]);
    expect(zone.sent).toEqual([
      {
        type: "TXT",
        name: dmarc.name,
        content: `"${dmarc.content}"`,
        ttl: 1,
      },
    ]);
    expect(zone.find("TXT", dmarc.name)).toHaveLength(1);
  });

  test("a zone where nothing differs is read, and gets no change", async () => {
    const zone = new Zone();
    expect(await apply(zone)).toBe(0);
    expect(zone.calls).toContain(`GET ${PATH}`);
    expect(zone.changes()).toEqual([]);
  });

  test("a record nobody wrote down is never taken out: the run ends with 1, and the record is still there", async () => {
    const zone = new Zone();
    zone.add("CNAME", HIDDEN_NAME, "elsewhere.example");
    expect(await apply(zone)).toBe(1);
    expect(zone.changes()).toEqual([]);
    expect(zone.find("CNAME", HIDDEN_NAME)).toHaveLength(1);
    expect(zone.said.at(-1)).toBe(
      "All 1 settings are as the file says. 1 thing about the DNS records still differs from the file. This tool never takes a record out. A person does that, or writes the record into the file.",
    );
  });

  test("a record Cloudflare keeps is never made by this tool: the run ends with 1", async () => {
    const zone = new Zone();
    zone.drop("MX", ZONE, mailOne.content);
    zone.drop("TXT", mailKey.name);
    zone.drop("AAAA", ZONE);
    expect(await apply(zone)).toBe(1);
    expect(zone.changes()).toEqual([]);
  });

  test("a record Cloudflare keeps is never changed by this tool", async () => {
    const zone = new Zone();
    zone.drop("AAAA", ZONE);
    zone.add("AAAA", ZONE, "something else", { proxied: false });
    expect(await apply(zone)).toBe(1);
    expect(zone.changes()).toEqual([]);
  });

  test("two records where the file has one: nothing is changed, and the run ends with 1", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.add("TXT", dmarc.name, '"v=DMARC1; p=none"');
    zone.add("TXT", dmarc.name, '"v=DMARC1; p=quarantine"');
    expect(await apply(zone)).toBe(1);
    expect(zone.changes()).toEqual([]);
  });

  test("with one thing to make and one it must not touch, it makes the one and still ends with 1", async () => {
    const zone = new Zone();
    zone.drop("TXT", key.name);
    zone.add("CNAME", HIDDEN_NAME, "elsewhere.example");
    expect(await apply(zone)).toBe(1);
    expect(zone.changes()).toEqual([`POST ${PATH}`]);
    expect(zone.find("TXT", key.name)).toHaveLength(1);
  });

  test("a change Cloudflare refuses ends the run with 1, and the log gives its words", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.instead = (method) =>
      method === "POST"
        ? refused(403, 10000, "Authentication error")
        : undefined;
    expect(await apply(zone)).toBe(1);
    expect(lines(zone)).toContain(
      `MISSING  TXT ${dmarc.name} is not in the zone. It was not made. Cloudflare answered with the status 403: Authentication error (code 10000).`,
    );
    expect(zone.log()).not.toContain("CHANGED");
  });

  test("a change that Cloudflare accepts but does not make ends the run with 1", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    const old = zone.add("TXT", dmarc.name, '"v=DMARC1; p=none"');
    zone.instead = (method) => (method === "PATCH" ? ok(old) : undefined);
    expect(await apply(zone)).toBe(1);
    expect(lines(zone)).toContain(
      `DIFFERS  TXT ${dmarc.name} does not hold what the file says. It was not changed. Cloudflare answered with the status 200.`,
    );
  });

  test("an answer to a change that names another record's ID is not trusted", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.add("TXT", dmarc.name, '"v=DMARC1; p=none"');
    zone.instead = (method) =>
      method === "PATCH"
        ? ok(zone.record("TXT", dmarc.name, `"${dmarc.content}"`))
        : undefined;
    expect(await apply(zone)).toBe(1);
  });

  test("a record of another type at a name the file keeps is never changed in place of the file's", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.add("CNAME", dmarc.name, "elsewhere.example");
    expect(await apply(zone)).toBe(1);
    // The file's record is made, and the other is left as it is.
    expect(zone.changes()).toEqual([`POST ${PATH}`]);
    expect(zone.find("CNAME", dmarc.name)).toHaveLength(1);
    expect(lines(zone)).toContain(
      `EXTRA    a record of type CNAME at ${dmarc.name} is in the zone, and the file does not name it.`,
    );
  });

  test("an answer to a change that is about another record is not trusted", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.instead = (method) =>
      method === "POST"
        ? ok(zone.record("TXT", key.name, `"${dmarc.content}"`))
        : undefined;
    expect(await apply(zone)).toBe(1);
  });

  test("a change is sent once, and never sent again by this tool", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.instead = (method) =>
      method === "POST" ? { status: 500, body: undefined } : undefined;
    expect(await apply(zone)).toBe(1);
    expect(zone.changes()).toEqual([`POST ${PATH}`]);
    expect(zone.waited).toEqual([]);
  });

  test("whatever the zone holds, the tool only ever makes a record or changes one of the file's", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.drop("TXT", key.name);
    const old = zone.add("TXT", key.name, '"something else"');
    zone.drop("MX", ZONE, mailOne.content);
    zone.add("MX", ZONE, "mail.elsewhere.example");
    zone.add("CNAME", HIDDEN_NAME, "elsewhere.example");
    zone.add("TXT", ZONE, `"${UNLISTED}"`);
    await apply(zone);
    expect(zone.changes().sort()).toEqual([
      `PATCH ${PATH}/${String(old.id)}`,
      `POST ${PATH}`,
    ]);
  });

  // Routine.
  test("says what it changed", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.drop("TXT", key.name);
    zone.add("TXT", key.name, '"something else"');
    await apply(zone);
    expect(lines(zone).slice(0, 2)).toEqual([
      `CHANGED  TXT ${dmarc.name} was not in the zone. It is now.`,
      `CHANGED  TXT ${key.name} now holds what the file says.`,
    ]);
    expect(zone.said.at(-1)).toBe(
      "All 1 settings are as the file says. 2 DNS records were made or changed. All 6 DNS records are now as the file says, and the zone holds no other.",
    );
  });
});

describe("a list of DNS records that can't be read whole", () => {
  const UNREAD =
    "All 1 settings are as the file says. The DNS records could not be read, so the zone was not fully checked.";

  test("a refusal: the run ends with 2, and nothing is changed, not even in an apply", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.instead = (method, path) =>
      method === "GET" && path === PATH
        ? refused(403, 10000, "Authentication error")
        : undefined;
    expect(await apply(zone)).toBe(2);
    expect(zone.changes()).toEqual([]);
    expect(lines(zone)).toEqual([
      "UNKNOWN  the DNS records could not be read. Cloudflare answered with the status 403: Authentication error (code 10000).",
      UNREAD,
    ]);
  });

  test("a first page of more: the run ends with 2, because a record on a later page would go unseen", async () => {
    const zone = new Zone();
    zone.instead = (method, path) =>
      method === "GET" && path === PATH
        ? ok(zone.records, {
            result_info: {
              page: 1,
              per_page: 6,
              count: 6,
              total_count: 7,
              total_pages: 2,
            },
          })
        : undefined;
    expect(await apply(zone)).toBe(2);
    expect(zone.changes()).toEqual([]);
    expect(lines(zone)).toEqual([
      "UNKNOWN  the DNS records could not be read whole. Cloudflare's answer holds 6 of 7 records, and this tool reads one answer.",
      UNREAD,
    ]);
  });

  test.each<[string, (zone: Zone) => Answer]>([
    ["says nothing about how many there are", (zone) => ok(zone.records)],
    [
      "gives a count that is no number",
      (zone) =>
        ok(zone.records, {
          result_info: { total_count: String(zone.records.length) },
        }),
    ],
    [
      "counts fewer than it holds",
      (zone) =>
        ok(zone.records, {
          result_info: { total_count: zone.records.length - 1 },
        }),
    ],
    [
      "is no list",
      () => ok({ records: [] }, { result_info: { total_count: 0 } }),
    ],
    [
      "holds a record with no type",
      (zone) =>
        whole([...zone.records, { id: idOf(98), name: ZONE, content: "x" }]),
    ],
    [
      "holds a record with no ID in shape",
      (zone) =>
        whole([
          ...zone.records,
          zone.record("TXT", ZONE, "x", { id: "../zones" }),
        ]),
    ],
    [
      "holds a record with no name",
      (zone) =>
        whole([...zone.records, { id: idOf(99), type: "TXT", content: "x" }]),
    ],
    [
      "holds a record whose content is no text",
      (zone) =>
        whole([...zone.records, zone.record("TXT", ZONE, "x", { content: 7 })]),
    ],
    [
      "says no, though it is whole in every other way",
      (zone) => {
        const answer = whole(zone.records);
        (answer.body as Record<string, unknown>).success = false;
        return answer;
      },
    ],
    [
      "names no count at all",
      (zone) => ok(zone.records, { result_info: { page: 1, per_page: 100 } }),
    ],
  ])("an answer that %s: the run ends with 2", async (_, answer) => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.instead = (method, path) =>
      method === "GET" && path === PATH ? answer(zone) : undefined;
    expect(await apply(zone)).toBe(2);
    expect(zone.changes()).toEqual([]);
    expect(zone.said.at(-1)).toBe(UNREAD);
  });

  test("the list is asked for again when Cloudflare gave no clear answer", async () => {
    const zone = new Zone();
    zone.instead = (method, path, tries) =>
      method === "GET" && path === PATH && tries < 3
        ? { status: 503, body: undefined }
        : undefined;
    expect(await checkZone(input(zone))).toBe(0);
    expect(zone.waited).toEqual([2000, 4000]);
  });
});

describe("the public log", () => {
  test("never holds what a live record holds, or the name of a record the file does not name", async () => {
    const SECRET = "a-value-that-must-not-be-printed";
    const texts: string[] = [];
    for (const mode of ["report", "apply"] as const) {
      const zone = new Zone();
      // Every kind of line at once.
      zone.drop("TXT", dmarc.name);
      zone.add("TXT", dmarc.name, `"${SECRET}-1"`);
      zone.add("TXT", key.name, `"${SECRET}-2"`);
      zone.drop("TXT", mailKey.name);
      zone.add("TXT", ZONE, `"${SECRET}-3"`);
      zone.add("MX", ZONE, `${SECRET}-4.example`);
      zone.add("CNAME", HIDDEN_NAME, `${SECRET}-5.example`);
      zone.add("A", `${SECRET}-6.${ZONE}`, `${SECRET}-7`);
      zone.drop("AAAA", ZONE);
      zone.add("AAAA", ZONE, `${SECRET}-8`, { proxied: false });
      await checkZone(input(zone, { mode }));
      texts.push(zone.log());
    }
    for (const text of texts) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain("quiet");
      expect(text).toContain("EXTRA");
      expect(text).toContain("MISSING");
    }
  });

  test("prints the name of a record that is one too many when the file holds that name", async () => {
    const zone = new Zone();
    zone.add("TXT", ZONE, `"${UNLISTED}"`);
    await checkZone(input(zone));
    expect(lines(zone)).toContain(
      `EXTRA    a record of type TXT at ${ZONE} is in the zone, and the file does not name it.`,
    );
    expect(zone.log()).not.toContain(UNLISTED);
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
    dns,
  });

  /** Runs the command against the stand-in zone, behind a stand-in for fetch. */
  async function run(zone: Zone, mode: string) {
    const asked: { method: string; url: string; token: string }[] = [];
    const fetchIt = (async (
      url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const address =
        typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      const method = (init?.method ?? "GET") as Method;
      asked.push({
        method,
        url: address,
        token: new Headers(init?.headers).get("authorization") ?? "",
      });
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
      env: { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ZONE_ID: ZONE_ID },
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

  test("a report asks Cloudflare's API for this zone's records, with the token, and ends with 0", async () => {
    const zone = new Zone();
    const { code, asked } = await run(zone, "report");
    expect(code).toBe(0);
    expect(asked.at(-1)).toEqual({
      method: "GET",
      url: `${API}/dns_records`,
      token: `Bearer ${TOKEN}`,
    });
    expect(zone.said.at(-1)).toBe(ALL_FINE);
  });

  test("an apply makes a missing record and changes one that differs, each at its own address", async () => {
    const zone = new Zone();
    zone.drop("TXT", dmarc.name);
    zone.drop("TXT", key.name);
    const old = zone.add("TXT", key.name, '"something else"');
    const { code, asked } = await run(zone, "apply");
    expect(code).toBe(0);
    expect(
      asked
        .filter((one) => one.method !== "GET")
        .map((one) => `${one.method} ${one.url}`),
    ).toEqual([
      `POST ${API}/dns_records`,
      `PATCH ${API}/dns_records/${String(old.id)}`,
    ]);
    expect(zone.find("TXT", dmarc.name)).toHaveLength(1);
    expect(zone.find("TXT", key.name)[0]?.content).toBe(`"${key.content}"`);
  });

  test("the log holds neither the token nor the zone's ID", async () => {
    const zone = new Zone();
    zone.instead = (method, path) =>
      method === "GET" && path === PATH
        ? refused(403, 10000, `No access for ${TOKEN} to ${ZONE_ID}`)
        : undefined;
    const { code } = await run(zone, "report");
    expect(code).toBe(2);
    expect(zone.log()).toContain("UNKNOWN  the DNS records could not be read.");
    expect(zone.log()).not.toContain(TOKEN);
    expect(zone.log()).not.toContain(ZONE_ID);
  });
});

describe("how the text of a record is read", () => {
  test.each([
    ["plain text", "v=DMARC1; p=reject", "v=DMARC1; p=reject"],
    ["one quoted piece", '"v=DMARC1; p=reject"', "v=DMARC1; p=reject"],
    ["two quoted pieces", '"v=DMARC1; " "p=reject"', "v=DMARC1; p=reject"],
    ["two pieces with nothing between", '"ab""cd"', "abcd"],
    ["a quote inside a piece", '"say \\"hi\\""', 'say "hi"'],
    ["a backslash inside a piece", '"a\\\\b"', "a\\b"],
    ["an empty piece", '""', ""],
  ])("%s", (_, content, text) => {
    expect(textOf(content)).toBe(text);
  });

  test.each([
    ["a quote that is not closed", '"v=DMARC1'],
    ["text after the last piece", '"v=DMARC1" p=reject'],
    ["text before the first piece", 'v=DMARC1 "p=reject"'],
  ])("%s is taken as it is, and so can't match the file", (_, content) => {
    expect(textOf(content)).toBe(content);
  });
});

describe("the DNS section of the file", () => {
  const file = (section: unknown) =>
    JSON.stringify({
      zone: ZONE,
      settings: wanted.settings,
      dns: section,
    });

  test("is read with both of its lists", () => {
    const read = readWanted(file(dns));
    expect(read.ok && read.wanted.dns).toEqual(dns);
  });

  test("may leave out the list of what Cloudflare keeps", () => {
    const read = readWanted(file({ records: [dmarc] }));
    expect(read.ok && read.wanted.dns).toEqual({ records: [dmarc] });
  });

  const record = (change: Record<string, unknown>) => ({
    records: [{ ...dmarc, ...change }],
  });
  const keeps = (change: Record<string, unknown>) => ({
    records: [dmarc],
    cloudflare_keeps: [{ ...mailOne, ...change }],
  });

  test.each<[string, unknown]>([
    ["a list in place of the section", [dmarc]],
    ["a part this tool does not know", { records: [dmarc], delete: [] }],
    ["no record of its own", { records: [] }],
    ["no list of its own records", { cloudflare_keeps: [site] }],
    [
      "an empty list of what Cloudflare keeps",
      { ...dns, cloudflare_keeps: [] },
    ],
    ["a record with a part this tool does not know", record({ ttl: 60 })],
    ["a record with no reason", record({ why: " " })],
    // The tool makes text records and no other kind.
    ["a record of its own that is no text record", record({ type: "CNAME" })],
    ["a record of its own in small letters", record({ type: "txt" })],
    ["a name outside the zone", record({ name: "_dmarc.elsewhere.example" })],
    ["a name that only ends like the zone", record({ name: `x${ZONE}` })],
    ["a name with a capital", record({ name: `_DMARC.${ZONE}` })],
    ["a name with a space", record({ name: `_dmarc .${ZONE}` })],
    ["a name with a dot at its end", record({ name: `_dmarc.${ZONE}.` })],
    ["a name with a star", record({ name: `*.${ZONE}` })],
    ["a name with an empty part", record({ name: `_dmarc..${ZONE}` })],
    ["a name that is no text", record({ name: 7 })],
    ["a record that holds nothing", record({ content: "" })],
    ["a record that holds a quote", record({ content: 'v="DMARC1"' })],
    ["a record that holds a backslash", record({ content: "v=DMARC1\\" })],
    ["a record that holds a line break", record({ content: "v=DMARC1\n" })],
    ["a record that holds a letter outside ASCII", record({ content: "é" })],
    [
      "a record that holds more than 255 characters",
      record({ content: "a".repeat(256) }),
    ],
    ["a record that holds no text", record({ content: 7 })],
    [
      "two records of its own with one name",
      { records: [dmarc, { ...dmarc, content: "other" }] },
    ],
    ["a kept record with no kind", keeps({ types: [] })],
    [
      "a kept record of a kind this tool does not know",
      keeps({ types: ["NS"] }),
    ],
    ["a kept record that names a kind twice", keeps({ types: ["MX", "MX"] })],
    ["a kept record whose kinds are no list", keeps({ types: "MX" })],
    [
      "a kept record with a part this tool does not know",
      keeps({ priority: 1 }),
    ],
    ["a kept record outside the zone", keeps({ name: "elsewhere.example" })],
    ["a kept record that holds nothing", keeps({ content: "" })],
    ["a kept record with no reason", keeps({ why: "" })],
    [
      "a kept record whose proxy setting is no yes or no",
      keeps({ proxied: "yes" }),
    ],
    // The file can say Cloudflare has to be in front. It can't say the
    // opposite: nothing here needs that.
    [
      "a kept record that says Cloudflare must not be in front",
      keeps({ proxied: false }),
    ],
    [
      "two kept records of one kind at one name, where one does not say what it holds",
      {
        records: [dmarc],
        cloudflare_keeps: [mailOne, { ...mailTwo, content: undefined }],
      },
    ],
    [
      "two kept records of one kind at one name that hold the same",
      { records: [dmarc], cloudflare_keeps: [mailOne, { ...mailOne }] },
    ],
    [
      "a kept record at the name and kind of one of its own",
      {
        records: [dmarc],
        cloudflare_keeps: [{ types: ["TXT"], name: dmarc.name, why: "x" }],
      },
    ],
  ])("is refused with %s", (_, section) => {
    expect(readWanted(file(section)).ok).toBe(false);
  });

  test.each([
    ["the bare domain", ZONE],
    ["a name that starts with an underscore", `_dmarc.${ZONE}`],
    ["a name with a dash and a digit", `mail-1._domainkey.${ZONE}`],
    ["a name three parts deep", `a.b.c.${ZONE}`],
  ])("takes %s as a name", (_, name) => {
    expect(readWanted(file({ records: [{ ...dmarc, name }] })).ok).toBe(true);
  });
});

describe("the real file", () => {
  const root = join(import.meta.dirname, "..");
  const read = readWanted(
    readFileSync(join(root, "infra", "zone", "settings.json"), "utf8"),
  );
  const real = read.ok ? read.wanted : undefined;
  const records = real?.dns?.records ?? [];
  const kept = real?.dns?.cloudflare_keeps ?? [];
  const holding = (name: string) =>
    records.find((one) => one.name === `${name}.${real?.zone ?? ""}`)?.content;

  test("has a DNS section in shape", () => {
    expect(read.ok).toBe(true);
    expect(records.length).toBeGreaterThan(0);
    expect(kept.length).toBeGreaterThan(0);
  });

  test("holds the fingerprint of the signing key in data/signing-key.pub", () => {
    // The fingerprint the way ssh-keygen prints it: SHA-256 of the key's
    // bytes, in base64 with no padding.
    const [, blob = ""] = readFileSync(
      join(root, "data", "signing-key.pub"),
      "utf8",
    )
      .trim()
      .split(" ");
    expect(blob.length).toBeGreaterThan(40);
    const hash = createHash("sha256")
      .update(Buffer.from(blob, "base64"))
      .digest("base64")
      .replace(/=+$/, "");
    expect(holding("_signing-key")).toBe(`SHA256:${hash}`);
  });

  test("tells receivers to refuse mail that claims to come from the domain or a name under it", () => {
    const parts = (holding("_dmarc") ?? "")
      .split(";")
      .map((part) => part.trim());
    expect(parts[0]).toBe("v=DMARC1");
    expect(parts).toContain("p=reject");
    expect(parts).toContain("sp=reject");
    // No address for reports. The domain has one address, and it is not
    // for machines.
    expect(parts.filter((part) => /^ru[af]=/.test(part))).toEqual([]);
  });

  test("names no address of any kind: no email address, and no machine's address", () => {
    expect(real?.dns).toBeDefined();
    const text = JSON.stringify(real?.dns);
    expect(text).not.toContain("@");
    // Four numbers with dots between them, or groups of hex with colons.
    expect(text).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
    expect(text).not.toMatch(/::|\b(?:[0-9a-f]{1,4}:){2,}/i);
  });

  test("lets Cloudflare keep the site's own record and the records of its mail service, and no other", () => {
    expect(
      kept.map(
        (one) => `${one.types.join("/")} ${one.name} ${one.content ?? "-"}`,
      ),
    ).toEqual([
      `A/AAAA ${real?.zone ?? ""} -`,
      `MX ${real?.zone ?? ""} route1.mx.cloudflare.net`,
      `MX ${real?.zone ?? ""} route2.mx.cloudflare.net`,
      `MX ${real?.zone ?? ""} route3.mx.cloudflare.net`,
      `TXT ${real?.zone ?? ""} v=spf1 include:_spf.mx.cloudflare.net ~all`,
      `TXT cf2024-1._domainkey.${real?.zone ?? ""} -`,
    ]);
    expect(kept[0]?.proxied).toBe(true);
  });
});

// Seen on the live zone on 6 December 2026: the registrar's import left
// three proxied A records, at the bare domain, at www, and at the
// wildcard, all to one old address. The file says what takes their place.
//
//   the bare domain  the Worker's custom domain makes its own record, at
//                    the first deploy. The file lists it as Cloudflare's.
//   www              a record of the file's own: a CNAME to the bare
//                    domain, with Cloudflare in front, so a rule can send
//                    visitors on to the bare domain.
//   the wildcard     nothing. The file lists the name as one that holds
//                    no record.
const www = {
  type: "CNAME" as const,
  name: `www.${ZONE}`,
  content: ZONE,
  proxied: true as const,
  why: "Visitors are sent on to the bare domain.",
};
const star = {
  name: `*.${ZONE}`,
  why: "No name under the domain serves anything.",
};
const full: Dns = {
  records: [dmarc, key, www],
  cloudflare_keeps: [site, mailOne, mailTwo, mailKey],
  absent: [star],
};
const wantedFull: Wanted = { ...wanted, dns: full };

/** A zone that holds the file's www record, and nothing at the wildcard. */
const fullZone = () => {
  const zone = new Zone();
  zone.add("CNAME", www.name, ZONE, { proxied: true });
  return zone;
};
const report = (zone: Zone) => checkZone(input(zone, { wanted: wantedFull }));
const applyFull = (zone: Zone) =>
  checkZone(input(zone, { wanted: wantedFull, mode: "apply" }));

const FULL_FINE =
  "All 1 settings are as the file says. All 7 DNS records are as the file says, and the zone holds no other.";

describe("a record of the file's own that sends a name on to another", () => {
  test("a CNAME to the bare domain, with Cloudflare in front: it holds, and the run ends with 0", async () => {
    const zone = fullZone();
    expect(await report(zone)).toBe(0);
    expect(lines(zone)).toContain(
      `ok       CNAME ${www.name} holds what the file says`,
    );
    expect(zone.said.at(-1)).toBe(FULL_FINE);
  });

  test("the name it points at holds in any mix of capitals, and with a dot at its end", async () => {
    const zone = new Zone();
    zone.add("CNAME", www.name, `${ZONE.toUpperCase()}.`, { proxied: true });
    expect(await report(zone)).toBe(0);
  });

  test("pointing somewhere else: it differs, and where it points is not printed", async () => {
    const zone = new Zone();
    zone.add("CNAME", www.name, "elsewhere.example", { proxied: true });
    expect(await report(zone)).toBe(1);
    expect(lines(zone)).toContain(
      `DIFFERS  CNAME ${www.name} does not hold what the file says. ${www.why}`,
    );
    expect(zone.log()).not.toContain("elsewhere");
  });

  test("with Cloudflare not in front of it: it differs", async () => {
    const zone = new Zone();
    zone.add("CNAME", www.name, ZONE, { proxied: false });
    expect(await report(zone)).toBe(1);
    expect(lines(zone)).toContain(
      `DIFFERS  CNAME ${www.name} is in the zone, but Cloudflare is not in front of it as the file says. ${www.why}`,
    );
  });

  test("missing: the run ends with 1", async () => {
    const zone = new Zone();
    expect(await report(zone)).toBe(1);
    expect(lines(zone)).toContain(
      `MISSING  CNAME ${www.name} is not in the zone. ${www.why}`,
    );
  });

  test("missing, with a record of another type at its name: the line says a person takes that one out first", async () => {
    const zone = new Zone();
    zone.add("A", www.name, UNLISTED, { proxied: true });
    expect(await report(zone)).toBe(1);
    expect(lines(zone)).toContain(
      `MISSING  CNAME ${www.name} is not in the zone. The zone holds another record at this name, and a CNAME can't be next to one. A person takes that record out first. ${www.why}`,
    );
    expect(lines(zone)).toContain(
      `EXTRA    a record of type A at ${www.name} is in the zone, and the file does not name it.`,
    );
    expect(zone.log()).not.toContain(UNLISTED);
  });

  test("an apply makes a missing one with one call, with Cloudflare in front", async () => {
    const zone = new Zone();
    expect(await applyFull(zone)).toBe(0);
    expect(zone.changes()).toEqual([`POST ${PATH}`]);
    expect(zone.sent).toEqual([
      {
        type: "CNAME",
        name: www.name,
        content: ZONE,
        proxied: true,
        ttl: 1,
        comment: "Kept by infra/zone/settings.json in the site's repo.",
      },
    ]);
    expect(lines(zone)).toContain(
      `CHANGED  CNAME ${www.name} was not in the zone. It is now.`,
    );
  });

  test.each<[string, string, boolean]>([
    ["one with Cloudflare not in front", ZONE, false],
    ["one that points somewhere else", "elsewhere.example", true],
  ])(
    "an apply changes %s where it is, with one call",
    async (_, content, proxied) => {
      const zone = new Zone();
      const old = zone.add("CNAME", www.name, content, { proxied });
      expect(await applyFull(zone)).toBe(0);
      expect(zone.changes()).toEqual([`PATCH ${PATH}/${String(old.id)}`]);
      expect(zone.sent).toEqual([
        {
          type: "CNAME",
          name: www.name,
          content: ZONE,
          proxied: true,
          ttl: 1,
        },
      ]);
      expect(zone.find("CNAME", www.name)).toMatchObject([
        { content: ZONE, proxied: true },
      ]);
    },
  );

  test("an apply sends nothing while another record is at its name, and that record stays", async () => {
    const zone = new Zone();
    zone.add("A", www.name, UNLISTED, { proxied: true });
    expect(await applyFull(zone)).toBe(1);
    expect(zone.changes()).toEqual([]);
    expect(zone.find("A", www.name)).toHaveLength(1);
  });

  test.each<[string, Live]>([
    ["with Cloudflare not in front", { proxied: false }],
    ["pointing somewhere else", { content: "elsewhere.example" }],
    ["of another type", { type: "A" }],
  ])("an answer to the change that is %s is not trusted", async (_, change) => {
    const zone = new Zone();
    zone.instead = (method, path) =>
      method === "POST" && path === PATH
        ? ok(
            zone.record("CNAME", www.name, ZONE, {
              proxied: true,
              ...change,
            }),
          )
        : undefined;
    expect(await applyFull(zone)).toBe(1);
    expect(lines(zone)).toContain(
      `MISSING  CNAME ${www.name} is not in the zone. It was not made. Cloudflare answered with the status 200.`,
    );
  });

  test("a text record of the file's is still sent with no word on Cloudflare in front", async () => {
    const zone = fullZone();
    zone.drop("TXT", dmarc.name);
    expect(await applyFull(zone)).toBe(0);
    expect(zone.sent).toEqual([
      {
        type: "TXT",
        name: dmarc.name,
        content: `"${dmarc.content}"`,
        ttl: 1,
        comment: "Kept by infra/zone/settings.json in the site's repo.",
      },
    ]);
  });
});

describe("a name the file says holds no record", () => {
  test("with no record there: a line says so, and the run ends with 0", async () => {
    const zone = fullZone();
    expect(await report(zone)).toBe(0);
    expect(lines(zone)).toContain(
      `ok       no record is at ${star.name}, as the file says`,
    );
  });

  test("with a record there: it is one too many, its name and type are printed, and what it holds is not", async () => {
    const zone = fullZone();
    zone.add("A", star.name, UNLISTED, { proxied: true });
    expect(await report(zone)).toBe(1);
    expect(lines(zone)).toContain(
      `EXTRA    a record of type A at ${star.name} is in the zone, and the file says no record belongs at this name. ${star.why}`,
    );
    // Said once, and not again as a record the file does not name.
    expect(lines(zone).filter((line) => line.startsWith("EXTRA"))).toHaveLength(
      1,
    );
    expect(zone.log()).not.toContain(UNLISTED);
    expect(zone.said.at(-1)).toBe(
      "All 1 settings are as the file says. 1 thing about the DNS records differs from the file. This tool never takes a record out. A person does that, or writes the record into the file.",
    );
  });

  test("two records there: each is one too many", async () => {
    const zone = fullZone();
    zone.add("A", star.name, UNLISTED, { proxied: true });
    zone.add("AAAA", star.name, UNLISTED, { proxied: true });
    expect(await report(zone)).toBe(1);
    expect(lines(zone).filter((line) => line.startsWith("EXTRA"))).toHaveLength(
      2,
    );
  });

  test("a record there whose type is no plain word: its type is not printed", async () => {
    const zone = fullZone();
    zone.add("TXT; see quiet.example", star.name, UNLISTED);
    expect(await report(zone)).toBe(1);
    expect(lines(zone)).toContain(
      `EXTRA    a record at ${star.name} is in the zone, and the file says no record belongs at this name. ${star.why}`,
    );
    expect(zone.log()).not.toContain("quiet");
  });

  test("an apply never takes it out", async () => {
    const zone = fullZone();
    zone.add("A", star.name, UNLISTED, { proxied: true });
    expect(await applyFull(zone)).toBe(1);
    expect(zone.changes()).toEqual([]);
    expect(zone.find("A", star.name)).toHaveLength(1);
  });

  test("a record at a name under the wildcard is not at the wildcard, and its name is not printed", async () => {
    const zone = fullZone();
    zone.add("A", HIDDEN_NAME, UNLISTED, { proxied: true });
    expect(await report(zone)).toBe(1);
    expect(lines(zone)).toContain(
      `ok       no record is at ${star.name}, as the file says`,
    );
    expect(zone.log()).not.toContain("quiet");
  });

  test("the live zone as it was found: three imported records, and what the file says of each", async () => {
    const zone = new Zone();
    zone.drop("AAAA", ZONE);
    for (const name of [ZONE, www.name, star.name]) {
      zone.add("A", name, UNLISTED, { proxied: true });
    }
    expect(await report(zone)).toBe(1);
    expect(lines(zone)).toEqual(
      expect.arrayContaining([
        // The tool can't tell the imported record from the Worker's.
        `ok       A or AAAA ${ZONE} is there. Cloudflare keeps it.`,
        `MISSING  CNAME ${www.name} is not in the zone. The zone holds another record at this name, and a CNAME can't be next to one. A person takes that record out first. ${www.why}`,
        `EXTRA    a record of type A at ${www.name} is in the zone, and the file does not name it.`,
        `EXTRA    a record of type A at ${star.name} is in the zone, and the file says no record belongs at this name. ${star.why}`,
      ]),
    );
    expect(zone.log()).not.toContain(UNLISTED);
  });
});

describe("the DNS section of the file, with a CNAME and names that hold no record", () => {
  const file = (section: unknown) =>
    JSON.stringify({ zone: ZONE, settings: wanted.settings, dns: section });
  const cname = (change: Record<string, unknown>) => ({
    records: [dmarc, { ...www, ...change }],
  });
  const none = (list: unknown) => ({ records: [dmarc], absent: list });

  test("is read whole", () => {
    const read = readWanted(file(full));
    expect(read.ok && read.wanted.dns).toEqual(full);
  });

  test.each([
    ["the wildcard of the zone", `*.${ZONE}`],
    ["the wildcard of a name under it", `*.a.${ZONE}`],
    ["a plain name", `old.${ZONE}`],
  ])("takes %s as a name that holds no record", (_, name) => {
    expect(readWanted(file(none([{ name, why: "x" }]))).ok).toBe(true);
  });

  test.each<[string, unknown]>([
    [
      "a CNAME with no word on Cloudflare in front",
      cname({ proxied: undefined }),
    ],
    ["a CNAME with Cloudflare not in front", cname({ proxied: false })],
    ["a CNAME whose proxy setting is no yes or no", cname({ proxied: "yes" })],
    [
      "a CNAME that points outside the zone",
      cname({ content: "elsewhere.example" }),
    ],
    [
      "a CNAME that points at a name that only ends like the zone",
      cname({ content: `x${ZONE}` }),
    ],
    ["a CNAME that points at a wildcard", cname({ content: `*.${ZONE}` })],
    [
      "a CNAME that points at a name with a capital",
      cname({ content: ZONE.toUpperCase() }),
    ],
    [
      "a CNAME that points at a name with a dot at its end",
      cname({ content: `${ZONE}.` }),
    ],
    ["a CNAME that points at itself", cname({ content: www.name })],
    ["a CNAME that points at nothing", cname({ content: "" })],
    [
      "a CNAME at the bare domain",
      cname({ name: ZONE, content: `www.${ZONE}` }),
    ],
    ["a CNAME at a wildcard", cname({ name: `*.${ZONE}` })],
    [
      "a text record that says Cloudflare is in front",
      { records: [{ ...dmarc, proxied: true }] },
    ],
    [
      "a CNAME next to another record of its own",
      { records: [{ ...dmarc, name: www.name }, www] },
    ],
    [
      "a CNAME at a name Cloudflare keeps a record at",
      {
        records: [{ ...www, name: mailKey.name }],
        cloudflare_keeps: [mailKey],
      },
    ],
    ["an empty list of names that hold no record", none([])],
    ["a list of names that is no list", none({ name: star.name, why: "x" })],
    [
      "a name that holds no record, with no reason",
      none([{ name: star.name, why: " " }]),
    ],
    [
      "a name that holds no record, with a part this tool does not know",
      none([{ ...star, type: "A" }]),
    ],
    [
      "a name that holds no record, outside the zone",
      none([{ name: "*.elsewhere.example", why: "x" }]),
    ],
    [
      "a name that holds no record, with a star inside it",
      none([{ name: `a.*.${ZONE}`, why: "x" }]),
    ],
    [
      "a name that holds no record, with two stars",
      none([{ name: `*.*.${ZONE}`, why: "x" }]),
    ],
    [
      "a name that holds no record, with a star and a letter",
      none([{ name: `*a.${ZONE}`, why: "x" }]),
    ],
    ["a name that holds no record, twice", none([star, star])],
    [
      "a name that holds no record, and a record of its own",
      none([{ name: dmarc.name, why: "x" }]),
    ],
    [
      "a name that holds no record, and a record Cloudflare keeps",
      { ...full, absent: [{ name: ZONE, why: "x" }] },
    ],
  ])("is refused with %s", (_, section) => {
    expect(readWanted(file(section)).ok).toBe(false);
  });
});

describe("the real file, for the records the registrar's import left", () => {
  const root = join(import.meta.dirname, "..");
  const read = readWanted(
    readFileSync(join(root, "infra", "zone", "settings.json"), "utf8"),
  );
  const real = read.ok ? read.wanted : undefined;
  const zone = real?.zone ?? "";

  test("www is a record of its own: a CNAME to the bare domain, with Cloudflare in front", () => {
    expect(
      real?.dns?.records.find((one) => one.name === `www.${zone}`),
    ).toMatchObject({ type: "CNAME", content: zone, proxied: true });
  });

  test("the wildcard is a name that holds no record", () => {
    expect(real?.dns?.absent?.map((one) => one.name)).toEqual([`*.${zone}`]);
  });
});
