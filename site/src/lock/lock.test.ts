import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { answer, CLOSED, SECURITY_HEADERS, type Env } from "./lock";

// The lock in front of the whole site. While wrangler.jsonc holds the
// hash of a password, nothing is served without that password. These
// tests run the lock against a stand-in for the site's files.
// tests/lock.spec.ts runs it in Cloudflare's own runtime, on the built
// site.

// A password made up for these tests. The real one is not in the repo.
const PASSWORD = "a made-up password, only for these tests";
const HASH = createHash("sha256").update(PASSWORD).digest("hex");

/** What a browser sends for this user name and password. */
const basic = (user: string, password: string) =>
  `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;

/** A stand-in for the site's files. It says which address it was asked for. */
function site(hash: string | undefined): Env & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    LOCK_PASSWORD_SHA256: hash,
    ASSETS: {
      fetch: (request: Request) => {
        asked.push(new URL(request.url).pathname);
        return Promise.resolve(
          new Response(`The file at ${new URL(request.url).pathname}`, {
            status: 200,
            headers: {
              "Content-Type": "text/html",
              "Cache-Control": "public, max-age=0, must-revalidate",
              ETag: '"abc"',
            },
          }),
        );
      },
    },
  };
}

const ask = (path: string, authorization?: string) =>
  new Request(`https://jeremiahcarreon.com${path}`, {
    headers:
      authorization === undefined ? {} : { Authorization: authorization },
  });

// Every kind of address the site serves, and one it doesn't.
const addresses = [
  "/",
  "/posts/go-live-night",
  "/feed.xml",
  "/sitemap.xml",
  "/fonts/archivo.woff2",
  "/_astro/style.css",
  "/robots.txt",
  "/no-such-address",
];

/** The headers under "/*" in public/_headers, with names in small letters. */
function headersFile(): [string, string][] {
  const text = readFileSync(
    join(import.meta.dirname, "..", "..", "public", "_headers"),
    "utf8",
  );
  const found: [string, string][] = [];
  let inBlock = false;
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (!line.startsWith(" ")) {
      inBlock = line.trim() === "/*";
      continue;
    }
    if (!inBlock) continue;
    const at = line.indexOf(":");
    found.push([
      line.slice(0, at).trim().toLowerCase(),
      line.slice(at + 1).trim(),
    ]);
  }
  return found;
}

/** Checks that an answer is the locked door, and that no file was asked for. */
async function expectLocked(response: Response, env: { asked: string[] }) {
  expect(response.status).toBe(401);
  expect(response.headers.get("WWW-Authenticate")).toBe(
    'Basic realm="jeremiahcarreon.com", charset="UTF-8"',
  );
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
  expect(response.headers.get("Content-Type")).toBe(
    "text/plain; charset=utf-8",
  );
  for (const [name, value] of headersFile()) {
    expect(response.headers.get(name), name).toBe(value);
  }
  expect(await response.text()).toBe("This site is not open yet.");
  expect(env.asked).toEqual([]);
}

