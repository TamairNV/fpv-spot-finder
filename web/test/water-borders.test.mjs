import test from 'node:test';
import assert from 'node:assert/strict';
import { dipped, buildTile } from '../src/sim/tilebuild.js';
import { needs, sharing } from '../scripts/water_borders.mjs';

const gn = 65, size = 320, flat = () => new Array(gn * gn).fill(500);
// a river 20 m wide along the west side of the eastern square; the western one has no water at all
const river = []; for (let i = 0; i < 160; i++) river.push(i, 0, 10);
const bed = flat().map((v, k) => (k % gn < 4 ? 200 : v)), west = { v: 1, size: 32000, src: 3, g: flat() }, east = { v: 1, size: 32000, src: 3, g: bed, water: river };
const lowered = (raw) => { const g = Float32Array.from(raw.g, (v) => v / 100); dipped(g, gn, size, raw.water); return g; };

test('a point on the border belongs to two squares, a corner to four', () => {
  assert.deepEqual(sharing(10, 20, gn), [[0, 0, 10, 20]]);
  assert.deepEqual(sharing(10, 64, gn), [[0, 0, 10, 64], [1, 0, 10, 0]]);
  assert.deepEqual(sharing(0, 5, gn), [[0, 0, 0, 5], [0, 1, 64, 5]]);          // row 0 is the north side
  assert.equal(sharing(64, 0, gn).length, 4);
});

test('the square beside a river gets its border down to the river bed, and only there', () => {
  const g = { '5_5': lowered(west), '6_5': lowered(east) }, edge = (k) => g[k] || null, w = needs('5_5', gn, edge);
  assert.equal(w.length / 2, gn);
  for (let q = 0; q < w.length; q += 2) { assert.equal(w[q] % gn, gn - 1); assert.ok(Math.abs(w[q + 1] / 100 - g['6_5'][w[q] - gn + 1]) < 0.006); }
  assert.deepEqual(needs('6_5', gn, edge), []);          // the lower one has nothing to learn
  assert.deepEqual(needs('5_5', gn, (k) => (k === '5_5' ? g[k] : null)), []);          // nobody next door
});

test('the page builds both sides equally deep', () => {
  const g = { '5_5': lowered(west), '6_5': lowered(east) }, how = { uv: [0.5, 1 / 320, 0, 0.5, 0, -1 / 320], rgb: () => [0.4, 0.4, 0.4] };
  const a = buildTile({ ...west, dip: needs('5_5', gn, (k) => g[k] || null) }, how).g, b = buildTile(east, how).g;
  for (let i = 0; i < gn; i++) assert.ok(Math.abs(a[i * gn + gn - 1] - b[i * gn]) < 0.03);
  assert.equal(a[30 * gn + 60], 5);
});
