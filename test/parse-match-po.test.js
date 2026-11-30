import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRequest } from '../src/core/parseRequest.js';
import { matchDealer, skeleton, soundsLikeApproval } from '../src/core/matchDealer.js';
import { purchaseOrderText, waLink, waNumber } from '../src/core/po.js';
import { DEALERS } from '../src/seed-data.js';

const NOW = new Date('2026-11-29T05:30:00Z'); // 11:00 IST
const dealers = DEALERS.map((d, i) => ({ id: i + 1, ...d }));

test('parses the brief example', () => {
  const r = parseRequest('Line 2 ki motor ka bearing gaya, SKF 6205 2RS chahiye, do piece, aaj hi', { now: NOW });
  assert.equal(r.part_no, '6205-2RS');
  assert.equal(r.brand, 'SKF');
  assert.equal(r.qty, 2);
  assert.equal(r.needed_by, '2026-11-29T20:00:00+05:30');
  assert.equal(r.category, 'bearings');
  assert.equal(r.machine_context, 'Line 2 ki motor ka bearing gaya');
  assert.deepEqual(r.missing, []);
});

test('parses contactors, belts and seals from the catalogue', () => {
  assert.equal(parseRequest('LC1D18M7 contactor teen nag kal subah tak', { now: NOW }).part_no, 'LC1D18M7');
  assert.equal(parseRequest('A 42 belt, 4 pcs', { now: NOW }).part_no, 'A42');
  assert.equal(parseRequest('oil seal 35x52x7 paanch piece', { now: NOW }).part_no, 'TC 35x52x7');
});

test('"kal subah" and "turant" become deadlines', () => {
  assert.equal(parseRequest('6205 ek piece kal subah', { now: NOW }).needed_by, '2026-11-30T10:00:00+05:30');
  assert.equal(parseRequest('6205 ek piece turant', { now: NOW }).needed_by, '2026-11-29T13:00:00+05:30');
});

test('missing fields are listed', () => {
  assert.deepEqual(parseRequest('bearing chahiye', { now: NOW }).missing, ['part_no', 'qty', 'needed_by']);
});

test('generic bearing numbers outside the catalogue still parse', () => {
  assert.equal(parseRequest('NBC 6305 ZZ ek piece', { now: NOW }).part_no, '6305-ZZ');
});

test('skeleton: Latin and Devanagari agree', () => {
  assert.equal(skeleton('Kalpavriksha'), skeleton('कल्पवृक्ष'));
  assert.equal(skeleton('Vishwakarma'), skeleton('विश्वकर्मा'));
  assert.equal(skeleton('Tungabhadra'), skeleton('तुंगभद्रा'));
});

for (const [said, id] of [
  ['Kalpavriksha se le lo', 1],
  ['कल्पवृक्ष से ले लो', 1],
  ['Ganesha se le lo', 2],
  ['नंदी वाले से ले लो', 3],
  ['tungabhadra se mangwa lo', 4],
  ['Rajdhani wale se', 5],
  ['विश्वकर्मा से ले लो', 6],
]) {
  test(`matchDealer: "${said}" -> dealer ${id}`, () => assert.equal(matchDealer(said, dealers)?.dealerId, id));
}

test('matchDealer: "pehle wale se le lo" picks the top pick', () => {
  assert.deepEqual(matchDealer('pehle wale se le lo', dealers, { topPickId: 4 }), { dealerId: 4, how: 'top_pick' });
});

test('matchDealer: no match or ambiguous -> null', () => {
  assert.equal(matchDealer('kuch bhi', dealers), null);
  assert.equal(matchDealer('pehle wale se le lo', dealers), null);
});

test('soundsLikeApproval', () => {
  assert.ok(soundsLikeApproval('Ganesha se le lo'));
  assert.ok(soundsLikeApproval('गणेश से ले लो'));
  assert.ok(!soundsLikeApproval('rate kya hai'));
});

test('waNumber: digits only, no plus', () => {
  assert.equal(waNumber('+91 98765 43210'), '919876543210');
  assert.throws(() => waNumber('123'));
});

