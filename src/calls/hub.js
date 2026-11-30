// CallHub: fans a request out to dealers through a CallProvider, persists every call event,
// and republishes them per request for SSE subscribers.
//
// Resilience
//   - No answer on the first quote call -> one automatic retry after retryDelayMs.
//   - Every call has a hard timeout (callTimeoutMs, default 90 s); late events are ignored.
//   - If the primary (live) provider can't start a call, that call goes through the fallback
//     (demo) provider instead, and a 'fallback' event tells the UI to show a banner.
//   - "Ask again": a follow-up call about missing / low-confidence fields, merged into the quote.

import { dealerFromRow } from '../db.js';
import { extractQuote, mergeQuotes, VERIFY_THRESHOLD } from '../core/extractQuote.js';
import { rank, isComplete } from '../core/rank.js';
import { purchaseOrderText, waLink } from '../core/po.js';

const STATUS_FOR_OUTCOME = { completed: 'completed', no_answer: 'no_answer', failed: 'failed' };
const b = (v) => (v === true ? 1 : v === false ? 0 : null);
const nowIso = () => new Date().toISOString();
const httpError = (status, message) => Object.assign(new Error(message), { status });

export class CallHub {
  #primary;
  #fallback;
  #callTimeoutMs;
  #retryDelayMs;
  #seq = 0;
  #log = new Map();       // requestId -> event[]
  #subs = new Map();      // requestId -> Set<fn>
  #open = new Map();      // requestId -> first-round quote calls not yet final
  #byProviderId = new Map(); // providerCallId -> ctx
  #byCallId = new Map();  // db call id -> ctx
  #fellBack = new Set();  // requestIds that already announced a fallback
  #timers = new Set();
  #sql;

