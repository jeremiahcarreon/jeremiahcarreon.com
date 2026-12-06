# 11. The security headers live in one file, and the policy allows no script

Status: accepted with pull requests 19 and 25.

Note, 5 December 2026: the site has one script now. So the policy allows scripts from this site's own files, and lets a script ask this site for something. Nothing inline is allowed, as before. [Record 37](0037-the-sites-one-script-fills-in-two-fields-of-the-build-receipt.md) has it. Where this record says the policy allows no script, it describes how things stood when it was written.

## Context

The brief asks for a strict Content Security Policy and the other standard headers. The pages are static files, and Cloudflare reads a file named `_headers` to decide what to send with them.

## Decision

- `site/public/_headers` holds every header, in one block for every path.
- The policy starts from nothing allowed. It allows styles, fonts, and images from this site only.
- No script is allowed at all, because the pages have none. Nothing is allowed inline.
- Strict-Transport-Security lasts a year and covers every subdomain. It has no preload.

## What follows

- Astro is set to put styles in files, never inline, so the policy needs no hashes.
- The first pull request that adds a script must also add `script-src 'self'`. The test that loads each page under the policy will fail until it does.
- The test server does not read `_headers`. So the browser tests read the file and send its headers themselves.
- A subdomain added later must serve HTTPS, or a browser that has visited the site won't open it.
- Whether Cloudflare sends these headers as the file says can only be checked on the live site. That check will run on every deploy.
- The Worker's responses must send the same headers, and a test will compare the two sets.
