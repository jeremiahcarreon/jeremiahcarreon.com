# Phases

Status: set in Phase 0. Each phase ends with a stop. Nothing in a later phase starts until the one before it is approved.

If a phase runs long, scope gets cut and quality doesn't. Unfinished work stays behind a flag and off the live site.

## What "done" means in every phase

- Tests were written first and pass.
- Checked at 375, 768, and 1440 pixels wide.
- Inside the speed, accessibility, and security budgets.
- Deployed, and checked again on the live URL.
- A review with fresh context was run against the brief and the truth rules.
- A manual keyboard pass was done on every new page.
- `docs/walkthrough/phase-N.md` is written, with the ten questions a skeptical engineer is most likely to ask.
- I can explain it.

## Phase 0. Plan

In:

- Questions and answers.
- The design plan, two mocks, and a pick. The pick is direction A, the label.
- The architecture note, the URL grammar, the `service` defaults, and this page.
- The check of the machine, the accounts, and the domain's DNS.
- The agent's machine, built and tested. The record is in [agent-machine.md](agent-machine.md).
- `docs/BRIEF.md`, a public version of the goals and decisions.

Out: any site code.

## Phase 1. Live

The smallest site worth putting my name on.

In:

- Repo setup: my first commit, the rules on `main`, the agent's fork, and CI.
- The domain's DNS moved to Cloudflare. DNS records, zone settings, and mail forwarding kept in code.
- Home in the label design: name, roles, summary, resume and email links, the build receipt, and the sign-off. The run slot holds `curl https://jeremiahcarreon.com`.
- The short version for recruiters.
- The skills list, with a row only where something can be inspected today.
- Resume in four formats from one data file: `/resume`, `/resume.pdf`, `/resume.txt`, `/resume.json`.
- The plain text card for curl.
- `/verify` with six checks, each command tested from a clean container: source, build, live files, identity, review, and security headers.
- `/proof.txt`, signed, plus the DNS record with the key fingerprint.
- `/how-this-was-built`, with counts of agent changes and changes sent back.
- Link previews, structured data, a sitemap, `robots.txt`, `security.txt`, and a 404 page.
- Page view counts with no cookies, and a short privacy note.
- Budgets enforced in CI: Lighthouse, JavaScript and page weight, accessibility, headers, and no third-party requests.
- Decision records for the Phase 0 decisions.

Out: one-liners, the generator, the playground, labs, x-ray mode, `/log`, and the status page. The four claims in the summary are plain text until their labs ship.

Order inside the phase: home, resume, receipt, and link previews first, so the site can go live early. Then the proof pages.

## Phase 2a. First one-liner

In:

- The generator package, built as a registry. A new language or cloud is a template folder plus a manifest.
- `service` in TypeScript.
- The endpoint at `/new/service/<name>`, with the read-before-you-run page, `.sh`, and `.tar.gz`.
- Hostile-input tests on the parser and on the live endpoint.
- The CI matrix: every combination is generated, linted, tested, and built, with its container image. It runs on every change and once a week.
- The status page, one row per combination, with the last verified date and a link to the run.
- Home gets the real one-liner and the scaffold run, the one orchestrated motion on the site.
- The public list of what was started with each tool.
- The AWS module, behind a flag until the release rule is met.

Out: Laravel, Python, the playground, x-ray mode, `/log`.

Release rule. A language or cloud is published only after I've run it and can explain it. For a cloud, that means I've applied and destroyed the module in a real account. A tool is published only after I've started one real public repo with it.

## Labs 1 and 2

In:

- Lab 1, idempotent integrations. It runs the same idempotency code the `service` template ships.
- Lab 2, ledgers that never rewrite history.
- A real endpoint for each, so both can be driven with curl.
- State per visitor that expires in minutes, and a rate limit.
- The first two claims in the summary become links.

Out: labs 3 and 4.

## Phase 2b. More of the first one-liner

In:

- `service` in Laravel, then Python.
- The playground, with a test that its output matches the endpoint byte for byte.
- X-ray mode, on a button and the `x` key, with a way to turn the key off.
- `/log`, built from real CI data.

## Phase 3. Agent

In:

