// parseRequest: what the buyer said -> a part request. Rule-based, works offline.
//   "Line 2 ki motor ka bearing gaya, SKF 6205 2RS chahiye, do piece, aaj hi"
//   -> { part_no: '6205-2RS', brand: 'SKF', qty: 2, needed_by: <today 20:00 IST>, ... }

import { PARTS } from '../seed-data.js';
import { findBrand, KNOWN_BRANDS } from './brands.js';
import { tokenize, findNumbers } from './hindiNumbers.js';
import { toHinglish } from './hinglish.js';

const IST_OFFSET_MIN = 330;
const QTY_WORDS = new Set(['piece', 'pieces', 'pcs', 'pc', 'peice', 'nag', 'nos', 'units', 'unit', 'set', 'sets']);
// Nouns a bare quantity can sit in front of: "3 bearings", "do belt".
const PART_NOUNS = new Set(['bearing', 'bearings', 'belt', 'belts', 'seal', 'seals', 'oil', 'contactor', 'contactors', 'part', 'parts']);
const CATEGORY_WORDS = [
  ['bearings', /\bbearing|\bबेयरिंग/i],
  ['belts', /\bbelt|\bपट्टा|\bबेल्ट/i],
  ['seals', /\bseal|\boil seal|\bसील/i],
  ['contactors', /\bcontactor|\bकॉन्टैक्टर/i],
];

/** Regex that finds a catalogue part number in speech: separators optional, "x" may be "*" or "×". */
function partPattern(partNo) {
  const chars = partNo.toLowerCase().replace(/[^a-z0-9]/g, '');
  let src = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    const prevDigit = /\d/.test(chars[i - 1] ?? '');
    const nextDigit = /\d/.test(chars[i + 1] ?? '');
    src += c === 'x' && prevDigit && nextDigit ? '\\s*[x*×]\\s*' : c;
    if (i < chars.length - 1 && !(c === 'x' && prevDigit && nextDigit)) src += '[\\s\\-]*';
  }
  return new RegExp(`(^|[^a-z0-9])${src}(?![a-z0-9])`, 'i');
}
// Seals are often said by size alone ("35x52x7"), without the "TC" profile prefix.
const aliases = (partNo) => [partNo, ...(/^TC\s+/i.test(partNo) ? [partNo.replace(/^TC\s+/i, '')] : [])];
const CATALOG = PARTS.map((p) => ({
  ...p,
  res: aliases(p.part_no).map(partPattern),
  len: p.part_no.replace(/[^a-z0-9]/gi, '').length,
}));

/** ISO string with +05:30 for an IST wall-clock time `dayOffset` days from `now`. */
function istAt(now, hour, dayOffset = 0) {
  const ist = new Date(now.getTime() + IST_OFFSET_MIN * 60000);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  const d = ist.getUTCDate() + dayOffset;
  const utc = new Date(Date.UTC(y, m, d, hour) - IST_OFFSET_MIN * 60000);
  return toIstIso(utc);
}
function toIstIso(date) {
  const ist = new Date(date.getTime() + IST_OFFSET_MIN * 60000);
  return ist.toISOString().replace(/\.\d{3}Z$/, '+05:30');
}

const WEEKDAYS = [
  ['Sunday', /\bsunday\b|\bravivar\b|रविवार/i], ['Monday', /\bmonday\b|\bsomvar\b|सोमवार/i],
  ['Tuesday', /\btuesday\b|\bmangalvar\b|मंगलवार/i], ['Wednesday', /\bwednesday\b|\bbudhvar\b|बुधवार/i],
  ['Thursday', /\bthursday\b|\bguruvar\b|गुरुवार/i], ['Friday', /\bfriday\b|\bshukravar\b|शुक्रवार/i],
  ['Saturday', /\bsaturday\b|\bshanivar\b|शनिवार/i],
];
/** Days from `now` (IST) to the coming weekday `dow`; the same weekday means next week. */
function daysUntil(now, dow) {
  const today = new Date(now.getTime() + IST_OFFSET_MIN * 60000).getUTCDay();
  return ((dow - today + 7) % 7) || 7;
}

const WHEN = [
  { re: /\b(abhi|turant|urgent|urgently|emergency|jaldi|asap|fauran|now)\b|अभी|तुरंत/i, label: 'Right away', at: (n) => toIstIso(new Date(n.getTime() + 2 * 3600000)) },
  { re: /\bkal\s+subah\b|\btomorrow\s+morning\b|कल सुबह/i, label: 'Tomorrow morning', at: (n) => istAt(n, 10, 1) },
  { re: /\bparso\b|परसों/i, label: 'Day after tomorrow', at: (n) => istAt(n, 18, 2) },
  { re: /\bkal\b|\btomorrow\b|कल/i, label: 'Tomorrow', at: (n) => istAt(n, 18, 1) },
  { re: /\b(shaam|sham)\s+tak\b|\bby\s+(this\s+|the\s+)?evening\b|शाम तक/i, label: 'This evening', at: (n) => istAt(n, 18, 0) },
  { re: /\baaj\b|\btoday\b|आज/i, label: 'Today', at: (n) => istAt(n, 20, 0) },
  ...WEEKDAYS.map(([label, re], dow) => ({ re, label, at: (n) => istAt(n, 18, daysUntil(n, dow)) })),
];

/** A stated deadline beats a bare urgency word: "urgently, by tomorrow morning" -> tomorrow morning. */
function findWhen(text) {
  const [urgent, ...dated] = WHEN;
  return dated.find((w) => w.re.test(text)) ?? (urgent.re.test(text) ? urgent : null);
}
// Words that can follow a trailing quantity: "FAG 6205 2RS do", "6205 do chahiye".
const AFTER_QTY = new Set(['chahiye', 'chahie', 'chaiye', 'hi', 'please', 'urgent', 'urgently', 'asap', 'jaldi', 'turant', 'abhi', 'aaj', 'kal', 'today', 'tomorrow', 'now']);

