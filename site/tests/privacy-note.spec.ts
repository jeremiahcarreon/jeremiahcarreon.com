import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { printedIn } from "../../tools/printed-commands.ts";
import { describePrivacyCheck } from "../src/lib/privacy-info";
import { expectOnlyTheReceiptScript } from "./one-script";

// The privacy note says what this site knows about a visit. Each thing it
// says about the pages is a sentence on the note and a test in this file.
// If the site changes so that a sentence is no longer true, its test
// fails, and the words have to change with the site.

const PATH = "/privacy";
const repo = "https://github.com/jeremiahcarreon/jeremiahcarreon.com";
const top = join(import.meta.dirname, "..", "..");
const THIS_FILE = "site/tests/privacy-note.spec.ts";

const SAYS = {
  cookies: "This site sets no cookies and keeps nothing in your browser.",
  scripts: "Its pages run one small script, from this site.",
  others: "A page asks no other site for anything.",
  counts: "The site counts no visits.",
  host: "Cloudflare serves this site. Like any host, it sees the address each request comes from.",
};

const widths = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

/** Every page a visitor can reach: the sitemap's, and two that are left out of it. */
async function everyPage(request: APIRequestContext): Promise<string[]> {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  const listed = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
    ([, address = ""]) => new URL(address).pathname,
  );
  expect(listed).toContain("/");
  expect(listed).toContain(PATH);
  expect(listed.length).toBeGreaterThan(4);
  // The page behind the link preview picture, and an address with no page.
  return [...listed, "/link-preview", "/no-such-page"];
}

/** Opens a page and gives every response that came while it loaded. */
async function load(page: Page, path: string) {
  const responses: { url: string; headers: Record<string, string> }[] = [];
  const requests: {
    url: string;
    kind: string;
    method: string;
    sent: string | null;
  }[] = [];
  page.on("response", (response) => {
    responses.push({ url: response.url(), headers: response.headers() });
  });
  page.on("request", (request) => {
    requests.push({
      url: request.url(),
      kind: request.resourceType(),
      method: request.method(),
      sent: request.postData(),
    });
  });
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState("networkidle");
  return { responses, requests };
}

const note = (page: Page) => page.getByRole("main");

/** Opens the note, and makes sure it is the note and not the page for a missing address. */
async function open(page: Page): Promise<void> {
  const response = await page.goto(PATH);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");
}

