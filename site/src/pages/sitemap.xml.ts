import type { APIRoute } from "astro";
import { pagePaths } from "../lib/pages";

// Every page of the site. lib/pages.ts finds them from the page files, so
// a new page joins the sitemap without anyone having to remember it.
export const GET: APIRoute = ({ site }) => {
  if (!site) throw new Error("Set `site` in astro.config.mjs.");
  const urls = pagePaths.map((path) => new URL(path, site).href);
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls.map((url) => `  <url><loc>${url}</loc></url>`),
    "</urlset>",
    "",
  ].join("\n");
  return new Response(xml, {
    headers: { "Content-Type": "application/xml; charset=utf-8" },
  });
};
