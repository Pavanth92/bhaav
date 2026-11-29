// BolnaProvider: real outbound dealer calls through Bolna (https://www.bolna.ai).
//
// Everything below is taken from Bolna's official docs (read 2026-11-29):
//   Auth:          https://www.bolna.ai/docs/api-reference/authentication
//   Make a call:   https://www.bolna.ai/docs/api-reference/calls/make
//   Per-call vars: https://www.bolna.ai/docs/prompting/using-context
//   Webhooks:      https://www.bolna.ai/docs/post-call/polling-call-status-webhooks
//   Payload shape: https://www.bolna.ai/docs/post-call/execution-payload
//   Status values: https://www.bolna.ai/docs/api-reference/executions/get_execution
//   Extractions:   https://www.bolna.ai/docs/prompting/extraction-output
//
// Agent setup (done once in the Bolna dashboard, not by this code):
//   - The agent prompt can use these per-call variables, which we send in user_data:
//       {dealer_name} {part_no} {brand} {qty} {needed_by} {area} {request_text} {request_id}
//       {purpose} {confirmed_unit_price} {confirmed_gst_included} {confirmed_eta_hours}
//   - Set the agent's webhook_url to  <PUBLIC_BASE_URL>/api/webhooks/bolna?token=<BOLNA_WEBHOOK_TOKEN>
//     (Extractions tab in the dashboard, or agent_config.webhook_url via PATCH /v2/agent/{agent_id}).

import { CallProvider, nowIso } from './provider.js';

export const BOLNA_BASE_URL = 'https://api.bolna.ai';

// Fictional demo dealers use +91 00000 0000X. Never dial them for real.
const FICTIONAL_PHONE = /^\+91000000000\d$/;

/** "+91 98765 43210" -> "+919876543210". Throws if the result isn't E.164. */
export function toE164(phone) {
  const s = String(phone ?? '').replace(/[\s\-().]/g, '');
  if (!/^\+[1-9]\d{7,14}$/.test(s)) throw new Error(`Not an E.164 phone number: ${phone}`);
  return s;
}

// Bolna execution status -> what we emit. Values from the get_execution docs.
const RINGING = new Set(['ringing']);
const ANSWERED = new Set(['in-progress']);
const COMPLETED = new Set(['completed']);
const NO_ANSWER = new Set(['no-answer', 'busy']);
const FAILED = new Set(['failed', 'error', 'canceled', 'stopped', 'balance-low']);
const PENDING = new Set(['scheduled', 'queued', 'rescheduled', 'initiated']);
// TODO(bolna): the docs list 'call-disconnected' but don't say whether a 'completed' event
// always follows it. We treat it as non-terminal and wait for 'completed'.
// https://www.bolna.ai/docs/api-reference/executions/get_execution
const NON_TERMINAL_UNCLEAR = new Set(['call-disconnected']);

export class BolnaProvider extends CallProvider {
  #apiKey;
  #agentId;
  #fromPhoneNumber;
  #baseUrl;
  #fetch;
  #state = new Map(); // execution_id -> { ringing, answered, ended }

  constructor({ apiKey, agentId, fromPhoneNumber, baseUrl = BOLNA_BASE_URL, fetch: fetchImpl = globalThis.fetch } = {}) {
    super();
    if (!apiKey) throw new Error('BolnaProvider needs apiKey (BOLNA_API_KEY)');
    if (!agentId) throw new Error('BolnaProvider needs agentId (BOLNA_AGENT_ID)');
    this.#apiKey = apiKey;
    this.#agentId = agentId;
    this.#fromPhoneNumber = fromPhoneNumber || null;
    this.#baseUrl = baseUrl.replace(/\/$/, '');
    this.#fetch = fetchImpl;
  }

  get mode() {
    return 'live';
  }

  async startCall(dealer, request) {
    const to = toE164(dealer.phone);
    if (FICTIONAL_PHONE.test(to)) {
      throw new Error(`Refusing to dial fictional demo number ${dealer.phone} in live mode`);
    }

    // Body fields per https://www.bolna.ai/docs/api-reference/calls/make
    const body = {
      agent_id: this.#agentId,
      recipient_phone_number: to,
      user_data: {
        dealer_name: dealer.name,
        part_no: request.part_no ?? '',
        brand: request.brand ?? '',
        qty: request.qty ?? '',
        needed_by: request.needed_by ?? '',
        area: request.area ?? '',
        request_text: request.raw_text,
        request_id: request.id,
        // 'quote' = ask stock/price/ETA; 'confirm' = place the order agreed in the quote call.
        // TODO(bolna): one agent prompt must branch on {purpose}, or use a second agent for
        // confirmations. Bolna documents per-call variables, not per-call prompts.
        // https://www.bolna.ai/docs/prompting/using-context
        purpose: request.purpose ?? 'quote',
        confirmed_unit_price: request.quote?.unit_price ?? '',
        confirmed_gst_included: request.quote?.gst_included ?? '',
        confirmed_eta_hours: request.quote?.eta_hours ?? '',
      },
    };
    if (this.#fromPhoneNumber) body.from_phone_number = toE164(this.#fromPhoneNumber);
    // TODO(bolna): agent_data.language ('hi') could force Hindi per call, but the docs say
    // agent_data's voice_id and language "cannot be used together" without saying which wins.
    // Leave the language to the agent config for now.
    // https://www.bolna.ai/docs/api-reference/calls/make

    const res = await this.#fetch(`${this.#baseUrl}/call`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.#apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Bolna POST /call failed (${res.status}): ${json.message ?? 'no message'}`);
    }
    // Documented 200 response: { message, status: 'queued', execution_id }
    if (typeof json.execution_id !== 'string' || !json.execution_id) {
      throw new Error('Bolna POST /call returned no execution_id');
    }
    this.#state.set(json.execution_id, { ringing: false, answered: false, ended: false });
    return json.execution_id;
  }

