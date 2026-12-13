import { describe, expect, test } from "vitest";
import {
  eventsFrom,
  feedXml,
  isListed,
  markersFromJobs,
  mediaProblems,
  neighboursOf,
  dotAt,
  linePath,
  rowsOf,
  TILTS,
  yearsOf,
  type Entry,
  type TimelineEvent,
} from "./timeline";

// Entries as the posts collection gives them. The words are test data.
function entry(
  id: string,
  date: string,
  more: {
    body?: string;
    draft?: boolean;
    chapter?: string;
    review?: boolean;
  } = {},
): Entry {
  return {
    id,
    data: {
      title: `Title ${id}`,
      date: new Date(`${date}T00:00:00Z`),
      when: `When ${id}`,
      summary: `Summary ${id}`,
      chapter: more.chapter,
      draft: more.draft ?? false,
      review: more.review ?? false,
    },
    body: more.body ?? `Body of ${id}.`,
  };
}

const marker = (id: string, date: string) => entry(id, date, { body: "" });

const slugs = (events: TimelineEvent[]) => events.map((event) => event.slug);

describe("the order of the timeline", () => {
  test("puts the oldest first, whatever order the files come in", () => {
    const events = eventsFrom([
      entry("c", "2010-05-01"),
      entry("a", "1998-06-01"),
      entry("b", "2004-01-15"),
    ]);
    expect(slugs(events)).toEqual(["a", "b", "c"]);
  });

  test("puts two events on the same day in the order of their names, both ways round", () => {
    const one = entry("same-day-b", "2020-02-02");
    const two = entry("same-day-a", "2020-02-02");
    expect(slugs(eventsFrom([one, two]))).toEqual(["same-day-a", "same-day-b"]);
    expect(slugs(eventsFrom([two, one]))).toEqual(["same-day-a", "same-day-b"]);
  });

  test("sorts the markers it is given in with the posts", () => {
    const work = markersFromJobs([
      { name: "Company B", position: "Role B", start: "2015-02" },
    ]);
    const events = eventsFrom(
      [entry("early", "2014-01-01"), entry("late", "2016-01-01")],
      work,
    );
    expect(slugs(events)).toEqual(["early", "work-2015-02", "late"]);
  });

  test("refuses two events with the same address", () => {
    const work = markersFromJobs([
      { name: "Company", position: "Role", start: "2015-02" },
    ]);
    expect(() =>
      eventsFrom([entry("work-2015-02", "2001-01-01")], work),
    ).toThrow(/work-2015-02/);
  });
});

describe("drafts", () => {
  test("are left out of the events, so no list or link can reach them", () => {
    const events = eventsFrom([
      entry("kept", "2001-01-01"),
      entry("draft", "2002-01-01", { draft: true }),
      entry("also-kept", "2003-01-01"),
    ]);
    expect(slugs(events)).toEqual(["kept", "also-kept"]);
    expect(neighboursOf(events, "kept").later?.slug).toBe("also-kept");
  });
});

describe("posts and markers", () => {
  test("an entry with a body gets its own page", () => {
    const [event] = eventsFrom([entry("post", "2001-01-01")]);
    expect(event.page).toBe("/posts/post");
  });

  test("an entry with no body, or only blank lines, is a marker with no page and no link", () => {
    const events = eventsFrom([
      marker("empty", "2001-01-01"),
      entry("blank", "2002-01-01", { body: "\n  \n" }),
    ]);
    expect(events.map((event) => event.page)).toEqual([undefined, undefined]);
    expect(events.map((event) => event.link)).toEqual([undefined, undefined]);
  });

  test("a work marker is the start month, position, and company, and links to the resume", () => {
    expect(
      markersFromJobs([
        { name: "Company A", position: "Role A", start: "2025-03" },
      ]),
    ).toEqual([
      {
        slug: "work-2025-03",
        title: "Role A",
        date: new Date("2025-03-01T00:00:00Z"),
        when: "Mar 2025",
        summary: "Company A",
        chapter: undefined,
        page: undefined,
        link: { href: "/resume", label: "Resume" },
        review: false,
      },
    ]);
  });
});

