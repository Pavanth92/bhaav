# CLAUDE.md — Bhaav

Guidance for Claude Code (and humans) working in this repo. Read this first, every session.

## What Bhaav is

A voice-first spare-parts sourcing app for **MSME factory maintenance heads in India**.

The buyer speaks an urgent need in Hindi, Hinglish or English, e.g.:

> "Line 2 ki motor ka bearing gaya, SKF 6205 2RS chahiye, do piece, aaj hi"

Bhaav then:

1. **Parses** the utterance into a structured part request (part, brand, spec/part number, qty, urgency, machine/line context).
2. **Calls the buyer's own nearby dealers in parallel** (the buyer's saved dealer list, not a marketplace).
3. **Extracts** from each call: `in_stock`, `qty`, `unit_price`, `gst_included`, `eta_hours`, `brand`, `conditions`.
4. **Ranks** dealers (see Ranking below).
5. Lets the buyer **approve by voice or tap**.
6. Places a **confirmation call** to the chosen dealer.
7. Opens a **WhatsApp purchase-order link** (prefilled PO text).

## Round 2 problem statement (verbatim)

Copied from the hackathon dashboard. Do not paraphrase or edit.

> Build a working voice-first prototype for India.
> One core flow that works end to end. Not a full product.
>
> The brief:
> The main task in your product is done by speaking. Think of something people in India do today by typing, tapping or filling forms, and make it work by voice.
> Choose one theme, then a real problem within it. Extend your Round 1 idea or start a new one.
>
> Themes (pick one): Public infrastructure and civic services · Healthcare access · Inclusive education · Livelihoods and small business · Everyday access for all
>
> What you submit:
> 1. Code on GitHub: public, and starts without any secret keys.
> 2. YouTube demo: public or unlisted, up to 3 minutes, showing your product working.
> 3. Pitch deck: a PDF covering the problem, your users, what it depends on and your launch plan.
> 4. Live link: optional. A small bonus if it works.

**Our theme:** Livelihoods and small business.

**How we map to the brief (team's own words):** today a maintenance head types part numbers into IndiaMART/Moglix request forms, taps through WhatsApp chats to each dealer, and types the purchase order into Tally or on paper. Bhaav replaces all of that with one spoken sentence. That one core flow (spoken request -> dealer quotes -> ranked answer -> spoken approval -> order) must work end to end.

## Hard requirements (non-negotiable)

- **Public repo.** Nothing private, nothing secret, ever.
- **`docker compose up` starts everything on port 3000.** One command, no manual steps.
- **The main screen works with NO secret keys and NO `.env`.** This is DEMO mode: simulated dealers,
  simulated calls, and every simulated result is **clearly labelled "Simulated"** in the UI.
- **`.env.example` documents every variable** the code reads. If you add a `process.env.X`, add it there
  in the same commit, with a comment on what it does and what happens when it's missing.
- **Stack:** Node 22, Express, built-in `node:sqlite`, plain HTML/CSS/JS front end. **No build step**,
  no bundler, no front-end framework, no TypeScript compile.
- **All own code, written now.** No copying from other projects or templates.
- **Tests run with `npm test`** using the built-in `node:test` runner (no Jest/Mocha).

## Working rules

- **Small commits after each step.** One logical change per commit, clear message.
- **Run `npm test` before every commit.** Don't commit on red. If a step has no tests yet, say so.
- **Never commit secrets.** `.env` is git-ignored; only `.env.example` (placeholder values) is committed.
  Check `git diff --staged` before committing.
- **Never invent API fields.** Every request/response field for an external API must come from that
  provider's official docs, read in this session.
- **Read the official docs first** for any external API (telephony, speech-to-text, TTS, LLM, WhatsApp).
  If you can't read them, **put the integration behind an interface, implement only the simulated
  adapter, and state clearly (in code comment + commit message + to the user) that the real adapter is
  unverified.**
- Don't add dependencies casually. Prefer Node built-ins. Every new npm package needs a reason.

## Architecture (intended)

```
public/            plain HTML/CSS/JS, served statically by Express (no build)
src/
  server.js        Express app, listens on PORT (default 3000)
  db.js            node:sqlite setup + migrations
  parse/           utterance -> PartRequest (rule-based fallback works offline)
  dealers/         buyer's dealer list (CRUD, seeded demo dealers)
  calls/           CallProvider interface
    simulated.js   DEMO adapter: deterministic fake dealer responses
    <real>.js      real telephony adapter, only after reading its docs
  extract/         call transcript -> DealerQuote
  rank.js          pure ranking function
  po.js            purchase-order text + WhatsApp link
test/              node:test files, *.test.js
```

### Mode selection

- `MODE` is DEMO unless every key a real adapter needs is present. Missing keys → fall back to the
  simulated adapter silently at startup, log which adapter is active, and show "Simulated" in the UI.
- The app must never crash because a key is missing.

### Provider interfaces (keep real vendors swappable)

- `SpeechToText` — audio → text (Hindi / Hinglish / English). DEMO: browser Web Speech API where
  available, plus a text box fallback.
- `CallProvider` — `placeCall(dealer, script)` → transcript / structured answers. DEMO: simulated.
- `Extractor` — transcript → `DealerQuote`. DEMO: deterministic rules over simulated transcripts.
- Vendors for each are **not chosen yet**. Choose one only after reading its official docs.

## Data shapes

```js
// PartRequest
{ part, brand, spec, qty, unit, urgency, machine_context, raw_text, language }

// DealerQuote — exactly these extracted fields, plus dealer_id and source
{ dealer_id, in_stock, qty, unit_price, gst_included, eta_hours, brand, conditions,
  source: 'simulated' | 'live' }
```

Unknown values are `null`, never guessed.

## Ranking (in strict priority order)

1. **Exact spec match** first (brand + part number/spec match the request, e.g. SKF 6205-2RS).
2. Then **in stock** (and can supply the requested qty).
3. Then **lowest ETA** (`eta_hours`).
4. Then **lowest landed price**: `unit_price × qty`, plus GST when `gst_included` is false.
   The GST rate is a config value, not a hard-coded guess.

`rank.js` must be a pure function with thorough unit tests (ties, nulls, partial stock, GST on/off).

## WhatsApp PO

Use the public click-to-chat URL format (`https://wa.me/<number>?text=<urlencoded>`). Verify the
format against WhatsApp's official docs before relying on it. No WhatsApp Business API in DEMO.

## Commands

```bash
npm install
npm start          # http://localhost:3000
npm test           # node:test
docker compose up  # everything on :3000
```

`node:sqlite` is available without a flag from Node 22.13; it still prints an ExperimentalWarning.
Pin the Docker image to a Node 22 version at or above that.

## Definition of done for any feature

- Works in DEMO mode with no `.env`.
- Simulated output is labelled "Simulated".
- New env vars are in `.env.example`.
- Tests added/updated and `npm test` passes.
- Committed as a small, focused commit.
