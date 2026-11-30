import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rank, landedPrice, isComplete } from '../src/core/rank.js';
import { extractQuote } from '../src/core/extractQuote.js';
import { buildScript, SCENARIOS } from '../src/calls/demo-provider.js';

const REQ = { part_no: '6205-2RS', brand: 'SKF', qty: 2 };

/** Quotes for every demo case that produces one, tagged with its scenario. */
const demoQuotes = () =>
  SCENARIOS.map((s) => ({ s, q: extractQuote(buildScript(s, REQ).lines, REQ) }))
    .filter((x) => x.q)
    .map(({ s, q }) => ({ scenario: s, ...q }));

test('all 6 demo cases rank: exact+in stock by ETA, then incomplete, then out of stock, then mismatch', () => {
  const { ranked, topPick } = rank(demoQuotes(), { requestedQty: 2 });
  assert.deepEqual(ranked.map((r) => r.scenario), ['in_stock', 'price_change', 'incomplete_no_eta', 'out_of_stock', 'different_spec']);
  assert.equal(topPick.scenario, 'in_stock');
  assert.deepEqual(ranked.map((r) => r.rank), [1, 2, 3, 4, 5]);
  // no_answer produces no quote, so it is not ranked at all
  assert.ok(!ranked.some((r) => r.scenario === 'no_answer'));
});

test('demo landed prices: 18% added only when GST is excluded', () => {
  const { ranked } = rank(demoQuotes(), { requestedQty: 2 });
  const by = Object.fromEntries(ranked.map((r) => [r.scenario, r.landed_price]));
  assert.equal(by.in_stock, 908.6);          // 385 × 2 × 1.18
  assert.equal(by.price_change, 1400);       // 700 × 2, GST included
  assert.equal(by.different_spec, 480);      // 240 × 2, GST included
  assert.equal(by.incomplete_no_eta, 967.6); // 410 × 2 × 1.18
  assert.equal(by.out_of_stock, null);
});

test('without the in-stock dealer, the price-change dealer wins', () => {
  const { topPick } = rank(demoQuotes().filter((q) => q.scenario !== 'in_stock'), { requestedQty: 2 });
  assert.equal(topPick.scenario, 'price_change');
});

test('an incomplete quote is never first, even with the best spec and stock', () => {
  const quotes = demoQuotes().filter((q) => ['incomplete_no_eta', 'different_spec', 'out_of_stock'].includes(q.scenario));
  const { ranked, topPick } = rank(quotes, { requestedQty: 2 });
  assert.equal(ranked[0].scenario, 'different_spec');
  assert.equal(topPick.scenario, 'different_spec');
  assert.equal(ranked[1].scenario, 'incomplete_no_eta');
});

test('if nothing is complete there is no top pick', () => {
  const quotes = demoQuotes().filter((q) => ['incomplete_no_eta', 'out_of_stock'].includes(q.scenario));
  const { ranked, topPick } = rank(quotes, { requestedQty: 2 });
  assert.equal(topPick, null);
  assert.equal(ranked.length, 2);
});

const base = { in_stock: true, qty: 2, unit_price: 100, gst_included: true, eta_hours: 2, spec_match: true, confidence: 0.9 };

test('exact spec beats in stock', () => {
  const { ranked } = rank([
    { id: 'alt', ...base, spec_match: false, eta_hours: 0.5, unit_price: 10 },
    { id: 'exact', ...base },
  ]);
  assert.equal(ranked[0].id, 'exact');
});

test('in stock beats ETA; full quantity beats partial', () => {
  const { ranked } = rank([
    { id: 'none', ...base, in_stock: false, eta_hours: 0 },
    { id: 'partial', ...base, qty: 1, eta_hours: 1 },
    { id: 'full', ...base, eta_hours: 5 },
  ], { requestedQty: 2 });
  assert.deepEqual(ranked.map((r) => r.id), ['full', 'partial', 'none']);
});

test('ETA beats price; price breaks ETA ties on landed cost', () => {
  const { ranked } = rank([
    { id: 'slow-cheap', ...base, eta_hours: 5, unit_price: 50 },
    { id: 'fast-gst-excl', ...base, eta_hours: 1, unit_price: 90, gst_included: false }, // 212.4
    { id: 'fast-gst-incl', ...base, eta_hours: 1, unit_price: 100 },                     // 200
  ], { requestedQty: 2 });
  assert.deepEqual(ranked.map((r) => r.id), ['fast-gst-incl', 'fast-gst-excl', 'slow-cheap']);
});

test('landedPrice and isComplete', () => {
  assert.equal(landedPrice({ unit_price: 100, gst_included: false }, { qty: 3 }), 354);
  assert.equal(landedPrice({ unit_price: 100, gst_included: true }, { qty: 3 }), 300);
  assert.equal(landedPrice({ unit_price: 100, gst_included: null }, { qty: 1 }), 118);
  assert.equal(landedPrice({ unit_price: null }), null);
  assert.equal(isComplete(base), true);
  assert.equal(isComplete({ ...base, eta_hours: null }), false);
  assert.equal(isComplete({ ...base, in_stock: 1, gst_included: 0, spec_match: 1 }), true); // DB ints
});

test('empty input', () => {
  assert.deepEqual(rank([]), { ranked: [], topPick: null });
});

test('review: partial stock and a different brand rank below full exact matches, above out of stock', () => {
  const { ranked } = rank([
    { id: 'none', ...base, in_stock: false, qty: 0, unit_price: null, eta_hours: null },
    { id: 'brand', ...base, spec_match: false, spec_reason: 'Different brand', brand: 'FAG', eta_hours: 0.5 },
    { id: 'partial', ...base, qty: 1, partial: true, eta_hours: 0.5 },
    { id: 'full', ...base, eta_hours: 5 },
    { id: 'spec', ...base, spec_match: false, spec_reason: 'Different spec', eta_hours: 0.5 },
  ], { requestedQty: 2 });
  assert.deepEqual(ranked.map((r) => r.id), ['full', 'partial', 'brand', 'none', 'spec']);
  const why = Object.fromEntries(ranked.map((r) => [r.id, r.reason]));
  assert.deepEqual(why, { full: null, partial: 'Only 1 of 2', brand: 'Different brand', none: 'Out of stock', spec: 'Different spec' });
});

test('review: reasons also come from DB rows, where they live in evidence', () => {
  const { ranked } = rank([
    { id: 'brand', ...base, spec_match: false, evidence: { spec_reason: 'Different brand' } },
    { id: 'busy', in_stock: null, unit_price: null, evidence: { status: 'callback' } },
  ], { requestedQty: 2 });
  assert.deepEqual(ranked.map((r) => [r.id, r.reason]), [['brand', 'Different brand'], ['busy', 'Busy, call back']]);
});
