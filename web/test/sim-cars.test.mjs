import test from 'node:test';
import assert from 'node:assert/strict';
import { findCars, carGeometry } from '../src/sim/cars.js';
const grey = () => [0.45, 0.45, 0.46], green = () => [0.3, 0.42, 0.22];
const block = (x0, z0, nx, nz, h = 1.5) => { const o = []; for (let i = 0; i < nz; i++) for (let j = 0; j < nx; j++) o.push([x0 + j * 2 + 1, z0 + i * 2 + 1, h]); return o; };
test('one car on tarmac, the same lump on grass stays a bush', () => {
  const c = block(10, 10, 2, 1);
  assert.equal(findCars(c, 2, grey).cars.length, 1);
  const g = findCars(c, 2, green); assert.equal(g.cars.length, 0); assert.equal(g.rest.length, 2);
});
test('a full row of bays is cars side by side, a line along the kerb nose to tail', () => {
  const bay = findCars(block(0, 0, 13, 3), 2, grey).cars, kerb = findCars(block(0, 40, 14, 1), 2, grey).cars;
  assert.ok(bay.length >= 9 && bay.length <= 11, `${bay.length}`); assert.ok(Math.abs(Math.cos(bay[0][2])) < 0.1);
  assert.ok(kerb.length >= 4 && kerb.length <= 6, `${kerb.length}`); assert.ok(Math.abs(Math.sin(kerb[0][2])) < 0.1);
});
test('tall or huge things are not cars; negative coordinates work', () => {
  assert.equal(findCars(block(0, 0, 2, 1, 4), 2, grey).cars.length, 0);
  assert.equal(findCars(block(0, 0, 20, 20), 2, grey).cars.length, 0);
  assert.equal(findCars(block(-30, -30, 2, 1), 2, grey).cars.length, 1);
  assert.ok(carGeometry().getAttribute('position').count > 100);
});
test('surf is not a hedge, a green bank by the sea is', async () => {
  const { isSurf } = await import('../src/sim/cars.js');
  assert.equal(isSurf(1, [0.6, 0.65, 0.66]), true); assert.equal(isSurf(1, [0.2, 0.3, 0.35]), true);
  assert.equal(isSurf(-1.9, [0.28, 0.38, 0.35]), true); assert.equal(isSurf(-1, [0.25, 0.33, 0.18]), false);
  assert.equal(isSurf(2, [0.25, 0.33, 0.18]), false); assert.equal(isSurf(20, [0.6, 0.6, 0.6]), false);
});
