// The lock in front of the whole site. Cloudflare runs this before it
// serves any file, because wrangler.jsonc says to run it first.
//
// While LOCK_PASSWORD_SHA256 in wrangler.jsonc holds a hash, every
// address asks for a user name and a password. With the right pair, the
// request goes on to the site's files as it came. Without it, the answer
// is 401 and a short line of text. An empty hash, or none, opens the site:
// every request then goes on to the files and this adds nothing.
//
// The hash is not a secret. The password is long and random, so the hash
// gives nothing away. The password itself is never in this repo.
//
// Nothing here reaches a visitor as a script. It runs at Cloudflare.
// worker.ts is the file Cloudflare starts. It holds one export, because
// Cloudflare reads every named export of that file as a way in.

/** What Cloudflare hands this script with each request. */
export interface Env {
  /** The site's built files, served the way wrangler.jsonc says. */
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  /** The SHA-256 of the password, in small hex letters. Empty or missing: no lock. */
  LOCK_PASSWORD_SHA256?: string;
}

/** The one user name the lock lets in. */
export const USER = "jeremiah";

/** What a browser is told when it has to ask for the password. */
export const CHALLENGE = 'Basic realm="jeremiahcarreon.com", charset="UTF-8"';

/** The words a visitor without the password reads. */
export const CLOSED = "This site is not open yet.";

/**
 * The headers that public/_headers gives every file. A Worker's own
 * answers don't get them from that file, so the lock sends them itself.
 * lock.test.ts holds this list equal to the one in _headers.
 */
export const SECURITY_HEADERS: readonly [string, string][] = [
  [
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  ],
  ["Strict-Transport-Security", "max-age=31536000; includeSubDomains"],
  ["X-Content-Type-Options", "nosniff"],
  ["X-Frame-Options", "DENY"],
  ["Referrer-Policy", "strict-origin-when-cross-origin"],
  ["Cross-Origin-Opener-Policy", "same-origin"],
  [
    "Permissions-Policy",
    "accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
  ],
];

const HASH = /^[0-9a-f]{64}$/;

// Basic, a space, and base64.
const BASIC = /^Basic +([A-Za-z0-9+/]+={0,2})$/i;

const bytesOfHex = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));

async function sha256(text: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return new Uint8Array(digest);
}

/**
 * True when the two are the same. It reads every byte whatever it finds,
 * so the time it takes says nothing about where they differ.
 */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) {
    difference |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return difference === 0;
}

/** The user name and password a request sent, if it sent them in a shape that can be read. */
function sentBy(
  request: Request,
): { user: string; password: string } | undefined {
  const match = BASIC.exec(request.headers.get("Authorization") ?? "");
  if (!match) return undefined;
  let text: string;
  try {
    // The pattern has one group, so a match always holds it.
    const bytes = Uint8Array.from(atob(match[1]), (char) => char.charCodeAt(0));
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  const colon = text.indexOf(":");
  if (colon < 0) return undefined;
  return { user: text.slice(0, colon), password: text.slice(colon + 1) };
}

/**
 * True when the request sent the right user name and the password whose
 * hash is the one given. A hash that is not in shape lets nobody in.
 */
export async function letsIn(request: Request, hash: string): Promise<boolean> {
  const sent = sentBy(request);
  // The password is hashed even when nothing was sent, so every answer
  // takes the same steps.
  const given = await sha256(sent?.password ?? "");
  const wanted = HASH.test(hash) ? bytesOfHex(hash) : new Uint8Array(0);
  const rightHash = sameBytes(given, wanted);
  const rightUser = sent?.user === USER;
  return rightHash && rightUser;
}

/** The answer for a request without the right password. */
function closed(): Response {
  const headers = new Headers([...SECURITY_HEADERS]);
  headers.set("WWW-Authenticate", CHALLENGE);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Robots-Tag", "noindex");
  headers.set("Content-Type", "text/plain; charset=utf-8");
  return new Response(CLOSED, { status: 401, headers });
}

/** Answers one request. worker.ts hands every request here. */
export async function answer(request: Request, env: Env): Promise<Response> {
  const hash = env.LOCK_PASSWORD_SHA256 ?? "";
  // No hash: the site is open, and every request goes on as it came.
  if (hash === "") return env.ASSETS.fetch(request);

  if (!(await letsIn(request, hash))) return closed();

  // Let in. Nothing behind the lock may be kept by a shared cache or by
  // a search engine.
  const served = await env.ASSETS.fetch(request);
  const headers = new Headers(served.headers);
  for (const [name, value] of SECURITY_HEADERS) headers.set(name, value);
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Robots-Tag", "noindex");
  return new Response(served.body, {
    status: served.status,
    statusText: served.statusText,
    headers,
  });
}
