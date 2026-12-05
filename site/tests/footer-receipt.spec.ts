import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import { FORBIDDEN, REVIEW } from "./truth-rules";

// The build receipt at the foot of every page: a small label with the
// commit, the build time, and a QR code that opens the verify page. Its
// values have to be true, so these tests hold them against git, and two
// real readers scan the two codes.

const site = "https://jeremiahcarreon.com";
const repo = "https://github.com/jeremiahcarreon/jeremiahcarreon.com";

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

const commit = git("rev-parse", "HEAD");
const short = commit.slice(0, 7);

test.beforeAll(async () => {
  const require = createRequire(import.meta.url);
  const wasm = readFileSync(
    require.resolve("zxing-wasm/reader/zxing_reader.wasm"),
  );
  await prepareZXingModule({
    overrides: { wasmBinary: new Uint8Array(wasm).buffer },
    fireImmediately: true,
  });
});

/** The pages a visitor can be sent to: the ones the sitemap lists. */
async function listedPaths(request: APIRequestContext): Promise<string[]> {
  const xml = await (await request.get("/sitemap.xml")).text();
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
    (match) => new URL(match[1]).pathname,
  );
}

const foot = (page: Page) => page.getByRole("contentinfo");
const label = (page: Page) =>
  foot(page).getByRole("article", { name: "Build receipt" });

// The one page that takes the receipt as a line, so it stays one screen.
const ONE_LINE = "/short";

