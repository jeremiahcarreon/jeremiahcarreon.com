# 36. The privacy note is held on the live site too, by a command it prints

Status: proposed with the pull request that adds it. Its number is 36 because records 30, 31, and 34 are in pull requests 52, 53, and 57.

## Context

Record 35 gave each sentence of the privacy note a test. Those tests run on the machine that builds the site. The second AI session read that pull request and found what they can't see.

On the live site Cloudflare can add a header to an answer. The deploy compares each live file with the package, and a header is not part of a file. So a cookie that Cloudflare sets would break the note's first sentence, and no check would see it. A header that tells a browser where to send reports is a second case. Cloudflare has a feature that does just that, and its reports go to another host.

The zone's file pins that feature off, and the bot settings with it. But a pin is not the answer a visitor gets.

## Decision

- The note prints one command. It asks the live site for each page in the sitemap, and reads the headers of each answer.
- It fails on a cookie, and on any of three headers that name a place to send reports. It prints the header's name and the page. It never prints a header's value.
- A page that can't be fetched fails the check too. It is not passed over.
- The command and its one expected line carry the marks from record 28. So the run after each deploy and the daily run both execute it, exactly as printed, on the clean machine.
- The list of pages comes from the page files, as the sitemap's does. A new page joins by itself.
- The unit tests run the command as printed in three shells, with a stand-in for curl.

## What follows

- "No answer sets a cookie" is held where it counts: on the answers the live site gives.
- If Cloudflare starts to add such a header, the run after the next deploy fails, or the daily run does. Its log names the header and the page.
- The command uses `curl` and `grep` only, so anyone can run it.

## What it can't do

- It asks from where it is run. Cloudflare can answer another visitor in another way, such as one it takes for a bot.
- It asks for the pages. It does not ask for every font and picture.
- It knows four headers. A new way to set a cookie or to send reports would need a new name in its list.
- It has not run against the live site yet.
