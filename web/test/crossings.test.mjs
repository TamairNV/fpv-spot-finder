import test from 'node:test';
import assert from 'node:assert/strict';
import { Rails, Trains } from '../src/sim/trains.js';
import { Crossings, findCrossings } from '../src/sim/crossings.js';
import { Traffic } from '../src/sim/traffic.js';

const rail = (z, y) => ({ kind: 5, p: Float32Array.from([-1500, z, 1500, z]), ...(y ? { y: Float32Array.from([9, 9]) } : {}) }), road = (x, w = 6, kind = 0) => ({ kind, w, p: Float32Array.from([x, -400, x, 400]) }), flat = () => 0;

test('one crossing for both tracks, none over a bridge or along a street', () => {
  const c = findCrossings([road(10)], new Rails([rail(0), rail(3.4)]));
  assert.equal(c.length, 1); assert.ok(Math.abs(c[0].x - 10) < 1e-6 && Math.abs(c[0].z - 1.7) < 1e-6 && Math.abs(c[0].reach - 5.3) < 1e-6);
  assert.equal(findCrossings([road(10)], new Rails([rail(0, true)])).length, 0);
  assert.equal(findCrossings([{ kind: 0, w: 6, p: Float32Array.from([-200, -20, 200, 20]) }], new Rails([rail(0)])).length, 0);
  assert.equal(findCrossings([road(0), road(120)], new Rails([rail(0)])).length, 2);
});

test('no car is on the track when a train goes by, and they drive on afterwards', () => {
  for (const seed of [1, 2, 3]) {
    const list = [road(-60), road(40), { kind: 0, w: 6, p: Float32Array.from([-60, 400, 40, 400]) }, { kind: 0, w: 6, p: Float32Array.from([-60, -400, 40, -400]) }];
    const trains = new Trains({ ground: flat, seed }), cars = new Traffic({ groundAt: flat, seed }), gates = new Crossings();
    trains.setRails([rail(0), rail(3.4)]); cars.setRoads(list); cars.setGates(gates.set(findCrossings(list, trains.rails)));
    assert.equal(gates.list.length, 2);
    let shut = 0, open = 0, over = 0, waited = 0; const side = new Map();
    for (let i = 0; i < 60 * 240; i++) {
      trains.step(1 / 60, 0, 60); gates.step(1 / 60, trains.under()); cars.step(1 / 60, 0, 60);
      for (const g of gates.list) if (g.shut) shut++; else open++;
      for (let k = 0; k < cars.n; k++) {
        const x = cars.pos[k * 3], z = cars.pos[k * 3 + 2], c = cars.cars[k], was = side.get(c); side.set(c, z > 1.7);
        if (was !== undefined && was !== z > 1.7 && Math.abs(z) < 5) over++;
        if (c.v < 0.05 && Math.abs(z - 1.7) < 14) waited++;
        if (Math.abs(z - 1.7) < 5) for (let j = 0; j < trains.n; j++) assert.ok(Math.abs(trains.pos[j * 3] - x) > 13 || Math.abs(trains.pos[j * 3 + 2] - z) > 3.6, `seed ${seed}: a car at ${x}, ${z}`);
      }
    }
    assert.ok(shut > 600 && open > shut / 2, `${shut} ${open}`); assert.ok(over > 4, `${over} cars went over`); assert.ok(waited > 60, `${waited}`);
  }
});

test('the arms come down across the lane they stop, and go up again', () => {
  const g = new Crossings(); g.set([{ x: 0, z: 0, dx: 0, dz: -1, w: 6, reach: 5, at: [[0, 0]] }]);
  const train = [{ route: { at: (s, p) => { p[0] = s; p[1] = 0; p[2] = 0; } }, s: 0, v: 20, back: 40 }];
  for (let i = 0; i < 600; i++) g.step(1 / 60, train);
  assert.equal(g.list[0].arm, 0);
  // northbound cars keep left, to the west: their arm is south of the track
  assert.ok(g.hit(-1.5, 1.02, 5.2, 0.1, flat)); assert.ok(!g.hit(1.5, 1.02, 5.2, 0.1, flat)); assert.ok(g.hit(1.5, 1.02, -5.2, 0.1, flat)); assert.ok(!g.hit(-1.5, 1.6, 5.2, 0.1, flat));
  for (let i = 0; i < 600; i++) g.step(1 / 60, []);
  assert.equal(g.list[0].arm, 1); assert.ok(!g.hit(-1.5, 1.02, 5.2, 0.1, flat));
  assert.equal(g.set([{ x: 1, z: 0, dx: 0, dz: -1, w: 6, reach: 5 }])[0].arm, 1);
});

