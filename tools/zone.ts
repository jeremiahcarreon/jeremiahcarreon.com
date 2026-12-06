// Holds the zone's settings at Cloudflare against the file that says what
// they should be, and changes them when asked.
//
// Cloudflare turns on features for a zone that can change what a visitor
// gets: a script added to a page, an address rewritten, a header that
// names another host. infra/zone/settings.json says what each such
// setting has to be. A report reads and compares. An apply also changes
// what differs.
//
// Most settings are one address each. Some are kept in a group: one
// address that answers with all of the group's settings at once. The
// file can name settings of the groups listed below, and of no other.
//
// This file holds the rules and no more. zone-command.ts hands it a way
// to call Cloudflare's API.
//
// The job's log is public. Of an answer, only a setting's own value is
// printed, and the status, code, and words of a refusal. Those words go
// through hideAddresses first.

import {
  holds,
  isRecord,
  isValue,
  partOf,
  refusal,
  resultOf,
  sameKeys,
  show,
  type Answer,
  type Call,
  type Value,
} from "./zone-answers.ts";
import { checkRecords, readDns, type Dns } from "./zone-dns.ts";
import { checkMail, readMail, type Mail } from "./zone-mail.ts";
import { checkPhases, readPhases, type Phase } from "./zone-rules.ts";

// The tests, and the command, take these from here.
export { holds, type Answer, type Call, type Value };

export interface Setting {
  /** Cloudflare's name for the setting. */
  id: string;
  /** What it should be. */
  value: Value;
  /** One sentence on why. */
  why: string;
}

/** Settings that Cloudflare keeps together, behind one address. */
export interface Group {
  /** Cloudflare's name for the group: the end of its address. */
  name: string;
  settings: Setting[];
}

export interface Wanted {
  /** The domain, such as jeremiahcarreon.com. */
  zone: string;
  settings: Setting[];
  groups?: Group[];
  rules?: Phase[];
  dns?: Dns;
  mail?: Mail;
}

export type Read = { ok: true; wanted: Wanted } | { ok: false; why: string };

export interface ZoneInput {
  wanted: Wanted;
  /** "report" only reads. "apply" also changes what differs. */
  mode: "report" | "apply";
  call: Call;
  /** Waits this many milliseconds between tries. */
  wait: (milliseconds: number) => Promise<void>;
  /** Prints one line. */
  say: (line: string) => void;
  /** Where the site's mail goes: a secret of the job. */
  mailTo?: string | undefined;
}

// A setting's name goes into an address, so it is held to plain
// characters.
const SETTING_ID = /^[a-z0-9_]+$/;
const DOMAIN =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

// The groups this tool knows. A group's name is the end of its address,
// so the file can't point a change at any other address.
const GROUPS: Record<string, { whole: boolean } | undefined> = {
  // The bot settings. A change may name only the settings it changes.
  bot_management: { whole: false },
  // How Cloudflare cleans up an address before anything else sees it.
  // Its reference gives both of its settings as needed in a change.
  url_normalization: { whole: true },
};

// A read is tried three times, with these waits between the tries.
const WAITS = [2000, 4000];

/** A list of settings from the file, or nothing when it is not in shape. */
function readSettings(list: unknown): Setting[] | undefined {
  // An empty list is refused. The check can't pass on nothing.
  if (!Array.isArray(list) || list.length === 0) return undefined;
  const read: Setting[] = [];
  for (const one of list as unknown[]) {
    if (!isRecord(one) || !sameKeys(one, ["id", "value", "why"])) {
      return undefined;
    }
    const { id, value, why } = one;
    if (typeof id !== "string" || !SETTING_ID.test(id)) return undefined;
    if (!isValue(value)) return undefined;
    if (typeof why !== "string" || why.trim() === "") return undefined;
    if (read.some((earlier) => earlier.id === id)) return undefined;
    read.push({ id, value, why });
  }
  return read;
}

