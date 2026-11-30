// extractQuote: dealer-call transcript -> quote schema, with per-field confidence and evidence.
//
//   extractQuote(lines, request, { now }) -> quote | null
//     lines   [{ speaker: 'agent'|'dealer'|null, text }]   (null speaker is treated as dealer)
//     request { part_no, brand, qty }
//     now     Date used to turn "shaam tak" / "kal subah" into hours (IST)
//
// Rules
//   - Only the dealer's words count as facts. An agent line counts only when the dealer
//     affirms it on the next turn ("700 GST ke saath?" -> "Haan ...").
//   - The last price the dealer stated or confirmed wins; a mid-call change lowers confidence.
//   - Every field gets { value, confidence, snippet }. Fields below 0.7 that matter for this
//     quote are listed in evidence.verify and set needs_verify = true.

import { tokenize, findNumbers } from './hindiNumbers.js';
import { KNOWN_BRANDS } from './brands.js';
import { toHinglish } from './hinglish.js';

export const VERIFY_THRESHOLD = 0.7;
const IST_OFFSET_MIN = 330;

const TIME_UNITS = {
  ghanta: 1, ghante: 1, ghanton: 1, ghanto: 1, hour: 1, hours: 1, hr: 1, hrs: 1,
  minute: 1 / 60, minutes: 1 / 60, min: 1 / 60, mins: 1 / 60, minat: 1 / 60, minit: 1 / 60,
  din: 24, dino: 24, day: 24, days: 24,
  hafta: 168, hafte: 168, week: 168, weeks: 168,
};
const QTY_WORDS = new Set(['piece', 'pieces', 'pcs', 'pc', 'peice', 'nag', 'nos', 'units', 'unit', 'set', 'sets']);
const PRICE_AFTER = new Set(['rupaye', 'rupay', 'rupaiye', 'rupees', 'rupee', 'rs', 'inr', 'ka', 'ki', 'mein', 'lagega', 'padega', 'gst', 'per', 'final', 'net', 'rate']);
const PRICE_BEFORE = new Set(['₹', 'rs', 'inr', 'rate', 'price', 'daam', 'keemat']);
const PRICE_CUES = new Set([...PRICE_AFTER, ...PRICE_BEFORE, 'rupaye', 'padega', 'lagega']);
const FILLERS = new Set(['hi', 'bas', 'sirf', 'only', 'lagbhag', 'around', 'approx']);
const CORRECTION = /\b(nahi|nahin|sorry|matlab|i mean|actually|galti)\b/;
const AFFIRM = /^\W*(haan|han|haa|ha|ji|jee|yes|sahi|correct|bilkul|theek|thik|done)\b/i;



const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const round2 = (n) => Math.round(n * 100) / 100;
const isDealer = (l) => l.speaker !== 'agent';

/** Hours from `now` until the given IST wall-clock time, `dayOffset` days ahead. */
function hoursUntilIst(now, hour, dayOffset = 0) {
  const ist = new Date(now.getTime() + IST_OFFSET_MIN * 60000);
  const targetUtc = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + dayOffset, hour) - IST_OFFSET_MIN * 60000;
  return (targetUtc - now.getTime()) / 3600000;
}

const NAMED_ETAS = [
  { re: /\bkal\s+subah\b/, hour: 10, day: 1 },
  { re: /\bkal\s+(shaam|sham)\b/, hour: 18, day: 1 },
  { re: /\bkal\s+dopahar\b/, hour: 14, day: 1 },
  { re: /\bparso\b/, fixed: 48 },
  { re: /\b(aaj\s+)?(shaam|sham)\s+(tak|ko|se pehle)\b|\baaj\s+(shaam|sham)\b/, hour: 18, day: 0 },
  { re: /\bdopahar\s+(tak|ko)\b/, hour: 14, day: 0 },
  { re: /\braat\s+(tak|ko)\b/, hour: 21, day: 0 },
  { re: /\bkal\b/, fixed: 24, confidence: 0.7 },
  { re: /\b(abhi|turant|tatkal|fauran)\s+(bhej|de|mil|aa|nikal)/, fixed: 0.5, confidence: 0.75 },
  { re: /\b(thodi der|jaldi)\b/, fixed: 1, confidence: 0.5 },
];
const ETA_EVASION = /pakka nahi|nahi bata sakt|pata nahi|confirm nahi|bata dunga|bata denge|abhi nahi bata/;

