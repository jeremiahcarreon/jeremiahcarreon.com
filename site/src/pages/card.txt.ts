import type { APIRoute } from "astro";
import { cardFor } from "../lib/card-text";

// Built once, as a static file. No code runs when it is served.
export const GET: APIRoute = ({ site }) =>
  new Response(cardFor(site), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