/**
 * Speech recognition often spaces out digits ("6 2 0 5"). Join runs of single digits separated by
 * spaces only, never across a comma. A final "2" right before "RS"/"Z" stays apart so
 * "6 2 0 5 2 RS" becomes "6205 2 RS" (6205-2RS), not "62052 RS".
 */
export function joinSpacedDigits(text) {
  return String(text ?? '').replace(/(?<![\d.])\d(?:[ \t]+\d)+(?![\d.])(?=([ \t]*)([a-z]*))/gi, (run, _sp, after) => {
    const digits = run.replace(/[ \t]+/g, '');
    if (/^(rs|z|zz)$/i.test(after ?? '') && digits.length >= 5 && digits.endsWith('2')) return `${digits.slice(0, -1)} 2`;
    return digits;
  });
}

/**
 * @returns {{ raw_text, part_no, brand, qty, needed_by, needed_by_label, category, description,
 *             machine_context, area, missing: string[] }}
 */
export function parseRequest(text, { now = new Date(), defaultArea = null } = {}) {
  const raw = String(text ?? '').trim();
  // Devanagari -> Hinglish (as extractQuote does), then rejoin spaced-out digits. Part numbers and
  // quantities are read from this; brand, deadline, category and machine still read the raw words.
  const norm = joinSpacedDigits(toHinglish(raw));
  const lower = norm.toLowerCase();

  // Part number: longest catalogue match, else a generic bearing designation.
  let part = null;
  let partRe = null;
  for (const p of CATALOG) {
    const re = p.res.find((r) => r.test(lower));
    if (re && (!part || p.len > part.len)) { part = p; partRe = re; }
  }
  let partNo = part?.part_no ?? null;
  const GENERIC_PART = /(^|[^a-z0-9])(\d{4,5})[\s-]*(2rs|zz|2z|rs)?(?![a-z0-9])/i;
  if (!partNo) {
    const m = GENERIC_PART.exec(lower);
    if (m) { partNo = m[3] ? `${m[2]}-${m[3].toUpperCase()}` : m[2]; partRe = GENERIC_PART; }
  }
  // The spoken part number becomes '§' so none of its digits is read as a quantity
  // ("A 42 belt" is not 42 belts, "35 x 52 x 7 paanch piece" is 5).
  const qtyText = partRe ? lower.replace(partRe, (m, lead) => `${lead} § `) : lower;

  // Quantity: "do piece", "2 nos", "teen nag" (and "दो पीस", "तीन नग" after normalising).
  // Clause by clause: the tokenizer drops commas, and "6205, 2 piece" must not read as one number.
  // Digits that are the part number itself become '§' so they never merge into a quantity
  // ("6205 do piece" is 2, not 6205). "x2" is split so the 2 can be read.
  const partDigits = new Set(String(partNo ?? '').match(/\d+/g) ?? []);
  const partBody = new Set([...partDigits].filter((d) => d.length >= 3)); // "6205", not the "2" of 2RS
  const clauses = qtyText.split(/[,;]+/).map((c) => {
    const tokens = tokenize(c.replace(/\bx(\d{1,4})\b/gi, 'x $1')).map((t) => (partBody.has(t) ? '§' : t));
    return { tokens, numbers: findNumbers(tokens) };
  });
  let qty = null;
  for (const { tokens, numbers } of clauses) {
    for (const n of numbers) {
      if (QTY_WORDS.has(tokens[n.end]) && Number.isInteger(n.value) && n.value > 0) qty = n.value;
    }
  }
  // Otherwise a bare number right before the brand, the part number or a part noun
  // ("Need 3 SKF 6305 ZZ bearings" -> 3, "चार SKF 6205 बेयरिंग" -> 4), after "x" ("x2"),
  // or right after the part at the end of a clause ("FAG 6205 2RS do").
  if (qty == null) {
    const isBrand = (t) => KNOWN_BRANDS.some((b) => b.re.test(t ?? ''));
    const isPart = (t) => t === '§' || PART_NOUNS.has(t);
    outer: for (const { tokens, numbers } of clauses) for (const n of numbers) {
      if (!Number.isInteger(n.value) || n.value <= 0 || n.value > 10000 || n.range) continue;
      const prev = tokens[n.start - 1];
      const next = tokens[n.end];
      if (['line', 'machine', 'mc', 'no', 'number'].includes(prev)) continue; // "Line 2 bearing" is a place, not a count
      const beforePart = PART_NOUNS.has(next) || isBrand(next) || next === '§' || (partDigits.size > 0 && partDigits.has(next));
      const timesN = prev === 'x' && !/^\d/.test(tokens[n.start - 2] ?? '');
      const trailing = isPart(prev) && (next == null || AFTER_QTY.has(next));
      if (beforePart || timesN || trailing) {
        qty = n.value;
        break outer;
      }
    }
  }

  const when = findWhen(raw);
  const category = part?.category ?? CATEGORY_WORDS.find(([, re]) => re.test(raw))?.[0] ?? null;
  const machine = /\b((?:line|machine|m\/c|mc)\s*(?:no\.?\s*)?\d+[^,.;]*)/i.exec(raw)?.[1]?.trim() ?? null;

  const out = {
    raw_text: raw,
    part_no: partNo,
    brand: findBrand(raw),
    qty,
    needed_by: when ? when.at(now) : null,
    needed_by_label: when?.label ?? null,
    category,
    description: part?.description ?? null,
    machine_context: machine,
    area: defaultArea,
  };
  out.missing = ['part_no', 'qty', 'needed_by'].filter((k) => out[k] == null);
  return out;
}
