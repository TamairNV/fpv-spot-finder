import test from 'node:test';
import assert from 'node:assert/strict';
import { calmRoof } from '../src/calmroof.js';
const grid = (h) => { const v = [], f = [], n = 9; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) v.push(j * 2, h(i, j), i * 2); for (let i = 0; i < n - 1; i++) for (let j = 0; j < n - 1; j++) { const a = i * n + j; f.push(a, a + n, a + 1, a + 1, a + n, a + n + 1); } return { v, f, w: [[0, h(0, 0), 0, 16, h(0, 8), 0, 16, h(8, 8), 16]] }; };
test('spikes come down, ordinary roofs and churches are left alone', () => {
  const spiky = (i, j) => 8 + ((i * 7 + j * 13) % 5 === 0 ? 14 : (i + j) % 2);
  const a = grid(spiky); assert.equal(calmRoof({ ...a, base: 0 }), true);
  const y = a.v.filter((_, q) => q % 3 === 1); assert.ok(Math.max(...y) - Math.min(...y) <= 5, `${Math.max(...y)} ${Math.min(...y)}`); assert.ok(a.w[0][1] <= Math.max(...y));
  assert.equal(calmRoof({ ...grid(spiky), k: 'church' }), false);
  assert.equal(calmRoof(grid((i, j) => 12 - Math.abs(4 - i) * 1.6)), false);       // a gable
  assert.equal(calmRoof(grid((i, j) => (j > 4 ? 18 : 8))), false);                 // two heights with one clean step
  assert.equal(calmRoof(grid((i, j) => 30 - Math.abs(4 - i) * 7)), false);         // a tall A-frame
  assert.ok(a.v.every(Number.isFinite));
});
test('crumbs of roof join the piece next to them, a tower keeps its height', () => {
  const v = [], f = [], sq = (x, z, s, y, y0) => { const c = [[x, z], [x + s, z], [x + s, z + s], [x, z + s]], a = v.length / 3; c.forEach(([p, q]) => v.push(p, y, q)); f.push(a, a + 2, a + 1, a, a + 3, a + 2); const b = v.length / 3; c.forEach(([p, q]) => v.push(p, y, q)); c.forEach(([p, q]) => v.push(p, y0, q)); for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; f.push(b + i, b + j, b + 4 + i, b + j, b + 4 + j, b + 4 + i); } };
  sq(0, 0, 20, 8, 8); sq(4, 4, 8, 30, 8); sq(16, 16, 2, 25, 8);
  assert.equal(calmRoof({ v, f, w: [], base: 0 }), true);
  const y = v.filter((_, q) => q % 3 === 1); assert.ok(y.includes(30)); assert.ok(!y.includes(25)); assert.deepEqual(y.slice(20, 24), [8, 8, 8, 8]);        // the tower's foot stays put assert.ok(y.every(Number.isFinite));
});
