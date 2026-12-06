// What Cloudflare's API answers, and how this tool reads it.
//
// zone.ts and zone-rules.ts hold the zone against its file. Both read
// answers the same way, so that part is here.
//
// The job's log is public. Of an answer, only a value of a kind the file
// can hold is printed, and the status, code, and words of a refusal.
// Those words go through hideAddresses first.

import { hideAddresses } from "./hide-addresses.ts";

export type Value = string | number | boolean | { [key: string]: Value };

/** One answer from Cloudflare's API. The status is 0 when no answer came. */
export interface Answer {
  status: number;
  body: unknown;
}

/** One call to Cloudflare's API, for this zone. The path starts after the zone's ID. */
export type Call = (
  method: "GET" | "PATCH" | "PUT" | "POST",
  path: string,
  body?: unknown,
) => Promise<Answer>;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const sameKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).sort().join() === [...keys].sort().join();

/** True for text, a number, a yes or no, or a plain object of those. */
export function isValue(value: unknown): value is Value {
  if (isRecord(value)) return Object.values(value).every(isValue);
  return ["string", "number", "boolean"].includes(typeof value);
}

/**
 * True when a live value holds the wanted one. For an object, every part
 * the file names has to match, and other parts are let be.
 */
export function holds(live: unknown, wanted: Value): boolean {
  if (!isRecord(wanted)) return live === wanted;
  if (!isRecord(live)) return false;
  return Object.entries(wanted).every(([key, value]) =>
    holds(live[key], value),
  );
}

/** The parts of a live value that the file names, and nothing more of it. */
export function partOf(live: unknown, wanted: Value): unknown {
  if (!isRecord(wanted)) return live;
  if (!isRecord(live)) return live;
  return Object.fromEntries(
    Object.entries(wanted).map(([key, value]) => [
      key,
      partOf(live[key], value),
    ]),
  );
}

/** A value as it is printed. Only kinds of values the file can hold are shown. */
export function show(value: unknown): string {
  return isValue(value)
    ? hideAddresses(JSON.stringify(value))
    : "something else";
}

/** The status, code, and words of an answer that was not a yes, on one line. */
export function refusal(answer: Answer): string {
  if (answer.status === 0) return "It gave no answer.";
  const status = `It answered with the status ${String(answer.status)}`;
  const errors = isRecord(answer.body) ? answer.body.errors : undefined;
  const first: unknown = Array.isArray(errors) ? errors[0] : undefined;
  if (!isRecord(first) || typeof first.message !== "string") {
    return `${status}.`;
  }
  // Cloudflare's words go on one line, with no address in them.
  const words = hideAddresses(first.message).replace(/\s+/g, " ").trim();
  const code =
    typeof first.code === "number" ? ` (code ${String(first.code)})` : "";
  return `${status}: ${words}${code}.`;
}

/** The result of an answer that says yes, or nothing. */
export function resultOf(answer: Answer): Record<string, unknown> | undefined {
  if (answer.status !== 200 || !isRecord(answer.body)) return undefined;
  if (answer.body.success !== true || !isRecord(answer.body.result)) {
    return undefined;
  }
  return answer.body.result;
}
