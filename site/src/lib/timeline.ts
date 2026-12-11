// The timeline's logic, with nothing from Astro in it, so it can be
// tested on its own. src/data/timeline.ts feeds it the posts collection
// and the resume.

import type { PostData } from "./post-schema";
import { monthOf } from "./resume";

/** One entry, as the posts collection gives it. */
export interface Entry {
  id: string;
  data: PostData;
  body?: string;
}

/** One event on the line. */
export interface TimelineEvent {
  /** The event's anchor on the front page, and its page's name. */
  slug: string;
  title: string;
  date: Date;
  when: string;
  summary: string;
  chapter: string | undefined;
  /** The post's own page. A marker has none. */
  page: string | undefined;
  /** A link to somewhere else, for a marker that has one. */
  link: { href: string; label: string } | undefined;
  /** A post that waits for its final yes. A marker never does. */
  review: boolean;
}

type Side = "left" | "right";

export type Row =
  | { kind: "year"; year: number; afterGap: boolean }
  | { kind: "chapter"; name: string }
  | {
      kind: "event";
      event: TimelineEvent;
      /** Where the card sits. */
      side: Side;
      /** Where the line swings out to: the date's side, away from the card. */
      swing: Side;
      /** Which of TILTS the card leans by. */
      tilt: number;
    };

/**
 * How far each card leans, in degrees, in turn. Never more than 0.7 either
 * way, and never the same twice in a row. The page's styles hold one class
 * for each, in the same order.
 */
export const TILTS = [-0.7, 0.45, -0.3, 0.6, -0.55, 0.35, -0.45, 0.7] as const;

export const postPath = (slug: string) => `/posts/${slug}`;

const yearOf = (event: TimelineEvent) => event.date.getUTCFullYear();

/** Oldest first. Two events on the same day go in the order of their names. */
function inOrder(events: TimelineEvent[]): TimelineEvent[] {
  return [...events].sort(
    (a, b) =>
      a.date.getTime() - b.date.getTime() ||
      (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0),
  );
}

/**
 * Every event to show, in order: each entry that is not a draft, and the
 * markers given. An entry with a body is a post with a page. One with no
 * body is a marker.
 */
export function eventsFrom(
  entries: Entry[],
  markers: TimelineEvent[] = [],
): TimelineEvent[] {
  const posts = entries
    .filter((entry) => !entry.data.draft)
    .map((entry): TimelineEvent => {
      const hasBody = (entry.body ?? "").trim() !== "";
      return {
        slug: entry.id,
        title: entry.data.title,
        date: entry.data.date,
        when: entry.data.when,
        summary: entry.data.summary,
        chapter: entry.data.chapter,
        page: hasBody ? postPath(entry.id) : undefined,
        link: undefined,
        review: entry.data.review,
      };
    });
  const all = inOrder([...posts, ...markers]);
  const seen = new Set<string>();
  for (const event of all) {
    if (seen.has(event.slug)) {
      throw new Error(`Two timeline events share the address "${event.slug}".`);
    }
    seen.add(event.slug);
  }
  return all;
}

/** A marker for the start of each job in the resume. Each links to the resume. */
export function markersFromJobs(
  jobs: { name: string; position: string; start: string }[],
): TimelineEvent[] {
  return jobs.map((job) => ({
    slug: `work-${job.start}`,
    title: job.position,
    date: new Date(`${job.start}-01T00:00:00Z`),
    when: monthOf(job.start),
    summary: job.name,
    chapter: undefined,
    page: undefined,
    link: { href: "/resume", label: "Resume" },
    review: false,
  }));
}

/**
 * Says whether a post belongs in the sitemap and the feed: it has a page,
 * and it is not waiting for its final yes.
 */
export const isListed = (event: TimelineEvent): boolean =>
  event.page !== undefined && !event.review;

/** The posts just before and after one post. Markers are skipped. */
export function neighboursOf(
  events: TimelineEvent[],
  slug: string,
): { earlier: TimelineEvent | undefined; later: TimelineEvent | undefined } {
  const posts = events.filter((event) => event.page !== undefined);
  const at = posts.findIndex((event) => event.slug === slug);
  if (at === -1) throw new Error(`"${slug}" is not a post on the timeline.`);
  return { earlier: posts[at - 1], later: posts[at + 1] };
}

/**
 * The line, top to bottom: a year label where the year changes, a
 * chapter's name where it starts, and each event, on alternate sides.
 */
