// Holds the zone's rules at Cloudflare against the file.
//
// A zone has rules that run before a request reaches the site: a rewrite
// of an address, a redirect. Cloudflare keeps them in phases. Each phase
// has one list of rules, behind one address, and a change replaces the
// whole list.
//
// The file names the rules a phase has to hold. A phase the file names
// may hold those rules and no other, in the file's order. So a rule made
// by hand in Cloudflare's dashboard shows up as a difference, and an
// apply takes it out.
//
// The job's log is public. Of a live rule, only its own name is printed,
// and only when that name is plain. Its expression and its description
// are never printed. Someone may have put an address in them.

import {
  holds,
  isRecord,
  isValue,
  refusal,
  resultOf,
  sameKeys,
  type Answer,
  type Call,
  type Value,
} from "./zone-answers.ts";

export interface Rule {
  /** Our own name for the rule. It stays the same, and Cloudflare keeps it as the rule's ref. */
  ref: string;
  /** The rule's name in Cloudflare's dashboard. */
  name: string;
  /** One or two sentences on why. */
  why: string;
  /** When the rule applies, in Cloudflare's rules language. */
  expression: string;
  /** What the rule does. */
  action: string;
  /** How it does that: Cloudflare's action_parameters. */
  parameters: Value;
}

/** One point on a request's way where rules run, and the rules the file wants there. */
export interface Phase {
  /** Cloudflare's name for it. */
  phase: string;
  rules: Rule[];
}

// The phases this tool knows, and the one action a rule may have in
// each. A phase's name goes into an address, so the file can't point a
// change at any other.
const PHASES: Record<string, { action: string } | undefined> = {
  // Rewrites of an address. Cloudflare's dashboard calls them URL
  // rewrite rules.
  http_request_transform: { action: "rewrite" },
  // Redirects. Cloudflare's dashboard calls them single redirects.
  http_request_dynamic_redirect: { action: "redirect" },
};

// A rule's own name: plain, and short enough to print.
const REF = /^[A-Za-z0-9_-]{1,64}$/;
// Cloudflare takes an expression of up to 4,096 characters.
const LONGEST = 4096;
// A control character, such as a line break.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** One rule from the file, or nothing when it is not in shape. */
function readRule(one: unknown, action: string): Rule | undefined {
  const keys = ["ref", "name", "why", "expression", "action", "parameters"];
  if (!isRecord(one) || !sameKeys(one, keys)) return undefined;
  const { ref, name, why, expression, parameters } = one;
  if (typeof ref !== "string" || !REF.test(ref)) return undefined;
  if (typeof name !== "string" || name.trim() === "") return undefined;
  if (typeof why !== "string" || why.trim() === "") return undefined;
  if (
    typeof expression !== "string" ||
    expression.trim() === "" ||
    expression.length > LONGEST ||
    CONTROL.test(expression)
  ) {
    return undefined;
  }
  if (one.action !== action) return undefined;
  if (!isRecord(parameters) || !isValue(parameters)) return undefined;
  return { ref, name, why, expression, action, parameters };
}

/** The phases from the file, or nothing when they are not in shape. */
export function readPhases(list: unknown): Phase[] | undefined {
  // An empty list is refused. The check can't pass on nothing.
  if (!Array.isArray(list) || list.length === 0) return undefined;
  const read: Phase[] = [];
  for (const one of list as unknown[]) {
    if (!isRecord(one) || !sameKeys(one, ["phase", "rules"])) return undefined;
    const { phase } = one;
    if (typeof phase !== "string") return undefined;
    const known = Object.hasOwn(PHASES, phase) ? PHASES[phase] : undefined;
    if (known === undefined) return undefined;
    if (read.some((earlier) => earlier.phase === phase)) return undefined;
    if (!Array.isArray(one.rules) || one.rules.length === 0) return undefined;
    const rules: Rule[] = [];
    for (const entry of one.rules as unknown[]) {
      const rule = readRule(entry, known.action);
      if (rule === undefined) return undefined;
      if (rules.some((earlier) => earlier.ref === rule.ref)) return undefined;
      rules.push(rule);
    }
    read.push({ phase, rules });
  }
  return read;
}

/** One thing that differs. It is about one of the file's rules, or about the phase. */
interface Difference {
  rule: string | undefined;
  line: string;
}

