import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { CallHub } from '../src/calls/hub.js';
import { CallProvider } from '../src/calls/provider.js';
import { DemoProvider } from '../src/calls/demo-provider.js';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { mulberry32 } from '../src/util/rng.js';

const REQ = ['SKF 6205 2RS do piece', '6205-2RS', 'SKF', 2];

function setup({ provider, fallback = null, callTimeoutMs = 2000, retryDelayMs = 5 }) {
  const db = openDb(':memory:');
  const hub = new CallHub({ db, provider, fallback, callTimeoutMs, retryDelayMs });
  const requestId = Number(db.prepare('INSERT INTO requests (raw_text, part_no, brand, qty) VALUES (?, ?, ?, ?)').run(...REQ).lastInsertRowid);
  const events = [];
  hub.subscribe(requestId, (e) => events.push(e));
  const waitFor = (pred, ms = 2000) =>
    new Promise((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => {
        const hit = events.find(pred);
        if (hit) return resolve(hit);
        if (Date.now() - t0 > ms) return reject(new Error('timed out waiting for event'));
        setTimeout(tick, 5);
      };
      tick();
    });
  return { db, hub, requestId, events, waitFor };
}

/** Provider that never reports anything (a hung call). */
class SilentProvider extends CallProvider {
  cancelled = [];
  get mode() { return 'simulated'; }
  selectDealers(d) { return d.slice(0, 2); }
  async startCall() { return `silent_${Math.random()}`; }
  cancel(id) { this.cancelled.push(id); }
}

/** "Live" provider whose API is down. */
class BrokenLiveProvider extends CallProvider {
  get mode() { return 'live'; }
  selectDealers(d) { return d.slice(0, 3); }
  async startCall() { throw new Error('Bolna POST /call failed (503): upstream unavailable'); }
}

// ---------------------------------------------------------------- retry once after no answer
test('no answer is retried exactly once, then reported', async () => {
  const provider = new DemoProvider({ timeScale: 0.001, scenarioFor: () => 'no_answer', rng: mulberry32(3) });
  const { hub, requestId, events, waitFor, db } = setup({ provider });
  provider.selectDealers = (d) => d.slice(0, 1);
  await hub.startRequest(requestId);
  await waitFor((e) => e.type === 'done');
  const types = events.map((e) => e.type);
  assert.equal(types.filter((t) => t === 'retry').length, 1);
  const ends = events.filter((e) => e.type === 'ended');
  assert.deepEqual(ends.map((e) => [e.data.outcome, Boolean(e.data.retrying), e.data.attempt]), [['no_answer', true, 1], ['no_answer', false, 2]]);
  const rows = db.prepare('SELECT attempt, status FROM calls ORDER BY id').all();
  assert.deepEqual(rows.map((r) => [r.attempt, r.status]), [[1, 'no_answer'], [2, 'no_answer']]);
  provider.close();
  hub.close();
});

test('a dealer who answers the retry gets a quote', async () => {
  let n = 0;
  const provider = new DemoProvider({ timeScale: 0.001, scenarioFor: () => (n++ === 0 ? 'no_answer' : 'in_stock') });
  provider.selectDealers = (d) => d.slice(0, 1);
  const { hub, requestId, waitFor } = setup({ provider });
  await hub.startRequest(requestId);
  const ranking = await waitFor((e) => e.type === 'ranking');
  assert.equal(ranking.data.topPick.unit_price, 385);
  provider.close();
  hub.close();
});

// ---------------------------------------------------------------- timeout
test('a call with no result is ended as failed after the timeout, and cancelled', async () => {
  const provider = new SilentProvider();
  const { hub, requestId, events, waitFor, db } = setup({ provider, callTimeoutMs: 30 });
  await hub.startRequest(requestId);
  await waitFor((e) => e.type === 'done');
  const ends = events.filter((e) => e.type === 'ended');
  assert.equal(ends.length, 2);
  for (const e of ends) {
    assert.equal(e.data.outcome, 'failed');
    assert.match(e.data.reason, /No result after/);
  }
  assert.equal(provider.cancelled.length, 2);
  assert.ok(db.prepare('SELECT status FROM calls').all().every((r) => r.status === 'failed'));
  hub.close();
});

test('events arriving after a timeout are ignored', async () => {
  const provider = new SilentProvider();
  let lastId;
  provider.startCall = async () => (lastId = 'late-1');
  provider.selectDealers = (d) => d.slice(0, 1);
  const { hub, requestId, events, waitFor } = setup({ provider, callTimeoutMs: 20 });
  await hub.startRequest(requestId);
  await waitFor((e) => e.type === 'done');
  const before = events.length;
  provider.emit('ended', { callId: lastId, at: new Date().toISOString(), outcome: 'completed', quote: null });
  provider.emit('transcript', { callId: lastId, at: new Date().toISOString(), speaker: 'dealer', text: 'hai' });
  assert.equal(events.length, before);
  hub.close();
});

