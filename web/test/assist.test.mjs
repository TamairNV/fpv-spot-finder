import { test } from 'node:test';
import assert from 'node:assert/strict';
import { easeDown, steady, under } from '../src/sim/assist.js';
const none = { pitch: 0, roll: 0 };

test('let go and it leans against the way it moves', () => {
  let l = steady([0, 0, -8], [0, 0, -1], none); assert.ok(l.pitch < -0.5 && Math.abs(l.roll) < 1e-9);          // north, facing north: nose up
  l = steady([8, 0, 0], [0, 0, -1], none); assert.ok(l.roll < -0.4 && Math.abs(l.pitch) < 1e-9);                // sliding east, facing north: lean left
  l = steady([8, 0, 0], [1, 0, 0], none); assert.ok(l.pitch < -0.5 && Math.abs(l.roll) < 1e-9);
  assert.deepEqual(Object.values(steady([0, 5, 0], [0, 0, -1], none)).map((v) => v + 0), [0, 0]);
});
test('never against what is asked for', () => { const l = steady([0, 0, -20], [0, 0, -1], { pitch: 0.85, roll: 0 }); assert.equal(l.pitch, 0.85); assert.equal(steady([9, 0, 0], [0, 0, -1], { pitch: 0, roll: 0.85 }).roll, 0.85); });
test('a stick held a little is never turned round', () => { assert.equal(steady([0, 0, -9], [0, 0, -1], { pitch: 0.1, roll: 0 }).pitch, 0); assert.ok(steady([0, 0, -9], [0, 0, -1], { pitch: -0.1, roll: 0 }).pitch < -0.1); });
test('roofs and water are ground too', () => { const w = (roof, water) => ({ groundAt: () => 0, waterAt: () => water, touch: (x, y) => (y < roof ? 1 : 0) }); assert.equal(under(w(-1, NaN), [0, 3, 0]), 3); assert.ok(Math.abs(under(w(10, NaN), [0, 11, 0]) - 1) < 0.5); assert.equal(under(w(-1, 2), [0, 3, 0]), 1); });
test('held down, it lands', () => { assert.equal(easeDown(-7, 50), -7); assert.ok(easeDown(-7, 0.2) > -1.3); assert.equal(easeDown(5, 0), 5); });
