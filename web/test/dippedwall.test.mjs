import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRingFacadeSpans, buildWallArrays, footing, WIN_MODE } from '../src/scene3d.js';

const wall = (ring) => ({ t: 'hip', k: 'house', m: 'brick', base: 0, eave: Math.min(...ring.filter((_, i) => i % 3 === 2)), ridge: 8, v: [], f: [], w: [ring] });
const modes = (b) => new Set(Array.from(buildWallArrays([b], () => 0, { n: 160, res: 2, half: 160 }).aWallStyle).filter((_, i) => i % 4 === 0).map((m) => Math.floor(m)));
const box = (...y) => [0, 0, y[0], 0, 9, y[1], 12, 9, y[2], 12, 0, y[3]];

test('one corner measured too low leaves a house its windows', () => {
  assert.ok(modes(wall(box(5, 5, 5, 5))).has(WIN_MODE.NORMAL));
  const dip = [0, 0, 5, 0, 8.6, 5, 0, 9, .8, .4, 9, 5, 12, 9, 5, 12, 0, 5];
  assert.ok(modes(wall(dip)).has(WIN_MODE.NORMAL));
  assert.ok(!modes(wall(box(1.5, 1.5, 1.5, 1.5))).has(WIN_MODE.NORMAL), 'a low one still has none');
});

test('a gable and a lean-to keep the height they had', () => {
  const low = (ring) => buildRingFacadeSpans(ring).map((e) => +e.low.toFixed(2));
  assert.deepEqual(low([0, 0, 5, 0, 4, 8, 0, 8, 5, 10, 8, 5, 10, 0, 5]), [5, 5, 5, 5, 5]);
  const lean = low(box(2.5, 2.5, 5, 5)); assert.deepEqual([lean[0], lean[2]], [2.5, 5]);
  assert.ok(Math.abs(lean[1] - 2.5) <= 1.2);
});

test('floors are counted from the ground along the walls', () => {
  const b = wall(box(6, 6, 6, 6)), fronts = b.w.map((w) => buildRingFacadeSpans(w)), slope = (x0, z0, x1) => Math.min(x0, x1) / 6;          // 0 to 2 m, 1 m in the middle
  assert.equal(footing(b, fronts, () => 0, 6), 0); assert.equal(footing(b, fronts, () => 0.15, 6), 0); assert.equal(footing(b, fronts, () => 0.9, 6), 0.9);
  assert.ok(Math.abs(footing(b, fronts, slope, 6) - 1) < 0.35); assert.ok(footing(b, fronts, () => 5, 6) <= 3.7001, 'room for a window stays');
  const at = (g, more = {}) => { const w = buildWallArrays([{ ...b, ...more }], () => g, { n: 160, res: 2, half: 160 }), uv = w.aWallUV; return Math.max(...Array.from(uv).filter((_, i) => i % 4 === 2)); };
  assert.ok(at(0) - at(1) > 0.9); assert.equal(at(0), at(1, { piece: true }), 'a cut piece must match its other half');
});

test('no front door where the ground is well below or above the floor', () => {
  const b = wall([0, 0, 6, 0, 9, 6, 30, 9, 6, 30, 0, 6]), w = buildWallArrays([b], (x0, z0, x1) => ((x0 + x1) / 2 < 25 ? 1 : 3), { n: 160, res: 2, half: 160, street: (x) => x < -5 });          // a bank at its far end
  const seen = {}, y = w.aWallStyle, n = w.normal;
  for (let q = 0; q < y.length / 4; q++) if (y[q * 4] < 0.5) seen[`${Math.round(n[q * 3]) || 0},${Math.round(n[q * 3 + 2]) || 0}`] = y[q * 4 + 1] < 9;
  assert.deepEqual(seen, { '-1,0': true, '0,1': false, '1,0': false, '0,-1': false });
});

test('glass fronts cut at a square\'s border count their panes from the cut, along the whole front, walls drawn there or not', () => {
  const rim = { x: [-160, 160], z: [-160, 160] }, b = { ...wall([140, 0, 6, 144, 0, 6, 160, 0, 6, 160, 20, 6, 140, 20, 6]), m: 'glass', rim };
  const sort = (more) => { const w = buildWallArrays([{ ...b, ...more }], () => 0, { n: 160, res: 2, half: 160 }), got = new Map(); for (let q = 0; q < w.position.length / 3; q++) if (Math.abs(w.position[q * 3 + 2]) < 0.02 && Math.abs(w.normal[q * 3 + 2]) > 0.9 && w.aWallUV[q * 4 + 1] > 19) got.set(Math.round(w.aWallStyle[q * 4] * 10) / 10, 1); return [...got.keys()]; };
  const one = sort({ cut: rim }), two = sort({});
  assert.equal(one.length, 1); assert.ok(one[0] > 2.1); assert.deepEqual(two, one);
});
