import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserDealerProvider } from '../src/calls/browser-dealer-provider.js';
import { DemoProvider } from '../src/calls/demo-provider.js';
import { CALL_EVENTS } from '../src/calls/provider.js';
import { createProvider } from '../src/calls/index.js';
import { openDb } from '../src/db.js';
import { CallHub } from '../src/calls/hub.js';
import { extractQuote } from '../src/core/extractQuote.js';
import { toHinglish } from '../src/core/hinglish.js';

const dealer = { id: 3, name: 'Nandi Electricals & Switchgear (Fictional)', phone: '+91 00000 00003' };
const request = { id: 1, raw_text: 'SKF 6205 2RS do piece', part_no: '6205-2RS', brand: 'SKF', qty: 2, area: 'Peenya, Bengaluru' };

/** A fake console: records what the server sends it. */
function fakeConsole(p, dealerId = dealer.id) {
  const got = [];
  const detach = p.attachConsole(dealerId, (type, data) => got.push({ type, ...data }));
  return { got, detach, last: (type) => got.filter((g) => g.type === type).at(-1) };
}

function provider(opts = {}) {
  const p = new BrowserDealerProvider({ demo: new DemoProvider({ timeScale: 0.001 }), ...opts });
  const events = [];
  for (const t of CALL_EVENTS) p.on(t, (e) => events.push({ type: t, ...e }));
  return { p, events };
}
const tick = () => new Promise((r) => setImmediate(r));

test('is the default provider when no keys are set; DEALER_CONSOLES=off gives plain demo', () => {
  assert.ok(createProvider({ mode: 'demo' }, {}) instanceof BrowserDealerProvider);
  assert.ok(createProvider({ mode: 'demo' }, { DEALER_CONSOLES: 'off' }) instanceof DemoProvider);
});

test('dealer with no console open is simulated', async () => {
  const { p } = provider();
  const id = await p.startCall(dealer, request);
  assert.match(id, /^sim_/);
  assert.equal(p.callMode(id), 'simulated');
  p.close();
});

test('online dealer rings, answers, gets asked, and the price is read back', async () => {
  const { p, events } = provider();
  const c = fakeConsole(p);
  const id = await p.startCall(dealer, request);
  assert.match(id, /^dc_/);
  assert.equal(p.callMode(id), 'live');
  assert.equal(c.last('incoming').callId, id);
  await tick();
  assert.equal(events[0].type, 'ringing');

  p.answer(dealer.id, id);
  const q1 = c.last('say');
  assert.match(q1.text, /Stock mein hai, aur rate kya hai/);
  assert.match(q1.speak, /स्टॉक में है/);
  assert.equal(q1.listen, true);

  p.reply(dealer.id, id, 'हाँ जी, स्टॉक में है। तीन सौ पचासी रुपये प्रति पीस।');
  const q2 = c.last('say');
  assert.match(q2.text, /GST ke saath ya alag, aur delivery kab tak/);

  p.reply(dealer.id, id, 'जीएसटी अलग, दो घंटे में भेज दूंगा');
  const rb = c.last('say');
  assert.match(rb.text, /Toh SKF, 385 rupaye per piece, GST alag, 2 ghante mein\. Sahi hai\?/);
  assert.match(rb.speak, /385 रुपये प्रति पीस/);

  p.reply(dealer.id, id, 'हाँ जी सही है');
  assert.equal(c.last('say').listen, false); // thanks, no more listening
  assert.equal(c.last('hangup').callId, id);
  const ended = events.find((e) => e.type === 'ended');
  assert.equal(ended.outcome, 'completed');

  // The same pipeline the hub uses reads a confirmed quote out of it.
  const lines = events.filter((e) => e.type === 'transcript').map(({ speaker, text }) => ({ speaker, text }));
  const q = extractQuote(lines, request);
  assert.equal(q.in_stock, true);
  assert.equal(q.unit_price, 385);
  assert.equal(q.gst_included, false);
  assert.equal(q.eta_hours, 2);
  assert.equal(q.evidence.fields.unit_price.confidence, 0.95, 'confirmed by read-back');
  assert.equal(q.brand, 'SKF');
  assert.equal(q.needs_verify, false, 'brand confirmed by the read-back too');
  p.close();
});

test('a correction during read-back is read back again and wins', async () => {
  const { p, events } = provider();
  const c = fakeConsole(p);
  const id = await p.startCall(dealer, request);
  p.answer(dealer.id, id);
  p.reply(dealer.id, id, 'haan hai, 385 rupaye, GST alag, do ghante');
  assert.match(c.last('say').text, /385 rupaye per piece/);
  p.reply(dealer.id, id, 'nahi, 400');
  assert.match(c.last('say').text, /400 rupaye per piece/);
  p.reply(dealer.id, id, 'haan');
  const lines = events.filter((e) => e.type === 'transcript').map(({ speaker, text }) => ({ speaker, text }));
  assert.equal(extractQuote(lines, request).unit_price, 400);
  p.close();
});

