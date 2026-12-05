import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// Two fields of the build receipt are measured in the visitor's browser,
// because they are not known when the site is built.
//
//   Weight   what the browser downloaded for the page: the sum of the
//            transfer sizes it recorded for the page and its files.
//   Routing  the Cloudflare location that answered: the three letters at
//            the end of the cf-ray header. A page can't read the headers
//            it came with, so the script asks for them once more.
//
// One small script fills both in. It is the site's only script. A field
// whose value can't be measured stays off the label, and with JavaScript
// off neither shows.
//
// This machine is not Cloudflare, so its answers have no cf-ray header.
// The tests that need one add it to the answer on its way to the page.

const RAY = "8f1c2d3e4f5a6b7c-LAX";

const widths = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

const foot = (page: Page) => page.getByRole("contentinfo");
const field = (page: Page, name: "weight" | "routing") =>
  foot(page).locator(`[data-live-field="${name}"]`);
const valueOf = (page: Page, name: "weight" | "routing") =>
  field(page, name).locator("[data-live-value]");

/** Adds a cf-ray header to every answer to a HEAD request, as Cloudflare would. */
async function withRay(page: Page, ray: string): Promise<void> {
  await page.route("**/*", async (route) => {
    if (route.request().method() !== "HEAD") {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: { ...response.headers(), "cf-ray": ray },
    });
  });
}

/** Opens a page and waits until the script has asked for the page's headers. */
async function openAndWait(page: Page, path = "/"): Promise<void> {
  const asked = page.waitForResponse(
    (response) => response.request().method() === "HEAD",
  );
  await page.goto(path);
  await asked;
  await expect(field(page, "weight")).toBeVisible();
}

/** The pages that end with the receipt's label. */
async function pagesWithLabel(request: APIRequestContext): Promise<string[]> {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  const listed = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
    ([, address = ""]) => new URL(address).pathname,
  );
  expect(listed.length).toBeGreaterThan(4);
  // The short version has the receipt as one line. An address with no
  // page gets the page for missing addresses, which has the label.
  return [...listed.filter((path) => path !== "/short"), "/no-such-page"];
}

