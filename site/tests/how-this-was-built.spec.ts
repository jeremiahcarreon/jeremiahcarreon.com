import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { expectOnlyTheReceiptScript } from "./one-script";
import { FORBIDDEN, MERGE, PLANTED, PRESSES, REVIEW } from "./truth-rules";

// The page that says how this site gets built. Its claims have to be
// true, so these tests hold each one against its source: the rules file,
// git's own history, and the folder of decision records.

const PATH = "/how-this-was-built";
const repo = "https://github.com/jeremiahcarreon/jeremiahcarreon.com";
const agent = "agent-jeremiah";
const top = join(import.meta.dirname, "..", "..");

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

/** Opens the page. The page for a missing address would not do. */
async function open(page: Page): Promise<void> {
  const response = await page.goto(PATH);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "How this was built",
  );
}

/** The page's words as a reader gets them, with every gap one space. */
async function wordsOf(page: Page): Promise<string> {
  const text = await page.getByRole("main").innerText();
  return text.replace(/\s+/g, " ");
}

const rules = () =>
  readFileSync(join(top, "CLAUDE.md"), "utf8").replace(/\s+/g, " ");

test.describe("the page on how this site was built", () => {
  test("has its own address, a title, and a description", async ({ page }) => {
    const response = await page.goto(PATH);
    expect(response?.status()).toBe(200);
    expect(new URL(page.url()).pathname).toBe(PATH);
    await expect(page).toHaveTitle("How this was built, Jeremiah Carreon");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "How this was built",
    );
    const description = await page
      .locator('meta[name="description"]')
      .getAttribute("content");
    expect(description?.length).toBeGreaterThan(50);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `https://jeremiahcarreon.com${PATH}`,
    );
  });

  test("is in the sitemap, and the top bar links to it", async ({
    page,
    request,
  }) => {
    const sitemap = await (await request.get("/sitemap.xml")).text();
    expect(sitemap).toContain(`<loc>https://jeremiahcarreon.com${PATH}</loc>`);
    await page.goto("/");
    await expect(
      page
        .getByRole("banner")
        .getByRole("link", { name: "How this was built" }),
    ).toHaveAttribute("href", PATH);
  });
});

test.describe("what the page says about review", () => {
  test("the rules file still opens with the words on review, and holds the rule on merging", () => {
    // If either changes in the rules, this fails, and the page has to
    // follow before the two tests below can mean anything.
    const first = rules().split(" ## ")[0];
    expect(first).toContain(REVIEW);
    expect(rules()).toContain(MERGE);
    expect(rules()).not.toMatch(PRESSES);
  });

  test("it uses the words at the top of the rules file, word for word", async ({
    page,
  }) => {
    await open(page);
    expect(await wordsOf(page)).toContain(REVIEW);
  });

  test("it says when changes merge, in the rules' own words, and holds none of the words taken out", async ({
    page,
  }) => {
    await open(page);
    expect(await wordsOf(page)).toContain(MERGE);
    expect(await wordsOf(page)).not.toMatch(PRESSES);
  });

  test("it says an AI coding agent writes the code, before anything else", async ({
    page,
  }) => {
    await open(page);
    const words = await wordsOf(page);
    const at = words.indexOf("An AI coding agent writes most of the code.");
    expect(at).toBeGreaterThan(-1);
    // Nothing but the page's heading and its field name comes before it.
    expect(at).toBeLessThan(60);
    expect(words.indexOf(REVIEW)).toBeGreaterThan(at);
  });

  test("the check for forbidden claims finds each kind when one is planted", () => {
    for (const planted of PLANTED) {
      expect(
        FORBIDDEN.some((pattern) => pattern.test(planted)),
        planted,
      ).toBe(true);
    }
    // The words the rules do allow must not trip it.
    for (const allowed of [REVIEW, MERGE]) {
      expect(
        FORBIDDEN.filter((pattern) => pattern.test(allowed)),
        allowed,
      ).toEqual([]);
    }
  });

  test("it never claims that I review every change, read every line, or wrote it by hand", async ({
    page,
  }) => {
    await open(page);
    const words = await wordsOf(page);
    expect(words.length).toBeGreaterThan(1000);
    expect(
      FORBIDDEN.filter((pattern) => pattern.test(words)).map(String),
    ).toEqual([]);
  });

  test("it says what the record can't show", async ({ page }) => {
    await open(page);
    expect(await wordsOf(page)).toContain(
      "The record can't show who pressed the button, or what I read.",
    );
  });
});