  /**
   * @param {object} o
   * @param {import('node:sqlite').DatabaseSync} o.db
   * @param {import('./provider.js').CallProvider} o.provider   primary provider
   * @param {import('./provider.js').CallProvider} [o.fallback] used when the primary fails to start a call
   * @param {number} [o.callTimeoutMs=90000]
   * @param {number} [o.retryDelayMs=20000]
   */
  constructor({ db, provider, fallback = null, callTimeoutMs = 90000, retryDelayMs = 20000 }) {
    this.#primary = provider;
    this.#fallback = fallback;
    this.#callTimeoutMs = callTimeoutMs;
    this.#retryDelayMs = retryDelayMs;
    this.#sql = {
      request: db.prepare('SELECT * FROM requests WHERE id = ?'),
      dealers: db.prepare('SELECT * FROM dealers ORDER BY id'),
      dealer: db.prepare('SELECT * FROM dealers WHERE id = ?'),
      insertCall: db.prepare("INSERT INTO calls (request_id, dealer_id, status, mode, purpose, attempt) VALUES (?, ?, 'queued', ?, ?, ?)"),
      setMode: db.prepare('UPDATE calls SET mode = ? WHERE id = ?'),
      setProviderId: db.prepare('UPDATE calls SET provider_call_id = ? WHERE id = ?'),
      byProviderId: db.prepare(
        `SELECT c.id AS call_id, c.request_id, c.purpose, c.attempt, c.mode, d.* FROM calls c JOIN dealers d ON d.id = c.dealer_id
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
      // Latest quote per dealer for a request (a follow-up supersedes the first quote).
      latestQuotes: db.prepare(
        `SELECT q.*, c.dealer_id, d.name AS dealer_name, c.mode FROM quotes q
         JOIN calls c ON c.id = q.call_id JOIN dealers d ON d.id = c.dealer_id
         WHERE q.id IN (
           SELECT MAX(q2.id) FROM quotes q2 JOIN calls c2 ON c2.id = q2.call_id
           WHERE c2.request_id = ? GROUP BY c2.dealer_id)
         ORDER BY q.id`
      ),
      latestCallForDealer: db.prepare(
        "SELECT * FROM calls WHERE request_id = ? AND dealer_id = ? AND purpose != 'confirm' ORDER BY id DESC LIMIT 1"
      ),
      order: db.prepare('SELECT * FROM orders WHERE id = ?'),
      openOrder: db.prepare("SELECT id FROM orders WHERE request_id = ? AND status != 'cancelled'"),
      setOrderStatus: db.prepare('UPDATE orders SET status = ? WHERE id = ?'),
      callsForRequest: db.prepare(
        `SELECT c.id AS call_id, c.status, c.mode, c.purpose, c.attempt, d.id AS dealer_id, d.name AS dealer_name, d.area
         FROM calls c JOIN dealers d ON d.id = c.dealer_id WHERE c.request_id = ? ORDER BY c.id`
      ),
    };
    for (const p of [provider, fallback].filter(Boolean)) {
      for (const type of ['ringing', 'answered', 'transcript', 'ended']) {
        p.on(type, (ev) => this.#onProviderEvent(type, ev));
      }
    }
  }

  get mode() {
    return this.#primary.mode;
  }

  close() {
    for (const t of this.#timers) clearTimeout(t);
    this.#timers.clear();
    for (const ctx of this.#byCallId.values()) clearTimeout(ctx.timer);
  }

  // ------------------------------------------------------------------ public API

  /** Call the dealers for a request. Resolves once every call has been started (not finished). */
  async startRequest(requestId) {
    const request = this.#sql.request.get(requestId);
    if (!request) throw new Error(`No request ${requestId}`);
    const dealers = this.#primary.selectDealers(this.#sql.dealers.all().map(dealerFromRow));

    const ctxs = dealers.map((dealer) => this.#newCall({ requestId, dealer, purpose: 'quote', attempt: 1 }));
    this.#open.set(requestId, ctxs.length);
    this.#publish(requestId, 'calls', {
      calls: ctxs.map((c) => ({ callId: c.callId, ...this.#dealerInfo(c.dealer), status: 'queued', mode: c.mode })),
    });
    if (ctxs.length === 0) this.#publish(requestId, 'done', {});
    await Promise.all(ctxs.map((c) => this.#dial(c, request)));
  }

  /**
   * "Ask again": call a dealer back about what's missing or uncertain in their quote.
   * A dealer with no quote yet (no answer / failed / timed out) simply gets a fresh quote call.
   * @returns {{ callId:number, purpose:'followup'|'quote', fields:string[] }}
   */
  askAgain(requestId, dealerId) {
    const request = this.#sql.request.get(requestId);
    if (!request) throw httpError(404, 'No such request');
    if (this.#sql.openOrder.get(requestId)) throw httpError(409, 'This request already has an order');
    const last = this.#sql.latestCallForDealer.get(requestId, dealerId);
    if (!last) throw httpError(400, 'That dealer was not called for this request');
    if (['queued', 'ringing', 'in_progress'].includes(last.status) || this.#retryPending(requestId, dealerId)) {
      throw httpError(409, 'A call to this dealer is already in progress');
    }
    const dealer = dealerFromRow(this.#sql.dealer.get(dealerId));
    const prev = this.#latestQuote(requestId, dealerId);

    let purpose = 'quote';
    let fields = [];
    if (prev) {
      purpose = 'followup';
      const flagged = (prev.evidence?.verify ?? []).filter((v) => v.confidence < VERIFY_THRESHOLD).map((v) => v.field);
      const missing = prev.in_stock === true ? ['unit_price', 'gst_included', 'eta_hours'].filter((k) => prev[k] == null) : [];
      fields = [...new Set([...flagged, ...missing])];
      if (prev.in_stock !== true && !fields.includes('in_stock')) fields.unshift('in_stock');
    }
    const ctx = this.#newCall({ requestId, dealer, purpose, attempt: (last.attempt ?? 1) + 1, prevQuote: prev, askAgain: true });
    this.#publish(requestId, 'asking_again', { callId: ctx.callId, ...this.#dealerInfo(dealer), purpose, fields, mode: ctx.mode });
    this.#dial(ctx, { ...request, purpose, followup: { fields, prev } });
    return { callId: ctx.callId, purpose, fields };
  }

  /** Place the confirmation call for an approved order. Resolves once the call has started. */
  async startConfirmation({ orderId, requestId, dealerId, quote }) {
    const request = this.#sql.request.get(requestId);
    const dealer = dealerFromRow(this.#sql.dealer.get(dealerId));
    const ctx = this.#newCall({ requestId, dealer, purpose: 'confirm', attempt: 1, orderId, quote });
    this.#publish(requestId, 'confirming', { callId: ctx.callId, orderId, ...this.#dealerInfo(dealer), purpose: 'confirm', mode: ctx.mode });
    await this.#dial(ctx, { ...request, purpose: 'confirm', quote });
  }

  /** Ranked latest quotes for a request (DB-backed, so it also works after a restart). */
  ranking(requestId) {
    const request = this.#sql.request.get(requestId);
    const quotes = this.#sql.latestQuotes.all(requestId).map((r) => this.#quoteFromRow(r));
    return rank(quotes, { requestedQty: request?.qty ?? undefined });
  }

  /** Order + PO text + WhatsApp link. */
  orderDetails(orderId) {
    const order = this.#sql.order.get(orderId);
    if (!order) return null;
    const request = this.#sql.request.get(order.request_id);
    const dealer = dealerFromRow(this.#sql.dealer.get(order.dealer_id));
    const quote = this.ranking(order.request_id).ranked.find((q) => q.dealer_id === order.dealer_id) ?? {};
    // A demo app (fictional dealers) always marks the PO simulated, even if a console dealer answered.
    const simulated = this.#primary.mode === 'simulated' || quote.mode === 'simulated';
    const poText = purchaseOrderText({ orderId, request, dealer, quote, simulated });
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

  // ------------------------------------------------------------------ calls

  #newCall({ requestId, dealer, purpose, attempt, ...extra }) {
    const mode = this.#primary.mode;
    const callId = Number(this.#sql.insertCall.run(requestId, dealer.id, mode, purpose, attempt).lastInsertRowid);
    const ctx = { requestId, callId, dealer, purpose, attempt, mode, provider: this.#primary, providerCallId: null, ended: false, timer: null, ...extra };
    this.#byCallId.set(callId, ctx);
    return ctx;
  }

  #retryPending(requestId, dealerId) {
    return [...this.#byCallId.values()].some((c) => c.requestId === requestId && c.dealer.id === dealerId && c.retryScheduled);
  }

  async #dial(ctx, request) {
    try {
      ctx.providerCallId = await this.#primary.startCall(ctx.dealer, request);
    } catch (err) {
      if (!this.#fallback) {
        this.#finish(ctx, { outcome: 'failed', reason: err.message, at: nowIso() });
        return;
      }
      // Live provider failed: run this call simulated and tell the UI.
      ctx.provider = this.#fallback;
      ctx.mode = this.#fallback.mode;
      this.#sql.setMode.run(ctx.mode, ctx.callId);
      if (!this.#fellBack.has(ctx.requestId)) {
        this.#fellBack.add(ctx.requestId);
        this.#publish(ctx.requestId, 'fallback', { reason: err.message, mode: ctx.mode });
      }
      try {
        ctx.providerCallId = await this.#fallback.startCall(ctx.dealer, request);
      } catch (err2) {
        this.#finish(ctx, { outcome: 'failed', reason: err2.message, at: nowIso() });
        return;
      }
    }
    if (ctx.ended) return;
    // Some providers mix modes per call (dealer console = live, everyone else simulated).
    const callMode = ctx.provider.callMode?.(ctx.providerCallId);
    if (callMode && callMode !== ctx.mode) {
      ctx.mode = callMode;
      this.#sql.setMode.run(callMode, ctx.callId);
    }
    this.#sql.setProviderId.run(ctx.providerCallId, ctx.callId);
    this.#byProviderId.set(ctx.providerCallId, ctx);
    ctx.timer = setTimeout(() => this.#timeout(ctx), this.#callTimeoutMs);
    ctx.timer.unref?.();
  }

  #timeout(ctx) {
    if (ctx.ended) return;
    ctx.provider.cancel?.(ctx.providerCallId);
    this.#finish(ctx, { outcome: 'failed', reason: `No result after ${Math.round(this.#callTimeoutMs / 1000)} s`, at: nowIso() });
  }

  #dealerInfo(dealer) {
    return { dealerId: dealer.id, dealerName: dealer.name, area: dealer.area };
  }

  #lookup(providerCallId) {
    const hit = this.#byProviderId.get(providerCallId);
    if (hit) return hit;
    const row = this.#sql.byProviderId.get(providerCallId);
    if (!row) return null;
    const { call_id, request_id, purpose, attempt, mode, ...dealerRow } = row;
    const ctx = {
      requestId: request_id, callId: call_id, dealer: dealerFromRow(dealerRow), purpose, attempt, mode,
      provider: this.#primary, providerCallId, ended: false, timer: null,
    };
    this.#byProviderId.set(providerCallId, ctx);
    this.#byCallId.set(call_id, ctx);
    return ctx;
  }

  #onProviderEvent(type, ev) {
    const ctx = this.#lookup(ev.callId);
    if (!ctx || ctx.ended) return; // unknown call, or already finished / timed out
    const { requestId, callId, dealer } = ctx;
    const base = { callId, ...this.#dealerInfo(dealer), at: ev.at, purpose: ctx.purpose, mode: ctx.mode };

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
    if (ctx.ended) return;
    ctx.ended = true;
    clearTimeout(ctx.timer);
    const { requestId, callId, dealer } = ctx;
    const status = STATUS_FOR_OUTCOME[ev.outcome] ?? 'failed';
    this.#sql.ended.run(status, ev.at, callId);
    const base = { callId, ...this.#dealerInfo(dealer), at: ev.at, outcome: ev.outcome, reason: ev.reason ?? null, purpose: ctx.purpose, mode: ctx.mode, attempt: ctx.attempt };

    if (ctx.purpose === 'confirm') {
      // The order is confirmed only if the dealer picked up and agreed; the PO link is offered either way.
      if (ev.outcome === 'completed') this.#sql.setOrderStatus.run('confirmed', ctx.orderId);
      this.#publish(requestId, 'ended', { ...base, quote: null });
      this.#publish(requestId, 'order', { ...this.orderDetails(ctx.orderId), confirmCall: ev.outcome });
      return;
    }

    // First quote call not answered: try once more.
    if (ctx.purpose === 'quote' && ctx.attempt === 1 && !ctx.askAgain && ev.outcome === 'no_answer') {
      const inSeconds = Math.round(this.#retryDelayMs / 1000);
      ctx.retryScheduled = true;
      this.#publish(requestId, 'ended', { ...base, quote: null, retrying: true, retryInSeconds: inSeconds });
      const t = setTimeout(() => {
        this.#timers.delete(t);
        ctx.retryScheduled = false;
        const request = this.#sql.request.get(requestId);
        const retry = this.#newCall({ requestId, dealer, purpose: 'quote', attempt: 2 });
        this.#publish(requestId, 'retry', { callId: retry.callId, previousCallId: callId, ...this.#dealerInfo(dealer), attempt: 2, mode: retry.mode });
        this.#dial(retry, request);
      }, this.#retryDelayMs);
      t.unref?.();
      this.#timers.add(t);
      return;
    }

    // Read the quote out of the transcript (unless the provider handed one over).
    const request = this.#sql.request.get(requestId) ?? {};
    let q = ev.quote ?? null;
    if (!q && ev.outcome === 'completed') {
      const lines = JSON.parse(this.#sql.transcript.get(callId)?.transcript || '[]');
      q = extractQuote(lines, request, { now: new Date(ev.at ?? Date.now()) });
    }
    if (ctx.purpose === 'followup' && ctx.prevQuote && q) q = mergeQuotes(ctx.prevQuote, q, request);

    let quoteId = null;
    if (q) {
      quoteId = Number(
        this.#sql.insertQuote.run(
          callId, b(q.in_stock), q.qty ?? null, q.unit_price ?? null, b(q.gst_included), q.eta_hours ?? null,
          q.brand ?? null, b(q.spec_match), q.conditions ?? null, q.confidence ?? null, q.needs_verify ? 1 : 0,
          q.evidence ? JSON.stringify(q.evidence) : null
        ).lastInsertRowid
      );
    }
    // A follow-up that failed keeps showing the earlier quote.
    const shown = q ? { id: quoteId, ...q } : ctx.prevQuote ?? null;
    this.#publish(requestId, 'ended', { ...base, quote: shown ? { ...shown, complete: isComplete(shown) } : null });

    if (ctx.askAgain) {
      this.#publish(requestId, 'ranking', this.ranking(requestId));
      return;
    }
    const left = (this.#open.get(requestId) ?? 1) - 1;
    this.#open.set(requestId, left);
    if (left === 0) {
      this.#publish(requestId, 'ranking', this.ranking(requestId));
      this.#publish(requestId, 'done', {});
    }
  }

  #latestQuote(requestId, dealerId) {
    const row = this.#sql.latestQuotes.all(requestId).find((r) => r.dealer_id === dealerId);
    return row ? this.#quoteFromRow(row) : null;
  }

  #quoteFromRow(r) {
    const ev = r.evidence ? JSON.parse(r.evidence) : null;
    return {
      ...r,
      status: ev?.status ?? 'quoted',
      partial: ev?.partial ?? false,
      spec_reason: ev?.spec_reason ?? null,
      in_stock: r.in_stock == null ? null : r.in_stock === 1,
      gst_included: r.gst_included == null ? null : r.gst_included === 1,
      spec_match: r.spec_match == null ? null : r.spec_match === 1,
      needs_verify: r.needs_verify === 1,
      evidence: ev,
    };
  }

  #publish(requestId, type, data) {
    const event = { seq: ++this.#seq, type, data: { requestId, mode: this.#primary.mode, ...data } };
    if (!this.#log.has(requestId)) this.#log.set(requestId, []);
    this.#log.get(requestId).push(event);
    for (const fn of this.#subs.get(requestId) ?? []) fn(event);
  }
}
