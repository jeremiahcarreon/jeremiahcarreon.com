// Holds the zone's DNS records at Cloudflare against the file.
//
// The file names two kinds of records.
//
//   records           Records this tool keeps. It makes one that is
//                     missing, and changes one that holds something
//                     else. They are text records, and CNAME records to
//                     a name in the zone with Cloudflare in front.
//   cloudflare_keeps  Records Cloudflare makes and keeps, such as the
//                     site's own record and the ones its mail service
//                     adds and locks. This tool only looks whether they
//                     are there.
//   absent            Names that hold no record, such as the wildcard.
//
// The zone may hold those records and no other. A record made by hand in
// Cloudflare's dashboard shows up as a difference.
//
// This tool never takes a record out. A record that should not be there
// could also be one that somebody needs, and a wrong guess breaks mail.
//
// The job's log is public. What a live record holds is never printed.
// A live record's name is printed only when the file holds that name,
// and its type only when the type is a plain word.

import {
  isRecord,
  refusal,
  resultOf,
  sameKeys,
  type Answer,
  type Call,
} from "./zone-answers.ts";

/** A record the file keeps: this tool makes it, and changes it. */
export type OwnRecord =
  | {
      type: "TXT";
      /** The record's whole name, such as _dmarc.example.com. */
      name: string;
      /** What the record holds. */
      content: string;
      /** One or two sentences on why. */
      why: string;
    }
  | {
      type: "CNAME";
      name: string;
      /** The name in the zone it points at. */
      content: string;
      /** Cloudflare is always in front of it. */
      proxied: true;
      why: string;
    };

/** A name that holds no record. */
export interface Absent {
  /** The whole name. It may start with a star. */
  name: string;
  why: string;
}

/** A record Cloudflare keeps: this tool only looks whether it is there. */
export interface KeptRecord {
  /** The record's type. With two, either will do. */
  types: string[];
  name: string;
  /** What the record holds, when the file says. */
  content?: string;
  /** True when Cloudflare has to be in front of it. */
  proxied?: true;
  why: string;
}

export interface Dns {
  records: OwnRecord[];
  cloudflare_keeps?: KeptRecord[];
  absent?: Absent[];
}

// The types a kept record may have.
const KEPT_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT"];
// One part of a name: letters, digits, an underscore, and a dash inside.
const LABEL = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9])?$/;
// What a record of the file may hold: plain ASCII with no quote and no
// backslash, so it goes into quotes as it is. A text record holds up to
// 255 characters in one piece.
const CONTENT = /^[\x20\x21\x23-\x5b\x5d-\x7e]{1,255}$/;
// A type that may be printed.
const PLAIN_TYPE = /^[A-Z][A-Z0-9]{0,9}$/;
// A record's ID at Cloudflare. It goes into an address.
const RECORD_ID = /^[0-9a-f]{32}$/;
// Cloudflare's word for "automatic".
const AUTOMATIC = 1;
const COMMENT = "Kept by infra/zone/settings.json in the site's repo.";

/**
 * The text of a record, without the quotes Cloudflare may put around it.
 * A text record is one or more quoted pieces, and its text is the pieces
 * put together. Text that is not in that shape is taken as it is.
 */
export function textOf(content: string): string {
  if (!content.startsWith('"')) return content;
  const pieces: string[] = [];
  let at = 0;
  while (at < content.length) {
    if (content[at] !== '"') return content;
    at += 1;
    let piece = "";
    let closed = false;
    while (at < content.length) {
      const char = content[at] ?? "";
      if (char === "\\" && at + 1 < content.length) {
        piece += content[at + 1] ?? "";
        at += 2;
      } else if (char === '"') {
        closed = true;
        at += 1;
        break;
      } else {
        piece += char;
        at += 1;
      }
    }
    if (!closed) return content;
    pieces.push(piece);
    while (content[at] === " " || content[at] === "\t") at += 1;
  }
  return pieces.join("");
}

