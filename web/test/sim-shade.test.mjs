import test from 'node:test';
import assert from 'node:assert/strict';
import { blockers, paintShut, yards, TURNS } from '../src/sim/shadeground.js';
import { cleanSettings } from '../src/sim/settings.js';

const house = { base: 0, eave: 6, w: [[0, 0, 6, 10, 0, 6, 10, 8, 6, 0, 8, 6]] };
test('a house shuts out the sky along all four walls, the closing one too', () => {
  const { walls, trees } = blockers({ b: [house, { base: 0, eave: 0.5, w: house.w }], trees: [{ x: 5, z: 40, r: 3 }, { x: 0, z: 0, r: 0.3 }] });
  assert.deepEqual([...walls], [0, 0, 10, 0, 6, 10, 0, 10, 8, 6, 10, 8, 0, 8, 6, 0, 8, 0, 0, 6]);
  assert.deepEqual([...trees], [5, 40, 3]);
});

test('walls and trees out of the picture cost nothing, those in it are drawn once a step', () => {
  const calls = { line: 0, arc: 0 }, g = new Proxy({}, { get: (_, k) => (k === 'lineTo' ? () => calls.line++ : k === 'arc' ? () => calls.arc++ : () => {}), set: () => true });
  const b = blockers({ b: [house], trees: [{ x: 5, z: 40, r: 3 }] });
  paintShut(g, [{ x: 0, z: 0, ...b }, { x: 5000, z: 0, ...b }], 0, 0);
  assert.deepEqual(calls, { line: 20, arc: 3 });
});

test('the ground is painted close to you unless switched off', () => {
  assert.equal(cleanSettings({}).nearPaint, true);
  assert.equal(cleanSettings({ nearPaint: false }).nearPaint, false);
});

test('bare ground is a yard near walls, further round high ones, laid along the nearest', () => {
  const wall = (ax, az, bx, bz, h) => [ax, az, bx, bz, h], list = [{ x: 100, z: 0, walls: Float32Array.from([...wall(-100, -20, -60, -20, 6), ...wall(0, 30, 30, 60, 20)]), trees: [] }];
  const px = 256, span = 256, y = yards(list, 0, 0, px, span), at = (x, z) => { const c = (Math.floor(z + 128) * px + Math.floor(x + 128)) * 2; return [y[c], y[c + 1]]; };
  assert.equal(at(20, -18)[0], 255); assert.equal(at(20, -18)[1], 0);
  assert.equal(at(20, -30)[0], 0, '10 m from a house');
  assert.ok(at(115 - 7, 45 + 7)[0] > 200, '10 m from a tower'); assert.equal(at(115 - 7, 45 + 7)[1], TURNS / 2, '45 degrees');
  assert.equal(at(-100, 100)[0], 0);
  // a house beside a tower: laid along the house where that is nearer, and the tower's yard goes on past it
  const two = yards([{ x: 0, z: 0, walls: Float32Array.from([...wall(-10, 0, 10, 0, 15), ...wall(-40, 4, 40, 8, 6)]), trees: [] }], 0, 0, px, span), of = (x, z) => { const c = (Math.floor(z + 128) * px + Math.floor(x + 128)) * 2; return [two[c], two[c + 1]]; };
  assert.equal(of(0, 5)[1], 2, 'along the house'); assert.ok(of(0, 15)[0] > 200, 'still the yard of the tower');
  // against measuring every wall for every dot
  const R = (s) => () => { s = (s * 16807) % 2147483647; return s / 2147483647; }, r = R(7), W = []; for (let i = 0; i < 60; i++) { const a = r() * 200 - 100, b = r() * 200 - 100; W.push(a, b, a + r() * 30 - 15, b + r() * 30 - 15, r() > 0.5 ? 6 : 15); }
  const got = yards([{ x: 0, z: 0, walls: Float32Array.from(W), trees: [] }], 0, 0, 128, 256); let off = 0;
  for (let i = 0; i < 128; i++) for (let j = 0; j < 128; j++) {
    const x = (j + 0.5) * 2 - 128, z = (i + 0.5) * 2 - 128; let d = 1;
    for (let q = 0; q < W.length; q += 5) { const dx = W[q + 2] - W[q], dz = W[q + 3] - W[q + 1], t = Math.max(0, Math.min(1, ((x - W[q]) * dx + (z - W[q + 1]) * dz) / (dx * dx + dz * dz))); d = Math.min(d, Math.hypot(x - W[q] - t * dx, z - W[q + 1] - t * dz) / (W[q + 4] > 9 ? 26 : 7)); }
    if (Math.abs(got[(i * 128 + j) * 2] - 255 * Math.min(1, (1 - d) / 0.3)) > 12) off++;
  }
  assert.ok(off < 160, `${off} of 16384 dots off`);
});
