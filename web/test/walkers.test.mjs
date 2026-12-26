import test from 'node:test';
import assert from 'node:assert/strict';
import { Walkers, beside, comesNear, gait, onTarmac, ways } from '../src/sim/walkers.js';
import { Traffic } from '../src/sim/traffic.js';

const K = { WALK: 3, MAJOR: 0, MINOR: 1 }, open = { ground: () => 5, wet: () => false, free: () => true };
const run = (w, s, eye = [0, 5, 0], quad = null, each = () => {}) => { for (let t = 0; t < s; t += 1 / 60) { w.step(1 / 60, eye, quad); each(); } };

test('pavements run on both sides of a road, footpaths down their middle, none on what is shut or has no pavement', () => {
  const road = { kind: 1, w: 6, p: [-50, 0, 50, 0], pave: true }, l = ways([road, { ...road, pave: false }, { ...road, shut: true }, { kind: 3, w: 2, p: [0, -20, 0, 20] }], K);
  assert.equal(l.length, 3); assert.deepEqual(l.slice(0, 2).map((w) => w.p[1]).sort((a, b) => a - b), [-4.4, 4.4]);
  assert.deepEqual(beside([0, 0, 10, 0], 2), [0, -2, 10, -2]);
  assert.ok(comesNear([-500, 30, 500, 30], 0, 0, 40)); assert.ok(!comesNear([-500, 60, 500, 60], 0, 0, 40)); assert.ok(!comesNear([50, 0, 500, 0], 0, 0, 40));
});

test('people walk along their way at a walking pace and stay on it', () => {
  const w = new Walkers({ world: open, most: 20 }); w.setWays(ways([{ kind: 1, w: 6, p: [-150, 0, 150, 0], pave: true }], K));
  run(w, 3); assert.ok(w.all.length >= 8, `${w.all.length}`);
  const was = new Map(w.all.map((a) => [a, [a.x, a.z]])); let fast = 0;
  run(w, 10, [0, 5, 0], null, () => { for (const a of w.all) { fast = Math.max(fast, a.v); if (a.way) assert.ok(Math.abs(Math.abs(a.z) - 4) < 1.2, `${a.z}`); assert.equal(a.y, 5); } });
  assert.ok(fast > 0.9 && fast < 1.7, `${fast}`);
  const gone = w.all.filter((a) => was.has(a)).map((a) => Math.hypot(a.x - was.get(a)[0], a.z - was.get(a)[1])); assert.ok(gone.filter((d) => d > 6).length > gone.length * 0.6);
});

test('they look up at a quad, and duck under one that is on top of them', () => {
  const w = new Walkers({ world: open, most: 1, seed: 3 }); w.setWays([{ p: [0, 0, 60, 0], wide: 0, long: 60, share: 60 }]); run(w, 1); const a = w.all[0]; assert.ok(a);
  for (let i = 0; i < 180; i++) w.step(1 / 60, [a.x, 5, a.z], [a.x + 9, a.y + 8, a.z]);
  assert.ok(a.tip > 0.3 && a.v < 0.1 && a.duck < 0.05, `${a.tip} ${a.v}`);
  for (let i = 0; i < 60; i++) w.step(1 / 60, [a.x, 5, a.z], [a.x + 1, a.y + 2.4, a.z]);
  assert.ok(a.duck > 0.6);
  run(w, 5, [0, 5, 0]); assert.ok(a.duck < 0.05 && a.v > 0.5);
});

test('they wait for a car in their way, turn back at a wall, and never walk into water', () => {
  const car = { n: 1, pos: [30, 5, 0] }, w = new Walkers({ world: open, most: 1, cars: () => car }); w.setWays([{ p: [0, 0, 60, 0], wide: 0, long: 60, share: 60 }]); run(w, 1);
  run(w, 90, [30, 5, 0], null, () => { for (const a of w.all) if (!a.with) assert.ok(Math.hypot(a.x - 30, a.z) > 1.3 || a.seenCar === undefined && w.time < 1.5, `${a.x}`); });
  const shut = new Walkers({ world: { ...open, free: (x) => x < 30, wet: (x) => x < 8 }, most: 6 }); shut.setWays([{ p: [0, 0, 60, 0], wide: 0, long: 60, share: 10 }]);
  run(shut, 60, [20, 5, 0], null, () => { for (const a of shut.all) if (!a.with) assert.ok(a.x < 30.2 && a.x > 7.4, `${a.x}`); });
});

test('nobody far away, nobody where there is no path, people wait by benches', () => {
  const w = new Walkers({ world: open, most: 30 }); run(w, 3); assert.equal(w.all.length, 0);
  w.setPlatforms([{ what: 3, x: 5, y: 6, z: 0, a: 0 }, { what: 3, x: 25, y: 6, z: 0, a: 0 }, { what: 2, x: 9, y: 6, z: 0, a: 0 }]); run(w, 2); assert.ok(w.all.length > 0 && w.all.every((a) => a.y === 6));
  run(w, 1, [900, 5, 0]); assert.equal(w.all.length, 0);
});

test('feet stay on the ground: the lower leg holds the body up', () => {
  for (let p = 0; p < 6.3; p += 0.2) { const { hip, legs } = gait({ phase: p, go: 1, duck: 0 }, 0.43); assert.ok(hip > 0.76 && hip <= 0.861); assert.equal(legs.length, 2); }
  assert.ok(gait({ phase: 0, go: 0, duck: 1 }, 0.43).hip < 0.75);
});

