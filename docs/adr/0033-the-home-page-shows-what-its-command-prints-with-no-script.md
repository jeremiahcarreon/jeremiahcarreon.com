# 33. The home page shows what its command prints, with no script

Status: proposed with the pull request that adds it. Its number is 33 because records 30 and 31 are in pull requests 52 and 53.

Note, 5 December 2026: the site has its first script now. It fills in two fields of the build receipt. The control on the home page works as before, with that script or without it, and with JavaScript off. [Record 37](0037-the-sites-one-script-fills-in-two-fields-of-the-build-receipt.md) has it. Where this record says the page ships no script, it describes how things stood when it was written.

## Context

The brief gives the home page one command with a "Run it here" button. Until the first one-liner ships, that command is `curl https://jeremiahcarreon.com`, which prints the plain text card.

A browser can't run curl. The site has no script so far, and its policy allows none. The rules say every command printed on the site runs in CI exactly as printed.

## Decision

- The label's run zone prints the command, and a control next to it shows what the command prints.
- The page holds a copy of the card. It is made when the site is built, by the same code that makes `/card.txt`. A test holds the two equal, byte for byte.
- The control is the browser's own open-and-close element. It works with a mouse, with the keyboard, and with JavaScript off. The page still ships no script.
- The control says "See what it prints", and not "Run it here". Nothing runs in the page, so the button does not say so. A note under it says where the copy comes from, and links to the file.
- The command and its lines carry the marks that record 28 reads. After each deploy, and every day, CI runs the command against the live site on a clean machine and compares its output with the page's own lines. That step is handed no token, because the command asks GitHub nothing.
- The short version has no run zone.

## What follows

- The site's first script waits for a feature that needs one.
- If the card changes, the page changes with it. They can't drift apart.
- The command is true on the live site only once Cloudflare sends curl to the card. That rule is part of the zone's rules, in a pull request of its own. Until it is live, the step that runs this command fails, and says so.

## What it can't do

- It does not run anything in the page. "Run it here" as the brief means it comes with the first one-liner, in Phase 2a.
- The copy on the page is as old as the build. The file curl gets is as old as the same build, so they match.
- The step has not run on GitHub yet.