const IN_STOCK_NO = /(nahi hai|nahin hai|nahi he|khatam|stock (me|mein|main) nahi|out of stock|nahi milega|nahi milegi|available nahi|nahi hoga|maal nahi)/;
const IN_STOCK_YES = /(available|mil jayega|mil jaega|mil jaayega|milega|ho jayega|ho jaega|de denge|de dunga|stock (me|mein|main) hai|rakha hai|ready hai)/;
// A promise to deliver implies stock: "shaam tak pahuncha dunga".
const DELIVERY_PROMISE = /(bhej dunga|bhej denge|bhej deta|bhejta hoon|bhejunga|pahuncha dunga|pahuncha denge|de jayega|aa jayega)/;
// "ek piece hai bas", "2 hi piece hai": a count that is there.
const STOCK_COUNT = /\b(\d+|ek|do|teen|char|chaar|paanch|das)\s+(hi\s+)?(piece|pieces|pc|pcs|nag|nos|unit|units)\b.*\bhai\b/;
const CALLBACK = /\b(busy|baad mein (call|baat|phone)|call back|callback|phir se call|thodi der (mein|baad) call|abhi time nahi)\b/;
const SPEC_ALT = /(exact (model|number|part)? ?nahi|dusra (type|model|brand)|similar|equivalent|alternate|alternative|compatible|replacement|open hai)/;

const PAYMENT = [
  [/\bcash\b|\bnakad\b/, 'cash'],
  [/\bupi\b|gpay|phonepe|paytm/, 'UPI'],
  [/\badvance\b|pehle payment/, 'advance payment'],
  [/\bcredit\b|udhaar|udhar/, 'credit'],
];

/** Classify every number in a line as price / qty / eta. */
// "650 ka ek", "ek ka 650", "650 per piece": the "ek"/"piece" marks the unit, it is not a number to read.
const UNIT_MARKERS = [
  [/\b(ka|ki|ke)\s+(ek|1)\b/g, ' $1 '],
  [/\b(ek|1)\s+(ka|ki|ke)\b/g, ' '],
  [/\b(per|prati|har)\s+(piece|pieces|pc|pcs|peace|nag|unit)\b/g, ' per '],
];

/** Tokens per clause (split at ", " but not inside "1,200"), so "650, 18% GST" never merges into one number. */
function clauseTokens(text) {
  let t = String(text ?? '').toLowerCase().replace(/(\d)\s*(am|pm)\b/g, '$1 $2');
  for (const [re, to] of UNIT_MARKERS) t = t.replace(re, to);
  return t.split(/[,;](?!\d)/).map((c) => tokenize(c));
}

function classify(text, partDigits, priceContext = false) {
  const chunks = clauseTokens(text);
  const tokens = chunks.flat();
  // priceContext: the line answers a rate question or a read-back, so a bare number is a price.
  const hasPriceCue = priceContext || tokens.some((t) => PRICE_CUES.has(t));
  const nextAfter = (end) => {
    let k = end;
    while (k < tokens.length && FILLERS.has(tokens[k])) k++;
    return tokens[k];
  };
  const out = [];
  const numbers = [];
  let offset = 0;
  for (const c of chunks) {
    for (const n of findNumbers(c)) numbers.push({ ...n, start: n.start + offset, end: n.end + offset });
    offset += c.length;
  }
  for (const n of numbers) {
    const next = nextAfter(n.end);
    const prev = tokens[n.start - 1];
    const raw = tokens.slice(n.start, n.end).join(' ');
    // The part's own digits ("6205", the "2" of 2RS) are not prices, unless a unit says otherwise ("2 ghante").
    if (n.hasDigit && n.end - n.start === 1 && partDigits.has(raw.replace(/,/g, '')) && !(next in TIME_UNITS) && !QTY_WORDS.has(next)) continue;
    if (n.hasDigit && raw.replace(/\D/g, '').length >= 7) continue; // phone numbers etc.
    if (next === 'percent') continue;

    const wordsOnly = !n.hasDigit && !n.hasMult;
    if (next in TIME_UNITS) {
      out.push({ kind: 'eta', value: n.value * TIME_UNITS[next], range: n.range, at: n.start });
    } else if (next === 'baje') {
      out.push({ kind: 'clock', value: n.value, at: n.start });
    } else if ((next === 'pm' || next === 'am') && n.value >= 1 && n.value <= 12) {
      out.push({ kind: 'clock', value: n.value, ampm: next, at: n.start });
    } else if (QTY_WORDS.has(next)) {
      out.push({ kind: 'qty', value: n.value, at: n.start });
    } else if (PRICE_AFTER.has(next) || PRICE_BEFORE.has(prev)) {
      out.push({ kind: 'price', value: n.value, explicit: true, at: n.start });
    } else if (!wordsOnly && n.value >= 20 && hasPriceCue) {
      out.push({ kind: 'price', value: n.value, explicit: false, at: n.start });
    }
  }
  return { tokens, items: out };
}

