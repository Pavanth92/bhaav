// Brand names we recognise in speech, from the parts catalogue plus common Indian-market brands.
import { PARTS } from '../seed-data.js';

const EXTRA = ['NBC', 'ZKL', 'Koyo', 'NACHI', 'L&T', 'ABB', 'Schneider', 'Siemens', 'Lauritz Knudsen', 'Havells', 'C&S', 'Dunlop', 'Bando'];

export const KNOWN_BRANDS = (() => {
  const names = new Set([...PARTS.flatMap((p) => p.common_brands), ...EXTRA]);
  const seen = new Set();
  const out = [];
  for (const name of names) {
    const short = name.replace(/\s*\(.*\)$/, '').replace(/ Electric$/, '');
    if (seen.has(short.toLowerCase())) continue;
    seen.add(short.toLowerCase());
    const esc = short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/&/g, '\\s*&\\s*');
    out.push({ name: short, re: new RegExp(`(^|[^a-z])${esc.toLowerCase()}([^a-z]|$)`, 'i') });
  }
  return out;
})();

/** Last brand mentioned in the text, or null. */
export function findBrand(text) {
  const lower = String(text ?? '').toLowerCase();
  let best = null;
  let bestAt = -1;
  for (const b of KNOWN_BRANDS) {
    const m = b.re.exec(lower);
    if (m && m.index > bestAt) { best = b.name; bestAt = m.index; }
  }
  return best;
}
