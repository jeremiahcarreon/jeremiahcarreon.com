# 41. The MCP server is its own Worker, keeps nothing, and takes no key

Status: proposed with the pull request that adds it. Its number is 41 because record 40 is in pull request 66.

## Context

The demo ends with "Build your own". A visitor hands a prompt to their own agent, and the agent walks them through building a prior authorization flow with my defaults. The plan for the developer landing zone, in pull request 36, says the server is a second door to the same starting points, and that it has to be trusted.

A flow like this touches API keys and patient data. A server that ever saw either would be a risk I can't take, and a risk for the visitor.

## Decision

- The server is a second Worker, `jeremiahcarreon-mcp`, at `mcp.jeremiahcarreon.com/mcp`, on the free plan. It is apart from the site's Worker, so a fault in one can't touch the other.
- It speaks MCP over HTTP with no session and no login. It binds nothing: no storage, no secret, no logs at Cloudflare.
- It is about 450 lines of this repo's own code, with no package of its own, so anyone can read all of it.
- It speaks the protocol versions that start with a handshake. The spec of 2026-07-28 says a client that also knows those falls back to them.
- Its one tool takes a step number and short choices, and one EHR name. An answer that looks like a key, an ID, a date, or an email address is refused and never said back. Each step tells the visitor to keep keys and patient details in a file or a terminal on their own machine, not in the chat.
- The questions are mine, in my order. The defaults are from the approved service defaults. What I have not decided yet is marked as waiting on me.

## What follows

- The first deploy is by hand, because making a Worker takes more rights than CI's token has. Deploying it from CI is a later step.
- A client that knows only the newest protocol version can't use it yet.

## What it can't do

- It can't stop a visitor from pasting a key into their own chat with their own agent. It can only never ask for one, and refuse one it is sent.

## A later note

6 December 2026. The demo page became the stage. "Build your own" now sits on the stage page, under the jobs list, behind the switch `buildYourOwn` in `site/src/switches.ts`.
