import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { printedIn } from "../../tools/printed-commands.ts";

// The run zone of the home page's label. It prints one command, curl and
// the site's address, and it can show what that command prints: the plain
// text card.
//
// A browser can't run curl. So the page holds a copy of the card, made
// when the site is built by the code that makes /card.txt, and the
// browser's own open-and-close control shows it. No script is involved.
//
// The two blocks carry marks. After each deploy, and every day, CI reads
// them with tools/printed-commands.ts, runs the command against the live
// site on a clean machine, and compares what it prints with these lines.

const COMMAND = "curl https://jeremiahcarreon.com";
const NOTE =
  "This copy was made when the page was built, from the file curl gets. After every deploy, CI runs the command against the live site and compares.";

const widths = [
  { name: "phone", width: 375, height: 812 },
  { name: "tablet", width: 768, height: 1024 },
  { name: "desktop", width: 1440, height: 900 },
];

const zone = (page: Page) =>
  page.getByRole("group", { name: "See this site as plain text" });
const command = (page: Page) => zone(page).locator('[data-command="card"]');
const control = (page: Page) => zone(page).locator("summary");
const output = (page: Page) => zone(page).locator('[data-expect="card"]');

/** The card as the site serves it, without the line break at its end. */
async function cardLines(request: APIRequestContext): Promise<string> {
  const response = await request.get("/card.txt");
  expect(response.status()).toBe(200);
  const card = await response.text();
  expect(card.endsWith("\n")).toBe(true);
  return card.slice(0, -1);
}

const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

test.describe("the run zone on the home page", () => {
  test("prints the command that fetches this site as plain text", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(command(page)).toBeVisible();
    await expect(command(page)).toHaveText(COMMAND);
  });

  test("sits inside the label, after the summary and before the tracking strip", async ({
    page,
  }) => {
    await page.goto("/");
    const zones = await page
      .locator(".hero > .zone")
      .evaluateAll((found: Element[]) =>
        found.map((one) =>
          (one.getAttribute("class") ?? "").replace(/^zone /, ""),
        ),
      );
    expect(zones.slice(-3)).toEqual(["summary", "run", "strip"]);
  });

  test("what the command prints is closed at first, and one click shows it", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(output(page)).toBeHidden();
    await expect(zone(page).locator("details")).not.toHaveAttribute("open");
    await control(page).click();
    await expect(output(page)).toBeVisible();
    await expect(zone(page).locator("details")).toHaveAttribute("open");
  });

  test("the keyboard goes from the command to the control, and opens and closes it", async ({
    page,
  }) => {
    await page.goto("/");
    await command(page).focus();
    await page.keyboard.press("Tab");
    await expect(control(page)).toBeFocused();
    const outline = await control(page).evaluate(
      (element) => getComputedStyle(element).outlineStyle,
    );
    expect(outline).toBe("solid");
    await page.keyboard.press("Enter");
    await expect(output(page)).toBeVisible();
    // Opened, what it shows comes next: the link in the note, then the card.
    await page.keyboard.press("Tab");
    await expect(
      zone(page).getByRole("link", { name: "the file curl gets" }),
    ).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(output(page)).toBeFocused();
    await control(page).focus();
    await page.keyboard.press("Space");
    await expect(output(page)).toBeHidden();
  });

  test("works with JavaScript off", async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto("/");
    await expect(command(page)).toHaveText(COMMAND);
    await expect(output(page)).toBeHidden();
    await control(page).click();
    await expect(output(page)).toBeVisible();
    await context.close();
  });

  test("the control is the browser's own, and no script is asked for it", async ({
    page,
  }) => {
    // The page's one script is the build receipt's. It is blocked here,
    // so nothing but the browser can be opening the card.
    const blocked: string[] = [];
    await page.route("**/*.js", async (route) => {
      blocked.push(route.request().url());
      await route.abort();
    });
    await page.goto("/");
    await control(page).click();
    await expect(output(page)).toBeVisible();
    expect(blocked).toHaveLength(1);
    expect(await control(page).evaluate((element) => element.tagName)).toBe(
      "SUMMARY",
    );
  });

  test("the lines it shows are the text card, byte for byte", async ({
    page,
    request,
  }) => {
    const card = await cardLines(request);
    await page.goto("/");
    expect(await output(page).evaluate((block) => block.textContent)).toBe(
      card,
    );
    // Shown, it reads the same: every line, with its spaces.
    await control(page).click();
    expect(await output(page).innerText()).toBe(card);
  });

  test("says where the copy comes from, and links to the file itself", async ({
    page,
    request,
  }) => {
    await page.goto("/");
    await control(page).click();
    const note = zone(page).locator(".note");
    await expect(note).toBeVisible();
    expect((await note.innerText()).replace(/\s+/g, " ").trim()).toBe(NOTE);
    const link = zone(page).getByRole("link", { name: "the file curl gets" });
    await expect(link).toHaveAttribute("href", "/card.txt");
    const response = await request.get("/card.txt");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/^text\/plain/);
  });

  test("the control says what it does, and does not say that the command runs here", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(control(page)).toHaveText("See what it prints");
    expect(await zone(page).locator("summary").count()).toBe(1);
    // Nothing in the zone that can be pressed is named for running.
    const pressable = await zone(page)
      .locator("summary, button, a")
      .allTextContents();
    expect(pressable.length).toBeGreaterThan(0);
    for (const name of pressable) expect(name).not.toMatch(/\brun\b/i);
    expect(await zone(page).locator("button").count()).toBe(0);
  });
});

