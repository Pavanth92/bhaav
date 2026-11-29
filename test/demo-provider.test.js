import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DemoProvider, SCENARIOS, planCall, buildScript, splitBearingSpec } from '../src/calls/demo-provider.js';
import { CallProvider, CALL_EVENTS } from '../src/calls/provider.js';
import { mulberry32 } from '../src/util/rng.js';
import { DEALERS } from '../src/seed-data.js';

const REQUEST = { id: 1, raw_text: 'Line 2 ki motor ka bearing gaya, SKF 6205 2RS chahiye, do piece, aaj hi', part_no: '6205-2RS', brand: 'SKF', qty: 2 };
const dealers = DEALERS.map((d, i) => ({ id: i + 1, ...d }));

/** Run one simulated call to completion and collect its events. */
function runCall(scenario, { request = REQUEST, seed = 1 } = {}) {
  const p = new DemoProvider({ rng: mulberry32(seed), timeScale: 0.001, scenarioFor: () => scenario });
  const events = [];
  for (const type of CALL_EVENTS) p.on(type, (e) => events.push({ type, ...e }));
  return new Promise((resolve, reject) => {
    p.on('ended', () => setImmediate(() => resolve({ events, provider: p })));
    p.startCall(dealers[0], request).then((id) => events.push({ type: 'started', callId: id }), reject);
  });
}

test('DemoProvider implements the CallProvider interface', () => {
  const p = new DemoProvider();
  assert.ok(p instanceof CallProvider);
  assert.equal(p.mode, 'simulated');
  assert.equal(typeof p.startCall, 'function');
});

test('covers exactly the six required scenarios', () => {
  assert.deepEqual([...SCENARIOS].sort(), ['different_spec', 'in_stock', 'incomplete_no_eta', 'no_answer', 'out_of_stock', 'price_change']);
});

test('selectDealers picks 4-6 dealers with distinct scenarios and always an in-stock one', () => {
  const counts = new Set();
  for (let seed = 1; seed <= 50; seed++) {
    const p = new DemoProvider({ rng: mulberry32(seed) });
    const chosen = p.selectDealers(dealers);
    counts.add(chosen.length);
    assert.ok(chosen.length >= 4 && chosen.length <= 6, `got ${chosen.length}`);
    const scen = chosen.map((d) => p.scenarioFor(d));
    assert.equal(new Set(scen).size, scen.length, 'scenarios are distinct');
    assert.ok(scen.includes('in_stock'));
  }
  assert.deepEqual([...counts].sort(), [4, 5, 6], 'all of 4, 5 and 6 occur');
});

test('selectDealers never asks for more dealers than exist', () => {
  const p = new DemoProvider({ rng: () => 0.99 });
  assert.equal(p.selectDealers(dealers.slice(0, 2)).length, 2);
});

test('every call lasts 3-12 s and its steps are in order', () => {
  for (let seed = 1; seed <= 40; seed++) {
    for (const s of SCENARIOS) {
      const plan = planCall(s, REQUEST, { rng: mulberry32(seed) });
      assert.ok(plan.totalMs >= 3000 && plan.totalMs <= 12000, `${s}: ${plan.totalMs}`);
      const times = plan.steps.map((x) => x.atMs);
      assert.deepEqual(times, [...times].sort((a, b) => a - b), `${s} steps ordered`);
      assert.equal(plan.steps.at(-1).type, 'ended');
      assert.equal(plan.steps.at(-1).atMs, plan.totalMs);
    }
  }
});

test('no answer: rings, never answers, ends no_answer with no transcript or quote', async () => {
  const { events } = await runCall('no_answer');
  const types = events.map((e) => e.type);
  assert.ok(types.includes('ringing'));
  assert.ok(!types.includes('answered'));
  assert.ok(!types.includes('transcript'));
  const ended = events.find((e) => e.type === 'ended');
  assert.equal(ended.outcome, 'no_answer');
  assert.equal(ended.quote, null);
});

