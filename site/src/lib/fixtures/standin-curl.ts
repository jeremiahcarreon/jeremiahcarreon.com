// A stand-in for curl, for the tests that run the verify page's commands
// exactly as printed. It answers from a made-up world in a file, and
// never touches the network.
//
// It knows only the options the page's commands use. Any other option
// stops it, so a command can't quietly start to use one this stand-in
// would get wrong.

import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

interface Answer {
  status: number;
  /** Response headers, as name and value. */
  headers?: Record<string, string>;
  /** The body, in base64. */
  body?: string;
  /**
   * What a caller that does not ask for HTML gets in place of the body,
   * in base64. It plays the rule that gives a plain curl the text card.
   */
  plain?: string;
  /** Where a redirect points. */
  location?: string;
}

interface World {
  answers: Record<string, Answer>;
}

const world = JSON.parse(
  readFileSync(process.env.STANDIN_WORLD ?? "", "utf8"),
) as World;
const log = process.env.STANDIN_LOG ?? "";

function stop(message: string, code: number): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

const flags = new Set<string>();
const requestHeaders: string[] = [];
const urls: string[] = [];
// How each address's body is written, in the order the options came: to
// a file of the address's own name, or to a named file.
type Output = { to: "its own name" } | { to: "file"; path: string };
const outputs: Output[] = [];
let dump: string | undefined;

const args = process.argv.slice(2);
for (let at = 0; at < args.length; at += 1) {
  const arg = args[at];
  const next = () => {
    at += 1;
    if (at >= args.length) stop(`standin curl: ${arg} needs a value`, 2);
    return args[at];
  };
  if (arg === "-o") outputs.push({ to: "file", path: next() });
  else if (arg === "-O") outputs.push({ to: "its own name" });
  else if (arg === "-D") dump = next();
  else if (arg === "-H") requestHeaders.push(next());
  else if (/^-[fsSL]+$/.test(arg)) {
    for (const letter of arg.slice(1)) flags.add(letter);
  } else if (arg.startsWith("-")) {
    stop(`standin curl: no such option here: ${arg}`, 2);
  } else urls.push(arg);
}

// The page's commands always fail on an error status, and say why.
for (const needed of ["f", "s", "S"]) {
  if (!flags.has(needed)) stop(`standin curl: run me with -${needed}`, 2);
}
if (urls.length === 0) stop("standin curl: no address", 2);

for (const [at, first] of urls.entries()) {
  let url = first;
  let answer: Answer = { status: 404 };
  for (let hop = 0; hop < 5; hop += 1) {
    if (!url.startsWith("https://")) stop(`standin curl: not https: ${url}`, 2);
    if (log !== "") {
      appendFileSync(
        log,
        `${JSON.stringify({ url, headers: requestHeaders })}\n`,
      );
    }
    answer = world.answers[url] ?? { status: 404 };
    const redirected = answer.status >= 300 && answer.status < 400;
    if (!redirected || !flags.has("L") || answer.location === undefined) break;
    url = answer.location;
  }
  if (answer.status >= 400) {
    stop(
      `curl: (22) The requested URL returned error: ${String(answer.status)}`,
      22,
    );
  }
  const asksForHtml = requestHeaders.some((header) =>
    /^accept:.*\btext\/html\b/i.test(header),
  );
  const body = Buffer.from(
    (asksForHtml ? answer.body : (answer.plain ?? answer.body)) ?? "",
    "base64",
  );
  if (dump !== undefined) {
    const lines = [
      `HTTP/2 ${String(answer.status)}`,
      ...Object.entries(answer.headers ?? {}).map(
        ([name, value]) => `${name}: ${value}`,
      ),
      "",
      "",
    ].join("\r\n");
    if (dump === "-") process.stdout.write(lines);
    else writeFileSync(dump, lines);
  }
  // An address with no option of its own goes to the screen.
  const output = at < outputs.length ? outputs[at] : undefined;
  if (output === undefined) process.stdout.write(body);
  else if (output.to === "file") writeFileSync(output.path, body);
  else {
    // The real curl names the file after the address it was first given.
    const name = basename(new URL(first).pathname);
    if (name === "") stop("standin curl: -O needs a file name", 23);
    writeFileSync(name, body);
  }
}
