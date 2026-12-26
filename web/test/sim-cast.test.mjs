import test from 'node:test';
import assert from 'node:assert/strict';
import { castOf, redMissing, unTeal, Casts, N } from '../src/sim/cast.js';
import { uCast, uCastAt, uCastFar } from '../src/satmix.js';

const n = 160, picture = (red) => { const land = new Uint8Array(n * n * 3), hard = new Uint8Array(n * n); for (let k = 0; k < n * n; k++) { const g = 0.15 + 0.4 * ((k * 7919) % 100) / 100; hard[k] = k % 5 === 0 ? 1 : 0; land.set([red(g) * 255, g * 255, g * 230], k * 3); } return [land, hard]; };
const good = (g) => 0.171 + (0.272 * (g - 0.2)) / 0.25;

test('a good picture is left alone, one short of red gets it back', () => {
  const [, d, m] = castOf(...picture(good)); assert.ok(d < 0.005 && m < 0.005, `${d} ${m}`);
  const [, a, b] = castOf(...picture((g) => Math.max(0, good(g) - 0.08))); assert.ok(a > 0.05 && a < 0.09 && b > 0.05 && b < 0.09, `${a} ${b}`);
  assert.equal(castOf(new Uint8Array(n * n * 3), new Uint8Array(n * n)), null);
});

test('no more than was missing, and none in the lights', () => {
  assert.ok(Math.abs(redMissing(0.2, 0.09, 0.06) - 0.09) < 1e-9); assert.ok(Math.abs(redMissing(0.45, 0.09, 0.06) - 0.06) < 1e-9);
  assert.equal(redMissing(0.8, 0.09, 0.06), 0); assert.equal(redMissing(0, 0.09, 0.06), 0);
});

test('squares blend into each other and wrap round the picture', () => {
  const tex = { image: { data: new Uint8Array(N * N * 4) } }, c = new Casts(tex, [1300 * 320 + 10, 1700 * 320 + 10], 320, { uCast, uCastAt, uCastFar }), tiles = [];
  for (let x = 1298; x < 1303; x++) { tiles.push({ tx: x, ty: 1700 }); c.add(x, 1700, [300, x < 1300 ? 0.1 : 0, 0]); }
  assert.equal(c.paint(tiles, [1299, 1700]), true); assert.equal(c.paint(tiles, [1299, 1700]), false); assert.equal(uCast.value, tex); assert.ok(uCastFar.value.x > 0.03);
  const row = tiles.map(({ tx, ty }) => tex.image.data[((ty % N) * N + (tx % N)) * 4]);
  for (let k = 1; k < row.length; k++) assert.ok(row[k] <= row[k - 1], String(row));
  c.paint([{ tx: 1298, ty: 1700 }]); const [r, g] = c.mend([0.1, 0.2, 0.2], -600, 0), red = (x) => c.mend([0.1, 0.2, 0.2], x, 0)[0];
  for (let x = -600; x < 700; x += 10) assert.ok(Math.abs(red(x + 10) - red(x)) < 0.006);          // no line
  assert.ok(r > 0.17 && g === 0.2); assert.equal(c.mend(null, 0, 0), null);
});

test('the colour mean follows replacements and evictions', () => {
  const c = new Casts({}, [0, 0], 320, { uCast, uCastAt, uCastFar });
  for (let i = 0; i < 500; i++) {
    c.add(i, 0, [600, 0.1, 0.1]);
    c.remove(i - 1, 0);
  }
  assert.equal(c.known.size, 1);
  c.add(499, 0, [100, 0, 0]);
  assert.deepEqual(c.mean, [0, 0]);
  c.remove(499, 0);
  assert.equal(c.weight, 0);
});

test('teal ground gets its red back, grass, tarmac and blue paint stay as they are', () => {
  const [r, g, b] = unTeal([0.33, 0.44, 0.38]); assert.ok(r > b && r < g, 'turf: green, then red, then blue');
  const mud = unTeal([0.39, 0.54, 0.64]); assert.ok(mud[0] > mud[1] && mud[1] > mud[2], 'water on a mudflat becomes mud');
  for (const c of [[0.40, 0.48, 0.28], [0.45, 0.45, 0.46], [0.55, 0.45, 0.32], [0.15, 0.35, 0.70]]) assert.deepEqual(unTeal(c), c);
});
