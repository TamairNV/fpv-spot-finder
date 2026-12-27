// Faults a second pair of eyes found on 26 December, each kept from coming back
import test from 'node:test';
import assert from 'node:assert/strict';
import { deckTops, overDecks, joinDecks, liftRoads, stayUp } from '../src/sim/deckroads.js';
import { Traffic } from '../src/sim/traffic.js';
import { Rails, Route } from '../src/sim/trains.js';
import { Turbines } from '../src/sim/turbines.js';
import { goalBoxes, goals } from '../src/sim/pitches.js';
import { Walkers } from '../src/sim/walkers.js';
import { SimWorld } from '../src/sim/world.js';
import { lowWalls } from '../src/lowwalls.js';
import { forecourts } from '../src/shopfronts.js';
import { MAJOR, RAIL } from '../src/sim/roads.js';

const slab = (x0, x1, z0, z1, y) => ({ k: 'deck', v: [x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1], f: [0, 2, 1, 0, 3, 2] });
const road = (...p) => ({ kind: MAJOR, w: 7, p: Float32Array.from(p) }), rail = (...p) => ({ kind: RAIL, w: 3, p: Float32Array.from(p) });

test('a railway under-drawn through a whole square goes over its bridge', () => {
  const got = liftRoads([rail(-160.5, 0, 160.5, 0)], deckTops([slab(-160, 160, -4, 4, 8)]), () => 0, 320);
  assert.equal(got.low.length, 0); assert.equal(got.over.length, 1);
});

test('a road does not start on the bridge that only crosses over it', () => {
  const got = overDecks([road(0, 0, 100, 0)], deckTops([slab(-1, 101, -4, 4, 5), slab(2, 8, -30, 30, 12)]), () => 0);
  assert.equal(got.length, 1); assert.ok(got[0].y.every((y) => Math.abs(y - 5) < 0.01), `${got[0].y}`);
});

test('what goes on after a mapped bridge ends isn\u2019t drawn twice, and what passes under its end stays down', () => {
  const top = deckTops([slab(-50, 60, -4, 4, 8)]), high = [rail(-50, 0, 20, 0)], got = stayUp([rail(6, 0, 100, 0)], high, top, () => 0);
  const x = got.over.flatMap((r) => [...r.p].filter((_, i) => i % 2 === 0)); assert.ok(Math.min(...x) > 17 && Math.max(...x) > 58, `${x}`);
  const under = stayUp([road(20, 0, 20, 90)], [road(-50, 0, 20, 0)], top, () => 0); assert.equal(under.over.length, 0); assert.equal(under.low.length, 1);
});

test('a road on the ground right under a bridge does not take the bridge\u2019s road away', () => {
  const high = overDecks([road(-40, 0, 40, 0)], deckTops([slab(-40, 40, -4, 4, 8)]), () => 0);
  assert.equal(joinDecks([road(-100, 0, 100, 0)], high, () => 0).length, 1);
});

test('no train climbs a wall in a gap between two lines', () => {
  const r = new Rails([rail(-300, 0, 40, 0), rail(44, 0, 400, 0)]), w = new Route(r, { k: 0, at: 0, sign: 1 }, (x) => (x > 42 ? 20 : 10));
  w.to(600); for (let i = 1; i < w.y.length; i++) assert.ok(Math.abs(w.y[i] - w.y[i - 1]) < 2, `${w.y[i - 1]} ${w.y[i]}`);
});

test('a car stays on its own bridge when another one starts at the same height', () => {
  const up = (y) => ({ ...road(-300, 0, 300, 0), up: true, y: [10, y], on: [true, true] }), t = new Traffic({ max: 8 });
  t.setRoads([up(10)]); for (let i = 0; i < 60; i++) t.step(1 / 60, 0, 0); assert.ok(t.n > 0);
  t.setRoads([up(25), up(10)]); for (const c of t.cars.slice(0, t.n)) if (!c.withdrawn) assert.ok(Math.abs(c.l.y0 + (c.l.y1 - c.l.y0) * (c.s / c.l.len) - 10) < 1.3);
});

test('a car stays on its own bridge when new squares come in', () => {
  const up = (y) => ({ ...road(-300, 0, 300, 0), up: true, y: [y, y], on: [true, true] }), t = new Traffic({ max: 8 });
  t.setRoads([up(10)]); for (let i = 0; i < 60; i++) t.step(1 / 60, 0, 0); assert.ok(t.n > 0);
  t.setRoads([up(25), up(10)]); for (const c of t.cars.slice(0, t.n)) if (!c.withdrawn) assert.equal(c.l.y0, 10);
});

const mill = (R = 50) => { const T = new Turbines(); T.add([[0, 0, 0, 90, R]], [0, 0], 0); T.blow(0, 9); return T; };          // looks north: towards -z

