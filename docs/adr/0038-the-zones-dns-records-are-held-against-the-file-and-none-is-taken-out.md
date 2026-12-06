# 38. The zone's DNS records are held against the file, and none is taken out

Status: proposed with the pull request that adds it. Its number is 38 because records 35, 36, and 37 are in pull requests 58, 59, and 60.

## Context

Record 5 says DNS records live in the repo as data, and a daily job fails if the live zone differs. The zone's file held its settings and its rules. It held no record.

Some records in the zone are not ours to write. The Worker's custom domain makes the site's own record. Email Routing adds three mail servers, an SPF record, and a key it signs with, and locks them. Cloudflare picks the key.

The job's log is public, and a record can hold anything someone typed into the dashboard.

## Decision

- The file gets a DNS section with two lists. `records` are ours: the tool makes one that is missing, and changes one that holds something else. `cloudflare_keeps` are Cloudflare's: the tool only looks whether each is there.
- Our records are text records, and CNAME records to a name in the zone with Cloudflare in front. Today there are three. `_dmarc` tells receiving servers to refuse mail that claims to come from the domain or any name under it, because none is sent from it. `_signing-key` holds the fingerprint of the key that signs `/proof.txt`, so the domain itself names the key that speaks for it. `www` is a CNAME to the bare domain, so a rule can send its visitors on.
- The tool makes no CNAME while another record sits at its name, because Cloudflare refuses one there. It says a person takes that record out first.
- A third list, `absent`, names what holds no record. Today that is the wildcard, `*.jeremiahcarreon.com`. A record there is one too many, and its line gives the file's reason.
- Any other record in the zone is a difference. The tool never takes a record out. A record that should not be there could also be one somebody needs, and a wrong guess breaks mail. A person takes it out, or writes it into the file.
- When two records sit where the file has one, and neither holds the file's words, the tool does not choose.
- The tool reads the zone's list in one answer. A first page of more stops the run, because a record on a later page would go unseen.
- What a live record holds is never printed. Its name is printed only when the file holds that name.
- The apply runs only when started by hand, as for the settings.

## What follows

- The report's token needs "DNS Read", and the apply's "DNS Edit".
- When the domain moves to Cloudflare, Cloudflare copies the old records in. Each shows as one too many until a person takes it out. The registrar's mail records go when Email Routing is set up.
- The identity check on the verify page can ask DNS for the fingerprint. That is a later pull request, because the verify page is in another chain.
- Mail forwarding itself is the next pull request.

## What the live zone showed

On 6 December 2026 the zone held three proxied A records from the registrar's import, at the bare domain, at `www`, and at the wildcard. All three pointed at a machine that serves nothing. They were taken out by hand before the first deploy. Then the Worker's custom domain made the record for the bare domain. The file says what takes the place of the other two: the CNAME at `www`, and nothing at the wildcard.

## What it can't do

- The tool can't tell the record the Worker's custom domain makes from any other proxied A or AAAA record at the bare domain. The deploy and the daily run of the verify page's commands hold that the live site is the package.

- The record for the site is written as an A or AAAA record that Cloudflare keeps. Cloudflare's docs don't say which type the custom domain's record has in the API. The first real report shows it.
- The tool can't hold what each answer to a DNS question looks like from outside. Only `dig` against the live domain can.
