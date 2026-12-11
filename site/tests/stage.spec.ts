import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { STATIONS } from "../src/jobs/prior-authorization";

// The stage. The design the owner picked on 5 December 2026: a headline,
// his nine items as channels, and a stage that plays a job. Pick a
// channel, and the stage shows that job. Each job has its own address.
// The prior authorization job is drawn. The other eight say their scene
// is coming.
//
// The stage was the home page until 8 December 2026, when the timeline
// took that address. It stays at each job's own address.
const STAGE = "/job/prior-authorization";

const ITEMS = [
  {
    id: "prior-authorization",
    title: "Prior authorization letters",
    live: true,
  },
  {
    id: "ebay-store-agent",
    title: "eBay store agent",
    live: true,
    line: "Runs the day-to-day work of a store.",
  },
  { id: "rma-photo-review", title: "RMA photo review", live: true },
  { id: "sales-call-analysis", title: "Sales call analysis", live: true },
  {
    id: "rest-apis",
    title: "REST APIs for ERP and order management",
    live: true,
  },
  { id: "monitoring", title: "Monitoring and observability", live: true },
  {
    id: "inventory-sync",
    title: "Real-time inventory sync across marketplaces",
    live: true,
    line: "Automation with no AI in it.",
  },
  { id: "sql-reporting", title: "SQL reporting", live: true },
  {
    id: "data-warehouse-chat-bot",
    title: "Data warehouse pipelines and a company chat bot",
    live: false,
    line: "ETL into Databricks or Snowflake, and a chat bot that answers from that data.",
  },
];

const CAPTIONS = [
  "Staff clicks one button.",
  "The request goes to the EHR.",
  "The patient record comes back.",
  "The agent picks the fields the letter needs.",
  "It drafts the letter to the health plan.",
  "The letter goes out by mail, fax, or email.",
];
const TITLES = [
  "Press the button",
  "Ask the EHR",
  "The record comes back",
  "Pick the fields",
  "Draft the letter",
  "Send it",
];
const STEP = 3000;

const channels = (page: Page) =>
  page.getByRole("navigation", { name: "Jobs" }).getByRole("link");
const stage = (page: Page) => page.locator("[data-stage]");
const caption = (page: Page) => page.locator("[data-caption]");
const status = (page: Page) => page.getByRole("status");
const button = (page: Page, name: string) =>
  stage(page).getByRole("button", { name, exact: true });
const dots = (page: Page) =>
  page.getByRole("group", { name: "Steps" }).getByRole("button");

async function open(page: Page, path = STAGE): Promise<void> {
  await page.clock.install();
  await page.goto(path);
}

async function playToTheEnd(page: Page): Promise<void> {
  await button(page, "Play").click();
  await page.clock.runFor(STEP * 7);
  await expect(caption(page)).toHaveText(CAPTIONS[5] ?? "");
  await expect(button(page, "Play again")).toBeVisible();
}

const working = (page: Page) =>
  stage(page)
    .locator("[data-station].working")
    .evaluateAll((all) => all.map((one) => one.getAttribute("data-station")));

