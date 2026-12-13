import { readFileSync } from "node:fs";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// The resume has one source: data/resume.json. These tests read that file
// and hold each format to it, so a format can't drop or change a word.

const site = "https://jeremiahcarreon.com";
const dataFile = join(import.meta.dirname, "..", "..", "data", "resume.json");
const custom = "jeremiahcarreon.com";

interface ResumeFile {
  basics: {
    name: string;
    label: string;
    email: string;
    url: string;
    summary: string;
    location: { city?: string; region: string };
    profiles: { network: string; url: string }[];
    custom?: Record<string, { availability?: string }>;
  };
  skills: {
    name: string;
    keywords: string[];
    custom?: Record<string, { note?: string }>;
  }[];
  work: {
    name: string;
    location?: string;
    position: string;
    startDate: string;
    endDate?: string;
    highlights: string[];
  }[];
  projects: {
    name: string;
    entity: string;
    roles?: string[];
    summary?: string;
    highlights: string[];
  }[];
}

// Read inside each test, so each one fails or passes by itself.
const bytes = () => readFileSync(dataFile);
const data = () => JSON.parse(bytes().toString("utf8")) as ResumeFile;

/** A sentence without its bold marks. */
const plain = (text: string) => text.replaceAll("**", "");
/** An address the way a resume prints it: no scheme, no www, no last slash. */
const printed = (url: string) =>
  url.replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, "");
const projectsOf = (resume: ResumeFile, job: string) =>
  resume.projects.filter((project) => project.entity === job);
const allHighlights = (resume: ResumeFile) =>
  [...resume.work, ...resume.projects].flatMap((entry) => entry.highlights);