// ---------------------------------------------------------------- provider failure -> demo
test('when the live provider fails, calls fall back to demo and a banner event is sent once', async () => {
  const fallback = new DemoProvider({ timeScale: 0.001, scenarioFor: () => 'in_stock' });
  const { hub, requestId, events, waitFor, db } = setup({ provider: new BrokenLiveProvider(), fallback });
  await hub.startRequest(requestId);
  await waitFor((e) => e.type === 'done');
  const fb = events.filter((e) => e.type === 'fallback');
  assert.equal(fb.length, 1);
  assert.match(fb[0].data.reason, /503/);
  assert.equal(fb[0].data.mode, 'simulated');
  assert.ok(events.filter((e) => e.type === 'ended').every((e) => e.data.mode === 'simulated' && e.data.outcome === 'completed'));
  assert.ok(db.prepare('SELECT mode FROM calls').all().every((r) => r.mode === 'simulated'));
  fallback.close();
  hub.close();
});

test('without a fallback, a failing provider marks calls failed', async () => {
  const { hub, requestId, events, waitFor } = setup({ provider: new BrokenLiveProvider() });
  await hub.startRequest(requestId);
  await waitFor((e) => e.type === 'done');
  assert.ok(events.filter((e) => e.type === 'ended').every((e) => e.data.outcome === 'failed'));
  hub.close();
});

// ---------------------------------------------------------------- ask again
test('"Ask again" fills a missing ETA and clears the verify flag', async () => {
  const provider = new DemoProvider({ timeScale: 0.001, scenarioFor: () => 'incomplete_no_eta' });
  provider.selectDealers = (d) => d.slice(0, 1);
  const { hub, requestId, events, waitFor } = setup({ provider });
  await hub.startRequest(requestId);
  const first = await waitFor((e) => e.type === 'ranking');
  const q1 = first.data.ranked[0];
  assert.equal(q1.eta_hours, null);
  assert.equal(q1.needs_verify, true);
  assert.equal(first.data.topPick, null, 'incomplete quote is never the top pick');

  const r = hub.askAgain(requestId, q1.dealer_id);
  assert.equal(r.purpose, 'followup');
  assert.ok(r.fields.includes('eta_hours'));
  await waitFor((e) => e.type === 'ranking' && e !== first);
  const second = events.filter((e) => e.type === 'ranking').at(-1).data;
  const q2 = second.ranked[0];
  assert.equal(second.ranked.length, 1, 'latest quote replaces the earlier one');
  assert.equal(q2.eta_hours, 3);
  assert.equal(q2.unit_price, 410, 'earlier price kept');
  assert.equal(q2.needs_verify, false);
  assert.equal(second.topPick.dealer_id, q1.dealer_id);
  provider.close();
  hub.close();
});

test('"Ask again" on a dealer who never answered places a fresh quote call', async () => {
  let n = 0;
  const provider = new DemoProvider({ timeScale: 0.001, scenarioFor: () => (n++ < 2 ? 'no_answer' : 'in_stock') });
  provider.selectDealers = (d) => d.slice(0, 1);
  const { hub, requestId, waitFor, events } = setup({ provider });
  await hub.startRequest(requestId);
  await waitFor((e) => e.type === 'done');
  const dealerId = events.find((e) => e.type === 'calls').data.calls[0].dealerId;
  const r = hub.askAgain(requestId, dealerId);
  assert.equal(r.purpose, 'quote');
  const ranking = await waitFor((e) => e.type === 'ranking' && e.data.ranked.length === 1);
  assert.equal(ranking.data.topPick.dealer_id, dealerId);
  provider.close();
  hub.close();
});

test('"Ask again" refuses while a call is in progress or after an order', async () => {
  const provider = new SilentProvider();
  provider.selectDealers = (d) => d.slice(0, 1);
  const { hub, requestId, db } = setup({ provider, callTimeoutMs: 10000 });
  await hub.startRequest(requestId);
  assert.throws(() => hub.askAgain(requestId, 1), (e) => e.status === 409);
  assert.throws(() => hub.askAgain(requestId, 6), (e) => e.status === 400);
  db.prepare('INSERT INTO orders (request_id, dealer_id) VALUES (?, 1)').run(requestId);
  assert.throws(() => hub.askAgain(requestId, 1), (e) => e.status === 409 && /order/.test(e.message));
  hub.close();
});