/** A weight in the receipt's form, written again here so the test does not lean on the site's own code. */
function shown(bytes: number): string {
  if (bytes < 1000) return `${String(bytes)} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 999_950) return `${(Math.round(bytes / 100) / 10).toFixed(1)} KB`;
  return `${(Math.round(bytes / 100_000) / 10).toFixed(1)} MB`;
}

test.describe("the receipt's weight", () => {
  test("shows on the label once the page and its files are in", async ({
    page,
  }) => {
    await openAndWait(page);
    await expect(field(page, "weight").locator(".fl")).toHaveText("Weight");
    await expect(valueOf(page, "weight")).toHaveText(
      /^(\d+ bytes?|\d+\.\d (KB|MB))$/,
    );
    await expect(field(page, "weight")).toContainText(
      "What your browser downloaded for this page.",
    );
  });

  test("is the sum of what the browser recorded for the page and its files, and leaves out the script's own request", async ({
    page,
  }) => {
    await openAndWait(page);
    // The script's own request is done and in the browser's records, and
    // the page has had time to do anything it was going to do with it.
    await page.waitForFunction(() =>
      performance
        .getEntriesByType("resource")
        .some(
          (entry) =>
            (entry as PerformanceResourceTiming).initiatorType === "fetch",
        ),
    );
    await page.waitForTimeout(400);
    const recorded = await page.evaluate(() =>
      [
        ...performance.getEntriesByType("navigation"),
        ...performance.getEntriesByType("resource"),
      ].map((entry) => ({
        kind: (entry as PerformanceResourceTiming).initiatorType,
        bytes: (entry as PerformanceResourceTiming).transferSize,
      })),
    );
    const own = recorded.filter((entry) => entry.kind === "fetch");
    const files = recorded.filter((entry) => entry.kind !== "fetch");
    // The page, its styles, its two fonts, and the script.
    expect(files.length).toBeGreaterThanOrEqual(5);
    const sum = files.reduce((total, entry) => total + entry.bytes, 0);
    expect(sum).toBeGreaterThan(10_000);
    await expect(valueOf(page, "weight")).toHaveText(shown(sum));
    // The script's request took some bytes too. Had they been counted,
    // the label would show another weight.
    expect(own).toHaveLength(1);
    const ownBytes = own[0]?.bytes ?? 0;
    expect(ownBytes).toBeGreaterThan(0);
    expect(shown(sum + ownBytes)).not.toBe(shown(sum));
  });
});

test.describe("the receipt's routing", () => {
  test("shows the three letters at the end of Cloudflare's header", async ({
    page,
  }) => {
    await withRay(page, RAY);
    await openAndWait(page);
    await expect(field(page, "routing")).toBeVisible();
    await expect(field(page, "routing").locator(".fl")).toHaveText("Routing");
    await expect(valueOf(page, "routing")).toHaveText("LAX");
    await expect(field(page, "routing")).toContainText(
      "The Cloudflare location that answered.",
    );
  });

  test("stays off the label when the answer has no such header, as on this machine", async ({
    page,
  }) => {
    await openAndWait(page);
    await expect(field(page, "routing")).toBeHidden();
    await expect(valueOf(page, "routing")).toHaveText("");
    await expect(field(page, "weight")).toBeVisible();
  });

  for (const odd of [
    "8f1c2d3e4f5a6b7c-lax",
    "8f1c2d3e4f5a6b7c",
    "x-<b>LAX</b>",
    "8f1c2d3e4f5a6b7c-LAXX",
  ]) {
    test(`stays off the label when the header is in another shape: ${odd}`, async ({
      page,
    }) => {
      await withRay(page, odd);
      await openAndWait(page);
      await expect(field(page, "routing")).toBeHidden();
      await expect(valueOf(page, "routing")).toHaveText("");
      // Nothing from the header became part of the page.
      expect(await foot(page).locator("b").count()).toBe(0);
    });
  }

  test("stays off the label when the request fails, and nothing else breaks", async ({
    page,
  }) => {
    const broken: string[] = [];
    page.on("pageerror", (error) => broken.push(error.message));
    await page.route("**/*", async (route) => {
      if (route.request().method() === "HEAD") await route.abort();
      else await route.fallback();
    });
    const failed = page.waitForEvent("requestfailed");
    await page.goto("/");
    await failed;
    await expect(field(page, "weight")).toBeVisible();
    await expect(field(page, "routing")).toBeHidden();
    expect(broken).toEqual([]);
  });
});

test.describe("what the script asks for", () => {
  test("one thing: this page's own headers, from this site, with nothing sent along", async ({
    page,
    baseURL,
  }) => {
    const made: { method: string; url: string; sent: string | null }[] = [];
    page.on("request", (request) => {
      made.push({
        method: request.method(),
        url: request.url(),
        sent: request.postData(),
      });
    });
    await openAndWait(page, "/verify");
    await page.waitForLoadState("networkidle");
    const origin = new URL(baseURL ?? "").origin;
    expect(made.filter((one) => one.method !== "GET")).toEqual([
      { method: "HEAD", url: `${origin}/verify`, sent: null },
    ]);
    for (const one of made) {
      expect(new URL(one.url).origin, one.url).toBe(origin);
      expect(new URL(one.url).search, one.url).toBe("");
      expect(one.sent, one.url).toBeNull();
    }
    // The script itself is the only thing that is not a page, a style
    // sheet, a font, or a picture.
    expect(
      made.filter((one) => /\.js$/.test(new URL(one.url).pathname)),
    ).toHaveLength(1);
  });

  test("it asks for the page's path alone, and repeats nothing that came after it in the address", async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL ?? "").origin;
    const asked = page.waitForRequest((request) => request.method() === "HEAD");
    await page.goto("/verify?came=from-a-link#identity");
    expect((await asked).url()).toBe(`${origin}/verify`);
  });

  test("a page address that starts with two slashes can't send the request to another host", async ({
    page,
    baseURL,
  }) => {
    const origin = new URL(baseURL ?? "").origin;
    // Read as an address of its own, this page's path names another
    // host. The server sends such an address on to one with a single
    // slash, so a browser never gets a page there. This test hands the
    // browser a page at that address anyway, with no policy in its
    // headers, to hold what the script does by itself.
    const odd = `${origin}//elsewhere.example/a-page`;
    const body = await (await page.request.get("/no-such-page")).text();
    expect(body).toContain("data-live-field");
    const outside: string[] = [];
    const heads: string[] = [];
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (new URL(request.url()).origin !== origin) {
        outside.push(request.url());
        await route.abort();
        return;
      }
      if (request.method() === "HEAD") heads.push(request.url());
      if (request.url() !== odd) {
        await route.fallback();
        return;
      }
      await route.fulfill({
        status: 404,
        contentType: "text/html; charset=utf-8",
        body,
      });
    });
    await page.goto(odd);
    expect(new URL(page.url()).pathname).toBe("//elsewhere.example/a-page");
    await expect.poll(() => heads).toEqual([odd]);
    await page.waitForLoadState("networkidle");
    expect(outside).toEqual([]);
  });

  test("it keeps nothing: no cookie, and nothing stored in the browser", async ({
    page,
    context,
  }) => {
    await withRay(page, RAY);
    await openAndWait(page);
    await expect(field(page, "routing")).toBeVisible();
    expect(await context.cookies()).toEqual([]);
    expect(
      await page.evaluate(async () => ({
        cookie: document.cookie,
        local: localStorage.length,
        session: sessionStorage.length,
        databases: (await indexedDB.databases()).length,
      })),
    ).toEqual({ cookie: "", local: 0, session: 0, databases: 0 });
  });
});