test.describe("the resume page", () => {
  test("has its own address, a title, and a description", async ({ page }) => {
    const response = await page.goto("/resume");
    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle(`${data().basics.name}, resume`);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `${site}/resume`,
    );
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      /\S/,
    );
  });

  test("opens with my name, my headline, and where I am", async ({ page }) => {
    const { basics } = data();
    await page.goto("/resume");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      basics.name,
    );
    await expect(page.getByText(basics.label, { exact: true })).toBeVisible();
    const availability = basics.custom?.[custom]?.availability ?? "";
    expect(availability).not.toBe("");
    // A city and a region, as "City, CA", or the region alone.
    const { city, region } = basics.location;
    const place = city ? `${city}, ${region}` : region;
    await expect(
      page.getByText(`${place} (${availability})`, { exact: true }),
    ).toBeVisible();
  });

  test("lists how to reach me: the public address, this site, and my two profiles", async ({
    page,
  }) => {
    const { basics } = data();
    await page.goto("/resume");
    const links = page.getByRole("list", { name: "Contact" }).getByRole("link");
    const wanted = [
      { text: basics.email, href: `mailto:${basics.email}` },
      { text: printed(basics.url), href: basics.url },
      ...basics.profiles.map((profile) => ({
        text: printed(profile.url),
        href: profile.url,
      })),
    ];
    expect(wanted).toHaveLength(4);
    await expect(links).toHaveText(wanted.map((link) => link.text));
    for (const [index, link] of wanted.entries()) {
      await expect(links.nth(index)).toHaveAttribute("href", link.href);
    }
  });

  test("has the resume's three sections, in order", async ({ page }) => {
    await page.goto("/resume");
    // The resume's own headings. The foot of the page has one more.
    await expect(
      page.getByRole("main").getByRole("heading", { level: 2 }),
    ).toHaveText([
      "Summary",
      "Core technical stack",
      "Professional experience",
    ]);
  });

  test("carries the summary word for word", async ({ page }) => {
    await page.goto("/resume");
    await expect(
      page.getByText(data().basics.summary, { exact: true }),
    ).toBeVisible();
  });

  test("lists each skill group with its keywords, and its note in brackets", async ({
    page,
  }) => {
    const { skills } = data();
    await page.goto("/resume");
    expect(skills.length).toBeGreaterThan(0);
    await expect(page.getByRole("term")).toHaveText(
      skills.map((skill) => skill.name),
    );
    await expect(page.getByRole("definition")).toHaveText(
      skills.map((skill) => {
        const note = skill.custom?.[custom]?.note;
        return skill.keywords.join(", ") + (note ? ` (${note})` : "");
      }),
    );
  });

  test("gives each job its own block, in the file's order: company, place, position, dates", async ({
    page,
  }) => {
    const { work } = data();
    await page.goto("/resume");
    // The resume's own blocks.
    const jobs = page.getByRole("main").getByRole("article");
    await expect(jobs).toHaveCount(work.length);
    for (const [index, job] of work.entries()) {
      const block = jobs.nth(index);
      await expect(block.getByRole("heading", { level: 3 })).toHaveText(
        job.name,
      );
      await expect(
        block.getByText(job.position, { exact: true }),
      ).toBeVisible();
      expect(job.location).toBeTruthy();
      await expect(
        block.getByText(job.location ?? "", { exact: true }),
      ).toBeVisible();
      const dates = block.locator("time");
      await expect(dates.first()).toHaveAttribute("datetime", job.startDate);
      if (job.endDate) {
        await expect(dates).toHaveCount(2);
        await expect(dates.nth(1)).toHaveAttribute("datetime", job.endDate);
      } else {
        await expect(dates).toHaveCount(1);
        await expect(block.getByText("to present")).toBeVisible();
      }
    }
  });

  test("carries every highlight word for word, under the right job and project", async ({
    page,
  }) => {
    const resume = data();
    await page.goto("/resume");
    const jobs = page.getByRole("main").getByRole("article");
    let seen = 0;
    for (const [index, job] of resume.work.entries()) {
      const wanted = [
        ...job.highlights,
        ...projectsOf(resume, job.name).flatMap(
          (project) => project.highlights,
        ),
      ].map(plain);
      await expect(jobs.nth(index).getByRole("listitem")).toHaveText(wanted);
      seen += wanted.length;
    }
    // Every highlight in the file was looked for, under some job.
    expect(seen).toBe(allHighlights(resume).length);
    expect(seen).toBeGreaterThan(0);
  });

  test("puts each project under the job it names, with its role and its note", async ({
    page,
  }) => {
    const resume = data();
    await page.goto("/resume");
    const jobs = page.getByRole("main").getByRole("article");
    let seen = 0;
    for (const [index, job] of resume.work.entries()) {
      const projects = projectsOf(resume, job.name);
      const block = jobs.nth(index);
      await expect(block.getByRole("heading", { level: 4 })).toHaveText(
        projects.map((project) => project.name),
      );
      for (const project of projects) {
        const about = [...(project.roles ?? []), project.summary ?? ""]
          .filter((part) => part !== "")
          .join(" • ");
        await expect(block.getByText(about, { exact: true })).toBeVisible();
      }
      seen += projects.length;
    }
    expect(seen).toBe(resume.projects.length);
  });

  test("prints a highlight's opening words in bold, where the file marks them", async ({
    page,
  }) => {
    const resume = data();
    await page.goto("/resume");
    const items = page
      .getByRole("main")
      .getByRole("article")
      .getByRole("listitem");
    let bold = 0;
    for (const highlight of allHighlights(resume)) {
      const item = items.filter({ hasText: plain(highlight) });
      await expect(item).toHaveCount(1);
      const marked = [...highlight.matchAll(/\*\*([^*]+)\*\*/g)].map(
        (match) => match[1],
      );
      await expect(item.locator("strong")).toHaveText(marked);
      bold += marked.length;
    }
    expect(bold).toBeGreaterThan(0);
    // No bold mark is left showing on the page.
    await expect(page.getByText("**")).toHaveCount(0);
  });

  test("links to the plain text and to the JSON", async ({ page }) => {
    await page.goto("/resume");
    const formats = page.getByRole("list", { name: "Other formats" });
    await expect(
      formats.getByRole("link", { name: "Plain text" }),
    ).toHaveAttribute("href", "/resume.txt");
    await expect(formats.getByRole("link", { name: "JSON" })).toHaveAttribute(
      "href",
      "/resume.json",
    );
  });

  test("is in the sitemap", async ({ request }) => {
    const xml = await (await request.get("/sitemap.xml")).text();
    expect(xml).toContain(`<loc>${site}/resume</loc>`);
  });

  for (const width of [320, 375, 768, 1440]) {
    test(`does not scroll sideways at ${String(width)} pixels wide`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
      });
      const page = await context.newPage();
      const response = await page.goto("/resume");
      expect(response?.status()).toBe(200);
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);
      await context.close();
    });
  }

  for (const width of [375, 1440]) {
    test(`passes the accessibility rules at ${String(width)} pixels wide`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
      });
      const page = await context.newPage();
      const response = await page.goto("/resume");
      expect(response?.status()).toBe(200);
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations).toEqual([]);
      await context.close();
    });
  }

  test("ships no JavaScript and no inline styles, and uses the site's fonts", async ({
    page,
  }) => {
    const response = await page.goto("/resume");
    expect(response?.status()).toBe(200);
    expect(await page.locator("script").count()).toBe(0);
    expect(await page.locator("style").count()).toBe(0);
    expect(await page.locator("[style]").count()).toBe(0);
    await page.evaluate(() => document.fonts.ready);
    const loaded = await page.evaluate(() => [
      ...new Set(
        [...document.fonts]
          .filter((font) => font.status === "loaded")
          .map((font) => font.family.replaceAll('"', "")),
      ),
    ]);
    expect(loaded).toEqual(["Newsreader"]);
  });

  test("the keyboard reaches every link in page order, and focus is visible", async ({
    page,
  }) => {
    const response = await page.goto("/resume");
    expect(response?.status()).toBe(200);
    const links = await page.getByRole("link").allTextContents();
    expect(links.length).toBeGreaterThanOrEqual(7);
    const seen: string[] = [];
    for (let step = 0; step < links.length; step++) {
      await page.keyboard.press("Tab");
      const focused = page.locator(":focus-visible");
      await expect(focused).toHaveCount(1);
      seen.push((await focused.textContent()) ?? "");
    }
    expect(seen).toEqual(links);
  });

  test("on paper, the site's top bar and the links to other formats are left out", async ({
    page,
  }) => {
    await page.goto("/resume");
    const formats = page.getByRole("list", { name: "Other formats" });
    // Both are on the screen first. Something that was never there would
    // also count as hidden.
    await expect(page.getByRole("banner")).toBeVisible();
    await expect(formats).toBeVisible();
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("banner")).toBeHidden();
    await expect(formats).toBeHidden();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("list", { name: "Contact" })).toBeVisible();
  });
});

