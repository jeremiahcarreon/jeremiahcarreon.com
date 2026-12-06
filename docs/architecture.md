# Architecture note

Status: written in Phase 0. Nothing here is built yet, apart from the agent's machine. The facts about Cloudflare, GitHub, and Astro were read in their docs on 2 December 2026. What still needs a test is listed at the end.

## The short version

- Pages are static files. Cloudflare serves them without running any of my code. The one exception is the read-before-you-run page for a one-liner, which the Worker builds.
- One Worker handles the endpoints: the one-liners, the labs, and the page counter.
- GitHub Actions builds the site, packages it, attests the package, and deploys those same files. Then it checks the live site against the package.
- An AI agent writes the code under its own GitHub account, on a machine that holds no GitHub login of mine. I approve every pull request. I review the tests in detail, because they define what correct means. For the rest, a second AI session reads each diff and gives me a summary before I approve. CI won't deploy a change without my approval on the exact commit.
- DNS, zone settings, and mail forwarding live in the repo as data. A daily job fails if the live zone differs.
- There is no database. Lab state lives in Durable Objects that delete themselves after a few minutes.
- Everything runs on free plans.

## Layout

```text
site/                 Astro pages, components, and styles
worker/               The Worker: router, endpoints, validation
packages/generator/   One TypeScript package, used by the Worker, the playground, and the tests
templates/            Real project files, one folder per tool and language, each with a manifest
data/                 The one resume file, and the list of every command printed on the site
infra/                DNS records, zone settings, and mail forwarding as data, plus the script that applies them
infra/agent-vm/       The files that build the agent's machine
tools/                The review gate, the packager, and the live-file check
docs/                 This note, the brief, decision records, walkthroughs, and the design plan
.github/workflows/    CI
```

`infra/agent-vm/` was written in Phase 0. Phase 1 creates `site/`, `worker/`, `data/`, the rest of `infra/`, `tools/`, and the workflows. `packages/generator/` and `templates/` arrive in Phase 2a.

Astro builds `site/` to static HTML with no adapter. A Wrangler config in the repo points the Worker's static assets at that output.

Versions as read on 2 December 2026. Exact pins are set at install.

| Tool | Version | Note |
| --- | --- | --- |
| Astro | 7.4 | Needs Node 22.23.4 or newer |
| Vue | 3.5 | Vapor mode is not stable yet, so it's not used |
| TypeScript | 6.0 | Astro's checker doesn't support 7 yet |
| Node | 26 | The active LTS. Used in CI and on the agent's machine |
| Wrangler | 4 | |
| pnpm | 12 | |
| Vitest | 5 | |
| Playwright | 1.65 | Also prints the resume PDF and the link preview images |
| Lighthouse | 13 | Run through Lighthouse CI |

## Who answers a request

| Request | Answered by | Note |
| --- | --- | --- |
| Any page, such as `/`, `/resume`, or `/verify` | A static file | The Worker doesn't run |
| CSS, fonts, images, `/resume.pdf`, `/proof.txt` | A static file | The Worker doesn't run |
| `/` asked for by curl or wget | The static file `card.txt` | A Cloudflare rule rewrites the path. It skips any request that asks for HTML, so a check script can still fetch the page |
| A page that doesn't exist | The static 404 page | |
| `/new/...` and `/audit` | The Worker | It calls the generator package |
| A lab's API | The Worker and a Durable Object | One object per visitor. An alarm deletes it after a few minutes |
| `/api/hit` | The Worker | It counts one page view |

Pages skip the Worker for one reason. The free plan allows 100,000 Worker requests a day. Cloudflare's docs say a path set to run the Worker first returns a 429 once that limit is used up, and doesn't fall back to the static file. The same docs say requests for static files are free and unlimited. So if a flood of junk requests uses up the day's limit, the one-liners and labs pause until midnight UTC, and the home page and resume stay up.

Rules in front of the Worker are kept in `infra/`: a redirect from `www` to the bare domain, a firewall rule that drops common scanner paths, and a rate limit per address. The last two cut the noise. They can't stop someone determined from using up the Worker's daily limit. The Worker has no `workers.dev` address, so nothing reaches it around these rules.

Every page ends with the build receipt: a label with the origin, the ship date, the CI run, the commit as a barcode, and a QR code that opens `/verify`. The short version takes it as one line. Decision record 29 has the rest.

Three more things on the build receipt can't be in the HTML, because they aren't known when the HTML is built. The page fills in the first two, with the site's one small script. They sit in one row of the receipt at the foot of the page. Decision record 37 has the rest.