function gstInLine(lower) {
  if (!/\b(gst|tax|taxes)\b/.test(lower)) {
    return /\b(all inclusive|sab mila ke|sab milake)\b/.test(lower) ? { value: true, confidence: 0.75 } : null;
  }
  const excl = /(alag|extra|exclusive|excluding|\bexcl\b|\bplus\b|\+\s*gst|upar se|separate|lagega alag)/.test(lower);
  const incl = /(ke saath|ke sath|\bsaath\b|\bsath\b|including|inclusive|\bincl\b|mila ke|milake|mila kar|milakar|shamil|sahit|included|all in|laga ke|lagake)/.test(lower);
  if (excl && !incl) return { value: false, confidence: 0.9 };
  if (incl && !excl) return { value: true, confidence: 0.9 };
  return null; // "GST ke saath ya alag?" or no qualifier
}

/**
 * @returns {null | {
 *   in_stock, qty, unit_price, gst_included, eta_hours, brand, spec_match,
 *   conditions, confidence, needs_verify,
 *   evidence: { fields: Record<string,{value,confidence,snippet}>, verify: {field,value,confidence,snippet}[] }
 * }}
 */
export function extractQuote(lines, request = {}, { now = new Date() } = {}) {
  // Hindi speech recognition returns Devanagari; read it as Hinglish. Snippets keep the original words.
  const turns = (lines ?? [])
    .filter((l) => l && typeof l.text === 'string' && l.text.trim())
    .map((l) => ({ ...l, original: l.text, text: toHinglish(l.text) }));
  if (!turns.some(isDealer)) return null;

  const partDigits = new Set((String(request.part_no ?? '').match(/\d+/g) ?? []));
  const partNorm = norm(request.part_no);
  const variant = (/[-\s]([a-z0-9]+)$/i.exec(String(request.part_no ?? '').trim())?.[1] ?? '').toLowerCase();
  const PRICE_QUESTION = /\b(rate|price|kitna|kitne|daam|keemat|rupaye)\b/i;
  const parsed = turns.map((l, i) => {
    const prev = turns[i - 1];
    const priceContext = isDealer(l) && Boolean(prev) && !isDealer(prev) && PRICE_QUESTION.test(prev.text);
    return { ...l, lower: l.text.toLowerCase(), ...classify(l.text, partDigits, priceContext) };
  });
  // Evidence snippets quote what was actually said (Devanagari stays Devanagari).
  for (const p of parsed) p.say = p.original ?? p.text;

  const field = (value = null, confidence = 0, snippet = null) => ({ value, confidence, snippet });
  const f = {
    in_stock: field(), qty: field(), unit_price: field(), gst_included: field(),
    eta_hours: field(), brand: field(), spec_match: field(),
  };
  const notes = [];
  const prices = []; // { value, explicit, confirmed, corrected, snippet }
  let etaEvasion = null;
  let specMismatchSnippet = null;

  parsed.forEach((line, i) => {
    const prevLine = parsed[i - 1];
    const nextLine = parsed[i + 1];

    if (!isDealer(line)) {
      // Agent echo + dealer affirmation counts as the dealer confirming it.
      if (nextLine && isDealer(nextLine) && AFFIRM.test(nextLine.text)) {
        const echoed = line.items.filter((x) => x.kind === 'price').at(-1);
        const dealerPrices = nextLine.items.filter((x) => x.kind === 'price').map((x) => x.value);
        if (echoed && dealerPrices.every((v) => v === echoed.value)) {
          prices.push({ value: echoed.value, explicit: true, confirmed: true, snippet: `${line.say} → ${nextLine.say}` });
        }
        const g = gstInLine(line.lower);
        if (g && !gstInLine(nextLine.lower)) f.gst_included = field(g.value, 0.85, `${line.say} → ${nextLine.say}`);
        const echoedBrand = KNOWN_BRANDS.filter((x) => x.re.test(line.lower)).at(-1);
        if (echoedBrand && !KNOWN_BRANDS.some((x) => x.re.test(nextLine.lower))) f.brand = field(echoedBrand.name, 0.85, `${line.say} → ${nextLine.say}`);
      }
      return;
    }

    // --- stock
    // Clause by clause, so "SKF nahi hai, NBC hai" ends up in stock (with NBC), not out of stock.
    let stock = null;
    for (const c of line.lower.split(/[,.;!?]+/).map((x) => x.trim()).filter(Boolean)) {
      if (IN_STOCK_NO.test(c)) stock = { v: false, c: 0.9 };
      else if (IN_STOCK_YES.test(c)) stock = { v: true, c: 0.9 };
      else if (/\bhai\b/.test(c) && KNOWN_BRANDS.some((b) => b.re.test(c))) stock = { v: true, c: 0.85 };
      else if (/^(haan\s+|han\s+|ji\s+)?hai(\s+ji)?$/.test(c) || STOCK_COUNT.test(c)) stock = { v: true, c: 0.85 };
      else if (DELIVERY_PROMISE.test(c) && !stock) stock = { v: true, c: 0.8 };
    }
    if (!stock && AFFIRM.test(line.text) && /\bhai\b/.test(line.lower)) stock = { v: true, c: 0.9 };
    if (!stock && SPEC_ALT.test(line.lower) && /\bhai\b/.test(line.lower)) stock = { v: true, c: 0.8 };
    if (stock) f.in_stock = field(stock.v, stock.c, line.say);

    // --- spec
    const variantRejected = variant && new RegExp(`\\b${variant}\\s+(nahi|nahin|nai)\\b`).test(line.lower);
    if (variantRejected || SPEC_ALT.test(line.lower)) {
      f.spec_match = { ...field(false, 0.85, line.say), reason: 'Different spec' };
      specMismatchSnippet = line.say;
    } else if (partNorm && norm(line.text).includes(partNorm) && f.spec_match.value !== false) {
      f.spec_match = field(true, 0.9, line.say);
    }

    // --- brand (last mention wins; "SKF nahi" rules SKF out)
    let said = null;
    for (const b of KNOWN_BRANDS) {
      for (const m of line.lower.matchAll(new RegExp(b.re.source, 'gi'))) {
        const after = line.lower.slice(m.index + m[0].length - (m[2] ? m[2].length : 0));
        if (/^\s*(hai\s+)?(nahi|nahin|nai)\b/.test(after)) continue;
        if (!said || m.index > said.at) said = { name: b.name, at: m.index };
      }
    }
    if (said) f.brand = field(said.name, 0.9, line.say);

    // --- numbers
    const linePrices = line.items.filter((x) => x.kind === 'price');
    linePrices.forEach((p, k) => {
      const between = k > 0 ? line.tokens.slice(linePrices[k - 1].at, p.at).join(' ') : '';
      const corrected = k > 0 && CORRECTION.test(between);
      const echoedBefore = prevLine && !isDealer(prevLine) && prevLine.items.some((x) => x.kind === 'price' && x.value === p.value);
      prices.push({ value: p.value, explicit: p.explicit, confirmed: Boolean(echoedBefore), corrected, snippet: line.say });
    });
    const qty = line.items.filter((x) => x.kind === 'qty').at(-1);
    if (qty) f.qty = field(qty.value, 0.9, line.say);

    const eta = line.items.filter((x) => x.kind === 'eta').at(-1);
    const clock = line.items.filter((x) => x.kind === 'clock').at(-1);
    if (eta) {
      f.eta_hours = field(round2(eta.value), eta.range ? 0.75 : 0.85, line.say);
    } else if (clock) {
      const h = clock.ampm === 'pm' ? (clock.value % 12) + 12 : clock.ampm === 'am' ? clock.value % 12
        : clock.value <= 7 ? clock.value + 12 : clock.value;
      const day = /\bkal\b/.test(line.lower) ? 1 : 0;
      let hrs = hoursUntilIst(now, h, day);
      if (hrs <= 0) hrs = hoursUntilIst(now, h, day + 1);
      f.eta_hours = field(round2(hrs), 0.75, line.say);
    } else {
      const named = NAMED_ETAS.find((e) => e.re.test(line.lower));
      if (named) {
        let hrs;
        let conf = named.confidence ?? 0.8;
        if (named.fixed != null) hrs = named.fixed;
        else {
          hrs = hoursUntilIst(now, named.hour, named.day);
          if (hrs <= 0) { hrs = 0.5; conf = 0.5; } // "shaam tak" said after the evening
        }
        f.eta_hours = field(round2(Math.max(hrs, 0)), conf, line.say);
      } else if (ETA_EVASION.test(line.lower)) {
        etaEvasion = line.say;
      }
    }

    // --- GST
    const g = gstInLine(line.lower);
    if (g) f.gst_included = field(g.value, g.confidence, line.say);
  });

  // --- price: the last stated/confirmed price wins
  if (prices.length) {
    const last = prices.at(-1);
    const distinct = new Set(prices.map((p) => p.value));
    const confirmed = last.confirmed || prices.slice(0, -1).some((p) => p.value === last.value);
    let conf = last.confirmed ? 0.95 : last.explicit ? 0.85 : 0.75;
    if (distinct.size > 1) {
      const explained = prices.some((p) => p.corrected) || confirmed;
      conf -= explained ? 0.15 : 0.3;
      const firstOther = prices.find((p) => p.value !== last.value);
      notes.push(`Price revised mid-call: ${firstOther.value} → ${last.value}`);
    }
    f.unit_price = field(last.value, round2(conf), last.snippet);
  }

  // --- snippets for fields the dealer dodged
  const answerTo = (re) => {
    const k = parsed.findIndex((l, idx) => !isDealer(l) && re.test(l.lower) && parsed[idx + 1] && isDealer(parsed[idx + 1]));
    return k >= 0 ? parsed[k + 1].say : null;
  };
  if (f.eta_hours.value == null) f.eta_hours.snippet = etaEvasion ?? answerTo(/\b(kab|delivery|time|kitni der)\b/);
  if (f.unit_price.value == null) f.unit_price.snippet = answerTo(/\b(rate|price|kitna|kitne|daam|keemat)\b/);
  if (f.gst_included.value == null) f.gst_included.snippet = answerTo(/\bgst\b/);

  // --- conditions said on the call
  const all = parsed.filter(isDealer).map((l) => l.lower).join(' ');
  const pays = PAYMENT.filter(([re]) => re.test(all)).map(([, label]) => label);
  if (pays.length) notes.unshift(`Payment: ${pays.join(' or ')}${/delivery pe|delivery par|on delivery/.test(all) ? ' on delivery' : ''}`);
  if (specMismatchSnippet) notes.push(`Offered a different spec: "${specMismatchSnippet}"`);
  const moq = parsed.find((l) => isDealer(l) && /\b(minimum|kam se kam|moq)\b/.test(l.lower));
  if (moq) notes.push(`Minimum order: "${moq.say}"`);

  const callback = parsed.some((l) => isDealer(l) && CALLBACK.test(l.lower));
  return finalizeQuote(f, notes, request, { callback });
}

