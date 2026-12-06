// Every page of the site, as the address a visitor types. They are found
// from the page files when the site is built, so a new page joins by
// itself. The sitemap lists them, and the privacy note's check asks the
// live site for each one.

import { picture } from "./link-preview";

const pageFiles = Object.keys(import.meta.glob("../pages/**/*.astro"));

// Two pages are not places to send anyone: the page for addresses that
// don't exist, and the page the link preview picture is a photo of.
const LEFT_OUT = new Set<string>(["/404", picture.page]);

function toPath(file: string): string {
  const path = file.replace(/^\.\.\/pages/, "").replace(/\.astro$/, "");
  return path.endsWith("/index") ? path.slice(0, -"index".length) : path;
}

/** The address of each page, sorted. */
export const pagePaths: readonly string[] = pageFiles
  .map(toPath)
  .filter((path) => !LEFT_OUT.has(path))
  .sort();
