import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractQuote, VERIFY_THRESHOLD } from '../src/core/extractQuote.js';
import { buildScript, SCENARIOS } from '../src/calls/demo-provider.js';

const REQ = { part_no: '6205-2RS', brand: 'SKF', qty: 2 };
const FACTS = ['in_stock', 'qty', 'unit_price', 'gst_included', 'eta_hours', 'brand', 'spec_match'];
const A = (text) => ({ speaker: 'agent', text });
const D = (text) => ({ speaker: 'dealer', text });
// 11:00 IST on 29 Nov 2026
const NOW = new Date('2026-11-29T05:30:00Z');

// ---- the six demo cases: extractor output must match the scripted facts
for (const scenario of SCENARIOS) {
  test(`demo case "${scenario}": extracted facts match the script`, () => {
    const { lines, expected } = buildScript(scenario, REQ);
    const q = extractQuote(lines, REQ, { now: NOW });
    if (expected === null) return assert.equal(q, null);
    for (const k of FACTS) assert.deepEqual(q[k], expected[k], `${scenario}.${k}`);
  });
}

test('demo: in stock is a clean quote with payment terms', () => {
  const q = extractQuote(buildScript('in_stock', REQ).lines, REQ);
  assert.equal(q.needs_verify, false);
  assert.match(q.conditions, /cash or UPI on delivery/);
});

test('demo: out of stock gives the restock ETA and is not flagged', () => {
  const q = extractQuote(buildScript('out_of_stock', REQ).lines, REQ);
  assert.equal(q.in_stock, false);
  assert.equal(q.needs_verify, false);
  assert.match(q.conditions, /Out of stock/);
});

test('demo: different spec is a mismatch with the dealer quote as evidence', () => {
  const q = extractQuote(buildScript('different_spec', REQ).lines, REQ);
  assert.equal(q.spec_match, false);
  assert.match(q.conditions, /6205 open hai, 2RS nahi/);
  assert.match(q.evidence.fields.spec_match.snippet, /2RS nahi/);
});

test('demo: price change mid-call keeps the last confirmed price, 700', () => {
  const q = extractQuote(buildScript('price_change', REQ).lines, REQ);
  assert.equal(q.unit_price, 700);
  assert.match(q.conditions, /650 → 700/);
  // confirmed by the dealer, but lower than a clean statement
  assert.ok(q.evidence.fields.unit_price.confidence < 0.95);
});

test('demo: incomplete quote flags ETA for verification with the source snippet', () => {
  const q = extractQuote(buildScript('incomplete_no_eta', REQ).lines, REQ);
  assert.equal(q.eta_hours, null);
  assert.equal(q.needs_verify, true);
  const v = q.evidence.verify.find((x) => x.field === 'eta_hours');
  assert.match(v.snippet, /pakka nahi bata sakta/);
});

// ---- Hindi number words in prices
test('"saadhe chhe sau" is 650', () => {
  const q = extractQuote([A('Rate?'), D('Haan hai, saadhe chhe sau rupaye per piece, GST alag. Ek ghante mein.')], REQ);
  assert.equal(q.unit_price, 650);
});

test('"pachaas" as a price', () => {
  const q = extractQuote([D('Seal hai ji, pachaas rupaye ka hai, GST ke saath, abhi bhej deta hoon.')], { part_no: 'TC 35x52x7', qty: 1 });
  assert.equal(q.unit_price, 50);
  assert.equal(q.gst_included, true);
  assert.equal(q.eta_hours, 0.5);
});

test('"dedh hazaar" as a price', () => {
  const q = extractQuote([D('Contactor available hai. Dedh hazaar padega, GST extra.')], { part_no: 'LC1D18M7', qty: 1 });
  assert.equal(q.unit_price, 1500);
  assert.equal(q.gst_included, false);
});

// ---- GST wording
for (const [text, value] of [
  ['GST alag se', false], ['GST extra lagega', false], ['plus GST', false], ['excluding GST', false],
  ['GST including hai', true], ['GST ke saath', true], ['GST mila ke', true], ['inclusive of GST', true],
]) {
  test(`GST: "${text}" -> included=${value}`, () => {
    const q = extractQuote([D(`Haan hai, 400 rupaye, ${text}. Do ghante mein.`)], REQ);
    assert.equal(q.gst_included, value);
  });
}

