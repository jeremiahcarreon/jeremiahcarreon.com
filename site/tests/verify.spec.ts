import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectOnlyTheReceiptScript } from "./one-script";
import {
  describeChecks,
  keyFacts,
  TOOLS,
  type Check,
} from "../src/lib/verify-info";
import { printedIn } from "../../tools/printed-commands.ts";
import { FORBIDDEN, REVIEW } from "./truth-rules";

// The verify page: six checks, each with what it proves, what it doesn't,
// and a command a visitor can run.
//
// The commands themselves are tested where they are made. The tests in
// src/lib/verify-commands.test.ts run each one exactly as printed, with a
// stand-in for the network. These tests hold that the page prints what
// that code makes for this build, letter for letter.

const PATH = "/verify";
const site = "https://jeremiahcarreon.com";
const repo = "https://github.com/jeremiahcarreon/jeremiahcarreon.com";
const agent = "agent-jeremiah";
const top = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(top, path), "utf8");

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

// What this build is, asked of git here and not taken from the site's
// code. A build counts as one from the main line when the commit is the
// merge of a pull request from the agent's account, the whole history is
// there, and the files hold nothing else.
const commit = git("rev-parse", "HEAD");
const subject = git("log", "-1", "--format=%s", "HEAD");
const parents = git("log", "-1", "--format=%P", "HEAD").split(" ");
const merged = new RegExp(
  `^Merge pull request #([1-9][0-9]*) from ${agent}/\\S+$`,
).exec(subject);
const merge =
  merged !== null &&
  parents.length === 2 &&
  git("rev-parse", "--is-shallow-repository") === "false" &&
  git("status", "--porcelain") === ""
    ? { number: Number(merged[1]), head: parents[1] }
    : undefined;

/** The checks as the site's code makes them for this build. */
const checks: Check[] = describeChecks({
  site,
  repo,
  agent,
  commit,
  merge,
  signingKey: read("data/signing-key.pub"),
  purpose: "jeremiahcarreon.com",
  headersFile: read("site/public/_headers"),
});

/** Opens the page. The page for a missing address would not do. */
async function open(page: Page): Promise<void> {
  const response = await page.goto(PATH);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Verify this site",
  );
}

/** The part of the page that holds one check. */
const part = (page: Page, check: Check): Locator =>
  page.getByRole("region", {
    name: `${String(checks.indexOf(check) + 1)}. ${check.title}`,
  });

/** A block's text as a visitor would copy it. */
const textOf = async (block: Locator) =>
  (await block.evaluate((element) => element.textContent)).replace(/\n$/, "");

test.describe("the verify page", () => {
  test("has its own address, a title, and a description", async ({ page }) => {
    await open(page);
    expect(new URL(page.url()).pathname).toBe(PATH);
    await expect(page).toHaveTitle("Verify this site, Jeremiah Carreon");
    const description = await page
      .locator('meta[name="description"]')
      .getAttribute("content");
    expect(description?.length).toBeGreaterThan(50);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `${site}${PATH}`,
    );
  });

  test("is in the sitemap, and the top bar links to it", async ({
    page,
    request,
  }) => {
    const sitemap = await (await request.get("/sitemap.xml")).text();
    expect(sitemap).toContain(`<loc>${site}${PATH}</loc>`);
    await page.goto("/");
    await expect(
      page.getByRole("banner").getByRole("link", { name: "Verify" }),
    ).toHaveAttribute("href", PATH);
  });

  test("the page on how this was built points to it", async ({ page }) => {
    await page.goto("/how-this-was-built");
    await expect(
      page
        .getByRole("main")
        .getByRole("link", { name: "the verify page", exact: true }),
    ).toHaveAttribute("href", PATH);
  });

  test("names the commit this copy was built from, with a link to it", async ({
    page,
  }) => {
    await open(page);
    const link = page
      .getByRole("group", { name: "Built from commit" })
      .getByRole("link");
    await expect(link).toHaveText(commit);
    await expect(link).toHaveAttribute("href", `${repo}/commit/${commit}`);
  });

  test("says what a visitor needs before they start: the tools, one empty folder, and no login", async ({
    page,
  }) => {
    await open(page);
    expect(TOOLS.length).toBeGreaterThan(0);
    const before = page.getByRole("group", { name: "Before you start" });
    await expect(before.locator("code")).toHaveText([...TOOLS]);
    await expect(before).toContainText("in one empty folder, in order");
    await expect(before).toContainText("None of them needs a login.");
  });
});

