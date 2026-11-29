import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { openDb } from '../src/db.js';
import { loadConfig, resolveMode } from '../src/config.js';

let server;
let base;
const db = openDb(':memory:');

before(async () => {
  const app = createApp({ db, config: loadConfig({}) });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

test('GET /api/health returns ok in demo mode with no env', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { status: 'ok', mode: 'demo', simulated: true, db: 'ok' });
});

test('GET / serves the main screen', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<title>Bhaav<\/title>/);
});

test('config defaults: no env means demo on port 3000', () => {
  assert.deepEqual(loadConfig({}), { port: 3000, mode: 'demo', requested: 'demo', missing: [] });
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
