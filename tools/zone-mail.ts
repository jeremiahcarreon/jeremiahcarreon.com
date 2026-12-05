// Holds the zone's mail forwarding at Cloudflare against the file.
//
// Mail for the site's one public address goes on to the owner's own
// inbox, through Cloudflare's Email Routing. The file names the public
// address. Where its mail goes is a secret of the job, MAIL_FORWARD_TO.
// It is never in the repo.
//
// Three things are held:
//
//   Email Routing   on, and ready. An apply turns it on, which also adds
//                   and locks its DNS records.
//   The rule        one rule sends mail for the public address to the
//                   address in the secret, and only there.
//   The catch-all   off. So mail to any other address is refused, and
//                   its sender is told.
//
// A rule the file does not name is a difference. This tool never takes
// one out.
//
// The job's log is public, and Cloudflare's answers hold addresses in
// plain text, in a rule's actions and in its name. So nothing from an
// answer about a rule is ever printed: not its name, not what it
// matches, and not where it sends. The secret is never printed either.

import {
  isRecord,
  refusal,
  resultOf,
  sameKeys,
  type Answer,
  type Call,
} from "./zone-answers.ts";

export interface Mail {
  /** The site's one public address, such as me@example.com. */
  address: string;
  why: string;
}

const ROUTING = "/email/routing";
const RULES = "/email/routing/rules";
const CATCH_ALL = "/email/routing/rules/catch_all";

// The name before the at sign of the public address: plain characters.
const LOCAL = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/;
// An address to send mail to, in a plain shape: no space, no comma, no
// second address. The log's mask for addresses covers this shape whole.
// It would cut an address with an equals sign or a quote in two, and
// leave a part of it in the log.
const ADDRESS =
  /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
const RULE_ID = /^[0-9a-f]{32}$/;
// What Cloudflare says about Email Routing, in its reference.
const STATES = [
  "ready",
  "unconfigured",
  "misconfigured",
  "misconfigured/locked",
  "unlocked",
];

/** The mail section of the file, or nothing when it is not in shape. */
export function readMail(section: unknown, zone: string): Mail | undefined {
  if (!isRecord(section) || !sameKeys(section, ["address", "why"])) {
    return undefined;
  }
  const { address, why } = section;
  if (typeof address !== "string") return undefined;
  const at = address.lastIndexOf("@");
  if (at < 1 || address.slice(at + 1) !== zone) return undefined;
  if (!LOCAL.test(address.slice(0, at))) return undefined;
  if (typeof why !== "string" || why.trim() === "") return undefined;
  return { address, why };
}

export interface MailInput {
  mail: Mail;
  /** "report" only reads. "apply" also changes what differs. */
  mode: "report" | "apply";
  /** Where the mail goes: a secret of the job. */
  mailTo: string | undefined;
  /** A read, tried again when Cloudflare gave no clear answer. */
  read: (path: string) => Promise<Answer>;
  call: Call;
  say: (line: string) => void;
}

export interface MailFound {
  /** How many things about mail differ from the file. */
  differing: number;
  /** How many of those are rules the file does not name. */
  extra: number;
  /** True when something could not be read or checked. */
  unread: boolean;
  /** How many things were changed. */
  changed: number;
}

const same = (a: unknown, b: string) =>
  typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/** True when a rule matches the public address, and nothing else. */
function forAddress(rule: Record<string, unknown>, address: string): boolean {
  const { matchers } = rule;
  if (!Array.isArray(matchers) || matchers.length !== 1) return false;
  const [one] = matchers as unknown[];
  return (
    isRecord(one) &&
    one.type === "literal" &&
    one.field === "to" &&
    same(one.value, address)
  );
}

/** True for the catch-all rule, which Cloudflare may list among the rules. */
function catchAll(rule: Record<string, unknown>): boolean {
  const { matchers } = rule;
  return (
    Array.isArray(matchers) &&
    (matchers as unknown[]).some((one) => isRecord(one) && one.type === "all")
  );
}

