# 34. The whole site is locked behind a password

Status: proposed with the pull request that adds it.

This record replaces the part of record 4 that says every page is a static file that Cloudflare serves without running any of my code. The rest of record 4 stays as it was written.

## Context

On 11 December 2026 I said: "bring the site down into a maintenance mode so only i can see it with a special url or basic auth or something. Until i proof read and update all the entries, i don't want the public to access it."

## Decision

- A small Worker runs before any file is served, for every address. It is `site/src/lock/lock.ts`, and `site/src/lock/worker.ts` is the file Cloudflare starts.
- It asks for a user name and a password with HTTP Basic auth. The user name is `jeremiah`.
- It checks the password by its SHA-256 hash. The hash sits in `site/wrangler.jsonc` as a plain var named `LOCK_PASSWORD_SHA256`. It is not a secret, because the password is long and random. The password is not in the repo.
- It hashes what was sent, then compares the two hashes byte by byte with no early exit.
- Without the right pair, the answer is 401 with the short text "This site is not open yet.", `Cache-Control: no-store`, `X-Robots-Tag: noindex`, and the same security headers as every file. That covers every page, file, feed, sitemap, font, picture, and the 404 page.
- With the right pair, the request goes on to the files unchanged. The answer also gets `Cache-Control: private, no-store` and `X-Robots-Tag: noindex`, so no shared cache and no search engine keeps anything behind the lock.
- An empty hash, or none, opens the site. The Worker then hands every request to the files and adds nothing. Opening the site is a one-line change.
- No script reaches a visitor from this. No new package was added.

## The deploy

The deploy has no password. While the lock is on, it can't read the files, so it checks the lock in their place. Every address in the package must answer 401 with no password, on the new version before it gets traffic and again once it is live. If any address answers with anything else, the old version gets the traffic back. With the lock off, the deploy compares the files as before.

## What follows

- Every request now runs my code while the lock is on. The free plan's limit of 100,000 Worker requests a day applies to every request to the site, for pages and files alike. Record 4 says that once the limit is used up, Cloudflare answers with an error and does not fall back to the static file. So a flood of requests could take the whole site down until midnight UTC. It would still show nothing behind the lock.
- While the lock is on, the deploy can't prove that the live files match the package. It proves only that nothing gets past the lock. The comparison of files comes back the day the site opens.
- The Worker is not in the package. Wrangler builds it from the checked-out commit at upload time, the same commit the package was built from.
- The browser tests serve the built site twice: once with the lock off, which most tests use, and once locked with a password made up for the tests.
- To open the site, set `LOCK_PASSWORD_SHA256` to an empty value, and change the test in `site/src/lib/serving-config.test.ts` that pins it.