test.describe("the build receipt", () => {
  test("is at the foot of every page the sitemap lists, as a label, or as one line on the short version", async ({
    page,
    request,
  }) => {
    const paths = await listedPaths(request);
    expect(paths.length).toBeGreaterThanOrEqual(5);
    expect(paths).toContain(ONE_LINE);
    for (const path of paths) {
      await page.goto(path);
      await expect(foot(page), path).toHaveCount(1);
      await expect(label(page), path).toHaveCount(path === ONE_LINE ? 0 : 1);
      // Either way it names the commit, with a link to it.
      await expect(
        foot(page).getByRole("link", { name: short }).first(),
        path,
      ).toHaveAttribute("href", `${repo}/commit/${commit}`);
    }
  });

  test("is on the page for an address that doesn't exist, too", async ({
    page,
  }) => {
    const response = await page.goto("/no-such-page");
    expect(response?.status()).toBe(404);
    await expect(label(page)).toHaveCount(1);
  });

  test("is not on the page the link preview picture is a photo of", async ({
    page,
  }) => {
    await page.goto("/link-preview");
    await expect(foot(page)).toHaveCount(0);
  });

  test("says where the code is from, with a link to the repo", async ({
    page,
  }) => {
    await page.goto("/resume");
    await expect(
      label(page).getByRole("link", {
        name: "github.com/jeremiahcarreon/jeremiahcarreon.com",
      }),
    ).toHaveAttribute("href", repo);
  });

  test("names the commit the site was built from, short and whole", async ({
    page,
  }) => {
    await page.goto("/resume");
    const link = label(page).locator(".hri a");
    await expect(link).toHaveText(short);
    await expect(link).toHaveAttribute("href", `${repo}/commit/${commit}`);
    // The whole ID, in groups of four.
    const whole = (await label(page).locator(".sha").innerText()).replace(
      /\s+/g,
      "",
    );
    expect(whole).toBe(commit);
    await expect(label(page).locator(".sha span")).toHaveCount(10);
  });

  test("gives the build time in UTC, and it is recent", async ({ page }) => {
    await page.goto("/resume");
    const time = label(page).locator("time");
    const stamp = (await time.getAttribute("datetime")) ?? "";
    expect(stamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    const minutesAgo = (Date.now() - Date.parse(stamp)) / 60_000;
    expect(minutesAgo).toBeGreaterThanOrEqual(0);
    expect(minutesAgo).toBeLessThan(60);
    await expect(time).toContainText("UTC");
  });

  test("links to the CI run only when this repo's CI made the build", async ({
    page,
  }) => {
    await page.goto("/resume");
    await expect(label(page)).toHaveCount(1);
    const runId = process.env.GITHUB_RUN_ID ?? "";
    const byThisRepo =
      process.env.GITHUB_ACTIONS === "true" &&
      `https://github.com/${process.env.GITHUB_REPOSITORY ?? ""}` === repo;
    if (byThisRepo) {
      await expect(
        label(page).getByRole("link", { name: runId }),
      ).toHaveAttribute("href", `${repo}/actions/runs/${runId}`);
    } else {
      await expect(label(page).getByText("CI run")).toHaveCount(0);
    }
  });

  test("says so when the build holds changes that are not in the commit", async ({
    page,
  }) => {
    await page.goto("/resume");
    await expect(label(page)).toHaveCount(1);
    const dirty = git("status", "--porcelain") !== "";
    await expect(
      label(page).getByText("Built with changes that are not in this commit."),
    ).toHaveCount(dirty ? 1 : 0);
  });

  test("shows the same commit and the same time on every page", async ({
    page,
    request,
  }) => {
    const seen = new Set<string>();
    for (const path of await listedPaths(request)) {
      await page.goto(path);
      const stamp = await foot(page).locator("time").getAttribute("datetime");
      const href = await foot(page)
        .getByRole("link", { name: short })
        .first()
        .getAttribute("href");
      seen.add(`${stamp ?? "no time"} ${href ?? "no commit"}`);
    }
    expect([...seen]).toHaveLength(1);
  });
});

test.describe("the QR code on the receipt", () => {
  for (const { name, width, height, scale } of [
    { name: "a phone", width: 375, height: 812, scale: 1 },
    { name: "the narrowest phone", width: 320, height: 640, scale: 1 },
    { name: "a sharp phone screen", width: 375, height: 812, scale: 3 },
    { name: "a tablet", width: 768, height: 1024, scale: 2 },
    { name: "a desktop", width: 1440, height: 900, scale: 1 },
  ]) {
    test(`scans to the verify page's address on ${name}`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: scale,
      });
      const page = await context.newPage();
      await page.goto("/");
      const picture = await label(page).locator(".qr").screenshot();
      const found = await readBarcodes(new Uint8Array(picture), {
        formats: ["QRCode"],
      });
      expect(found.map((result) => result.text)).toEqual([`${site}/verify`]);
      await context.close();
    });
  }

  test("holds the address of a page that is really there", async ({
    request,
  }) => {
    const response = await request.get("/verify");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("text/html");
  });

  test("is drawn at its own size, 3 whole pixels per module, never scaled", async ({
    page,
  }) => {
    await page.goto("/");
    const code = label(page).locator(".qr");
    // 34 characters take a code of 29 modules. The quiet zone adds 4 on each side.
    const modules = 29 + 2 * 4;
    await expect(code).toHaveAttribute("width", String(modules * 3));
    await expect(code).toHaveAttribute("height", String(modules * 3));
    await expect(code).toHaveAttribute(
      "viewBox",
      `0 0 ${String(modules)} ${String(modules)}`,
    );
    const box = await code.boundingBox();
    expect(box?.width).toBe(modules * 3);
    expect(box?.height).toBe(modules * 3);
  });

  test("keeps its quiet zone inside the picture: the outer four modules are blank on every side", async ({
    page,
  }) => {
    await page.goto("/");
    const code = label(page).locator(".qr");
    // The dark modules are one path, moved in by the quiet zone.
    await expect(code.locator("path")).toHaveAttribute(
      "transform",
      "translate(4 4)",
    );
    const runs = await code
      .locator("path")
      .evaluate((path) =>
        [...(path.getAttribute("d") ?? "").matchAll(/M(\d+) (\d+)h(\d+)/g)].map(
          (run) => [Number(run[1]), Number(run[2]), Number(run[3])],
        ),
      );
    expect(runs.length).toBeGreaterThan(100);
    for (const [x, y, width] of runs) {
      expect(x + width).toBeLessThanOrEqual(29);
      expect(y).toBeLessThan(29);
    }
  });

  test("says what it holds, for a visitor who can't see it", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(
      label(page).getByRole("img", {
        name: "QR code. It opens the verify page of this site.",
      }),
    ).toBeVisible();
  });
});