test.describe("the six checks on the page", () => {
  test("the site's code makes six, so the tests below have something to hold the page against", () => {
    expect(checks.map((check) => check.id)).toEqual([
      "source",
      "build",
      "live-files",
      "identity",
      "review",
      "headers",
    ]);
  });

  test("are all there, in order, each under its number and name", async ({
    page,
  }) => {
    await open(page);
    await expect(
      page.getByRole("main").getByRole("heading", { level: 2 }),
    ).toHaveText(
      checks.map((check, at) => `${String(at + 1)}. ${check.title}`),
    );
    for (const check of checks) await expect(part(page, check)).toBeVisible();
  });

  test("each say what they prove and what they don't, in the words the site's code holds", async ({
    page,
  }) => {
    await open(page);
    for (const check of checks) {
      const terms = part(page, check).locator("dl > div");
      await expect(terms.locator("dt")).toHaveText([
        "What it proves",
        "What it doesn't",
      ]);
      await expect(terms.locator("dd")).toHaveText([
        check.proves,
        check.doesNot,
      ]);
    }
  });

  test("each print their command exactly as the site's code makes it for this build, or say why there is none", async ({
    page,
  }) => {
    await open(page);
    for (const check of checks) {
      const command = part(page, check).getByRole("group", {
        name: "Run this",
      });
      if (check.command === undefined) {
        await expect(command, check.id).toHaveCount(0);
        await expect(part(page, check), check.id).toContainText(
          check.missing ?? "No reason was given.",
        );
        continue;
      }
      expect(await textOf(command.locator("pre")), check.id).toBe(
        check.command,
      );
    }
  });

  test("each print the lines to expect, exactly as the site's code holds them", async ({
    page,
  }) => {
    await open(page);
    for (const check of checks) {
      const expected = part(page, check).getByRole("group", {
        name: "You should see",
      });
      if (check.command === undefined) {
        await expect(expected, check.id).toHaveCount(0);
        continue;
      }
      expect(await textOf(expected.locator("pre")), check.id).toBe(
        check.expect.join("\n"),
      );
    }
  });

  test("the two checks that need no package have their commands in every build", async ({
    page,
  }) => {
    await open(page);
    for (const id of ["identity", "headers"]) {
      const check = checks.find((item) => item.id === id);
      if (check === undefined)
        throw new Error(`There is no check named ${id}.`);
      expect(typeof check.command, id).toBe("string");
      await expect(
        part(page, check).getByRole("group", { name: "Run this" }),
        id,
      ).toHaveCount(1);
    }
    // The identity check expects my real key, the one the statement names.
    const { fingerprint } = keyFacts(read("data/signing-key.pub"));
    expect(read("site/public/proof.txt")).toContain(fingerprint);
    await expect(page.getByRole("main")).toContainText(
      `with ED25519 key ${fingerprint}`,
    );
  });

  test("a copy that was not built from the main line says so, and the live one names its pull request", async ({
    page,
  }) => {
    await open(page);
    const note = page.getByText(
      "This copy of the site was not built from a merge on the main line.",
      { exact: true },
    );
    if (merge === undefined) {
      await expect(note).toBeVisible();
      expect(
        checks.filter((check) => check.command === undefined).map((c) => c.id),
      ).toEqual(["source", "build", "live-files", "review"]);
      return;
    }
    await expect(note).toHaveCount(0);
    expect(checks.every((check) => check.command !== undefined)).toBe(true);
    await expect(
      page.getByRole("main").getByRole("link", {
        name: `pull request ${String(merge.number)}`,
      }),
    ).toHaveAttribute("href", `${repo}/pull/${String(merge.number)}`);
  });

  test("a command block can be scrolled with the keyboard, and says what it is", async ({
    page,
  }) => {
    await open(page);
    const blocks = page.getByRole("main").locator("pre");
    expect(await blocks.count()).toBeGreaterThanOrEqual(4);
    for (const block of await blocks.all()) {
      await expect(block).toHaveAttribute("tabindex", "0");
    }
  });
});