test.describe("the privacy note", () => {
  test("is a page of its own, with a title, a description, and a place in the sitemap", async ({
    page,
    request,
  }) => {
    const response = await page.goto(PATH);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle("Privacy, Jeremiah Carreon");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");
    const description = await page
      .locator('meta[name="description"]')
      .getAttribute("content");
    expect(description).toBe(
      "What this site knows about a visit. It sets no cookies, counts no visits, and asks no other site for anything.",
    );
    expect(await everyPage(request)).toContain(PATH);
  });

  test("says each thing in these words, so the tests below hold the page to them", async ({
    page,
  }) => {
    await page.goto(PATH);
    const text = (await note(page).innerText()).replace(/\s+/g, " ");
    for (const sentence of Object.values(SAYS)) {
      expect(text).toContain(sentence);
    }
  });

  test("points at Cloudflare's own privacy policy for what the host does", async ({
    page,
  }) => {
    await page.goto(PATH);
    await expect(
      note(page).getByRole("link", { name: "Cloudflare's privacy policy" }),
    ).toHaveAttribute("href", "https://www.cloudflare.com/privacypolicy/");
  });

  test("names the tests that hold it, and links to that file at this build's commit", async ({
    page,
  }) => {
    const commit = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    await page.goto(PATH);
    const link = note(page).getByRole("link", { name: THIS_FILE });
    await expect(link).toHaveAttribute(
      "href",
      `${repo}/blob/${commit}/${THIS_FILE}`,
    );
    expect(existsSync(join(top, THIS_FILE))).toBe(true);
  });

  test("says nothing it has no test for: no promise about mail, and no word on what may come", async ({
    page,
  }) => {
    await page.goto(PATH);
    const text = await note(page).innerText();
    expect(text.length).toBeGreaterThan(200);
    expect(text).not.toMatch(/\b(will|soon|plan|planned|later)\b/i);
    expect(text).not.toMatch(/e-?mail|inbox|forward/i);
  });

  test("ships one script, the build receipt's, no inline styles, and uses the site's fonts", async ({
    page,
  }) => {
    const { requests } = await load(page, PATH);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");
    expect(requests.filter((one) => one.kind === "script")).toHaveLength(1);
    await expectOnlyTheReceiptScript(page);
    expect(await page.locator("style").count()).toBe(0);
    expect(await page.locator("[style]").count()).toBe(0);
    const loaded = await page.evaluate(() =>
      [...document.fonts]
        .filter((font) => font.status === "loaded")
        .map((font) => font.family.replaceAll('"', ""))
        .sort(),
    );
    expect(loaded).toEqual(["Archivo", "OCR B"]);
  });

  test("the keyboard reaches every link in page order, and focus is visible", async ({
    page,
  }) => {
    await page.goto(PATH);
    const links = await page.getByRole("link").allTextContents();
    expect(links).toContain("Cloudflare's privacy policy");
    // Two stops on the way are not links: the command and the line it
    // prints. The keyboard can reach both, to scroll them on a phone.
    const seen: string[] = [];
    const blocks: string[] = [];
    for (let step = 0; step < links.length + 2; step++) {
      await page.keyboard.press("Tab");
      const focused = page.locator(":focus-visible");
      await expect(focused).toHaveCount(1);
      if (await focused.evaluate((element) => element.tagName === "A")) {
        seen.push((await focused.textContent()) ?? "");
      } else {
        blocks.push(
          (await focused.getAttribute("data-command")) !== null
            ? "the command"
            : (await focused.getAttribute("data-expect")) !== null
              ? "its line"
              : "something else",
        );
      }
      expect(
        await focused.evaluate(
          (element) => getComputedStyle(element).outlineStyle,
        ),
      ).toBe("solid");
    }
    expect(seen).toEqual(links);
    expect(blocks).toEqual(["the command", "its line"]);
  });

  for (const { name, width, height } of widths) {
    test.describe(`on a ${name}, ${String(width)} pixels wide`, () => {
      test.use({ viewport: { width, height } });

      test("does not scroll sideways", async ({ page }) => {
        await open(page);
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
        expect(overflow).toBe(0);
      });

      test("passes the accessibility rules for WCAG 2.2 AA", async ({
        page,
      }) => {
        await open(page);
        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
          .analyze();
        expect(results.violations).toEqual([]);
        const unsure = results.incomplete
          .filter((rule) => rule.id === "color-contrast")
          .flatMap((rule) => rule.nodes.map((node) => node.target.join(" ")));
        expect(unsure).toEqual([]);
      });
    });
  }
});

