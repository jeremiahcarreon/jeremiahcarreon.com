import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

// The Journal look, picked by the owner on 11 December 2026: a paper
// notebook. Pen-blue ink, index cards that tilt a little, handwritten
// dates. timeline.spec.ts holds the line and its motion. This file holds
// the paper, the ink, the type, the cards, and the post page's look.

const PAPER = "rgb(244, 238, 225)";
const INK = "rgb(30, 36, 48)";
const PEN = "rgb(47, 77, 160)";
const CARD = "rgb(255, 253, 248)";
const CODE_PAPER = "rgb(239, 232, 216)";

const postsFolder = join(import.meta.dirname, "..", "src", "content", "posts");
const postFiles = readdirSync(postsFolder).filter((name) =>
  name.endsWith(".md"),
);
/** A post's front matter value, as written. */
const field = (text: string, name: string) => {
  const line = new RegExp(`^${name}: (.*)$`, "m").exec(text)?.[1] ?? "";
  return line.startsWith('"') ? (JSON.parse(line) as string) : line;
};
const posts = postFiles
  .map((name) => {
    const text = readFileSync(join(postsFolder, name), "utf8");
    const body = text.split(/^---$/m).slice(2).join("---").trim();
    return {
      slug: name.replace(/\.md$/, ""),
      date: field(text, "date"),
      year: field(text, "date").slice(0, 4),
      body,
    };
  })
  .filter((post) => post.body !== "");
const withCode = posts.find((post) => post.body.includes("```"));
if (!withCode) throw new Error("No post has a code block.");

// Every kind of page the site has.
const everyKind = [
  "/",
  `/posts/${withCode.slug}`,
  "/resume",
  "/job/sql-reporting",
  "/demo/prior-authorization",
  "/short",
  "/no-such-page",
];

const style = (page: Page, selector: string, name: string) =>
  page
    .locator(selector)
    .first()
    .evaluate(
      (element, property) =>
        getComputedStyle(element).getPropertyValue(property),
      name,
    );

/** The degrees a card is turned by, from its rotate property. */
const turnOf = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((all) =>
    all.map((element) => {
      const rotate = getComputedStyle(element).rotate;
      return rotate === "none" ? 0 : parseFloat(rotate);
    }),
  );

test.describe("the paper and the ink", () => {
  for (const path of everyKind) {
    test(`${path} is ink on paper, in Newsreader`, async ({ page }) => {
      await page.goto(path);
      expect(await style(page, "body", "background-color")).toBe(PAPER);
      expect(await style(page, "body", "color")).toBe(INK);
      expect(await style(page, "body", "font-family")).toMatch(/^Newsreader/);
    });
  }

  test("the home page has faint ruled lines, 38 pixels apart", async ({
    page,
  }) => {
    await page.goto("/");
    const image = await style(page, "body", "background-image");
    expect(image).toMatch(/repeating-linear-gradient/);
    expect(image).toContain("rgb(228, 219, 200)");
    expect(image).toContain("38px");
  });

  test("a post has no ruled lines behind its text", async ({ page }) => {
    await page.goto(`/posts/${withCode.slug}`);
    expect(await style(page, "body", "background-image")).toBe("none");
  });

  test("links are pen blue", async ({ page }) => {
    await page.goto(`/posts/${withCode.slug}`);
    expect(await style(page, ".post-back", "color")).toBe(PEN);
  });
});

test.describe("the handwriting", () => {
  for (const path of everyKind) {
    for (const width of [390, 1440]) {
      test(`${path} at ${String(width)} wide writes in Caveat only at 24 pixels or more`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(path);
        const small = await page.evaluate(() =>
          [...document.querySelectorAll("body *")]
            .filter((element) =>
              [...element.childNodes].some(
                (node) =>
                  node.nodeType === Node.TEXT_NODE &&
                  (node.textContent ?? "").trim() !== "",
              ),
            )
            .map((element) => getComputedStyle(element))
            .filter(
              (computed) =>
                computed.fontFamily.startsWith("Caveat") &&
                parseFloat(computed.fontSize) < 24,
            )
            .map((computed) => computed.fontSize),
        );
        expect(small).toEqual([]);
      });
    }
  }

  test("the fonts come from this site, and every one the first screen needs is loaded early", async ({
    page,
  }) => {
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    const preloaded = await page
      .locator('link[rel="preload"][as="font"]')
      .evaluateAll((all) =>
        all.map((link) => new URL((link as HTMLLinkElement).href).pathname),
      );
    expect(preloaded.length).toBeGreaterThan(0);
    // Every font loaded early is one the first screen uses.
    const used = await page.evaluate(() =>
      [...document.fonts]
        .filter((face) => face.status === "loaded")
        .map((face) => `${face.family} ${face.style} ${face.weight}`),
    );
    expect(used).toEqual(
      expect.arrayContaining([
        "Newsreader normal 400",
        "Newsreader normal 600",
        "Newsreader italic 400",
        "Caveat normal 700",
      ]),
    );
    for (const path of preloaded) {
      expect(path).toMatch(/^\/fonts\/(newsreader|caveat)-[\w-]+\.woff2$/);
    }
    // The home page has no code, so it never loads the code font.
    expect(used.some((face) => face.startsWith("JetBrains Mono"))).toBe(false);
  });
});