test('in stock: Hinglish transcript and a complete quote', async () => {
  const { events } = await runCall('in_stock');
  const lines = events.filter((e) => e.type === 'transcript');
  assert.ok(lines.length >= 4);
  assert.ok(lines.some((l) => l.speaker === 'agent') && lines.some((l) => l.speaker === 'dealer'));
  assert.match(lines[0].text, /SKF 6205-2RS chahiye, do piece/);
  const { quote, outcome } = events.find((e) => e.type === 'ended');
  assert.equal(outcome, 'completed');
  assert.equal(quote.source, 'simulated');
  assert.equal(quote.in_stock, true);
  assert.equal(quote.qty, 2);
  assert.equal(quote.spec_match, true);
  assert.equal(quote.needs_verify, false);
  for (const k of ['unit_price', 'gst_included', 'eta_hours']) assert.notEqual(quote[k], null, k);
});

test('out of stock: in_stock false with a restock ETA', () => {
  const { quote, lines } = buildScript('out_of_stock', REQUEST);
  assert.equal(quote.in_stock, false);
  assert.equal(quote.qty, 0);
  assert.equal(quote.eta_hours, 48);
  assert.ok(lines.some((l) => /khatam/.test(l.text)));
});

test('different spec: dealer says "6205 open hai, 2RS nahi" and spec_match is false', () => {
  const { quote, lines } = buildScript('different_spec', REQUEST);
  assert.ok(lines.some((l) => l.speaker === 'dealer' && l.text.includes('6205 open hai, 2RS nahi')));
  assert.equal(quote.spec_match, false);
  assert.equal(quote.needs_verify, true);
});

test('different spec falls back to generic wording for non-bearing parts', () => {
  const { lines, quote } = buildScript('different_spec', { ...REQUEST, part_no: 'LC1D09M7', brand: 'Schneider' });
  assert.ok(lines.some((l) => /exact model nahi/.test(l.text)));
  assert.equal(quote.spec_match, false);
});

test('price change mid-call: "650... nahi 700" and the quote keeps 700', () => {
  const { quote, lines } = buildScript('price_change', REQUEST);
  assert.ok(lines.some((l) => /650\.\.\. nahi nahi, 700/.test(l.text)));
  assert.equal(quote.unit_price, 700);
  assert.equal(quote.needs_verify, true);
});

test('incomplete quote: no ETA and flagged for verification', () => {
  const { quote } = buildScript('incomplete_no_eta', REQUEST);
  assert.equal(quote.in_stock, true);
  assert.equal(quote.eta_hours, null);
  assert.equal(quote.needs_verify, true);
});

test('events arrive in order ringing -> answered -> transcript... -> ended, all with the call id', async () => {
  const { events } = await runCall('price_change');
  const id = events.find((e) => e.type === 'started').callId;
  const callEvents = events.filter((e) => e.type !== 'started');
  assert.match(id, /^sim_/);
  assert.ok(callEvents.every((e) => e.callId === id && typeof e.at === 'string'));
  const order = callEvents.map((e) => e.type);
  assert.equal(order[0], 'ringing');
  assert.equal(order[1], 'answered');
  assert.equal(order.at(-1), 'ended');
  assert.equal(order.filter((t) => t === 'ended').length, 1);
});

test('close() cancels pending events', async () => {
  const p = new DemoProvider({ timeScale: 0.001, scenarioFor: () => 'in_stock' });
  let fired = 0;
  for (const type of CALL_EVENTS) p.on(type, () => fired++);
  await p.startCall(dealers[0], REQUEST);
  p.close();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(fired, 0);
});

test('splitBearingSpec', () => {
  assert.deepEqual(splitBearingSpec('6205-2RS'), { series: '6205', variant: '2RS' });
  assert.deepEqual(splitBearingSpec('6305 zz'), { series: '6305', variant: 'ZZ' });
  assert.equal(splitBearingSpec('TC 35x52x7'), null);
  assert.equal(splitBearingSpec(null), null);
});