// Each sentence of the note, held on every page.
test.describe("what the note says, held on every page", () => {
  test(`"${SAYS.cookies}" No answer sets one, and no page makes one`, async ({
    browser,
    request,
  }) => {
    for (const path of await everyPage(request)) {
      const context = await browser.newContext();
      const page = await context.newPage();
      const { responses } = await load(page, path);
      expect(responses.length, path).toBeGreaterThan(1);
      for (const response of responses) {
        expect(
          Object.keys(response.headers),
          `${path}: ${response.url}`,
        ).not.toContain("set-cookie");
      }
      expect(await page.evaluate(() => document.cookie), path).toBe("");
      expect(await context.cookies(), path).toEqual([]);
      await context.close();
    }
  });

  test(`"${SAYS.cookies}" No page stores anything, and none installs a worker`, async ({
    browser,
    request,
  }) => {
    for (const path of await everyPage(request)) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await load(page, path);
      const kept = await page.evaluate(async () => ({
        local: localStorage.length,
        session: sessionStorage.length,
        databases: (await indexedDB.databases()).length,
        caches: (await caches.keys()).length,
        workers: (await navigator.serviceWorker.getRegistrations()).length,
      }));
      expect(kept, path).toEqual({
        local: 0,
        session: 0,
        databases: 0,
        caches: 0,
        workers: 0,
      });
      await context.close();
    }
  });

  test(`"${SAYS.scripts}" A page with the build receipt's label loads that one file, and no page holds a script of its own`, async ({
    page,
    request,
    baseURL,
  }) => {
    const origin = new URL(baseURL ?? "").origin;
    // Two pages have no label, so they have no script at all.
    const bare = ["/short", "/link-preview"];
    const files = new Set<string>();
    for (const path of await everyPage(request)) {
      const { requests } = await load(page, path);
      const scripts = requests.filter((one) => one.kind === "script");
      expect(scripts, path).toHaveLength(bare.includes(path) ? 0 : 1);
      for (const one of scripts) {
        expect(new URL(one.url).origin, path).toBe(origin);
        expect(new URL(one.url).pathname, path).toMatch(
          /^\/_astro\/[A-Za-z0-9._-]+\.js$/,
        );
        files.add(new URL(one.url).pathname);
      }
      // Nothing that runs is written into a page. A data block is read,
      // never run, so it is not counted.
      const inline = await page
        .locator('script:not([type="application/ld+json"]):not([src])')
        .count();
      expect(inline, path).toBe(0);
      const handlers = await page.evaluate(() =>
        [...document.querySelectorAll("*")].flatMap((element) =>
          element
            .getAttributeNames()
            .filter(
              (name) =>
                name.startsWith("on") ||
                (element.getAttribute(name) ?? "")
                  .trim()
                  .toLowerCase()
                  .startsWith("javascript:"),
            ),
        ),
      );
      expect(handlers, path).toEqual([]);
    }
    // It is one script for the whole site, and not one for each page.
    expect([...files]).toHaveLength(1);
  });

  test(`"${SAYS.others}" Every request a page makes goes to this site`, async ({
    page,
    request,
    baseURL,
  }) => {
    const origin = new URL(baseURL ?? "").origin;
    for (const path of await everyPage(request)) {
      const { requests, responses } = await load(page, path);
      expect(requests.length, path).toBeGreaterThan(1);
      expect(
        requests.filter((one) => new URL(one.url).origin !== origin),
        path,
      ).toEqual([]);
      // Nothing on the page is set to come from another site. The policy
      // in the site's headers would stop such a file before any request,
      // so the list of requests alone would not show it.
      const elsewhere = await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            "img, picture source, iframe, video, audio, embed, object, script, link:not([rel~='canonical']):not([rel~='alternate'])",
          ),
        ]
          .map(
            (element) =>
              element.getAttribute("src") ??
              element.getAttribute("srcset") ??
              element.getAttribute("data") ??
              element.getAttribute("href") ??
              "",
          )
          .filter(
            (address) =>
              address !== "" &&
              new URL(address, location.href).origin !== location.origin,
          ),
      );
      expect(elsewhere, path).toEqual([]);
      // No answer tells the browser where to send reports.
      for (const response of responses) {
        for (const name of ["report-to", "reporting-endpoints", "nel"]) {
          expect(
            Object.keys(response.headers),
            `${path}: ${response.url}`,
          ).not.toContain(name);
        }
      }
      // Nothing warms up a line to another site either.
      const hints = await page
        .locator(
          'link[rel~="preconnect"], link[rel~="dns-prefetch"], link[rel~="prefetch"], link[rel~="preload"]',
        )
        .evaluateAll((found) =>
          found
            .map((link) => link.getAttribute("href") ?? "")
            .filter((href) => /^(https?:)?\/\//.test(href)),
        );
      expect(hints, path).toEqual([]);
    }
  });

  test(`"${SAYS.counts}" A page fetches its own files, its script asks once for the page's headers, nothing is sent along, and no code of mine runs when a page is served`, async ({
    page,
    request,
    baseURL,
  }) => {
    const origin = new URL(baseURL ?? "").origin;
    for (const path of await everyPage(request)) {
      const { requests } = await load(page, path);
      const asked = requests.filter((one) => one.method !== "GET");
      for (const one of requests) {
        expect(
          ["document", "stylesheet", "font", "image", "script", "fetch"],
          `${path}: ${one.url}`,
        ).toContain(one.kind);
        expect(new URL(one.url).search, `${path}: ${one.url}`).toBe("");
        expect(one.sent, `${path}: ${one.url}`).toBeNull();
      }
      // The only request that is not a plain fetch of a file is the
      // script's: the headers of this very page, and nothing else.
      const scripted = requests.filter((one) => one.kind === "fetch");
      expect(scripted, path).toEqual(asked);
      for (const one of scripted) {
        expect(one.method, path).toBe("HEAD");
        expect(one.url, path).toBe(`${origin}${path}`);
      }
      expect(scripted.length, path).toBeLessThanOrEqual(1);
      // No link reports a click, and no picture is a counter.
      expect(await page.locator("a[ping]").count(), path).toBe(0);
    }
    // The settings Cloudflare serves the site by name no script to run.
    const settings = readFileSync(join(top, "site", "wrangler.jsonc"), "utf8");
    expect(settings).toContain('"assets"');
    expect(settings).not.toMatch(/"main"\s*:/);
  });
});