test.describe("the stage page", () => {
  test("opens with one headline, one line, the channels, and the stage", async ({
    page,
  }) => {
    await page.goto(STAGE);
    await expect(page).toHaveTitle(
      "Prior authorization letters, Jeremiah Carreon",
    );
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "I build software that takes the busywork off your team.",
    );
    await expect(
      page.getByText("Pick a job. Press play. Watch it run.", { exact: true }),
    ).toBeVisible();
    await expect(stage(page).getByRole("heading", { level: 2 })).toHaveText(
      "Prior authorization letters",
    );
  });

  test("lists the nine jobs as channels, in two groups, in his order, with the picked one marked", async ({
    page,
  }) => {
    await page.goto(STAGE);
    const nav = page.getByRole("navigation", { name: "Jobs" });
    await expect(nav.getByRole("heading")).toHaveText([
      "AI agents",
      "Systems and data",
    ]);
    await expect(channels(page)).toHaveText(
      ITEMS.map(
        (item, at) =>
          new RegExp(`${String(at + 1).padStart(2, "0")}\\s*${item.title}`),
      ),
    );
    for (const [at, item] of ITEMS.entries()) {
      await expect(channels(page).nth(at)).toHaveAttribute(
        "href",
        `/job/${item.id}`,
      );
    }
    await expect(channels(page).first()).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(page.locator('[data-jobs] [aria-current="page"]')).toHaveCount(
      1,
    );
  });

  test("keeps my name, resume, and contact in view, small", async ({
    page,
  }) => {
    await page.goto(STAGE);
    const bar = page.getByRole("banner");
    await expect(
      bar.getByRole("link", { name: "Jeremiah Carreon" }),
    ).toHaveAttribute("href", "/");
    await expect(
      bar.getByRole("link", { name: "Resume", exact: true }),
    ).toHaveAttribute("href", "/resume");
    await expect(bar.getByRole("link", { name: "Email me" })).toHaveAttribute(
      "href",
      "mailto:me@jeremiahcarreon.com",
    );
    const about = page.getByRole("region", { name: "About" });
    await expect(
      about.getByRole("list", { name: "Roles" }).getByRole("listitem"),
    ).toHaveText([
      "Senior full-stack engineer",
      "Forward deployed engineer",
      "AI or solutions engineer",
    ]);
    await expect(about).toContainText(
      "I specialize in systems where mistakes cost real money.",
    );
    for (const [name, href] of [
      ["See the resume", "/resume"],
      ["Resume (PDF)", "/resume.pdf"],
      ["me@jeremiahcarreon.com", "mailto:me@jeremiahcarreon.com"],
      ["LinkedIn", "https://www.linkedin.com/in/jeremiah-carreon"],
      ["GitHub", "https://github.com/jeremiahcarreon"],
    ] as const) {
      await expect(
        about.getByRole("link", { name, exact: true }),
      ).toHaveAttribute("href", href);
    }
  });

  test("uses the site's own font, Newsreader", async ({ page }) => {
    await page.goto(STAGE);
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
});

test.describe("each job's own page", () => {
  for (const item of ITEMS.slice(1)) {
    test(`/job/${item.id} shows ${item.title}, marked as the picked channel`, async ({
      page,
    }) => {
      await page.goto(`/job/${item.id}`);
      await expect(stage(page).getByRole("heading", { level: 2 })).toHaveText(
        item.title,
      );
      const picked = page.locator('[data-jobs] [aria-current="page"]');
      await expect(picked).toHaveCount(1);
      await expect(picked).toContainText(item.title);
      await expect(
        stage(page).getByText("In production", { exact: true }),
      ).toHaveCount(item.live ? 1 : 0);
      if (item.line !== undefined)
        await expect(stage(page)).toContainText(item.line);
      // No empty stage: its scene is coming, and it says so.
      await expect(stage(page)).toContainText("Scene coming");
      await expect(button(page, "Play")).toHaveCount(0);
    });
  }

  test("the one job not in production says nothing about production", async ({
    page,
  }) => {
    await page.goto("/job/data-warehouse-chat-bot");
    await expect(stage(page)).not.toContainText(/production|shipped|deployed/i);
  });

  test("/job/prior-authorization and /demo/prior-authorization both play the prior authorization job", async ({
    page,
  }) => {
    for (const path of [
      "/job/prior-authorization",
      "/demo/prior-authorization",
    ]) {
      await page.goto(path);
      await expect(
        stage(page).getByRole("heading", { level: 2 }),
        path,
      ).toHaveText("Prior authorization letters");
      await expect(button(page, "Play"), path).toBeVisible();
    }
  });
});

test.describe("the stage's controls", () => {
  test("it starts on step 1 and waits for Play", async ({ page }) => {
    await open(page);
    await expect(caption(page)).toHaveText(CAPTIONS[0] ?? "");
    await expect(stage(page).locator("[data-step-label]")).toHaveText(
      "Step 1 of 6",
    );
    await page.clock.runFor(STEP * 5);
    await expect(caption(page)).toHaveText(CAPTIONS[0] ?? "");
  });

  test("Play runs the job from station to station, and stops at the end", async ({
    page,
  }) => {
    await open(page);
    expect(await working(page)).toEqual(["desk"]);
    await button(page, "Play").click();
    await expect(button(page, "Pause")).toBeVisible();
    await page.clock.runFor(STEP + 100);
    await expect(caption(page)).toHaveText(CAPTIONS[1] ?? "");
    expect(await working(page)).toEqual(["ehr"]);
    await page.clock.runFor(STEP);
    expect(await working(page)).toEqual(["agent"]);
    await page.clock.runFor(STEP * 6);
    await expect(caption(page)).toHaveText(CAPTIONS[5] ?? "");
    expect(await working(page)).toEqual(["out"]);
    await expect(button(page, "Play again")).toBeVisible();
  });

  test("Pause stops it, and Play goes on from the step on screen", async ({
    page,
  }) => {
    await open(page);
    await button(page, "Play").click();
    await page.clock.runFor(STEP + 100);
    await button(page, "Pause").click();
    await page.clock.runFor(STEP * 5);
    await expect(caption(page)).toHaveText(CAPTIONS[1] ?? "");
    await button(page, "Play").click();
    await page.clock.runFor(STEP + 100);
    await expect(caption(page)).toHaveText(CAPTIONS[2] ?? "");
  });

  test("the dots jump to a step, and say which step they are", async ({
    page,
  }) => {
    await open(page);
    await expect(dots(page)).toHaveCount(6);
    for (const [at, text] of CAPTIONS.entries()) {
      await expect(dots(page).nth(at)).toHaveAccessibleName(
        `Step ${String(at + 1)}: ${text}`,
      );
    }
    await dots(page).nth(3).click();
    await expect(caption(page)).toHaveText(CAPTIONS[3] ?? "");
    await expect(dots(page).nth(3)).toHaveAttribute("aria-current", "step");
  });

  test("a jump pauses the run", async ({ page }) => {
    await open(page);
    await button(page, "Play").click();
    await dots(page).nth(2).click();
    await expect(button(page, "Play")).toBeVisible();
    await page.clock.runFor(STEP * 5);
    await expect(caption(page)).toHaveText(CAPTIONS[2] ?? "");
  });

  test("Back and Next move one step, and stop at the ends", async ({
    page,
  }) => {
    await open(page);
    await expect(button(page, "Back")).toBeDisabled();
    await button(page, "Next").click();
    await button(page, "Next").click();
    await expect(caption(page)).toHaveText(CAPTIONS[2] ?? "");
    await button(page, "Back").click();
    await expect(caption(page)).toHaveText(CAPTIONS[1] ?? "");
    await dots(page).nth(5).click();
    await expect(button(page, "Next")).toBeDisabled();
  });

  test("the left and right arrow keys move one step, but not in the note box", async ({
    page,
  }) => {
    await open(page);
    await button(page, "Next").focus();
    await page.keyboard.press("ArrowRight");
    await expect(caption(page)).toHaveText(CAPTIONS[1] ?? "");
    await page.keyboard.press("ArrowLeft");
    await expect(caption(page)).toHaveText(CAPTIONS[0] ?? "");
    // The note box is on the screen at the letter.
    await dots(page).nth(4).click();
    const note = page.getByLabel("Add a note for the next run");
    await note.fill("abc");
    await note.press("ArrowLeft");
    await expect(caption(page)).toHaveText(CAPTIONS[4] ?? "");
  });

  test("a swipe on the scene moves one step, and a short drag does nothing", async ({
    page,
  }) => {
    await open(page);
    const box = await stage(page).locator("[data-scene]").boundingBox();
    if (box === null) throw new Error("The scene has no box.");
    const y = box.y + box.height / 2;
    const drag = async (from: number, to: number) => {
      await page.mouse.move(from, y);
      await page.mouse.down();
      await page.mouse.move(to, y, { steps: 5 });
      await page.mouse.up();
    };
    await drag(box.x + box.width * 0.8, box.x + box.width * 0.2);
    await expect(caption(page)).toHaveText(CAPTIONS[1] ?? "");
    await drag(box.x + box.width * 0.2, box.x + box.width * 0.8);
    await expect(caption(page)).toHaveText(CAPTIONS[0] ?? "");
    await drag(box.x + box.width * 0.5, box.x + box.width * 0.5 - 10);
    await expect(caption(page)).toHaveText(CAPTIONS[0] ?? "");
  });
});

test.describe("the letter, and its three ways out", () => {
  test("the letter can be read from the step that drafts it", async ({
    page,
  }) => {
    await open(page);
    const letter = stage(page).getByRole("region", { name: "The letter" });
    await expect(letter).toBeHidden();
    await dots(page).nth(4).click();
    await expect(letter).toBeVisible();
    await expect(letter).toContainText("To: Sample Health Plan");
    await expect(letter).toContainText(
      "We ask you to cover Medication A for Pat Example, for an off-label use.",
    );
    await expect(letter).toContainText(
      "Medication B and Medication C were tried first. Neither worked.",
    );
    await expect(letter).toContainText(
      "Medication A is the next step in the care of Condition X.",
    );
  });

  test("Mail, Fax, Email, and Retry wait for the last step", async ({
    page,
  }) => {
    await open(page);
    // They show on the screen at the letter, and wait there until the
    // letter is done.
    await dots(page).nth(4).click();
    for (const name of ["Mail", "Fax", "Email", "Retry"]) {
      await expect(button(page, name)).toBeDisabled();
    }
    await dots(page).nth(5).click();
    for (const name of ["Mail", "Fax", "Email", "Retry"]) {
      await expect(button(page, name)).toBeEnabled();
    }
  });

  for (const [name, done, way] of [
    ["Mail", "Mailed", "mail"],
    ["Fax", "Faxed", "fax"],
    ["Email", "Emailed", "email"],
  ] as const) {
    test(`${name} plays its own way out, and says nothing was sent`, async ({
      page,
    }) => {
      await open(page);
      await playToTheEnd(page);
      await button(page, name).click();
      await expect(status(page)).toHaveText(
        `${done} to Sample Health Plan. This is a demo, so nothing was sent.`,
      );
      await expect(stage(page)).toHaveAttribute("data-send", way);
    });
  }

  test("Retry runs the whole job again from step 1", async ({ page }) => {
    await open(page);
    await playToTheEnd(page);
    await button(page, "Retry").click();
    await expect(caption(page)).toHaveText(CAPTIONS[0] ?? "");
    await expect(button(page, "Pause")).toBeVisible();
  });

  test("a note, and a run again from a named step, picks up there and sets the named field aside", async ({
    page,
  }) => {
    await open(page);
    await playToTheEnd(page);
    await page
      .getByLabel("Add a note for the next run")
      .fill("let's not focus on this diagnosis code");
    await expect(
      page.getByLabel("Run again from").locator("option"),
    ).toHaveText(TITLES);
    await page
      .getByLabel("Run again from")
      .selectOption({ label: "Pick the fields" });
    await button(page, "Run again").click();
    await expect(caption(page)).toHaveText(CAPTIONS[3] ?? "");
    await page.clock.runFor(STEP * 3);
    const letter = stage(page).getByRole("region", { name: "The letter" });
    await expect(letter).toContainText(
      "Note: let's not focus on this diagnosis code",
    );
    await expect(letter).toContainText("Set aside, per your note: Diagnosis.");
  });

  test("a note goes in as text, never as markup", async ({ page }) => {
    await open(page);
    await dots(page).nth(4).click();
    const note = '<img src="x" alt="planted">';
    await page.getByLabel("Add a note for the next run").fill(note);
    await page.getByLabel("Run again from").selectOption({ label: "Send it" });
    await button(page, "Run again").click();
    await expect(
      stage(page).getByRole("region", { name: "The letter" }),
    ).toContainText(`Note: ${note}`);
    await expect(page.locator('img[alt="planted"]')).toHaveCount(0);
  });

  test("says on screen that it is scripted, and that no AI model reads the note", async ({
    page,
  }) => {
    await open(page);
    await dots(page).nth(4).click();
    await expect(
      stage(page).getByText(
        "Scripted demo with sample data. Not the flow of any real system.",
      ),
    ).toBeVisible();
    await expect(
      stage(page).getByText(
        "No AI model reads your note. A simple rule looks for a field's name in it.",
      ),
    ).toBeVisible();
  });
});

// The six motion fixes the owner asked for on 6 December 2026. Four can
// be seen from a test: the ring's pulse, Pause holding a move, the line
// drawn as a pen stroke, and the scene following a way out on a phone.
test.describe("the motion", () => {
  test("the ring on the station at work pulses softly", async ({ page }) => {
    await page.goto(STAGE);
    const pulsing = await stage(page)
      .locator("[data-station].working .ring")
      .evaluate((ring) =>
        ring
          .getAnimations()
          .some(
            (one) =>
              one instanceof CSSAnimation &&
              one.animationName === "pulse" &&
              one.playState === "running",
          ),
      );
    expect(pulsing).toBe(true);
  });

  test("Pause holds a move under way, and Play lets it go on", async ({
    page,
  }) => {
    await open(page);
    await button(page, "Play").click();
    await page.clock.runFor(STEP + 50);
    await button(page, "Pause").click();
    const states = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("[data-part]")].flatMap((part) =>
          part.getAnimations().map((one) => one.playState),
        ),
      );
    const held = await states();
    expect(held).toContain("paused");
    expect(held).not.toContain("running");
    await button(page, "Play").click();
    expect(await states()).not.toContain("paused");
  });

  test("a line of the letter is drawn like a pen stroke, start to end", async ({
    page,
  }) => {
    await page.goto(STAGE);
    const line = stage(page).locator('[data-part="line2"]');
    await expect(line).toHaveAttribute("pathLength", "1");
    await dots(page).nth(4).click();
    await expect
      .poll(() =>
        line.evaluate((one) => getComputedStyle(one).strokeDashoffset),
      )
      .toBe("0px");
  });
});

