# Bhaav: 8-slide deck outline

> The Round 2 problem statement isn't in the repo yet. Slide 2 and slide 7 should quote it word for word once it's added. Don't paraphrase it.

## 1. Line 2 is down
- **Headline:** When a part fails, a small factory loses money every hour until a dealer says "haan, hai".
- **Visual:** photo or illustration of a stopped line, with a single seized bearing.
- **Say:** who the buyer is: the maintenance head of an MSME in an industrial area like Peenya. They already have four or five dealers they trust.

## 2. The problem today
- The buyer phones dealers one after another while the line waits.
- Every answer comes in a different shape: a different variant, a price that changes mid-call, no ETA, no answer.
- Comparing them means remembering who said what and adding GST where it wasn't included.
- **Visual:** a scribbled notebook page of five dealers' answers.
- *(Quote the relevant line of the Round 2 statement here.)*

## 3. Bhaav in one sentence
- **Headline:** Say what broke. Bhaav calls your dealers in parallel and hands you a ranked, verified shortlist and a ready purchase order.
- **Visual:** the buyer screen: mic, request card, dealer cards, comparison table.

## 4. Demo
- Play the 90-second video (`docs/demo-script.md`), or demo live with two windows: buyer and dealer console.
- Have the backup ready: demo mode with no keys, every dealer simulated and labelled.

## 5. How it works
- A sequence, so number it:
  1. parse the request
  2. call in parallel
  3. extract a quote from each transcript
  4. rank
  5. Ask again for any gaps
  6. approve by voice or tap
  7. confirmation call
  8. WhatsApp PO
- Highlight that one extractor reads every call:
  - Hindi number words ("saadhe chhe sau" = 650)
  - GST wording
  - ETA phrases ("shaam tak", "kal subah")
  - the last confirmed price wins
- **Visual:** the architecture diagram from the README.

## 6. Why buyers can trust the shortlist
- Every extracted field carries a confidence score and the dealer's own words.
- Anything below 0.7 is flagged **Check …** with that sentence.
- Price read-back on the call: "Toh SKF, 380 rupaye per piece, GST alag. Sahi hai?"
- Ranking rule, stated plainly: exact spec → in stock → ETA → landed price (+18% GST if excluded). An incomplete quote is never first.
- **Visual:** one dealer card with an amber mismatch and one with a red *Check ETA* flag.

## 7. Built, tested, and what's next
- **Built:**
  - Node 22 + Express + `node:sqlite`, no build step
  - 180 automated tests
  - five end-to-end demo runs
  - a dealer console where a person really answers by voice
- **Honest about what isn't tested yet:**
  - `docker compose up` (no Docker on the build machine)
  - real phone calls through Bolna (written to their docs, never run)
  - mic input on a real phone
- **Next:**
  - first real calls with two or three friendly dealers
  - Hindi-first voice prompts
  - each buyer's own dealer list
  - login
- *(Map each Round 2 requirement to a feature here, word for word.)*

## 8. Ask
- What you need from the judges or partners, e.g. pilot factories in Peenya, telephony credits, or dealer introductions.
- Team names and contact details.
- **Visual:** the end card from the video, with the repo link.
