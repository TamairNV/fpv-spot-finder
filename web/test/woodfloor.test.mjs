import test from 'node:test';
import assert from 'node:assert/strict';
import { canopy } from '../src/sim/shadeground.js';
import { growth, FERN, SHOOT, STICK } from '../src/sim/woodfloor.js';

const px = 128, span = 256, at = (o, x, z) => o[Math.floor((z + 128) / 2) * px + Math.floor((x + 128) / 2)];

test('a wood has a floor of its own, street trees and single trees keep the lawn', () => {
  const wood = [], row = [];
  for (let x = -40; x <= 40; x += 6) for (let z = -40; z <= 40; z += 6) wood.push(x, z, 3.6);
  for (let x = -120; x <= 120; x += 9) row.push(x, 90, 4);
  const o = canopy([{ x: 0, z: 0, trees: Float32Array.from(wood) }, { x: 0, z: 0, trees: Float32Array.from(row) }, { x: 90, z: -80, trees: Float32Array.of(0, 0, 6) }], 0, 0, px, span);
  assert.equal(at(o, 0, 0), 255); assert.equal(at(o, 68, 0), 0); assert.ok(at(o, 0, 90) < 50, `${at(o, 0, 90)}`); assert.equal(at(o, 90, -80), 0);
});

test('the picture lies the same way as the squares and is the same wherever its middle is', () => {
  const trees = []; for (let x = 0; x < 40; x += 4) for (let z = 0; z < 24; z += 4) trees.push(x, z, 3.5);
  const list = [{ x: 30, z: -60, trees: Float32Array.from(trees) }], a = canopy(list, 0, 0, px, span), b = canopy(list, 20, -40, px, span);
  assert.equal(at(a, 50, -48), 255); assert.equal(at(a, 50, 48), 0); assert.equal(at(b, 30, -8), 255);
  // moved on by any distance: the same place keeps its value, but for what a dot's width makes
  const fine = (o, x, z) => o[Math.floor((z + 128) * 4) * 1024 + Math.floor((x + 128) * 4)], was = canopy(list, 0, 0, 1024, span);
  for (const [mx, mz] of [[29, 0], [7, 13], [-31, 44]]) { const c = canopy(list, mx, mz, 1024, span); for (let x = 10; x < 90; x += 5) for (let z = -80; z < -20; z += 5) assert.ok(Math.abs(fine(was, x, z) - fine(c, x - mx, z - mz)) <= 1, `${x} ${z}`); }
});

test('what grows there never changes, needs the canopy, and is of all three kinds', () => {
  const seen = [0, 0, 0]; let none = 0;
  for (let i = -100; i < 100; i++) for (let j = -100; j < 100; j++) {
    const g = growth(i, j, i * 0.95, j * 0.95, 1);
    assert.deepEqual(g, growth(i, j, i * 0.95, j * 0.95, 1)); assert.equal(growth(i, j, i * 0.95, j * 0.95, 0.2), null);
    if (g) { seen[g[0]]++; assert.ok(g[1] >= 0 && g[1] <= 1 && g[4] > 0.2 && g[4] < 2); } else none++;
  }
  assert.ok(seen[FERN] > 4000 && seen[SHOOT] > 1500 && seen[STICK] > 800 && none > 10000, `${seen} ${none}`);
});