- **Routing.** The page makes one `HEAD` request for itself and reads the `cf-ray` header. Cloudflare ends that header with the airport code of the data center that handled the request. Only Cloudflare sends that header, so this field first shows on the live site.
- **Weight.** The page adds up the transfer sizes the browser recorded for the page and its files. It does that before it makes its own request, so that request is not part of the sum.
- **The inspection stamp.** Not built yet. The page will read a small results file that CI writes after the checks run. The stamp is drawn only if that file names the page's own commit and every check passed.

With JavaScript off, those three don't render. Everything else on the receipt is in the HTML, and so is the link to `/verify`.

## From commit to live

On a pull request. It comes from the agent's fork, so it gets no secrets and a read-only token.

1. Lint, type check, and unit tests.
2. Build the site.
3. End-to-end and accessibility tests in a real browser at 375, 768, and 1440 pixels.
4. Budgets. Lighthouse runs five times and the median is gated. JavaScript and page weight are measured in a browser before any click.
5. A browser test that fails if any page asks another host for anything.
6. ShellCheck, plus a clean-container run of every printed command that can run before a deploy.
7. A check on every address in every commit: the author, the committer, and each co-author line. Each must be a GitHub noreply address. The one exception is the model's co-author line, which uses `noreply@anthropic.com`.

On `main`, after a merge.

1. The review gate, described below. If it fails, nothing else runs.
2. Run every check again, on the commit as it merged. Then pack the built site into one tarball with a list of hashes. The package holds the very files the tests ran against. The Worker bundle joins it when there is a Worker.
3. Attest the package. Publish the package, its hash, and the attestation file as a GitHub release named for the commit. The job that does this is the only one that may write, and it runs no code from this repo.
4. Take that package back from the release, with no login. Check it against its hash and its attestation, and unpack it. The folder that gets uploaded has to hold exactly the files the package lists.
5. Upload the package to Cloudflare as a new version, and add it to the deployment with no traffic.
6. Compare that version with the package on the real domain, file by file. Cloudflare lets a request ask for one version by header. The other checks join this step as they are built.
7. Send that version all the traffic, and compare the live site with the package again.
8. If anything from step 5 on fails, give the old version all the traffic back and fail the run.
9. Run every command the verify page, the home page, and the privacy note print, exactly as printed, against the live site. They run on a clean machine: one container with the five tools the page names, a plain user, and no login. If one fails, the run goes red and the new version stays live. Step 7 has already compared every file.

A version reaches visitors only after it matched the package on the real domain.

Step 9 is a job of its own, with no Cloudflare token. GitHub allows 60 calls an hour to its API from one address with no login, and its runners share addresses. So when GitHub refuses a command three times for want of a login, the clean machine is given the run's own read-only token, for GitHub's API alone and for one try. The log says which commands needed it. Decision record 28 has the rest.

One part of this plan is not built yet. The check results will go up as one more file, for the inspection stamp.

The home page prints `curl https://jeremiahcarreon.com`, and step 9 runs it and compares its output with the card on the page. That command prints the card only once the Cloudflare rule in the table above is live. The rule is not built yet, so until then that one step fails. Decision record 33 has the rest.

After the first deploy, nothing ships from a laptop. The Cloudflare token lives in a GitHub environment that only `main` can use, so a pull request can't read it. Only the last step of the deploy job is handed it. That job's log is public, and Cloudflare's tool can print my account's email address. So nothing that tool prints reaches the log before email addresses, the token, and the account's ID are taken out.

A daily job asks GitHub two things. Does each environment that holds a token still let only `main` use it? And is the newest package's release locked? GitHub makes an environment with no rule the first time a job names one that is not there, so a missing one fails that job too.

## The six checks on /verify

| Check | What it proves | What it doesn't |
| --- | --- | --- |
| Source | This site names the commit it was built from, and that commit is on the main line of the public repo. | That the code is good. |
| Build | The package for that commit was built by this repo's own workflow, on the main branch, at that commit, on a machine that GitHub runs. The check uses the attestation file published next to the package, so it needs no GitHub login. | That someone else can rebuild it bit for bit. |
| Live files | Every file in the package is what the live site serves, byte for byte. | That the site serves nothing more. The check asks only for the files the package holds. |
| Identity | The statement at `/proof.txt` is signed by a key that GitHub lists as a signing key on my account. The statement ties together this site, my GitHub account, and my signing key. | That the key holder is me in person. |
| Review | The commit this site was built from is the merge of a pull request from the agent's account, and my account approved the exact commit that merged. CI asks the same of every merge before it deploys, and those runs are public. | What I read. I set the direction and approve every change. I review the tests in detail, because they define what correct means. For the rest, a second AI session reads each diff and gives me a summary before I approve. Who pressed approve. Also, GitHub shows the rules on the main branch to everyone but hides the list of who may bypass them. The record for each change is the proof, not the rules. |
| Headers | Which security headers this site sends with a page. | That the site has no bugs. |