/** What differs between a phase's live rules and the file's, one line each. */
function differences(
  phase: Phase,
  live: Record<string, unknown>[],
): Difference[] {
  const lines: Difference[] = [];
  for (const rule of phase.rules) {
    const found = live.find((one) => one.ref === rule.ref);
    if (found === undefined) {
      lines.push({
        rule: rule.ref,
        line: `MISSING  rule ${rule.ref} is not in the zone. ${rule.why}`,
      });
      continue;
    }
    const parts = [
      found.expression === rule.expression ? "" : "its expression",
      found.action === rule.action ? "" : "its action",
      holds(found.action_parameters, rule.parameters)
        ? ""
        : "what its action does",
      found.description === rule.name ? "" : "its name",
      // A rule that does not say is switched on.
      found.enabled === false ? "that it is switched off" : "",
    ].filter((part) => part !== "");
    if (parts.length > 0) {
      lines.push({
        rule: rule.ref,
        line: `DIFFERS  rule ${rule.ref} is not as the file says: ${parts.join(", ")}. ${rule.why}`,
      });
    }
  }
  const wanted = phase.rules.map((rule) => rule.ref);
  for (const one of live) {
    if (wanted.includes(String(one.ref))) continue;
    const name =
      typeof one.ref === "string" && REF.test(one.ref)
        ? one.ref
        : "one whose name this tool does not print";
    lines.push({
      rule: undefined,
      line: `EXTRA    ${phase.phase} holds a rule the file does not name: ${name}. An apply would take it out.`,
    });
  }
  // The order counts. Among rules that match one request, it decides.
  const order = live
    .map((one) => String(one.ref))
    .filter((ref) => wanted.includes(ref));
  if (order.length === wanted.length && order.join() !== wanted.join()) {
    lines.push({
      rule: undefined,
      line: `DIFFERS  ${phase.phase} runs its rules in another order than the file's.`,
    });
  }
  return lines;
}

/**
 * The rules in an answer, or nothing when it can't be read whole. A plain
 * "not found" for a phase's list means the phase has no list yet.
 * Cloudflare's reference does not say what such a phase answers.
 */
function rulesIn(answer: Answer): Record<string, unknown>[] | undefined {
  if (answer.status === 404) return [];
  const result = resultOf(answer);
  if (result === undefined) return undefined;
  // A list with no rules in it comes without the key.
  const rules: unknown = result.rules ?? [];
  if (!Array.isArray(rules)) return undefined;
  const read: Record<string, unknown>[] = [];
  for (const one of rules as unknown[]) {
    if (!isRecord(one) || typeof one.ref !== "string") return undefined;
    read.push(one);
  }
  return read;
}

export interface PhasesInput {
  phases: Phase[];
  /** "report" only reads. "apply" also sets what differs. */
  mode: "report" | "apply";
  /** A read, tried again when Cloudflare gave no clear answer. */
  read: (path: string) => Promise<Answer>;
  call: Call;
  say: (line: string) => void;
}

export interface PhasesFound {
  /** How many rules the file names. */
  total: number;
  /** How many things about the rules differ from the file. */
  differing: number;
  /** How many of the file's rules could not be read. */
  unread: number;
  /** How many phases were set to the file's rules. */
  changed: number;
}

/** Holds each phase's live rules against the file's, and sets them when asked. */
export async function checkPhases(input: PhasesInput): Promise<PhasesFound> {
  const { phases, mode, read, call, say } = input;
  const found: PhasesFound = { total: 0, differing: 0, unread: 0, changed: 0 };

  for (const phase of phases) {
    const size = phase.rules.length;
    const rules = `${String(size)} ${size === 1 ? "rule" : "rules"}`;
    found.total += size;
    const path = `/rulesets/phases/${phase.phase}/entrypoint`;
    const answer = await read(path);
    const live = rulesIn(answer);
    if (live === undefined) {
      found.unread += size;
      say(
        `UNKNOWN  ${phase.phase} and its ${rules} could not be read. Cloudflare ${refusal(answer).replace(/^It /, "")}`,
      );
      continue;
    }

    const wrong = differences(phase, live);
    if (wrong.length === 0 || mode === "report") {
      found.differing += wrong.length;
      // One line for each of the file's rules, in the file's order. Then
      // what differs about the phase as a whole.
      for (const rule of phase.rules) {
        const its = wrong.find((one) => one.rule === rule.ref);
        say(its?.line ?? `ok       rule ${rule.ref} is as the file says`);
      }
      for (const one of wrong) {
        if (one.rule === undefined) say(one.line);
      }
      continue;
    }

    // One change for the phase, sent once. It replaces the phase's whole
    // list, so it names every rule of the file.
    const sent = await call("PUT", path, {
      rules: phase.rules.map((rule) => ({
        ref: rule.ref,
        description: rule.name,
        expression: rule.expression,
        action: rule.action,
        action_parameters: rule.parameters,
        enabled: true,
      })),
    });
    const now = rulesIn(sent);
    if (now !== undefined && differences(phase, now).length === 0) {
      found.changed += 1;
      say(`CHANGED  ${phase.phase} now holds the file's ${rules}.`);
    } else {
      found.differing += wrong.length;
      say(
        `DIFFERS  ${phase.phase} still differs from the file. The change was not made. Cloudflare ${refusal(sent).replace(/^It /, "")}`,
      );
    }
  }
  return found;
}