// ---------------------------------------------------------------- API validation
let server;
let base;
before(async () => {
  const db = openDb(':memory:');
  const provider = new DemoProvider({ timeScale: 0.001 });
  const app = createApp({ db, config: { ...loadConfig({}), retryDelayMs: 5 }, provider });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

const send = (method, path, body, headers = { 'Content-Type': 'application/json' }) =>
  fetch(`${base}${path}`, { method, headers, body: typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body) });

const cases = [
  ['malformed JSON', 'POST', '/api/parse', '{"text":', 400, /valid JSON/],
  ['JSON array body', 'POST', '/api/parse', [1, 2], 400, /JSON object/],
  ['missing text', 'POST', '/api/parse', {}, 400, /text is required/],
  ['non-string text', 'POST', '/api/parse', { text: 5 }, 400, /must be a string/],
  ['too-long text', 'POST', '/api/parse', { text: 'x'.repeat(1001) }, 400, /at most 1000/],
  ['control characters', 'POST', '/api/parse', { text: 'bearing\u0000' }, 400, /invalid characters/],
  ['oversized body', 'POST', '/api/parse', { text: 'x'.repeat(40000) }, 413, /too large/],
  ['bad needed_by', 'POST', '/api/requests', { raw_text: 'x', needed_by: 'kal' }, 400, /ISO 8601/],
  ['fractional qty', 'POST', '/api/requests', { raw_text: 'x', qty: 1.5 }, 400, /whole number/],
  ['huge qty', 'POST', '/api/requests', { raw_text: 'x', qty: 10_000_000 }, 400, /whole number/],
  ['long part_no', 'POST', '/api/requests', { raw_text: 'x', part_no: 'p'.repeat(65) }, 400, /at most 64/],
  ['non-numeric request id', 'GET', '/api/requests/abc', undefined, 400, /positive integer/],
  ['zero request id', 'GET', '/api/requests/0', undefined, 400, /positive integer/],
  ['huge request id', 'GET', '/api/requests/99999999999', undefined, 400, /positive integer/],
  ['unknown request', 'GET', '/api/requests/999', undefined, 404, /No such request/],
  ['bad stream id', 'GET', '/api/requests/-1/stream', undefined, 400, /positive integer/],
  ['bad order id', 'GET', '/api/orders/x', undefined, 400, /positive integer/],
  ['unknown order', 'GET', '/api/orders/999', undefined, 404, /No such order/],
  ['bad dealer id for ask-again', 'POST', '/api/requests/1/dealers/abc/ask-again', {}, 400, /dealer id/],
  ['unknown API route', 'GET', '/api/nope', undefined, 404, /Not found/],
  ['webhook in demo mode', 'POST', '/api/webhooks/bolna', { id: 'x', status: 'ringing' }, 404, /live mode/],
];

for (const [name, method, path, body, status, msg] of cases) {
  test(`API validation: ${name} -> ${status}`, async () => {
    const res = await send(method, path, body);
    assert.equal(res.status, status);
    const json = await res.json();
    assert.match(json.error, msg);
  });
}

test('API validation: approve needs dealer_id or utterance, and a real quote', async () => {
  const { id } = await (await send('POST', '/api/requests', { raw_text: 'x' })).json();
  assert.equal((await send('POST', `/api/requests/${id}/approve`, {})).status, 400);
  assert.equal((await send('POST', `/api/requests/${id}/approve`, { dealer_id: 'abc' })).status, 400);
  assert.equal((await send('POST', `/api/requests/${id}/approve`, { utterance: 'x'.repeat(301) })).status, 400);
});

test('API validation: non-JSON content type is treated as an empty body', async () => {
  const res = await send('POST', '/api/parse', 'text=hello', { 'Content-Type': 'application/x-www-form-urlencoded' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /text is required/);
});

test('"Ask again" on an out-of-stock dealer keeps them out of stock', async () => {
  const provider = new DemoProvider({ timeScale: 0.001, scenarioFor: () => 'out_of_stock' });
  provider.selectDealers = (d) => d.slice(0, 1);
  const { hub, requestId, events, waitFor } = setup({ provider });
  await hub.startRequest(requestId);
  const first = await waitFor((e) => e.type === 'ranking');
  hub.askAgain(requestId, first.data.ranked[0].dealer_id);
  await waitFor((e) => e.type === 'ranking' && e !== first);
  const q = events.filter((e) => e.type === 'ranking').at(-1).data.ranked[0];
  assert.equal(q.in_stock, false);
  assert.equal(q.needs_verify, false);
  provider.close();
  hub.close();
});
