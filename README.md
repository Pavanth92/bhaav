# Bhaav

A voice-first sourcing assistant for maintenance heads in Indian MSME factories. You say which spare part broke, in Hindi, Hinglish or English. Bhaav calls your own nearby dealers in parallel, compares what each one actually said, and sends a WhatsApp purchase order to the dealer you pick.

> Hackathon build. Everything runs without keys in demo mode. See [What's simulated](#whats-simulated-and-whats-real) and [Not yet tested](#not-yet-tested) before relying on it.

## The problem

When a bearing seizes on Line 2, the maintenance head of a small factory doesn't open a marketplace. They phone the four or five dealers they already trust in their industrial area, one after another, while the line is down. Each call gives a different mix of answers: one has it but not in the 2RS variant, one quotes 650 and then says 700, one doesn't pick up, one has it but "delivery ka pakka nahi". Comparing those answers in your head, adding GST where it wasn't included, and remembering who said what is slow and error-prone, and every hour of downtime costs money.

Bhaav makes those calls at the same time, writes down what each dealer said, ranks the answers, and leaves the decision to the buyer.

## Try it in 30 seconds

```bash
docker compose up
```

Open http://localhost:3000. No `.env` and no keys are needed: it starts in **demo mode** and shows a **SIMULATED** badge.

Without Docker (Node 22.13 or newer):

```bash
npm install
npm start
```

**1. Say (or type) the need.** Press the green button and speak, or use "Type instead":

- "Line 2 ki motor ka bearing gaya, SKF 6205 2RS chahiye, do piece, aaj hi"
- "LC1D18M7 contactor teen nag kal subah tak"
- "A42 belt chaar piece turant"

Bhaav reads the request back in Hindi and asks "डीलरों को कॉल करूँ?". Say "haan, call karo" (or tap **Call dealers**). Say "nahi" to edit it. Four to six dealer cards ring, talk and quote over the next 3–12 seconds each.

**2. Pick a dealer.** Bhaav says the top pick out loud ("सबसे अच्छा: Ganesha… Ganesha से ले लूँ?") and listens. Answer:

- "haan" (order from the top pick)
- "Ganesha se le lo" (any dealer's name works, in Latin or Devanagari)
- or tap **Order** in the comparison table

Bhaav places a confirmation call, then shows **Send PO on WhatsApp** with a Hindi + English purchase order.

**3. Optional: be a dealer yourself.** Open http://localhost:3000/dealer.html in another tab, pick a dealer, and tap **Go online**. To use a second phone instead, it needs an HTTPS address for the server (for example a tunnel). Browsers only allow the microphone on `localhost` or HTTPS, so over a plain `http://` LAN address the phone can only type its replies. Now start a new request from the buyer page. That dealer's console rings. Answer it and reply out loud (or type):

- "हाँ जी, स्टॉक में है। तीन सौ अस्सी रुपये प्रति पीस।"
- "जीएसटी अलग, शाम तक भेज दूंगा"
- Bhaav reads the price back: "Toh SKF, 380 rupaye per piece, GST alag, aaj shaam 6 baje tak. Sahi hai?" Answer "हाँ जी सही है".

Your quote appears on the buyer page tagged **Dealer console**. Every dealer without a console open is simulated.

## How it works

1. **Parse.** The buyer's words become a part request: part number (matched against a catalogue of 30 common bearings, belts, seals and contactors, or a generic bearing designation), brand, quantity ("do piece", "teen nag"), and deadline ("aaj hi", "kal subah", "turant"). Rule-based, so it works offline. → `src/core/parseRequest.js`
2. **Call in parallel.** A call provider phones each dealer. The hub persists every event and streams it to the browser over Server-Sent Events. → `src/calls/`
3. **Extract.** Each transcript goes through one extractor that pulls out `in_stock`, `qty`, `unit_price`, `gst_included`, `eta_hours`, `brand`, `spec_match` and `conditions`. It reads only the dealer's words, plus agent read-backs the dealer said "haan" to. Each field gets its own confidence and the sentence it came from. → `src/core/extractQuote.js`
   - Hindi number words: "saadhe chhe sau" = 650, "dedh hazaar" = 1500, "तीन सौ अस्सी" = 380.
   - GST wording: "alag", "extra", "plus", "ke saath", "mila ke", "including".
   - ETA phrases: "ek ghanta", "shaam tak", "kal subah", "parso", "4 baje".
   - The last price the dealer confirmed wins. "650... nahi nahi, 700" gives 700 and notes the change.
   - Any field below 0.7 confidence is flagged **Check …** with the dealer's own words.
4. **Rank.** Exact spec match first, then in stock (full quantity before partial), then fastest ETA, then lowest landed price (unit × qty, plus 18% when GST is excluded). An incomplete quote is never ranked first. → `src/core/rank.js`
5. **Fill gaps.** No answer is retried once automatically. **Ask again** calls a dealer back about only the missing or uncertain fields, and merges the answers into their quote.
6. **Approve.** Bhaav speaks the top pick and asks. Say "haan", or "<dealer> se le lo", or tap. → `src/core/matchDealer.js`, `public/intents.js`
7. **Confirm and order.** A confirmation call goes to the chosen dealer, then a `wa.me` link opens WhatsApp with the PO text prefilled. → `src/core/po.js`

## Architecture

```
public/                  plain HTML/CSS/JS, no build step
  index.html, app.js     buyer: mic, request card, live dealer cards, comparison, order
  dealer.html, dealer.js dealer console: ring, answer, speak/listen
src/
  server.js              Express routes, validation, SSE
  config.js              env -> config; MODE=live only when every key is present
  db.js                  node:sqlite schema, migrations, seed
  seed-data.js           6 fictional Peenya dealers, 30 parts
  calls/
    provider.js          CallProvider interface: startCall() + ringing/answered/transcript/ended
    demo-provider.js     simulated dealers with scripted Hinglish calls
    browser-dealer-provider.js  dealers answer on /dealer.html; others fall back to demo
    bolna-provider.js    real phone calls via Bolna (live mode)
    hub.js               fans out calls, retries, timeouts, fallback, ask-again, persistence
  core/
    parseRequest.js  extractQuote.js  hindiNumbers.js  hinglish.js
    rank.js  matchDealer.js  po.js  brands.js
test/                    node:test, 185 tests
```

```
 buyer browser ── POST /api/requests ──▶ CallHub ──▶ CallProvider ──▶ dealer
       ▲                                   │  (Demo / BrowserDealer / Bolna)
       └──── SSE /api/requests/:id/stream ◀┘
                       │
       transcript ──▶ extractQuote ──▶ quotes table ──▶ rank ──▶ approve ──▶ confirm call ──▶ wa.me PO
```

**Stack:** Node 22, Express, built-in `node:sqlite`, plain front end. The only runtime dependency is `express`.

### API

| Method | Path | What it does |
|---|---|---|
| GET | `/api/health` | status, mode, number of dealer consoles online |
| POST | `/api/parse` | `{ text }` → draft request (nothing stored) |
| POST | `/api/requests` | create a request and start calling dealers |
| GET | `/api/requests/:id` | request, ranking, order |
| GET | `/api/requests/:id/stream` | SSE: calls, ringing, answered, transcript, ended, retry, asking_again, ranking, done, fallback, confirming, order |
| POST | `/api/requests/:id/dealers/:dealerId/ask-again` | follow-up call to one dealer |
| POST | `/api/requests/:id/approve` | `{ dealer_id }` or `{ utterance }` |
| GET | `/api/orders/:id` | order, PO text, WhatsApp link |
| GET | `/api/dealers` | dealers and who has a console open |
| GET | `/api/dealer/:id/stream` | dealer console SSE (being connected = online) |
| POST | `/api/dealer/:id/calls/:callId/answer`, `decline`, `reply`, `hangup` | dealer console actions |
| POST | `/api/webhooks/bolna` | Bolna call status (live mode only) |

## Demo mode and live mode

| | Demo (default) | Live |
|---|---|---|
| When | no keys, or `MODE=live` with any key missing | `MODE=live` and `BOLNA_API_KEY`, `BOLNA_AGENT_ID`, `PUBLIC_BASE_URL`, `LLM_API_KEY` all set |
| Who gets called | dealer consoles that are online; everyone else simulated | real phone numbers through Bolna |
| Label | **SIMULATED** badge; each card tagged *Simulated* or *Dealer console* | none, unless a call fails to start; then that call is simulated and a red banner explains why |
| PO | marked `[SIMULATED DEMO ORDER]` | plain PO |

All variables are documented in [`.env.example`](.env.example). Other settings: `CALL_TIMEOUT_SECONDS` (90), `RETRY_DELAY_SECONDS` (4 demo / 20 live), `BUYER_AREA`, `DEALER_CONSOLES=off`, `BOLNA_WEBHOOK_TOKEN`, `BOLNA_FROM_PHONE_NUMBER`, `DB_PATH`, `PORT`.

Live mode setup (Bolna dashboard): create an agent whose prompt uses the per-call variables `{dealer_name} {part_no} {brand} {qty} {needed_by} {area} {request_text} {purpose} {confirmed_unit_price} {confirmed_gst_included} {confirmed_eta_hours}`. Set its webhook URL to `<PUBLIC_BASE_URL>/api/webhooks/bolna?token=<BOLNA_WEBHOOK_TOKEN>`.

## How it maps to the brief

**Round 2 theme:** Livelihoods and small business.

Today a maintenance head types part numbers into IndiaMART/Moglix request forms, taps through WhatsApp chats to each dealer, and types the purchase order into Tally or on paper. Bhaav replaces that with one spoken sentence. The one core flow it has to complete end to end is: spoken request → dealer quotes → ranked answer → spoken approval → order.

The Round 2 statement, point by point (quoted exactly, from [CLAUDE.md](CLAUDE.md)):

| Round 2 statement | How Bhaav meets it | Status |
|---|---|---|
| "Build a working voice-first prototype for India." | Hindi, Hinglish and English speech in (Web Speech, hi-IN with en-IN fallback). Devanagari and Hindi number words are understood ("तीन सौ अस्सी" = 380). The dealer console speaks its questions in Hindi. | Done. Mic tested only in desktop Chrome. |
| "One core flow that works end to end. Not a full product." | Spoken request → parallel dealer calls → extracted quotes → ranking → spoken approval ("Ganesha se le lo") → confirmation call → WhatsApp PO. | Done in demo mode. Five full end-to-end runs passed against a running server. |
| "The main task in your product is done by speaking." | The whole loop is spoken. The page reads the request back ("SKF 6205 2RS, दो पीस, आज। डीलरों को कॉल करूँ?") and "haan, call karo" starts the calls. It then speaks the top pick ("सबसे अच्छा: Ganesha… Ganesha से ले लूँ?"), and "haan" or a dealer's name places the order. Every step can also be tapped. | Done. Checked in the browser with typed input; a real microphone wasn't available there. |
| "Think of something people in India do today by typing, tapping or filling forms, and make it work by voice." | Replaces typed IndiaMART/Moglix request forms, tapping through WhatsApp chats to each dealer, and typing the PO into Tally or on paper. | Done. Sending the PO is still one tap in WhatsApp, because WhatsApp doesn't allow sending without the user. |
| "Choose one theme, then a real problem within it." | Livelihoods and small business: a breakdown spare part for an MSME factory line. | Done |
| "1. Code on GitHub: public, and starts without any secret keys." | https://github.com/Pavanth92/bhaav is public. With no `.env` the app starts in demo mode with simulated dealers labelled **SIMULATED**. | Done. Checked on a clean clone with no `.env`. |
| "2. YouTube demo: public or unlisted, up to 3 minutes, showing your product working." | Script: [`docs/demo-script.md`](docs/demo-script.md) (90 seconds). | **Not recorded yet.** |
| "3. Pitch deck: a PDF covering the problem, your users, what it depends on and your launch plan." | Outline with one slide for each of those four: [`docs/deck-outline.md`](docs/deck-outline.md). | **Outline only. No PDF yet.** |
| "4. Live link: optional. A small bonus if it works." | Render free web service from this repo (Docker, `MODE=demo`, `PORT=3000`). | **Being set up. Not verified.** |

### Product requirements

| Requirement | Where | Status |
|---|---|---|
| Buyer speaks the need in Hindi, Hinglish or English | `public/app.js`, `src/core/parseRequest.js` | Done |
| Parse into a part request | `parseRequest.js` | Done, rule-based |
| Phone the buyer's own nearby dealers in parallel | `src/calls/hub.js` + providers | Demo and dealer console done. Bolna written but never run against the real API. |
| Extract in_stock, qty, unit_price, gst_included, eta_hours, brand, conditions | `extractQuote.js` | Done, with per-field confidence and evidence |
| Rank: exact spec → in stock → ETA → landed price | `rank.js` | Done |
| Approve by voice or tap | `matchDealer.js`, approve endpoint | Done |
| Confirmation call | `hub.startConfirmation` | Done |
| WhatsApp purchase order link | `po.js` | Done |
| `docker compose up` on port 3000 | `Dockerfile`, `docker-compose.yml` | Written. Not run locally (no Docker on the build machine). |
| `.env.example` documents every variable | `.env.example` | Done |
| Node 22, Express, `node:sqlite`, plain front end, no build | | Done |
| Tests with `npm test` | `test/` | 185 passing |

### Gaps against the Round 2 statement

1. **The demo video and deck PDF don't exist yet.** The script and outline are ready.
2. **The live link isn't verified yet.**
3. **Sending the PO is one tap in WhatsApp.** WhatsApp doesn't let an app send a message for the user.

## What's simulated and what's real

**Real (runs on your machine):**
- Parsing.
- Extraction.
- Ranking and landed-price maths.
- Voice approval matching.
- PO text and the WhatsApp link.
- The SQLite database.
- SSE streaming.
- Retries, the 90 s call timeout, and Ask again.
- The dealer console: a person really answers, speaks and is understood.

**Simulated:**
- The six dealers are fictional. Their phone numbers are `+91 00000 0000X` and can't be dialled; the Bolna provider refuses to call them.
- In demo mode, dealers without a console follow six scripted calls:
  - no answer
  - in stock
  - out of stock
  - a different spec ("6205 open hai, 2RS nahi")
  - a price change mid-call ("650... nahi 700")
  - an incomplete quote with no ETA
- The scripted calls only provide the conversation. Their quotes still come from the real extractor reading the transcript.
- Demo prices are the same for every part (bearing-like numbers even for contactors).
- The WhatsApp link in demo mode opens a chat with a number that doesn't exist.

## Not yet tested

- **The Render live link.** Deploy steps are ready, but the public URL hasn't been checked yet.
- **`docker compose up`.** Docker isn't installed on the development machine, so the image has never been built. `npm ci && npm start` on a clean clone with no `.env` was tested, and five full demo flows passed against a running server.
- **Real phone calls through Bolna.** The provider follows Bolna's published docs, but no real call has been placed. Open TODOs, each linked to the docs in the code:
  - the format of `transcript` in the webhook payload
  - the keys in `extracted_data`
  - whether `call-disconnected` is always followed by `completed`
  - how `agent_data.language` interacts with `voice_id`
  - no hang-up endpoint, so a timed-out call is only abandoned on our side
  - webhooks are unsigned, so we use our own URL token
- **`LLM_API_KEY`** is required for live mode, but nothing uses it yet. Parsing and extraction are rule-based.
- **Microphone input on a real phone.** Speech recognition and Hindi text-to-speech were not exercised: the test browser blocks the microphone. Typed Hindi replies on the dealer console were tested end to end. Hindi voice quality depends on the device having a hi-IN voice.
- **More than one buyer at a time, real dealer lists, and access control.** There is no login, and anyone who can reach the server can open any dealer's console.
- **Load.** In-memory event history grows per request until restart.

## Tests

```bash
npm test
```

185 tests (node:test). They cover:
- the database schema and seed data
- the demo provider (all six cases, timing)
- Bolna request and webhook mapping against a fake API
- the dealer-console conversation, including Devanagari replies
- Hindi numbers, extraction, ranking, parsing, voice matching and PO text
- retry, timeout, fallback and Ask again
- input validation on every API route
- SSE end to end

## License

All rights reserved. See [LICENSE](LICENSE).
