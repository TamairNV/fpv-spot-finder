import test from 'node:test';
import assert from 'node:assert/strict';

const kept = new Map([['fpvspots:satmix', '0.4']]);
globalThis.localStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, v) };
const { uSat, setSatMix, cleanMix, setPaint, dropPaint, uPaintAt } = await import('../src/satmix.js');

test('the satellite dial is remembered, stays between none and all, and starts at all of it', () => {
  assert.equal(uSat.value, 0.4);
  assert.equal(setSatMix(1.7), 1);
  assert.equal(setSatMix(-3), 0);
  assert.equal(kept.get('fpvspots:satmix'), '0');
  for (const bad of [null, '', 'x', undefined, NaN]) assert.equal(cleanMix(bad), 1);
});

test('one spot closing does not take the next one\'s painted ground with it', () => {
  const a = {}, b = {};
  setPaint(a, 160); setPaint(b, 200); dropPaint(a);
  assert.deepEqual([uPaintAt.value.x, uPaintAt.value.y], [200, 1]);
  dropPaint(b);
  assert.equal(uPaintAt.value.y, 0);
});
