import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { EMAIL, PHONE, POSTAL, STREET, TEN_DIGITS } from "./private-shapes";

// The last line of defence for what must stay private. These tests read
// the built site, file by file, the way a visitor could.
//
// What must never appear: a phone number, any email address but the public
// one, a street address, and a postal code. A city may appear on the
// resume, and only there.
//
// The tests use general patterns only. No private value is written here.

const dist = join(import.meta.dirname, "..", "dist");
const publicEmail = "me@jeremiahcarreon.com";
const resumeFiles = ["resume.html", "resume.txt", "resume.json"];

// Files a browser or a terminal would show as text. A file with no dot in
// its name, such as _headers, counts too.
const TEXT_FILE = /(\.(html|txt|json|xml|css|svg|js|mjs|map)|^[^.]+)$/;

/** Every text file in the built site, as a path from its root. */
function textFiles(folder = ""): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(dist, folder), {
    withFileTypes: true,
  })) {
    const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
    if (entry.isDirectory()) found.push(...textFiles(path));
    else if (TEXT_FILE.test(entry.name)) found.push(path);
  }
  return found.sort();
}

const read = (path: string) => readFileSync(join(dist, path), "utf8");

/** The files, of those given, whose text matches the pattern. */
function filesMatching(paths: string[], pattern: RegExp): string[] {
  return paths.filter((path) => pattern.test(read(path)));
}

/** Fails unless the three resume formats are built, so a scan has them to read. */
function resumeIsBuilt(): void {
  for (const file of resumeFiles) {
    expect(existsSync(join(dist, file)), `${file} is built`).toBe(true);
  }
}

// Made-up numbers and addresses, planted to show the scan finds them.
const separated = [
  "555-010-0142",
  "555.010.0142",
  "555 010 0142",
  "(555) 010-0142",
  "+1 555-010-0142",
];
const oneSeparator = [
  "555-0100142",
  "555010-0142",
  "555 0100142",
  "(555)0100142",
];
const oddlySpaced = [
  "5550100142",
  "15550100142",
  "5550-100142",
  "55 50 10 01 42",
  "5.5.5.0.1.0.0.1.4.2",
];
const ordinary = [
  "Saved $8,000/month ($96K/year) for 1,500+ dealers and 4,800+ tests (>90% coverage).",
  "Cut mobile LCP from 34.7s to 3.2s for 2,893 SKUs and 9,000+ URLs.",
  "Sep 2016 to Feb 2025, then 2014-10 to 2015-02.",
  "Built in 3 Weeks for 12 years of use by 17 Example stores.",
  "Shipped the OpenAPI 3 REST API and moved 4 Sample Teams to Example Drive storage.",
  "Lake Sample, CA",
  "Southern California (Open to Remote / SoCal Hybrid)",
];

test.describe("the scan itself", () => {
  test("finds a phone number in each common shape", () => {
    for (const planted of separated) {
      expect(PHONE.test(`Call ${planted} any time.`), planted).toBe(true);
    }
  });

  test("finds a phone number with only one separator", () => {
    for (const planted of oneSeparator) {
      expect(PHONE.test(`Call ${planted} any time.`), planted).toBe(true);
    }
  });

  test("the wide pattern finds all of those, and ten digits however they are spaced", () => {
    for (const planted of [...separated, ...oneSeparator, ...oddlySpaced]) {
      expect(TEN_DIGITS.test(`Call ${planted} any time.`), planted).toBe(true);
    }
  });

  test("neither pattern takes a resume's ordinary numbers for a phone number", () => {
    for (const text of ordinary) {
      expect(PHONE.test(text), text).toBe(false);
      expect(TEN_DIGITS.test(text), text).toBe(false);
    }
  });

  test("a CI run number and a build time are why the wide pattern is not used on every file", () => {
    for (const text of [
      "CI run 47267896540",
      "04 DEC 2026 05:42 UTC",
      "2026-12-04T05:14:09Z",
      "max-age=31536000",
    ]) {
      expect(PHONE.test(text), text).toBe(false);
    }
    expect(TEN_DIGITS.test("CI run 47267896540")).toBe(true);
  });

  test("finds a street address written out", () => {
    for (const planted of [
      "1 Example Road, Sampletown, CA",
      "4521 North Sample Creek Blvd, Sampletown",
      "The office at 77 Example Street closed.",
      "77 Example St",
    ]) {
      expect(STREET.test(planted), planted).toBe(true);
    }
  });

  test("finds a postal code after a state, or with its four extra digits", () => {
    for (const planted of [
      "Sampletown, CA 90000",
      "Sampletown, CA 90000-1234",
      "Mail it to 90000-1234 today.",
    ]) {
      expect(POSTAL.test(planted), planted).toBe(true);
    }
  });

  test("does not take a city and a state, or a resume's ordinary words, for an address", () => {
    for (const text of ordinary) {
      expect(STREET.test(text), text).toBe(false);
      expect(POSTAL.test(text), text).toBe(false);
    }
  });

  test("finds every email address in a text, public or not", () => {
    const text = `Write to ${publicEmail} or ada.personal@mail.example today.`;
    expect(text.match(EMAIL)).toEqual([
      publicEmail,
      "ada.personal@mail.example",
    ]);
  });

  test("reads the whole built site: pages, text files, and files with no extension", () => {
    const files = textFiles();
    expect(files).toContain("index.html");
    expect(files).toContain("card.txt");
    expect(files).toContain("_headers");
    expect(files).toContain(".well-known/security.txt");
    expect(files.length).toBeGreaterThanOrEqual(10);
  });
});

