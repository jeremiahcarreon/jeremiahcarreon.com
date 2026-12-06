# 40. `www` is sent to the bare domain by a rule at Cloudflare

Status: proposed with the pull request that adds it. It builds on record 34 for the rules and record 38 for the records.

## Context

The site is served at the bare domain alone. The Worker's custom domain is `jeremiahcarreon.com`, and Cloudflare's docs say a Worker on the bare domain gets no request for `www`. People still type `www`. Today `www` has no record, so it does not answer at all.

Cloudflare's docs say a redirect needs a proxied record at the name it sends from. Record 38 gives `www` one: a CNAME to the bare domain, with Cloudflare in front.

## Decision

- The rules tool knows a second phase, Cloudflare's single redirects, with the one action `redirect`.
- The zone's file holds one rule there. It matches a request whose host is `www.jeremiahcarreon.com`, and nothing else. It sends it to `https://jeremiahcarreon.com`, with the same path, and Cloudflare keeps the query string.
- The status is 301, a move for good. Browsers keep a 301. That is right for a name that will never serve anything of its own.
- The target is built from the path, and not by a wildcard on the whole address. The rule can only ever send to the bare domain.

## What follows

- The two tokens for the zone need one more permission each: Single Redirect Read for the report, and Single Redirect Edit for the apply. Cloudflare's API calls the second Dynamic URL Redirects Write.
- The record and the rule should go on in one apply. In a run, the tool sets the rules first and the records after. Between the two calls, `www` has a rule and no record, so it still does not answer, for a moment.

## What it can't do

- The tests can't show how Cloudflare runs the rule. Only a request to the live `www` can. A `curl -sI https://www.jeremiahcarreon.com/verify?x=1` should answer 301, with `Location: https://jeremiahcarreon.com/verify?x=1`.
- A browser that kept a 301 keeps it, even if the rule changes later.
- A request over plain http to `www` is first sent to https by the setting that always uses https, and then by this rule. That is two steps, and both are Cloudflare's.