// A post in review is built and shown like any other, but nothing that
// invites search engines to keep it lists it.
describe("posts in review", () => {
  const events = eventsFrom([
    entry("done", "2001-01-01"),
    entry("pending", "2002-01-01", { review: true }),
    marker("marker", "2003-01-01"),
    entry("also-done", "2004-01-01"),
  ]);
  const bySlug = (slug: string) => events.find((event) => event.slug === slug);

  test("are on the timeline, with a page, in date order", () => {
    expect(slugs(events)).toEqual(["done", "pending", "marker", "also-done"]);
    expect(bySlug("pending")?.page).toBe("/posts/pending");
  });

  test("carry the field, and every other event is not in review", () => {
    expect(events.map((event) => event.review)).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });

  test("are Earlier and Later to their neighbours like any other post", () => {
    expect(neighboursOf(events, "done").later?.slug).toBe("pending");
    expect(neighboursOf(events, "also-done").earlier?.slug).toBe("pending");
    expect(neighboursOf(events, "pending")).toMatchObject({
      earlier: { slug: "done" },
      later: { slug: "also-done" },
    });
  });

  test("are not listed, and neither is a marker", () => {
    expect(events.filter(isListed).map((event) => event.slug)).toEqual([
      "done",
      "also-done",
    ]);
  });

  test("are left out of the feed", () => {
    const xml = feedXml({
      site: new URL("https://example.test"),
      title: "Feed title",
      description: "Feed line",
      events,
    });
    expect(xml).toContain("<title>Title done</title>");
    expect(xml).toContain("<title>Title also-done</title>");
    expect(xml).not.toContain("pending");
  });
});

describe("earlier and later", () => {
  const events = eventsFrom([
    entry("first", "2001-01-01"),
    marker("marker-a", "2002-01-01"),
    entry("middle", "2003-01-01"),
    marker("marker-b", "2004-01-01"),
    marker("marker-c", "2005-01-01"),
    entry("last", "2006-01-01"),
    marker("marker-after", "2007-01-01"),
  ]);

  test("the first post has only a later one", () => {
    const { earlier, later } = neighboursOf(events, "first");
    expect(earlier).toBeUndefined();
    expect(later?.slug).toBe("middle");
  });

  test("the last post has only an earlier one, even with a marker after it", () => {
    const { earlier, later } = neighboursOf(events, "last");
    expect(earlier?.slug).toBe("middle");
    expect(later).toBeUndefined();
  });

  test("skip every marker in between, one or many", () => {
    const { earlier, later } = neighboursOf(events, "middle");
    expect(earlier?.slug).toBe("first");
    expect(later?.slug).toBe("last");
  });

  test("follow the same-day order", () => {
    const sameDay = eventsFrom([
      entry("day-b", "2001-01-01"),
      entry("day-a", "2001-01-01"),
    ]);
    expect(neighboursOf(sameDay, "day-a").later?.slug).toBe("day-b");
    expect(neighboursOf(sameDay, "day-b").earlier?.slug).toBe("day-a");
  });

  test("a single post has neither", () => {
    expect(
      neighboursOf(eventsFrom([entry("only", "2001-01-01")]), "only"),
    ).toEqual({ earlier: undefined, later: undefined });
  });

  test("asking for a slug that is not a post is an error", () => {
    expect(() => neighboursOf(events, "marker-a")).toThrow(/marker-a/);
    expect(() => neighboursOf(events, "nope")).toThrow(/nope/);
  });
});