test.describe("the control's colors", () => {
  /** How far apart the words and their background are, as WCAG counts it. */
  const contrast = (page: Page) =>
    control(page).evaluate((element) => {
      const light = (color: string) => {
        const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? [])
          .slice(0, 3)
          .map((part) => {
            const value = Number(part) / 255;
            return value <= 0.04045
              ? value / 12.92
              : ((value + 0.055) / 1.055) ** 2.4;
          });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const style = getComputedStyle(element);
      const [low = 0, high = 0] = [
        light(style.color),
        light(style.backgroundColor),
      ].sort((a, b) => a - b);
      return (high + 0.05) / (low + 0.05);
    });

  test("its words stand out from its background, at rest and under the pointer", async ({
    page,
  }) => {
    await page.goto("/");
    await page.mouse.move(0, 0);
    // The design plan gives the signal color 4.8 to 1 against white.
    const resting = await contrast(page);
    expect(resting).toBeGreaterThanOrEqual(4.5);
    expect(resting).toBeLessThan(5.5);
    await control(page).hover();
    expect(await contrast(page)).toBeGreaterThanOrEqual(4.5);
  });
});

// After each deploy, and every day, a job reads the page's command out of
// its HTML and runs it. This holds the page and that tool together.
test.describe("the marks on the home page that a tool reads", () => {
  test("the tool reads the page, as it is served, into this one command and the card's lines", async ({
    request,
  }) => {
    const card = await cardLines(request);
    const response = await request.get("/");
    expect(response.status()).toBe(200);
    const found = printedIn(await response.text());
    if (!found.ok) throw new Error(found.why);
    expect(found.printed).toEqual([
      { id: "card", command: COMMAND, expect: card.split("\n") },
    ]);
    // The card ends with its rule, so the last expected line is not empty.
    expect(found.printed[0]?.expect.at(-1)).toMatch(/^=+$/);
  });

  test("each mark is on the page once", async ({ page }) => {
    await page.goto("/");
    for (const mark of ["data-command", "data-expect"]) {
      expect(
        await page
          .locator(`[${mark}]`)
          .evaluateAll(
            (found, name) =>
              found.map((block) => [block.tagName, block.getAttribute(name)]),
            mark,
          ),
      ).toEqual([["PRE", "card"]]);
    }
  });

  test("the only other pages that print a command for the tool are the verify page and the privacy note", async ({
    request,
  }) => {
    const sitemap = await (await request.get("/sitemap.xml")).text();
    const paths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      ([, address = ""]) => new URL(address).pathname,
    );
    expect(paths).toContain("/");
    expect(paths).toContain("/verify");
    expect(paths.length).toBeGreaterThan(3);
    const marked: string[] = [];
    for (const path of paths) {
      const html = await (await request.get(path)).text();
      if (/data-(command|expect)=/.test(html)) marked.push(path);
    }
    expect(marked.sort()).toEqual(["/", "/privacy", "/verify"]);
  });
});

