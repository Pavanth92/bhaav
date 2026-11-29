// DemoProvider: simulated dealer calls with Hinglish transcripts. No network, no keys.
// Every call it produces is mode 'simulated' and must be labelled "Simulated" in the UI.

import { randomUUID } from 'node:crypto';
import { CallProvider, nowIso } from './provider.js';
import { shuffle } from '../util/rng.js';

export const SCENARIOS = Object.freeze([
  'no_answer',
  'in_stock',
  'out_of_stock',
  'different_spec',
  'price_change',
  'incomplete_no_eta',
]);

const QTY_WORDS = ['', 'ek', 'do', 'teen', 'chaar', 'paanch', 'chhe', 'saat', 'aath', 'nau', 'das'];
const qtyWord = (n) => QTY_WORDS[n] ?? String(n);

const partLabel = (r) => [r.brand, r.part_no].filter(Boolean).join(' ') || 'yeh part';

/** "6205-2RS" -> { series: '6205', variant: '2RS' }; null for anything else. */
export function splitBearingSpec(partNo) {
  const m = /^(\d{4,5})[-\s]?(2RS|2Z|ZZ|RS|Z)$/i.exec(String(partNo ?? '').trim());
  return m ? { series: m[1], variant: m[2].toUpperCase() } : null;
}

/**
 * Lines + the facts a correct extractor should find (`expected`). Pure, so it can be tested.
 * The provider itself never hands these to the app: the hub runs extractQuote on the
 * transcript, exactly as it does for live calls.
 */
