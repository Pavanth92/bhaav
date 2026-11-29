// CallHub: fans a request out to dealers through a CallProvider, persists every call event,
// and republishes them per request for SSE subscribers.

import { dealerFromRow } from '../db.js';
import { extractQuote } from '../core/extractQuote.js';
import { rank } from '../core/rank.js';
import { purchaseOrderText, waLink } from '../core/po.js';

const STATUS_FOR_OUTCOME = { completed: 'completed', no_answer: 'no_answer', failed: 'failed' };
const b = (v) => (v === true ? 1 : v === false ? 0 : null);

export class CallHub {
  #db;
  #provider;
  #seq = 0;
  #log = new Map();     // requestId -> event[]
  #subs = new Map();    // requestId -> Set<fn>
  #open = new Map();    // requestId -> calls still running
  #byProviderId = new Map(); // providerCallId -> { requestId, callId, dealer }
  #sql;

  constructor({ db, provider }) {
    this.#db = db;
    this.#provider = provider;
    this.#sql = {
      request: db.prepare('SELECT * FROM requests WHERE id = ?'),
      dealers: db.prepare('SELECT * FROM dealers ORDER BY id'),
      insertCall: db.prepare("INSERT INTO calls (request_id, dealer_id, status, mode) VALUES (?, ?, 'queued', ?)"),
      setProviderId: db.prepare('UPDATE calls SET provider_call_id = ? WHERE id = ?'),
      byProviderId: db.prepare(
        `SELECT c.id AS call_id, c.request_id, d.* FROM calls c JOIN dealers d ON d.id = c.dealer_id
         WHERE c.provider_call_id = ?`
      ),
      setStatus: db.prepare('UPDATE calls SET status = ? WHERE id = ?'),
      answered: db.prepare("UPDATE calls SET status = 'in_progress', started_at = COALESCE(started_at, ?) WHERE id = ?"),
      transcript: db.prepare('SELECT transcript FROM calls WHERE id = ?'),
      setTranscript: db.prepare('UPDATE calls SET transcript = ? WHERE id = ?'),
      ended: db.prepare('UPDATE calls SET status = ?, ended_at = ? WHERE id = ?'),
      insertQuote: db.prepare(
        `INSERT INTO quotes (call_id, in_stock, qty, unit_price, gst_included, eta_hours, brand, spec_match,
                             conditions, confidence, needs_verify, evidence)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ),
      quotesForRequest: db.prepare(
        `SELECT q.*, c.dealer_id, d.name AS dealer_name FROM quotes q
         JOIN calls c ON c.id = q.call_id JOIN dealers d ON d.id = c.dealer_id
         WHERE c.request_id = ? ORDER BY q.id`
      ),
      dealer: db.prepare('SELECT * FROM dealers WHERE id = ?'),
      order: db.prepare('SELECT * FROM orders WHERE id = ?'),
      setOrderStatus: db.prepare('UPDATE orders SET status = ? WHERE id = ?'),
      callsForRequest: db.prepare(
        `SELECT c.id AS call_id, c.status, c.mode, d.id AS dealer_id, d.name AS dealer_name, d.area
         FROM calls c JOIN dealers d ON d.id = c.dealer_id WHERE c.request_id = ? ORDER BY c.id`
      ),
    };
    for (const type of ['ringing', 'answered', 'transcript', 'ended']) {
      provider.on(type, (ev) => this.#onProviderEvent(type, ev));
    }
  }

  get mode() {
    return this.#provider.mode;
  }

  /** Call the dealers for a request. Resolves once every call has been started (not finished). */
  async startRequest(requestId) {
    const request = this.#sql.request.get(requestId);
    if (!request) throw new Error(`No request ${requestId}`);
    const dealers = this.#provider.selectDealers(this.#sql.dealers.all().map(dealerFromRow));
    const mode = this.#provider.mode;

    const calls = dealers.map((dealer) => ({
      dealer,
      callId: Number(this.#sql.insertCall.run(requestId, dealer.id, mode).lastInsertRowid),
    }));
    this.#open.set(requestId, calls.length);
    this.#publish(requestId, 'calls', {
      calls: calls.map(({ callId, dealer }) => ({ callId, ...this.#dealerInfo(dealer), status: 'queued' })),
    });
    if (calls.length === 0) this.#publish(requestId, 'done', {});

    await Promise.all(
      calls.map(async ({ callId, dealer }) => {
        try {
          const providerCallId = await this.#provider.startCall(dealer, request);
          this.#sql.setProviderId.run(providerCallId, callId);
          this.#byProviderId.set(providerCallId, { requestId, callId, dealer });
        } catch (err) {
          this.#finish({ requestId, callId, dealer }, { outcome: 'failed', reason: err.message, at: new Date().toISOString() });
        }
      })
    );
  }

  /** Place the confirmation call for an approved order. Resolves once the call has started. */
  async startConfirmation({ orderId, requestId, dealerId, quote }) {
    const request = this.#sql.request.get(requestId);
    const dealer = dealerFromRow(this.#sql.dealer.get(dealerId));
    const callId = Number(this.#sql.insertCall.run(requestId, dealerId, this.#provider.mode).lastInsertRowid);
    const ctx = { requestId, callId, dealer, purpose: 'confirm', orderId, quote };
    this.#publish(requestId, 'confirming', { callId, orderId, ...this.#dealerInfo(dealer), purpose: 'confirm' });
    try {
      const providerCallId = await this.#provider.startCall(dealer, { ...request, purpose: 'confirm', quote });
      this.#sql.setProviderId.run(providerCallId, callId);
      this.#byProviderId.set(providerCallId, ctx);
    } catch (err) {
      this.#finish(ctx, { outcome: 'failed', reason: err.message, at: new Date().toISOString() });
    }
  }

  /** Order + PO text + WhatsApp link. */
  orderDetails(orderId) {
    const order = this.#sql.order.get(orderId);
    if (!order) return null;
    const request = this.#sql.request.get(order.request_id);
    const dealer = dealerFromRow(this.#sql.dealer.get(order.dealer_id));
    const quote = this.ranking(order.request_id).ranked.find((q) => q.dealer_id === order.dealer_id) ?? {};
    const poText = purchaseOrderText({ orderId, request, dealer, quote, simulated: this.#provider.mode === 'simulated' });
    return { order, dealer: this.#dealerInfo(dealer), poText, waLink: waLink(dealer.phone, poText) };
  }

  /** Current call rows for a request (used when there's no in-memory history, e.g. after restart). */
  snapshot(requestId) {
    return this.#sql.callsForRequest.all(requestId);
  }

  history(requestId) {
    return this.#log.get(requestId) ?? [];
  }

  subscribe(requestId, fn) {
    if (!this.#subs.has(requestId)) this.#subs.set(requestId, new Set());
    this.#subs.get(requestId).add(fn);
    return () => this.#subs.get(requestId)?.delete(fn);
  }

  #dealerInfo(dealer) {
    return { dealerId: dealer.id, dealerName: dealer.name, area: dealer.area };
  }

  #lookup(providerCallId) {
    const hit = this.#byProviderId.get(providerCallId);
    if (hit) return hit;
    const row = this.#sql.byProviderId.get(providerCallId);
    if (!row) return null;
    const { call_id, request_id, ...dealerRow } = row;
    const ctx = { requestId: request_id, callId: call_id, dealer: dealerFromRow(dealerRow) };
    this.#byProviderId.set(providerCallId, ctx);
    return ctx;
  }

  #onProviderEvent(type, ev) {
    const ctx = this.#lookup(ev.callId);
    if (!ctx) return; // event for a call we don't know about
    const { requestId, callId, dealer } = ctx;
    const base = { callId, ...this.#dealerInfo(dealer), at: ev.at, purpose: ctx.purpose ?? 'quote' };

    if (type === 'ringing') {
      this.#sql.setStatus.run('ringing', callId);
      this.#publish(requestId, 'ringing', base);
    } else if (type === 'answered') {
      this.#sql.answered.run(ev.at, callId);
      this.#publish(requestId, 'answered', base);
    } else if (type === 'transcript') {
      const lines = JSON.parse(this.#sql.transcript.get(callId)?.transcript || '[]');
      lines.push({ speaker: ev.speaker, text: ev.text, at: ev.at });
      this.#sql.setTranscript.run(JSON.stringify(lines), callId);
      this.#publish(requestId, 'transcript', { ...base, speaker: ev.speaker, text: ev.text });
    } else if (type === 'ended') {
      this.#finish(ctx, ev);
    }
  }

  #finish(ctx, ev) {
    const { requestId, callId, dealer } = ctx;
    const status = STATUS_FOR_OUTCOME[ev.outcome] ?? 'failed';
    this.#sql.ended.run(status, ev.at, callId);

    if (ctx.purpose === 'confirm') {
      // Order is confirmed only if the dealer picked up and agreed; the PO link is offered either way.
      if (ev.outcome === 'completed') this.#sql.setOrderStatus.run('confirmed', ctx.orderId);
      this.#publish(requestId, 'ended', {
        callId, ...this.#dealerInfo(dealer), at: ev.at, outcome: ev.outcome, reason: ev.reason ?? null, quote: null, purpose: 'confirm',
      });
      this.#publish(requestId, 'order', { ...this.orderDetails(ctx.orderId), confirmCall: ev.outcome });
      return;
    }
    let quoteId = null;
    // Providers may hand over a structured quote; otherwise read it out of the transcript.
    let q = ev.quote ?? null;
    if (!q && ev.outcome === 'completed') {
      const lines = JSON.parse(this.#sql.transcript.get(callId)?.transcript || '[]');
      q = extractQuote(lines, this.#sql.request.get(requestId) ?? {}, { now: new Date(ev.at ?? Date.now()) });
    }
    if (q) {
      quoteId = Number(
        this.#sql.insertQuote.run(
          callId, b(q.in_stock), q.qty ?? null, q.unit_price ?? null, b(q.gst_included), q.eta_hours ?? null,
          q.brand ?? null, b(q.spec_match), q.conditions ?? null, q.confidence ?? null, q.needs_verify ? 1 : 0,
          q.evidence ? JSON.stringify(q.evidence) : null
        ).lastInsertRowid
      );
    }
    this.#publish(requestId, 'ended', {
      callId, ...this.#dealerInfo(dealer), at: ev.at, outcome: ev.outcome, reason: ev.reason ?? null,
      quote: q ? { id: quoteId, ...q } : null, purpose: 'quote',
    });
    const left = (this.#open.get(requestId) ?? 1) - 1;
    this.#open.set(requestId, left);
    if (left === 0) {
      this.#publish(requestId, 'ranking', this.ranking(requestId));
      this.#publish(requestId, 'done', {});
    }
  }

  /** Ranked quotes for a request (DB-backed, so it also works after a restart). */
  ranking(requestId) {
    const request = this.#sql.request.get(requestId);
    const quotes = this.#sql.quotesForRequest.all(requestId).map((r) => ({
      ...r,
      in_stock: r.in_stock == null ? null : r.in_stock === 1,
      gst_included: r.gst_included == null ? null : r.gst_included === 1,
      spec_match: r.spec_match == null ? null : r.spec_match === 1,
      needs_verify: r.needs_verify === 1,
      evidence: r.evidence ? JSON.parse(r.evidence) : null,
    }));
    return rank(quotes, { requestedQty: request?.qty ?? undefined });
  }

  #publish(requestId, type, data) {
    const event = { seq: ++this.#seq, type, data: { requestId, mode: this.#provider.mode, ...data } };
    if (!this.#log.has(requestId)) this.#log.set(requestId, []);
    this.#log.get(requestId).push(event);
    for (const fn of this.#subs.get(requestId) ?? []) fn(event);
  }
}
