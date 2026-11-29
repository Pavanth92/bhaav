// BrowserDealerProvider: dealers answer on a web console (/dealer.html?d=<id>) instead of a phone.
//
// The server runs the conversation; the dealer's browser only speaks and listens:
//   startCall  -> console gets 'incoming' (it rings)       -> provider emits 'ringing'
//   answer     -> provider emits 'answered', sends 'say' (question text + Devanagari to speak)
//   reply      -> dealer's words (Hindi speech-to-text or typed) -> transcript -> next question
//   ...        -> read the price back for confirmation -> thanks -> 'ended'
// The hub then runs the same extractQuote pipeline on the transcript as for every other call.
//
// Dealers with no console open are handed to an internal DemoProvider: those calls are 'simulated'.
// Calls answered on a console are 'live' (a real person answered), see callMode().

import { randomUUID } from 'node:crypto';
import { CallProvider, CALL_EVENTS, nowIso } from './provider.js';
import { DemoProvider } from './demo-provider.js';
import { extractQuote } from '../core/extractQuote.js';

const AFFIRM = /^\W*(haan|han|haa|ha|ji|jee|yes|sahi|correct|bilkul|theek|thik|ok|done|confirm)\b/i;
const NEGATIVE = /\b(nahi|nahin|nai|no|cancel|mat)\b/i;
const QTY_HI = ['', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ', 'दस'];
const QTY_EN = ['', 'ek', 'do', 'teen', 'chaar', 'paanch', 'chhe', 'saat', 'aath', 'nau', 'das'];

const ASK = {
  in_stock: ['stock mein hai', 'स्टॉक में है'],
  restock: ['kab tak aa jayega', 'कब तक आ जाएगा'],
  unit_price: ['rate kya hai per piece', 'रेट क्या है प्रति पीस'],
  gst_included: ['GST ke saath ya alag', 'जीएसटी के साथ या अलग'],
  eta_hours: ['delivery kab tak ho jayegi', 'डिलीवरी कब तक हो जाएगी'],
  brand: ['brand kaunsa hai', 'ब्रांड कौन सा है'],
};

function istDay(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 10);
}

/** ETA as words to say back: "2 ghante mein" for short waits, "kal subah 10 baje tak" for long ones. */
export function hoursPhrase(h, now = new Date()) {
  if (h == null) return ['', ''];
  if (h <= 0.5) return ['aadhe ghante mein', 'आधे घंटे में'];
  if (h <= 4) {
    const n = Math.round(h * 2) / 2;
    return [`${n} ghante mein`, `${n} घंटे में`];
  }
  const IST = 330 * 60000;
  const at = new Date(now.getTime() + h * 3600000 + IST);
  const today = new Date(now.getTime() + IST);
  const days = Math.round((Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()) - Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) / 86400000);
  const hour = at.getUTCHours() + (at.getUTCMinutes() >= 30 ? 1 : 0);
  const part = hour < 12 ? ['subah', 'सुबह'] : hour < 16 ? ['dopahar', 'दोपहर'] : hour < 20 ? ['shaam', 'शाम'] : ['raat', 'रात'];
  const h12 = ((hour + 11) % 12) + 1;
  const day = days <= 0 ? ['aaj', 'आज'] : days === 1 ? ['kal', 'कल'] : days === 2 ? ['parso', 'परसों'] : [`${days} din mein`, `${days} दिन में`];
  return [`${day[0]} ${part[0]} ${h12} baje tak`, `${day[1]} ${part[1]} ${h12} बजे तक`];
}

export class BrowserDealerProvider extends CallProvider {
  #demo;
  #ringMs;
  #consoles = new Map(); // dealerId -> Set<send(type, data)>
  #sessions = new Map(); // callId -> session

  /**
   * @param {object} [o]
   * @param {DemoProvider} [o.demo]     handles dealers with no console open
   * @param {number} [o.ringMs=25000]   unanswered ring -> no answer
   */
  constructor({ demo = new DemoProvider(), ringMs = 25000 } = {}) {
    super();
    this.#demo = demo;
    this.#ringMs = ringMs;
    for (const type of CALL_EVENTS) demo.on(type, (ev) => this.emit(type, ev));
  }

  /** App-level mode: no keys, fictional dealers -> demo. Individual calls: see callMode(). */
  get mode() {
    return 'simulated';
  }

  callMode(callId) {
    return String(callId).startsWith('dc_') ? 'live' : 'simulated';
  }