export function buildScript(scenario, request) {
  const label = partLabel(request);
  const qty = request.qty ?? 1;
  const qw = qtyWord(qty);
  const brand = request.brand ?? null;
  const A = (text) => ({ speaker: 'agent', text });
  const D = (text) => ({ speaker: 'dealer', text });
  const opening = A(
    `Namaste ji, main Bhaav se bol rahi hoon, Peenya ki ek factory ki taraf se. ${label} chahiye, ${qw} piece, aaj hi. Stock mein hai?`
  );
  const base = { brand, gst_included: null, unit_price: null, eta_hours: null };

  switch (scenario) {
    case 'no_answer':
      return { lines: [], expected: null };

    case 'in_stock':
      return {
        lines: [
          opening,
          D(`Haan ji, ${label} hai. ${qw} piece ho jayega.`),
          A('Rate kya padega? GST ke saath ya alag?'),
          D('385 rupaye per piece, GST alag se.'),
          A('Delivery kab tak ho jayegi?'),
          D('Do ghante mein ladka bhej deta hoon. Payment cash ya UPI, delivery pe.'),
          A('Theek hai, main factory se confirm karke wapas call karti hoon. Dhanyavaad.'),
        ],
        expected: {
          ...base, in_stock: true, qty, unit_price: 385, gst_included: false, eta_hours: 2,
          spec_match: true,
        },
      };

    case 'out_of_stock':
      return {
        lines: [
          opening,
          D(`Nahi ji, ${label} abhi khatam hai.`),
          A('Kab tak aa jayega?'),
          D('Parso tak aayega, company se order kiya hai. Tab call karna.'),
          A('Theek hai, dhanyavaad.'),
        ],
        expected: {
          ...base, in_stock: false, qty: 0, eta_hours: 48,
          spec_match: true,
        },
      };

    case 'different_spec': {
      const spec = splitBearingSpec(request.part_no);
      const offer = spec
        ? `${brand ? brand + ' ' : ''}${spec.series} open hai, ${spec.variant} nahi. Open chalega?`
        : 'Yeh exact model nahi hai, same size ka dusra type hai. Chalega?';
      return {
        lines: [
          opening,
          D(offer),
          A('Accha. Rate aur delivery bata dijiye, main factory se confirm karti hoon.'),
          D('240 per piece, GST ke saath. Ek ghante mein mil jayega.'),
          A('Theek hai, dhanyavaad.'),
        ],
        expected: {
          ...base, in_stock: true, qty, unit_price: 240, gst_included: true, eta_hours: 1, spec_match: false,
        },
      };
    }

    case 'price_change':
      return {
        lines: [
          opening,
          D(`Haan, ${label} hai.`),
          A('Rate kya hai per piece?'),
          D('650... nahi nahi, 700. Naya rate aaya hai is hafte.'),
          A('700 GST ke saath?'),
          D('Haan, 700 GST mila ke. Chaar ghante mein bhej dunga.'),
          A('Theek hai, dhanyavaad.'),
        ],
        expected: {
          ...base, in_stock: true, qty, unit_price: 700, gst_included: true, eta_hours: 4, spec_match: true,
        },
      };

    case 'incomplete_no_eta':
      return {
        lines: [
          opening,
          D(`Hai ji, ${label} mil jayega. 410 ka padega, GST alag.`),
          A('Delivery kab tak ho jayegi?'),
          D('Abhi pakka nahi bata sakta, ladka bahar gaya hai. Aayega toh bata dunga.'),
          A('Theek hai, jaldi bata dijiye. Dhanyavaad.'),
        ],
        expected: {
          ...base, in_stock: true, qty, unit_price: 410, gst_included: false, eta_hours: null, spec_match: true,
        },
      };

    case 'confirm': {
      // Confirmation call after the buyer approves. request.quote holds what was agreed.
      const q = request.quote ?? {};
      const price = q.unit_price != null ? `, ${q.unit_price} rupaye per piece${q.gst_included ? ' GST ke saath' : q.gst_included === false ? ' plus GST' : ''}` : '';
      const eta = q.eta_hours != null ? `${q.eta_hours} ghante mein` : 'jitna jaldi ho sake';
      return {
        lines: [
          A(`Namaste ji, Bhaav se phir se. ${label}, ${qw} piece${price}. Order confirm kar rahe hain, ${eta} bhej dijiye. PO WhatsApp pe aa raha hai.`),
          D('Theek hai ji, order confirm. Abhi pack karke bhejta hoon.'),
          A('Dhanyavaad ji.'),
        ],
        expected: null,
      };
    }

    case 'followup': {
      // "Ask again": request.followup = { fields: [...], prev: quote }. The dealer answers each gap.
      const { fields = [], prev = {} } = request.followup ?? {};
      const asks = [];
      const answers = [];
      if (fields.includes('in_stock')) {
        // Stay consistent with the first call: an out-of-stock dealer is still out of stock.
        asks.push('stock aaya kya');
        answers.push(prev.in_stock === false ? 'abhi bhi nahi hai, parso tak aayega' : 'haan ji, stock mein rakha hai');
      }
      if (fields.includes('unit_price')) { asks.push('rate final kya hai'); answers.push(`rate ${prev.unit_price ?? 400} rupaye hi rahega`); }
      if (fields.includes('gst_included')) { asks.push('GST ke saath hai ya alag'); answers.push(prev.gst_included === true ? 'GST ke saath' : 'GST alag lagega'); }
      if (fields.includes('eta_hours')) { asks.push('delivery kab tak hogi'); answers.push('teen ghante mein pahuncha dunga'); }
      if (fields.includes('brand')) { asks.push('brand kaunsa hai'); answers.push(`${request.brand ?? prev.brand ?? 'SKF'} ka hai`); }
      if (fields.includes('qty')) { asks.push(`${qw} piece ho jayenge`); answers.push(`${qw} piece ho jayenge`); }
      if (!asks.length) { asks.push('sab pakka hai na'); answers.push('ji, jo bataya wahi'); }
      return {
        lines: [
          A(`Namaste ji, Bhaav se dobara. ${label} ke baare mein: ${asks.join(', ')}?`),
          D(`Ji, ${answers.join(', ')}.`),
          A('Theek hai, dhanyavaad.'),
        ],
        expected: null,
      };
    }

    default:
      throw new Error(`Unknown demo scenario: ${scenario}`);
  }
}

/**
 * Timeline for one simulated call. Total length is random in [minDelayMs, maxDelayMs].
 * @returns {{scenario:string, totalMs:number, expected:object|null, steps:{atMs:number,type:string,data:object}[]}}
 */
