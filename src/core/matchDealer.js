// matchDealer: "Kalpavriksha se le lo" / "कल्पवृक्ष से ले लो" / "pehle wale se le lo" -> dealer.
//
// Speech recognition in hi-IN often returns Devanagari, while dealer names are stored in Latin.
// Both are reduced to a consonant skeleton ("Kalpavriksha" and "कल्पवृक्ष" -> "klpvrks") and compared.

const GENERIC = new Set([
  'house', 'stores', 'store', 'supplies', 'supply', 'co', 'company', 'electricals', 'electrical', 'switchgear',
  'parts', 'power', 'industrial', 'industries', 'transmission', 'bearing', 'bearings', 'seal', 'seals', 'gasket',
  'fictional', 'shree', 'shri', 'sri', 'and', 'traders', 'trading', 'enterprises', 'agencies', 'the',
]);

const DEVANAGARI = {
  'क': 'k', 'ख': 'k', 'ग': 'g', 'घ': 'g', 'ङ': 'n', 'च': 'c', 'छ': 'c', 'ज': 'j', 'झ': 'j', 'ञ': 'n',
  'ट': 't', 'ठ': 't', 'ड': 'd', 'ढ': 'd', 'ण': 'n', 'त': 't', 'थ': 't', 'द': 'd', 'ध': 'd', 'न': 'n',
  'प': 'p', 'फ': 'p', 'ब': 'b', 'भ': 'b', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v',
  'श': 's', 'ष': 's', 'स': 's', 'ह': '', 'ं': 'n', 'ँ': 'n', 'ृ': 'r', 'ऋ': 'r', 'ज़': 'j', 'फ़': 'p', 'क़': 'k', 'ड़': 'd',
};

/** Consonant skeleton of one word, Latin or Devanagari. */
export function skeleton(word) {
  let s = '';
  for (const ch of String(word).normalize('NFC')) {
    if (ch in DEVANAGARI) s += DEVANAGARI[ch];
    else if (/[a-z]/i.test(ch)) s += ch.toLowerCase();
  }
  s = s
    .replace(/x/g, 'ks').replace(/q/g, 'k').replace(/w/g, 'v').replace(/z/g, 'j').replace(/f/g, 'p')
    .replace(/[aeiouh]/g, '')
    .replace(/(.)\1+/g, '$1');
  return s;
}

const words = (text) => String(text ?? '').split(/[^\p{L}\p{M}]+/u).filter(Boolean);
// Exact match for short skeletons ("Nandi" -> "nd"); prefix match once both have 3+ consonants.
const close = (a, b) => (a.length >= 2 && a === b) || (a.length >= 3 && b.length >= 3 && (a.startsWith(b) || b.startsWith(a)));

const TOP_PICK = /\b(pehl[ae]|pahl[ae]|first|top|number\s*(one|1|ek)|sabse\s*upar|best)\b|पहल[ेा]|सबसे ऊपर/i;
// A short yes with no dealer name: "haan", "haan ji le lo", "theek hai", "हाँ, ले लो". A "no" anywhere blocks it.
const PLAIN_YES = /^(?!.*(nahi|nahin|\bno\b|\bmat\b|नहीं|नही|मत))[\s,.!।]*(haan|han|haa|ha|ji|jee|yes|ok|okay|theek|thik|bilkul|हाँ|हां|जी|ठीक|बिल्कुल)(?=$|[^\p{L}\p{M}])[\p{L}\p{M}\s,.!।]{0,30}$/iu;
const INTENT = /\b(le\s*lo|lelo|le\s*lenge|mangwa\w*|mangao|bhejo|bhej\s*do|bhijwa\w*|order|book|final|confirm|wala|wale)\b|ले\s*लो|लेलो|मंगवा|भेजो|भेज\s*दो|ऑर्डर|वाले/i;

/**
 * @param {string} utterance
 * @param {{id:number, name:string}[]} dealers   candidates (e.g. the ranked dealers)
 * @param {{ topPickId?: number }} [opts]
 * @returns {{ dealerId: number, how: 'name'|'top_pick' } | null}
 */
export function matchDealer(utterance, dealers, { topPickId } = {}) {
  const said = words(utterance).map(skeleton).filter((s) => s.length >= 2);
  const scores = dealers.map((d) => {
    const keys = words(d.name).filter((w) => !GENERIC.has(w.toLowerCase())).map(skeleton).filter((s) => s.length >= 2);
    const score = keys.filter((k) => said.some((s) => close(s, k))).length;
    return { id: d.id, score };
  });
  const best = Math.max(0, ...scores.map((s) => s.score));
  const winners = scores.filter((s) => s.score === best);
  if (best > 0 && winners.length === 1) return { dealerId: winners[0].id, how: 'name' };
  // "pehle wale se le lo", or a plain "haan" in reply to "Ganesha se le lun?", means the top pick.
  if (topPickId != null && (TOP_PICK.test(utterance) || PLAIN_YES.test(String(utterance).trim()))) return { dealerId: topPickId, how: 'top_pick' };
  return null;
}

/** True if the utterance sounds like an approval at all ("... se le lo"). */
export function soundsLikeApproval(utterance) {
  return INTENT.test(String(utterance ?? ''));
}
