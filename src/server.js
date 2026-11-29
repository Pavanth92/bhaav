import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDb } from './db.js';
import { loadConfig } from './config.js';
import { createProvider } from './calls/index.js';
import { BolnaProvider } from './calls/bolna-provider.js';
import { CallHub } from './calls/hub.js';
import { parseRequest } from './core/parseRequest.js';
import { matchDealer } from './core/matchDealer.js';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(here, '..', 'public');

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

const optStr = (v, max = 200) => (v == null || v === '' ? null : typeof v === 'string' && v.length <= max ? v.trim() : undefined);

export function createApp({ db, config, provider = createProvider(config), hub = new CallHub({ db, provider }) }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    let dbOk = false;
    try {
      dbOk = db.prepare('SELECT 1 AS ok').get().ok === 1;
    } catch {
      dbOk = false;
    }
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? 'ok' : 'degraded',
      mode: config.mode,
      simulated: provider.mode === 'simulated',
      db: dbOk ? 'ok' : 'error',
    });
  });

  // What the buyer said -> a draft request for the card. Nothing is stored yet.
  app.post('/api/parse', (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 1000) return res.status(400).json({ error: 'text is required (max 1000 chars)' });
    res.json(parseRequest(text, { defaultArea: config.buyerArea }));
  });

  app.get('/api/requests/:id', (req, res) => {
    const id = Number(req.params.id);
    const request = Number.isInteger(id) ? db.prepare('SELECT * FROM requests WHERE id = ?').get(id) : null;
    if (!request) return res.status(404).json({ error: 'no such request' });
    const order = db.prepare("SELECT id FROM orders WHERE request_id = ? AND status != 'cancelled' ORDER BY id DESC").get(id);
    res.json({ request, ranking: hub.ranking(id), order: order ? hub.orderDetails(order.id) : null, mode: provider.mode });
  });

  // Buyer approves a dealer by tap ({ dealer_id }) or by voice ({ utterance: "Kalpavriksha se le lo" }).
  // Creates the order, places the confirmation call; the PO link arrives on the stream as 'order'.
  app.post('/api/requests/:id/approve', (req, res) => {
    const id = Number(req.params.id);
    const request = Number.isInteger(id) ? db.prepare('SELECT * FROM requests WHERE id = ?').get(id) : null;
    if (!request) return res.status(404).json({ error: 'no such request' });

    const { ranked, topPick } = hub.ranking(id);
    const candidates = ranked.map((q) => ({ id: q.dealer_id, name: q.dealer_name }));
    let dealerId = null;
    let how = 'tap';
    if (req.body?.dealer_id != null) {
      dealerId = Number(req.body.dealer_id);
      if (!candidates.some((c) => c.id === dealerId)) return res.status(400).json({ error: 'That dealer has no quote for this request' });
    } else if (typeof req.body?.utterance === 'string' && req.body.utterance.trim()) {
      const m = matchDealer(req.body.utterance, candidates, { topPickId: topPick?.dealer_id });
      if (!m) {
        return res.status(422).json({
          error: 'Could not tell which dealer you meant. Say the dealer name, e.g. "Kalpavriksha se le lo".',
          heard: req.body.utterance, options: candidates.map((c) => c.name),
        });
      }
      dealerId = m.dealerId;
      how = m.how;
    } else {
      return res.status(400).json({ error: 'Send dealer_id or utterance' });
    }

    const existing = db.prepare("SELECT id FROM orders WHERE request_id = ? AND status != 'cancelled'").get(id);
    if (existing) return res.status(409).json({ error: 'This request already has an order', orderId: existing.id });

    const quote = ranked.find((q) => q.dealer_id === dealerId);
    const orderId = Number(db.prepare('INSERT INTO orders (request_id, dealer_id) VALUES (?, ?)').run(id, dealerId).lastInsertRowid);
    hub.startConfirmation({ orderId, requestId: id, dealerId, quote }).catch((err) => console.error(`order ${orderId}: ${err.message}`));
    res.status(201).json({ orderId, dealerId, dealerName: quote.dealer_name, how, mode: provider.mode });
  });

  app.get('/api/orders/:id', (req, res) => {
    const details = hub.orderDetails(Number(req.params.id));
    if (!details) return res.status(404).json({ error: 'no such order' });
    res.json(details);
  });

  // Create a part request and start calling dealers. Parsing raw_text comes later;
  // for now structured fields may be passed alongside it.
  app.post('/api/requests', (req, res) => {
    const b = req.body ?? {};
    const raw = typeof b.raw_text === 'string' ? b.raw_text.trim() : '';
    if (!raw || raw.length > 1000) return res.status(400).json({ error: 'raw_text is required (max 1000 chars)' });
    const fields = { part_no: optStr(b.part_no), brand: optStr(b.brand), needed_by: optStr(b.needed_by), area: optStr(b.area) };
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined) return res.status(400).json({ error: `${k} must be a string` });
    }
    const qty = b.qty == null ? null : Number(b.qty);
    if (qty !== null && !(Number.isInteger(qty) && qty > 0)) return res.status(400).json({ error: 'qty must be a positive integer' });

    const id = Number(
      db.prepare('INSERT INTO requests (raw_text, part_no, brand, qty, needed_by, area) VALUES (?, ?, ?, ?, ?, ?)')
        .run(raw, fields.part_no, fields.brand, qty, fields.needed_by, fields.area).lastInsertRowid
    );
    hub.startRequest(id).catch((err) => console.error(`request ${id}: ${err.message}`));
    res.status(201).json({ id, mode: provider.mode, stream: `/api/requests/${id}/stream` });
  });

  // Server-Sent Events: replays history, then streams live call events for one request.
  app.get('/api/requests/:id/stream', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'bad request id' });
    if (!db.prepare('SELECT 1 FROM requests WHERE id = ?').get(id)) return res.status(404).json({ error: 'no such request' });

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');

    const lastSeen = Number(req.get('Last-Event-ID')) || 0;
    const send = (ev) => {
      if (ev.seq <= lastSeen) return;
      res.write(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev.data)}\n\n`);
    };
    const past = hub.history(id);
    if (past.length === 0) {
      // e.g. after a restart: no in-memory events, so describe what the DB knows.
      res.write(`event: snapshot\ndata: ${JSON.stringify({ requestId: id, mode: provider.mode, calls: hub.snapshot(id) })}\n\n`);
    }
    past.forEach(send);
    const unsubscribe = hub.subscribe(id, send);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // Bolna posts the execution payload here on each status change (live mode only).
  // Bolna documents no webhook signature, so we require our own token in the URL when one is set.
  // https://www.bolna.ai/docs/post-call/polling-call-status-webhooks
  app.post('/api/webhooks/bolna', (req, res) => {
    if (!(provider instanceof BolnaProvider)) {
      return res.status(404).json({ error: 'Bolna webhooks are only accepted in live mode' });
    }
    if (config.bolnaWebhookToken && !safeEqual(req.query.token ?? '', config.bolnaWebhookToken)) {
      return res.status(401).json({ error: 'bad token' });
    }
    if (!req.body || typeof req.body.id !== 'string' || typeof req.body.status !== 'string') {
      return res.status(400).json({ error: 'expected an execution payload with id and status' });
    }
    const result = provider.handleWebhook(req.body);
    res.status(200).json({ ok: true, handled: result.handled });
  });

  app.use(express.static(PUBLIC_DIR));
  return app;
}

// Start the server only when run directly (not when imported by tests).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const config = loadConfig();
  const db = openDb();
  const provider = createProvider(config);
  const app = createApp({ db, config, provider });
  const server = app.listen(config.port, () => {
    console.log(`Bhaav listening on http://localhost:${config.port} (mode: ${config.mode}, calls: ${provider.mode})`);
    if (config.requested === 'live' && config.missing.length) {
      console.log(`MODE=live requested but missing ${config.missing.join(', ')}; running DEMO (simulated).`);
    }
    if (config.mode === 'live' && !config.bolnaWebhookToken) {
      console.warn('BOLNA_WEBHOOK_TOKEN is not set: /api/webhooks/bolna accepts unauthenticated posts.');
    }
  });
  const shutdown = () => {
    provider.close();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