for (const { name, width, height } of widths) {
  test.describe(`the run zone on a ${name}, ${String(width)} pixels wide`, () => {
    test.use({ viewport: { width, height } });

    test("does not scroll the page sideways, closed or open", async ({
      page,
    }) => {
      await page.goto("/");
      expect(await overflow(page)).toBe(0);
      await control(page).click();
      await expect(output(page)).toBeVisible();
      expect(await overflow(page)).toBe(0);
    });

    test("passes the accessibility rules for WCAG 2.2 AA with the zone open", async ({
      page,
    }) => {
      await page.goto("/");
      await control(page).click();
      await expect(output(page)).toBeVisible();
      // The pointer leaves the control, so it is checked as it rests.
      await page.mouse.move(0, 0);
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations).toEqual([]);
      // The checker calls words in their own background's color a thing
      // to review, and not a failure. Here that is held as a failure.
      const unsure = results.incomplete
        .filter((rule) => rule.id === "color-contrast")
        .flatMap((rule) => rule.nodes.map((node) => node.target.join(" ")));
      expect(unsure).toEqual([]);
    });

    test("the control is big enough to tap, and covers no part of the command", async ({
      page,
    }) => {
      await page.goto("/");
      const button = await control(page).boundingBox();
      const line = await command(page).boundingBox();
      if (button === null || line === null) throw new Error("Not on the page.");
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.width).toBeGreaterThanOrEqual(44);
      const apart =
        button.x >= line.x + line.width || button.y >= line.y + line.height;
      expect(apart).toBe(true);
      // Both stay inside the zone.
      const around = await zone(page).boundingBox();
      if (around === null) throw new Error("Not on the page.");
      for (const box of [button, line]) {
        expect(box.x).toBeGreaterThanOrEqual(around.x);
        expect(box.x + box.width).toBeLessThanOrEqual(around.x + around.width);
      }
    });

    test("open, what it shows stays above the tracking strip", async ({
      page,
    }) => {
      await page.goto("/");
      await control(page).click();
      const shown = await output(page).boundingBox();
      const strip = await page.locator(".hero > .zone.strip").boundingBox();
      if (shown === null || strip === null) throw new Error("Not on the page.");
      expect(shown.y + shown.height).toBeLessThanOrEqual(strip.y);
      // And the control stays where it was, above what it opened.
      const button = await control(page).boundingBox();
      expect(
        (button?.y ?? Infinity) + (button?.height ?? 0),
      ).toBeLessThanOrEqual(shown.y);
    });
  });
}

test.describe("the run zone's layout", () => {
  test("on a desktop the command and its control share a row, and the card needs no scroll of its own", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    const button = await control(page).boundingBox();
    const line = await command(page).boundingBox();
    if (button === null || line === null) throw new Error("Not on the page.");
    expect(Math.abs(button.y - line.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(button.height - line.height)).toBeLessThanOrEqual(1);
    expect(button.x).toBeGreaterThan(line.x + line.width);
    await control(page).click();
    const [inner, outer] = await output(page).evaluate((block) => [
      block.scrollWidth,
      block.clientWidth,
    ]);
    expect(inner).toBeLessThanOrEqual(outer);
    await context.close();
  });

  test("on a phone the control comes under the command, and the card scrolls inside its own block", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
    });
    const page = await context.newPage();
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    const button = await control(page).boundingBox();
    const line = await command(page).boundingBox();
    if (button === null || line === null) throw new Error("Not on the page.");
    expect(button.y).toBeGreaterThanOrEqual(line.y + line.height);
    // The command itself fits the phone on one line, without a scroll.
    const [wide, room] = await command(page).evaluate((block) => [
      block.scrollWidth,
      block.clientWidth,
    ]);
    expect(wide).toBeLessThanOrEqual(room);
    expect(line.height).toBeLessThan(50);
    await control(page).click();
    const [inner, outer] = await output(page).evaluate((block) => [
      block.scrollWidth,
      block.clientWidth,
    ]);
    expect(inner).toBeGreaterThan(outer);
    // The keyboard can reach the block, to scroll it.
    await expect(output(page)).toHaveAttribute("tabindex", "0");
    expect(await overflow(page)).toBe(0);
    await context.close();
  });

  test("on the narrowest phones, 320 pixels wide, nothing scrolls the page sideways", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 320, height: 640 },
    });
    const page = await context.newPage();
    await page.goto("/");
    // The command wraps here. It needs no scroll of its own.
    const [wide, room] = await command(page).evaluate((block) => [
      block.scrollWidth,
      block.clientWidth,
    ]);
    expect(wide).toBeLessThanOrEqual(room);
    await expect(command(page)).toHaveText(COMMAND);
    await control(page).click();
    await expect(output(page)).toBeVisible();
    expect(await overflow(page)).toBe(0);
    await context.close();
  });
});
