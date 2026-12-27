import test from 'node:test';
import assert from 'node:assert/strict';
import { blockers, paintShut } from '../src/sim/shadeground.js';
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