These are the page's own words. `site/src/lib/verify-info.ts` holds them, with the command for each check.

Each check is a command, printed on the page as plain sh. The commands use `curl`, `jq`, `tar`, `ssh-keygen`, and `gh`, and none needs a login. The tests run each one exactly as printed, in sh, bash, and zsh, with a stand-in for the network. All six together make four calls to GitHub's API, and GitHub allows 60 an hour without a login. The live files command asks for HTML with every request, so at the site's front door it gets the page and not the text card. The tests' stand-in plays that rule. Decision record 27 has the rest.

After every deploy, a job runs each command exactly as printed against the real site, on a clean machine with no login. That is step 9 under "From commit to live". A second job runs the same commands every day, so a change between deploys shows within a day. Decision record 32 has the rest.

Two things from the plan are not built yet. The identity check does not ask DNS for the key's fingerprint, because that record is not in code yet. And the live site has no results file.

## The review record

- **What I read.** I set the direction and approve every change. I review the tests in detail, because they define what correct means. For the rest, a second AI session reads each diff and gives me a summary before I approve. That session runs on my workstation. It reads each pull request as it lands and sends problems back to the agent. At the end of a phase it gives me one rundown, and I give one yes for the whole phase. I can also give an earlier yes for pull requests I name. Nothing merges without my yes. The decision to approve is mine.
- **Tests first.** For anything serious, the agent writes the tests first, in their own commit, and goes straight on to the code. It does not stop for a sign-off. I look at the serious tests in the rundown at the end of the phase. Each pull request says which tests are serious and which are routine, and calls out any test it removes or loosens.
- **Two accounts.** Mine owns the repo. The agent's account, `agent-jeremiah`, has no access to it. GitHub's terms allow one free machine account per person.
- **A fork.** The agent pushes to its own fork and opens pull requests from there. Its commits are signed with its own key. Where it runs is in [agent-machine.md](agent-machine.md).
- **Rules on `main`.** A pull request with one approval. Approval required on the latest push. Old approvals dismissed when new commits arrive. Signed commits. Merge commits only. No force pushes. CI must pass. Nobody is on the bypass list.
- **Who can approve.** Only an approval from someone with write access counts, and that's me alone. An author can't approve their own pull request.
- **One path.** After my first commit, every change is an agent pull request that I approved. I never push to the agent's branch. When I want a change, I ask for it. Every commit the agent writes names me as co-author, because I direct the work. The line does not say I wrote it. When the words are mine, the commit message says so. Before decision record 20, a commit named me only where the words were mine.
- **Addresses.** Both accounts commit with GitHub's noreply addresses. CI fails a pull request that carries any other address, in a co-author line too. The model's own co-author address is the one exception.
- **Files that guard the process.** Some files can weaken the process if they change. They are: everything in `.github/`, `CLAUDE.md` and every other file that sets up an AI session, everything in `infra/agent-vm/`, which runs on my workstation, everything in `tools/`, the copy of my public signing key, the files that decide what CI installs and runs, the files that set or check the Lighthouse, JavaScript, and page weight budgets, and `.gitattributes`. The second AI session reads every change to them line by line and reports to me before I approve. CI marks any pull request that touches one, so they get that read. The step that marks them runs `main`'s copy of the list, as `main` stands when CI runs, so a change can't alter the list it is judged by. The exact list is in `tools/guard-files.ts`. Decision record 19 says why each kind is on it, and what the mark can't do.
- **The gate.** Before any deploy, CI asks four things about each commit on the first-parent line of `main` that has no package yet. That is every commit after the last one whose package was published, so a merge whose own run failed or was dropped is asked about by the next run. Is it the merge of a pull request from the agent's fork? Did my account approve that pull request's final commit? Is every commit in it signed and verified? Does the merge add nothing of its own, so that its files are exactly the merge of its two parents? One no stops the deploy.
- **The count.** `/how-this-was-built` shows how many agent pull requests merged, with a link to GitHub's list of them. The number is read from the main line of the repo's history when the site is built. The page shows no count of changes I sent back. Problems go back to the agent through the second session, and not through a review on GitHub, so GitHub holds no such count. Decision record 26 has the rest.

This note, the other planning pages, the two mocks, and the files that build the agent's machine were written in Phase 0, in a session on my workstation, before the agent could work in its own machine. That session made no commits. They entered the repo in the agent's first five pull requests, and I approved each one.

