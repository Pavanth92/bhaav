import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHindiNumber, tokenize, findNumbers } from '../src/core/hindiNumbers.js';

const cases = [
  ['saadhe chhe sau', 650],
  ['pachaas', 50],
  ['hazaar', 1000],
  ['ek hazaar', 1000],
  ['dedh hazaar', 1500],
  ['dhai sau', 250],
  ['do hazaar paanch sau', 2500],
  ['ek hazaar do sau pachaas', 1250],
  ['sawa sau', 125],
  ['paune do sau', 175],
  ['saadhe teen', 3.5],
  ['char sau', 400],
  ['1,200', 1200],
  ['₹650', 650],
  ['2 hazaar', 2000],
];

for (const [text, value] of cases) {
  test(`"${text}" -> ${value}`, () => assert.equal(parseHindiNumber(text), value));
}

test('a range like "do teen ghante" keeps the upper bound and is marked', () => {
  const [n] = findNumbers(tokenize('do teen ghante'));
  assert.equal(n.value, 3);
  assert.equal(n.range, true);
});

test('"GST ke saath" is not read as 60', () => {
  assert.equal(parseHindiNumber('700 GST ke saath'), 700);
  assert.equal(findNumbers(tokenize('GST ke saath')).length, 0);
});

test('part numbers are masked so their digits are not numbers', () => {
  assert.deepEqual(tokenize('SKF 6205-2RS hai'), ['skf', '§', 'hai']);
  assert.deepEqual(tokenize('LC1D09M7 aur 35x52x7'), ['§', 'aur', '§']);
});