/** A name as the file writes it: small letters, and no dot at its end. */
const plainName = (name: string) => name.toLowerCase().replace(/\.$/, "");

/** What a live record holds, made plain for its type, to compare with the file. */
function plainContent(type: string, content: string): string {
  if (type === "TXT") return textOf(content);
  if (type === "MX" || type === "CNAME") return plainName(content);
  return content.toLowerCase();
}

/** True for the zone itself, or a name under it, in the file's form. */
function inZone(name: unknown, zone: string): name is string {
  if (typeof name !== "string") return false;
  if (name !== zone && !name.endsWith(`.${zone}`)) return false;
  return name.split(".").every((label) => LABEL.test(label));
}

function readOwn(one: unknown, zone: string): OwnRecord | undefined {
  if (!isRecord(one)) return undefined;
  const { name, content, why } = one;
  if (!inZone(name, zone)) return undefined;
  if (typeof why !== "string" || why.trim() === "") return undefined;
  // A text record, as it is.
  if (one.type === "TXT") {
    if (!sameKeys(one, ["type", "name", "content", "why"])) return undefined;
    if (typeof content !== "string" || !CONTENT.test(content)) {
      return undefined;
    }
    return { type: "TXT", name, content, why };
  }
  // A CNAME points at another name in the zone, with Cloudflare in
  // front. It can't be at the bare domain, which the Worker holds.
  if (one.type === "CNAME") {
    if (!sameKeys(one, ["type", "name", "content", "proxied", "why"])) {
      return undefined;
    }
    if (one.proxied !== true || name === zone) return undefined;
    if (!inZone(content, zone) || content === name) return undefined;
    return { type: "CNAME", name, content, proxied: true, why };
  }
  return undefined;
}

function readAbsent(one: unknown, zone: string): Absent | undefined {
  if (!isRecord(one) || !sameKeys(one, ["name", "why"])) return undefined;
  const { name, why } = one;
  if (typeof name !== "string") return undefined;
  // A star may only be the whole first part of the name.
  const rest = name.startsWith("*.") ? name.slice(2) : name;
  if (!inZone(rest, zone)) return undefined;
  if (typeof why !== "string" || why.trim() === "") return undefined;
  return { name, why };
}

function readKept(one: unknown, zone: string): KeptRecord | undefined {
  if (!isRecord(one)) return undefined;
  const keys = [
    "types",
    "name",
    "why",
    ...(Object.hasOwn(one, "content") ? ["content"] : []),
    ...(Object.hasOwn(one, "proxied") ? ["proxied"] : []),
  ];
  if (!sameKeys(one, keys)) return undefined;
  const { types, name, content, proxied, why } = one;
  if (!Array.isArray(types) || types.length === 0) return undefined;
  const typeList: string[] = [];
  for (const type of types as unknown[]) {
    if (typeof type !== "string" || !KEPT_TYPES.includes(type)) {
      return undefined;
    }
    if (typeList.includes(type)) return undefined;
    typeList.push(type);
  }
  if (!inZone(name, zone)) return undefined;
  if (typeof why !== "string" || why.trim() === "") return undefined;
  const kept: KeptRecord = { types: typeList, name, why };
  if (Object.hasOwn(one, "content")) {
    if (typeof content !== "string" || !CONTENT.test(content)) {
      return undefined;
    }
    kept.content = content;
  }
  // The file can say Cloudflare has to be in front. It can't say the
  // opposite: nothing here needs that.
  if (Object.hasOwn(one, "proxied")) {
    if (proxied !== true) return undefined;
    kept.proxied = true;
  }
  return kept;
}

/** True when two records of the file could match one live record. */
function overlap(
  a: { types: string[]; name: string; content?: string },
  b: { types: string[]; name: string; content?: string },
): boolean {
  if (a.name !== b.name) return false;
  const shared = a.types.filter((type) => b.types.includes(type));
  if (shared.length === 0) return false;
  if (a.content === undefined || b.content === undefined) return true;
  return shared.some(
    (type) =>
      plainContent(type, a.content ?? "") ===
      plainContent(type, b.content ?? ""),
  );
}