test.describe("the hint under the live files check", () => {
  const WHY =
    "Each request asks for HTML, because a plain curl at this site's front door gets the text card.";

  test("says why each request asks for HTML, wherever the command is printed", async ({
    page,
  }) => {
    await open(page);
    const part = page.locator("section.part", {
      has: page.getByRole("heading", { name: "Live files" }),
    });
    await expect(part).toHaveCount(1);
    const printed = checks.find((check) => check.id === "live-files");
    if (printed?.command === undefined) {
      // A copy that is not from the main line prints no command here.
      await expect(part.getByText(WHY)).toHaveCount(0);
      return;
    }
    expect(printed.command).toContain("-H 'Accept: text/html'");
    await expect(part.getByText(WHY)).toBeVisible();
  });
});

// After each deploy, a job reads this page's commands out of its HTML and
// runs them. tools/printed-commands.ts is what reads them. This holds the
// page and that tool together.
test.describe("the marks on the page that a tool reads", () => {
  test("the tool reads the page, as it is served, into exactly the commands and lines the site's code makes", async ({
    request,
  }) => {
    const response = await request.get(PATH);
    expect(response.status()).toBe(200);
    const found = printedIn(await response.text());
    if (!found.ok) throw new Error(found.why);
    expect(found.printed).toEqual(
      checks
        .filter((check) => check.command !== undefined)
        .map((check) => ({
          id: check.id,
          command: check.command,
          expect: check.expect,
        })),
    );
    // Two in every build. Six when the build is from the main line.
    expect(found.printed).toHaveLength(merge === undefined ? 2 : 6);
  });

  test("each block carries its check's name once, and no other block carries a mark", async ({
    page,
  }) => {
    await open(page);
    const printed = checks.filter((check) => check.command !== undefined);
    for (const mark of ["data-command", "data-expect"]) {
      expect(
        await page
          .locator(`[${mark}]`)
          .evaluateAll(
            (found, name) =>
              found.map((block) => [block.tagName, block.getAttribute(name)]),
            mark,
          ),
      ).toEqual(printed.map((check) => ["PRE", check.id]));
    }
  });
});

test.describe("what the verify page says about review", () => {
  test("the rules file still opens with the words on review", () => {
    expect(read("CLAUDE.md").replace(/\s+/g, " ").split(" ## ")[0]).toContain(
      REVIEW,
    );
  });

  test("the review check uses those words, word for word", async ({ page }) => {
    await open(page);
    const review = checks.find((check) => check.id === "review");
    if (review === undefined) throw new Error("There is no review check.");
    await expect(part(page, review)).toContainText(REVIEW);
  });

  test("the page never claims that I review every change, read every line, or wrote it by hand", async ({
    page,
  }) => {
    await open(page);
    const words = (await page.getByRole("main").innerText()).replace(
      /\s+/g,
      " ",
    );
    expect(words.length).toBeGreaterThan(1500);
    expect(
      FORBIDDEN.filter((pattern) => pattern.test(words)).map(String),
    ).toEqual([]);
  });
});

