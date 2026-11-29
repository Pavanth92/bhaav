// Hindi / Hinglish number parsing for dealer speech, e.g.
//   "saadhe chhe sau" -> 650, "pachaas" -> 50, "dedh hazaar" -> 1500,
//   "do hazaar paanch sau" -> 2500, "sawa sau" -> 125, "paune do sau" -> 175,
//   "do teen ghante" -> 3 (a range; we keep the upper bound), "1,200" -> 1200.

export const UNIT_WORDS = {
  ek: 1, ik: 1, one: 1,
  do: 2, two: 2,
  teen: 3, three: 3,
  char: 4, chaar: 4, four: 4,
  paanch: 5, panch: 5, paach: 5, five: 5,
  chhe: 6, chhah: 6, chah: 6, chheh: 6, chhai: 6, six: 6,
  saat: 7, seven: 7,
  aath: 8, aat: 8, eight: 8,
  nau: 9, nine: 9,
  das: 10, ten: 10,
  gyarah: 11, gyara: 11, barah: 12, bara: 12, terah: 13, chaudah: 14, pandrah: 15,
  solah: 16, satrah: 17, atharah: 18, unnis: 19,
  bees: 20, bis: 20, pachchees: 25, pachees: 25, tees: 30, paintees: 35,
  chalis: 40, chaalis: 40, paintalis: 45,
  pachaas: 50, pachas: 50, pachchas: 50, pachpan: 55,
  // "saath" (60) is deliberately missing: it usually means "with" ("GST ke saath").
  sattar: 70, pachattar: 75, assi: 80, assee: 80, nabbe: 90, nabbey: 90,
};

/** Added to the next number: saadhe chhe = 6.5, sawa do = 2.25, paune do = 1.75. */
export const FRACTION_PREFIXES = { saadhe: 0.5, sadhe: 0.5, saade: 0.5, sade: 0.5, sawa: 0.25, sava: 0.25, paune: -0.25, pone: -0.25 };

/** Stand-alone fractional numbers. */
export const FRACTION_WORDS = { dedh: 1.5, derh: 1.5, dhai: 2.5, dhaai: 2.5, adhai: 2.5, aadha: 0.5, adha: 0.5, aadhe: 0.5 };

export const MULTIPLIERS = {
  sau: 100, hundred: 100,
  hazaar: 1000, hazar: 1000, hajar: 1000, hajaar: 1000, thousand: 1000,
  lakh: 100000, lac: 100000,
};

const isDigit = (t) => /^\d[\d,]*(?:\.\d+)?$/.test(t);

export function tokenKind(t) {
  if (isDigit(t)) return 'digit';
  if (t in UNIT_WORDS) return 'unit';
  if (t in FRACTION_WORDS) return 'fraction';
  if (t in FRACTION_PREFIXES) return 'prefix';
  if (t in MULTIPLIERS) return 'mult';
  return null;
}

/**
 * Lower-case tokens. Words mixing letters and digits (part numbers like 6205-2RS, LC1D09M7,
 * 35x52x7) become '§' so their digits are never read as prices or quantities.
 */
export function tokenize(text) {
  const cleaned = String(text ?? '')
    .toLowerCase()
    .replace(/\b(?=[a-z0-9-]*\d)(?=[a-z0-9-]*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*\b/g, ' § ')
    .replace(/₹/g, ' ₹ ')
    .replace(/\/-/g, ' rs ')
    .replace(/%/g, ' percent ');
  return cleaned.match(/§|₹|\d[\d,]*(?:\.\d+)?|[a-z&]+/g) ?? [];
}

/** Evaluate one run of number tokens. Returns null if it isn't a number. */
export function evaluate(tokens) {
  let total = 0;
  let current = 0;
  let pending = null;
  let prev = null;
  let range = false;
  let seen = false;
  let hasDigit = false;
  let hasMult = false;

  for (const t of tokens) {
    const kind = tokenKind(t);
    if (kind === 'digit' || kind === 'unit') {
      let v = kind === 'digit' ? Number.parseFloat(t.replace(/,/g, '')) : UNIT_WORDS[t];
      if (kind === 'digit') hasDigit = true;
      if (pending !== null) { v += pending; pending = null; }
      if (prev === 'unit' && current > 0) { range = true; current = Math.max(current, v); }
      else current += v;
      prev = 'unit';
      seen = true;
    } else if (kind === 'fraction') {
      current += FRACTION_WORDS[t];
      prev = 'unit';
      seen = true;
    } else if (kind === 'prefix') {
      pending = FRACTION_PREFIXES[t];
      prev = 'prefix';
    } else if (kind === 'mult') {
      const m = MULTIPLIERS[t];
      const base = current || (pending !== null ? 1 + pending : 1);
      pending = null;
      if (m >= 1000) { total += base * m; current = 0; } else current = base * m;
      prev = 'mult';
      hasMult = true;
      seen = true;
    } else {
      return null;
    }
  }
  if (!seen) return null;
  return { value: total + current, range, hasDigit, hasMult };
}

/** Find every number in a token list: [{ value, start, end, range, hasDigit, hasMult }]. */
export function findNumbers(tokens) {
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    if (!tokenKind(tokens[i])) { i++; continue; }
    let j = i;
    while (j < tokens.length && tokenKind(tokens[j])) j++;
    // Trailing prefixes ("... sawa") aren't numbers on their own.
    let end = j;
    while (end > i && tokenKind(tokens[end - 1]) === 'prefix') end--;
    const ev = end > i ? evaluate(tokens.slice(i, end)) : null;
    if (ev) out.push({ ...ev, start: i, end });
    i = j;
  }
  return out;
}

/** Convenience: first number in a phrase, or null. "saadhe chhe sau" -> 650. */
export function parseHindiNumber(text) {
  return findNumbers(tokenize(text))[0]?.value ?? null;
}