/** The DNS section of the file, or nothing when it is not in shape. */
export function readDns(section: unknown, zone: string): Dns | undefined {
  if (!isRecord(section)) return undefined;
  const hasKept = Object.hasOwn(section, "cloudflare_keeps");
  const hasAbsent = Object.hasOwn(section, "absent");
  if (
    !sameKeys(section, [
      "records",
      ...(hasKept ? ["cloudflare_keeps"] : []),
      ...(hasAbsent ? ["absent"] : []),
    ])
  ) {
    return undefined;
  }
  // An empty list is refused. The check can't pass on nothing.
  const { records } = section;
  if (!Array.isArray(records) || records.length === 0) return undefined;
  const own: OwnRecord[] = [];
  for (const one of records as unknown[]) {
    const record = readOwn(one, zone);
    if (record === undefined) return undefined;
    // Two records of its own at one name: the tool could not tell which
    // live record is which.
    if (own.some((earlier) => earlier.name === record.name)) return undefined;
    own.push(record);
  }
  const dns: Dns = { records: own };
  if (hasKept) {
    const list = section.cloudflare_keeps;
    if (!Array.isArray(list) || list.length === 0) return undefined;
    const kept: KeptRecord[] = [];
    for (const one of list as unknown[]) {
      const record = readKept(one, zone);
      if (record === undefined) return undefined;
      const clash = [
        ...kept,
        ...own.map((mine) => ({ types: [mine.type], name: mine.name })),
      ].some((other) => overlap(record, other));
      if (clash) return undefined;
      kept.push(record);
    }
    dns.cloudflare_keeps = kept;
  }
  // A CNAME shares its name with no other record.
  const all = [...own, ...(dns.cloudflare_keeps ?? [])];
  for (const mine of own) {
    if (mine.type !== "CNAME") continue;
    if (all.filter((one) => one.name === mine.name).length > 1) {
      return undefined;
    }
  }
  if (hasAbsent) {
    const list = section.absent;
    if (!Array.isArray(list) || list.length === 0) return undefined;
    const absent: Absent[] = [];
    for (const one of list as unknown[]) {
      const name = readAbsent(one, zone);
      if (name === undefined) return undefined;
      const taken = [...all, ...absent].some(
        (other) => other.name === name.name,
      );
      if (taken) return undefined;
      absent.push(name);
    }
    dns.absent = absent;
  }
  return dns;
}

/** One live record, as far as this tool reads it. */
interface Live {
  id: string;
  type: string;
  /** In the file's form. */
  name: string;
  content: string;
  proxied: boolean;
}

type List = { ok: true; records: Live[] } | { ok: false; line: string };

/** The zone's whole list of records, or why it could not be read whole. */
function listOf(answer: Answer): List {
  const unread = (why: string): List => ({
    ok: false,
    line: `UNKNOWN  the DNS records could not be read. ${why}`,
  });
  const shape = unread(
    "Cloudflare's answer is not in the shape this tool reads.",
  );
  if (answer.status !== 200 || !isRecord(answer.body)) {
    return unread(`Cloudflare ${refusal(answer).replace(/^It /, "")}`);
  }
  const { success, result, result_info: info } = answer.body;
  if (success !== true) {
    return unread(`Cloudflare ${refusal(answer).replace(/^It /, "")}`);
  }
  if (!Array.isArray(result) || !isRecord(info)) return shape;
  const total = info.total_count;
  if (typeof total !== "number" || !Number.isInteger(total)) return shape;
  // One answer holds one page. A record on a later page would go unseen.
  if (total > result.length) {
    return {
      ok: false,
      line: `UNKNOWN  the DNS records could not be read whole. Cloudflare's answer holds ${String(result.length)} of ${String(total)} records, and this tool reads one answer.`,
    };
  }
  if (total < result.length) return shape;
  const records: Live[] = [];
  for (const one of result as unknown[]) {
    if (!isRecord(one)) return shape;
    const { id, type, name, content } = one;
    if (typeof id !== "string" || !RECORD_ID.test(id)) return shape;
    if (typeof type !== "string" || type === "") return shape;
    if (typeof name !== "string" || name === "") return shape;
    if (typeof content !== "string") return shape;
    records.push({
      id,
      type,
      name: plainName(name),
      content,
      proxied: one.proxied === true,
    });
  }
  return { ok: true, records };
}