test('you can\u2019t fly through a turbine\u2019s housing, and a blade throws you back the way you came', () => {
  const T = mill(), a = T.hit(0.2, 90, -2.9, 0.15, 0.016); assert.ok(a && a.out > 0 && a.n[2] < -0.9, JSON.stringify(a));
  let back = 0; for (let k = 0; k < 400 && !back; k++) { T.step(0.01); const h = T.hit(48, 90, -(0.17 * 50) + 0.6, 0.15, 0.001); if (h?.part === 'blade') back = h.n[2]; }
  assert.ok(back >= 0);
});

test('at 30 pictures a second no blade slips past a quad that hovers', () => {
  const T = mill(); let hits = 0, quiet = 0; const near = []; for (let z = -12; z <= 0; z += 0.25) near.push(z);
  const z = near.find((q) => { const U = mill(); for (let k = 0; k < 4000; k++) { U.step(0.002); if (U.hit(40, 90, q, 0.15, 0.002)) return true; } return false; }); assert.ok(z !== undefined);
  const turn = (2 * Math.PI) / 3 / ((T.list[0].a, T.step(0.001), T.list[0].a) / 0.001);          // seconds from one blade to the next
  for (let s = 0; s < 60; s += 1 / 30) { T.step(1 / 30); if (T.hit(40, 90, z, 0.15, 1 / 30)) { hits++; quiet = 0; } else assert.ok((quiet += 1 / 30) < turn + 0.1, `${quiet} s, a blade every ${turn}`); }
  assert.ok(hits > 10);
});

test('a net has no holes', () => {
  const near = (b, q) => Math.hypot(...[0, 1, 2].map((i) => Math.max(b[i] - q[i], 0, q[i] - b[i + 3])));
  const g = { net: true, bars: [], ...{} }, face = [[-3, 2.4, 0], [3, 2.4, 0], [3, 0, 1.8], [-3, 0, 1.8]], box = goalBoxes({ ...g, net: [face] }), bs = []; for (let i = 0; i < box.length; i += 6) bs.push(box.slice(i, i + 6));
  for (let t = 0.03; t < 0.98; t += 0.013) { const q = [0.4, 2.4 * (1 - t), 1.8 * t]; assert.ok(Math.min(...bs.map((b) => near(b, q))) < 0.06, `${t}`); }
  assert.ok(goals);
});

test('the same bench coming in again brings no more people', () => {
  const w = new Walkers({ world: { ground: () => 5, wet: () => false, free: () => true }, most: 30 }), bench = () => [{ what: 3, x: 5, y: 6, z: 0, a: 0 }];
  for (let k = 0; k < 12; k++) { w.setPlatforms(bench()); for (let i = 0; i < 30; i++) w.step(1 / 60, [0, 5, 0], null); }
  assert.ok(w.all.length <= 3, `${w.all.length}`);
});

test('bushes that were moved are felt where they are now', () => {
  const at = Float32Array.from([10, 1, 10, 1, 1]), w = new SimWorld({ half: 100, groundAt: () => 0, bushes: at }); at[0] = 20; w.bushesMoved();
  const c = w.cellOf(10) * w.nc + w.cellOf(20), L = w.lists.bushes; assert.ok([...L.items.slice(L.start[c], L.start[c + 1])].includes(0)); assert.ok(w.known(80, 0) && !w.known(99, 0));
});

test('a wall stops under the lower of two bridges, and is gone where that comes down to the ground', () => {
  const wall = { k: 'wall', h: 6, p: [0, -20, 0, 20] }, two = lowWalls([wall], [slab(-9, 9, -5, 5, 4), slab(-9, 9, -5, 5, 12)], () => 0);
  assert.ok(two.some((b) => b.h < 3)); assert.ok(two.filter((b) => b.h === 6).every((b) => { const z = b.p.filter((_, i) => i % 2); return Math.max(...z) <= -4 || Math.min(...z) >= 4; }));
  const slope = { k: 'deck', v: [-9, 3, -5, 9, 3, -5, 9, 0, 5, -9, 0, 5], f: [0, 2, 1, 0, 3, 2] }, left = lowWalls([{ ...wall, h: 2, p: [0, -4, 0, 4.9] }], [slope], () => 0); assert.ok(left.every((b) => Math.max(...b.p.filter((_, i) => i % 2)) < 1), JSON.stringify(left));
});

test('no paving before the cut side of a building at a square\u2019s border', () => {
  const shop = (cut) => ({ k: 'retail', m: 'brick', base: 0, eave: 6, v: [150, 0, 0], w: [[150, 0, 0, 160, 0, 0, 160, 20, 0, 150, 20, 0].map((v) => v)], cut }), street = () => true;
  const all = forecourts([shop()], street).length, some = forecourts([shop({ x: [-160, 160], z: [-160, 160] })], street).length; assert.ok(all > some && some > 0, `${all} ${some}`);
});