// The tests above run where the site is built. They can't see what
// Cloudflare adds to an answer on the live site. So the note prints one
// command, and CI runs it against the live site after each deploy and
// every day. src/lib/privacy-info.test.ts runs it as printed, with a
// stand-in for curl. These hold the page to that code.
test.describe("the command the note prints for the live site", () => {
  const command = (page: Page) =>
    note(page).locator('[data-command="privacy"]');
  const lines = (page: Page) => note(page).locator('[data-expect="privacy"]');

  /** The check as the site's code makes it for the pages in the sitemap. */
  async function made(request: APIRequestContext) {
    const sitemap = await (await request.get("/sitemap.xml")).text();
    const pages = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      ([, address = ""]) => new URL(address).pathname,
    );
    expect(pages).toContain(PATH);
    return {
      pages,
      check: describePrivacyCheck({
        site: "https://jeremiahcarreon.com",
        pages,
      }),
    };
  }

  test("is on the page letter for letter as the code makes it, with the line it prints", async ({
    page,
    request,
  }) => {
    const { check } = await made(request);
    await page.goto(PATH);
    expect(await command(page).evaluate((block) => block.textContent)).toBe(
      check.command,
    );
    expect(await lines(page).evaluate((block) => block.textContent)).toBe(
      check.expect.join("\n"),
    );
    await expect(note(page)).toContainText(
      "CI runs it after every deploy and every day, exactly as printed.",
    );
  });

  test("asks for every page in the sitemap, so a new page joins by itself", async ({
    page,
    request,
  }) => {
    const { pages } = await made(request);
    await page.goto(PATH);
    const text = (await command(page).textContent()) ?? "";
    const list = /for page in ([^;]+); do/.exec(text.replaceAll("\\\n", " "));
    expect(list?.[1]?.trim().split(/\s+/)).toEqual(pages);
    expect(pages.length).toBeGreaterThan(4);
    // In the sitemap's own order, which is sorted, so the log of a run
    // reads the same from day to day.
    expect([...pages].sort()).toEqual(pages);
  });

  test("the tool CI runs reads the page, as it is served, into this one command and its line", async ({
    request,
  }) => {
    const { check } = await made(request);
    const response = await request.get(PATH);
    expect(response.status()).toBe(200);
    const found = printedIn(await response.text());
    if (!found.ok) throw new Error(found.why);
    expect(found.printed).toEqual([
      { id: "privacy", command: check.command, expect: check.expect },
    ]);
  });

  test("each mark is on the page once, on a block the keyboard can reach", async ({
    page,
  }) => {
    await page.goto(PATH);
    for (const mark of ["data-command", "data-expect"]) {
      expect(
        await page
          .locator(`[${mark}]`)
          .evaluateAll(
            (found, name) =>
              found.map((block) => [
                block.tagName,
                block.getAttribute(name),
                block.getAttribute("tabindex"),
              ]),
            mark,
          ),
      ).toEqual([["PRE", "privacy", "0"]]);
    }
  });

  test("on a phone the command scrolls inside its own block, and the page does not scroll sideways", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
    });
    const page = await context.newPage();
    await page.goto(PATH);
    const [inner, outer] = await command(page).evaluate((block) => [
      block.scrollWidth,
      block.clientWidth,
    ]);
    expect(inner).toBeGreaterThan(outer);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
    await context.close();
  });
});

// The receipt at the foot of a page says the same in five words, and
// links to the note.
test.describe("the build receipt's line on privacy", () => {
  const foot = (page: Page) => page.getByRole("contentinfo");

  test("is on every page that has the label, with a link to the note", async ({
    page,
    request,
  }) => {
    const withLabel = (await everyPage(request)).filter(
      (path) => path !== "/short" && path !== "/link-preview",
    );
    expect(withLabel.length).toBeGreaterThan(4);
    for (const path of withLabel) {
      await page.goto(path);
      await expect(
        foot(page).getByText("No cookies. No third-party requests."),
        path,
      ).toBeVisible();
      await expect(
        foot(page).getByRole("link", { name: "Privacy", exact: true }),
        path,
      ).toHaveAttribute("href", PATH);
    }
  });

  test("the short version, which has the receipt as one line, has neither", async ({
    page,
  }) => {
    await page.goto("/short");
    await expect(page.getByText("No cookies.")).toHaveCount(0);
  });
});