export interface DnsInput {
  dns: Dns;
  /** "report" only reads. "apply" also makes and changes the file's own records. */
  mode: "report" | "apply";
  /** A read, tried again when Cloudflare gave no clear answer. */
  read: (path: string) => Promise<Answer>;
  call: Call;
  say: (line: string) => void;
}

export interface DnsFound {
  /** How many records the file names. */
  total: number;
  /** How many things about the records differ from the file. */
  differing: number;
  /** How many of those are records the file does not name. */
  extra: number;
  /** True when the list of records could not be read whole. */
  unread: boolean;
  /** How many records were made or changed. */
  changed: number;
}

const PATH = "/dns_records";

/** What a record of the file is sent as. Cloudflare's reference asks for text in quotes. */
const fields = (record: OwnRecord) =>
  record.type === "TXT"
    ? {
        type: record.type,
        name: record.name,
        content: `"${record.content}"`,
        ttl: AUTOMATIC,
      }
    : {
        type: record.type,
        name: record.name,
        content: record.content,
        proxied: true,
        ttl: AUTOMATIC,
      };

/** True when a live record of the file's type holds what the file says. */
const holdsOwn = (
  record: OwnRecord,
  live: { content: string; proxied: boolean },
) =>
  plainContent(record.type, live.content) === record.content &&
  (record.type === "TXT" || live.proxied);

/** True when an answer to a change is about this record, and holds what the file says. */
function made(answer: Answer, record: OwnRecord, id?: string): boolean {
  const result = resultOf(answer);
  if (result === undefined) return false;
  if (id !== undefined && result.id !== id) return false;
  return (
    result.type === record.type &&
    typeof result.name === "string" &&
    plainName(result.name) === record.name &&
    typeof result.content === "string" &&
    holdsOwn(record, {
      content: result.content,
      proxied: result.proxied === true,
    })
  );
}

