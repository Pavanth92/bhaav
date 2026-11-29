// toHinglish: Devanagari speech-recognition output -> the Latin Hinglish our extractor reads.
//   "हाँ जी, स्टॉक में है। तीन सौ पचासी रुपये, जीएसटी अलग" -> "haan ji, stock mein hai. 3 sau 85 rupaye, gst alag"
// Known words use a dictionary; Hindi number words become digits (except एक/दो, which also mean
// "a"/"give" and stay as words); anything else is transliterated letter by letter.

const DEV = /[ऀ-ॿ]/;

const WORDS_RAW = {
  'है': 'hai', 'हैं': 'hain', 'हाँ': 'haan', 'हां': 'haan', 'हा': 'haan', 'जी': 'ji', 'जी हाँ': 'ji haan',
  'नहीं': 'nahi', 'नही': 'nahi', 'ना': 'na', 'मत': 'mat',
  'खत्म': 'khatam', 'ख़त्म': 'khatam', 'स्टॉक': 'stock', 'स्टोक': 'stock', 'माल': 'maal', 'में': 'mein', 'मे': 'mein',
  'मिल': 'mil', 'मिलेगा': 'milega', 'मिलेगी': 'milegi', 'जाएगा': 'jayega', 'जायेगा': 'jayega', 'जाएगी': 'jayegi',
  'हो': 'ho', 'होगा': 'hoga', 'होगी': 'hogi', 'रखा': 'rakha', 'उपलब्ध': 'available', 'अवेलेबल': 'available', 'रेडी': 'ready',
  'रुपये': 'rupaye', 'रुपए': 'rupaye', 'रूपए': 'rupaye', 'रूपये': 'rupaye', 'रुपया': 'rupaye', 'रुपैया': 'rupaye',
  'रेट': 'rate', 'दाम': 'daam', 'कीमत': 'keemat', 'प्राइस': 'price', 'पड़ेगा': 'padega', 'लगेगा': 'lagega', 'लगेगी': 'lagegi',
  'जीएसटी': 'gst', 'टैक्स': 'tax', 'अलग': 'alag', 'एक्स्ट्रा': 'extra', 'एक्स्ट्रा।': 'extra', 'साथ': 'saath', 'के': 'ke', 'का': 'ka', 'की': 'ki',
  'मिला': 'mila', 'मिलाके': 'milake', 'मिलाकर': 'milakar', 'सहित': 'sahit', 'शामिल': 'shamil', 'इंक्लूडिंग': 'including', 'प्लस': 'plus',
  'घंटे': 'ghante', 'घंटा': 'ghanta', 'घंटों': 'ghanton', 'घण्टे': 'ghante', 'मिनट': 'minat', 'दिन': 'din', 'हफ्ते': 'hafte', 'हफ़्ते': 'hafte', 'हफ्ता': 'hafta',
  'कल': 'kal', 'सुबह': 'subah', 'शाम': 'shaam', 'तक': 'tak', 'परसों': 'parso', 'दोपहर': 'dopahar', 'रात': 'raat', 'आज': 'aaj', 'बजे': 'baje',
  'अभी': 'abhi', 'तुरंत': 'turant', 'फ़ौरन': 'fauran', 'फौरन': 'fauran', 'जल्दी': 'jaldi', 'थोड़ी': 'thodi', 'देर': 'der',
  'पक्का': 'pakka', 'बता': 'bata', 'सकता': 'sakta', 'सकते': 'sakte', 'पता': 'pata', 'बताऊंगा': 'bata dunga', 'बता दूंगा': 'bata dunga',
  'पीस': 'piece', 'नग': 'nag', 'प्रति': 'per', 'पर': 'par', 'ओपन': 'open', 'सील': 'seal', 'बेयरिंग': 'bearing', 'बेल्ट': 'belt',
  'भेज': 'bhej', 'भेजूंगा': 'bhejunga', 'दूंगा': 'dunga', 'दूँगा': 'dunga', 'देंगे': 'denge', 'दे': 'de', 'देता': 'deta', 'हूँ': 'hoon', 'हूं': 'hoon',
  'पहुंचा': 'pahuncha', 'पहुँचा': 'pahuncha', 'आएगा': 'aayega', 'आयेगा': 'aayega', 'आ': 'aa', 'जाएगा।': 'jayega',
  'ठीक': 'theek', 'सही': 'sahi', 'बिल्कुल': 'bilkul', 'बिलकुल': 'bilkul', 'कंफर्म': 'confirm', 'कन्फर्म': 'confirm', 'ओके': 'ok',
  'कैश': 'cash', 'नकद': 'nakad', 'यूपीआई': 'upi', 'एडवांस': 'advance', 'उधार': 'udhaar', 'क्रेडिट': 'credit', 'डिलीवरी': 'delivery',
  'ब्रांड': 'brand', 'दूसरा': 'dusra', 'दूसरी': 'dusri', 'सिमिलर': 'similar', 'एग्जैक्ट': 'exact', 'एक्जैक्ट': 'exact', 'मॉडल': 'model', 'टाइप': 'type',
  'कम': 'kam', 'से': 'se', 'कम से कम': 'kam se kam', 'मिनिमम': 'minimum', 'और': 'aur', 'या': 'ya', 'तो': 'toh', 'भी': 'bhi', 'वाला': 'wala', 'वाले': 'wale',
  'एसकेएफ': 'SKF', 'एनबीसी': 'NBC', 'एफएजी': 'FAG', 'एनएसके': 'NSK', 'एनटीएन': 'NTN', 'टिमकेन': 'Timken', 'फेनर': 'Fenner', 'गेट्स': 'Gates',
  'श्नाइडर': 'Schneider', 'सीमेंस': 'Siemens', 'एबीबी': 'ABB', 'हैवेल्स': 'Havells',
  // number scaffolding
  'सौ': 'sau', 'हज़ार': 'hazaar', 'हजार': 'hazaar', 'लाख': 'lakh',
  'साढ़े': 'saadhe', 'साढे': 'saadhe', 'सवा': 'sawa', 'पौने': 'paune', 'डेढ़': 'dedh', 'डेढ': 'dedh', 'ढाई': 'dhai', 'आधा': 'aadha', 'आधे': 'aadhe',
  'एक': 'ek', 'दो': 'do',
};

