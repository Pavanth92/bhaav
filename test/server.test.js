import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { openDb } from '../src/db.js';
import { loadConfig, resolveMode } from '../src/config.js';
import { DemoProvider } from '../src/calls/demo-provider.js';

let server;
let base;
const db = openDb(':memory:');

before(async () => {
  const provider = new DemoProvider({ timeScale: 0.001 });
  const app = createApp({ db, config: { ...loadConfig({}), retryDelayMs: 5 }, provider });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

test('GET /api/health returns ok in demo mode with no env', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok', mode: 'demo', simulated: true, db: 'ok', dealerConsoles: null });
});

test('GET / serves the main screen', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<title>Bhaav<\/title>/);
});

test('config defaults: no env means demo on port 3000', () => {
  assert.deepEqual(loadConfig({}), { port: 3000, mode: 'demo', requested: 'demo', missing: [], bolnaWebhookToken: null, buyerArea: 'Peenya, Bengaluru', callTimeoutMs: 90000, retryDelayMs: null });
});

test('MODE=live with missing keys falls back to demo and lists them', () => {
  const r = resolveMode({ MODE: 'live', BOLNA_API_KEY: 'x' });
  assert.equal(r.mode, 'demo');
  assert.deepEqual(r.missing, ['BOLNA_AGENT_ID', 'PUBLIC_BASE_URL', 'LLM_API_KEY']);
});

test('MODE=live with every key set is live', () => {
  const r = resolveMode({
    MODE: 'LIVE', BOLNA_API_KEY: 'a', BOLNA_AGENT_ID: 'b', PUBLIC_BASE_URL: 'https://x', LLM_API_KEY: 'c',
  });
  assert.equal(r.mode, 'live');
});

test('invalid PORT falls back to 3000', () => {
  assert.equal(loadConfig({ PORT: 'abc' }).port, 3000);
});

/** Read an SSE response until `done`, returning parsed events. */
async function readStream(url, timeoutMs = 3000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const res = await fetch(url, { signal: ctrl.signal });
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const events = [];
  let buf = '';
  const decoder = new TextDecoder();
  try {
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const type = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (type) events.push({ type, data: JSON.parse(data) });
        if (type === 'done') return events;
      }
    }
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
  return events;
}