test('no car queues on one crossing for the next', () => {
  const list = [{ kind: 0, w: 6, p: Float32Array.from([0, -200, 0, 200]) }], cars = new Traffic({ groundAt: flat, seed: 4 }), gates = new Crossings();
  cars.setRoads(list); const [a, b] = gates.set([{ x: 0, z: 0, dx: 0, dz: 1, w: 6, reach: 3.6, at: [[0, 0]] }, { x: 0, z: 20, dx: 0, dz: 1, w: 6, reach: 3.6, at: [[0, 20]] }]).sort((p, q) => p.z - q.z); cars.setGates(gates.list);
  let on = 0;
  for (let i = 0; i < 60 * 120; i++) { b.shut = i % 3600 < 2400; a.shut = false; cars.step(1 / 60, 30, 0); for (let k = 0; k < cars.n; k++) if (Math.abs(cars.pos[k * 3 + 2]) < 4 && cars.speed[k] < 0.05) on++; }
  assert.ok(on < 30, `${on}`);
});

test('an angled crossing keeps its posts off the track; a train on a bridge above does not shut it', () => {
  const [c] = findCrossings([{ kind: 0, w: 10, p: Float32Array.from([-173.2, -100, 173.2, 100]) }], new Rails([rail(0)]), flat), g = new Crossings(); g.set([c]);
  g.each((x, z, fx, fz, long) => { assert.ok(Math.abs(z) > 3.5, `${z}`); assert.ok(Math.abs(z + fx * long) > 3.5); });
  const train = (up, z = 0) => [{ route: { at: (s, p) => { p[0] = s; p[1] = up; p[2] = z; } }, s: 0, v: 20, back: 40 }];
  g.step(1, train(8)); assert.ok(!g.list[0].shut); g.step(1, train(0, 12)); assert.ok(!g.list[0].shut, 'the next track over'); g.step(1, train(0)); assert.ok(g.list[0].shut);
});

test('a crossing just before a junction, never shut: the queue keeps moving', () => {
  const cars = new Traffic({ groundAt: flat, seed: 9, max: 24 }), gates = new Crossings();
  cars.setRoads([{ kind: 0, w: 6, p: Float32Array.from([-160, 0, 100, 0]) }, { kind: 0, w: 6, p: Float32Array.from([100, 0, 260, 0]) }, { kind: 0, w: 6, p: Float32Array.from([100, -150, 100, 0]) }, { kind: 0, w: 6, p: Float32Array.from([100, 0, 100, 150]) }]);
  cars.setGates(gates.set([{ x: 80, z: 0, dx: 1, dz: 0, w: 6, reach: 3.6, at: [[80, 0]] }]));
  const still = new Map(); let worst = 0;
  for (let i = 0; i < 60 * 300; i++) { cars.step(1 / 60, 90, 0); for (let k = 0; k < cars.n; k++) { const c = cars.cars[k], t = c.v < 0.05 ? (still.get(c) || 0) + 1 / 60 : 0; still.set(c, t); worst = Math.max(worst, t); } }
  assert.ok(worst < 60, `${worst}`);
});

test('a road that dips under the track has no barriers', () => {
  const road = [{ kind: 0, w: 6, p: Float32Array.from([0, -100, 0, 100]) }], dip = (x) => (Math.abs(x) < 8 ? -6 : 0);
  assert.equal(findCrossings(road, new Rails([rail(0)]), dip).length, 0); assert.equal(findCrossings(road, new Rails([rail(0)]), flat).length, 1); assert.equal(findCrossings(road, new Rails([rail(0)]), () => NaN).length, 1);
});