test('GST not mentioned for an in-stock quote is flagged', () => {
  const q = extractQuote([A('Rate kya hai?'), D('Haan hai, 400 rupaye. Do ghante mein.')], REQ);
  assert.equal(q.gst_included, null);
  assert.ok(q.evidence.verify.some((v) => v.field === 'gst_included'));
});

// ---- ETA phrases
test('ETA: "ek ghanta" -> 1', () => {
  assert.equal(extractQuote([D('Hai ji, 400 rupaye GST alag, ek ghanta lagega.')], REQ).eta_hours, 1);
});

test('ETA: "shaam tak" -> hours until 18:00 IST', () => {
  // 11:00 IST -> 7 h
  assert.equal(extractQuote([D('Hai ji, 400 rupaye GST alag, shaam tak bhej dunga.')], REQ, { now: NOW }).eta_hours, 7);
});

test('ETA: "kal subah" -> hours until 10:00 IST tomorrow', () => {
  // 11:00 IST today -> 10:00 tomorrow = 23 h
  assert.equal(extractQuote([D('Hai ji, 400 rupaye GST alag, kal subah tak aa jayega.')], REQ, { now: NOW }).eta_hours, 23);
});

test('ETA: "shaam tak" said after 6 pm is low confidence', () => {
  const late = new Date('2026-11-29T14:00:00Z'); // 19:30 IST
  const q = extractQuote([D('Hai ji, 400 rupaye GST alag, shaam tak bhej dunga.')], REQ, { now: late });
  assert.ok(q.evidence.fields.eta_hours.confidence < VERIFY_THRESHOLD);
  assert.equal(q.needs_verify, true);
});

test('ETA: "do teen ghante" range keeps 3', () => {
  assert.equal(extractQuote([D('Hai ji, 400 rupaye GST alag, do teen ghante mein.')], REQ).eta_hours, 3);
});

// ---- last confirmed price wins
test('dealer corrects then confirms: last confirmed wins', () => {
  const q = extractQuote([
    D('Hai, 500 rupaye.'),
    A('500?'),
    D('Nahi, 550. GST alag. Do ghante.'),
  ], REQ);
  assert.equal(q.unit_price, 550);
});

test('agent echo affirmed by dealer counts as confirmation', () => {
  const q = extractQuote([D('Hai ji, rate 480 hai.'), A('480 GST ke saath?'), D('Haan ji. Ek ghante mein.')], REQ);
  assert.equal(q.unit_price, 480);
  assert.equal(q.gst_included, true);
  assert.equal(q.evidence.fields.unit_price.confidence, 0.95);
});

test('agent numbers the dealer does not affirm are never facts', () => {
  const q = extractQuote([A('Rate 300 hai kya?'), D('Stock mein hai. Do ghante.')], REQ);
  assert.equal(q.unit_price, null);
});

test('two unexplained prices drop confidence below the threshold', () => {
  const q = extractQuote([D('Hai, 400 rupaye.'), D('450 rupaye, GST alag. Do ghante.')], REQ);
  assert.equal(q.unit_price, 450);
  assert.ok(q.evidence.fields.unit_price.confidence < VERIFY_THRESHOLD);
  assert.equal(q.needs_verify, true);
});

// ---- other fields
test('brand substitution is picked up', () => {
  const q = extractQuote([D('SKF nahi hai, NBC 6205 2RS hai. 300 rupaye GST alag, do ghante.')], REQ);
  assert.equal(q.brand, 'NBC');
});

test('dealer quantity overrides the request', () => {
  const q = extractQuote([D('Hai, ek hi piece hai. 400 rupaye GST alag, do ghante.')], REQ);
  assert.equal(q.qty, 1);
});

test('brand not mentioned falls back to the request brand and is flagged', () => {
  const q = extractQuote([D('Haan hai. 400 rupaye, GST alag. Do ghante.')], REQ);
  assert.equal(q.brand, 'SKF');
  assert.ok(q.evidence.verify.some((v) => v.field === 'brand'));
});