test('POST /api/requests then SSE streams simulated calls to the end', async () => {
  const res = await fetch(`${base}/api/requests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw_text: 'SKF 6205 2RS chahiye, do piece, aaj hi', part_no: '6205-2RS', brand: 'SKF', qty: 2 }),
  });
  assert.equal(res.status, 201);
  const { id, stream, mode } = await res.json();
  assert.equal(mode, 'simulated');

  const events = await readStream(`${base}${stream}`);
  const calls = events.find((e) => e.type === 'calls').data.calls;
  assert.ok(calls.length >= 4 && calls.length <= 6);
  const ended = events.filter((e) => e.type === 'ended' && !e.data.retrying);
  assert.equal(ended.length, calls.length, 'one final result per dealer');
  const retries = events.filter((e) => e.type === 'retry');
  assert.equal(retries.length, events.filter((e) => e.type === 'ended' && e.data.retrying).length, 'every no-answer is retried once');
  assert.ok(events.every((e) => e.data.mode === 'simulated'));
  assert.ok(events.some((e) => e.type === 'transcript'));
  assert.equal(events.at(-1).type, 'done');
  const ranking = events.find((e) => e.type === 'ranking').data;
  assert.equal(ranking.ranked.length, ended.filter((e) => e.data.quote).length);
  assert.ok(ranking.topPick, 'demo always yields a top pick (in-stock dealer is always called)');
  assert.equal(ranking.topPick.in_stock, true);

  // Persisted
  const rows = db.prepare('SELECT status, mode, transcript FROM calls WHERE request_id = ?').all(id);
  assert.equal(rows.length, calls.length + retries.length);
  assert.ok(rows.every((r) => ['completed', 'no_answer'].includes(r.status) && r.mode === 'simulated'));
  assert.ok(db.prepare('SELECT COUNT(*) AS n FROM quotes q JOIN calls c ON c.id = q.call_id WHERE c.request_id = ?').get(id).n >= 1);

  // A late subscriber gets the full replay
  const replay = await readStream(`${base}${stream}`);
  assert.equal(replay.length, events.length);
});

test('POST /api/requests validates input', async () => {
  const post = (body) => fetch(`${base}/api/requests`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ raw_text: 'x', qty: 0 })).status, 400);
  assert.equal((await post({ raw_text: 'x', brand: 5 })).status, 400);
});

test('stream for unknown request is 404', async () => {
  assert.equal((await fetch(`${base}/api/requests/9999/stream`)).status, 404);
});

test('Bolna webhook is rejected in demo mode', async () => {
  const res = await fetch(`${base}/api/webhooks/bolna`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"id":"x","status":"ringing"}' });
  assert.equal(res.status, 404);
});

const postJson = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('POST /api/parse returns a draft request with the default area', async () => {
  const res = await postJson('/api/parse', { text: 'SKF 6205 2RS do piece aaj hi' });
  assert.equal(res.status, 200);
  const d = await res.json();
  assert.equal(d.part_no, '6205-2RS');
  assert.equal(d.qty, 2);
  assert.equal(d.area, 'Peenya, Bengaluru');
  assert.equal((await postJson('/api/parse', {})).status, 400);
});

test('approve by voice -> confirmation call -> order with WhatsApp link', async () => {
  const { id, stream } = await (await postJson('/api/requests', { raw_text: 'SKF 6205 2RS do piece', part_no: '6205-2RS', brand: 'SKF', qty: 2 })).json();
  await readStream(`${base}${stream}`); // wait for all quote calls + ranking
  const { request, ranking } = await (await fetch(`${base}/api/requests/${id}`)).json();
  assert.equal(request.id, id);
  const top = ranking.topPick;

  const bad = await postJson(`/api/requests/${id}/approve`, { utterance: 'kuch bhi' });
  assert.equal(bad.status, 422);
  assert.ok((await bad.json()).options.length > 0);

  const res = await postJson(`/api/requests/${id}/approve`, { utterance: 'pehle wale se le lo' });
  assert.equal(res.status, 201);
  const approved = await res.json();
  assert.equal(approved.dealerId, top.dealer_id);
  assert.equal(approved.how, 'top_pick');

  assert.equal((await postJson(`/api/requests/${id}/approve`, { dealer_id: top.dealer_id })).status, 409);

  // wait for the order event
  const events = await new Promise((resolve, reject) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => { ctrl.abort(); reject(new Error('timeout')); }, 3000);
    (async () => {
      const r = await fetch(`${base}${stream}`, { signal: ctrl.signal });
      let buf = '';
      const dec = new TextDecoder();
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        // Wait for the whole event block: a chunk can end in the middle of the data line.
        if (/event: order\ndata: .+\n\n/.test(buf)) { clearTimeout(timer); ctrl.abort(); return resolve(buf); }
      }
    })().catch(() => {});
  });
  const orderData = JSON.parse(/event: order\ndata: (.+)/.exec(events)[1]);
  assert.equal(orderData.order.status, 'confirmed');
  assert.match(orderData.waLink, /^https:\/\/wa\.me\/91000000000\d\?text=/);
  assert.match(orderData.poText, /SIMULATED DEMO ORDER/);

  const order = await (await fetch(`${base}/api/orders/${approved.orderId}`)).json();
  assert.equal(order.order.status, 'confirmed');
});

test('approve validates input', async () => {
  const { id } = await (await postJson('/api/requests', { raw_text: 'x' })).json();
  assert.equal((await postJson(`/api/requests/${id}/approve`, {})).status, 400);
  assert.equal((await postJson(`/api/requests/${id}/approve`, { dealer_id: 99 })).status, 400);
  assert.equal((await postJson('/api/requests/99999/approve', { dealer_id: 1 })).status, 404);
});
