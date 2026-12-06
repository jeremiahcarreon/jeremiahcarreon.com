import { expect, test } from "@playwright/test";
import { expectOnlyTheReceiptScript } from "./one-script";

const site = "https://jeremiahcarreon.com";

test.describe("the home page's head", () => {
  test("gives its one true address", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `${site}/`,
    );
  });

  test("describes me to search engines, with the same facts the page shows", async ({
    page,
  }) => {
    await page.goto("/");
    const blocks = page.locator('script[type="application/ld+json"]');
    await expect(blocks).toHaveCount(1);
    const person = JSON.parse((await blocks.textContent()) ?? "") as Record<
      string,
      unknown
    >;
    expect(person).toEqual({
      "@context": "https://schema.org",
      "@type": "Person",
      name: "Jeremiah Carreon",
      url: `${site}/`,
      email: "mailto:me@jeremiahcarreon.com",
      description:
        "I specialize in systems where mistakes cost real money. I build idempotent integrations, ledgers that never rewrite history, permissions enforced by the platform rather than the prompt, and AI that earns autonomy through measurement and human review.",
      sameAs: [
        "https://github.com/jeremiahcarreon",
        "https://www.linkedin.com/in/jeremiah-carreon",
      ],
    });
  });

  test("the description block is data: it is never run, and the one script the page runs is the build receipt's", async ({
    page,
  }) => {
    await page.goto("/");
    // A browser runs a block only when its type is one it knows as
    // script. This one's type marks it as data.
    await expect(
      page.locator('script[type="application/ld+json"]'),
    ).toHaveCount(1);
    // Every other script tag on the page is counted here: there is one.
    await expectOnlyTheReceiptScript(page);
  });

  test("a hostile value could not break out of the description block", async ({
    page,
  }) => {
    await page.goto("/");
    const raw = await page
      .locator('script[type="application/ld+json"]')
      .innerHTML();
    expect(raw).not.toContain("<");
  });
});

test.describe("the icon in the browser tab", () => {
  test("is a picture on this site, and it loads", async ({ page, request }) => {
    await page.goto("/");
    const href = await page.locator('link[rel="icon"]').getAttribute("href");
    expect(href).toBe("/favicon.svg");
    const response = await request.get("/favicon.svg");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/^image\/svg\+xml/);
  });

  test("holds no script, no link, and nothing from another host", async ({
    request,
  }) => {
    const svg = await (await request.get("/favicon.svg")).text();
    expect(svg).not.toMatch(/<script|<a[\s>]|href=|<image|<foreignObject/i);
    const addresses = [...svg.matchAll(/https?:\/\/[^"'\s]+/g)].map(
      (match) => match[0],
    );
    expect(addresses).toEqual(["http://www.w3.org/2000/svg"]);
  });
});

test.describe("the page for an address that doesn't exist", () => {
  test("claims no address of its own and no description block", async ({
    page,
  }) => {
    await page.goto("/no-such-page");
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
    await expect(
      page.locator('script[type="application/ld+json"]'),
    ).toHaveCount(0);
    await expect(page.locator('link[rel="icon"]')).toHaveCount(1);
  });
});
