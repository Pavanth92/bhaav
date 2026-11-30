import express from 'express';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDb } from './db.js';
import { loadConfig } from './config.js';
import { createProvider, DemoProvider } from './calls/index.js';
import { BolnaProvider } from './calls/bolna-provider.js';
import { BrowserDealerProvider } from './calls/browser-dealer-provider.js';
import { CallHub } from './calls/hub.js';
import { parseRequest } from './core/parseRequest.js';
import { matchDealer } from './core/matchDealer.js';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(here, '..', 'public');

// ---------------------------------------------------------------- validation helpers

class BadRequest extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

// Control characters other than tab/newline never belong in user text.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

/** Positive 32-bit integer id from a path param or body field, else throws 400. */
function idParam(value, name) {
  const s = String(value ?? '');
  if (!/^\d{1,10}$/.test(s)) throw new BadRequest(`${name} must be a positive integer`);
  const n = Number(s);
  if (n < 1 || n > 2147483647) throw new BadRequest(`${name} must be a positive integer`);
  return n;
}

/** Optional trimmed string up to `max` chars; null when absent/empty. */
function optText(body, key, max) {
  const v = body[key];
  if (v == null || v === '') return null;
  if (typeof v !== 'string') throw new BadRequest(`${key} must be a string`);
  const t = v.trim();
  if (t.length > max) throw new BadRequest(`${key} must be at most ${max} characters`);
  if (CONTROL.test(t)) throw new BadRequest(`${key} contains invalid characters`);
  return t || null;
}

function reqText(body, key, max) {
  const t = optText(body, key, max);
  if (!t) throw new BadRequest(`${key} is required`);
  return t;
}

/** JSON object body (not array / not missing). */
function objBody(req) {
  const b = req.body;
  if (b === undefined) return {};
  if (b === null || typeof b !== 'object' || Array.isArray(b)) throw new BadRequest('Body must be a JSON object');
  return b;
}

/** Wrap a handler so thrown BadRequest/async errors reach the error middleware. */
const h = (fn) => (req, res, next) => {
  try {
    const r = fn(req, res, next);
    if (r && typeof r.catch === 'function') r.catch(next);
  } catch (err) {
    next(err);
  }
};

// ---------------------------------------------------------------- app