describe("the rows of the line", () => {
  const events = eventsFrom([
    entry("a", "2001-03-01", { chapter: "One" }),
    entry("b", "2001-07-01", { chapter: "One" }),
    entry("c", "2002-01-01", { chapter: "One" }),
    entry("d", "2006-01-01"),
    entry("e", "2006-05-01", { chapter: "Two" }),
    entry("f", "2007-01-01", { chapter: "One" }),
  ]);
  const rows = rowsOf(events);

  test("a year label where the year changes, with a break only where years are skipped", () => {
    expect(rows.filter((row) => row.kind === "year")).toEqual([
      { kind: "year", year: 2001, afterGap: false },
      { kind: "year", year: 2002, afterGap: false },
      { kind: "year", year: 2006, afterGap: true },
      { kind: "year", year: 2007, afterGap: false },
    ]);
  });

  test("a chapter's name where it starts, and again if it starts over later", () => {
    const shape = rows.map((row) =>
      row.kind === "year"
        ? String(row.year)
        : row.kind === "chapter"
          ? `chapter ${row.name}`
          : row.event.slug,
    );
    expect(shape).toEqual([
      "2001",
      "chapter One",
      "a",
      "b",
      "2002",
      "c",
      "2006",
      "d",
      "chapter Two",
      "e",
      "2007",
      "chapter One",
      "f",
    ]);
  });

  test("events take turns, left then right", () => {
    expect(
      rows.flatMap((row) => (row.kind === "event" ? [row.side] : [])),
    ).toEqual(["left", "right", "left", "right", "left", "right"]);
  });

  // The Journal look. The line swings out toward the date, which sits on
  // the other side from the card.
  test("an event's line swings toward its date, away from its card", () => {
    expect(
      rows.flatMap((row) =>
        row.kind === "event" ? [`${row.side} ${row.swing}`] : [],
      ),
    ).toEqual([
      "left right",
      "right left",
      "left right",
      "right left",
      "left right",
      "right left",
    ]);
  });

  test("each card tilts a little, between -0.7 and 0.7 degrees, and no two cards in a row tilt the same", () => {
    const tilts = rows.flatMap((row) =>
      row.kind === "event" ? [TILTS[row.tilt]] : [],
    );
    for (const tilt of tilts) {
      expect(tilt).toBeGreaterThanOrEqual(-0.7);
      expect(tilt).toBeLessThanOrEqual(0.7);
    }
    for (const [at, tilt] of tilts.entries()) {
      if (at > 0) expect(tilt).not.toBe(tilts[at - 1]);
    }
    expect(new Set(tilts).size).toBeGreaterThan(2);
  });

  test("the tilts follow the events, not the year and chapter rows between them", () => {
    const tilts = rows.flatMap((row) =>
      row.kind === "event" ? [row.tilt] : [],
    );
    expect(tilts).toEqual(tilts.map((_tilt, at) => at % TILTS.length));
  });

  test("the years to jump to are each year once, oldest first", () => {
    expect(yearsOf(events)).toEqual([2001, 2002, 2006, 2007]);
  });

  test("an empty timeline has no rows and no years", () => {
    expect(rowsOf([])).toEqual([]);
    expect(yearsOf([])).toEqual([]);
  });
});

