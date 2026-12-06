# 35. The privacy note says only what a test holds

Status: proposed with the pull request that adds it. Its number is 35 because records 30, 31, and 34 are in pull requests 52, 53, and 57.

Note, 5 December 2026: the first script arrived, and the note's sentence on scripts changed with it, as this record said it would. It now reads "Its pages run one small script, from this site." [Record 37](0037-the-sites-one-script-fills-in-two-fields-of-the-build-receipt.md) has it. Where this record says the site runs no script, it describes how things stood when it was written.

## Context

The brief asks for a short privacy note, next to the counts of page views. The counts need a Worker, and the site has none yet.

Today the site sets no cookies, runs no script, and asks no other site for anything. Tests held parts of that, one page at a time.

A privacy note is a promise. The rules say a number is measured or it doesn't appear. The same has to hold for a sentence like "no cookies".

## Decision

- The note is a page at `/privacy`. It says four things about the pages: no cookies and nothing stored, no script, no other site, and no count of visits.
- Each of the four has a test that runs on every page: the ones in the sitemap, the page behind the link preview picture, and the page for a missing address.
- The note says one thing about the host. Cloudflare serves the site and sees the address each request comes from. For the rest it links to Cloudflare's own privacy policy.
- The note says nothing about mail, and nothing about what may come. A test fails if such words appear.
- The note links to its tests, as they were at the commit the site was built from.
- The build receipt on every page says "No cookies. No third-party requests." and links to the note.

## What follows

- A change that adds a cookie, a script, a request to another site, or a counter fails a test that carries the note's own sentence in its name. The words then change in the same pull request.
- When page views are counted, the sentence "The site counts no visits" goes, and the note says what is counted. Its test changes with it.
- When the first script arrives, the sentence on scripts changes the same way.

## What it can't do

- The tests see what a page does in the test browser. They can't see what Cloudflare adds on the live site. The zone's file holds those features off, and each deploy compares every live file with the package.
- It says nothing about what Cloudflare keeps. That is Cloudflare's to say.