export function planCall(scenario, request, { rng = Math.random, minDelayMs = 3000, maxDelayMs = 12000 } = {}) {
  const totalMs = Math.round(minDelayMs + rng() * (maxDelayMs - minDelayMs));
  const { lines, expected } = buildScript(scenario, request);
  const steps = [{ atMs: Math.round(totalMs * 0.1), type: 'ringing', data: {} }];

  if (scenario === 'no_answer') {
    steps.push({ atMs: totalMs, type: 'ended', data: { outcome: 'no_answer', reason: 'No answer', quote: null } });
    return { scenario, totalMs, expected, steps };
  }

  steps.push({ atMs: Math.round(totalMs * 0.25), type: 'answered', data: {} });
  const start = totalMs * 0.3;
  const span = totalMs * 0.65;
  lines.forEach((line, i) => {
    const atMs = Math.round(start + (span * i) / Math.max(1, lines.length - 1));
    steps.push({ atMs, type: 'transcript', data: { ...line } });
  });
  steps.push({ atMs: totalMs, type: 'ended', data: { outcome: 'completed', reason: null, quote: null } });
  return { scenario, totalMs, expected, steps };
}

export class DemoProvider extends CallProvider {
  #rng;
  #opts;
  #timers = new Map(); // callId -> Set<timeout>
  #assignments = new Map(); // dealer.id -> scenario

  /**
   * @param {object} [opts]
   * @param {() => number} [opts.rng]   random source (seed it in tests)
   * @param {number} [opts.minDelayMs]  shortest call, default 3000
   * @param {number} [opts.maxDelayMs]  longest call, default 12000
   * @param {number} [opts.timeScale]   multiply all delays (e.g. 0.001 in tests)
   * @param {(dealer) => string} [opts.scenarioFor]  force a scenario per dealer
   */
  constructor({ rng = Math.random, minDelayMs = 3000, maxDelayMs = 12000, timeScale = 1, scenarioFor } = {}) {
    super();
    this.#rng = rng;
    this.#opts = { minDelayMs, maxDelayMs, timeScale, scenarioFor };
  }

  get mode() {
    return 'simulated';
  }

  /**
   * Pick 4–6 dealers (fewer if fewer exist) and give each a distinct scenario.
   * 'in_stock' is always among them so a demo always has a winner.
   */
  selectDealers(dealers) {
    const n = Math.min(dealers.length, 4 + Math.floor(this.#rng() * 3));
    const chosen = shuffle(dealers, this.#rng).slice(0, n);
    const others = shuffle(SCENARIOS.filter((s) => s !== 'in_stock'), this.#rng).slice(0, Math.max(0, n - 1));
    const scenarios = shuffle(['in_stock', ...others], this.#rng);
    chosen.forEach((d, i) => this.#assignments.set(d.id, scenarios[i]));
    return chosen;
  }

  scenarioFor(dealer) {
    return (
      this.#opts.scenarioFor?.(dealer) ??
      this.#assignments.get(dealer.id) ??
      SCENARIOS[Math.abs(Number(dealer.id) || 0) % SCENARIOS.length]
    );
  }

  async startCall(dealer, request) {
    const callId = `sim_${randomUUID()}`;
    const scenario = request.purpose === 'confirm' || request.purpose === 'followup' ? request.purpose : this.scenarioFor(dealer);
    const plan = planCall(scenario, request, {
      rng: this.#rng,
      minDelayMs: this.#opts.minDelayMs,
      maxDelayMs: this.#opts.maxDelayMs,
    });
    const timers = new Set();
    this.#timers.set(callId, timers);
    for (const step of plan.steps) {
      const t = setTimeout(() => {
        timers.delete(t);
        if (step.type === 'ended') this.#timers.delete(callId);
        this.emit(step.type, { callId, at: nowIso(), ...step.data, ...(step.type === 'ended' ? { raw: null } : {}) });
      }, step.atMs * this.#opts.timeScale);
      timers.add(t);
    }
    return callId;
  }

  /** Stop one call's remaining events (used when the hub times a call out). */
  cancel(callId) {
    for (const t of this.#timers.get(callId) ?? []) clearTimeout(t);
    this.#timers.delete(callId);
  }

  close() {
    for (const set of this.#timers.values()) for (const t of set) clearTimeout(t);
    this.#timers.clear();
  }
}