test('no dealer speech -> null', () => {
  assert.equal(extractQuote([], REQ), null);
  assert.equal(extractQuote([A('Hello?')], REQ), null);
});

test('every verify entry carries its field confidence', () => {
  const q = extractQuote(buildScript('incomplete_no_eta', REQ).lines, REQ);
  for (const v of q.evidence.verify) assert.ok(v.confidence < VERIFY_THRESHOLD);
});

test('no brand requested and none named: brand is not flagged', () => {
  const q = extractQuote([D('Haan hai. 400 rupaye, GST alag. Do ghante.')], { part_no: 'LC1D18M7', qty: 1 });
  assert.equal(q.brand, null);
  assert.ok(!q.evidence.verify.some((v) => v.field === 'brand'));
});

// ---- external review: extractor cases, each after the standard question
const ASK = A('Stock hai? Rate kya hai, GST ke saath ya alag? Kitni der mein?');
const ask = (reply) => extractQuote([ASK, D(reply)], REQ, { now: NOW });

test('review: "650 ka ek" is a unit marker, not a price of 1', () => {
  const q = ask('Haan hai, 650 ka ek, GST alag');
  assert.equal(q.unit_price, 650);
  assert.equal(q.gst_included, false);
  assert.equal(ask('Haan hai, ek ka 650, GST alag').unit_price, 650);
  assert.equal(ask('Haan hai, 650 per piece, GST alag').unit_price, 650);
});

test('review: "rate 650, 18% GST extra" -> 650, GST excluded; 18 is never a price', () => {
  const q = ask('rate 650, 18% GST extra, delivery 4 baje tak');
  assert.equal(q.unit_price, 650);
  assert.equal(q.gst_included, false);
  assert.ok(q.eta_hours > 0);
});

test('review: "hai, 2 hi piece hai, 680 plus GST, 2 ghante"', () => {
  const q = ask('hai, 2 hi piece hai, 680 plus GST, 2 ghante');
  assert.equal(q.in_stock, true);
  assert.equal(q.qty, 2);
  assert.equal(q.unit_price, 680);
  assert.equal(q.eta_hours, 2);
});

test('review: "ek piece hai bas, 650" -> in stock, qty 1, partial "Only 1 of 2"', () => {
  const q = ask('ek piece hai bas, 650');
  assert.equal(q.in_stock, true);
  assert.equal(q.qty, 1);
  assert.equal(q.partial, true);
  assert.match(q.conditions, /Only 1 of 2/);
  assert.equal(ask('Haan hai, 650 ka ek, GST alag').partial, false, 'no partial flag when qty is not short');
});

test('review: "FAG ka hai SKF nahi" -> brand FAG, different brand', () => {
  const q = ask('FAG ka hai SKF nahi, 600 rupaye');
  assert.equal(q.brand, 'FAG');
  assert.equal(q.spec_match, false);
  assert.equal(q.spec_reason, 'Different brand');
  assert.equal(q.unit_price, 600);
});

test('review: a busy dealer is a callback, not a blank quote', () => {
  const q = ask('Bhai abhi busy hoon, baad mein call karo');
  assert.equal(q.status, 'callback');
  assert.equal(q.in_stock, null);
  assert.match(q.conditions, /Busy, call back/);
  assert.equal(ask('Haan hai, 650 ka ek, GST alag').status, 'quoted');
});

test('review: English "will deliver by 5 pm" sets the ETA', () => {
  const q = ask('Yes available, Rs 650 each excluding GST, will deliver by 5 pm');
  assert.equal(q.in_stock, true);
  assert.equal(q.unit_price, 650);
  assert.equal(q.gst_included, false);
  assert.equal(q.eta_hours, 6); // 11:00 -> 17:00 IST
});

test('review: earlier behaviour still holds', () => {
  assert.equal(ask('650... nahi, 700').unit_price, 700);
  const spec = ask('6205 open hai, 2RS nahi');
  assert.equal(spec.spec_match, false);
  assert.equal(spec.spec_reason, 'Different spec');
  assert.equal(ask('stock nahi hai').in_stock, false);
});
