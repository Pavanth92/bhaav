import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { openDb } from '../src/db.js';
import { BolnaProvider } from '../src/calls/bolna-provider.js';

let server, base, db;
before(async () => {
  db = openDb(':memory:');
  const provider = new BolnaProvider({ apiKey: 'k', agentId: 'a', fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  const config = { mode: 'live', bolnaWebhookToken: 'secret' };
  const app = createApp({ db, config, provider });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

const post = (qs, body) =>
  fetch(`${base}/api/webhooks/bolna${qs}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('live webhook requires the token', async () => {
  assert.equal((await post('', { id: 'e', status: 'ringing' })).status, 401);
  assert.equal((await post('?token=wrong', { id: 'e', status: 'ringing' })).status, 401);
  assert.equal((await post('?token=secret', { id: 'e', status: 'ringing' })).status, 200);
});

test('live webhook rejects payloads without id/status', async () => {
  assert.equal((await post('?token=secret', { foo: 1 })).status, 400);
});

test('webhook updates the matching call row', async () => {
  const reqId = Number(db.prepare("INSERT INTO requests (raw_text) VALUES ('x')").run().lastInsertRowid);
  const callId = Number(db.prepare("INSERT INTO calls (request_id, dealer_id, mode, provider_call_id) VALUES (?, 1, 'live', 'exec-9')").run(reqId).lastInsertRowid);
  await post('?token=secret', { id: 'exec-9', status: 'ringing' });
  assert.equal(db.prepare('SELECT status FROM calls WHERE id = ?').get(callId).status, 'ringing');
  await post('?token=secret', { id: 'exec-9', status: 'busy' });
  assert.equal(db.prepare('SELECT status FROM calls WHERE id = ?').get(callId).status, 'no_answer');
});
