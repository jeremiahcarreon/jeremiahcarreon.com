# 39. Mail for the public address goes to an inbox named only in a secret

Status: proposed with the pull request that adds it. Its number is 39 because records 35, 36, and 37 are in pull requests 58, 59, and 60, and record 38 is in pull request 61.

Note, 6 December 2026: Email Routing went on before this tool could run. I made one Cloudflare token that lasted one day, and the AI session on my workstation used it to turn Email Routing on and make the one rule, by hand. The registrar's mail records are gone, and Cloudflare added its own. This tool's first report holds what was set up that way against the file.

## Context

The site shows one address, `me@jeremiahcarreon.com`. Mail to it has to reach my own inbox, and that inbox's address stays a secret. Record 5 says mail forwarding lives in the repo as data, and the job's log is public.

Cloudflare's Email Routing does the forwarding. Its answers hold addresses in plain text: where a rule sends, and often a rule's name too.

## Decision

- The zone's file names the public address, and nothing more about mail. Where its mail goes is a secret of the job's two environments, `MAIL_FORWARD_TO`.
- The tool holds three things. Email Routing is on and ready. One rule sends mail for the public address to the address in the secret, and only there. The catch-all rule is off, so mail to any other address is refused, and its sender is told.
- The tool compares the live rule with the secret in memory. Nothing about the forwarding address is stored in the repo, not even a hash. An address can be guessed and checked against a hash.
- Nothing from an answer about a rule is printed: not its name, not what it matches, not where it sends. The secret is hidden in every line, and so is every email address but the public one.
- The secret has to be one address in a plain shape, which the log's mask for addresses covers whole. Anything else stops the rule's check, and the address is not printed.
- A rule the file does not name is a difference. The tool never takes one out. When Email Routing can't be read, the rule and the catch-all are not judged.
- An apply turns Email Routing on, makes or changes the one rule, and turns the catch-all off. It runs only when started by hand.

## What follows

- I add my inbox as a destination address in Cloudflare's dashboard once, and click the link Cloudflare sends there. Cloudflare refuses a rule to an address that is not verified. That step stays by hand: it needs my inbox.
- I add `MAIL_FORWARD_TO` as a secret of the `zone-report` and `zone-apply` environments.
- The tokens need "Email Routing Rules Read" for the report and "Email Routing Rules Edit" for the apply. Reading and turning on Email Routing needs the zone settings permissions the tokens already have.
- Record 5 said the script compares a hash of the forwarding address. This record replaces that line.

## What it can't do

- It can't see whether the destination address is verified. That is kept at the account level, and the tokens are for the zone. A rule to an address that is no longer verified is switched off by Cloudflare, and the next report says the rule is off.
- It can't show that mail arrives. Only a test message can.
- Cloudflare's reference names the permission for reading the rules at the account level. Whether the zone's "Email Routing Rules Read" is enough is not confirmed. The first report shows it.