// Each row draws its own piece of the line, in a box 160 wide and 100
// tall that the page stretches to the row. Every piece starts and ends at
// the middle, going straight down, so the pieces join into one unbroken
// line, whatever the number of rows and however tall each one is.
describe("the piece of the line in each row", () => {
  /** The numbers in a path, as [x, y] pairs. */
  const points = (path: string) => {
    const numbers = (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    const pairs: [number, number][] = [];
    for (let at = 0; at < numbers.length; at += 2) {
      pairs.push([numbers[at] ?? NaN, numbers[at + 1] ?? NaN]);
    }
    return pairs;
  };

  test("a row with no event is a straight line down the middle", () => {
    expect(linePath({ kind: "chapter", name: "One" })).toBe("M80 0 V100");
    expect(linePath({ kind: "year", year: 2001, afterGap: false })).toBe(
      "M80 0 V100",
    );
  });

  test("a year after skipped years breaks the line, with two short strokes across the break", () => {
    const path = linePath({ kind: "year", year: 2006, afterGap: true });
    expect(path).toBe("M80 0 V34 M80 54 V100 M70 38 L90 30 M70 58 L90 50");
  });

  test.each([
    ["right", 132],
    ["left", 28],
  ] as const)(
    "an event that swings %s leaves the middle at the top, reaches x %i at the middle of the row, and comes back at the bottom",
    (swing, x) => {
      const event = eventsFrom([entry("a", "2001-03-01")]).at(0);
      if (!event) throw new Error("No event.");
      const path = linePath({
        kind: "event",
        event,
        side: swing === "right" ? "left" : "right",
        swing,
        tilt: 0,
      });
      expect(path).toBe(
        `M80 0 C80 25 ${String(x)} 25 ${String(x)} 50 S80 75 80 100`,
      );
      const all = points(path);
      // Starts and ends in the middle.
      expect(all[0]).toEqual([80, 0]);
      expect(all.at(-1)).toEqual([80, 100]);
      // Straight down at the start, at the swing, and at the end: each
      // control point shares its x with the point it leaves or meets.
      expect(all[1]?.[0]).toBe(80);
      expect(all[2]?.[0]).toBe(x);
      expect(all[3]).toEqual([x, 50]);
      expect(all[4]?.[0]).toBe(80);
    },
  );

  test("the dot sits where the line swings widest, as a share of the box", () => {
    expect(dotAt("right")).toBe(132 / 160);
    expect(dotAt("left")).toBe(28 / 160);
  });
});

describe("the feed", () => {
  const site = new URL("https://example.test");
  const events = eventsFrom([
    entry("old", "2001-01-01"),
    marker("marker", "2002-01-01"),
    entry("new", "2003-01-01"),
    entry("draft", "2004-01-01", { draft: true }),
  ]);
  const xml = feedXml({
    site,
    title: "Feed title",
    description: "Feed line",
    events,
  });
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(
    (match) => match[1],
  );

  test("lists the posts newest first, with no marker and no draft", () => {
    expect(items).toHaveLength(2);
    expect(items[0]).toContain("<title>Title new</title>");
    expect(items[1]).toContain("<title>Title old</title>");
    expect(xml).not.toContain("marker");
    expect(xml).not.toContain("draft");
  });

  test("gives each post its address and its summary", () => {
    expect(items[0]).toContain("<link>https://example.test/posts/new</link>");
    expect(items[0]).toContain(
      '<guid isPermaLink="true">https://example.test/posts/new</guid>',
    );
    expect(items[0]).toContain("<description>Summary new</description>");
  });

  test("names the site and its own address", () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain("<title>Feed title</title>");
    expect(xml).toContain("<description>Feed line</description>");
    expect(xml).toContain('href="https://example.test/feed.xml"');
  });

  test("shows no date, because an entry's date only sorts it", () => {
    expect(xml).not.toContain("pubDate");
  });

  test("escapes what XML would read as markup", () => {
    const [risky] = eventsFrom([entry("risky", "2001-01-01")]);
    const out = feedXml({
      site,
      title: "A & B",
      description: "<b>",
      events: [{ ...risky, title: 'Fish & "chips" <here>' }],
    });
    expect(out).toContain("<title>A &amp; B</title>");
    expect(out).toContain("<description>&lt;b&gt;</description>");
    expect(out).toContain(
      "<title>Fish &amp; &quot;chips&quot; &lt;here&gt;</title>",
    );
  });
});

describe("media in a post", () => {
  test("is fine when it loads nothing until play", () => {
    expect(
      mediaProblems(
        '<audio controls preload="none" src="/a.mp3"></audio><video controls preload="none" src="/v.mp4"></video>',
      ),
    ).toEqual([]);
  });

  test("is refused when it could load before play, or play by itself", () => {
    expect(mediaProblems('<audio controls src="/a.mp3"></audio>')).toHaveLength(
      1,
    );
    expect(
      mediaProblems('<video controls preload="metadata" src="/v.mp4"></video>'),
    ).toHaveLength(1);
    expect(
      mediaProblems(
        '<video controls preload="none" autoplay src="/v.mp4"></video>',
      ),
    ).toHaveLength(1);
  });

  test("may show a poster, a picture like any figure, while the video itself waits for play", () => {
    expect(
      mediaProblems(
        '<video controls preload="none" poster="/p.png" src="/v.mp4"></video>',
      ),
    ).toEqual([]);
    expect(
      mediaProblems('<video controls poster="/p.png" src="/v.mp4"></video>'),
    ).toHaveLength(1);
  });

  test("is refused with no controls, since a reader could not press play", () => {
    expect(
      mediaProblems('<audio preload="none" src="/a.mp3"></audio>'),
    ).toHaveLength(1);
  });

  test("reads tags in any letter case", () => {
    expect(mediaProblems('<VIDEO CONTROLS SRC="/v.mp4"></VIDEO>')).toHaveLength(
      1,
    );
    expect(
      mediaProblems('<VIDEO CONTROLS PRELOAD="none" SRC="/v.mp4"></VIDEO>'),
    ).toEqual([]);
  });
});