const NUMBERS_RAW = [
  ['तीन', 3], ['चार', 4], ['पाँच', 5], ['पांच', 5], ['छह', 6], ['छः', 6], ['छे', 6], ['सात', 7], ['आठ', 8], ['नौ', 9], ['दस', 10],
  ['ग्यारह', 11], ['बारह', 12], ['तेरह', 13], ['चौदह', 14], ['पंद्रह', 15], ['पन्द्रह', 15], ['सोलह', 16], ['सत्रह', 17], ['अठारह', 18], ['उन्नीस', 19],
  ['बीस', 20], ['इक्कीस', 21], ['बाईस', 22], ['तेईस', 23], ['चौबीस', 24], ['पच्चीस', 25], ['छब्बीस', 26], ['सत्ताईस', 27], ['अट्ठाईस', 28], ['उनतीस', 29],
  ['तीस', 30], ['इकतीस', 31], ['बत्तीस', 32], ['तैंतीस', 33], ['चौंतीस', 34], ['पैंतीस', 35], ['छत्तीस', 36], ['सैंतीस', 37], ['अड़तीस', 38], ['उनतालीस', 39],
  ['चालीस', 40], ['इकतालीस', 41], ['बयालीस', 42], ['तैंतालीस', 43], ['चवालीस', 44], ['पैंतालीस', 45], ['छियालीस', 46], ['सैंतालीस', 47], ['अड़तालीस', 48], ['उनचास', 49],
  ['पचास', 50], ['इक्यावन', 51], ['बावन', 52], ['तिरेपन', 53], ['चौवन', 54], ['पचपन', 55], ['छप्पन', 56], ['सत्तावन', 57], ['अट्ठावन', 58], ['उनसठ', 59],
  ['साठ', 60], ['इकसठ', 61], ['बासठ', 62], ['तिरेसठ', 63], ['चौंसठ', 64], ['पैंसठ', 65], ['छियासठ', 66], ['सड़सठ', 67], ['अड़सठ', 68], ['उनहत्तर', 69],
  ['सत्तर', 70], ['इकहत्तर', 71], ['बहत्तर', 72], ['तिहत्तर', 73], ['चौहत्तर', 74], ['पचहत्तर', 75], ['छिहत्तर', 76], ['सतहत्तर', 77], ['अठहत्तर', 78], ['उन्यासी', 79],
  ['अस्सी', 80], ['इक्यासी', 81], ['बयासी', 82], ['तिरासी', 83], ['चौरासी', 84], ['पचासी', 85], ['छियासी', 86], ['सत्तासी', 87], ['अट्ठासी', 88], ['नवासी', 89],
  ['नब्बे', 90], ['इक्यानवे', 91], ['बानवे', 92], ['तिरानवे', 93], ['चौरानवे', 94], ['पचानवे', 95], ['छियानवे', 96], ['सत्तानवे', 97], ['अट्ठानवे', 98], ['निन्यानवे', 99],
];

const WORDS = new Map(Object.entries(WORDS_RAW).map(([k, v]) => [k.normalize('NFC'), v]));
const NUMBERS = new Map(NUMBERS_RAW.map(([k, v]) => [k.normalize('NFC'), String(v)]));

// ---- letter-by-letter fallback
const CONS = {
  'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
  'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
  'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h', 'ळ': 'l',
};
const NUKTA = { 'ड': 'r', 'ढ': 'rh', 'ज': 'z', 'फ': 'f', 'क': 'q', 'ख': 'kh', 'ग': 'g' };
const VOWELS = { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ऋ': 'ri', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऑ': 'o' };
const MATRAS = { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'ृ': 'ri', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ॉ': 'o' };
const NUKTA_SIGN = '़';
const VIRAMA = '्';

export function translitWord(word) {
  const chars = [...word];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch in CONS) {
      let c = CONS[ch];
      if (chars[i + 1] === NUKTA_SIGN) { c = NUKTA[ch] ?? c; i++; }
      const next = chars[i + 1];
      if (next === VIRAMA) { out += c; i++; }
      else if (next in MATRAS) { out += c + MATRAS[next]; i++; }
      else out += c + 'a';
    } else if (ch in VOWELS) out += VOWELS[ch];
    else if (ch === 'ं' || ch === 'ँ') out += 'n';
    else if (ch === 'ः') out += 'h';
    else if (ch === NUKTA_SIGN || ch === VIRAMA) continue;
    else out += ch;
  }
  // Hindi drops the final inherent vowel: "कल" -> "kal", not "kala".
  return out.length > 2 && out.endsWith('a') && !out.endsWith('aa') && /[^aeiou]a$/.test(out) ? out.slice(0, -1) : out;
}

/** Convert Devanagari words to Latin Hinglish; Latin text passes through unchanged. */
export function toHinglish(text) {
  const s = String(text ?? '');
  if (!DEV.test(s)) return s;
  return s
    .normalize('NFC')
    .replace(/[।॥]/g, '.')
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/[ऀ-ॿ]+/g, (w) => WORDS.get(w) ?? NUMBERS.get(w) ?? translitWord(w));
}