test.describe("the resume as JSON", () => {
  test("is the data file, byte for byte", async ({ request }) => {
    const response = await request.get("/resume.json");
    expect(response.status()).toBe(200);
    const served = await response.body();
    expect(served.length).toBeGreaterThan(1000);
    expect(served.equals(bytes())).toBe(true);
  });

  test("is served as JSON", async ({ request }) => {
    const response = await request.get("/resume.json");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/^application\/json/);
  });
});

test.describe("the resume as plain text", () => {
  test("is served as plain text", async ({ request }) => {
    const response = await request.get("/resume.txt");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/^text\/plain/);
  });

  test("carries the summary and every highlight word for word", async ({
    request,
  }) => {
    const resume = data();
    const response = await request.get("/resume.txt");
    expect(response.status()).toBe(200);
    const oneLine = (await response.text()).replace(/\s+/g, " ");
    expect(oneLine).toContain(resume.basics.summary);
    const highlights = allHighlights(resume);
    expect(highlights.length).toBeGreaterThan(0);
    for (const highlight of highlights) {
      expect(oneLine).toContain(plain(highlight));
    }
    expect(oneLine).not.toContain("*");
  });

  test("names every job, position, and project", async ({ request }) => {
    const resume = data();
    const response = await request.get("/resume.txt");
    expect(response.status()).toBe(200);
    const text = await response.text();
    for (const job of resume.work) {
      expect(text).toContain(`${job.name} | ${job.location ?? ""}\n`);
      expect(text).toContain(`${job.position}\n`);
    }
    for (const project of resume.projects) {
      expect(text).toContain(`  ${project.name}\n`);
    }
  });

  test("opens with my name, and fits a terminal: no line is longer than 72 characters", async ({
    request,
  }) => {
    const response = await request.get("/resume.txt");
    expect(response.status()).toBe(200);
    const lines = (await response.text()).split("\n");
    expect(lines[1]).toBe(data().basics.name);
    const longest = Math.max(...lines.map((line) => Array.from(line).length));
    expect(longest).toBeLessThanOrEqual(72);
  });
});

// The stage page was the home page until 8 December 2026. The timeline
// that took the home page links to the resume from its top and its
// events, and timeline.spec.ts checks those links.
test.describe("the stage page", () => {
  test("links to the resume page from the top bar, and to the PDF from the introduction", async ({
    page,
  }) => {
    await page.goto("/job/prior-authorization");
    await expect(
      page
        .getByRole("banner")
        .getByRole("link", { name: "Resume", exact: true }),
    ).toHaveAttribute("href", "/resume");
    await expect(
      page.getByRole("main").getByRole("link", { name: "Resume (PDF)" }),
    ).toHaveAttribute("href", "/resume.pdf");
  });
});
