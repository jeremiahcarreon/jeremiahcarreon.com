import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { LOCKED_ORIGIN, TEST_PASSWORD } from "./fixtures/lock";

// The lock in front of the whole site, in Cloudflare's own runtime, on the
// built files. The locked copy here uses a password made up for the tests.
// src/lock/lock.test.ts holds the rest of the cases.

const built = join(import.meta.dirname, "..", "dist");
const files = readdirSync(built, { recursive: true, encoding: "utf8" });

const stylesheet = files.find((name) => /^_astro\/.+\.css$/.test(name)) ?? "";
const post =
  files
    .filter((name) => /^posts\/.+\.html$/.test(name))
    .map((name) => `/${name.replace(/\.html$/, "")}`)
    .sort()[0] ?? "";

// One address of every kind the site serves, and one it doesn't.
const addresses = [
  "/",
  post,
  "/resume",
  "/feed.xml",
  "/sitemap.xml",
  "/robots.txt",
  "/resume.txt",
  "/fonts/archivo.woff2",
  `/${stylesheet}`,
  "/link-preview.png",
  "/.well-known/security.txt",
  "/no-such-address",
];

const basic = (user: string, password: string) =>
  `Basic ${Buffer.from(`${user}:${password}`, "utf8").toString("base64")}`;

/** The headers under "/*" in the built _headers file, with names in small letters. */
function headersForEveryFile(): [string, string][] {
  const found: [string, string][] = [];
  let inBlock = false;
  for (const line of readFileSync(join(built, "_headers"), "utf8").split(
    "\n",
  )) {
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

test("the addresses checked here are real files of the built site", () => {
  expect(stylesheet).not.toBe("");
  expect(post).toMatch(/^\/posts\/.+/);
});

for (const address of addresses) {
  test(`${address} with no password: 401, the headers, and the short text`, async ({
    request,
  }) => {
    const response = await request.get(`${LOCKED_ORIGIN}${address}`, {
      maxRedirects: 0,
    });
    expect(response.status()).toBe(401);
    const headers = response.headers();
    expect(headers["www-authenticate"]).toBe(
      'Basic realm="jeremiahcarreon.com", charset="UTF-8"',
    );
    expect(headers["cache-control"]).toBe("no-store");
    expect(headers["x-robots-tag"]).toBe("noindex");
    for (const [name, value] of headersForEveryFile()) {
      expect(headers[name], name).toBe(value);
    }
    expect(await response.text()).toBe("This site is not open yet.");
  });

  test(`${address} with the right password: the same answer as the open site, kept by no shared cache and no search engine`, async ({
    request,
  }) => {
    const locked = await request.get(`${LOCKED_ORIGIN}${address}`, {
      headers: { Authorization: basic("jeremiah", TEST_PASSWORD) },
      maxRedirects: 0,
    });
    const open = await request.get(address, { maxRedirects: 0 });
    expect(locked.status()).toBe(open.status());
    expect(await locked.body()).toEqual(await open.body());
    const headers = locked.headers();
    expect(headers["cache-control"]).toBe("private, no-store");
    expect(headers["x-robots-tag"]).toBe("noindex");
    expect(headers["content-type"]).toBe(open.headers()["content-type"]);
    for (const [name, value] of headersForEveryFile()) {
      expect(headers[name], name).toBe(value);
    }
  });
}

test("a wrong password and a wrong user name each get 401", async ({
  request,
}) => {
  for (const authorization of [
    basic("jeremiah", "not the password"),
    basic("someone", TEST_PASSWORD),
  ]) {
    const response = await request.get(`${LOCKED_ORIGIN}/`, {
      headers: { Authorization: authorization },
    });
    expect(response.status()).toBe(401);
    expect(await response.text()).toBe("This site is not open yet.");
  }
});

test("a browser that is given the password sees the home page, styles and fonts too", async ({
  browser,
}) => {
  const context = await browser.newContext({
    httpCredentials: { username: "jeremiah", password: TEST_PASSWORD },
  });
  const page = await context.newPage();
  // The last answer for each address. A browser may first be answered
  // with the challenge, and then send the password and get the file.
  const last = new Map<string, number>();
  page.on("response", (response) => {
    last.set(new URL(response.url()).pathname, response.status());
  });
  const response = await page.goto(`${LOCKED_ORIGIN}/`);
  expect(response?.status()).toBe(200);
  await expect(page.locator("h1")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const loaded = [...last.keys()];
  expect(loaded.some((path) => path.endsWith(".css"))).toBe(true);
  expect(loaded.some((path) => path.startsWith("/fonts/"))).toBe(true);
  expect([...last].filter(([, status]) => status !== 200)).toEqual([]);
  await context.close();
});

test("with the hash empty, the site needs no password", async ({ request }) => {
  const response = await request.get("/");
  expect(response.status()).toBe(200);
  expect(response.headers()["www-authenticate"]).toBeUndefined();
  expect(response.headers()["x-robots-tag"]).toBeUndefined();
});
