# 24. The zone's settings are held against a file, every day

Status: proposed with the pull request that adds it. It is the first part of record 5.

Note, 6 December 2026: the first run on the live zone read all but one of the 26 settings this record covers. Cloudflare answers for `transformations` under the id `image_resizing`, an older name. The tool now takes that one older name for that one setting, and still refuses an answer for any other.

## Context

Record 5 says the zone lives in code: a file of wanted state, and one script that reports or applies. Cloudflare turns on features for a zone that can change what a visitor gets. Some add a script to a page. Some rewrite addresses in it. Some send a header that names another host. The site promises that a visitor gets the files CI built, and that the browser talks to no other host.

The agent has no Cloudflare token, and is not meant to have one. So this code could not be run against Cloudflare before it was written down here. Its request and answer shapes come from Cloudflare's API reference.

## Decision

- `infra/zone/settings.json` lists each setting, what it has to be, and one sentence on why. It starts with 26.
- `tools/check-zone.ts` holds the live zone against the file. Its report only reads. Its apply also changes what differs.
- Before either, it asks Cloudflare for the zone's own name and holds it against the file. A wrong zone ID then reads and changes nothing. The other zone is not named in the log.
- A setting that can't be read is never counted as fine. The run fails and says which.
- The report runs every day in CI and fails on any difference.
- The apply runs only when I start the job by hand and tick apply. A change to the file never changes the zone by itself. The plan had the apply run on every change to the file. That can come later, once the script has run for real.
- The two jobs have an environment and a token each. The daily job's token can only read.
- The log is public. Of an answer, the tool prints a setting's own value, and the status, code, and words of a refusal. The token, the zone's ID, and email addresses are taken out of every line.
- The tool needs no installed packages. Only this repo's code runs next to the token.

## What follows

- A setting changed in the dashboard shows up as a failed job within a day.
- A change to the file shows up the same way until I apply it. That is the reminder.
- The file is short and reads top to bottom. Each line of it is mine to cut.

## What it can't do

- The tests can't show that Cloudflare answers the way its reference says. The first real report shows that, and a report only reads.
- Some of the 26 may not be readable on the free plan. The first report will name them, and they come out of the file.
- It covers the settings behind one part of Cloudflare's API. Web analytics, the bot settings, the managed `robots.txt` and `security.txt`, and the clean-up of addresses are behind other parts. DNS records, the rules, and mail are still to come.