- The `agent` scaffold on LangGraph.
- Lab 4, AI that earns autonomy. It replays traces that CI recorded from the real scaffold, and says so on screen.
- The fourth claim becomes a link.

Out: any live model call on the site.

## Phase 4. The rest

In:

- Lab 3, permissions enforced by the platform. The third claim becomes a link.
- The `mcp` scaffold.
- `audit`.
- The GCP module, then the Azure module, each when its release rule is met.

## Phase 5. Later, only if asked

- Unlisted pages written for one reader each, kept out of the public repo.
- A read-only MCP server for the resume.
- PowerShell versions of the one-liners.

## A later phase. The developer landing zone

Status: proposed on 4 December 2026. I asked for it to be in the plan. One thing is decided, and it is under "Decided" below. Nothing else is approved yet, and its place in the order is not decided.

The one-liners will give a person a starting point from a URL. I want an agent to be able to get the same starting points. The site would run an MCP server that my own Claude, or any developer's agent, could connect to. On a new job I would describe the work. The server would ask a few setup questions: where the data comes from, where it goes, what shape it has, what has to change on the way, and how often it runs. Then the agent would get a template that fits, with my defaults already in it.

What I want from it:

- **Opinionated on purpose.** One way to do each thing, chosen by me, the way Laravel chose for PHP. A developer builds on a structure that is already decided and connects it to what they use.
- **A short path to a first version.** The goal is a project that can be deployed minutes after the questions are answered. That is a goal. The site can't say it until it is measured.
- **The language that fits the job.** More languages than the three in Phase 2, and more than one service where the job needs it.
- **Trusted.** This matters most. A developer has to be able to check what they are given before they run it.
- **Counted.** I want to know how many times it is used.
- **For other developers too.** Not only for people who are checking my work.

### Decided

- **4 December 2026. The MCP server is a second door to the same generator.** An agent gets the same bytes a person gets from the URL. It is not a separate product.

### What it would change in the plan above

Each line is a proposal, and I can refuse any of them. The numbers stay as they are while this is a draft, so a decision can name one.

1. **The registry in Phase 2a.** A template's manifest also holds its setup questions.
2. **The endpoint in Phase 2a.** Decided: yes. It is the first line under "Decided" above.
3. **New kinds of template.** The first example is a data workflow between two systems, with a model step in it, on a functions platform such as AWS Lambda, Azure Functions, or Cloudflare Workers. The approved `service` runs in a container.
4. **More languages.** Rust and Go join TypeScript, Laravel, and Python. Each one waits for the release rule, like any other.
5. **Phase 4 and Phase 5.** The plan already has an `mcp` scaffold and a read-only MCP server for the resume. This server is a third thing. The three have to be told apart or joined.
6. **The counts.** The brief already counts tool requests, with no cookies and no fingerprinting. Calls through the MCP server would be counted the same way.
7. **Who reads the site.** The brief names three readers. This adds a fourth: a developer who comes for the tools.
8. **The brief's list of phases** gains this one.

### Where it pulls against pages I approved

These are flagged, not settled.

- **One service or many.** `service-defaults.md` says: "Start with one service, and split it when there's a reason." This phase talks about many small services as the usual shape.
- **Things left out on purpose.** The same page leaves out tracing and a metrics stack, and it leaves out login, users, and SSO. This phase asks for monitoring built in, and maybe shared sign-in.
- **The release rule.** A language or cloud is published only after I've run it and can explain it. That holds for Rust, for Go, and for each functions platform.
- **The truth rules.** No count of use appears unless it is measured.
- **The Never list.** It rules out a chatbot that answers as me. A server that asks setup questions has to stay clear of that.

### Open questions

In the order I will take them:

1. What it is, who the first user is, and which template comes first. What it is has its first answer under "Decided". The rest is open.
2. What makes a developer trust it.
3. The developer experience, and how developers find it.
4. How use is counted.
5. Which language for which job.
6. More than one service: how they talk, where data lives, and shared sign-in. Also whether many small services is the right default.

## Never

- A chatbot that answers as me.
- Skill bars, percentages, logo walls, testimonials, a blog, or a project gallery.
- Fake terminal typing, particle backgrounds, cursor effects, scroll hijacking, or parallax.
- Anything that needs a cookie banner.
