// parseRequest: what the buyer said -> a part request. Rule-based, works offline.
//   "Line 2 ki motor ka bearing gaya, SKF 6205 2RS chahiye, do piece, aaj hi"
//   -> { part_no: '6205-2RS', brand: 'SKF', qty: 2, needed_by: <today 20:00 IST>, ... }

import { PARTS } from '../seed-data.js';
import { findBrand } from './brands.js';
import { tokenize, findNumbers } from './hindiNumbers.js';

const IST_OFFSET_MIN = 330;
const QTY_WORDS = new Set(['piece', 'pieces', 'pcs', 'pc', 'peice', 'nag', 'nos', 'units', 'unit', 'set', 'sets']);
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

const WHEN = [
  { re: /\b(abhi|turant|urgent|emergency|jaldi|asap|fauran)\b|अभी|तुरंत/i, label: 'Right away', at: (n) => toIstIso(new Date(n.getTime() + 2 * 3600000)) },
  { re: /\bkal\s+subah\b|कल सुबह/i, label: 'Tomorrow morning', at: (n) => istAt(n, 10, 1) },
  { re: /\bparso\b|परसों/i, label: 'Day after tomorrow', at: (n) => istAt(n, 18, 2) },
  { re: /\bkal\b|कल/i, label: 'Tomorrow', at: (n) => istAt(n, 18, 1) },
  { re: /\b(shaam|sham)\s+tak\b|शाम तक/i, label: 'This evening', at: (n) => istAt(n, 18, 0) },
  { re: /\baaj\b|\btoday\b|आज/i, label: 'Today', at: (n) => istAt(n, 20, 0) },
];

/**
 * @returns {{ raw_text, part_no, brand, qty, needed_by, needed_by_label, category, description,
 *             machine_context, area, missing: string[] }}
 */
export function parseRequest(text, { now = new Date(), defaultArea = null } = {}) {
  const raw = String(text ?? '').trim();
  const lower = raw.toLowerCase();

  // Part number: longest catalogue match, else a generic bearing designation.
  let part = null;
  for (const p of CATALOG) if (p.res.some((re) => re.test(lower)) && (!part || p.len > part.len)) part = p;
  let partNo = part?.part_no ?? null;
  if (!partNo) {
    const m = /(^|[^a-z0-9])(\d{4,5})[\s-]*(2rs|zz|2z|rs)?(?![a-z0-9])/i.exec(lower);
    if (m) partNo = m[3] ? `${m[2]}-${m[3].toUpperCase()}` : m[2];
  }

  // Quantity: "do piece", "2 nos", "teen nag"
  const tokens = tokenize(raw);
  let qty = null;
  for (const n of findNumbers(tokens)) {
    if (QTY_WORDS.has(tokens[n.end]) && Number.isInteger(n.value) && n.value > 0) qty = n.value;
  }

  const when = WHEN.find((w) => w.re.test(raw));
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