test.describe("with JavaScript off", () => {
  test("neither field shows, and the rest of the label is all there", async ({
    browser,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto("/");
    // Both fields are in the page, waiting, and neither is shown.
    await expect(foot(page).locator("[data-live-field]")).toHaveCount(2);
    await expect(field(page, "weight")).toBeHidden();
    await expect(field(page, "routing")).toBeHidden();
    await expect(foot(page).locator("[data-live]")).toBeHidden();
    // Each is hidden by its own setting, and not only because the row
    // around it is. And the row takes no room in the label: an empty
    // row would still draw one more rule.
    for (const part of [
      foot(page).locator("[data-live]"),
      field(page, "weight"),
      field(page, "routing"),
    ]) {
      await expect(part).toHaveAttribute("hidden", "");
      expect(
        await part.evaluate((element) => getComputedStyle(element).display),
      ).toBe("none");
    }
    for (const zone of [".origin", ".date", ".code", ".tracking"]) {
      await expect(foot(page).locator(`.receipt ${zone}`)).toBeVisible();
    }
    await context.close();
  });
});

test.describe("the site's one script", () => {
  test("is one file from this site, loaded as a module, on every page that has the label", async ({
    browser,
    request,
  }) => {
    for (const path of await pagesWithLabel(request)) {
      // A fresh browser for each page, so the file is fetched each time
      // and not taken from the browser's own cache.
      const context = await browser.newContext();
      const page = await context.newPage();
      const refused: string[] = [];
      page.on("console", (message) => {
        if (message.text().includes("Content Security Policy")) {
          refused.push(message.text());
        }
      });
      const scripts: { url: string; status: number; type: string }[] = [];
      page.on("response", (response) => {
        if (response.request().resourceType() === "script") {
          scripts.push({
            url: new URL(response.url()).pathname,
            status: response.status(),
            type: response.headers()["content-type"] ?? "",
          });
        }
      });
      await openAndWait(page, path);
      const tags = page.locator('script:not([type="application/ld+json"])');
      await expect(tags, path).toHaveCount(1);
      const src = (await tags.getAttribute("src")) ?? "";
      expect(src, path).toMatch(/^\/_astro\/[A-Za-z0-9._-]+\.js$/);
      await expect(tags, path).toHaveAttribute("type", "module");
      // Nothing is written into the page itself.
      expect(await tags.textContent(), path).toBe("");
      expect(scripts, path).toHaveLength(1);
      expect(scripts[0]?.url, path).toBe(src);
      expect(scripts[0]?.status, path).toBe(200);
      expect(scripts[0]?.type, path).toMatch(/javascript/);
      // The policy in the site's headers let it run and refused nothing.
      expect(refused, path).toEqual([]);
      await context.close();
    }
  });

  test("is not on the two pages that have no label", async ({ page }) => {
    for (const path of ["/short", "/link-preview"]) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBe(200);
      expect(
        await page.locator('script:not([type="application/ld+json"])').count(),
        path,
      ).toBe(0);
    }
  });
});

test.describe("the two fields on the label", () => {
  for (const { name, width, height } of widths) {
    test.describe(`on a ${name}, ${String(width)} pixels wide`, () => {
      test.use({ viewport: { width, height } });

      test("fit the label, in one row between the ship date and the tracking number", async ({
        page,
      }) => {
        await withRay(page, RAY);
        await openAndWait(page);
        await expect(field(page, "routing")).toBeVisible();
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
        expect(overflow).toBe(0);
        const box = async (selector: string) => {
          const found = await foot(page).locator(selector).boundingBox();
          if (found === null) throw new Error(`${selector} is not shown.`);
          return found;
        };
        const label = await box(".receipt");
        expect(label.width).toBeLessThanOrEqual(404);
        const weight = await box('[data-live-field="weight"]');
        const routing = await box('[data-live-field="routing"]');
        const date = await box(".receipt .date");
        const tracking = await box(".receipt .tracking");
        // One row: the same top, the same height, side by side.
        expect(Math.abs(weight.y - routing.y)).toBeLessThanOrEqual(1);
        expect(Math.abs(weight.height - routing.height)).toBeLessThanOrEqual(1);
        expect(routing.x).toBeGreaterThanOrEqual(weight.x + weight.width);
        expect(weight.y).toBeGreaterThanOrEqual(date.y + date.height);
        expect(tracking.y).toBeGreaterThanOrEqual(weight.y + weight.height);
        for (const zone of [weight, routing]) {
          expect(zone.x).toBeGreaterThanOrEqual(label.x);
          expect(zone.x + zone.width).toBeLessThanOrEqual(
            label.x + label.width,
          );
        }
      });

      test("pass the accessibility rules for WCAG 2.2 AA", async ({ page }) => {
        await withRay(page, RAY);
        await openAndWait(page);
        await expect(field(page, "routing")).toBeVisible();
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

  test("with one field alone, that one takes the whole row", async ({
    page,
  }) => {
    await openAndWait(page);
    await expect(field(page, "routing")).toBeHidden();
    const row = await foot(page).locator("[data-live]").boundingBox();
    const weight = await field(page, "weight").boundingBox();
    if (row === null || weight === null) throw new Error("Not on the page.");
    expect(Math.abs(row.width - weight.width)).toBeLessThanOrEqual(1);
  });

  test("the words next to the label say that the browser adds the two, with JavaScript on", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(foot(page)).toContainText(
      "With JavaScript on, your browser adds two more: how much it downloaded for this page, and which Cloudflare location answered.",
    );
  });
});
