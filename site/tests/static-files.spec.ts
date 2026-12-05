import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { expectOnlyTheReceiptScript } from "./one-script";

const site = "https://jeremiahcarreon.com";

test.describe("robots.txt", () => {
  test("lets every crawler in and points at the sitemap", async ({
    request,
  }) => {
    const response = await request.get("/robots.txt");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/^text\/plain/);
    // The whole file. The lines that start with # are for a reader. A
    // crawler skips them.
    expect(await response.text()).toBe(
      [
        "# AI assistants and crawlers are welcome here.",
        `# My resume as plain text: ${site}/resume.txt`,
        `# My resume as JSON: ${site}/resume.json`,
        "",
        "User-agent: *",
        "Allow: /",
        "",
        `Sitemap: ${site}/sitemap.xml`,
        "",
      ].join("\n"),
    );
  });

  test("gives a crawler the same three rules as before, whatever the notes say", async ({
    request,
  }) => {
    const text = await (await request.get("/robots.txt")).text();
    const rules = text
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("#"));
    expect(rules).toEqual([
      "User-agent: *",
      "Allow: /",
      `Sitemap: ${site}/sitemap.xml`,
    ]);
  });

  test("points a reader at my resume as plain text and as JSON, and both are really there", async ({
    request,
  }) => {
    const text = await (await request.get("/robots.txt")).text();
    const named = [...text.matchAll(/^# .*?(https:\/\/\S+)$/gm)].map(
      (match) => match[1],
    );
    expect(named).toEqual([`${site}/resume.txt`, `${site}/resume.json`]);
    const kinds = ["text/plain", "application/json"];
    for (const [at, address] of named.entries()) {
      const response = await request.get(new URL(address).pathname);
      expect(response.status(), address).toBe(200);
      expect(response.headers()["content-type"], address).toContain(kinds[at]);
    }
  });
});

test.describe("sitemap.xml", () => {
  async function listed(request: import("@playwright/test").APIRequestContext) {
    const response = await request.get("/sitemap.xml");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/xml/);
    const xml = await response.text();
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    return [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]);
  }

  test("lists the home page by its full address", async ({ request }) => {
    expect(await listed(request)).toContain(`${site}/`);
  });

  test("lists only pages on this site, and each one exists", async ({
    request,
  }) => {
    const urls = await listed(request);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url.startsWith(`${site}/`)).toBe(true);
      const page = await request.get(new URL(url).pathname);
      expect(page.status()).toBe(200);
    }
  });

  test("leaves out the page for addresses that don't exist", async ({
    request,
  }) => {
    const urls = await listed(request);
    expect(urls.filter((url) => url.includes("404"))).toEqual([]);
  });
});

test.describe("security.txt", () => {
  async function fields(request: import("@playwright/test").APIRequestContext) {
    const response = await request.get("/.well-known/security.txt");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/^text\/plain/);
    const text = await response.text();
    return new Map(
      text
        .split("\n")
        .filter((line) => line.includes(": "))
        .map((line) => {
          const at = line.indexOf(": ");
          return [line.slice(0, at), line.slice(at + 2)] as const;
        }),
    );
  }

  test("says where to report a problem", async ({ request }) => {
    const found = await fields(request);
    expect(found.get("Contact")).toBe("mailto:me@jeremiahcarreon.com");
    expect(found.get("Preferred-Languages")).toBe("en");
    expect(found.get("Canonical")).toBe(`${site}/.well-known/security.txt`);
  });

  test("expires in the future, and less than a year from now", async ({
    request,
  }) => {
    const expires = (await fields(request)).get("Expires") ?? "";
    expect(expires).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const days = (Date.parse(expires) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(300);
    expect(days).toBeLessThan(365);
  });
});

test.describe("an address that doesn't exist", () => {
  test("answers with a 404 status, not a 200", async ({ request }) => {
    const response = await request.get("/no-such-page");
    expect(response.status()).toBe(404);
  });

  test("says so in plain words and links to the home page", async ({
    page,
  }) => {
    await page.goto("/no-such-page");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "No such address",
    );
    await expect(
      page.getByRole("link", { name: "Go to the home page" }),
    ).toHaveAttribute("href", "/");
  });

  test("asks search engines not to list it", async ({ page }) => {
    await page.goto("/no-such-page");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      "noindex",
    );
  });

  test("the home page makes no such request of search engines", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
  });

  for (const width of [375, 1440]) {
    test(`fits a screen ${String(width)} pixels wide and passes the accessibility rules`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        viewport: { width, height: 800 },
      });
      const page = await context.newPage();
      await page.goto("/no-such-page");
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations).toEqual([]);
      await context.close();
    });
  }

  test("ships one script, the build receipt's, and no inline styles", async ({
    page,
  }) => {
    await page.goto("/no-such-page");
    await expectOnlyTheReceiptScript(page);
    expect(await page.locator("style").count()).toBe(0);
    expect(await page.locator("[style]").count()).toBe(0);
  });
});
