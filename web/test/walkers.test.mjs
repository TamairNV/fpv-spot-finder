import test from 'node:test';
import assert from 'node:assert/strict';
import { Walkers, beside, comesNear, gait, ways } from '../src/sim/walkers.js';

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
