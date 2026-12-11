import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "astro";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

// These tests build the whole site from the fake entries in
// tests/fixtures/timeline, into a folder of their own, and read what came
// out. The real build in dist is never touched. Each build also keeps its
// own content cache, so nothing from the fixtures can be left behind for
// the next real build to pick up.

const root = fileURLToPath(new URL("../..", import.meta.url));
const SITE = "https://jeremiahcarreon.com";

async function buildWith(fixtures: string, into: string): Promise<void> {
  const before = process.env.TIMELINE_FIXTURES;
  process.env.TIMELINE_FIXTURES = fixtures;
  try {
    await build({
      root,
      outDir: join(into, "dist"),
      cacheDir: join(into, "cache"),
      logLevel: "silent",
    });
  } finally {
    if (before === undefined) delete process.env.TIMELINE_FIXTURES;
    else process.env.TIMELINE_FIXTURES = before;
  }
}

const POSTS = [
  "fixture-alpha",
  "fixture-bravo",
  "fixture-charlie",
  "fixture-delta",
];

// Every event in date order. The four work markers come from the real
// resume file, which the fixture build reads too.
const EVENTS = [
  "fixture-alpha",
  "fixture-bravo",
  "fixture-marker",
  "fixture-charlie",
  "fixture-delta",
  "work-2014-10",
  "work-2015-02",
  "work-2016-09",
  "work-2025-03",
];

const TITLES: Record<string, string> = {
  "fixture-alpha": "Fixture alpha",
  "fixture-bravo": "Fixture bravo",
  "fixture-charlie": "Fixture charlie",
  "fixture-delta": "Fixture delta",
};

const SUMMARIES: Record<string, string> = {
  "fixture-alpha":
    "Fixture summary for alpha. This is test data and no real event.",
  "fixture-bravo":
    "Fixture summary for bravo. Same day as alpha, so the order falls to the name.",
  "fixture-charlie":
    "Fixture summary for charlie. The years 2004 to 2006 hold nothing that is built.",
  "fixture-delta": "Fixture summary for delta, the last fixture post.",
};