The repo rules live in the repo as a JSON file. I apply them with my own login, because the agent can't. A daily job reads the live rules from GitHub's public API and fails if they differ from the file.

Why a fork and not a collaborator: a collaborator on a personal repo can merge, and its approval would count on my pull requests.

Why merge commits only: a squash or a rebase replaces the agent's signed commits with new ones, and the original signatures are gone from `main`.

No workflow in the repo uses `pull_request_target` or `workflow_run`. Both can run with the repo's own rights on behalf of a pull request from a fork. A test fails the build if one appears.

## Zone, DNS, and mail in code

- `infra/` holds the wanted state as data: DNS records, zone settings, the rules above, and the mail forwarding rules.
- One TypeScript script reads that data and calls Cloudflare's API. It runs in two modes. One applies the data. The other only reports differences.
- The report job runs every day and fails on any difference. That's how "no dashboard-only settings" gets enforced and not just promised. The apply runs only when I start it by hand, so a change to the data never changes the zone by itself. Running it on every change to the data can come later, once the script has run for real.
- The script never prints the forwarding address. It compares a hash of it, so a public job log can't leak it.

Why a script and not Terraform: the Cloudflare provider's documented settings list is missing some of the ones this site has to pin, and its mail routing resources have open bugs. A state file would also hold my private forwarding address. With a script, the live zone is the only state. HCL still gets its place in the `service` template's cloud modules.

The site makes two promises that Cloudflare's defaults would break. The bytes a visitor gets are the files CI built. The visitor's browser talks to no other host. Cloudflare turns on these features for a new free zone. The data file turns each one off but the first, and the daily job keeps them off.

| Feature | On by default | What it would break |
| --- | --- | --- |
| Web analytics beacon | Yes | It adds a script to pages, loaded from another host |
| Email address obfuscation | Yes | It rewrites addresses in the HTML and adds a script |
| Automatic HTTPS rewrites | Yes | It rewrites URLs in the HTML |
| Replace insecure JavaScript libraries | Yes | It rewrites script URLs in the HTML |
| Network error logging | Yes | It tells browsers to send reports to another host |
| Speed Brain | Yes | It adds a response header the repo doesn't define |

Bot Fight Mode, AI Labyrinth, and the managed `robots.txt` are pinned off too. Each would add a script, hidden links, or text the repo doesn't contain. The site ships its own `robots.txt`, and AI crawlers are allowed.

Cloudflare also cleans up a URL before the Worker sees it. That setting is pinned in the same file, so the one-liner checks can't change by surprise.

Built so far: `infra/zone/settings.json` pins 35 settings. 26 are behind Cloudflare's API for single zone settings, and decision record 24 says how. Nine more are in two groups, the bot settings and the URL clean-up, and decision record 31 says how.

The same file holds the zone's rules, by phase. A phase the file names may hold the file's rules and no other. The first rule gives curl and wget the text card at the front door. Decision record 34 says how.

The web analytics beacon and the managed `security.txt` are not in the file. Reading the beacon's setting takes a token for the whole account, and the managed file can't be turned off by itself through the API. Each changes a file the site serves, and every deploy compares each live file with the package before the new version gets traffic. So while either is on, no deploy gets through. Turning them off is a step I do by hand. Record 31 has the rest.

GitHub turns off scheduled jobs in a public repo after 60 days without activity. A weekly job turns them back on through GitHub's API. Each scheduled check also links to its run history, so a stopped job is easy to see.

Mail:

- Cloudflare Email Routing forwards the public address to my inbox. It adds its own MX, SPF, and DKIM records and locks them. The script turns routing on and checks those records exist.
- The forwarding address is a CI secret. It never appears in the repo.
- The domain sends no mail, so its DMARC policy is `reject`. Nobody can send as this domain, including me.
- Replies come from my own inbox address. Sending as the domain would need a paid service, so it's left out for now.

## Headers and budgets

- Static pages get their headers from one `_headers` file: HSTS without preload, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, and the whole Content Security Policy. The policy goes in a header and not a meta tag, so `curl -I` and any scanner can read it.
- No style and no script that runs is written into a page. Each is a file of this site, so the policy needs no hashes. The policy starts from nothing allowed. It then allows styles, fonts, images, and scripts from this site only, and lets a script ask this site, and no other, for something. No `unsafe-inline` and no `unsafe-eval`. No `style` attributes in the markup. A test fails if the policy outgrows Cloudflare's limit of 2,000 characters for one header line. Decision records 11 and 37 have the rest.
- Worker responses set the same headers in code. A test compares the two sets.
- The home page ships at most 30 KB of compressed JavaScript before the visitor does anything. Vue would take most or all of that by itself once it loads, so the scaffold run loads Vue only after the click on "Run it here".
- The home page transfers at most 200 KB, fonts included. Archivo gets cut down to the characters and widths the site uses.
- Fonts are self-hosted. Nothing loads from another host, and the browser test in CI holds that line on every page.