test.describe("the count of pull requests", () => {
  // Git's own answer, asked here and not taken from the site's code.
  const shallow = git("rev-parse", "--is-shallow-repository") === "true";
  const merges = git("log", "--first-parent", "--merges", "--format=%s", "HEAD")
    .split("\n")
    .filter((subject) =>
      new RegExp(`^Merge pull request #[1-9][0-9]* from ${agent}/\\S+$`).test(
        subject,
      ),
    );
  const count = merges.length;

  test("CI builds from the whole history, so the live page has its count", () => {
    if (process.env.GITHUB_ACTIONS === "true") expect(shallow).toBe(false);
    // 35 pull requests had merged when this test was written. Fewer
    // means the history this test reads is not the repo's.
    if (!shallow) expect(count).toBeGreaterThanOrEqual(35);
  });

  test("is the number of merges git finds on the main line, and no other number", async ({
    page,
  }) => {
    await open(page);
    const field = page.getByRole("group", { name: "Pull requests merged" });
    if (shallow) {
      await expect(field).toHaveCount(0);
      return;
    }
    await expect(field.getByRole("link")).toHaveText(String(count));
  });

  test("links to GitHub's own list of them", async ({ page }) => {
    test.skip(shallow, "A shallow clone has no count to link.");
    await open(page);
    const field = page.getByRole("group", { name: "Pull requests merged" });
    await expect(field.getByRole("link")).toHaveAttribute(
      "href",
      `${repo}/pulls?q=is%3Apr+is%3Amerged+author%3A${agent}`,
    );
  });

  test("links to my first commit, the one the main line starts from", async ({
    page,
  }) => {
    test.skip(shallow, "A shallow clone can't name the first commit.");
    const roots = git("rev-list", "--max-parents=0", "--first-parent", "HEAD");
    expect(roots).toMatch(/^[0-9a-f]{40}$/);
    await open(page);
    await expect(
      page.getByRole("main").getByRole("link", { name: "my first commit" }),
    ).toHaveAttribute("href", `${repo}/commit/${roots}`);
  });

  test("gives no count of changes sent back, and says why", async ({
    page,
  }) => {
    await open(page);
    const about = page
      .getByRole("main")
      .locator("p")
      .filter({ hasText: "sent back" });
    await expect(about).toHaveCount(1);
    const words = (await about.innerText()).replace(/\s+/g, " ");
    expect(words).toContain("I can't show a count of the changes I sent back.");
    expect(words).toContain("GitHub holds no count");
    // A number is measured or it doesn't appear. This one can't be.
    expect(words).not.toMatch(/\d/);
  });
});

test.describe("the decision records", () => {
  /** The records in the repo, read here from the folder itself. */
  const folder = join(top, "docs", "adr");
  const inRepo = readdirSync(folder)
    .filter((name) => /^\d{4}-.*\.md$/.test(name))
    .sort()
    .map((name) => {
      const heading = readFileSync(join(folder, name), "utf8").split("\n")[0];
      const found = /^# (\d+)\. (.+)$/.exec(heading);
      if (found === null) throw new Error(`${name} has no heading to read.`);
      return { name, number: found[1], title: found[2] };
    });

  test("the test reads the folder: the first record is there, and so are 19 or more", () => {
    expect(inRepo[0]).toEqual({
      name: "0001-astro-and-vue-on-cloudflare-workers.md",
      number: "1",
      title: "Astro and Vue on Cloudflare Workers",
    });
    expect(inRepo.length).toBeGreaterThanOrEqual(19);
  });

  test("are all listed, each by its number and its title, in order", async ({
    page,
  }) => {
    await open(page);
    const rows = page
      .getByRole("table", { name: "Decision records" })
      .locator("tbody tr");
    await expect(rows).toHaveCount(inRepo.length);
    const listed = await rows.evaluateAll((found) =>
      found.map((row) =>
        [...row.querySelectorAll("th, td")].map((cell) =>
          cell.textContent.trim(),
        ),
      ),
    );
    expect(listed).toEqual(
      inRepo.map((record) => [record.number.padStart(2, "0"), record.title]),
    );
  });

  test("each link goes to its file in the repo, at the commit the site was built from", async ({
    page,
  }) => {
    const commit = git("rev-parse", "HEAD");
    await open(page);
    const links = await page
      .getByRole("table", { name: "Decision records" })
      .getByRole("link")
      .evaluateAll((found) => found.map((link) => link.getAttribute("href")));
    expect(links).toEqual(
      inRepo.map((record) => `${repo}/blob/${commit}/docs/adr/${record.name}`),
    );
    for (const record of inRepo) {
      expect(existsSync(join(folder, record.name)), record.name).toBe(true);
    }
  });

  test("the count in the label is the number of rows", async ({ page }) => {
    await open(page);
    await expect(
      page.getByRole("group", { name: "Decision records" }).getByRole("link"),
    ).toHaveText(String(inRepo.length));
  });
});

