# Bhaav: 8-slide pitch deck outline

The Round 2 brief asks for a **PDF** that covers four things: "the problem, your users, what it depends on and your launch plan". Each one has its own slide here (2, 3, 6 and 7). Theme: **Livelihoods and small business**.

Anything marked *(team to fill)* needs facts only the team has. Don't put invented numbers on a slide.

## 1. Line 2 is down
- **Headline:** When a part fails on a small factory line, the line waits until a dealer says "haan, hai".
- **Visual:** a stopped line, with a seized bearing in close-up.
- **One line:** Bhaav is a voice-first way for a maintenance head to source a spare part: one spoken sentence in, a purchase order out.

## 2. The problem
- Today the maintenance head:
  - types the part number into IndiaMART or Moglix request forms
  - taps through WhatsApp chats to each dealer
  - phones dealers one after another
  - types the purchase order into Tally or onto paper
- The answers don't line up: a different variant ("6205 open hai, 2RS nahi"), a price that changes mid-call ("650... nahi, 700"), no ETA, no answer.
- Comparing them means remembering who said what, and adding GST where it wasn't included, while the line is stopped.
- **Quote the brief:** "Think of something people in India do today by typing, tapping or filling forms, and make it work by voice."

## 3. Our users
- **Primary:** the maintenance head at an MSME factory in an industrial area such as Peenya, Bengaluru.
  - On the shop floor, often with oily hands.
  - Speaks Hindi, Hinglish or the local language more comfortably than typing English part forms.
  - Already has four or five dealers they trust.
- **Secondary:** those nearby spare-part dealers. Bhaav calls them; they don't need to install anything. With the dealer console they can also answer in a browser by voice.
- *(Team to fill: who you spoke to, how many factories and dealers, and one real quote from a maintenance head.)*

## 4. One sentence, one order (demo)
- **Quote the brief:** "One core flow that works end to end."
- Play the demo video (`docs/demo-script.md`). If presenting live, use two windows: the buyer page and a dealer console.
- The flow, in order:
  1. spoken request, read back in Hindi; "haan, call karo"
  2. dealers called in parallel
  3. quotes read from each call
  4. ranked answer, spoken aloud ("सबसे अच्छा: Ganesha… ले लूँ?")
  5. spoken approval ("haan", or "Ganesha se le lo")
  6. confirmation call
  7. WhatsApp purchase order in Hindi and English

## 5. Why the answer can be trusted
- Every extracted field (stock, price, GST, ETA, brand, spec) has a confidence score and the dealer's own words.
- Anything below 0.7 is flagged **Check …** with that sentence. One tap on **Ask again** calls that dealer back about just that field.
- Price read-back on the call: "Toh SKF, 380 rupaye per piece, GST alag. Sahi hai?"
- Ranking rule, said plainly: exact part → in stock → fastest → lowest landed cost (with 18% GST added where it isn't included). An incomplete quote is never first.
- **Visual:** one amber "different spec" card and one red "Check ETA" card.

## 6. What it depends on
Be honest about these. Each is a real dependency or risk.

| Dependency | Why we need it | Status / risk |
|---|---|---|
| Telephony with a voice agent (Bolna) | Real outbound calls to dealers' phones | Integration written to Bolna's docs. **No real call placed yet.** Per-call cost *(team to fill)* |
| Speech recognition in the browser (Web Speech API, hi-IN) | Buyer speaks the request and the approval | Works in Chrome and Edge, and needs internet. Not in every browser |
| A Hindi text-to-speech voice on the device | Dealer console speaks questions | Quality varies by phone |
| Dealers picking up and answering an automated call | The core of the flow | Behaviour risk. Pilot tests this first |
| Each buyer's own dealer list (names, numbers) | Bhaav only calls the buyer's dealers | Seed data today; onboarding needed |
| WhatsApp click-to-chat (`wa.me`) | Sends the PO | Public link format. The buyer still taps Send |
| Hosting (Render free tier for the live link) | Public demo | Sleeps after 15 minutes idle; data resets |

## 7. Launch plan
*(Team to confirm the names, dates and numbers.)*
1. **Pilot:** two or three factories in one industrial area, each with their usual dealers. Start with the dealer console, then move to real calls through Bolna. Measure the time from breakdown to order, and how often dealers answer the automated call.
2. **First real use:** one breakdown per factory per week placed through Bhaav. Compare it against how they ordered before.
3. **Expand:** more industrial areas and more part categories. Spoken onboarding of a factory's dealer list.
4. **Business model** *(team to fill)*.

## 8. Built so far, and the ask
- **Built:**
  - public code that starts without keys
  - 185 automated tests
  - five end-to-end demo runs
  - a dealer console where a person really answers by voice
  - *(live link if verified)*
- **Not yet:**
  - real phone calls
  - `docker compose up` run locally
- **Ask** *(team to fill)*: pilot factories, telephony credits, dealer introductions.
- **Visual:** end card with the repo link and the live link.