test.describe("the home page's top", () => {
  test("a handwritten line from the first year to today sits over my name, and my roles sit under it in italic", async ({
    page,
  }) => {
    // The first year of any entry, a marker with no body included. Job
    // markers start later than the early entries.
    const first = postFiles
      .map((name) =>
        field(readFileSync(join(postsFolder, name), "utf8"), "date").slice(
          0,
          4,
        ),
      )
      .sort()
      .at(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    const top = page.locator("[data-top]");
    const span = top.locator(".tl-span");
    await expect(span).toHaveText(`${first ?? ""} to today`);
    expect(await style(page, ".tl-span", "font-family")).toMatch(/^Caveat/);
    expect(await style(page, ".tl-span", "color")).toBe(PEN);
    const spanBox = await span.boundingBox();
    const nameBox = await top.locator("h1").boundingBox();
    expect((spanBox?.y ?? 0) + (spanBox?.height ?? 0)).toBeLessThanOrEqual(
      nameBox?.y ?? 0,
    );
    expect(await style(page, "[data-top] h1", "font-size")).toBe("66px");
    expect(await style(page, ".tl-line-one", "font-style")).toBe("italic");
    expect(await style(page, "[data-top]", "border-bottom-width")).toBe("2px");
    expect(await style(page, "[data-top]", "border-bottom-color")).toBe(INK);
  });

  test("a dark button jumps to the newest entry", async ({ page }) => {
    await page.goto("/");
    const button = page
      .locator("[data-top]")
      .getByRole("link", { name: "Jump to newest" });
    const newest = await page.locator("[data-event]").last().getAttribute("id");
    await expect(button).toHaveAttribute("href", `#${newest ?? ""}`);
    expect(
      await button.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      ),
    ).toBe(INK);
    await button.click();
    await expect(page.locator(`#${newest ?? ""}`)).toBeInViewport();
  });
});

test.describe("the cards", () => {
  test("each post is a card on its own paper, tilted a little, and not all the same way", async ({
    page,
  }) => {
    await page.goto("/");
    expect(await style(page, ".tl-card", "background-color")).toBe(CARD);
    const turns = await turnOf(page, ".tl-card");
    expect(turns.length).toBe(posts.length);
    for (const turn of turns) {
      expect(Math.abs(turn)).toBeLessThanOrEqual(0.7);
      expect(turn).not.toBe(0);
    }
    expect(new Set(turns).size).toBeGreaterThan(2);
  });

  test("a card straightens and lifts when the pointer is on it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    const card = page.locator(".tl-card").first();
    // The middle of the card. A tilted card's top edge moves when it
    // straightens, but its middle moves only when it lifts.
    const middle = async () => {
      const box = await card.boundingBox();
      return (box?.y ?? 0) + (box?.height ?? 0) / 2;
    };
    const resting = await middle();
    await card.hover();
    await expect
      .poll(() => card.evaluate((element) => getComputedStyle(element).rotate))
      .toMatch(/^(none|0deg)$/);
    await expect.poll(middle).toBeLessThan(resting - 1);
  });

  test("a card straightens when the keyboard reaches its link, and the focus is easy to see", async ({
    page,
  }) => {
    await page.goto("/");
    const card = page.locator(".tl-card").first();
    const link = card.getByRole("link", { name: "Read the full story" });
    await link.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(link).toBeFocused();
    await expect
      .poll(() => card.evaluate((element) => getComputedStyle(element).rotate))
      .toMatch(/^(none|0deg)$/);
    expect(
      await card.evaluate((element) => getComputedStyle(element).outlineStyle),
    ).toBe("solid");
    expect(
      await card.evaluate((element) => getComputedStyle(element).outlineColor),
    ).toBe(PEN);
  });

  test("a marker is a handwritten note on the paper, not a card, and the note itself is no link", async ({
    page,
  }) => {
    await page.goto("/");
    const notes = page.locator(".tl-note");
    const count = await notes.count();
    expect(count).toBeGreaterThan(0);
    for (let at = 0; at < count; at++) {
      const note = notes.nth(at);
      await expect(note.locator("xpath=ancestor::a")).toHaveCount(0);
      await expect(
        note.getByRole("link", { name: "Read the full story" }),
      ).toHaveCount(0);
      expect(
        await note.evaluate(
          (element) => getComputedStyle(element).backgroundColor,
        ),
      ).toBe("rgba(0, 0, 0, 0)");
      expect(
        await note
          .locator("h3")
          .evaluate((element) => getComputedStyle(element).fontFamily),
      ).toMatch(/^Caveat/);
    }
    await expect(page.locator("[data-event] .tl-card")).toHaveCount(
      posts.length,
    );
  });

  test("the date side shows the when in handwriting, and the chapter under it in italic", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    expect(await style(page, ".tl-date .tl-when", "font-family")).toMatch(
      /^Caveat/,
    );
    expect(await style(page, ".tl-date .tl-when", "font-size")).toBe("40px");
    expect(await style(page, ".tl-date .tl-when", "color")).toBe(PEN);
    const chapters = page.locator(".tl-date .tl-chapter-name");
    expect(await chapters.count()).toBeGreaterThan(0);
    expect(await style(page, ".tl-date .tl-chapter-name", "font-style")).toBe(
      "italic",
    );
  });

  test("the type sizes are the sketch's on a wide screen", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    expect(await style(page, ".tl-card h3", "font-size")).toBe("21px");
    expect(await style(page, ".tl-card .tl-summary", "font-size")).toBe("16px");
  });
});

