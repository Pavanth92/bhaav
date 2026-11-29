// Voice intents and spoken prompts for the buyer page. Plain ES module with no dependencies,
// so the browser and node:test import the same code.

const YES = /(^|[^\p{L}])(haan|han|haa|ha|ji|jee|yes|yeah|ok|okay|theek|thik|bilkul|chalo|sahi|kar\s*do|karo|call\s*karo|lagao|हाँ|हां|जी|ठीक|बिल्कुल|बिलकुल|चलो|करो|कर\s*दो|लगाओ|सही)(?=$|[^\p{L}])/iu;
const NO = /(^|[^\p{L}])(nahi|nahin|nai|no|mat|ruko|ruk\s*jao|badlo|edit|galat|नहीं|नही|मत|रुको|बदलो|गलत)(?=$|[^\p{L}])/iu;

/** "haan, call karo" -> true. A "no" anywhere wins over a "yes". */
export function isYes(text) {
  const t = String(text ?? '').trim();
  return Boolean(t) && YES.test(t) && !NO.test(t);
}

export function isNo(text) {
  return NO.test(String(text ?? ''));
}

const WHEN_HI = {
  'Right away': 'अभी',
  'Tomorrow morning': 'कल सुबह तक',
  'Day after tomorrow': 'परसों तक',
  Tomorrow: 'कल तक',
  'This evening': 'आज शाम तक',
  Today: 'आज',
};
const QTY_HI = ['', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ', 'दस'];

const shortName = (n) =>
  String(n ?? '').replace(/\s*\(Fictional\)$/, '').split(/\s+/).find((w) => w && !/^(shree|shri|sri)$/i.test(w)) ?? '';

/** Read the parsed request back and ask before calling anyone. Devanagari for a hi-IN voice. */
export function requestReadback(d) {
  if (!d?.part_no) {
    return { speak: 'पार्ट नंबर समझ नहीं आया। एक बार फिर बोलिए।', text: 'Part number not understood. Say it again, or tap Edit.', ask: false };
  }
  const part = [d.brand, String(d.part_no).replace(/-/g, ' ')].filter(Boolean).join(' ');
  const qty = d.qty ? `, ${QTY_HI[d.qty] ?? d.qty} पीस` : '';
  const when = d.needed_by_label && WHEN_HI[d.needed_by_label] ? `, ${WHEN_HI[d.needed_by_label]}` : '';
  return {
    speak: `${part}${qty}${when}। डीलरों को कॉल करूँ?`,
    text: 'Say “haan, call karo” to call dealers, or “nahi” to edit.',
    ask: true,
  };
}

function etaHi(h, now = new Date()) {
  if (h == null) return null;
  if (h <= 4) return `${Math.round(h * 2) / 2 === 0.5 ? 'आधे' : Math.round(h * 2) / 2} घंटे में`;
  const IST = 330 * 60000;
  const at = new Date(now.getTime() + h * 3600000 + IST);
  const today = new Date(now.getTime() + IST);
  const day = Math.round((Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()) - Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) / 86400000);
  const hour = at.getUTCHours() + (at.getUTCMinutes() >= 30 ? 1 : 0);
  const part = hour < 12 ? 'सुबह' : hour < 16 ? 'दोपहर' : hour < 20 ? 'शाम' : 'रात';
  const dayWord = day <= 0 ? 'आज' : day === 1 ? 'कल' : day === 2 ? 'परसों' : `${day} दिन में`;
  return `${dayWord} ${part} ${((hour + 11) % 12) + 1} बजे तक`;
}

/**
 * The ranked answer, said out loud, ending with the approval question.
 * @param {{ topPick: object|null, ranked: object[] }} ranking
 */
export function rankingSummary(ranking, { now = new Date() } = {}) {
  const top = ranking?.topPick;
  if (!top) {
    const n = ranking?.ranked?.length ?? 0;
    return {
      speak: n ? 'अभी किसी डीलर का पूरा पक्का भाव नहीं मिला। किसी से दोबारा पूछ लूँ?' : 'किसी डीलर से भाव नहीं मिला।',
      text: n ? 'No dealer gave a complete quote yet. Use Ask again on a dealer card.' : 'No dealer quoted.',
      ask: false,
      name: null,
    };
  }
  const name = shortName(top.dealer_name);
  const gst = top.gst_included === true ? 'जीएसटी के साथ' : top.gst_included === false ? 'जीएसटी अलग' : '';
  const eta = etaHi(top.eta_hours, now);
  const brand = top.brand ? `${top.brand}, ` : '';
  const parts = [`${brand}${top.unit_price} रुपये प्रति पीस`, gst, eta].filter(Boolean).join(', ');
  return {
    speak: `सबसे अच्छा: ${name}। ${parts}। ${name} से ले लूँ?`,
    text: `Best: ${name}. Say “haan” to order from ${name}, or say another dealer’s name.`,
    ask: true,
    name,
  };
}
