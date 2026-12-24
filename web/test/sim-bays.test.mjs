import test from 'node:test';
import assert from 'node:assert/strict';
import { balance, carLumps, fillBays, inside, layBays } from '../src/sim/bays.js';

const turn = (p, a) => { const out = []; for (let q = 0; q < p.length; q += 2) out.push(p[q] * Math.cos(a) - p[q + 1] * Math.sin(a), p[q] * Math.sin(a) + p[q + 1] * Math.cos(a)); return out; };
const yard = [-20, -8, 20, -8, 20, 8, -20, 8];          // 40 x 16 m: two rows and a lane

test('bays fill a car park in rows, whichever way it lies, and keep off its lanes', () => {
  for (const a of [0, 0.4, 1.2]) {
    const p = turn(yard, a), b = layBays(p, [], []);
    assert.ok(b.length / 3 >= 22 && b.length / 3 <= 32, `${b.length / 3} bays`);
    for (let q = 0; q < b.length; q += 3) {
      const c = Math.cos(b[q + 2]), d = Math.sin(b[q + 2]);
      for (const [e, f] of [[2.2, 1], [2.2, -1], [-2.2, 1], [-2.2, -1]]) assert.ok(inside(p, b[q] + c * e - d * f, b[q + 1] + d * e + c * f), 'inside');
      for (let r = 0; r < q; r += 3) assert.ok(Math.hypot(b[q] - b[r], b[q + 1] - b[r + 1]) > 2.4, 'apart');
    }
  }
  const b = layBays(yard, [], [{ kind: 2, w: 4, p: [0, -20, 0, 20] }]);
  for (let q = 0; q < b.length; q += 3) assert.ok(Math.abs(b[q]) > 3, 'nobody parks in the lane');
  assert.equal(layBays([0, 0, 3, 0, 3, 3, 0, 3], [], []).length, 0, 'too small');
});

test('cars stand in the bays where the laser saw them', () => {
  // five cars side by side along the south edge, seen as 2 m cells
  const cells = []; for (let x = -9; x < 4; x += 2) for (const z of [5, 7]) cells.push([x, z, 1.5]);
  cells.push([15, -5, 1.6], [17, -5, 1.6]);          // green: a bush
  const rgb = (x) => (x > 14 ? [0.2, 0.4, 0.15] : [0.4, 0.4, 0.4]), n = carLumps(yard, cells, 2, rgb);
  assert.equal(n.length, cells.length - 2);
  const b = layBays(yard, n.map((k) => cells[k]), []), { cars, used } = fillBays(b, cells, n, 2);
  assert.ok(cars.length >= 5 && cars.length <= 6, `${cars.length} cars`);
  assert.equal(used.size, n.length, 'nothing left over to become a bush');
  for (const [x, z, yaw] of cars) { assert.ok(x > -11 && x < 5 && z > 3 && z < 8); assert.ok(Math.abs(Math.sin(yaw)) > 0.99, 'nose to the edge'); }
  const alone = [[0.5, 0.5, 1.4]], lane = fillBays(b, alone, [0], 2);
  assert.equal(lane.cars.length, 1); assert.ok(Math.abs(Math.cos(lane.cars[0][2])) > 0.99, 'one between the rows stands along the lane');
  // too near a car to be one itself: it stays a lump
  const tight = fillBays(new Float32Array([0, 0, 0]), [[0, 0, 1.5], [0, -4, 1.5]], [0, 1], 2);
  assert.equal(tight.cars.length, 1); assert.deepEqual([...tight.used], [0]); assert.deepEqual(tight.cars[0].from, [0]);
  // a car park of 200 x 200 m full to the brim
  const big = [-100, -100, 100, -100, 100, 100, -100, 100], all = []; for (let x = -99; x < 100; x += 2) for (let z = -99; z < 100; z += 2) all.push([x, z, 1.5]);
  const lots = layBays(big, all.slice(0, 800), []), t0 = performance.now(), full = fillBays(lots, all, [...all.keys()], 2);
  assert.ok(full.cars.length > 1000); assert.ok(performance.now() - t0 < 150, `${performance.now() - t0} ms`);
  assert.equal(carLumps(yard, cells.map(([x, z]) => [x, z, 4]), 2, rgb).length, 0, 'as high as a wall');
});

test('a blue-green cast is taken out by the tarmac', () => {
  const cast = (x) => (x < 100 ? [0.32, 0.4, 0.4] : [0.5, 0.5, 0.4]), at = Array.from({ length: 60 }, (_, i) => [i, 0]), f = balance(cast, at);
  const c = f(5, 0); assert.ok(Math.abs(c[0] - c[1]) < 0.01 && Math.abs(c[1] - c[2]) < 0.01);
  assert.equal(balance(cast, at.slice(0, 10)), cast, 'too little to go by');
});
