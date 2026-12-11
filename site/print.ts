// Prints two files into the built site: the link preview picture, and
// the resume as a PDF.
//
//   pnpm run build && pnpm run print
//
// It prints into site/dist. A test hands it another folder to print into.
//
// The picture is a photo of the page at /link-preview. The PDF is the
// page at /resume, printed on US Letter. Both are made with the same
// browser the tests use. CI runs this after the build and before the
// browser tests, so the tests see the files a visitor would get.
//
// No server is started. The browser's requests are answered straight
// from the built folder. A request for anything that is not there stops
// the run, and so does a typeface that did not load. A picture or a page
// drawn with a stand-in typeface would be wrong and would not say so.
//
// The PDF is read back before it is written. If it is not two pages of
// US Letter, nothing is written and the run stops.

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { picture, pngSize } from "./src/lib/link-preview.ts";
import { readPdf } from "./src/lib/pdf.ts";
import { pdfProblems, resumePdf } from "./src/lib/resume-pdf.ts";

const built = process.argv[2] ?? join(import.meta.dirname, "dist");
// The browser needs some address to ask for. Nothing is sent to it.
const origin = "https://jeremiahcarreon.com";

const types = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".woff2", "font/woff2"],
]);

/** The built file that answers an address, with its type. */
function fileFor(address: URL): { file: string; type: string } | undefined {
  if (address.origin !== origin) return undefined;
  // A page is written as link-preview.html and served at /link-preview.
  const path =
    extname(address.pathname) === ""
      ? `${address.pathname}.html`
      : address.pathname;
  const file = join(built, normalize(path));
  const type = types.get(extname(file));
  if (type === undefined || !file.startsWith(built + sep)) return undefined;
  if (!existsSync(file) || !statSync(file).isFile()) return undefined;
  return { file, type };
}

function stop(problem: string): never {
  console.error(problem);
  process.exit(1);
}

/** A reason to stop that is found while the browser is open. */
class Problem extends Error {}

/**
 * Opens one built page, with every request answered from the built
 * folder. It stops the run if the page asked for something that is not
 * there, or if one of its typefaces did not load.
 */
async function open(
  browser: Browser,
  path: string,
  typefaces: string[],
  viewport?: { width: number; height: number },
  media: "screen" | "print" = "screen",
): Promise<Page> {
  const page = await browser.newPage(
    viewport === undefined ? {} : { viewport, deviceScaleFactor: 1 },
  );
  // The resume is opened as paper from the start. Paper has its own
  // typeface, and that is the one that has to load.
  await page.emulateMedia({ media });
  const unanswered: string[] = [];
  await page.route("**/*", async (route) => {
    // What goes on paper, and into the preview picture, is the page as
    // it is built. A script is not fetched here, so nothing a script
    // adds in a visitor's browser can be part of either.
    if (route.request().resourceType() === "script") {
      await route.abort();
      return;
    }
    const address = new URL(route.request().url());
    const found = fileFor(address);
    if (found === undefined) {
      unanswered.push(address.href);
      await route.abort();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: found.type,
      body: readFileSync(found.file),
    });
  });
  await page.goto(`${origin}${path}`);
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() => {
    const families: string[] = [];
    document.fonts.forEach((face) => {
      if (face.status === "loaded") {
        families.push(face.family.replaceAll('"', ""));
      }
    });
    return families;
  });
  if (unanswered.length > 0) {
    throw new Problem(
      `The page ${path} asked for something the built site does not hold: ${unanswered.join(", ")}`,
    );
  }
  for (const typeface of typefaces) {
    if (!loaded.includes(typeface)) {
      throw new Problem(
        `The typeface ${typeface} did not load on ${path}, so nothing was written.`,
      );
    }
  }
  return page;
}

for (const path of [picture.page, resumePdf.page]) {
  if (!existsSync(join(built, `${path}.html`))) {
    stop("The built site is not there. Run `pnpm run build` first.");
  }
}

/** The picture and the PDF, as bytes. Nothing is written here. */
async function printBoth(): Promise<{ shot: Buffer; pdf: Buffer }> {
  const browser = await chromium.launch();
  try {
    const preview = await open(browser, picture.page, ["Newsreader"], {
      width: picture.width,
      height: picture.height,
    });
    const shot = await preview.screenshot({
      type: "png",
      clip: { x: 0, y: 0, width: picture.width, height: picture.height },
      animations: "disabled",
      scale: "css",
    });

    // The page's own print styles decide how it looks on paper. The tags
    // and the outline are for a screen reader and for a list of sections.
    const resume = await open(
      browser,
      resumePdf.page,
      ["Archivo"],
      undefined,
      "print",
    );
    const pdf = await resume.pdf({
      format: "Letter",
      printBackground: true,
      tagged: true,
      outline: true,
    });
    return { shot, pdf };
  } finally {
    await browser.close();
  }
}

let printed: { shot: Buffer; pdf: Buffer };
try {
  printed = await printBoth();
} catch (error) {
  if (error instanceof Problem) stop(error.message);
  throw error;
}
const { shot, pdf } = printed;

const size = pngSize(shot);
if (size.width !== picture.width || size.height !== picture.height) {
  stop(
    `The picture came out ${String(size.width)} by ${String(size.height)} pixels, not ${String(picture.width)} by ${String(picture.height)}.`,
  );
}

const problems = pdfProblems(await readPdf(new Uint8Array(pdf)));
if (problems.length > 0) {
  stop([...problems, "So no resume PDF was written."].join("\n"));
}

writeFileSync(join(built, picture.path), shot);
console.log(
  `Printed ${picture.path}: ${String(size.width)} by ${String(size.height)} pixels, ${String(shot.length)} bytes.`,
);
writeFileSync(join(built, resumePdf.path), pdf);
console.log(
  `Printed ${resumePdf.path}: ${String(resumePdf.pages)} pages of US Letter, ${String(pdf.length)} bytes.`,
);