export function createApp({
  db,
  config,
  provider = createProvider(config),
  fallback = provider.mode === 'live' ? new DemoProvider() : null,
  hub = new CallHub({
    db, provider, fallback,
    callTimeoutMs: config.callTimeoutMs ?? 90000,
    retryDelayMs: config.retryDelayMs ?? (provider.mode === 'simulated' ? 4000 : 20000),
  }),
}) {
  const app = express();
  app.disable('x-powered-by');

  const requestOr404 = (rawId) => {
    const id = idParam(rawId, 'request id');
    const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(id);
    if (!request) throw new BadRequest('No such request', 404);
    return request;
  };

  // Bolna posts the execution payload here on each status change (live mode only). It has its own
  // larger body limit; Bolna documents no webhook signature, so we require our own token when set.
  // https://www.bolna.ai/docs/post-call/polling-call-status-webhooks
  app.post('/api/webhooks/bolna', express.json({ limit: '1mb' }), h((req, res) => {
    if (!(provider instanceof BolnaProvider)) throw new BadRequest('Bolna webhooks are only accepted in live mode', 404);
    if (config.bolnaWebhookToken && !safeEqual(req.query.token ?? '', config.bolnaWebhookToken)) {
      throw new BadRequest('bad token', 401);
    }
    const body = objBody(req);
    if (typeof body.id !== 'string' || !body.id || body.id.length > 100 || typeof body.status !== 'string' || body.status.length > 50) {
      throw new BadRequest('expected an execution payload with id and status');
    }
    const result = provider.handleWebhook(body);
    res.status(200).json({ ok: true, handled: result.handled });
  }));

  app.use('/api', express.json({ limit: '32kb' }));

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
      dealerConsoles: provider instanceof BrowserDealerProvider ? provider.onlineDealers().length : null,
    });
  });

  // What the buyer said -> a draft request for the card. Nothing is stored yet.
  app.post('/api/parse', h((req, res) => {
    const text = reqText(objBody(req), 'text', 1000);
    res.json(parseRequest(text, { defaultArea: config.buyerArea }));
  }));

  // Create a part request and start calling dealers.
  app.post('/api/requests', h((req, res) => {
    const b = objBody(req);
    const raw = reqText(b, 'raw_text', 1000);
    const partNo = optText(b, 'part_no', 64);
    const brand = optText(b, 'brand', 64);
    const area = optText(b, 'area', 200);
    const neededBy = optText(b, 'needed_by', 40);
    if (neededBy && Number.isNaN(Date.parse(neededBy))) throw new BadRequest('needed_by must be an ISO 8601 date-time');
    let qty = null;
    if (b.qty != null && b.qty !== '') {
      qty = Number(b.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 100000) throw new BadRequest('qty must be a whole number from 1 to 100000');
    }

    const id = Number(
      db.prepare('INSERT INTO requests (raw_text, part_no, brand, qty, needed_by, area) VALUES (?, ?, ?, ?, ?, ?)')
        .run(raw, partNo, brand, qty, neededBy, area).lastInsertRowid
    );
    hub.startRequest(id).catch((err) => console.error(`request ${id}: ${err.message}`));
    res.status(201).json({ id, mode: provider.mode, stream: `/api/requests/${id}/stream` });
  }));

  app.get('/api/requests/:id', h((req, res) => {
    const request = requestOr404(req.params.id);
    const order = db.prepare("SELECT id FROM orders WHERE request_id = ? AND status != 'cancelled' ORDER BY id DESC").get(request.id);
    res.json({ request, ranking: hub.ranking(request.id), order: order ? hub.orderDetails(order.id) : null, mode: provider.mode });
  }));

  // "Ask again": call one dealer back about what's missing or uncertain.
  app.post('/api/requests/:id/dealers/:dealerId/ask-again', h((req, res) => {
    const dealerId = idParam(req.params.dealerId, 'dealer id');
    const request = requestOr404(req.params.id);
    try {
      const r = hub.askAgain(request.id, dealerId);
      res.status(202).json(r);
    } catch (err) {
      throw err.status ? new BadRequest(err.message, err.status) : err;
    }
  }));

  // Buyer approves a dealer by tap ({ dealer_id }) or by voice ({ utterance: "Kalpavriksha se le lo" }).
  // Creates the order, places the confirmation call; the PO link arrives on the stream as 'order'.
  app.post('/api/requests/:id/approve', h((req, res) => {
    const request = requestOr404(req.params.id);
    const b = objBody(req);
    const { ranked, topPick } = hub.ranking(request.id);
    const candidates = ranked.map((q) => ({ id: q.dealer_id, name: q.dealer_name }));

    let dealerId;
    let how = 'tap';
    if (b.dealer_id != null) {
      dealerId = idParam(b.dealer_id, 'dealer_id');
      if (!candidates.some((c) => c.id === dealerId)) throw new BadRequest('That dealer has no quote for this request');
    } else {
      const utterance = reqText(b, 'utterance', 300);
      const m = matchDealer(utterance, candidates, { topPickId: topPick?.dealer_id });
      if (!m) {
        throw new BadRequest('Could not tell which dealer you meant. Say the dealer name, e.g. "Kalpavriksha se le lo".', 422, {
          heard: utterance, options: candidates.map((c) => c.name),
        });
      }
      dealerId = m.dealerId;
      how = m.how;
    }

    const quote = ranked.find((q) => q.dealer_id === dealerId);
    if (quote.in_stock !== true || quote.unit_price == null) {
      throw new BadRequest('That dealer has not quoted a price for stock they have. Ask again first.', 409);
    }
    const existing = db.prepare("SELECT id FROM orders WHERE request_id = ? AND status != 'cancelled'").get(request.id);
    if (existing) throw new BadRequest('This request already has an order', 409, { orderId: existing.id });

    const orderId = Number(db.prepare('INSERT INTO orders (request_id, dealer_id) VALUES (?, ?)').run(request.id, dealerId).lastInsertRowid);
    hub.startConfirmation({ orderId, requestId: request.id, dealerId, quote }).catch((err) => console.error(`order ${orderId}: ${err.message}`));
    res.status(201).json({ orderId, dealerId, dealerName: quote.dealer_name, how, mode: provider.mode });
  }));

  app.get('/api/orders/:id', h((req, res) => {
    const details = hub.orderDetails(idParam(req.params.id, 'order id'));
    if (!details) throw new BadRequest('No such order', 404);
    res.json(details);
  }));

  // Server-Sent Events: replays history, then streams live call events for one request.
  app.get('/api/requests/:id/stream', h((req, res) => {
    const id = requestOr404(req.params.id).id;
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
      res.write(`event: snapshot\ndata: ${JSON.stringify({ requestId: id, mode: provider.mode, calls: hub.snapshot(id), ranking: hub.ranking(id) })}\n\n`);
    }
    past.forEach(send);
    const unsubscribe = hub.subscribe(id, send);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  }));

  // ---------------------------------------------------------------- dealer consoles (demo mode)
  const consoleProvider = () => {
    if (!(provider instanceof BrowserDealerProvider)) throw new BadRequest('Dealer consoles are off in this mode', 404);
    return provider;
  };
  const dealerOr404 = (raw) => {
    const id = idParam(raw, 'dealer id');
    const dealer = db.prepare('SELECT id, name, area, language FROM dealers WHERE id = ?').get(id);
    if (!dealer) throw new BadRequest('No such dealer', 404);
    return dealer;
  };
  const consoleCallId = (raw) => {
    if (!/^dc_[0-9a-f-]{36}$/.test(String(raw))) throw new BadRequest('call id is not valid');
    return String(raw);
  };

  app.get('/api/dealers', (_req, res) => {
    const online = new Set(provider instanceof BrowserDealerProvider ? provider.onlineDealers() : []);
    const dealers = db.prepare('SELECT id, name, area, specialties FROM dealers ORDER BY id').all()
      .map((d) => ({ ...d, specialties: JSON.parse(d.specialties || '[]'), online: online.has(d.id) }));
    res.json({ dealers, consoles: provider instanceof BrowserDealerProvider });
  });

  // A dealer console's live connection: being connected is what makes the dealer "online".
  app.get('/api/dealer/:dealerId/stream', h((req, res) => {
    const p = consoleProvider();
    const dealer = dealerOr404(req.params.dealerId);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    send('hello', { dealer });
    const detach = p.attachConsole(dealer.id, send);
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => {
      clearInterval(heartbeat);
      detach();
    });
  }));

  for (const action of ['answer', 'decline', 'hangup', 'reply']) {
    app.post(`/api/dealer/:dealerId/calls/:callId/${action}`, h((req, res) => {
      const p = consoleProvider();
      const dealer = dealerOr404(req.params.dealerId);
      const callId = consoleCallId(req.params.callId);
      const text = action === 'reply' ? optText(objBody(req), 'text', 500) ?? '' : null;
      try {
        if (action === 'reply') p.reply(dealer.id, callId, text);
        else p[action](dealer.id, callId);
      } catch (err) {
        throw err.status ? new BadRequest(err.message, err.status) : err;
      }
      res.json({ ok: true });
    }));
  }

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof BadRequest) return res.status(err.status).json({ error: err.message, ...err.extra });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Body must be valid JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Body is too large' });
    if (err.type === 'encoding.unsupported' || err.type === 'charset.unsupported') return res.status(415).json({ error: 'Unsupported body encoding' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server' });
  });

  app.use(express.static(PUBLIC_DIR));
  app.locals.hub = hub;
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
    app.locals.hub.close();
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
