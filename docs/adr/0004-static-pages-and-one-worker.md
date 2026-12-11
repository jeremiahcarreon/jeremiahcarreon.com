# 4. Pages are static files, and one Worker handles the endpoints

Status: accepted in Phase 0.

Note, 11 December 2026: in part replaced by [record 34](0034-the-whole-site-is-locked-behind-a-password.md). While the site is locked, every request runs a Worker first.

## Context

Cloudflare's free plan allows 100,000 Worker requests a day. Cloudflare's docs say a path that runs the Worker first returns an error once that limit is used up. It does not fall back to the static file. The same docs say requests for static files are free and have no limit.

A flood of junk requests could use up a day's limit.

## Decision

- Every page is a static file. Cloudflare serves it without running any of my code.
- One Worker handles the endpoints: the one-liners, the labs, and the page counter.
- The one page the Worker builds is the read-before-you-run page for a one-liner.

## What follows

- If the daily limit runs out, the one-liners and the labs pause until midnight UTC. The home page and the resume stay up.
- Three fields on the build receipt can't be in the HTML, because they aren't known at build time. The page fills them in: the routing code, the page weight, and the inspection stamp. With JavaScript off, those three don't show, and everything else does.
- Static pages get their security headers from one file. Worker responses set the same headers in code, and a test compares the two.