/** Holds the zone's live records against the file's, and makes or changes the file's own when asked. */
export async function checkRecords(input: DnsInput): Promise<DnsFound> {
  const { dns, mode, call, say } = input;
  const kept = dns.cloudflare_keeps ?? [];
  const found: DnsFound = {
    total: dns.records.length + kept.length,
    differing: 0,
    extra: 0,
    unread: false,
    changed: 0,
  };

  const list = listOf(await input.read(PATH));
  if (!list.ok) {
    found.unread = true;
    say(list.line);
    return found;
  }
  const live = list.records;
  // The live records that the file accounts for. The rest are extra.
  const named = new Set<Live>();

  for (const record of dns.records) {
    const { type, name, content, why } = record;
    const label = `${type} ${name}`;
    const here = live.filter((one) => one.type === type && one.name === name);
    const holding = here.find((one) => holdsOwn(record, one));
    if (holding !== undefined) {
      // The others at this name are extra, and said so below.
      named.add(holding);
      say(`ok       ${label} holds what the file says`);
      continue;
    }
    for (const one of here) named.add(one);

    if (here.length > 1) {
      found.differing += 1;
      say(
        `DIFFERS  ${label}: the zone holds ${String(here.length)} records of this type at this name, and none holds what the file says. This tool does not choose between them. ${why}`,
      );
      continue;
    }

    const [old] = here;
    // A CNAME can't be made next to another record at its name. That
    // record is one too many, and said so below.
    const blocked =
      type === "CNAME" &&
      old === undefined &&
      live.some((one) => one.name === name);
    if (blocked) {
      found.differing += 1;
      say(
        `MISSING  ${label} is not in the zone. The zone holds another record at this name, and a CNAME can't be next to one. A person takes that record out first. ${why}`,
      );
      continue;
    }
    const unproxied =
      old !== undefined &&
      plainContent(type, old.content) === content &&
      !old.proxied;
    const differs = unproxied
      ? `DIFFERS  ${label} is in the zone, but Cloudflare is not in front of it as the file says.`
      : `DIFFERS  ${label} does not hold what the file says.`;
    if (mode === "report") {
      found.differing += 1;
      say(
        old === undefined
          ? `MISSING  ${label} is not in the zone. ${why}`
          : `${differs} ${why}`,
      );
      continue;
    }

    // A change is sent once. If it did not take, the next report says so.
    if (old === undefined) {
      const sent = await call("POST", PATH, {
        ...fields(record),
        comment: COMMENT,
      });
      if (made(sent, record)) {
        found.changed += 1;
        say(`CHANGED  ${label} was not in the zone. It is now.`);
      } else {
        found.differing += 1;
        say(
          `MISSING  ${label} is not in the zone. It was not made. Cloudflare ${refusal(sent).replace(/^It /, "")}`,
        );
      }
      continue;
    }
    const sent = await call("PATCH", `${PATH}/${old.id}`, fields(record));
    if (made(sent, record, old.id)) {
      found.changed += 1;
      say(`CHANGED  ${label} now holds what the file says.`);
    } else {
      found.differing += 1;
      say(
        `${differs} It was not changed. Cloudflare ${refusal(sent).replace(/^It /, "")}`,
      );
    }
  }

  for (const record of kept) {
    const { types, name, content, why } = record;
    const label = `${types.join(" or ")} ${name}${content === undefined ? "" : ` (${content})`}`;
    const here = live.filter(
      (one) =>
        types.includes(one.type) &&
        one.name === name &&
        (content === undefined ||
          plainContent(one.type, one.content) ===
            plainContent(one.type, content)),
    );
    for (const one of here) named.add(one);
    if (here.length === 0) {
      found.differing += 1;
      say(
        `MISSING  ${label} is not in the zone. Cloudflare makes it, and this tool does not. ${why}`,
      );
    } else if (record.proxied === true && here.some((one) => !one.proxied)) {
      found.differing += 1;
      say(
        `DIFFERS  ${label} is in the zone, but Cloudflare is not in front of it as the file says. ${why}`,
      );
    } else {
      say(`ok       ${label} is there. Cloudflare keeps it.`);
    }
  }

  // A name the file says holds no record. What is there is one too many.
  for (const { name, why } of dns.absent ?? []) {
    const here = live.filter((one) => one.name === name);
    if (here.length === 0) {
      say(`ok       no record is at ${name}, as the file says`);
      continue;
    }
    for (const one of here) {
      named.add(one);
      found.differing += 1;
      found.extra += 1;
      const kind = PLAIN_TYPE.test(one.type)
        ? `a record of type ${one.type}`
        : "a record";
      say(
        `EXTRA    ${kind} at ${name} is in the zone, and the file says no record belongs at this name. ${why}`,
      );
    }
  }

  // The names the file holds may be printed. No other name is.
  const names = new Set([...dns.records, ...kept].map((one) => one.name));
  for (const one of live) {
    if (named.has(one)) continue;
    found.differing += 1;
    found.extra += 1;
    if (!PLAIN_TYPE.test(one.type)) {
      say(
        "EXTRA    a record is in the zone, and the file does not name it. Its type and its name are not printed here.",
      );
    } else if (names.has(one.name)) {
      say(
        `EXTRA    a record of type ${one.type} at ${one.name} is in the zone, and the file does not name it.`,
      );
    } else {
      say(
        `EXTRA    a record of type ${one.type} is in the zone, and the file does not name it. Its name is not printed here.`,
      );
    }
  }
  return found;
}