export function rowsOf(events: TimelineEvent[]): Row[] {
  const rows: Row[] = [];
  let year: number | undefined;
  let chapter: string | undefined;
  for (const [at, event] of events.entries()) {
    const side: Side = at % 2 === 0 ? "left" : "right";
    const thisYear = yearOf(event);
    if (thisYear !== year) {
      rows.push({
        kind: "year",
        year: thisYear,
        afterGap: year !== undefined && thisYear - year > 1,
      });
      year = thisYear;
    }
    if (event.chapter !== undefined && event.chapter !== chapter) {
      rows.push({ kind: "chapter", name: event.chapter });
    }
    chapter = event.chapter;
    rows.push({
      kind: "event",
      event,
      side,
      swing: side === "left" ? "right" : "left",
      tilt: at % TILTS.length,
    });
  }
  return rows;
}

// Each row draws its own piece of the line in a box 160 wide and 100 tall,
// which the page stretches to the row. Every piece starts and ends at the
// middle, going straight down, so the pieces join into one line however
// many rows there are and however tall each is.
const MIDDLE = 80;
const BOX_WIDTH = 160;
const SWING_TO: Record<Side, number> = { left: 28, right: 132 };

/** The piece of the line for one row, as an SVG path in its 160 by 100 box. */
export function linePath(row: Row): string {
  if (row.kind === "event") {
    const x = String(SWING_TO[row.swing]);
    // Out from the middle to the swing at half height, and back. Each
    // control point shares its x with the point it leaves or meets, so
    // the line runs straight down at the top, the swing, and the bottom.
    return `M${String(MIDDLE)} 0 C${String(MIDDLE)} 25 ${x} 25 ${x} 50 S${String(MIDDLE)} 75 ${String(MIDDLE)} 100`;
  }
  if (row.kind === "year" && row.afterGap) {
    // A break for the skipped years, with two short strokes across it.
    return "M80 0 V34 M80 54 V100 M70 38 L90 30 M70 58 L90 50";
  }
  return `M${String(MIDDLE)} 0 V100`;
}

/** Where an event's dot sits across its box, as a share of the width. */
export const dotAt = (swing: Side): number => SWING_TO[swing] / BOX_WIDTH;

/** Each year that holds an event, once, oldest first. */
export function yearsOf(events: TimelineEvent[]): number[] {
  return [...new Set(events.map(yearOf))];
}

const escapeXml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");

/**
 * The feed: RSS 2.0, the listed posts newest first, each with its
 * summary. An entry's date only sorts it, so no item carries a date.
 */
export function feedXml(input: {
  site: URL;
  title: string;
  description: string;
  events: TimelineEvent[];
}): string {
  const { site, title, description } = input;
  const posts = input.events.filter(isListed).reverse();
  const at = (path: string) => escapeXml(new URL(path, site).href);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escapeXml(title)}</title>`,
    `    <link>${at("/")}</link>`,
    `    <description>${escapeXml(description)}</description>`,
    "    <language>en</language>",
    `    <atom:link href="${at("/feed.xml")}" rel="self" type="application/rss+xml"/>`,
    ...posts.map((post) =>
      [
        "    <item>",
        `      <title>${escapeXml(post.title)}</title>`,
        `      <link>${at(post.page ?? "")}</link>`,
        `      <guid isPermaLink="true">${at(post.page ?? "")}</guid>`,
        `      <description>${escapeXml(post.summary)}</description>`,
        "    </item>",
      ].join("\n"),
    ),
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}

/**
 * What is wrong with the audio and video in a post's HTML. Each must have
 * controls, load none of its media until the reader presses play, and
 * never play by itself. A video may have a poster. It is a picture from
 * this site, like any figure, and counts toward the page's weight.
 */
export function mediaProblems(html: string): string[] {
  const problems: string[] = [];
  for (const match of html.matchAll(/<(audio|video)\b([^>]*)>/gi)) {
    const tag = match[1].toLowerCase();
    const attributes = match[2].toLowerCase();
    const has = (name: string) =>
      new RegExp(`(^|\\s)${name}(\\s|=|$)`).test(attributes);
    if (!has("controls")) problems.push(`A ${tag} has no controls.`);
    if (!/(^|\s)preload=("none"|'none'|none(\s|$))/.test(attributes)) {
      problems.push(`A ${tag} must say preload="none".`);
    }
    if (has("autoplay")) problems.push(`A ${tag} must not play by itself.`);
  }
  return problems;
}