describe("a build from the fixtures", () => {
  let folder = "";
  const read = (path: string) =>
    readFileSync(join(folder, "dist", path), "utf8");
  const built = (path: string) => existsSync(join(folder, "dist", path));

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), "timeline-good-"));
    await buildWith("good", folder);
  }, 180_000);

  afterAll(() => {
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  describe("the front page", () => {
    test("holds every event, in date order, in the HTML", () => {
      const html = read("index.html");
      const order = [...html.matchAll(/data-event="([^"]+)"/g)].map(
        (match) => match[1],
      );
      expect(order).toEqual(EVENTS);
      for (const slug of EVENTS) expect(html).toContain(`id="${slug}"`);
      for (const slug of POSTS) {
        expect(html).toContain(TITLES[slug]);
        expect(html).toContain(SUMMARIES[slug]);
      }
    });

    test("links each post to its page, and gives a marker no story link", () => {
      const html = read("index.html");
      const stories = [
        ...html.matchAll(/<a[^>]*href="(\/posts\/[^"]+)"[^>]*>([^<]*)<\/a>/g),
      ].map((match) => [match[1], match[2].trim()]);
      expect(stories).toEqual(
        POSTS.map((slug) => [`/posts/${slug}`, "Read the full story"]),
      );
    });

    test("labels each year once, with a break only where years are skipped", () => {
      const html = read("index.html");
      const years = [...html.matchAll(/data-year="(\d+)"( data-gap)?/g)].map(
        (match) => [Number(match[1]), match[0].includes("data-gap")],
      );
      expect(years).toEqual([
        [2001, false],
        [2003, true],
        [2007, true],
        [2008, false],
        [2014, true],
        [2015, false],
        [2016, false],
        [2025, true],
      ]);
    });

    // The Journal look also writes the chapter under each event's date,
    // so the name shows more than once. The heading on the line is once.
    test("heads each chapter once on the line, where it starts", () => {
      const html = read("index.html");
      const headings = [
        ...html.matchAll(
          /<li class="tl-row tl-grid tl-chapter"[^>]*>[\s\S]*?<p[^>]*>([^<]*)<\/p>/g,
        ),
      ];
      expect(headings.map((heading) => heading[1])).toEqual([
        "Fixture chapter one",
        "Fixture chapter two",
      ]);
      const [one, two] = headings.map((heading) => heading.index);
      expect(one).toBeLessThan(html.indexOf('data-event="fixture-alpha"'));
      expect(two).toBeGreaterThan(html.indexOf('data-event="fixture-charlie"'));
      expect(two).toBeLessThan(html.indexOf('data-event="fixture-delta"'));
    });

    test("writes each event's chapter under its date, and none for an event with no chapter", () => {
      const html = read("index.html");
      const under = (slug: string) => {
        const from = html.indexOf(`data-event="${slug}"`);
        const to = html.indexOf("</li>", from);
        return /class="tl-chapter-name"[^>]*>([^<]*)</.exec(
          html.slice(from, to),
        )?.[1];
      };
      expect(under("fixture-alpha")).toBe("Fixture chapter one");
      expect(under("fixture-bravo")).toBe("Fixture chapter one");
      expect(under("fixture-marker")).toBe("Fixture chapter one");
      expect(under("fixture-charlie")).toBeUndefined();
      expect(under("fixture-delta")).toBe("Fixture chapter two");
    });

    test("lets a reader jump to each year, and last to the newest event", () => {
      const html = read("index.html");
      const nav = /<nav[^>]*data-jump[^>]*>([\s\S]*?)<\/nav>/.exec(html)?.[1];
      const links = [
        ...(nav ?? "").matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g),
      ].map((match) => [match[1], match[2].trim()]);
      expect(links).toEqual([
        ["#year-2001", "2001"],
        ["#year-2003", "2003"],
        ["#year-2007", "2007"],
        ["#year-2008", "2008"],
        ["#year-2014", "2014"],
        ["#year-2015", "2015"],
        ["#year-2016", "2016"],
        ["#year-2025", "2025"],
        ["#work-2025-03", "Newest"],
      ]);
    });
  });

  describe("drafts", () => {
    test("are left out of the pages, the sitemap, and the feed", () => {
      expect(built("posts/fixture-draft.html")).toBe(false);
      for (const path of ["index.html", "sitemap.xml", "feed.xml"]) {
        expect(read(path)).not.toContain("fixture-draft");
        expect(read(path)).not.toContain("Fixture draft");
      }
      for (const slug of POSTS) {
        expect(read(`posts/${slug}.html`)).not.toContain("Fixture draft");
      }
    });
  });

  describe("markers", () => {
    test("get no page of their own", () => {
      expect(built("posts/fixture-marker.html")).toBe(false);
      expect(read("sitemap.xml")).not.toContain("fixture-marker");
      expect(read("feed.xml")).not.toContain("fixture-marker");
    });
  });

  describe("the post pages", () => {
    test("one page for each post", () => {
      for (const slug of POSTS) expect(built(`posts/${slug}.html`)).toBe(true);
    });

    test("show the when label, the title, the summary as the lead, then the body", () => {
      const html = read("posts/fixture-alpha.html");
      const at = (text: string) => html.indexOf(text);
      expect(at("Fixture day, 2001")).toBeGreaterThan(-1);
      expect(at("Fixture day, 2001")).toBeLessThan(at("<h1"));
      expect(html).toMatch(/<h1[^>]*>Fixture alpha<\/h1>/);
      expect(html).toMatch(
        /class="lead"[^>]*>Fixture summary for alpha\. This is test data and no real event\.</,
      );
      expect(at("<h1")).toBeLessThan(at('class="lead"'));
      expect(at('class="lead"')).toBeLessThan(at("Fixture body for alpha"));
    });

    test("show the neighbors' titles and summaries, skipping the marker and the draft", () => {
      const html = read("posts/fixture-charlie.html");
      const earlier = /<a[^>]*rel="prev"[^>]*>([\s\S]*?)<\/a>/.exec(html)?.[1];
      const later = /<a[^>]*rel="next"[^>]*>([\s\S]*?)<\/a>/.exec(html)?.[1];
      expect(earlier).toContain("Earlier");
      expect(earlier).toContain("Fixture day, 2001");
      expect(earlier).toContain(TITLES["fixture-bravo"]);
      expect(earlier).toContain(SUMMARIES["fixture-bravo"]);
      expect(later).toContain("Later");
      expect(later).toContain("Fixture day, 2008");
      expect(later).toContain(TITLES["fixture-delta"]);
      expect(later).toContain(SUMMARIES["fixture-delta"]);
      expect(html).toMatch(
        /rel="prev"[^>]*href="\/posts\/fixture-bravo"|href="\/posts\/fixture-bravo"[^>]*rel="prev"/,
      );
      expect(html).toMatch(
        /rel="next"[^>]*href="\/posts\/fixture-delta"|href="\/posts\/fixture-delta"[^>]*rel="next"/,
      );
    });

    test("the first post has only Later, and the last only Earlier", () => {
      const first = read("posts/fixture-alpha.html");
      expect(first).not.toContain('rel="prev"');
      expect(first).toMatch(/href="\/posts\/fixture-bravo"/);
      const last = read("posts/fixture-delta.html");
      expect(last).not.toContain('rel="next"');
      expect(last).toMatch(/href="\/posts\/fixture-charlie"/);
    });

    test("link back to their own place on the timeline", () => {
      for (const slug of POSTS) {
        expect(read(`posts/${slug}.html`)).toMatch(
          new RegExp(
            `<a[^>]*href="/#${slug}"[^>]*>\\s*Back to the timeline\\s*</a>`,
          ),
        );
      }
    });

    test("each have their own title, description, and address", () => {
      const html = read("posts/fixture-alpha.html");
      expect(html).toContain("<title>Fixture alpha, Jeremiah Carreon</title>");
      expect(html).toContain(
        `<meta name="description" content="${SUMMARIES["fixture-alpha"] ?? ""}">`,
      );
      expect(html).toContain(
        `<link rel="canonical" href="${SITE}/posts/fixture-alpha">`,
      );
    });

    test("are in the sitemap, and in the feed newest first", () => {
      const sitemap = read("sitemap.xml");
      for (const slug of POSTS) {
        expect(sitemap).toContain(`<loc>${SITE}/posts/${slug}</loc>`);
      }
      const feed = read("feed.xml");
      const links = [
        ...feed.matchAll(/<item>[\s\S]*?<link>([^<]+)<\/link>/g),
      ].map((match) => match[1]);
      expect(links).toEqual(
        [...POSTS].reverse().map((slug) => `${SITE}/posts/${slug}`),
      );
    });

    test("highlight code when built, with classes, and send no script", () => {
      const html = read("posts/fixture-alpha.html");
      expect(html).toMatch(/<code class="language-ts"/);
      expect(html).toMatch(/<span class="token keyword">export<\/span>/);
      expect(html).not.toContain("<script");
      expect(html).not.toMatch(/\sstyle="/);
    });

    test("hold a figure, audio, and video that wait for play, and a video may show a poster", () => {
      const html = read("posts/fixture-alpha.html");
      expect(html).toMatch(/<figure>[\s\S]*<img[\s\S]*<figcaption>/);
      expect(html).toMatch(/<audio controls preload="none"/);
      expect(html).toMatch(
        /<video controls preload="none" poster="\/favicon\.svg"/,
      );
    });
  });
});

