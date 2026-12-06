# 31. The bot settings are held against the file, and two features by what they do

Status: proposed with the pull request that adds it. It is the second part of record 5, after record 24.

Note, 6 December 2026: on the live zone, the clean-up of addresses could not be read. Cloudflare answered with the status 403 and "Authentication error" (code 10000), to a token with Bot Management, and to one with Zone Transform Rules as well. Its reference lists both. So where this record says Bot Management is enough for the clean-up of addresses, that was wrong. Others who use the API have met the same refusal, and one says it went away with the permission Sanitize. The tokens get Sanitize Read for the report and Sanitize Edit for the apply. The next report shows whether that is enough.

## Context

Record 24 holds 26 settings against `infra/zone/settings.json`. They all sit behind one part of Cloudflare's API. Four more things from the plan sit behind other parts: the bot settings, the clean-up of addresses, Web Analytics, and the managed `security.txt`.

- The bot settings and the clean-up of addresses each have one address for the zone. It answers with all of that group's settings at once. A token for this one zone can read it.
- Web Analytics is set for the whole Cloudflare account. Reading it takes a token that can read the account's settings, and the answer lists every site in the account. Changing it takes a token that can change the account's settings.
- The managed `security.txt` can be read. But Cloudflare's reference takes a change only with a contact and an end date, so "off" can't be sent alone.

Like record 24, none of this could be run against Cloudflare before it was written down. The agent has no Cloudflare token.

## Decision

- The file gets a list of groups. A group is one address at Cloudflare, and the settings in it that the file pins. The tool knows two groups by name, `bot_management` and `url_normalization`, and refuses any other. So the file can't point a change at another address.
- The file pins seven bot settings off. Each would add something to a page, put lines of Cloudflare's into `robots.txt`, or turn some visitors away.
- The file pins both settings of the clean-up of addresses, at Cloudflare's own defaults. Nothing changes today. A change later shows up within a day.
- A report reads each group once. A setting the answer does not name is unknown. It is never counted as fine.
- An apply sends one change for a group, once. For the bot settings it names only what differs. The clean-up of addresses is sent whole, because Cloudflare's reference asks for both of its settings.
- Web Analytics and the managed `security.txt` are not in the file. They are held by what they do. Each changes a file the site serves: the beacon adds a script to every page, and the managed file takes the place of the site's own. Every deploy compares each live file with the package, byte for byte, before the new version gets traffic. So while either is on, no deploy gets through. Turning them off stays a step I do by hand.

## What follows

- The two tokens for the zone need one more permission each: Bot Management Read for the report, and Bot Management Edit for the apply. Cloudflare's reference lists both for the clean-up of addresses too.
- No token in CI can read or change the account's settings.
- The file is one place to read: 35 settings, each with a sentence on why.

## What it can't do

- The tests can't show that Cloudflare answers the way its reference says. The first real report shows that.
- Some of the seven bot settings may not be there on the free plan. The report names any that the answer leaves out, and those come out of the file.
- The deploy's comparison sees the site from where GitHub's machines are. Web Analytics can be set to leave out visitors in the EU. So the comparison sees the beacon only while those machines are outside the EU.
- Between deploys, nothing compares the live files with the package. A feature turned on after a deploy shows at the next one. A daily run of the verify page's commands would close that gap.
