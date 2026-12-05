// The plain text card, for this site's own address. /card.txt serves it,
// and the home page prints it under the command that fetches it. Both
// come from here, so they can't differ.

import { profile } from "../data/profile";
import { renderCard } from "./card";

// The resume in the two formats a terminal can show. The page at /resume
// is for a browser, so the card leaves it out.
const DOCUMENTS = ["/resume.txt", "/resume.json"];

/** The card for a site at this address. */
export function cardFor(site: URL | undefined): string {
  if (!site) throw new Error("Set `site` in astro.config.mjs.");
  const documents = DOCUMENTS.map((path) => new URL(path, site).href);
  return renderCard({ ...profile, documents });
}
