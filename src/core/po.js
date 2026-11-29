// Purchase order text (Hindi + English) and the WhatsApp click-to-chat link.
//
// Link format from WhatsApp's own help page (read 2026-11-29):
//   https://faq.whatsapp.com/5913398998672934
//   "https://wa.me/<number>" with the number "in international format", omitting
//   "any zeroes, brackets, or dashes"; pre-filled text via "?text=" URL-encoded.

import { landedPrice, DEFAULT_GST_RATE } from './rank.js';

const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 })}`;

function istDate(d = new Date()) {
  return d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });
}

/** Digits only, country code first, no plus sign. */
export function waNumber(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '').replace(/^00/, '');
  if (digits.length < 8) throw new Error(`Phone number too short for WhatsApp: ${phone}`);
  return digits;
}

export function waLink(phone, text) {
  return `https://wa.me/${waNumber(phone)}?text=${encodeURIComponent(text)}`;
}

/**
 * @param {{ orderId:number, request:object, dealer:object, quote:object, simulated:boolean, date?:Date, gstRate?:number }} p
 */
export function purchaseOrderText({ orderId, request, dealer, quote, simulated, date = new Date(), gstRate = DEFAULT_GST_RATE }) {
  const qty = request.qty ?? quote.qty ?? 1;
  const item = [quote.brand ?? request.brand, request.part_no].filter(Boolean).join(' ') || request.raw_text;
  const total = landedPrice(quote, { qty, gstRate });
  const gstLine =
    quote.gst_included === true ? 'GST included / GST सहित'
      : quote.gst_included === false ? `+ GST ${Math.round(gstRate * 100)}% / GST अलग`
        : 'GST to confirm / GST की पुष्टि करें';
  const eta = quote.eta_hours != null ? `within ${quote.eta_hours} h / ${quote.eta_hours} घंटे में` : 'to confirm / पुष्टि करें';

  const lines = [
    ...(simulated ? ['[SIMULATED DEMO ORDER — not a real purchase]', ''] : []),
    `*Purchase Order / खरीद आदेश* PO-${orderId}`,
    `Date / तारीख: ${istDate(date)}`,
    `To / प्रति: ${dealer.name}`,
    '',
    `Item / सामान: ${item}`,
    `Qty / मात्रा: ${qty} pcs / ${qty} पीस`,
    ...(quote.unit_price != null ? [`Rate / दर: ${inr(quote.unit_price)} per piece / प्रति पीस (${gstLine})`] : []),
    ...(total != null ? [`Total / कुल: ${inr(total)}`] : []),
    `Delivery / डिलीवरी: ${eta}`,
    ...(quote.conditions ? [`Terms / शर्तें: ${quote.conditions}`] : []),
    '',
    'Please confirm and dispatch. / कृपया पुष्टि करें और माल भेजें।',
  ];
  return lines.join('\n');
}
