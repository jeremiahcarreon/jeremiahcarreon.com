import { expect, type Page } from "@playwright/test";

// The site has one script. It fills in two fields of the build receipt,
// so every page that ends with the receipt's label ships it, and no page
// ships anything else that runs. receipt-live.spec.ts holds what the
// script does. Each page's own tests use this to hold that it is all
// the page ships.

/**
 * Holds that the page ships exactly one script: a file from this site,
 * loaded as a module, with nothing written into the page itself.
 */
export async function expectOnlyTheReceiptScript(page: Page): Promise<void> {
  // A data block is read, never run, so it is not counted.
  const tags = page.locator('script:not([type="application/ld+json"])');
  await expect(tags).toHaveCount(1);
  expect((await tags.getAttribute("src")) ?? "").toMatch(
    /^\/_astro\/[A-Za-z0-9._-]+\.js$/,
  );
  await expect(tags).toHaveAttribute("type", "module");
  expect(await tags.textContent()).toBe("");
}