/** True when a rule sends its mail to this one address, and nowhere else. */
function sendsTo(rule: Record<string, unknown>, to: string): boolean {
  const { actions } = rule;
  if (!Array.isArray(actions) || actions.length !== 1) return false;
  const [one] = actions as unknown[];
  if (!isRecord(one) || one.type !== "forward") return false;
  const { value } = one;
  return Array.isArray(value) && value.length === 1 && same(value[0], to);
}

type Rules =
  { ok: true; rules: Record<string, unknown>[] } | { ok: false; line: string };

/** The zone's whole list of mail rules, or why it could not be read whole. */
function rulesOf(answer: Answer): Rules {
  const unread = (why: string): Rules => ({
    ok: false,
    line: `UNKNOWN  the mail rules could not be read. ${why}`,
  });
  const shape = unread(
    "Cloudflare's answer is not in the shape this tool reads.",
  );
  if (
    answer.status !== 200 ||
    !isRecord(answer.body) ||
    answer.body.success !== true
  ) {
    return unread(`Cloudflare ${refusal(answer).replace(/^It /, "")}`);
  }
  const { result, result_info: info } = answer.body;
  if (!Array.isArray(result) || !isRecord(info)) return shape;
  const total = info.total_count;
  if (typeof total !== "number" || !Number.isInteger(total)) return shape;
  // One answer holds one page. A rule on a later page would go unseen.
  if (total > result.length) {
    return {
      ok: false,
      line: `UNKNOWN  the mail rules could not be read whole. Cloudflare's answer holds ${String(result.length)} of ${String(total)} rules, and this tool reads one answer.`,
    };
  }
  if (total < result.length) return shape;
  const rules: Record<string, unknown>[] = [];
  for (const one of result as unknown[]) {
    if (!isRecord(one)) return shape;
    if (typeof one.id !== "string" || !RULE_ID.test(one.id)) return shape;
    if (!Array.isArray(one.matchers) || !Array.isArray(one.actions)) {
      return shape;
    }
    rules.push(one);
  }
  return { ok: true, rules };
}

