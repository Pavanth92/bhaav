// BolnaProvider against a fake fetch. Field names are the ones in Bolna's docs:
// https://www.bolna.ai/docs/api-reference/calls/make
// https://www.bolna.ai/docs/post-call/execution-payload
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BolnaProvider, toE164, transcriptLines } from '../src/calls/bolna-provider.js';

const dealer = { id: 7, name: 'Test Dealer', phone: '+91 98765 43210' };
const request = { id: 3, raw_text: 'SKF 6205 2RS do piece', part_no: '6205-2RS', brand: 'SKF', qty: 2 };

function fakeFetch(response, status = 200) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok: status < 400, status, json: async () => response };
  };
  fn.calls = calls;
  return fn;
}

test('startCall POSTs /call with documented fields and returns execution_id', async () => {
  const fetch = fakeFetch({ message: 'done', status: 'queued', execution_id: 'exec-1' });
  const p = new BolnaProvider({ apiKey: 'k', agentId: 'agent-1', fetch });
  const id = await p.startCall(dealer, request);
  assert.equal(id, 'exec-1');
  const [c] = fetch.calls;
  assert.equal(c.url, 'https://api.bolna.ai/call');
  assert.equal(c.init.method, 'POST');
  assert.equal(c.init.headers.Authorization, 'Bearer k');
  assert.equal(c.body.agent_id, 'agent-1');
  assert.equal(c.body.recipient_phone_number, '+919876543210');
  assert.equal(c.body.user_data.part_no, '6205-2RS');
  assert.equal(c.body.user_data.dealer_name, 'Test Dealer');
  assert.ok(!('from_phone_number' in c.body));
});

test('startCall surfaces API errors', async () => {
  const p = new BolnaProvider({ apiKey: 'k', agentId: 'a', fetch: fakeFetch({ error: 400, message: 'agent_id is required' }, 400) });
  await assert.rejects(p.startCall(dealer, request), /400.*agent_id is required/);
});

test('refuses to dial fictional demo numbers', async () => {
  const fetch = fakeFetch({ execution_id: 'x' });
  const p = new BolnaProvider({ apiKey: 'k', agentId: 'a', fetch });
  await assert.rejects(p.startCall({ ...dealer, phone: '+91 00000 00003' }, request), /fictional/);
  assert.equal(fetch.calls.length, 0);
});

test('webhooks map statuses to events, idempotently', () => {
  const p = new BolnaProvider({ apiKey: 'k', agentId: 'a', fetch: fakeFetch({}) });
  const seen = [];
  for (const t of ['ringing', 'answered', 'transcript', 'ended']) p.on(t, (e) => seen.push([t, e]));
  p.handleWebhook({ id: 'e1', status: 'queued' });
  p.handleWebhook({ id: 'e1', status: 'ringing' });
  p.handleWebhook({ id: 'e1', status: 'ringing' });
  p.handleWebhook({ id: 'e1', status: 'in-progress' });
  p.handleWebhook({ id: 'e1', status: 'completed', transcript: 'assistant: Namaste\nuser: Haan ji, hai' });
  p.handleWebhook({ id: 'e1', status: 'completed', transcript: 'duplicate' });
  assert.deepEqual(seen.map(([t]) => t), ['ringing', 'answered', 'transcript', 'transcript', 'ended']);
  assert.deepEqual(seen[2][1].speaker, 'agent');
  assert.deepEqual(seen[3][1].text, 'Haan ji, hai');
  assert.equal(seen[4][1].outcome, 'completed');
});

test('no-answer, busy and failed end the call', () => {
  const p = new BolnaProvider({ apiKey: 'k', agentId: 'a', fetch: fakeFetch({}) });
  const ended = [];
  p.on('ended', (e) => ended.push(e));
  p.handleWebhook({ id: 'a', status: 'no-answer' });
  p.handleWebhook({ id: 'b', status: 'busy' });
  p.handleWebhook({ id: 'c', status: 'failed', error_message: 'carrier error' });
  assert.deepEqual(ended.map((e) => e.outcome), ['no_answer', 'no_answer', 'failed']);
  assert.equal(ended[2].reason, 'carrier error');
});

test('unknown statuses and malformed payloads are ignored', () => {
  const p = new BolnaProvider({ apiKey: 'k', agentId: 'a', fetch: fakeFetch({}) });
  assert.equal(p.handleWebhook({ id: 'x', status: 'something-new' }).handled, false);
  assert.equal(p.handleWebhook({}).handled, false);
});

test('toE164 and transcriptLines', () => {
  assert.equal(toE164('+91 98765-43210'), '+919876543210');
  assert.throws(() => toE164('98765 43210'));
  assert.deepEqual(transcriptLines([{ role: 'user', content: 'hai' }]), [{ speaker: 'dealer', text: 'hai' }]);
  assert.deepEqual(transcriptLines(undefined), []);
});