const PO_ARGS = {
  orderId: 7,
  request: { part_no: '6205-2RS', brand: 'SKF', qty: 2, raw_text: 'x' },
  dealer: { name: 'Test Dealer', phone: '+91 98765 43210' },
  quote: { unit_price: 385, gst_included: false, eta_hours: 2, brand: 'SKF', conditions: 'Cash on delivery' },
  date: new Date('2026-11-29T05:30:00Z'),
};

test('PO text is bilingual and computes landed total', () => {
  const t = purchaseOrderText({ ...PO_ARGS, simulated: false });
  assert.match(t, /Purchase Order \/ खरीद आदेश\* PO-7/);
  assert.match(t, /Item \/ सामान: SKF 6205-2RS/);
  assert.match(t, /Qty \/ मात्रा: 2 pcs/);
  assert.match(t, /Total \/ कुल: ₹908\.60/);
  assert.match(t, /within 2 h \/ 2 घंटे में/);
  assert.doesNotMatch(t, /SIMULATED/);
});

test('simulated PO is marked as such', () => {
  assert.match(purchaseOrderText({ ...PO_ARGS, simulated: true }), /^\[SIMULATED DEMO ORDER/);
});

test('waLink URL-encodes the text', () => {
  const link = waLink('+91 98765 43210', 'PO / खरीद आदेश');
  assert.equal(link, `https://wa.me/919876543210?text=${encodeURIComponent('PO / खरीद आदेश')}`);
});

test('matchDealer: a plain yes approves the top pick', () => {
  for (const said of ['haan', 'haan ji, le lo', 'theek hai', 'हाँ, ले लो', 'ok']) {
    assert.deepEqual(matchDealer(said, dealers, { topPickId: 2 }), { dealerId: 2, how: 'top_pick' }, said);
  }
  assert.equal(matchDealer('nahi', dealers, { topPickId: 2 }), null);
  assert.equal(matchDealer('haan nahi', dealers, { topPickId: 2 }), null);
  assert.equal(matchDealer('haan', dealers), null, 'no top pick, no approval');
  assert.equal(matchDealer('haan Kalpavriksha se le lo', dealers, { topPickId: 2 }).dealerId, 1, 'a name beats the top pick');
});

// ---- parser gaps: English time words, Devanagari qty, spaced digits

test('English: bare number before the brand, part or noun is the quantity', () => {
  const r = parseRequest('Need 3 SKF 6305 ZZ bearings', { now: NOW });
  assert.equal(r.qty, 3);
  assert.equal(r.part_no, '6305-ZZ');
  assert.equal(r.brand, 'SKF');
  assert.equal(parseRequest('need 2 bearings 6205 2RS', { now: NOW }).qty, 2, 'the 2 of 2RS does not block it');
  assert.equal(parseRequest('Need 5 A42 belts', { now: NOW }).qty, 5);
  assert.equal(parseRequest('need 6 LC1D18M7 contactors', { now: NOW }).qty, 6);
  assert.equal(parseRequest('Line 2 bearing gaya, SKF 6205 2RS chahiye', { now: NOW }).qty, null, '"Line 2" is not a quantity');
});

test('English deadline words', () => {
  const at = (t) => parseRequest(`SKF 6205 2RS 2 pieces ${t}`, { now: NOW });
  assert.equal(at('today').needed_by, '2026-11-29T20:00:00+05:30');
  for (const w of ['now', 'urgently', 'urgent', 'asap']) assert.equal(at(w).needed_by_label, 'Right away', w);
  assert.equal(at('now').needed_by, '2026-11-29T13:00:00+05:30');
  assert.equal(at('tomorrow').needed_by, '2026-11-30T18:00:00+05:30');
  assert.equal(at('tomorrow morning').needed_by, '2026-11-30T10:00:00+05:30');
  assert.equal(at('by evening').needed_by, '2026-11-29T18:00:00+05:30');
  assert.equal(at('by evening').needed_by_label, 'This evening');
});

test('Devanagari quantity: "दो पीस", "तीन नग" and a bare "चार"', () => {
  const r = parseRequest('मुझे SKF 6205 2RS के दो पीस चाहिए आज ही', { now: NOW });
  assert.equal(r.qty, 2);
  assert.equal(r.part_no, '6205-2RS');
  assert.equal(r.needed_by_label, 'Today');
  assert.equal(r.raw_text, 'मुझे SKF 6205 2RS के दो पीस चाहिए आज ही', 'raw text keeps what was said');
  assert.equal(parseRequest('तीन नग 6205 2RS कल सुबह', { now: NOW }).qty, 3);
  assert.equal(parseRequest('चार SKF 6205 2RS बेयरिंग', { now: NOW }).qty, 4);
});

test('spaced digits are joined before part matching, never across a comma', async () => {
  const { joinSpacedDigits } = await import('../src/core/parseRequest.js');
  assert.equal(joinSpacedDigits('6 2 0 5'), '6205');
  assert.equal(joinSpacedDigits('6 2, 0 5'), '62, 05');
  assert.equal(joinSpacedDigits('6 2 0 5 2 RS'), '6205 2 RS', 'the 2 of 2RS stays apart');
  assert.equal(joinSpacedDigits('6205 2RS do piece'), '6205 2RS do piece', 'nothing to join');
  assert.equal(parseRequest('SKF 6 2 0 5 2 RS do piece', { now: NOW }).part_no, '6205-2RS');
  assert.equal(parseRequest('LC 1 D 1 8 M 7 contactor', { now: NOW }).part_no, 'LC1D18M7');
  const c = parseRequest('bearing 6 2 0 5, 2 piece', { now: NOW });
  assert.equal(c.part_no, '6205');
  assert.equal(c.qty, 2, 'the comma keeps the quantity separate');
});

// ---- external review: parser cases (part_no, qty, needed_by_label)
for (const [said, part, qty, label] of [
  ['NSK 6205 do piece shaam tak', '6205', 2, 'This evening'],
  ['6205 2 piece', '6205', 2, undefined],
  ['FAG 6205 2RS do', '6205-2RS', 2, undefined],
  ['do 6205 bearing', '6205', 2, undefined],
  ['skf 6205-2rs x2 urgent', '6205-2RS', 2, 'Right away'],
  ['need two 6205 2RS bearings today', '6205-2RS', 2, 'Today'],
  ['Need 3 SKF 6305 ZZ bearings urgently, by tomorrow morning', '6305-ZZ', 3, 'Tomorrow morning'],
  ['I need 10 A42 belts by Friday', 'A42', 10, 'Friday'],
  ['मुझे 6205 बेयरिंग चाहिए, तीन पीस, कल तक', '6205', 3, 'Tomorrow'],
  ['मुझे SKF 6205 2RS के दो पीस चाहिए आज ही', '6205-2RS', 2, 'Today'],
  ['bearing chahiye 6 2 0 5 wala, teen piece', '6205', 3, undefined],
]) {
  test(`review parser: "${said}"`, () => {
    const r = parseRequest(said, { now: NOW });
    assert.equal(r.part_no, part, 'part_no');
    assert.equal(r.qty, qty, 'qty');
    if (label !== undefined) assert.equal(r.needed_by_label, label, 'needed_by_label');
  });
}

test('review parser: "by Friday" is the coming Friday, 18:00 IST', () => {
  // NOW is Sunday 29 Nov 2026
  assert.equal(parseRequest('I need 10 A42 belts by Friday', { now: NOW }).needed_by, '2026-12-04T18:00:00+05:30');
});

test('review approval: "mangwao", "bhejo" and "order karo" sound like approval', () => {
  for (const said of ['Tungabhadra se mangwao', 'Nandi se bhejo', 'Nandi wala order karo']) {
    assert.ok(soundsLikeApproval(said), said);
  }
  assert.equal(matchDealer('Tungabhadra se mangwao', dealers)?.dealerId, 4);
  assert.equal(matchDealer('Nandi se bhejo', dealers)?.dealerId, 3);
});
