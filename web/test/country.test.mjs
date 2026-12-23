import test from 'node:test';
import assert from 'node:assert/strict';
import { isUS, landRule, setCountry, usVerdicts, words } from '../src/country.js';
import { LEGAL_LABEL } from '../src/shapes.js';

test('no country in the data means Britain, word for word', () => {
  setCountry({});
  assert.equal(isUS(), false);
  assert.equal(LEGAL_LABEL.clear, 'A3 clear');
  assert.equal(LEGAL_LABEL.sub250, 'Sub-250 g only');
  assert.equal(landRule('Open A3'), true);
  assert.equal(landRule('Open A1'), false);
});

test('US data brings US words, and going back brings them back', () => {
  setCountry({ country: 'us' });
  assert.equal(LEGAL_LABEL.clear, 'Open land');
  assert.equal(landRule('Open land'), true);
  assert.doesNotMatch(JSON.stringify(words()), /A3|UK|England|EA /);
  setCountry({ country: 'gb' });
  assert.equal(LEGAL_LABEL.clear, 'A3 clear');
});

test('both countries fill in the same words', () => {
  const gb = Object.keys(setCountry({})), us = Object.keys(setCountry({ country: 'us' }));
  assert.deepEqual(gb.filter((k) => !us.includes(k)), ['small']);   // Britain's under-250 g badge: the US has one rule
  setCountry({});
});

test('a US point gets one verdict for every drone', () => {
  const meta = { country: 'us', legal_codes: { 0: 'open', 2: 'Drones not allowed here', 10: 'ask' }, flag_bits: { 1: 'ask the owner' } };
  assert.deepEqual(usVerdicts(meta, { code: 0, flags: 0 }, []).verdicts.map((v) => v.ok), [true]);
  assert.match(usVerdicts(meta, { code: 2, flags: 0 }, ['Test Park']).verdicts[0].text, /not allowed here \(Test Park\)/);
  assert.deepEqual(usVerdicts(meta, { code: 10, flags: 1 }, []).flags, ['ask the owner']);
});
