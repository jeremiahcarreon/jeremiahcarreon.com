# 34. The zone's rules are held against the file, starting with the one for curl

Status: proposed with the pull request that adds it. It is the third part of record 5, after records 24 and 31. Its number is 34 because records 30, 32, and 33 are in pull requests 52, 54, and 55.

## Context

The brief says a plain `curl` of the site's address gets a plain text card, and a browser gets the page. The architecture note gives that job to a rule at Cloudflare. It rewrites the path to `/card.txt` for curl and wget, and skips any request that asks for HTML.

Cloudflare keeps a zone's rules in phases. Each phase has one list of rules behind one address, and a change replaces the whole list. Anyone with the dashboard can add a rule there, and a rule can rewrite any address of the site.

Like records 24 and 31, none of this could be run against Cloudflare before it was written down.

## Decision

- The zone's file gets a list of phases, each with the rules it has to hold. A rule has a name of its own, a name to show in the dashboard, a reason, an expression, an action, and what the action does.
- The tool knows one phase, the one for rewrites of an address, and one action in it. It refuses any other. So the file can't point a change at another address, or make a rule of another kind.
- A phase the file names may hold the file's rules and no other, in the file's order. A rule that is missing, differs, was switched off, or was added by hand fails the report.
- An apply sends the file's rules for a phase as one change, once. That replaces the phase's whole list, so a rule added by hand is taken out. The report says so before any apply.
- The first rule gives curl and wget the text card at the front door. It matches on the path `/`, on a user agent that starts with `curl/` or `Wget/`, and on an Accept header that does not hold `text/html`.
- Of a live rule, the log prints only its own name, and only when that name is plain. A live rule's expression and description are never printed, because someone may have put an address in them.
- A phase that answers "not found" is taken to have no rules yet.

## What follows

- The two tokens for the zone need one more permission each: Transform Rules Read for the report, and Transform Rules Edit for the apply.
- The `www` redirect, the rule against scanner paths, and the rate limit are rules too. Each one is a phase and an action added to the tool, and a rule added to the file.
- The home page's command, `curl https://jeremiahcarreon.com`, is true on the live site once this rule is applied.

## What it can't do

- It can't show that Cloudflare's rewrite works in front of the site's static files. That is the first item under "Still needs a test" in the architecture note. The step that runs the home page's command after each deploy shows it. If the rewrite does not apply there, that step fails, and the card needs another way.
- It can't check the expression. Cloudflare checks it when the rule is applied, and a refusal comes back in Cloudflare's own words.
- Cloudflare's reference does not say what a phase with no rules answers. The tool takes "not found" to mean no rules yet. If that is wrong, the report says a rule is missing where it should say it can't read, and an apply's change is refused and says so.
- If Cloudflare stores an expression in other words than it was sent, the report says the rule differs after every apply. The first apply shows that.
