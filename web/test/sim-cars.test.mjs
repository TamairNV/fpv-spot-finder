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
  const box = (k) => { const g = carGeometry(k); g.computeBoundingBox(); return [g.boundingBox, g.getAttribute('position').count / 3]; }, [near, n0] = box(0);
  for (const k of [1, 2]) { const [far, n] = box(k); assert.ok(n < n0 * (k > 1 ? 0.2 : 0.5), `${n} of ${n0}`); for (const e of ['x', 'y', 'z']) assert.ok(Math.abs(far.max[e] - near.max[e]) < 0.05 && Math.abs(far.min[e] - near.min[e]) < 0.11, `${k} ${e}`); }          // the same size
});
test('surf is not a hedge; a hedge is not surf', async () => {
  const { isSurf, byWater } = await import('../src/sim/cars.js'), sea = byWater((x) => x > 120), dry = byWater(() => false);
  assert.equal(sea(-200, 0), false);
  assert.equal(isSurf(0, 0, -1.9, [0.28, 0.38, 0.35], sea), true); assert.equal(isSurf(0, 0, 1, [0.6, 0.65, 0.66], sea), true);
  assert.equal(isSurf(0, 0, -1, [0.25, 0.36, 0.18], sea), false);       // green, by the water
  assert.equal(isSurf(0, 0, 1, [0.2, 0.21, 0.2], dry), false);          // a shaded hedge on low ground, no water about
  assert.equal(isSurf(0, 0, 3, [0.2, 0.21, 0.2], sea), false);          // above the tide
});

test('beside water and under a bridge a car needs a road or a car park', async () => {
  const { realCar } = await import('../src/sim/cars.js'), { carRoom, MINOR, WALK, PARK } = await import('../src/sim/roads.js');
  const room = carRoom([{ kind: MINOR, w: 5.6, p: [-100, 0, 100, 0] }, { kind: WALK, w: 2, p: [-100, 40, 100, 40] }, { kind: PARK, w: 0, p: [20, 20, 60, 20, 60, 36, 20, 36] }], 320);
  const at = { room, wet: (x, z) => z > 45, under: (x) => x < -80 };
  assert.ok(realCar([0, 3], at)); assert.ok(realCar([-90, 3], at));          // at the kerb, also under the bridge
  assert.ok(realCar([40, 34], at));                                          // a car park by the river
  assert.ok(!realCar([0, 40], at)); assert.ok(!realCar([0, 50], at));        // the river path, the river
  assert.ok(!realCar([-90, -30], at)); assert.ok(realCar([0, -30], at));     // under the bridge; a yard the map lacks
});

test('a road is cut where it runs into the river', async () => {
  const { dryRoads } = await import('../src/sim/roads.js');
  assert.deepEqual(dryRoads([{ kind: 1, w: 5, p: [0, 0, 20, 0, 40, 0, 60, 0, 80, 0] }], (x) => x > 45 && x < 55).map((r) => r.p), [[0, 0, 20, 0, 40, 0, 45, 0], [55, 0, 60, 0, 80, 0]]);
  assert.deepEqual(dryRoads([{ p: [0, 0, 160, 0] }], (x) => x > 157).map((r) => r.p), [[0, 0, 157, 0]]);
});

test('without a road map the laser decides, but not in the water', async () => {
  const { realCar } = await import('../src/sim/cars.js'), { carRoom } = await import('../src/sim/roads.js'), at = { room: carRoom([], 320), wet: (x) => x > 10, under: () => true };
  assert.ok(realCar([5, 0], at)); assert.ok(!realCar([12, 0], at));
});

test('nobody parks on a cliff', async () => {
  const { realCar } = await import('../src/sim/cars.js'), at = { room: () => true, wet: () => false, under: () => false };
  assert.ok(realCar([0, 0], { ...at, ground: (x) => x * 0.2 })); assert.ok(!realCar([0, 0], { ...at, ground: (x, z) => z * 0.5 }));
  assert.ok(realCar([0, 0, 0, 4.3, 1.8], { ...at, ground: (x, z) => (z > 2 ? 2 : 0) }));          // a bank beside the bay
});