test('out of stock: asks when it will come, then ends', async () => {
  const { p, events } = provider();
  const c = fakeConsole(p);
  const id = await p.startCall(dealer, request);
  p.answer(dealer.id, id);
  p.reply(dealer.id, id, 'नहीं जी, अभी खत्म है');
  assert.match(c.last('say').text, /kab tak aa jayega/);
  p.reply(dealer.id, id, 'परसों तक');
  assert.equal(events.at(-1).type, 'ended');
  p.close();
});

test('unanswered ring ends as no answer; decline ends as failed', async () => {
  const { p, events } = provider({ ringMs: 10 });
  fakeConsole(p);
  await p.startCall(dealer, request);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(events.find((e) => e.type === 'ended').outcome, 'no_answer');

  const id2 = await p.startCall(dealer, request);
  p.decline(dealer.id, id2);
  assert.equal(events.filter((e) => e.type === 'ended').at(-1).reason, 'Dealer declined the call');
  p.close();
});

test('two silences end the call', async () => {
  const { p, events } = provider();
  const c = fakeConsole(p);
  const id = await p.startCall(dealer, request);
  p.answer(dealer.id, id);
  const q = c.last('say').text;
  p.reply(dealer.id, id, '');
  assert.equal(c.last('say').text, q, 'repeats the question once');
  p.reply(dealer.id, id, '');
  assert.equal(events.at(-1).type, 'ended');
  p.close();
});

test('closing the console while ringing is a no answer', async () => {
  const { p, events } = provider();
  const c = fakeConsole(p);
  await p.startCall(dealer, request);
  c.detach();
  assert.equal(events.find((e) => e.type === 'ended').outcome, 'no_answer');
  p.close();
});

test('wrong dealer or state is rejected', async () => {
  const { p } = provider();
  fakeConsole(p);
  const id = await p.startCall(dealer, request);
  assert.throws(() => p.answer(99, id), (e) => e.status === 404);
  assert.throws(() => p.reply(dealer.id, id, 'hai'), (e) => e.status === 409);
  p.close();
});

test('confirmation call on a console', async () => {
  const { p, events } = provider();
  const c = fakeConsole(p);
  const id = await p.startCall(dealer, { ...request, purpose: 'confirm', quote: { unit_price: 385, gst_included: false, eta_hours: 2 } });
  p.answer(dealer.id, id);
  assert.match(c.last('say').text, /385 rupaye per piece plus GST\. Order confirm kar rahe hain, 2 ghante mein bhej dijiye\. Bhej denge\?/);
  p.reply(dealer.id, id, 'हाँ जी, भेज देंगे');
  assert.equal(events.find((e) => e.type === 'ended').outcome, 'completed');
  p.close();
});

test('selectDealers always includes online dealers', () => {
  const { p } = provider();
  fakeConsole(p, 6);
  const all = [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: `D${id}` }));
  for (let i = 0; i < 10; i++) assert.ok(p.selectDealers(all).some((d) => d.id === 6));
  p.close();
});

test('hub records console calls as live and simulated ones as simulated', async () => {
  const db = openDb(':memory:');
  const { p } = provider();
  const c = fakeConsole(p, 1);
  const hub = new CallHub({ db, provider: p, retryDelayMs: 5 });
  const reqId = Number(db.prepare("INSERT INTO requests (raw_text, part_no, brand, qty) VALUES ('x', '6205-2RS', 'SKF', 2)").run().lastInsertRowid);
  await hub.startRequest(reqId);
  const incoming = c.last('incoming');
  p.answer(1, incoming.callId);
  p.reply(1, incoming.callId, 'haan hai, 390 rupaye, GST ke saath, ek ghante mein');
  p.reply(1, incoming.callId, 'haan');
  const modes = db.prepare('SELECT dealer_id, mode FROM calls ORDER BY id').all();
  assert.equal(modes.find((m) => m.dealer_id === 1).mode, 'live');
  assert.ok(modes.filter((m) => m.dealer_id !== 1).every((m) => m.mode === 'simulated'));
  p.close();
  hub.close();
});

test('toHinglish: Devanagari numbers, keywords and pass-through', () => {
  assert.equal(toHinglish('तीन सौ पचासी रुपये'), '3 sau 85 rupaye');
  assert.equal(toHinglish('साढ़े छह सौ'), 'saadhe 6 sau');
  assert.equal(toHinglish('हाँ जी, स्टॉक में है।'), 'haan ji, stock mein hai.');
  assert.equal(toHinglish('३८५ रुपये'), '385 rupaye');
  assert.equal(toHinglish('already latin'), 'already latin');
});

test('hoursPhrase: short waits in hours, long ones as a clock time (IST)', async () => {
  const { hoursPhrase } = await import('../src/calls/browser-dealer-provider.js');
  const now = new Date('2026-11-29T18:54:00Z'); // 00:24 IST on 30 Nov
  assert.deepEqual(hoursPhrase(2, now), ['2 ghante mein', '2 घंटे में']);
  assert.deepEqual(hoursPhrase(17.6, now), ['aaj shaam 6 baje tak', 'आज शाम 6 बजे तक']);
  assert.equal(hoursPhrase(33.6, now)[0], 'kal subah 10 baje tak');
  assert.deepEqual(hoursPhrase(null), ['', '']);
});