/** Holds Email Routing, the rule, and the catch-all against the file, and sets them when asked. */
export async function checkMail(input: MailInput): Promise<MailFound> {
  const { mail, mode, read, call, say } = input;
  const { address, why } = mail;
  const found: MailFound = {
    differing: 0,
    extra: 0,
    unread: false,
    changed: 0,
  };
  const cloudflare = (answer: Answer) =>
    `Cloudflare ${refusal(answer).replace(/^It /, "")}`;

  // Email Routing itself.
  const status = await read(ROUTING);
  const routing = resultOf(status);
  if (routing === undefined) {
    found.unread = true;
    say(`UNKNOWN  Email Routing could not be read. ${cloudflare(status)}`);
    // Without it, the rule and the catch-all can't be judged.
    return found;
  }
  if (routing.enabled === true && routing.status === "ready") {
    say("ok       Email Routing is on, and ready");
  } else {
    const state =
      routing.enabled !== true
        ? "off"
        : typeof routing.status === "string" && STATES.includes(routing.status)
          ? routing.status
          : "in a state this tool does not know";
    if (mode === "report") {
      found.differing += 1;
      say(`DIFFERS  Email Routing is ${state}. It should be on, and ready.`);
    } else {
      const sent = await call("POST", `${ROUTING}/enable`);
      if (resultOf(sent)?.enabled === true) {
        found.changed += 1;
        say(`CHANGED  Email Routing was ${state}. It is on now.`);
      } else {
        found.differing += 1;
        say(
          `DIFFERS  Email Routing is ${state}. It was not turned on. ${cloudflare(sent)}`,
        );
      }
    }
  }

  // The rule for the public address.
  const to = input.mailTo ?? "";
  const notChecked = `UNKNOWN  the rule for ${address} was not checked.`;
  if (to === "") {
    found.unread = true;
    say(
      `${notChecked} This job holds no forwarding address. Add MAIL_FORWARD_TO as a secret of its environment.`,
    );
  } else if (to.length > 254 || !ADDRESS.test(to)) {
    found.unread = true;
    say(
      `${notChecked} The forwarding address this job holds is not in the form of one.`,
    );
  } else if (same(to, address)) {
    found.unread = true;
    say(
      `${notChecked} The forwarding address this job holds is the site's own address.`,
    );
  } else {
    const list = rulesOf(await read(RULES));
    if (!list.ok) {
      found.unread = true;
      say(list.line);
    } else {
      const rules = list.rules.filter((rule) => !catchAll(rule));
      const ours = rules.filter((rule) => forAddress(rule, address));
      const body = {
        name: `Forward mail for ${address}`,
        enabled: true,
        priority: 0,
        matchers: [{ type: "literal", field: "to", value: address }],
        actions: [{ type: "forward", value: [to] }],
      };
      // The answer is trusted only when it is this rule, and holds the file's.
      const holds = (answer: Answer, id?: string) => {
        const rule = resultOf(answer);
        return (
          rule !== undefined &&
          (id === undefined || rule.id === id) &&
          rule.enabled !== false &&
          forAddress(rule, address) &&
          sendsTo(rule, to)
        );
      };
      const [rule] = ours;
      if (ours.length > 1) {
        found.differing += 1;
        say(
          `DIFFERS  ${String(ours.length)} rules match mail for ${address}. This tool does not choose between them. ${why}`,
        );
      } else if (rule === undefined) {
        const missing = `MISSING  no rule sends mail for ${address} on.`;
        if (mode === "report") {
          found.differing += 1;
          say(`${missing} ${why}`);
        } else {
          // A change is sent once. If it did not take, the next report says so.
          const sent = await call("POST", RULES, body);
          if (holds(sent)) {
            found.changed += 1;
            say(
              `CHANGED  mail to ${address} now goes to the address in this job's secret.`,
            );
          } else {
            found.differing += 1;
            say(`${missing} The rule was not made. ${cloudflare(sent)}`);
          }
        }
      } else {
        const parts = [
          sendsTo(rule, to) ? "" : "it sends the mail somewhere else",
          rule.enabled === false ? "it is switched off" : "",
        ].filter((part) => part !== "");
        if (parts.length === 0) {
          say(
            `ok       mail to ${address} goes to the address in this job's secret`,
          );
        } else {
          const differs = `DIFFERS  the rule for ${address} is not as it should be: ${parts.join(", ")}.`;
          if (mode === "report") {
            found.differing += 1;
            say(`${differs} ${why}`);
          } else {
            const id = String(rule.id);
            const sent = await call("PUT", `${RULES}/${id}`, body);
            if (holds(sent, id)) {
              found.changed += 1;
              say(
                `CHANGED  the rule for ${address} now sends mail to the address in this job's secret.`,
              );
            } else {
              found.differing += 1;
              say(`${differs} It was not changed. ${cloudflare(sent)}`);
            }
          }
        }
      }
      for (const other of rules) {
        if (forAddress(other, address)) continue;
        found.differing += 1;
        found.extra += 1;
        say(
          "EXTRA    a mail rule the file does not name. What it matches and where it sends are not printed here.",
        );
      }
    }
  }

  // The catch-all rule.
  const caught = await read(CATCH_ALL);
  const all = resultOf(caught);
  if (all === undefined) {
    found.unread = true;
    say(`UNKNOWN  the catch-all rule could not be read. ${cloudflare(caught)}`);
  } else if (all.enabled === false) {
    say(
      "ok       the catch-all rule is off, so mail to any other address is refused",
    );
  } else {
    const differs =
      "DIFFERS  the catch-all rule is on. It should be off, so mail to any other address is refused.";
    if (mode === "report") {
      found.differing += 1;
      say(differs);
    } else {
      const sent = await call("PUT", CATCH_ALL, {
        enabled: false,
        matchers: [{ type: "all" }],
        actions: [{ type: "drop" }],
      });
      if (resultOf(sent)?.enabled === false) {
        found.changed += 1;
        say("CHANGED  the catch-all rule is off now.");
      } else {
        found.differing += 1;
        say(`${differs} It was not changed. ${cloudflare(sent)}`);
      }
    }
  }
  return found;
}