/** The groups from the file, or nothing when they are not in shape. */
function readGroups(list: unknown): Group[] | undefined {
  if (!Array.isArray(list) || list.length === 0) return undefined;
  const read: Group[] = [];
  for (const one of list as unknown[]) {
    if (!isRecord(one) || !sameKeys(one, ["name", "settings"])) {
      return undefined;
    }
    const { name } = one;
    if (typeof name !== "string" || !Object.hasOwn(GROUPS, name)) {
      return undefined;
    }
    const settings = readSettings(one.settings);
    if (settings === undefined) return undefined;
    if (read.some((earlier) => earlier.name === name)) return undefined;
    read.push({ name, settings });
  }
  return read;
}

/** Reads the file of wanted settings. Anything it does not know is refused. */
export function readWanted(text: string): Read {
  const refused: Read = {
    ok: false,
    why: "The file of zone settings is not in the shape this tool reads.",
  };

  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    return refused;
  }
  if (!isRecord(file)) return refused;
  // A file may leave the groups out, the rules, the DNS records, and the
  // mail. It may hold nothing else.
  const hasGroups = Object.hasOwn(file, "groups");
  const hasRules = Object.hasOwn(file, "rules");
  const hasDns = Object.hasOwn(file, "dns");
  const hasMail = Object.hasOwn(file, "mail");
  const keys = [
    "zone",
    "settings",
    ...(hasGroups ? ["groups"] : []),
    ...(hasRules ? ["rules"] : []),
    ...(hasDns ? ["dns"] : []),
    ...(hasMail ? ["mail"] : []),
  ];
  if (!sameKeys(file, keys)) return refused;

  const { zone } = file;
  if (typeof zone !== "string" || !DOMAIN.test(zone)) return refused;
  const settings = readSettings(file.settings);
  if (settings === undefined) return refused;
  const wanted: Wanted = { zone, settings };
  if (hasGroups) {
    const groups = readGroups(file.groups);
    if (groups === undefined) return refused;
    wanted.groups = groups;
  }
  if (hasRules) {
    const rules = readPhases(file.rules);
    if (rules === undefined) return refused;
    wanted.rules = rules;
  }
  if (hasDns) {
    const dns = readDns(file.dns, zone);
    if (dns === undefined) return refused;
    wanted.dns = dns;
  }
  if (hasMail) {
    const mail = readMail(file.mail, zone);
    if (mail === undefined) return refused;
    wanted.mail = mail;
  }
  return { ok: true, wanted };
}

const count = (n: number, total: number) =>
  `${String(n)} of ${String(total)} settings`;

/**
 * Holds the live zone against the file.
 *
 * It ends with 0 when every setting is as the file says. It ends with 1
 * when a setting differs, or could not be changed. It ends with 2 when it
 * could not check: the zone is another one, or a setting could not be
 * read.
 */