// A post marked review: true is built and shown like any other. Search
// engines are asked not to keep it, and the sitemap and the feed leave it
// out, until it has its final yes. A reader sees no sign of the field.
describe("a build with a post in review", () => {
  let folder = "";
  const read = (path: string) =>
    readFileSync(join(folder, "dist", path), "utf8");
  const NOINDEX = '<meta name="robots" content="noindex">';

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), "timeline-review-"));
    await buildWith("review", folder);
  }, 180_000);

  afterAll(() => {
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  test("builds its page and shows it on the timeline, like any other post", () => {
    const page = read("posts/fixture-pending.html");
    expect(page).toMatch(/<h1[^>]*>Fixture pending<\/h1>/);
    expect(page).toContain("Fixture body for pending.");
    const home = read("index.html");
    expect(home).toMatch(/id="fixture-pending"/);
    expect(home).toMatch(/href="\/posts\/fixture-pending"/);
    // Its neighbour links to it as Later.
    expect(read("posts/fixture-final.html")).toMatch(
      /<a[^>]*rel="next"[^>]*href="\/posts\/fixture-pending"/,
    );
  });

  test("asks search engines not to keep its page, and only its page", () => {
    expect(read("posts/fixture-pending.html")).toContain(NOINDEX);
    expect(read("posts/fixture-final.html")).not.toContain(NOINDEX);
    expect(read("index.html")).not.toContain(NOINDEX);
  });

  test("is left out of the sitemap and the feed", () => {
    const sitemap = read("sitemap.xml");
    expect(sitemap).toContain(`<loc>${SITE}/posts/fixture-final</loc>`);
    expect(sitemap).not.toContain("fixture-pending");
    const feed = read("feed.xml");
    expect(feed).toContain(`<link>${SITE}/posts/fixture-final</link>`);
    expect(feed).not.toContain("fixture-pending");
  });

  test("shows a reader no sign of the field", () => {
    for (const path of ["posts/fixture-pending.html", "index.html"]) {
      const visible = read(path)
        .replace(/<head>[\s\S]*<\/head>/, "")
        .replace(/<[^>]+>/g, " ");
      expect(visible, path).not.toMatch(/review/i);
    }
    // The page's own words are the same as a post with its final yes.
    const body = read("posts/fixture-pending.html").replace(
      /<head>[\s\S]*<\/head>/,
      "",
    );
    expect(body).not.toMatch(/data-review|class="[^"]*review/);
  });
});

describe("a build with an entry that lacks a field", () => {
  let folder = "";

  afterAll(() => {
    if (folder) rmSync(folder, { recursive: true, force: true });
  });

  test("fails, and names the field", async () => {
    folder = mkdtempSync(join(tmpdir(), "timeline-bad-"));
    await expect(buildWith("no-summary", folder)).rejects.toThrow(/summary/);
    expect(existsSync(join(folder, "dist", "index.html"))).toBe(false);
  }, 180_000);
});
