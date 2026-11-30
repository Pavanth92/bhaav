// rank: order dealer quotes for one request.
//
// Priority (strict), by tier first:
//   3  exact spec, full quantity in stock
//   2  in stock but partial quantity, or a different brand of the same part
//   1  not in stock (or not known, e.g. "busy, call back")
//   0  a different spec (variant) altogether
// then exact spec > in stock (full qty > partial > none) > lowest ETA > lowest landed price.
// Landed price = unit_price × qty, plus GST (default 18%) when GST is not included.
// An incomplete quote is never ranked first: if the best-sorted quote is incomplete, the best
// complete in-stock quote is moved to the top. If there is none, topPick is null.

export const DEFAULT_GST_RATE = 0.18;

const truthy = (v) => v === true || v === 1;

/** Missing anything the buyer needs to decide: stock, price, GST basis, ETA, spec. */
export function isComplete(q) {
  return truthy(q.in_stock) && q.unit_price != null && q.eta_hours != null && q.gst_included != null && q.spec_match != null;
}

/** unit_price × qty, +GST if excluded or unknown. null without a price. */
export function landedPrice(q, { qty, gstRate = DEFAULT_GST_RATE } = {}) {
  if (q.unit_price == null) return null;
  const n = qty ?? q.qty ?? 1;
  const factor = truthy(q.gst_included) ? 1 : 1 + gstRate;
  return Math.round(q.unit_price * n * factor * 100) / 100;
}

function stockScore(q, requestedQty) {
  if (!truthy(q.in_stock)) return 0;
  if (requestedQty != null && q.qty != null && q.qty < requestedQty) return 1;
  return 2;
}

/** Why a quote isn't a full exact match ("Different brand", "Only 1 of 2", …). DB rows keep it in evidence. */
const specReasonOf = (q) => q.spec_reason ?? q.evidence?.spec_reason ?? (q.spec_match === false || q.spec_match === 0 ? 'Different spec' : null);

function tier(q, requestedQty) {
  const reason = specReasonOf(q);
  if (reason && reason !== 'Different brand') return 0;
  if (!truthy(q.in_stock)) return 1;
  if (reason === 'Different brand' || stockScore(q, requestedQty) === 1) return 2;
  return 3;
}

export function reasonFor(q, requestedQty) {
  if ((q.status ?? q.evidence?.status) === 'callback') return 'Busy, call back';
  const spec = specReasonOf(q);
  if (spec) return spec;
  if (q.in_stock === false || q.in_stock === 0) return 'Out of stock';
  if (stockScore(q, requestedQty) === 1) return `Only ${q.qty} of ${requestedQty}`;
  return null;
}

/**
 * @param {object[]} quotes  quote objects (extractQuote output or DB rows), any extra keys kept
 * @param {{ requestedQty?: number, gstRate?: number }} [opts]
 * @returns {{ ranked: object[], topPick: object|null }}
 *   each ranked item = { ...quote, rank, landed_price, complete, reason }
 */
export function rank(quotes, { requestedQty, gstRate = DEFAULT_GST_RATE } = {}) {
  const items = quotes.map((q, i) => ({
    ...q,
    landed_price: landedPrice(q, { qty: requestedQty, gstRate }),
    complete: isComplete(q),
    reason: reasonFor(q, requestedQty),
    _tier: tier(q, requestedQty),
    _i: i,
  }));

  const inf = (v) => (v == null ? Infinity : v);
  items.sort((a, b) =>
    (b._tier - a._tier) ||
    (truthy(b.spec_match) - truthy(a.spec_match)) ||
    (stockScore(b, requestedQty) - stockScore(a, requestedQty)) ||
    (inf(a.eta_hours) - inf(b.eta_hours)) ||
    (inf(a.landed_price) - inf(b.landed_price)) ||
    ((b.confidence ?? 0) - (a.confidence ?? 0)) ||
    (a._i - b._i)
  );

  if (items.length && !items[0].complete) {
    const k = items.findIndex((x) => x.complete);
    if (k > 0) items.unshift(...items.splice(k, 1));
  }

  const ranked = items.map(({ _i, _tier, ...rest }, idx) => ({ ...rest, rank: idx + 1 }));
  const topPick = ranked[0]?.complete ? ranked[0] : null;
  return { ranked, topPick };
}

