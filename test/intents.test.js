import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isYes, isNo, requestReadback, rankingSummary } from '../public/intents.js';

test('isYes / isNo in Hinglish and Devanagari', () => {
  for (const t of ['haan', 'haan, call karo', 'ji', 'theek hai', 'ok', 'हाँ', 'हाँ, कॉल करो', 'बिल्कुल', 'chalo']) assert.ok(isYes(t), t);
  for (const t of ['nahi', 'ruko', 'badlo', 'नहीं', 'haan nahi', '', 'Ganesha se le lo']) assert.ok(!isYes(t), t);
  assert.ok(isNo('nahi, edit karo'));
  assert.ok(isNo('नहीं'));
});

test('request read-back in Hindi asks before calling', () => {
  const r = requestReadback({ part_no: '6205-2RS', brand: 'SKF', qty: 2, needed_by_label: 'Today' });
  assert.equal(r.speak, 'SKF 6205 2RS, दो पीस, आज। डीलरों को कॉल करूँ?');
  assert.equal(r.ask, true);
  assert.equal(requestReadback({ part_no: null }).ask, false);
});

test('ranking summary names the top pick and asks for approval', () => {
  const now = new Date('2026-11-30T05:30:00Z'); // 11:00 IST
  const s = rankingSummary({
    topPick: { dealer_name: 'Shree Ganesha Transmission Stores (Fictional)', unit_price: 385, gst_included: false, eta_hours: 2, brand: 'SKF' },
    ranked: [{}],
  }, { now });
  assert.equal(s.speak, 'सबसे अच्छा: Ganesha। SKF, 385 रुपये प्रति पीस, जीएसटी अलग, 2 घंटे में। Ganesha से ले लूँ?');
  assert.equal(s.name, 'Ganesha');
  const late = rankingSummary({ topPick: { dealer_name: 'Nandi Electricals', unit_price: 240, gst_included: true, eta_hours: 7 }, ranked: [{}] }, { now });
  assert.match(late.speak, /जीएसटी के साथ, आज शाम 6 बजे तक। Nandi से ले लूँ\?$/);
});

test('ranking summary with no complete quote does not ask to order', () => {
  const s = rankingSummary({ topPick: null, ranked: [{}] });
  assert.equal(s.ask, false);
  assert.match(s.speak, /पक्का भाव नहीं/);
});