test.describe("for every visitor", () => {
  test("with reduced motion, nothing moves, and every control works", async ({
    browser,
  }) => {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto(STAGE);
    await button(page, "Next").click();
    await dots(page).nth(5).click();
    await button(page, "Mail").click();
    const running = await page.evaluate(
      () =>
        document
          .getAnimations()
          .filter(
            (one) =>
              one.playState === "running" &&
              Number(one.effect?.getComputedTiming().duration) > 0,
          ).length,
    );
    expect(running).toBe(0);
    await expect(status(page)).toHaveText(
      "Mailed to Sample Health Plan. This is a demo, so nothing was sent.",
    );
    await context.close();
  });

  test("with scripts off, the steps are a plain list, and no control shows", async ({
    browser,
  }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(STAGE);
    const list = page
      .getByRole("list", { name: "The steps" })
      .getByRole("listitem");
    await expect(list).toHaveCount(6);
    await expect(list.first()).toContainText(CAPTIONS[0] ?? "");
    await expect(stage(page).getByRole("button")).toHaveCount(0);
    await context.close();
  });

  test("on a phone, the screen comes first, then the channels in one row that scrolls sideways", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
    });
    const page = await context.newPage();
    await page.goto(STAGE);
    const row = page.locator("[data-jobs]");
    const fits = await row.evaluate((one) => one.scrollWidth > one.clientWidth);
    expect(fits).toBe(true);
    const rowBox = await row.boundingBox();
    const stageBox = await stage(page).boundingBox();
    expect((stageBox?.y ?? Infinity) < (rowBox?.y ?? 0)).toBe(true);
    const about = await page
      .getByRole("region", { name: "About" })
      .boundingBox();
    expect((rowBox?.y ?? Infinity) < (about?.y ?? 0)).toBe(true);
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
    await context.close();
  });

  test("no page of the stage scrolls sideways at 320 pixels", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 320, height: 640 },
    });
    const page = await context.newPage();
    for (const path of [STAGE, "/job/sql-reporting"]) {
      await page.goto(path);
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(overflow, path).toBe(0);
    }
    await context.close();
  });

  for (const path of [STAGE, "/job/sql-reporting"]) {
    test(`${path} passes the accessibility rules for WCAG 2.2 AA`, async ({
      page,
    }) => {
      await page.goto(path);
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations).toEqual([]);
    });
  }

  test("passes the accessibility rules at the end of the job, with the letter showing", async ({
    page,
  }) => {
    await open(page);
    await dots(page).nth(5).click();
    // The end of the job, once it has landed. A color part way through a
    // fade is not what a reader is left with, and a busy machine can catch
    // one. Any move that never ends is let be.
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every(
          (one) =>
            one.playState !== "running" ||
            one.effect?.getComputedTiming().endTime === Infinity,
        ),
    );
    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
});