test.describe("a post", () => {
  test("its date is handwritten in pen blue over the title, and the body is easy to read", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/posts/${withCode.slug}`);
    expect(await style(page, ".post-when", "font-family")).toMatch(/^Caveat/);
    expect(await style(page, ".post-when", "color")).toBe(PEN);
    expect(await style(page, ".post h1", "font-size")).toBe("42px");
    expect(await style(page, ".prose", "font-size")).toBe("20px");
    expect(await style(page, ".prose", "line-height")).toBe("32px");
  });

  test("code sits on darker paper with a thin border, in JetBrains Mono", async ({
    page,
  }) => {
    await page.goto(`/posts/${withCode.slug}`);
    expect(await style(page, ".prose pre", "background-color")).toBe(
      CODE_PAPER,
    );
    expect(await style(page, ".prose pre", "border-top-width")).toBe("1px");
    expect(await style(page, ".prose pre", "font-family")).toMatch(
      /^"?JetBrains Mono/,
    );
    expect(await style(page, ".prose pre", "font-size")).toBe("13.5px");
  });

  test("Earlier and Later are two cards, Earlier on the left and Later on the right, tilted opposite ways", async ({
    page,
  }) => {
    const sorted = [...posts].sort((a, b) => a.date.localeCompare(b.date));
    const inner = sorted[Math.floor(sorted.length / 2)];
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/posts/${inner.slug}`);
    const earlier = page.locator(".pager-earlier");
    const later = page.locator(".pager-later");
    const left = await earlier.boundingBox();
    const right = await later.boundingBox();
    expect((left?.x ?? 0) + (left?.width ?? 0)).toBeLessThan(right?.x ?? 0);
    expect(Math.abs((left?.y ?? 0) - (right?.y ?? 0))).toBeLessThan(8);
    const [earlierTurn] = await turnOf(page, ".pager-earlier");
    const [laterTurn] = await turnOf(page, ".pager-later");
    expect(earlierTurn).toBeLessThan(0);
    expect(laterTurn).toBeGreaterThan(0);
    for (const card of [earlier, later]) {
      expect(
        await card
          .locator(".pager-when")
          .evaluate((element) => getComputedStyle(element).fontFamily),
      ).toMatch(/^Caveat/);
      await expect(card.locator(".pager-title")).not.toBeEmpty();
      await expect(card.locator(".pager-summary")).not.toBeEmpty();
    }
  });

  test("on a phone the two cards stack", async ({ page }) => {
    const sorted = [...posts].sort((a, b) => a.date.localeCompare(b.date));
    const inner = sorted[Math.floor(sorted.length / 2)];
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/posts/${inner.slug}`);
    const top = await page.locator(".pager-earlier").boundingBox();
    const under = await page.locator(".pager-later").boundingBox();
    expect((top?.y ?? 0) + (top?.height ?? 0)).toBeLessThanOrEqual(
      under?.y ?? 0,
    );
  });
});
