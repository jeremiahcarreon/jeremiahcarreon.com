import { describe, expect, test } from "vitest";
import { ownAddress, routingOf, showWeight, weightOf } from "./receipt-live";

// Two fields of the build receipt can't be in the HTML, because they are
// not known when the site is built: how much the browser downloaded for
// the page, and which Cloudflare location answered. A small script reads
// both in the browser. These are its rules, with no browser needed.

describe("the weight of a page: what the browser downloaded for it", () => {
  test("is the sum of what each of its files took to transfer", () => {
    expect(
      weightOf([
        { transferSize: 3100 },
        { transferSize: 900 },
        { transferSize: 43000 },
      ]),
    ).toBe(47000);
  });

  test("counts a file the browser took from its own cache, with nothing transferred, as nothing", () => {
    expect(weightOf([{ transferSize: 3100 }, { transferSize: 0 }])).toBe(3100);
  });

  test("is not known when nothing was transferred, or nothing was measured", () => {
    expect(weightOf([])).toBeUndefined();
    expect(
      weightOf([{ transferSize: 0 }, { transferSize: 0 }]),
    ).toBeUndefined();
  });

  test("is not known when one size is not a size", () => {
    for (const odd of [
      undefined,
      null,
      Number.NaN,
      -1,
      Infinity,
      "3100",
      1.5,
    ]) {
      expect(
        weightOf([{ transferSize: 3100 }, { transferSize: odd }]),
        String(odd),
      ).toBeUndefined();
    }
    expect(weightOf([{ transferSize: 3100 }, {}])).toBeUndefined();
  });
});

describe("how a weight is shown", () => {
  test.each([
    [1, "1 byte"],
    [999, "999 bytes"],
    [1000, "1.0 KB"],
    [1049, "1.0 KB"],
    [1050, "1.1 KB"],
    [47909, "47.9 KB"],
    [47950, "48.0 KB"],
    [142600, "142.6 KB"],
    [999949, "999.9 KB"],
    [999950, "1.0 MB"],
    [1250000, "1.3 MB"],
  ])("%i bytes is shown as %s", (bytes, shown) => {
    expect(showWeight(bytes)).toBe(shown);
  });
});

describe("the routing code: the Cloudflare location that answered", () => {
  test("is the three capital letters at the end of Cloudflare's own header", () => {
    expect(routingOf("8f1c2d3e4f5a6b7c-LAX")).toBe("LAX");
    expect(routingOf("93a1b2c3d4e5f607-SJC")).toBe("SJC");
  });

  test("is not known when the answer had no such header", () => {
    expect(routingOf(null)).toBeUndefined();
    expect(routingOf(undefined)).toBeUndefined();
    expect(routingOf("")).toBeUndefined();
  });

  test.each([
    "8f1c2d3e4f5a6b7c",
    "8f1c2d3e4f5a6b7c-",
    "8f1c2d3e4f5a6b7c-lax",
    "8f1c2d3e4f5a6b7c-LAXX",
    "8f1c2d3e4f5a6b7c-LA",
    "8f1c2d3e4f5a6b7c-LA1",
    "-LAX",
    "LAX",
    "8f1c2d3e4f5a6b7c-LAX ",
    " 8f1c2d3e4f5a6b7c-LAX",
    "8f1c2d3e4f5a6b7c-LAX\n",
    "not hex-LAX",
    "8f1c2d3e4f5a6b7c-<b>",
    "8f1c-2d3e-LAX",
  ])("is not known when the header is in another shape: %j", (header) => {
    expect(routingOf(header)).toBeUndefined();
  });
});

describe("the one address the script asks for", () => {
  const origin = "https://jeremiahcarreon.com";

  test("is the page's own address, with nothing after the path", () => {
    expect(ownAddress({ origin, pathname: "/verify" })).toBe(
      `${origin}/verify`,
    );
    expect(ownAddress({ origin, pathname: "/" })).toBe(`${origin}/`);
    // A browser's record of where a page is holds more than these two
    // parts. None of the rest comes along.
    const place = {
      origin,
      pathname: "/verify",
      search: "?came=from-a-link",
      hash: "#identity",
      href: `${origin}/verify?came=from-a-link#identity`,
    };
    expect(ownAddress(place)).toBe(`${origin}/verify`);
  });

  // Each of these paths, read as an address of its own, names another
  // host. With this site's address written out in front, none does.
  test.each([
    "//elsewhere.example/a-page",
    "///elsewhere.example/a-page",
    "/\\elsewhere.example/a-page",
    "//elsewhere.example:443/a-page",
    "/@elsewhere.example/a-page",
    "/https://elsewhere.example/a-page",
  ])("stays on this site when the path is %j", (pathname) => {
    const address = ownAddress({ origin, pathname });
    expect(address).toBe(`${origin}${pathname}`);
    // Read alone, and read the way a browser reads it on a page of this
    // site.
    expect(new URL(address ?? "").origin).toBe(origin);
    expect(new URL(address ?? "", `${origin}/some-page`).origin).toBe(origin);
  });

  // A page's path starts with a slash. Without one, the text after this
  // site's address could go on to name another host.
  test.each([
    "",
    "verify",
    "@elsewhere.example/a-page",
    ".elsewhere.example/a-page",
    ":8443/a-page",
  ])(
    "gives no address when the path does not start with a slash: %j",
    (pathname) => {
      expect(ownAddress({ origin, pathname })).toBeUndefined();
    },
  );
});