export async function checkZone(input: ZoneInput): Promise<number> {
  const { wanted, mode, call, say } = input;

  /** A read, tried again when Cloudflare gave no clear answer. */
  const read = async (path: string): Promise<Answer> => {
    for (let attempt = 0; ; attempt += 1) {
      const answer = await call("GET", path);
      const unclear =
        answer.status === 0 || answer.status === 429 || answer.status >= 500;
      const wait = WAITS[attempt];
      if (!unclear || wait === undefined) return answer;
      await input.wait(wait);
    }
  };

  // A wrong zone ID would read, and with apply change, some other zone.
  // So the zone's own name is held against the file first.
  const zone = await read("");
  const named = resultOf(zone);
  if (named === undefined || typeof named.name !== "string") {
    say(`Cloudflare did not say which zone this is. ${refusal(zone)}`);
    say("Nothing was read or changed.");
    return 2;
  }
  if (named.name !== wanted.zone) {
    // The other zone's name is not printed. It may be private.
    say(
      `The zone ID this job was given is not for ${wanted.zone}. Nothing was read or changed.`,
    );
    return 2;
  }
  say(`The zone is ${wanted.zone}.`);

  let differing = 0;
  let unread = 0;
  let changed = 0;

  for (const setting of wanted.settings) {
    const { id, value, why } = setting;
    const path = `/settings/${id}`;
    const answer = await read(path);
    const result = resultOf(answer);
    // An answer for another setting than the one asked for is not trusted.
    if (result === undefined || result.id !== id) {
      unread += 1;
      say(
        `UNKNOWN  ${id} could not be read. Cloudflare ${refusal(answer).replace(/^It /, "")}`,
      );
      continue;
    }

    if (holds(result.value, value)) {
      say(`ok       ${id} is ${show(value)}`);
      continue;
    }

    const live = show(partOf(result.value, value));
    const differs = `DIFFERS  ${id} is ${live}. It should be ${show(value)}.`;
    if (mode === "report") {
      differing += 1;
      say(`${differs} ${why}`);
      continue;
    }
    if (result.editable === false) {
      differing += 1;
      say(`${differs} Cloudflare does not let this plan change it.`);
      continue;
    }

    // A change is sent once. If it did not take, the next report says so.
    const sent = await call("PATCH", path, { value });
    const now = resultOf(sent);
    if (now !== undefined && now.id === id && holds(now.value, value)) {
      changed += 1;
      say(`CHANGED  ${id} was ${live}. It is now ${show(value)}.`);
    } else {
      differing += 1;
      say(
        `${differs} The change was not made. Cloudflare ${refusal(sent).replace(/^It /, "")}`,
      );
    }
  }

  for (const group of wanted.groups ?? []) {
    const path = `/${group.name}`;
    const answer = await read(path);
    const result = resultOf(answer);
    const size = group.settings.length;
    if (result === undefined) {
      unread += size;
      say(
        `UNKNOWN  ${group.name} and its ${String(size)} ${size === 1 ? "setting" : "settings"} could not be read. Cloudflare ${refusal(answer).replace(/^It /, "")}`,
      );
      continue;
    }

    // One line for each setting, in the file's order. A setting that
    // differs gets its line once it is known whether it was changed.
    const lines: string[] = [];
    const differ: { at: number; setting: Setting; live: string }[] = [];
    const differs = (one: { setting: Setting; live: string }) =>
      `DIFFERS  ${group.name}.${one.setting.id} is ${one.live}. It should be ${show(one.setting.value)}.`;
    let unreadHere = 0;
    for (const setting of group.settings) {
      const { id, value } = setting;
      const name = `${group.name}.${id}`;
      // A name that every object answers to is not a setting.
      if (!Object.hasOwn(result, id)) {
        unreadHere += 1;
        lines.push(
          `UNKNOWN  ${name} could not be read. Cloudflare's answer does not name it.`,
        );
      } else if (holds(result[id], value)) {
        lines.push(`ok       ${name} is ${show(value)}`);
      } else {
        // Of a live value, only the parts the file names are kept.
        const live = show(partOf(result[id], value));
        differ.push({ at: lines.length, setting, live });
        lines.push("");
      }
    }
    unread += unreadHere;

    const whole = GROUPS[group.name]?.whole === true;
    if (mode === "report") {
      for (const one of differ) {
        differing += 1;
        lines[one.at] = `${differs(one)} ${one.setting.why}`;
      }
    } else if (whole && unreadHere > 0) {
      for (const one of differ) {
        differing += 1;
        lines[one.at] =
          `${differs(one)} It was not changed, because Cloudflare takes this group only whole, and part of it could not be read.`;
      }
    } else if (differ.length > 0) {
      // One change for the group, sent once. It names the settings that
      // differ, or every setting of a group that is taken only whole.
      const send = whole ? group.settings : differ.map((one) => one.setting);
      const sent = await call(
        "PUT",
        path,
        Object.fromEntries(send.map((one) => [one.id, one.value])),
      );
      const now = resultOf(sent);
      for (const one of differ) {
        const { id, value } = one.setting;
        if (now !== undefined && holds(now[id], value)) {
          changed += 1;
          lines[one.at] =
            `CHANGED  ${group.name}.${id} was ${one.live}. It is now ${show(value)}.`;
        } else {
          differing += 1;
          lines[one.at] =
            `${differs(one)} The change was not made. Cloudflare ${refusal(sent).replace(/^It /, "")}`;
        }
      }
    }
    for (const line of lines) say(line);
  }

  const total =
    wanted.settings.length +
    (wanted.groups ?? []).reduce(
      (sum, group) => sum + group.settings.length,
      0,
    );
  const parts: string[] = [];
  if (changed > 0) {
    parts.push(
      `${String(changed)} ${changed === 1 ? "setting was" : "settings were"} changed.`,
    );
  }
  if (differing > 0) {
    parts.push(
      `${count(differing, total)} ${mode === "apply" ? "still " : ""}${differing === 1 ? "differs" : "differ"} from the file.`,
    );
  }
  if (unread > 0) {
    parts.push(
      `${count(unread, total)} could not be read, so the zone was not fully checked.`,
    );
  }
  if (differing === 0 && unread === 0) {
    parts.push(
      changed > 0
        ? `All ${String(total)} settings are now as the file says.`
        : `All ${String(total)} settings are as the file says.`,
    );
  }

  // The rules come last, and get sentences of their own.
  let rules = { total: 0, differing: 0, unread: 0, changed: 0 };
  if (wanted.rules !== undefined) {
    rules = await checkPhases({ phases: wanted.rules, mode, read, call, say });
    if (rules.changed > 0) {
      parts.push(
        `The rules of ${String(rules.changed)} ${rules.changed === 1 ? "phase" : "phases"} were changed.`,
      );
    }
    if (rules.differing > 0) {
      const one = rules.differing === 1;
      parts.push(
        `${String(rules.differing)} ${one ? "thing" : "things"} about the rules ${mode === "apply" ? "still " : ""}${one ? "differs" : "differ"} from the file.`,
      );
    }
    if (rules.unread > 0) {
      parts.push(
        `${String(rules.unread)} of ${String(rules.total)} rules could not be read, so the zone was not fully checked.`,
      );
    }
    if (rules.differing === 0 && rules.unread === 0) {
      parts.push(
        `All ${String(rules.total)} rules are ${rules.changed > 0 ? "now " : ""}as the file says.`,
      );
    }
  }
  // The DNS records come after the rules, with sentences of their own.
  let records = { total: 0, differing: 0, extra: 0, unread: false, changed: 0 };
  if (wanted.dns !== undefined) {
    records = await checkRecords({ dns: wanted.dns, mode, read, call, say });
    const { total, differing: off, changed: made } = records;
    if (records.unread) {
      parts.push(
        "The DNS records could not be read, so the zone was not fully checked.",
      );
    } else {
      if (made > 0) {
        parts.push(
          `${String(made)} DNS ${made === 1 ? "record was" : "records were"} made or changed.`,
        );
      }
      if (off > 0) {
        const one = off === 1;
        parts.push(
          `${String(off)} ${one ? "thing" : "things"} about the DNS records ${mode === "apply" ? "still " : ""}${one ? "differs" : "differ"} from the file.`,
        );
        if (records.extra > 0) {
          parts.push(
            "This tool never takes a record out. A person does that, or writes the record into the file.",
          );
        }
      } else {
        parts.push(
          `All ${String(total)} DNS records are ${made > 0 ? "now " : ""}as the file says, and the zone holds no other.`,
        );
      }
    }
  }
  // Mail comes last, with sentences of its own.
  let mail = { differing: 0, extra: 0, unread: false, changed: 0 };
  if (wanted.mail !== undefined) {
    mail = await checkMail({
      mail: wanted.mail,
      mode,
      mailTo: input.mailTo,
      read,
      call,
      say,
    });
    const { differing: off, changed: made } = mail;
    if (made > 0) {
      parts.push(
        `${String(made)} mail ${made === 1 ? "setting was" : "settings were"} changed.`,
      );
    }
    if (off > 0) {
      const one = off === 1;
      parts.push(
        `${String(off)} ${one ? "thing" : "things"} about mail forwarding ${mode === "apply" ? "still " : ""}${one ? "differs" : "differ"} from the file.`,
      );
      if (mail.extra > 0) {
        parts.push(
          "This tool never takes a mail rule out. A person does that, or writes it into the file.",
        );
      }
    }
    if (mail.unread) {
      parts.push(
        "Mail forwarding could not be fully checked, so the zone was not fully checked.",
      );
    } else if (off === 0) {
      parts.push(
        `Mail forwarding is ${made > 0 ? "now " : ""}as the file says.`,
      );
    }
  }
  say(parts.join(" "));

  if (unread > 0 || rules.unread > 0 || records.unread || mail.unread) {
    return 2;
  }
  const off = differing + rules.differing + records.differing + mail.differing;
  return off > 0 ? 1 : 0;
}
