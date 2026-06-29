# flue-agents

Real, running [flue](https://github.com/withastro/flue) agents on Cloudflare — shared so you can see how an agent is actually built when it's more than a chatbot. Two agents live on one Cloudflare Worker here; the interesting one for most people is the **Fire Agent**.

The big idea: a flue agent isn't a request→response endpoint. It's a **Cloudflare Durable Object** that owns its own state, runs on its own rhythm, and **composes its own surface** (an HTML page it writes and re-writes). That's the shape worth stealing.

## What's in here

```
agent/                      one Cloudflare Worker, two agents
  src/agents/fire.ts        ← Fire Agent (start here)
  src/agents/museum.ts      ← Museum Agent
  src/fire/                  the Fire Agent's guts (brain, sources, compose)
  flue.config.ts            flue wiring; wrangler.jsonc = Cloudflare deploy
specs/                      design docs as standalone HTML (open in a browser)
  fire-agent-design.html    ← the Fire Agent explained, with diagrams
  fire-informer-preview.html  a sample of the page the agent composes
```

Secrets are **not** in this repo — they live in `.dev.vars` (gitignored) and `wrangler secret put`. `agent/.env.example` lists what's needed.

## The Fire Agent — the pattern to copy

One Fire Agent = one location "watcher" = one Durable Object. It:

1. **Owns state** — its own SQLite inside the DO (`src/fire/brain.ts`): the watched location, the published page, where to send replies. No external DB.
2. **Runs on its own rhythm** — on start it arms a beat with `scheduleEvery(7200, 'renderBeat')` (every 2 hours), and skips its own local quiet hours (10pm–8am). The alarm persists across restarts; it arms once.
3. **Composes a surface** — each beat it pulls sources (`news.ts`, `radar.ts`, `sources.ts`), has Gemini compose an HTML page (`compose.ts`), and writes it to `/public/index.html` in its SQLite. That page — served at `fire.cells.md/<slug>` — **is the agent's canvas.** The user just opens a URL; the agent keeps it fresh.
4. **Can be poked** — a manual in-app refresh (rate-limited to 1/hour) and inbound WhatsApp messages can trigger or reconfigure it.

So the loop is: *own state → wake on a schedule → gather → compose HTML → publish → sleep.* The agent is the thing that's alive; the page is just what it leaves on the table for you.

### If you're building a Hunter Agent

Same skeleton, different sources. A per-user (or per-spot) Hunter Agent that wakes on a cadence, pulls weather / radar / regs / recent sightings, composes a "today's hunt" HTML brief, and publishes it to a URL the hunter checks in the morning. Swap `news/radar/sources` for hunting data, keep the Durable-Object-with-a-render-beat shape. The Fire Agent is that pattern already working end to end — read `src/agents/fire.ts` + `src/fire/`, and open `specs/fire-agent-design.html`.

## The Museum Agent (the other one)

A per-phone agent: every phone number gets its own [Turso](https://turso.tech) database = its own filesystem, and talks over WhatsApp (via Telnyx). Shows the *other* flue pattern — per-conversation isolation with an external DB — vs. the Fire Agent's self-contained DO. See `src/agents/museum.ts`.

## Stack

flue (`@flue/runtime`) · Cloudflare Workers + Durable Objects · Turso (museum) · Google Gemini 3.5 Flash · Telnyx (WhatsApp).