test.describe("the verify page's links", () => {
  test("the headers check links to a public scanner, set to scan this site", async ({
    page,
  }) => {
    await open(page);
    const headers = checks.find((check) => check.id === "headers");
    if (headers === undefined) throw new Error("There is no headers check.");
    await expect(
      part(page, headers).getByRole("link", {
        name: "Scan this site with Mozilla's HTTP Observatory",
      }),
    ).toHaveAttribute(
      "href",
      "https://developer.mozilla.org/en-US/observatory/analyze?host=jeremiahcarreon.com",
    );
  });

  test("every link that leaves the site goes to this repo or to that scanner", async ({
    page,
  }) => {
    await open(page);
    const hrefs = await page
      .getByRole("main")
      .getByRole("link")
      .evaluateAll((found) =>
        found.map((link) => link.getAttribute("href") ?? ""),
      );
    const leaving = hrefs.filter(
      (href) => !href.startsWith("/") && !href.startsWith("#"),
    );
    expect(leaving.length).toBeGreaterThanOrEqual(2);
    for (const href of leaving) {
      expect(
        href === repo ||
          href.startsWith(`${repo}/`) ||
          href.startsWith("https://developer.mozilla.org/en-US/observatory/"),
        href,
      ).toBe(true);
    }
  });

  test("the keyboard reaches every link and every command block in page order, and focus is visible", async ({
    page,
  }) => {
    await open(page);
    const stops = await page
      .locator('a[href], pre[tabindex="0"]')
      .evaluateAll((found) =>
        found
          .filter((element) => element.getClientRects().length > 0)
          .map((element) => element.textContent),
      );
    expect(stops.length).toBeGreaterThan(8);
    const seen: string[] = [];
    for (let step = 0; step < stops.length; step++) {
      await page.keyboard.press("Tab");
      const focused = page.locator(":focus-visible");
      await expect(focused).toHaveCount(1);
      seen.push(await focused.evaluate((element) => element.textContent));
      const outline = await focused.evaluate(
        (element) => getComputedStyle(element).outlineStyle,
      );
      expect(outline).toBe("solid");
    }
    expect(seen).toEqual(stops);
  });
});

test.describe("the verify page on any screen", () => {
  for (const width of [320, 375, 768, 1440]) {
    test(`does not scroll sideways at ${String(width)} pixels wide, though a long command scrolls in its own block`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await open(page);
      await page.evaluate(() => document.fonts.ready);
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
      // No block is wider than the screen it is on.
      for (const block of await page.getByRole("main").locator("pre").all()) {
        const box = await block.boundingBox();
        expect(box).not.toBeNull();
        expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(
          width,
        );
      }
    });
  }

  for (const width of [375, 768, 1440]) {
    test(`passes the accessibility rules at ${String(width)} pixels wide`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page);
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations).toEqual([]);
    });
  }

  test("ships one script, the build receipt's, no inline styles, and uses the site's fonts", async ({
    page,
  }) => {
    const scripts: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "script") scripts.push(request.url());
    });
    await open(page);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState("networkidle");
    expect(scripts).toHaveLength(1);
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

  for (const width of [1024, 1280, 1440]) {
    test(`on a screen ${String(width)} pixels wide, no command needs to scroll sideways`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await open(page);
      await page.evaluate(() => document.fonts.ready);
      const blocks = page
        .getByRole("main")
        .getByRole("group", { name: "Run this" })
        .locator("pre");
      expect(await blocks.count()).toBeGreaterThanOrEqual(2);
      const hidden = await blocks.evaluateAll((found) =>
        found.map((block) => block.scrollWidth - block.clientWidth),
      );
      expect(hidden.filter((pixels) => pixels > 0)).toEqual([]);
    });
  }

  test("a command is set in the site's code face, on a shaded block marked as something to run", async ({
    page,
  }) => {
    await open(page);
    const block = page
      .getByRole("main")
      .getByRole("group", { name: "Run this" })
      .first()
      .locator("pre");
    const style = await block.evaluate((element) => {
      const computed = getComputedStyle(element);
      return {
        font: computed.fontFamily,
        background: computed.backgroundColor,
        mark: computed.borderLeftColor,
        scroll: computed.overflowX,
        wrap: computed.whiteSpace,
      };
    });
    expect(style.font).toContain("OCR B");
    // Liner gray, with the signal orange that marks something you can run.
    expect(style.background).toBe("rgb(238, 238, 234)");
    expect(style.mark).toBe("rgb(212, 56, 13)");
    // A command is never wrapped or cut. A long line scrolls.
    expect(style.scroll).toBe("auto");
    expect(style.wrap).toBe("pre");
  });

  test("on paper, the top bar is left out and the commands stay", async ({
    page,
  }) => {
    await open(page);
    await expect(page.getByRole("banner")).toBeVisible();
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("banner")).toBeHidden();
    await expect(
      page.getByRole("main").getByRole("group", { name: "Run this" }).first(),
    ).toBeVisible();
  });
});