test('nothing stands where the picture shows even, bare ground', async () => {
  const { cleared } = await import('../src/sim/cars.js'), earth = () => [0.62, 0.57, 0.5];
  assert.equal(cleared(0, 0, earth), true);
  assert.equal(cleared(0, 0, (x, z) => (Math.hypot(x, z) < 2.5 ? [0.25, 0.3, 0.2] : earth())), false);        // a bush
  assert.equal(cleared(0, 0, () => [0.3, 0.42, 0.22]), false);           // grass
  assert.equal(cleared(0, 0, () => [0.1, 0.09, 0.08]), false);           // shade
  assert.equal(cleared(0, 0, () => [0.9, 0.88, 0.8]), false);            // cloud
});

test('what is gone no longer stands in the way of the video link, in a copy', async () => {
  const { WideRadio } = await import('../src/sim/wideradio.js');
  const n = 64, fine = { n, res: 1, g: new Float32Array(n * n), h: new Float32Array(n * n), cls: new Uint8Array(n * n), cb: new Float32Array(n * n) }, at = (x, z) => (z + 32) * n + x + 32;
  for (const [x, z] of [[4, 6], [5, 6], [4, 7], [5, 7]]) fine.h[at(x, z)] = 1.5; fine.h[at(8, 6)] = 9; fine.cls[at(4, 7)] = 4;
  const r = new WideRadio(fine, 31, { groundAt: () => 0 }, 100), sum = () => r.grid.h.reduce((a, b) => a + b, 0), before = sum();
  r.forget([[5, 7]], 2);
  assert.equal(r.fine.h[at(4, 6)], 0); assert.equal(r.fine.h[at(4, 7)], 1.5); assert.equal(r.fine.h[at(8, 6)], 9); assert.equal(fine.h[at(4, 6)], 1.5); assert.ok(sum() <= before); assert.equal(r.fine.n, n);
});

test('the map says where a car can be', async () => {
  const { carPlace } = await import('../src/sim/cars.js'), { carRoom, MINOR } = await import('../src/sim/roads.js');
  const roads = [{ kind: MINOR, w: 6, p: [-100, 0, 100, 0] }], row = (x, z, n, m, h = 1.5) => Array.from({ length: n * m }, (_, q) => [x + (q % n) * 2 + 1, z + Math.floor(q / n) * 2 + 1, h]);
  const where = carPlace({ room: carRoom(roads, 320), near: carRoom(roads, 320, 5), reach: carRoom(roads, 320, 25), walls: [-20, 12, -10, 12, 5], bars: [{ p: [40, -61, 80, -61] }] });
  const got = (c) => { const f = findCars(c, 2, () => [0.4, 0.4, 0.4], where); return [f.cars.length, f.walls.length, [...f.rest].length]; };
  assert.deepEqual(got(row(20, 2, 2, 1)), [1, 0, 0]);                 // at the kerb
  assert.deepEqual(got(row(-16, 6, 2, 1)), [1, 0, 0]);                // on the drive
  assert.deepEqual(got(row(-60, -60, 2, 1)), [0, 0, 2]);              // in a field
  assert.deepEqual(got(row(-60, 60, 15, 1)), [0, 1, 0]);              // a farm's wall, once a row of cars
  assert.deepEqual(got(row(44, -62, 12, 1)), [0, 0, 0]);              // the map has that one
  assert.ok(got(row(-60, 16, 9, 3))[0] > 4);                          // side by side in a yard by the road
  assert.equal(got(row(-60, 100, 9, 3))[0], 0);                       // a thick hedge between two fields
});

test('a lump by a house on grey ground is no bush, on green ground it is', async () => {
  const { findCars, carPlace } = await import('../src/sim/cars.js');
  const at = carPlace({ room: () => false, near: () => false, walls: [0, 0, 20, 0, 0], paths: [{ p: [0, 100, 40, 100], w: 3 }] });
  const cells = [[5, 5, 1], [15, 5, 1], [5, 60, 1], [10, 102, 1]], grey = (x) => (x < 10.5 && x > -6 ? [0.4, 0.4, 0.4] : [0.3, 0.42, 0.25]);
  const r = findCars(cells, 2, (x, z) => (z > 80 ? [0.4, 0.4, 0.4] : grey(x < 10 ? 0 : 20)), at);
  assert.deepEqual([...r.rest].sort(), [1, 2]); assert.deepEqual([...r.clutter].sort(), [0, 3]);          // 2: nothing near it says so
  assert.deepEqual(findCars(cells, 2, () => [0.03, 0.03, 0.03], at).clutter, []);          // too dark to say
});
