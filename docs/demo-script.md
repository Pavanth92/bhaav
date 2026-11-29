# Bhaav: 90-second demo video

The Round 2 brief allows a public or unlisted YouTube video "up to 3 minutes, showing your product working". This script is 90 seconds, leaving room for a slower take or a dealer-console close-up.

**Setup before recording**
- Run `docker compose up` (or `npm start`) on a laptop.
- **Screen A (buyer):** Chrome at http://localhost:3000, phone-sized window, on the left.
- **Screen B (dealer):** a second Chrome window at http://localhost:3000/dealer.html?d=1, on the right. Tap **Go online** before recording. This is "Kalpavriksha Bearing House", and you play the dealer.
- Both windows use the laptop's mic. Unmute the speakers so the dealer console's ring and Bhaav's voice are heard.
- Practise once. Demo calls take 3–12 seconds each, so the timings below are approximate.
- Each run picks 4–6 of the six simulated cases at random (an in-stock dealer is always included). If a take doesn't show the amber spec mismatch or the 650→700 price change, start a new request.

| Time | Screen | What happens | Voiceover |
|---|---|---|---|
| 0:00–0:08 | Black, then a factory line still | Title: "Line 2 is down." | "It's 10 am in Peenya. A motor bearing on Line 2 has seized, and the line is down." |
| 0:08–0:18 | A | Press the mic, say: *"Line 2 ki motor ka bearing gaya, SKF 6205 2RS chahiye, do piece, aaj hi."* The request card fills in: 6205-2RS, SKF, 2 pcs, today. | "The maintenance head says what broke, the way they'd say it to a colleague. Bhaav turns it into a part request." |
| 0:18–0:22 | A | Bhaav reads it back: "SKF 6205 2RS, दो पीस, आज। डीलरों को कॉल करूँ?" Say *"haan, call karo."* Five or six cards start ringing. | "It reads the request back, and on a yes it calls their own dealers, all at once." |
| 0:22–0:40 | B | Console rings. Tap **Answer**. Bhaav asks in Hindi. Reply: *"हाँ जी, स्टॉक में है। तीन सौ अस्सी रुपये प्रति पीस।"* Then: *"जीएसटी अलग, शाम तक भेज दूंगा।"* Bhaav reads it back; answer *"हाँ जी सही है."* | "This dealer answers on a browser console. Bhaav asks for stock, rate, GST and delivery, then reads the price back so nothing is misheard." |
| 0:40–0:55 | A | Cards settle. Point out the amber card ("6205 open hai, 2RS nahi"), the 650→700 price change, the red *Check ETA* flag with the dealer's words, and the no-answer card retrying. | "The other dealers here are simulated, and labelled so. Each one is read by the same extractor. A different spec is flagged amber, a mid-call price change keeps the confirmed price, and anything uncertain is flagged with the dealer's own words." |
| 0:55–1:05 | A | Scroll to **Compare**. Top row: *Best match*. Tap **Ask again** on the card with no ETA; it fills in. | "Exact part first, then stock, then speed, then landed cost with GST. An incomplete quote is never ranked first, and one tap asks that dealer again." |
| 1:05–1:15 | A | Bhaav says the top pick out loud and asks "… से ले लूँ?". Say *"Kalpavriksha se le lo"* (or just *"haan"* for the top pick). Console B rings for the confirmation; answer *"हाँ जी, भेज देंगे."* | "Bhaav says the best option out loud. The buyer approves by voice, and Bhaav calls back to confirm the order." |
| 1:15–1:25 | A | **Order confirmed**. Tap **Send PO on WhatsApp**; WhatsApp opens with the Hindi + English PO. | "And the purchase order is ready to send on WhatsApp, in Hindi and English." |
| 1:25–1:30 | A + B | End card: "Bhaav: phone your dealers in parallel." Repo URL. | "Bhaav. One sentence in, one purchase order out." |

**If something goes wrong on camera**
- **Mic doesn't start:** use "Type instead" on A, or type the reply on B. Both run the same pipeline.
- **No Hindi voice on the laptop:** the console still shows each question as text. Say so in the voiceover.
- **Kalpavriksha isn't the top pick:** that's fine. Voice approval works for any dealer with a priced, in-stock quote, not only the top one. Say so: "I'll take my regular dealer, even though they're slower."