  // TODO(bolna): no stop/hang-up endpoint was among the documented pages we read, so a timed-out
  // call is only abandoned on our side. https://www.bolna.ai/docs/api-reference/calls/make
  cancel() {}

  /**
   * Handle one webhook delivery. Bolna sends the full execution payload on each status
   * change, several times per call with the same id, so this is idempotent.
   * @returns {{ handled: boolean, callId: string|null, status: string|null }}
   */
  handleWebhook(payload) {
    const callId = typeof payload?.id === 'string' ? payload.id : null;
    const status = typeof payload?.status === 'string' ? payload.status : null;
    if (!callId || !status) return { handled: false, callId, status };

    let st = this.#state.get(callId);
    if (!st) {
      // After a restart we won't have local state; the hub maps the id via the DB.
      st = { ringing: false, answered: false, ended: false };
      this.#state.set(callId, st);
    }
    if (st.ended) return { handled: true, callId, status };

    const at = payload.updated_at ?? nowIso();

    if (RINGING.has(status) && !st.ringing) {
      st.ringing = true;
      this.emit('ringing', { callId, at });
    } else if (ANSWERED.has(status) && !st.answered) {
      st.answered = true;
      this.emit('answered', { callId, at });
    } else if (COMPLETED.has(status)) {
      st.ended = true;
      for (const line of transcriptLines(payload.transcript)) {
        this.emit('transcript', { callId, at, ...line });
      }
      // TODO(bolna): extracted_data is nested {Category: {Extraction: {subjective, objective,
      // confidence, ...}}} and its keys are whatever we name the extractions in the dashboard.
      // Until those are defined, pass it through raw and let our own extractor read the transcript.
      // https://www.bolna.ai/docs/prompting/extraction-output
      this.emit('ended', { callId, at, outcome: 'completed', reason: payload.termination_reason ?? null, quote: null, raw: payload });
    } else if (NO_ANSWER.has(status)) {
      st.ended = true;
      this.emit('ended', { callId, at, outcome: 'no_answer', reason: status, quote: null, raw: payload });
    } else if (FAILED.has(status)) {
      st.ended = true;
      this.emit('ended', {
        callId, at, outcome: 'failed', reason: payload.error_message || payload.termination_reason || status, quote: null, raw: payload,
      });
    } else if (!PENDING.has(status) && !NON_TERMINAL_UNCLEAR.has(status) && !RINGING.has(status) && !ANSWERED.has(status)) {
      // Unknown status: ignore rather than guess.
      return { handled: false, callId, status };
    }
    return { handled: true, callId, status };
  }
}

/**
 * TODO(bolna): the docs show `transcript` in the execution payload but don't specify its format
 * (plain string vs. structured turns, or the speaker labels used).
 * https://www.bolna.ai/docs/post-call/execution-payload
 * We accept a string (split into lines, recognising "assistant:"/"user:"/"agent:"/"dealer:" prefixes
 * if present) or an array of strings / {role|speaker, content|text}. Anything else is dropped.
 */
export function transcriptLines(transcript) {
  const speakerOf = (label) => {
    const l = String(label ?? '').toLowerCase();
    if (['assistant', 'agent', 'bot', 'ai'].includes(l)) return 'agent';
    if (['user', 'dealer', 'human', 'customer'].includes(l)) return 'dealer';
    return null;
  };
  const fromString = (s) =>
    s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
      const m = /^([A-Za-z]+)\s*:\s*(.*)$/.exec(l);
      const sp = m && speakerOf(m[1]);
      return sp ? { speaker: sp, text: m[2] } : { speaker: null, text: l };
    });

  if (typeof transcript === 'string') return fromString(transcript);
  if (Array.isArray(transcript)) {
    return transcript.flatMap((t) => {
      if (typeof t === 'string') return fromString(t);
      if (t && typeof t === 'object') {
        const text = t.content ?? t.text;
        return typeof text === 'string' && text.trim() ? [{ speaker: speakerOf(t.role ?? t.speaker), text: text.trim() }] : [];
      }
      return [];
    });
  }
  return [];
}
