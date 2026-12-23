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

test('grass stands in the colour of the ground: shaded photo grass comes up, tarmac grows none', async () => {
  const { grassColour, simPicture } = await import('../src/satmix.js'), THREE = await import('three'), c = new THREE.Color();
  simPicture(true);
  const lum = (v) => 0.3 * v.r + 0.55 * v.g + 0.15 * v.b, sun = lum(grassColour([0.42, 0.5, 0.3], c)), shade = lum(grassColour([0.15, 0.19, 0.13], c));
  assert.ok(shade > 0.55 * sun && shade < 1.1 * sun, `${shade} ${sun}`);
  assert.equal(grassColour([0.45, 0.45, 0.46], c), null);
  assert.equal(grassColour([0.55, 0.45, 0.32], c), null);
  simPicture(false);
});
