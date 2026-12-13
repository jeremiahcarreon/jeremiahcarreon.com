import AxeBuilder from "@axe-core/playwright";
import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type Page,
} from "@playwright/test";

// When someone pastes this site's address into LinkedIn, Slack, or a
// chat, the app shows a title, a line of text, and a picture. These tests
// check what each page offers for that. They also check that the picture
// is what it claims to be: a photo of one page on this site.
//
// The picture is printed after the build, by `pnpm run print`. Run that
// before these tests.

const site = "https://jeremiahcarreon.com";
const WIDTH = 1200;
const HEIGHT = 630;

const alt =
  "A shipping label. From: Jeremiah Carreon. Southern California. Pacific time. Remote. Roles: Senior full-stack engineer, Forward deployed engineer, AI or solutions engineer. Full time or contract. jeremiahcarreon.com";

/** Every value a page gives for one preview tag. A tag given twice has two. */
const tag = (page: Page, name: string) =>
  page
    .locator(`meta[property="${name}"], meta[name="${name}"]`)
    .evaluateAll((tags) => tags.map((item) => item.getAttribute("content")));

/** The pages a visitor can be sent to: the ones the sitemap lists. */
async function listedPaths(request: APIRequestContext): Promise<string[]> {
  const xml = await (await request.get("/sitemap.xml")).text();
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
    (match) => new URL(match[1]).pathname,
  );
}

test.describe("the pages the sitemap lists", () => {
  test("include the home page and the short version, so the tests below have pages to check", async ({
    request,
  }) => {
    const paths = await listedPaths(request);
    expect(paths).toContain("/");
    expect(paths).toContain("/short");
  });

  test("each offer their own title and description", async ({
    page,
    request,
  }) => {
    for (const path of await listedPaths(request)) {
      await page.goto(path);
      const title = await page.title();
      const description = await page
        .locator('meta[name="description"]')
        .getAttribute("content");
      expect(title, path).not.toBe("");
      expect(description, path).not.toBeNull();
      expect(await tag(page, "og:title"), path).toEqual([title]);
      expect(await tag(page, "og:description"), path).toEqual([description]);
    }
  });

  test("each give their one true address", async ({ page, request }) => {
    for (const path of await listedPaths(request)) {
      await page.goto(path);
      const canonical = await page
        .locator('link[rel="canonical"]')
        .getAttribute("href");
      expect(canonical, path).toBe(`${site}${path}`);
      expect(await tag(page, "og:url"), path).toEqual([canonical]);
    }
  });

  test("each point at the site's one picture, by its full address, and give its size", async ({
    page,
    request,
  }) => {
    for (const path of await listedPaths(request)) {
      await page.goto(path);
      expect(await tag(page, "og:image"), path).toEqual([
        `${site}/link-preview.png`,
      ]);
      expect(await tag(page, "og:image:type"), path).toEqual(["image/png"]);
      expect(await tag(page, "og:image:width"), path).toEqual(["1200"]);
      expect(await tag(page, "og:image:height"), path).toEqual(["630"]);
    }
  });

  test("each say in words what the picture shows", async ({
    page,
    request,
  }) => {
    for (const path of await listedPaths(request)) {
      await page.goto(path);
      expect(await tag(page, "og:image:alt"), path).toEqual([alt]);
    }
  });

  test("each ask for the wide picture layout", async ({ page, request }) => {
    for (const path of await listedPaths(request)) {
      await page.goto(path);
      expect(await tag(page, "og:type"), path).toEqual(["website"]);
      expect(await tag(page, "twitter:card"), path).toEqual([
        "summary_large_image",
      ]);
    }
  });

  test("each carry the tags in the page as it is sent, where an app that runs no script can read them", async ({
    request,
  }) => {
    for (const path of await listedPaths(request)) {
      const html = await (await request.get(path)).text();
      expect(html, path).toMatch(
        /<meta\s+property="og:image"\s+content="https:\/\/jeremiahcarreon\.com\/link-preview\.png"\s*\/?>/,
      );
    }
  });
});

test.describe("a page that asks not to be listed", () => {
  // This one passes before any code is written, because no page has
  // preview tags yet. It pins that the 404 page never gains them.
  test("the page for an address that doesn't exist offers no preview", async ({
    page,
  }) => {
    const response = await page.goto("/no-such-page");
    expect(response?.status()).toBe(404);
    await expect(
      page.locator('meta[property^="og:"], meta[name^="twitter:"]'),
    ).toHaveCount(0);
  });

  test("the page the picture is a photo of offers no preview of its own", async ({
    page,
  }) => {
    const response = await page.goto("/link-preview");
    expect(response?.status()).toBe(200);
    await expect(
      page.locator('meta[property^="og:"], meta[name^="twitter:"]'),
    ).toHaveCount(0);
  });
});

