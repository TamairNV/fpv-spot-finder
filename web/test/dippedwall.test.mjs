import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRingFacadeSpans, buildWallArrays, WIN_MODE } from '../src/scene3d.js';

const wall = (ring) => ({ t: 'hip', k: 'house', m: 'brick', base: 0, eave: Math.min(...ring.filter((_, i) => i % 3 === 2)), ridge: 8, v: [], f: [], w: [ring] });
const modes = (b) => new Set(Array.from(buildWallArrays([b], () => 0, { n: 160, res: 2, half: 160 }).aWallStyle).filter((_, i) => i % 4 === 0).map((m) => Math.floor(m)));
const box = (...y) => [0, 0, y[0], 0, 9, y[1], 12, 9, y[2], 12, 0, y[3]];

test('one corner measured too low leaves a house its windows', () => {
  assert.ok(modes(wall(box(5, 5, 5, 5))).has(WIN_MODE.NORMAL));
  const dip = [0, 0, 5, 0, 8.6, 5, 0, 9, .8, .4, 9, 5, 12, 9, 5, 12, 0, 5];
  assert.ok(modes(wall(dip)).has(WIN_MODE.NORMAL));
  assert.ok(!modes(wall(box(1.9, 1.9, 1.9, 1.9))).has(WIN_MODE.NORMAL), 'a low one still has none');
});

test('a gable and a lean-to keep the height they had', () => {
  const low = (ring) => buildRingFacadeSpans(ring).map((e) => +e.low.toFixed(2));
  assert.deepEqual(low([0, 0, 5, 0, 4, 8, 0, 8, 5, 10, 8, 5, 10, 0, 5]), [5, 5, 5, 5, 5]);
  const lean = low(box(2.5, 2.5, 5, 5)); assert.deepEqual([lean[0], lean[2]], [2.5, 5]);
  assert.ok(Math.abs(lean[1] - 2.5) <= 1.2);
});
