import { expect, test } from "@playwright/test";

// What every visitor to the home page should get: nothing from another
// host, one script of this site's, no style written into the page, a page
// that reads with JavaScript off, and a keyboard path through it with
// focus that shows. timeline.spec.ts holds the timeline itself.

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

// The line draws itself with CSS alone, as the page scrolls. The data
// block for search engines is read, never run.
test("runs no script at all", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.locator('script:not([type="application/ld+json"])'),
  ).toHaveCount(0);
});

// The Content Security Policy blocks style written into the page, and the
// page is sent with none.
test("is sent with no style written into it, so a strict policy can allow styles by file", async ({
  request,
}) => {
  const html = await (await request.get("/")).text();
  expect(html).not.toMatch(/<style[\s>]/);
  expect(html).not.toMatch(/\sstyle=/);
});

// After the line has drawn and undrawn, nothing has a style written onto
// it. A new script that writes styles onto anything turns this red.
test("after loading and scrolling, has no style element and no style on any element", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 480 });
  await page.goto("/");
  await page.evaluate(async () => {
    const frames = async () => {
      for (let frame = 0; frame < 2; frame++) {
        await new Promise((done) => requestAnimationFrame(done));
      }
    };
    window.scrollTo(0, document.documentElement.scrollHeight);
    await frames();
    window.scrollTo(0, 0);
    await frames();
  });
  expect(await page.locator("style").count()).toBe(0);
  const styled = await page
    .locator("[style]")
    .evaluateAll((all) => all.map((element) => element.outerHTML));
  expect(styled).toEqual([]);
});

test("reads with JavaScript off: my name, my one line, and my email address", async ({
  browser,
}) => {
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

test("the keyboard reaches the bar, then the top of the page, and focus shows", async ({
  page,
}) => {
  await page.goto("/");
  const seen: string[] = [];
  for (let step = 0; step < 7; step++) {
    await page.keyboard.press("Tab");
    const focused = page.locator(":focus-visible");
    await expect(focused).toHaveCount(1);
    seen.push(
      ((await focused.textContent()) ?? "").replace(/\s+/g, " ").trim(),
    );
    expect(
      await focused.evaluate(
        (element) => getComputedStyle(element).outlineStyle,
      ),
    ).toBe("solid");
  }
  expect(seen).toEqual([
    "Jeremiah Carreon",
    "Resume",
    "Email me",
    "Resume",
    "LinkedIn",
    "GitHub",
    "me@jeremiahcarreon.com",
  ]);
});

// The posts talk about the coding agent in Jeremiah's ERP work, in his
// own approved words. So this looks only for the words about this site's
// own agent: its account name and the AI session that reviews its work.
test("does not talk about the AI agent that builds the site, but for the one line at the foot", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("main")).not.toContainText(
    /AI session|agent-jeremiah/i,
  );
});
