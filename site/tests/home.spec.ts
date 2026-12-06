import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { expectOnlyTheReceiptScript } from "./one-script";

const widths = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

for (const { name, width, height } of widths) {
  test.describe(`home on a ${name}, ${String(width)} pixels wide`, () => {
    test.use({ viewport: { width, height } });

    test("shows who I am, the roles, and how to reach me", async ({ page }) => {
      await page.goto("/");
      await expect(page).toHaveTitle("Jeremiah Carreon");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "Jeremiah Carreon",
      );
      await expect(page.getByRole("list", { name: "Roles" })).toHaveText(
        /Senior full-stack engineer.*Forward deployed engineer.*AI or solutions engineer/s,
      );
      await expect(
        page.getByRole("link", { name: "me@jeremiahcarreon.com" }),
      ).toHaveAttribute("href", "mailto:me@jeremiahcarreon.com");
      // The label's own summary. The run zone holds the text card, which
      // carries the same words, shut until it is asked for.
      await expect(
        page
          .locator(".hero .summary")
          .getByText("I specialize in systems where mistakes cost real money."),
      ).toBeVisible();
    });

    test("does not scroll sideways", async ({ page }) => {
      await page.goto("/");
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
    });

    test("uses its own two fonts", async ({ page }) => {
      await page.goto("/");
      await page.evaluate(() => document.fonts.ready);
      const loaded = await page.evaluate(() =>
        [...document.fonts]
          .filter((font) => font.status === "loaded")
          .map((font) => font.family.replaceAll('"', ""))
          .sort(),
      );
      expect(loaded).toEqual(["Archivo", "OCR B"]);
    });

    test("passes the accessibility rules for WCAG 2.2 AA", async ({ page }) => {
      await page.goto("/");
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations).toEqual([]);
    });
  });
}

test("does not scroll sideways on the narrowest phones, 320 pixels wide", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 320, height: 640 },
  });
  const page = await context.newPage();
  await page.goto("/");
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  await context.close();
});

test("asks no other host for anything", async ({ page, baseURL }) => {
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  expect(requests.length).toBeGreaterThan(0);
  const origin = new URL(baseURL ?? "").origin;
  const outside = requests.filter((url) => new URL(url).origin !== origin);
  expect(outside).toEqual([]);
});

test("ships one script, the build receipt's, and nothing else that runs", async ({
  page,
}) => {
  const scripts: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "script") scripts.push(request.url());
  });
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  expect(scripts).toHaveLength(1);
  await expectOnlyTheReceiptScript(page);
});

test("has no inline styles, so a strict policy can allow styles by file", async ({
  page,
}) => {
  await page.goto("/");
  expect(await page.locator("style").count()).toBe(0);
  expect(await page.locator("[style]").count()).toBe(0);
});

test("reads the same with JavaScript off", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Jeremiah Carreon",
  );
  await expect(
    page.getByRole("link", { name: "me@jeremiahcarreon.com" }),
  ).toBeVisible();
  await context.close();
});

for (const { width, height } of [
  { width: 1440, height: 760 },
  { width: 1366, height: 630 },
  { width: 1280, height: 600 },
]) {
  test(`the whole hero label fits on a ${String(width)} by ${String(height)} laptop screen`, async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    const box = await page.locator(".hero").boundingBox();
    expect(box).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? Infinity)).toBeLessThanOrEqual(
      height,
    );
    await context.close();
  });
}

test("links to the short version, right after the email address", async ({
  page,
}) => {
  await page.goto("/");
  // The label's own link. The build receipt at the foot has one too.
  const main = page.getByRole("main");
  await expect(
    main.getByRole("link", { name: "Short version", exact: true }),
  ).toHaveAttribute("href", "/short");
  const links = await main.getByRole("link").allTextContents();
  expect(links.indexOf("Short version")).toBe(
    links.indexOf("me@jeremiahcarreon.com") + 1,
  );
});

test("the keyboard reaches every link in page order, and focus is visible", async ({
  page,
}) => {
  await page.goto("/");
  const links = await page.getByRole("link").allTextContents();
  // The site's name comes first. The top bar's own links follow it, and
  // top-bar.spec.ts holds which those are. Then the label's three.
  expect(links[0]).toBe("jeremiahcarreon.com");
  const first = links.indexOf("Resume (PDF)");
  expect(first).toBeGreaterThan(0);
  expect(links.slice(first, first + 3)).toEqual([
    "Resume (PDF)",
    "me@jeremiahcarreon.com",
    "Short version",
  ]);
  // The page ends with the build receipt's own links.
  expect(links.slice(-7)).toEqual([
    "Resume",
    "Verify",
    "How this was built",
    "GitHub",
    "LinkedIn",
    "Privacy",
    "Short version",
  ]);

  // Two stops on the way are not links: the run zone's command, which
  // the keyboard can scroll, and the control next to it. They come right
  // after the label's three links. run-zone.spec.ts holds the rest.
  const seen: string[] = [];
  const others: { text: string; after: string | undefined }[] = [];
  for (let step = 0; step < links.length + 2; step++) {
    await page.keyboard.press("Tab");
    const focused = page.locator(":focus-visible");
    await expect(focused).toHaveCount(1);
    const text = (await focused.textContent()) ?? "";
    if (await focused.evaluate((element) => element.tagName === "A")) {
      seen.push(text);
    } else {
      others.push({ text, after: seen.at(-1) });
    }
    const outline = await focused.evaluate(
      (element) => getComputedStyle(element).outlineStyle,
    );
    expect(outline).toBe("solid");
  }
  expect(seen).toEqual(links);
  expect(others).toEqual([
    { text: "curl https://jeremiahcarreon.com", after: "Short version" },
    { text: "See what it prints", after: "Short version" },
  ]);
});
