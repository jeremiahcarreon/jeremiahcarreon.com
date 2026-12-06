import { expect, test, type Page } from "@playwright/test";

// Build your own: the MCP server on this domain, and a first prompt to
// hand to an agent. It sits on the stage page, under the jobs list and
// above About. It is behind the switch buildYourOwn in src/switches.ts,
// which is on.
//
// A prompt is printed, and no command, because every command the site
// prints has to run in CI.

const SERVER = "https://mcp.jeremiahcarreon.com/mcp";
const PROMPT =
  "Use the MCP server at https://mcp.jeremiahcarreon.com/mcp. Call its build_prior_authorization tool with step 1, then walk me through building my own prior authorization flow, one step at a time.";

const block = (page: Page) =>
  page.getByRole("region", { name: "Build your own" });

for (const path of ["/", "/job/ebay-store-agent"]) {
  test(`${path} shows Build your own: the server's address and a first prompt, word for word`, async ({
    page,
  }) => {
    await page.goto(path);
    await expect(block(page)).toHaveCount(1);
    await expect(block(page).getByText(SERVER, { exact: true })).toBeVisible();
    await expect(block(page).locator("[data-prompt]")).toHaveText(PROMPT);
    await expect(block(page)).toContainText(
      "It has no login, keeps nothing, and never asks for a key or patient data.",
    );
  });
}

test("prints no command, only a prompt", async ({ page }) => {
  await page.goto("/");
  await expect(block(page)).toBeVisible();
  await expect(block(page)).not.toContainText(/\b(curl|npx|wget|claude mcp)\b/);
  await expect(block(page).locator("pre")).toHaveCount(0);
});

test("sits under the jobs list and above About", async ({ page }) => {
  await page.goto("/");
  const jobs = await page.locator("[data-jobs]").boundingBox();
  const own = await block(page).boundingBox();
  const about = await page.getByRole("region", { name: "About" }).boundingBox();
  expect(jobs).not.toBeNull();
  expect(own).not.toBeNull();
  expect(about).not.toBeNull();
  expect((jobs?.y ?? Infinity) < (own?.y ?? 0)).toBe(true);
  expect((own?.y ?? Infinity) < (about?.y ?? 0)).toBe(true);
});

test("its address and prompt wrap on a phone, so the page never scrolls sideways", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 320, height: 640 },
  });
  const page = await context.newPage();
  await page.goto("/");
  await expect(block(page)).toBeVisible();
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  await context.close();
});