/** The picture as the site serves it. Fails if it is not there as a PNG. */
async function servedPicture(request: APIRequestContext): Promise<Buffer> {
  const response = await request.get("/link-preview.png");
  expect(response.status(), "the status of /link-preview.png").toBe(200);
  expect(response.headers()["content-type"]).toBe("image/png");
  return response.body();
}

/** Opens the page the picture is a photo of, at the picture's own size. */
async function openPicturePage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  const response = await page.goto("/link-preview");
  expect(response?.status(), "the status of /link-preview").toBe(200);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

test.describe("the picture", () => {
  test("is served at /link-preview.png as a PNG", async ({ request }) => {
    const bytes = await servedPicture(request);
    // Every PNG starts with the same eight bytes.
    expect(bytes.subarray(0, 8).toString("latin1")).toBe("\x89PNG\r\n\x1a\n");
  });

  test("is 1,200 by 630 pixels, the size the preview tags give", async ({
    request,
  }) => {
    const bytes = await servedPicture(request);
    // The size is in the first block of the file, named IHDR.
    expect(bytes.subarray(12, 16).toString("latin1")).toBe("IHDR");
    expect(bytes.readUInt32BE(16)).toBe(WIDTH);
    expect(bytes.readUInt32BE(20)).toBe(HEIGHT);
  });

  test("weighs less than 150 KB", async ({ request }) => {
    const bytes = await servedPicture(request);
    test.info().annotations.push({
      type: "measured",
      description: `${String(bytes.length)} bytes`,
    });
    expect(bytes.length).toBeLessThan(150_000);
  });

  test("is not blank: dark ink on the paper, like the site", async ({
    page,
    request,
  }) => {
    const bytes = await servedPicture(request);
    // The pixels are read on an empty page. A page of the site would
    // refuse the picture in this form, because the site's policy allows
    // pictures from the site's own addresses only.
    await page.goto("about:blank");
    const share = await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const pen = canvas.getContext("2d");
      if (!pen) throw new Error("This browser gave no canvas.");
      pen.drawImage(image, 0, 0);
      const { data } = pen.getImageData(0, 0, image.width, image.height);
      let ink = 0;
      let paper = 0;
      for (let at = 0; at < data.length; at += 4) {
        const [red = 0, green = 0, blue = 0] = data.subarray(at, at + 3);
        if (red < 64 && green < 64 && blue < 64) ink += 1;
        // The paper is a warm off-white, a little low in blue.
        if (red > 232 && green > 226 && blue > 212) paper += 1;
      }
      const pixels = data.length / 4;
      return { ink: ink / pixels, paper: paper / pixels };
    }, bytes.toString("base64"));
    expect(share.paper).toBeGreaterThan(0.5);
    expect(share.ink).toBeGreaterThan(0.02);
  });

  test("is a photo of the page at /link-preview, as this browser draws it", async ({
    browser,
    request,
  }) => {
    const served = await servedPicture(request);
    const page = await openPicturePage(browser);
    const fresh = await page.screenshot({
      type: "png",
      clip: { x: 0, y: 0, width: WIDTH, height: HEIGHT },
      animations: "disabled",
      scale: "css",
    });
    // The two are compared on an empty page, for the same reason as in
    // the test above.
    const empty = await page.context().newPage();
    const result = await empty.evaluate(
      async ([first, second]) => {
        const read = async (base64: string | undefined) => {
          const image = new Image();
          image.src = `data:image/png;base64,${base64 ?? ""}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const pen = canvas.getContext("2d");
          if (!pen) throw new Error("This browser gave no canvas.");
          pen.drawImage(image, 0, 0);
          return pen.getImageData(0, 0, image.width, image.height);
        };
        const a = await read(first);
        const b = await read(second);
        if (a.width !== b.width || a.height !== b.height) {
          return { sameSize: false, differing: 1 };
        }
        let differing = 0;
        for (let at = 0; at < a.data.length; at += 4) {
          const apart = Math.max(
            Math.abs((a.data[at] ?? 0) - (b.data[at] ?? 0)),
            Math.abs((a.data[at + 1] ?? 0) - (b.data[at + 1] ?? 0)),
            Math.abs((a.data[at + 2] ?? 0) - (b.data[at + 2] ?? 0)),
          );
          if (apart > 32) differing += 1;
        }
        return { sameSize: true, differing: differing / (a.data.length / 4) };
      },
      [served.toString("base64"), fresh.toString("base64")],
    );
    expect(result.sameSize).toBe(true);
    // Both were drawn by the same browser, on the same machine, minutes
    // apart. Half a percent leaves room for a stray pixel and no more.
    expect(result.differing).toBeLessThan(0.005);
    await page.context().close();
  });
});

test.describe("the page the picture is a photo of", () => {
  const clean = (text: string | null) =>
    (text ?? "").replace(/\s+/g, " ").trim();
  // On the picture's page the name is the heading. On the home page it
  // is the top bar's first link, since the stage's headline took the
  // heading.
  const nameAndRoles = async (page: Page) => ({
    name: clean(
      await (
        page.url().endsWith("/link-preview")
          ? page.getByRole("heading", { level: 1 })
          : page.getByRole("banner").getByRole("link").first()
      ).textContent(),
    ),
    roles: (
      await page
        .getByRole("list", { name: "Roles" })
        .locator("li")
        .allTextContents()
    ).map(clean),
  });

  // The stage page was the home page until 8 December 2026. It still
  // shows the roles. The timeline that took the home page does not.
  test("shows the same name and roles as the stage page", async ({
    browser,
    page,
  }) => {
    await page.goto("/job/prior-authorization");
    const home = await nameAndRoles(page);
    expect(home.name).toBe("Jeremiah Carreon");
    expect(home.roles.length).toBe(3);
    const shown = await openPicturePage(browser);
    expect(await nameAndRoles(shown)).toEqual(home);
    await shown.context().close();
  });

  test("shows where I am, the terms, and the site's address", async ({
    browser,
  }) => {
    const shown = await openPicturePage(browser);
    await expect(
      shown.getByText("Southern California. Pacific time. Remote."),
    ).toBeVisible();
    await expect(shown.getByText("Full time or contract.")).toBeVisible();
    await expect(
      shown.getByText("jeremiahcarreon.com", { exact: true }),
    ).toBeVisible();
    await shown.context().close();
  });

  test("is 1,200 by 630 pixels exactly, with nothing cut off", async ({
    browser,
  }) => {
    const shown = await openPicturePage(browser);
    const sizes = await shown.evaluate(() => {
      const root = document.documentElement;
      const main = document.querySelector("main");
      if (!main) return { wide: 0, tall: 0, frame: [], cut: ["no main"] };
      const box = main.getBoundingClientRect();
      const cut = [...main.querySelectorAll("h1, li, p")]
        .filter((item) => {
          const at = item.getBoundingClientRect();
          return (
            item.scrollWidth > item.clientWidth ||
            at.left < box.left ||
            at.top < box.top ||
            at.right > box.right ||
            at.bottom > box.bottom
          );
        })
        .map((item) => item.textContent.trim());
      return {
        wide: root.scrollWidth,
        tall: root.scrollHeight,
        frame: [box.x, box.y, box.width, box.height],
        cut,
      };
    });
    expect(sizes.frame).toEqual([0, 0, WIDTH, HEIGHT]);
    expect(sizes.wide).toBe(WIDTH);
    expect(sizes.tall).toBe(HEIGHT);
    expect(sizes.cut).toEqual([]);
    await shown.context().close();
  });

  test("is drawn in the site's typeface, loaded", async ({ browser }) => {
    const shown = await openPicturePage(browser);
    const loaded = await shown.evaluate(() => {
      const families = new Set<string>();
      document.fonts.forEach((face) => {
        if (face.status === "loaded") {
          families.add(face.family.replaceAll('"', ""));
        }
      });
      return [...families];
    });
    expect(loaded).toEqual(["Newsreader"]);
    await shown.context().close();
  });

  test("asks search engines not to list it, and the sitemap leaves it out", async ({
    browser,
    request,
  }) => {
    const shown = await openPicturePage(browser);
    await expect(shown.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      "noindex",
    );
    await expect(shown.locator('link[rel="canonical"]')).toHaveCount(0);
    expect(await listedPaths(request)).not.toContain("/link-preview");
    await shown.context().close();
  });

  test("ships no JavaScript and no inline styles", async ({ browser }) => {
    const shown = await openPicturePage(browser);
    expect(await shown.locator("script").count()).toBe(0);
    expect(await shown.locator("style").count()).toBe(0);
    expect(await shown.locator("[style]").count()).toBe(0);
    await shown.context().close();
  });

  test("passes the accessibility rules", async ({ browser }) => {
    const shown = await openPicturePage(browser);
    const results = await new AxeBuilder({ page: shown })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
    await shown.context().close();
  });
});