describe("with the lock on", () => {
  test.each(addresses)(
    "%s with no password: 401, the headers, the short text, and no file",
    async (path) => {
      const env = site(HASH);
      await expectLocked(await answer(ask(path), env), env);
    },
  );

  test.each([
    ["the wrong password", basic("jeremiah", "not the password")],
    ["the wrong user name", basic("someone", PASSWORD)],
    ["the user name in capitals", basic("JEREMIAH", PASSWORD)],
    ["the password with a space added", basic("jeremiah", `${PASSWORD} `)],
    ["no password at all", basic("jeremiah", "")],
    ["the hash itself as the password", basic("jeremiah", HASH)],
    [
      "no colon between name and password",
      `Basic ${btoa(`jeremiah${PASSWORD}`)}`,
    ],
    ["text that is not base64", "Basic not*base64"],
    [
      "bytes that are not UTF-8",
      `Basic ${Buffer.from([0x6a, 0x3a, 0xff]).toString("base64")}`,
    ],
    ["another scheme", `Bearer ${PASSWORD}`],
    ["the password with no scheme", PASSWORD],
  ])("%s: 401 and no file", async (_label, authorization) => {
    const env = site(HASH);
    await expectLocked(await answer(ask("/", authorization), env), env);
  });

  test.each(addresses)(
    "%s with the right password: the file, kept by no shared cache and no search engine",
    async (path) => {
      const env = site(HASH);
      const response = await answer(
        ask(path, basic("jeremiah", PASSWORD)),
        env,
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(`The file at ${path}`);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
      // What the file came with stays.
      expect(response.headers.get("Content-Type")).toBe("text/html");
      expect(response.headers.get("ETag")).toBe('"abc"');
      for (const [name, value] of headersFile()) {
        expect(response.headers.get(name), name).toBe(value);
      }
      expect(env.asked).toEqual([path]);
    },
  );

  test("the scheme's name may be in any case, as the standard says", async () => {
    const env = site(HASH);
    const sent = basic("jeremiah", PASSWORD).replace("Basic", "basic");
    expect((await answer(ask("/", sent), env)).status).toBe(200);
  });

  test("a password with letters outside English is read as UTF-8", async () => {
    const password = "café, naïve, 日本";
    const env = site(createHash("sha256").update(password).digest("hex"));
    expect(
      (await answer(ask("/", basic("jeremiah", password)), env)).status,
    ).toBe(200);
  });

  test("a password may hold a colon. Only the first one ends the user name", async () => {
    const password = "one:two:three";
    const env = site(createHash("sha256").update(password).digest("hex"));
    expect(
      (await answer(ask("/", basic("jeremiah", password)), env)).status,
    ).toBe(200);
  });

  test("the status of a file that is not there passes through to someone let in", async () => {
    const env = site(HASH);
    env.ASSETS.fetch = () =>
      Promise.resolve(new Response("Not here", { status: 404 }));
    const response = await answer(
      ask("/nope", basic("jeremiah", PASSWORD)),
      env,
    );
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not here");
  });
});

describe("a hash that is not in shape lets nobody in", () => {
  test.each([
    ["in capital letters", HASH.toUpperCase()],
    ["one letter short", HASH.slice(1)],
    ["with a space after it", `${HASH} `],
    ["only spaces", "   "],
    ["not hex", "z".repeat(64)],
  ])("%s", async (_label, hash) => {
    const env = site(hash);
    await expectLocked(
      await answer(ask("/", basic("jeremiah", PASSWORD)), env),
      env,
    );
  });
});

describe("with the lock off", () => {
  test.each([
    ["the hash is empty", ""],
    ["there is no hash", undefined],
  ])(
    "%s: every request goes to the files as it came, and the answer comes back unchanged",
    async (_label, hash) => {
      for (const path of addresses) {
        const env = site(hash);
        const request = ask(path);
        let handed: Request | undefined;
        const original = new Response("A file", { status: 200 });
        env.ASSETS.fetch = (sent) => {
          handed = sent;
          return Promise.resolve(original);
        };
        const response = await answer(request, env);
        expect(handed).toBe(request);
        expect(response).toBe(original);
      }
    },
  );
});

describe("the security headers", () => {
  test("the lock sends the same ones as public/_headers, no more and no fewer", () => {
    expect(
      SECURITY_HEADERS.map(([name, value]) => [name.toLowerCase(), value]),
    ).toEqual(headersFile());
  });
});

describe("the file Cloudflare starts", () => {
  // Cloudflare reads every named export of it as a way in, and refuses to
  // start when one is not a handler.
  test("holds one export, the default, and it hands requests to the lock", async () => {
    const worker = await import("./worker");
    expect(Object.keys(worker)).toEqual(["default"]);
    const env = site(HASH);
    await expectLocked(await worker.default.fetch(ask("/"), env), env);
  });
});

describe("the words", () => {
  test("say the site is not open yet, and nothing more", () => {
    expect(CLOSED).toBe("This site is not open yet.");
  });
});