const FACT_FIELDS = ['in_stock', 'qty', 'unit_price', 'gst_included', 'eta_hours', 'brand', 'spec_match'];

/**
 * Fill implied defaults, add derived notes, and decide what needs verifying.
 * Shared by extractQuote and mergeQuotes so both apply the same rules.
 */
export function finalizeQuote(fields, notes, request = {}, { callback = false } = {}) {
  const f = Object.fromEntries(FACT_FIELDS.map((k) => [k, { value: null, confidence: 0, snippet: null, ...fields[k] }]));
  const field = (value, confidence, snippet) => ({ value, confidence, snippet });

  if (f.in_stock.value === false) {
    if (f.qty.value == null) f.qty = field(0, f.in_stock.confidence, f.in_stock.snippet);
  } else if (f.in_stock.value === true) {
    if (f.qty.value == null && request.qty) f.qty = field(request.qty, 0.7, f.in_stock.snippet); // dealer said yes to "N piece chahiye"
    if (f.spec_match.value == null) f.spec_match = field(true, 0.7, f.in_stock.snippet);
    if (f.brand.value == null && request.brand) f.brand = field(request.brand, 0.65, null);
  }
  // The dealer named a different brand from the one asked for: "FAG ka hai, SKF nahi".
  if (f.in_stock.value !== false && f.spec_match.value !== false && request.brand && f.brand.value
      && f.brand.confidence >= 0.8 && f.brand.value.toLowerCase() !== String(request.brand).toLowerCase()) {
    f.spec_match = { ...field(false, f.brand.confidence, f.brand.snippet), reason: 'Different brand' };
  }
  const specReason = f.spec_match.value === false ? f.spec_match.reason ?? 'Different spec' : null;
  const partial = f.in_stock.value === true && f.qty.value != null && request.qty != null && f.qty.value < request.qty;
  // "Busy, call back" with nothing else said is a callback, not an empty quote.
  const status = callback && f.in_stock.value == null && f.unit_price.value == null ? 'callback' : 'quoted';

  const base = notes.filter((n) => !(n.startsWith('Offered a different spec') && f.spec_match.value !== false));
  const derived = [];
  if (status === 'callback') derived.push('Busy, call back');
  if (specReason === 'Different brand') derived.push(`Different brand: ${f.brand.value}, not ${request.brand}`);
  if (partial) derived.push(`Only ${f.qty.value} of ${request.qty}`);
  if (f.in_stock.value === false) derived.push('Out of stock');
  if (f.in_stock.value === true && f.eta_hours.value == null) derived.push('Delivery time not confirmed');

  // Brand only matters if the buyer asked for one or the dealer named one.
  const inStockFields = FACT_FIELDS.filter((k) => k !== 'brand' || request.brand || f.brand.value != null);
  const relevant =
    f.in_stock.value === true ? inStockFields
      : f.in_stock.value === false ? ['in_stock', ...(f.eta_hours.value != null ? ['eta_hours'] : [])]
        : ['in_stock'];
  const verify = status === 'callback' ? [] : relevant
    .filter((k) => f[k].confidence < VERIFY_THRESHOLD)
    .map((k) => ({ field: k, value: f[k].value, confidence: f[k].confidence, snippet: f[k].snippet }));
  const confidence = round2(Math.min(...relevant.map((k) => f[k].confidence)));
  const allNotes = [...base, ...derived];

  return {
    in_stock: f.in_stock.value,
    qty: f.qty.value,
    unit_price: f.unit_price.value,
    gst_included: f.gst_included.value,
    eta_hours: f.eta_hours.value,
    brand: f.brand.value,
    spec_match: f.spec_match.value,
    spec_reason: specReason,
    partial,
    status,
    conditions: allNotes.length ? allNotes.join('; ') : null,
    confidence,
    needs_verify: verify.length > 0,
    evidence: { fields: f, verify, notes: base, status, partial, spec_reason: specReason },
  };
}

/**
 * Merge a follow-up call's quote into the earlier one. For each field the follow-up wins when it
 * has a value at least as confident as before; otherwise the earlier answer stands.
 */
export function mergeQuotes(prev, next, request = {}) {
  if (!prev) return next;
  if (!next) return prev;
  const pf = prev.evidence?.fields ?? {};
  const nf = next.evidence?.fields ?? {};
  const fields = {};
  for (const k of FACT_FIELDS) {
    const p = pf[k] ?? { value: prev[k] ?? null, confidence: prev[k] == null ? 0 : prev.confidence ?? 0.7, snippet: null };
    const n = nf[k] ?? { value: next[k] ?? null, confidence: 0, snippet: null };
    fields[k] = n.value != null && (p.value == null || n.confidence >= p.confidence) ? n : p;
  }
  const notes = [...new Set([...(prev.evidence?.notes ?? []), ...(next.evidence?.notes ?? [])])];
  const callback = next.status === 'callback' || prev.status === 'callback';
  return finalizeQuote(fields, notes, request, { callback });
}