// The owner's yes, on 6 December 2026, to bigger changes: one job the eye
// can follow, a camera, real values that move, and a machine that is the
// control. Reduced motion makes each move land at once, so a test can
// read where it lands.
test.describe("the camera, the job, and the machine as the control", () => {
  const still = async (
    browser: import("@playwright/test").Browser,
    size = { width: 1280, height: 900 },
  ) => {
    const context = await browser.newContext({
      viewport: size,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    await page.goto(STAGE);
    return { context, page };
  };
  /** How far the camera has moved in, from its transform. */
  const zoom = (page: Page) =>
    page.locator('[data-part="camera"]').evaluate((camera) => {
      const matrix = new DOMMatrix(getComputedStyle(camera).transform);
      return matrix.a;
    });
  const boxOf = async (page: Page, selector: string) => {
    const box = await page.locator(selector).first().boundingBox();
    if (box === null) throw new Error(`${selector} has no box.`);
    return box;
  };

  test("the scene opens wide, moves in on Play, and pulls back at the end", async ({
    browser,
  }) => {
    const { context, page } = await still(browser);
    expect(await zoom(page)).toBe(1);
    await button(page, "Play").click();
    expect(await zoom(page)).toBeGreaterThan(1.3);
    await dots(page).nth(5).click();
    expect(await zoom(page)).toBe(1);
    await context.close();
  });

  test("the path is lit at the end", async ({ browser }) => {
    const { context, page } = await still(browser);
    const track = page.locator(".track").first();
    const before = await track.evaluate(
      (line) => getComputedStyle(line).stroke,
    );
    await dots(page).nth(5).click();
    const after = await track.evaluate((line) => getComputedStyle(line).stroke);
    expect(before).not.toBe(after);
    expect(after).toBe("rgb(255, 200, 61)");
    await context.close();
  });

  test("on a phone, the camera keeps the station at work in the scene", async ({
    browser,
  }) => {
    const { context, page } = await still(browser, { width: 375, height: 812 });
    for (const at of [1, 3, 4]) {
      await dots(page).nth(at).click();
      const scene = await boxOf(page, "[data-scene]");
      const spot = await boxOf(page, "[data-station].working");
      expect(spot.x, String(at)).toBeGreaterThanOrEqual(scene.x - 1);
      expect(spot.x + spot.width, String(at)).toBeLessThanOrEqual(
        scene.x + scene.width + 1,
      );
    }
    await context.close();
  });

  test("a click on a station jumps to its step, and so do Enter and Space", async ({
    page,
  }) => {
    await open(page);
    await stage(page)
      .getByRole("button", { name: "The EHR: go to its step" })
      .click();
    await expect(caption(page)).toHaveText(CAPTIONS[1] ?? "");
    await stage(page)
      .getByRole("button", { name: "The letter: go to its step" })
      .focus();
    await page.keyboard.press("Enter");
    await expect(caption(page)).toHaveText(CAPTIONS[4] ?? "");
    await stage(page)
      .getByRole("button", { name: "Front desk: go to its step" })
      .focus();
    await page.keyboard.press("Space");
    await expect(caption(page)).toHaveText(CAPTIONS[0] ?? "");
  });

  test("the timeline scrubs like a video: between steps the job is between stations, and it settles on the nearest step", async ({
    browser,
  }) => {
    const { context, page } = await still(browser);
    const timeline = stage(page).getByRole("slider", { name: "Timeline" });
    const jobX = () =>
      page
        .locator('[data-part="job"]')
        .evaluate((job) => new DOMMatrix(getComputedStyle(job).transform).e);
    await timeline.evaluate((input: HTMLInputElement) => {
      input.value = "1.5";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Half way from the EHR to the agent.
    const ehr = STATIONS.ehr - STATIONS.desk;
    const agent = STATIONS.agent - STATIONS.desk;
    expect(await jobX()).toBeCloseTo((ehr + agent) / 2, 0);
    await timeline.evaluate((input: HTMLInputElement) => {
      input.value = "2.4";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect(caption(page)).toHaveText(CAPTIONS[2] ?? "");
    expect(await jobX()).toBeCloseTo(agent, 0);
    await expect(timeline).toHaveValue("2");
    await context.close();
  });

  test("the timeline's arrow keys move one whole step", async ({ page }) => {
    await open(page);
    const timeline = stage(page).getByRole("slider", { name: "Timeline" });
    await timeline.focus();
    await page.keyboard.press("ArrowRight");
    await expect(caption(page)).toHaveText(CAPTIONS[1] ?? "");
    await expect(timeline).toHaveValue("1");
    await page.keyboard.press("ArrowLeft");
    await expect(caption(page)).toHaveText(CAPTIONS[0] ?? "");
  });

  test("the record's real values drop into the letter's blanks", async ({
    browser,
  }) => {
    const { context, page } = await still(browser);
    await dots(page).nth(4).click();
    const letter = await boxOf(page, '[data-part="letterform"]');
    for (const name of ["Pat Example", "SAMPLE-0001", "Medication A"]) {
      const value = await boxOf(page, `[data-value="${name}"]`);
      expect(value.x, name).toBeGreaterThanOrEqual(letter.x - 1);
      expect(value.x + value.width, name).toBeLessThanOrEqual(
        letter.x + letter.width + 1,
      );
      expect(value.y, name).toBeGreaterThanOrEqual(letter.y - 1);
      expect(value.y + value.height, name).toBeLessThanOrEqual(
        letter.y + letter.height + 1,
      );
    }
    await context.close();
  });

  test("a note rides on the job as a sticky note, and the job rides back to the step picked", async ({
    page,
  }) => {
    await open(page);
    await dots(page).nth(5).click();
    const sticky = stage(page).locator("[data-sticky]");
    await expect(sticky).toBeHidden();
    await page
      .getByLabel("Add a note for the next run")
      .fill("skip the diagnosis");
    await page
      .getByLabel("Run again from")
      .selectOption({ label: "Pick the fields" });
    await button(page, "Run again").click();
    await expect(sticky).toBeVisible();
    await expect(sticky).toContainText("skip the diagnosis");
    await expect(caption(page)).toHaveText(CAPTIONS[3] ?? "");
  });
});

// The stage is a screen: the owner's idea, with his yes on 6 December
// 2026. A monitor the full width of the page, about 16 by 9. A title card
// before Play. A slim player bar. The scene fills the screen, drawn with
// big, real objects. Mail, Fax, Email, and the note appear inside it, at
// the letter.
test.describe("the screen", () => {
  const screen = (page: Page) => stage(page).locator("[data-screen]");
  const boxOf = async (page: Page, selector: string) => {
    const box = await page.locator(selector).first().boundingBox();
    if (box === null) throw new Error(`${selector} has no box.`);
    return box;
  };
  const inside = (
    inner: { x: number; y: number; width: number; height: number },
    outer: { x: number; y: number; width: number; height: number },
  ) =>
    inner.x >= outer.x - 1 &&
    inner.y >= outer.y - 1 &&
    inner.x + inner.width <= outer.x + outer.width + 1 &&
    inner.y + inner.height <= outer.y + outer.height + 1;

  test("is the full width of the page, and about 16 by 9", async ({ page }) => {
    await page.goto(STAGE);
    const box = await boxOf(page, "[data-screen]");
    const column = await boxOf(page, "main");
    expect(box.width / box.height).toBeGreaterThan(1.7);
    expect(box.width / box.height).toBeLessThan(1.85);
    expect(box.width).toBeGreaterThan(column.width * 0.85);
  });

  test("shows a title card before Play: my name, the page's one heading, and one big Play", async ({
    browser,
  }) => {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto(STAGE);
    const card = screen(page).locator("[data-title-card]");
    await expect(card).toBeVisible();
    await expect(card.getByRole("heading", { level: 1 })).toHaveText(
      "I build software that takes the busywork off your team.",
    );
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(card).toContainText("Jeremiah Carreon");
    await card.getByRole("button", { name: "Play the demo" }).click();
    await expect(card).toHaveCSS("opacity", "0");
    await expect(button(page, "Pause")).toBeVisible();
    await context.close();
  });

  test("a jump also takes the title card away", async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto(STAGE);
    await dots(page).nth(2).click();
    await expect(screen(page).locator("[data-title-card]")).toHaveCSS(
      "opacity",
      "0",
    );
    await context.close();
  });

  test("the caption is a subtitle on the screen, and the scripted line stays on it", async ({
    page,
  }) => {
    await page.goto(STAGE);
    const box = await boxOf(page, "[data-screen]");
    expect(inside(await boxOf(page, "[data-caption]"), box)).toBe(true);
    expect(inside(await boxOf(page, "[data-stage] .notice"), box)).toBe(true);
  });

  test("the player bar holds Play, Back, Next, and the timeline, under the picture", async ({
    page,
  }) => {
    await page.goto(STAGE);
    const bar = stage(page).locator("[data-player-bar]");
    for (const name of ["Play", "Back", "Next"]) {
      await expect(
        bar.getByRole("button", { name, exact: true }),
      ).toBeVisible();
    }
    await expect(bar.getByRole("slider", { name: "Timeline" })).toBeVisible();
    const screenBox = await boxOf(page, "[data-screen]");
    const barBox = await boxOf(page, "[data-player-bar]");
    expect(barBox.y).toBeGreaterThanOrEqual(screenBox.y + screenBox.height - 1);
  });

  test("Mail, Fax, Email, and the note are on the screen at the letter, and not before", async ({
    browser,
  }) => {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto(STAGE);
    const panel = stage(page).locator("[data-send-panel]");
    for (const at of [0, 1, 2, 3]) {
      await dots(page).nth(at).click();
      await expect(panel, String(at)).toBeHidden();
    }
    for (const at of [4, 5]) {
      await dots(page).nth(at).click();
      await expect(panel, String(at)).toBeVisible();
      expect(
        inside(
          await boxOf(page, "[data-send-panel]"),
          await boxOf(page, "[data-screen]"),
        ),
        String(at),
      ).toBe(true);
    }
    await context.close();
  });

  test("the scene is drawn with big, real objects, not icon tiles", async ({
    page,
  }) => {
    await page.goto(STAGE);
    const screenBox = await boxOf(page, "[data-screen]");
    for (const object of [
      "desk",
      "cabinet",
      "worker",
      "writing-desk",
      "mailbox",
      "fax",
      "inbox",
    ]) {
      const box = await boxOf(page, `[data-object="${object}"]`);
      expect(box.width, object).toBeGreaterThan(screenBox.width * 0.05);
      expect(box.height, object).toBeGreaterThan(screenBox.height * 0.12);
    }
    await expect(stage(page).locator(".tile")).toHaveCount(0);
  });

  test("it moves a little even at rest", async ({ page }) => {
    await page.goto(STAGE);
    const moving = await screen(page).evaluate((box) =>
      box
        .getAnimations({ subtree: true })
        .some(
          (one) => one instanceof CSSAnimation && one.playState === "running",
        ),
    );
    expect(moving).toBe(true);
  });
});