test.describe("what the built site must not hold", () => {
  test("the three resume formats are in the built site, so the checks below have something to read", () => {
    resumeIsBuilt();
  });

  test("no file holds anything shaped like a phone number", () => {
    resumeIsBuilt();
    expect(filesMatching(textFiles(), PHONE)).toEqual([]);
  });

  // The foot of the resume page carries the build's facts, as every
  // page's does. One of them is the CI run, a number of eleven digits
  // that GitHub hands out. It is there only when this repo's CI made the
  // build. The foot also links to the commit the page was built from, by
  // its whole ID: forty characters from 0 to 9 and a to f, which can hold
  // ten digits in a row, as 26d8111942479f… does. Those two exact values
  // are taken out before the page is scanned. Any other run of ten digits
  // still fails, in the foot as anywhere.
  test("the resume formats hold no ten digits either, however they are spaced, but for this build's own CI run number and commit", () => {
    resumeIsBuilt();
    const run = process.env.GITHUB_RUN_ID ?? "";
    const byThisRepo =
      process.env.GITHUB_ACTIONS === "true" &&
      process.env.GITHUB_REPOSITORY === "jeremiahcarreon/jeremiahcarreon.com" &&
      /^[0-9]+$/.test(run);
    // Read from git, as the build reads it.
    const commit = execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
    const found = resumeFiles.filter((file) => {
      let text = read(file);
      if (file === "resume.html") {
        text = text.replaceAll(commit, "");
        if (byThisRepo) text = text.replaceAll(run, "");
      }
      return TEN_DIGITS.test(text);
    });
    expect(found).toEqual([]);
    // A commit ID like this one is what the scan has to pass over.
    const like = "26d8111942479f10c5f2268e997b4bfee21d06c2";
    expect(TEN_DIGITS.test(`commit/${like}`)).toBe(true);
    expect(TEN_DIGITS.test(`commit/${like}`.replaceAll(like, ""))).toBe(false);
    // Taking it out hides no other number next to it.
    expect(
      TEN_DIGITS.test(`commit/${like} 5550100142`.replaceAll(like, "")),
    ).toBe(true);
    // Taking one number out hides no other: a second number next to it
    // is still found.
    expect(
      TEN_DIGITS.test("run 47518229052".replaceAll("47518229052", "")),
    ).toBe(false);
    expect(
      TEN_DIGITS.test(
        "run 47518229052, 5550100142".replaceAll("47518229052", ""),
      ),
    ).toBe(true);
  });

  test("no file holds anything shaped like a street address", () => {
    resumeIsBuilt();
    expect(filesMatching(textFiles(), STREET)).toEqual([]);
  });

  test("no file holds anything shaped like a postal code", () => {
    resumeIsBuilt();
    expect(filesMatching(textFiles(), POSTAL)).toEqual([]);
  });

  test("every email address, in every file, is the public one", () => {
    resumeIsBuilt();
    const found = new Map<string, string[]>();
    for (const file of textFiles()) {
      for (const address of read(file).match(EMAIL) ?? []) {
        found.set(address, [...(found.get(address) ?? []), file]);
      }
    }
    // The scan has to see the public address in the resume, or it proves
    // nothing about the others.
    expect(found.get(publicEmail) ?? []).toEqual(
      expect.arrayContaining(resumeFiles),
    );
    expect([...found.keys()]).toEqual([publicEmail]);
  });

  test("the resume's location holds a city, a region, and a country, and nothing closer", () => {
    resumeIsBuilt();
    const resume = JSON.parse(read("resume.json")) as {
      basics: { location: Record<string, unknown> };
    };
    const keys = Object.keys(resume.basics.location);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(["city", "region", "countryCode"]).toContain(key);
    }
    expect(read("resume.json")).not.toMatch(/"(phone|address|postalCode)"\s*:/);
  });

  test("the city stays on the resume: no other file names it", () => {
    resumeIsBuilt();
    const resume = JSON.parse(read("resume.json")) as {
      basics: { location: { city?: string } };
    };
    // Read from the resume itself, so the city is not written in this file.
    const city = resume.basics.location.city ?? "";
    expect(city.length, "the resume names a city").toBeGreaterThan(2);
    const others = textFiles().filter((file) => !resumeFiles.includes(file));
    expect(others).toContain("index.html");
    expect(others).toContain("short.html");
    expect(others).toContain("card.txt");
    expect(others.filter((file) => read(file).includes(city))).toEqual([]);
  });
});