test('on footpaths some have a dog, and it stays by them', () => {
  const w = new Walkers({ world: open, most: 40 }); w.setWays(ways([{ kind: 3, w: 2, p: [-1500, 0, 1500, 0] }], K).map((q) => ({ ...q, share: 20 }))); w.setWays([{ ...w.ways[0], p: [-150, 0, 150, 0], long: 300, share: 8 }]); run(w, 4);
  const with_ = w.all.filter((a) => a.dog); assert.ok(with_.length > 2, `${with_.length}`);
  let far = 0; run(w, 20, [0, 5, 0], null, () => { for (const a of w.all) if (a.dog) far = Math.max(far, Math.hypot(a.dog.x - a.x, a.dog.z - a.z)); }); assert.ok(far > 1 && far < 6, `${far}`);
});

test('cars and people keep out of each other: hardly one is driven through in a busy town', () => {
  const L = (...p) => Float32Array.from(p), roads = [{ kind: 0, w: 7, pave: true, busy: true, p: L(-300, 0, 300, 0) }];
  for (let x = -245; x <= 245; x += 70) roads.push({ kind: 1, w: 5.5, pave: true, p: L(x, 0, x, 200) }, { kind: 1, w: 5.5, pave: true, p: L(x + 35, 0, x + 35, -200) });
  let through = 0, across = 0, going = 0, n = 0;
  for (let seed = 1; seed <= 2; seed++) {
    const t = new Traffic({ groundAt: () => 0, seed, max: 60 }), w = new Walkers({ world: { ...open, ground: () => 0 }, cars: () => t, most: 64, seed }), last = new Map(); t.setRoads(roads); w.setWays(ways(roads, K), roads);
    for (let k = 0; k < 120 * 60; k++) {
      t.folk = w.all; t.step(1 / 60, 0, 0); w.step(1 / 60, [0, 3, 0], null); if (k < 600) continue;
      for (let i = 0; i < t.n; i++) { n++; going += t.speed[i] > 1; }
      for (const a of w.all) {
        if (a.road && !a.was) across++; a.was = a.road;
        for (let i = 0; i < t.n; i++) { const c = t.cars[i], dx = a.x - c.x, dz = a.z - c.z, u = dx * Math.cos(c.yaw) + dz * Math.sin(c.yaw), v = dz * Math.cos(c.yaw) - dx * Math.sin(c.yaw); if (Math.abs(u) < 2.1 && Math.abs(v) < 0.95) { if (!(k - last.get(a) < 120)) through++; last.set(a, k); } }
      }
    }
  }
  assert.ok(across > 60, `${across} went over a road`); assert.ok(through <= 3, `${through} driven through`); assert.ok(going / n > 0.8, `${going / n} of the cars are moving`);          // 19 before they looked out for each other
});

test('a car waits for somebody on the road, but not for ever', () => {
  const t = new Traffic({ groundAt: () => 0, seed: 2, max: 1 }); t.setRoads([{ kind: 1, w: 6, p: Float32Array.of(-250, 0, 250, 0) }]); t.step(1 / 60, 0, 0); const c = t.cars[0]; assert.equal(t.n, 1);
  const man = { x: c.x + Math.cos(c.yaw) * 40, y: 0, z: c.z, road: true }; t.folk = [man]; let shut = 0;
  for (let k = 0; k < 60 * 11; k++) { t.step(1 / 60, 0, 0); shut = Math.hypot(c.x - man.x, c.z - man.z); } assert.ok(shut > 3 && shut < 9 && c.v < 0.5, `${shut} ${c.v}`);
  for (let k = 0; k < 60 * 12; k++) t.step(1 / 60, 0, 0); assert.ok(Math.hypot(c.x - man.x, c.z - man.z) > 9);
});

test('those who wait in a street stand on its pavement, however it slopes, and not in the side road', () => {
  const w = new Walkers({ world: { ...open, ground: (x) => 5 + x * 0.1 }, most: 40 }), side = { p: [6, -50, 6, 50], w: 5 }; w.setWays([], [side]); assert.ok(onTarmac(w.roads, 6, 0) && !onTarmac(w.roads, 3, 0));
  w.setPlatforms([0, 12, 24, 36].flatMap((z) => [{ what: 3, x: 0, y: 5, z, a: Math.PI / 2, street: true }, { what: 3, x: 12, y: 6.2, z, a: Math.PI / 2, street: true }])); run(w, 2);
  assert.ok(w.all.length > 2, `${w.all.length}`); for (const a of w.all) { assert.ok(Math.abs(a.y - 5 - a.x * 0.1) < 1e-6, 'feet on the ground'); assert.ok(Math.abs(a.x - 6) > 2.3, `${a.x}`); }
});

test('where there is no room for two, one goes behind the other', () => {
  const w = new Walkers({ world: { ...open, free: (x, y, z) => Math.abs(z) < 0.35 }, most: 30, seed: 4 }); w.setWays([{ p: [-60, 0, 60, 0], wide: 0, long: 120, share: 4 }]); run(w, 6);
  const two = w.all.filter((a) => a.with && a.with.v > 0.5); assert.ok(two.length > 0); for (const a of two) assert.ok(Math.abs(a.z) < 0.4, `${a.z}`);
});