test.describe("the open offer", () => {
  test("is the last thing on the page: pick any file, and I'll walk you through it", async ({
    page,
  }) => {
    await open(page);
    const words = await wordsOf(page);
    const offer =
      "Pick any file in the repo, and I'll walk you through it on a call.";
    const at = words.indexOf(offer);
    expect(at).toBeGreaterThan(-1);
    // Only the way to take it up comes after it.
    expect(words.slice(at + offer.length).trim()).toBe(
      "me@jeremiahcarreon.com",
    );
  });

  test("comes with my public email address, and it is the page's last link", async ({
    page,
  }) => {
    await open(page);
    const last = page.getByRole("main").getByRole("link").last();
    await expect(last).toHaveText("me@jeremiahcarreon.com");
    await expect(last).toHaveAttribute("href", "mailto:me@jeremiahcarreon.com");
  });
});

test.describe("the page's links", () => {
  test("every link that leaves the site goes to this repo, or to the agent's account", async ({
    page,
  }) => {
    await open(page);
    const hrefs = await page
      .getByRole("main")
      .getByRole("link")
      .evaluateAll((found) =>
        found.map((link) => link.getAttribute("href") ?? ""),
      );
    expect(hrefs.length).toBeGreaterThan(20);
    const leaving = hrefs.filter(
      (href) =>
        !href.startsWith("/") &&
        !href.startsWith("#") &&
        !href.startsWith("mailto:"),
    );
    expect(leaving.length).toBeGreaterThan(20);
    for (const href of leaving) {
      expect(
        href === `https://github.com/${agent}` ||
          href === repo ||
          href.startsWith(`${repo}/`),
        href,
      ).toBe(true);
    }
  });

  test("each file it points at is in the repo", async ({ page }) => {
    const commit = git("rev-parse", "HEAD");
    await open(page);
    const hrefs = await page
      .getByRole("main")
      .getByRole("link")
      .evaluateAll((found) =>
        found.map((link) => link.getAttribute("href") ?? ""),
      );
    const files = hrefs
      .filter((href) => href.startsWith(`${repo}/blob/`))
      .map((href) => href.slice(`${repo}/blob/`.length));
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      // Each is pinned to the built commit, so the link can't rot.
      expect(file.startsWith(`${commit}/`), file).toBe(true);
      expect(existsSync(join(top, file.slice(commit.length + 1))), file).toBe(
        true,
      );
    }
    // The rules, the architecture note, and the agent's machine are there.
    for (const wanted of [
      "CLAUDE.md",
      "docs/architecture.md",
      "docs/agent-machine.md",
    ]) {
      expect(files).toContain(`${commit}/${wanted}`);
    }
  });

  test("the keyboard reaches every link in page order, and focus is visible", async ({
    page,
  }) => {
    await open(page);
    const links = await page.getByRole("link").allTextContents();
    const seen: string[] = [];
    for (let step = 0; step < links.length; step++) {
      await page.keyboard.press("Tab");
      const focused = page.locator(":focus-visible");
      await expect(focused).toHaveCount(1);
      seen.push((await focused.textContent()) ?? "");
      const outline = await focused.evaluate(
        (element) => getComputedStyle(element).outlineStyle,
      );
      expect(outline).toBe("solid");
    }
    expect(seen).toEqual(links);
  });
});

test.describe("the page on any screen", () => {
  for (const width of [320, 375, 768, 1440]) {
    test(`does not scroll sideways at ${String(width)} pixels wide`, async ({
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

  test("on paper, the top bar is left out and the words stay", async ({
    page,
  }) => {
    await open(page);
    await expect(page.getByRole("banner")).toBeVisible();
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("banner")).toBeHidden();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});