## Counts

- A page view is one small request from the page to `/api/hit`. The Worker stores the path and the day in Workers Analytics Engine. No address, no user agent, no cookie.
- The page doesn't send it when the browser asks not to be tracked.
- A tool request is counted inside the Worker: which tool, which language, which clouds, and whether a script, a page, or a tarball was asked for. The site can't know whether anyone ran the script, and it doesn't try to find out. The name someone picks is never stored.
- With JavaScript off, a visit isn't counted. The page still reads the same.

None of this is built yet. Until it is, the site counts nothing, and the privacy note at `/privacy` says so. Each sentence of that note has a test that runs on every page. Decision record 35 has the rest.

Those tests run where the site is built. On the live site Cloudflare could add a cookie, or a header that tells a browser where to send reports, and no comparison of files would see it. So the note prints one command that asks the live site for each page and fails on such a header. Step 9 under "From commit to live" runs it, and so does the daily run. Decision record 36 has the rest.

## Done by hand, once

These can't live in code, or shouldn't.

1. I create the agent's GitHub account.
2. I install one rule for the network port of the agent's machine. That needs root on my workstation. Then I give the machine a Claude token made for it, and sign it in to GitHub as the agent.
3. I create my signing key and add it to my GitHub account.
4. On both accounts I turn on GitHub's two email privacy settings, so no commit or merge can carry a personal address.
5. I make the repo with my own first commit: a README in my words and the license.
6. I apply the repo rules from the JSON file. I make each GitHub environment by hand, with a rule that lets only `main` use it, before a workflow that names it merges.
7. I create a free Cloudflare account, add the domain, and change the nameservers at the registrar. DNSSEC goes on after the move.
8. I click the link Cloudflare emails to confirm my inbox.
9. I run the first Worker deploy, from the package CI published. Creating a Worker and its custom domain needs wider rights than CI's token gets.
10. I create the Cloudflare API tokens and store them as secrets in the GitHub environment. The deploy's token is for that one Worker only. Cloudflare can't make such a token before the Worker is there, so this comes after the first deploy.

## Cost

- Free: GitHub Actions, attestations, and environments on a public repo. Cloudflare's free plan for static files, 100,000 Worker requests a day, Durable Objects, Analytics Engine, and Email Routing.
- Already paid: the domain.
- Could cost later, and only if I say yes: the paid Workers plan if the daily limit ever gets in the way, a mailbox on the domain if I want to reply from it, and small cloud charges when I apply and destroy each `service` module.

## Still needs a test

Each of these gets tested in Phase 1 before the site claims it.

1. The Cloudflare rule that sends curl to the text card, sitting in front of static files, with its exception for requests that ask for HTML.
2. Asking for one version by header while it gets no traffic, for static files and for the Worker. If that doesn't work, the six checks run against a local copy before the upload, and step 7 with its rollback carries more weight.
3. That a real browser gets nothing injected once the features above are off. A plain curl isn't enough to check this.
4. A merge commit signed with my own key and pushed to `main` under the rules. If GitHub accepts it, every commit on the main line carries my key. If it doesn't, the merge is made with the button and GitHub signs the merge.
5. `gh attestation verify` with the published attestation file, from a clean container with no login.
6. That forwarded mail lands in my inbox and not in spam.
7. The weekly job that keeps scheduled jobs turned on.
8. Uploading a version without traffic for a Worker that has a Durable Object. Cloudflare's docs disagree with each other here. This one waits for the labs.

Where three of these stood on 5 December 2026:

- **Item 1.** The rule is in the zone's file, and the report and the apply can hold it. Only the live zone can show whether a rewrite applies in front of static files. The home page prints the command, and a step after each deploy runs it and compares what it prints with the card.
- **Item 2.** The deploy is built on it, and the tests play it against a stand-in for Cloudflare. Only the first real deploy can show that Cloudflare does what its docs say. If it doesn't, the deploy fails before the new version gets any traffic.
- **Item 5.** It works on another project's release: the attestation file on disk is enough, and no login is needed. It still has to run on this site's own package, and from a clean container.

The network filter on the agent's machine was tested in Phase 0. The last test there, with the port rule installed, passed on 3 December 2026. The results are in [agent-machine.md](agent-machine.md).