test.describe("the barcode on the receipt", () => {
  for (const { name, width, height, scale } of [
    { name: "a phone", width: 375, height: 812, scale: 1 },
    { name: "the narrowest phone", width: 320, height: 640, scale: 1 },
    { name: "a sharp phone screen", width: 375, height: 812, scale: 3 },
    { name: "a desktop", width: 1440, height: 900, scale: 1 },
  ]) {
    test(`scans to the short commit ID on ${name}`, async ({ browser }) => {
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: scale,
      });
      const page = await context.newPage();
      await page.goto("/resume");
      const picture = await label(page).locator(".barcode").screenshot();
      const found = await readBarcodes(new Uint8Array(picture), {
        formats: ["Code128"],
      });
      expect(found.map((result) => result.text)).toEqual([short]);
      await context.close();
    });
  }

  test("is drawn at 2 whole pixels per module, and it fits inside its zone on the narrowest phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/resume");
    const barcode = label(page).locator(".barcode");
    const modules = 7 * 11 + 35 + 2 * 10;
    await expect(barcode).toHaveAttribute("width", String(modules * 2));
    const box = await barcode.boundingBox();
    const zone = await label(page).locator(".tracking").boundingBox();
    expect(box).not.toBeNull();
    expect(zone).not.toBeNull();
    expect(box?.width).toBe(modules * 2);
    expect(box?.x ?? 0).toBeGreaterThanOrEqual(zone?.x ?? Infinity);
    expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(
      (zone?.x ?? 0) + (zone?.width ?? 0),
    );
  });
});

test.describe("the words next to the receipt", () => {
  test("say how changes are reviewed in the words at the top of the rules file, on every page that has the label", async ({
    page,
    request,
  }) => {
    const rules = readFileSync(
      new URL("../../CLAUDE.md", import.meta.url),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(rules.split(" ## ")[0]).toContain(REVIEW);
    for (const path of await listedPaths(request)) {
      if (path === ONE_LINE) continue;
      await page.goto(path);
      const words = (await foot(page).innerText()).replace(/\s+/g, " ");
      expect(words, path).toContain(
        `An AI coding agent writes most of the code. ${REVIEW}`,
      );
      expect(
        FORBIDDEN.filter((pattern) => pattern.test(words)).map(String),
        path,
      ).toEqual([]);
    }
  });

  test("link to the site's pages and to my two profiles, and every page on this site is there", async ({
    page,
    request,
  }) => {
    await page.goto("/");
    const links = foot(page).getByRole("list").getByRole("link");
    await expect(links).toHaveText([
      "Resume",
      "Verify",
      "How this was built",
      "GitHub",
      "LinkedIn",
      "Privacy",
      "Short version",
    ]);
    const hrefs = await links.evaluateAll((found) =>
      found.map((link) => link.getAttribute("href") ?? ""),
    );
    expect(hrefs).toEqual([
      "/resume",
      "/verify",
      "/how-this-was-built",
      "https://github.com/jeremiahcarreon",
      "https://www.linkedin.com/in/jeremiah-carreon",
      "/privacy",
      "/short",
    ]);
    for (const href of hrefs.filter((link) => link.startsWith("/"))) {
      expect((await request.get(href)).status(), href).toBe(200);
    }
  });

  test("each link is tall enough to tap: 44 pixels or more", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/");
    const links = await foot(page).getByRole("list").getByRole("link").all();
    expect(links).toHaveLength(7);
    for (const link of links) {
      expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
  });
});

test.describe("the receipt as one line, on the short version", () => {
  test("names the commit and the build time, and points at the verify page", async ({
    page,
  }) => {
    await page.goto(ONE_LINE);
    await expect(foot(page).getByRole("link", { name: short })).toHaveAttribute(
      "href",
      `${repo}/commit/${commit}`,
    );
    await expect(foot(page).locator("time")).toContainText("UTC");
    await expect(
      foot(page).getByRole("link", { name: "Verify this site" }),
    ).toHaveAttribute("href", "/verify");
    // No code to scan here: neither picture is drawn.
    await expect(foot(page).locator("svg")).toHaveCount(0);
  });
});

test.describe("the receipt on any screen and on paper", () => {
  for (const width of [320, 375, 768, 1024, 1440]) {
    test(`fits a screen ${String(width)} pixels wide, with the label never wider than a shipping label`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      await page.evaluate(() => document.fonts.ready);
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
      const box = await label(page).boundingBox();
      expect(box).not.toBeNull();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? Infinity)).toBeLessThanOrEqual(
        width,
      );
      expect(box?.width ?? Infinity).toBeLessThanOrEqual(404);
    });
  }

  test("is left out on paper, so the resume prints as the resume", async ({
    page,
  }) => {
    await page.goto("/resume");
    await expect(foot(page)).toBeVisible();
    await page.emulateMedia({ media: "print" });
    await expect(foot(page)).toBeHidden();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });
});