  onlineDealers() {
    return [...this.#consoles].filter(([, set]) => set.size > 0).map(([id]) => id);
  }

  /** Every online dealer is called, plus the demo's usual pick of simulated ones. */
  selectDealers(dealers) {
    const chosen = this.#demo.selectDealers(dealers);
    const online = new Set(this.onlineDealers());
    for (const d of dealers) if (online.has(d.id) && !chosen.some((c) => c.id === d.id)) chosen.push(d);
    return chosen;
  }

  // ------------------------------------------------------------------ console side

  /** Register an open console. Returns a function to call when it disconnects. */
  attachConsole(dealerId, send) {
    if (!this.#consoles.has(dealerId)) this.#consoles.set(dealerId, new Set());
    this.#consoles.get(dealerId).add(send);
    // A console that (re)connects while its dealer's phone is ringing should ring too.
    for (const s of this.#sessions.values()) {
      if (s.dealer.id === dealerId && s.state === 'ringing') send('incoming', this.#incomingPayload(s));
    }
    return () => {
      const set = this.#consoles.get(dealerId);
      set?.delete(send);
      if (set && set.size === 0) {
        for (const s of [...this.#sessions.values()]) {
          if (s.dealer.id !== dealerId) continue;
          if (s.state === 'ringing') this.#finish(s, 'no_answer', 'Dealer console closed');
          else this.#finish(s, s.lines.some((l) => l.speaker === 'dealer') ? 'completed' : 'failed', 'Dealer console disconnected');
        }
      }
    };
  }

  answer(dealerId, callId) {
    const s = this.#session(dealerId, callId);
    if (s.state !== 'ringing') throw Object.assign(new Error('This call is not ringing'), { status: 409 });
    clearTimeout(s.ringTimer);
    s.state = 'talking';
    this.emit('answered', { callId, at: nowIso() });
    this.#broadcast(dealerId, 'taken', { callId });
    this.#say(s, this.#opening(s));
  }

  decline(dealerId, callId) {
    const s = this.#session(dealerId, callId);
    if (s.state !== 'ringing') throw Object.assign(new Error('This call is not ringing'), { status: 409 });
    this.#finish(s, 'failed', 'Dealer declined the call');
  }

  hangup(dealerId, callId) {
    const s = this.#session(dealerId, callId);
    this.#finish(s, s.lines.some((l) => l.speaker === 'dealer') ? 'completed' : 'failed', 'Dealer hung up');
  }

  /** The dealer's spoken (or typed) answer. Empty text = silence. */
  reply(dealerId, callId, text) {
    const s = this.#session(dealerId, callId);
    if (s.state !== 'listening') throw Object.assign(new Error('Not waiting for an answer right now'), { status: 409 });
    const said = String(text ?? '').trim();
    if (!said) {
      s.silences += 1;
      if (s.silences > 1) return this.#finish(s, s.lines.some((l) => l.speaker === 'dealer') ? 'completed' : 'failed', 'No reply from dealer');
      return this.#say(s, s.lastQuestion);
    }
    s.replies += 1;
    this.#record(s, 'dealer', said);
    this.#next(s, said);
  }

  // ------------------------------------------------------------------ CallProvider

  async startCall(dealer, request) {
    if (!(this.#consoles.get(dealer.id)?.size > 0)) return this.#demo.startCall(dealer, request);

    const callId = `dc_${randomUUID()}`;
    const s = {
      callId, dealer, request, purpose: request.purpose ?? 'quote',
      lines: [], state: 'ringing', replies: 0, silences: 0, readbacks: 0, asked: new Map(), stage: 'open', lastQuestion: null,
    };
    this.#sessions.set(callId, s);
    this.#broadcast(dealer.id, 'incoming', this.#incomingPayload(s));
    setImmediate(() => this.emit('ringing', { callId, at: nowIso() })); // after the hub has mapped the id
    s.ringTimer = setTimeout(() => this.#finish(s, 'no_answer', 'No answer'), this.#ringMs);
    s.ringTimer.unref?.();
    return callId;
  }

  cancel(callId) {
    const s = this.#sessions.get(callId);
    if (s) this.#finish(s, 'failed', 'Call timed out', { silent: true });
    else this.#demo.cancel(callId);
  }

  close() {
    for (const s of this.#sessions.values()) clearTimeout(s.ringTimer);
    this.#sessions.clear();
    this.#demo.close();
  }

  // ------------------------------------------------------------------ conversation

  #label(s) {
    const r = s.request;
    return [r.brand, r.part_no].filter(Boolean).join(' ') || 'yeh part';
  }

  #incomingPayload(s) {
    const r = s.request;
    return {
      callId: s.callId, purpose: s.purpose, part: this.#label(s), qty: r.qty ?? null,
      from: `Bhaav · ${r.area || 'Peenya'} factory`, request: r.raw_text,
    };
  }

  #opening(s) {
    const r = s.request;
    const label = this.#label(s);
    const qty = r.qty ?? 1;
    const qEn = QTY_EN[qty] ?? String(qty);
    const qHi = QTY_HI[qty] ?? String(qty);
    const spokenLabel = label.replace(/-/g, ' ');

    if (s.purpose === 'confirm') {
      const q = r.quote ?? {};
      const gstEn = q.gst_included === true ? ' GST ke saath' : q.gst_included === false ? ' plus GST' : '';
      const gstHi = q.gst_included === true ? ' जीएसटी के साथ' : q.gst_included === false ? ' जीएसटी अलग' : '';
      const [etaEn, etaHi] = hoursPhrase(q.eta_hours);
      s.stage = 'confirm';
      return {
        text: `Namaste ji, Bhaav se phir se. ${label}, ${qEn} piece, ${q.unit_price} rupaye per piece${gstEn}. Order confirm kar rahe hain${etaEn ? `, ${etaEn} bhej dijiye` : ''}. Bhej denge?`,
        speak: `नमस्ते जी, भाव से फिर से। ${spokenLabel}, ${qHi} पीस, ${q.unit_price} रुपये प्रति पीस${gstHi}। ऑर्डर कन्फर्म कर रहे हैं${etaHi ? `, ${etaHi} भेज दीजिए` : ''}। भेज देंगे?`,
      };
    }

    if (s.purpose === 'followup') {
      const fields = r.followup?.fields?.length ? r.followup.fields : ['unit_price'];
      const asks = fields.map((f) => ASK[f === 'in_stock' && r.followup?.prev?.in_stock === false ? 'restock' : f]).filter(Boolean);
      s.stage = 'ask';
      return {
        text: `Namaste ji, Bhaav se dobara. ${label} ke baare mein: ${asks.map((a) => a[0]).join(', aur ')}?`,
        speak: `नमस्ते जी, भाव से दोबारा। ${spokenLabel} के बारे में: ${asks.map((a) => a[1]).join(', और ')}?`,
      };
    }

    const today = istDay(new Date().toISOString());
    const due = istDay(r.needed_by);
    const [whenEn, whenHi] = !due ? ['jaldi', 'जल्दी'] : due === today ? ['aaj hi', 'आज ही'] : ['kal tak', 'कल तक'];
    s.asked.set('in_stock', 1);
    s.asked.set('unit_price', 1);
    return {
      text: `Namaste ji, main Bhaav se bol rahi hoon, ${r.area || 'Peenya'} ki ek factory ki taraf se. ${label}, ${qEn} piece chahiye, ${whenEn}. Stock mein hai, aur rate kya hai?`,
      speak: `नमस्ते जी, मैं भाव से बोल रही हूँ, ${r.area || 'पीन्या'} की एक फैक्ट्री की तरफ़ से। ${spokenLabel}, ${qHi} पीस चाहिए, ${whenHi}। स्टॉक में है, और रेट क्या है?`,
    };
  }

  #next(s, said) {
    if (s.purpose === 'confirm') {
      const ok = AFFIRM.test(said) || !NEGATIVE.test(said);
      this.#say(s, ok
        ? { text: 'Dhanyavaad ji, PO WhatsApp pe bhej rahe hain.', speak: 'धन्यवाद जी, पीओ व्हाट्सऐप पे भेज रहे हैं।' }
        : { text: 'Theek hai ji, dhanyavaad.', speak: 'ठीक है जी, धन्यवाद।' }, { listen: false });
      return this.#finish(s, ok ? 'completed' : 'failed', ok ? null : 'Dealer did not confirm the order');
    }

    const q = extractQuote(s.lines, s.request) ?? {};
    const prev = s.request.followup?.prev;
    const view = {
      in_stock: q.in_stock ?? prev?.in_stock ?? null,
      unit_price: q.unit_price ?? prev?.unit_price ?? null,
      gst_included: q.gst_included ?? prev?.gst_included ?? null,
      eta_hours: q.eta_hours ?? prev?.eta_hours ?? null,
      brand: q.brand ?? prev?.brand ?? null,
    };
    const thanks = { text: 'Dhanyavaad ji, hum confirm karke wapas call karenge.', speak: 'धन्यवाद जी, हम कन्फर्म करके वापस कॉल करेंगे।' };
    const bye = () => { this.#say(s, thanks, { listen: false }); this.#finish(s, 'completed', null); };

    if (s.replies >= 6) return bye();

    if (s.stage === 'readback') {
      // A different price in the reply is a correction: read it back once more.
      if (view.unit_price !== s.readbackPrice && view.unit_price != null && s.readbacks < 2) return this.#readback(s, view);
      if (NEGATIVE.test(said) && !AFFIRM.test(said) && s.readbacks < 2 && (s.asked.get('unit_price') ?? 0) < 2) {
        s.stage = 'ask';
        return this.#ask(s, ['unit_price']);
      }
      return bye();
    }

    if (view.in_stock == null) {
      if ((s.asked.get('in_stock') ?? 0) < 2) return this.#ask(s, ['in_stock']);
      return bye();
    }
    if (view.in_stock === false) {
      if (view.eta_hours == null && !s.asked.has('restock')) return this.#ask(s, ['restock']);
      this.#say(s, { text: 'Theek hai, dhanyavaad.', speak: 'ठीक है, धन्यवाद।' }, { listen: false });
      return this.#finish(s, 'completed', null);
    }
    const missing = ['unit_price', 'gst_included', 'eta_hours'].filter((k) => view[k] == null && (s.asked.get(k) ?? 0) < 2);
    if (missing.length) return this.#ask(s, missing);
    if (view.unit_price != null) return this.#readback(s, view);
    return bye();
  }

  #ask(s, fields) {
    for (const f of fields) s.asked.set(f, (s.asked.get(f) ?? 0) + 1);
    const parts = fields.map((f) => ASK[f]);
    this.#say(s, {
      text: `Accha. ${parts.map((p) => p[0]).join(', aur ')}?`,
      speak: `अच्छा। ${parts.map((p) => p[1]).join(', और ')}?`,
    });
  }

  /** Read the price back so the dealer confirms it ("haan") or corrects it. */
  #readback(s, v) {
    s.stage = 'readback';
    s.readbacks += 1;
    s.readbackPrice = v.unit_price;
    const brand = v.brand ?? s.request.brand;
    const gstEn = v.gst_included === true ? 'GST ke saath' : v.gst_included === false ? 'GST alag' : '';
    const gstHi = v.gst_included === true ? 'जीएसटी के साथ' : v.gst_included === false ? 'जीएसटी अलग' : '';
    const [etaEn, etaHi] = hoursPhrase(v.eta_hours);
    this.#say(s, {
      text: `Theek hai. Toh ${brand ? `${brand}, ` : ''}${v.unit_price} rupaye per piece${gstEn ? `, ${gstEn}` : ''}${etaEn ? `, ${etaEn}` : ''}. Sahi hai?`,
      speak: `ठीक है। तो ${brand ? `${brand}, ` : ''}${v.unit_price} रुपये प्रति पीस${gstHi ? `, ${gstHi}` : ''}${etaHi ? `, ${etaHi}` : ''}। सही है?`,
    });
  }

  #say(s, { text, speak }, { listen = true } = {}) {
    this.#record(s, 'agent', text);
    s.state = listen ? 'listening' : 'talking';
    if (listen) s.lastQuestion = { text, speak };
    this.#broadcast(s.dealer.id, 'say', { callId: s.callId, text, speak, listen });
  }

  #record(s, speaker, text) {
    s.lines.push({ speaker, text });
    this.emit('transcript', { callId: s.callId, at: nowIso(), speaker, text });
  }

  #finish(s, outcome, reason, { silent = false } = {}) {
    if (s.state === 'ended') return;
    clearTimeout(s.ringTimer);
    s.state = 'ended';
    this.#sessions.delete(s.callId);
    this.#broadcast(s.dealer.id, 'hangup', { callId: s.callId, outcome, reason });
    if (!silent) this.emit('ended', { callId: s.callId, at: nowIso(), outcome, reason, quote: null, raw: null });
  }

  #session(dealerId, callId) {
    const s = this.#sessions.get(callId);
    if (!s || s.dealer.id !== dealerId) throw Object.assign(new Error('No such call for this dealer'), { status: 404 });
    return s;
  }

  #broadcast(dealerId, type, data) {
    for (const send of this.#consoles.get(dealerId) ?? []) send(type, data);
  }
}
