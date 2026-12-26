import test from 'node:test';
import assert from 'node:assert/strict';
import { gardens, fenceLumps, buildBarrierArrays, parseScene, BOARDS, GARDEN_BRICK } from '../src/scene3d.js';

const lin = (v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4), warm = (h) => lin(h >> 16) / lin(h & 255);

test('garden fences are read in metres, and rubbish is left out', () => {
  const g = gardens([[0, 180, 10, 20, 110, 20], [1, 90, 0, 0, 50, 0], [9, 90, 0, 0, 50, 0], [0, 180, 1], 'x', [0, 0, 0, 0, 9, 9]]);
  assert.deepEqual(g.map((r) => r.k), ['board', 'brick']);
  assert.deepEqual([...g[0].p], [1, 2, 11, 2]); assert.equal(g[0].h, 1.8);
  assert.deepEqual(gardens(undefined), []);
});

test('lumps along a fence go, those beside it and trees behind it stay', () => {
  const g = gardens([[0, 180, 0, 0, 100, 0]]);
  assert.deepEqual([...fenceLumps([[5, 0.9, 1.6], [5, 3, 1.6], [5, 0.2, 4], [-2, 0, 1.5], [9, -1, 1]], g)], [0, 4]);
});

test('the shader can tell board, brick and stone by their colour', () => {
  for (const h of BOARDS) assert.ok(warm(h) > 2.3 && warm(h) < 3.6, h.toString(16));
  for (const h of GARDEN_BRICK) assert.ok(warm(h) > 4.4, h.toString(16));
});

test('a fence stands on the ground as high as it was measured, a thin strip', () => {
  const a = buildBarrierArrays(gardens([[0, 180, 0, 0, 100, 0]]), (x) => x * 0.1).stone, y = [], z = [];
  for (let i = 0; i < a.position.length; i += 3) { y.push(a.position[i + 1] - a.position[i] * 0.1); z.push(Math.abs(a.position[i + 2])); }
  assert.ok(Math.abs(Math.max(...y) - 1.8) < 0.1, Math.max(...y)); assert.ok(Math.max(...z) < 0.06);
  for (let i = 0; i < a.color.length; i += 3) { const r = a.color[i] / a.color[i + 2]; assert.ok(r > 2 && r < 3.8, r); }
});
