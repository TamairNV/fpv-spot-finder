import test from 'node:test';
import assert from 'node:assert/strict';
import { Atlas, heightOn, mercator, mapTiles } from '../src/sim/atlas.js';
import * as THREE from 'three';
import { carDice, carGeometry, carShell } from '../src/sim/cars.js';
import { lampBoxes } from '../src/sim/lamps.js';
import { buildTile } from '../src/sim/tilebuild.js';
import { WideWorld } from '../src/sim/wideworld.js';
import { SimWorld } from '../src/sim/world.js';

// a fit that is simply 1e5 m per degree about (0, 0)
const T = (i1, j1, k) => { const c = []; for (let i = 0; i < 4; i++) for (let j = 0; j < 4 - i; j++) c.push(i === i1 && j === j1 ? k : 0); return c; };
const fit = { o: [0, 0, 0, 50], e: T(1, 0, 1), n: T(0, 1, 1), lon: T(1, 0, 1), lat: T(0, 1, 1) };
const atlas = (tiles) => new Atlas({ size: 320, gn: 65, bng: fit, tiles });
const GN = 65, slope = Array.from({ length: GN * GN }, (_, k) => 1000 + (k % GN) * 5);        // 10 m, rising 1 cm a metre to the east
const house = (x, z) => ({ t: 'flat', k: 'house', m: 'brick', base: 1000, eave: 1600, ridge: 1600,
  v: [x - 400, 1600, z - 400, x + 400, 1600, z - 400, x + 400, 1600, z + 400, x - 400, 1600, z + 400], f: [0, 2, 1, 0, 3, 2],
  w: [[x - 400, z + 400, 1600, x + 400, z + 400, 1600, x + 400, z - 400, 1600, x - 400, z - 400, 1600]] });
const raw = (o = {}) => ({ v: 1, size: 32000, src: 'laz', t: [0, 0], g: slope, b: [house(5000, 5000), house(-8000, -8000)], trees: [2000, -3000, 900, 300, 200, -9000, -9000, 900, 300, 200], bush: [10, 20, 15], water: [], ...o });
const UV = [0.5, 1 / 320, 0, 0.5, 0, -1 / 320];

test('grid: there and back, and the square a place is in', () => {
  const a = atlas(['0_0', '1_0', '5_5']);
  a.setHome(0.0016, 50.0016, 320);
  assert.deepEqual(a.home, [160, 160]);
  const [lon, lat] = a.toLonLat(...a.toBng(0.01, 50.02));
  assert.ok(Math.abs(lon - 0.01) < 1e-9 && Math.abs(lat - 50.02) < 1e-9);
  assert.equal(a.keyAt(0, 0), '0_0'); assert.equal(a.keyAt(170, 0), '1_0'); assert.equal(a.keyAt(0, -170), '0_1');
  assert.deepEqual(a.near(0, 0, 400).map((t) => t.key), ['0_0', '1_0']);
  assert.deepEqual(a.middle(1, 0), { x: 320, z: 0 });
});

test('a picture\'s corners land in its box, north up', () => {
  const a = atlas([]); a.setHome(0.0016, 50.0016, 320);
  const { box, uv } = a.picture(0, 0, 320), at = (x, z) => [uv[0] + uv[1] * x + uv[2] * z, uv[3] + uv[4] * x + uv[5] * z];
  const [u, v] = at(-160, -160), [p, q] = at(160, 160);
  assert.ok(Math.abs(u) < 1e-6 && Math.abs(v - 1) < 1e-4 && Math.abs(p - 1) < 1e-6 && Math.abs(q) < 1e-4, [u, v, p, q].join());
  const m = mapTiles(box, 18, 512, 512);
  assert.ok(m.length >= 4 && m.every((t) => t.dx < 512 && t.dy < 512 && t.dx + t.w > 0 && t.dy + t.h > 0));
  assert.ok(Math.abs(mercator(0, 0)[1] - 0.5) < 1e-12);
});

test('ground heights are the drawn triangles', () => {
  const g = [0, 1, 2, 9];              // gn 2: north-west 0, north-east 1, south-west 2, south-east 9
  assert.equal(heightOn(g, 2, 10, -5, -5), 0);
  assert.ok(Math.abs(heightOn(g, 2, 10, 0, 0) - 1.5) < 1e-3);           // on the diagonal between 1 and 2
  assert.ok(Math.abs(heightOn(g, 2, 10, 5, 5) - 9) < 2e-3);
});

test('a square: things in the spot\'s own square are left to the spot', () => {
  const blocks = () => raw({ b: [house(5000, 5000), house(-8000, -8000)].map((b) => ({ ...b, k: 'office' })) });          // houses each have their own steps and porches
  const all = buildTile(blocks(), { uv: UV }), cut = buildTile(blocks(), { uv: UV, hole: [-120, -120, -60, -60] });
  assert.equal(all.trees.length, 14); assert.equal(cut.trees.length, 7);
  assert.ok(cut.walls.vertexCount > 0 && cut.walls.vertexCount * 2 === all.walls.vertexCount);
  assert.equal(all.ground.steps[0][1] - cut.ground.index.length, 12 * 12 * 6);          // close to; further off there are fewer
  assert.ok(Math.abs(all.g[0] - 10) < 1e-6);
  // roofs take their picture from where they stand
  assert.ok(all.roofs.uv.every((v) => v > 0 && v < 1));
});

test('water sits in a dip', () => {
  const rows = []; for (let r = 70; r < 90; r++) rows.push(r, 40, 80);
  const t = buildTile(raw({ water: rows, g: slope.map(() => 1000) }), { uv: UV });
  assert.ok(t.water.position.length > 0);
  assert.ok(heightOn(t.g, 65, 320, 0, 0) < 9.8);
  assert.equal(heightOn(t.g, 65, 320, 0, -100), 10);
});

test('the quad meets the same world outside the spot', () => {
  const a = atlas(['0_0', '1_0']); a.setHome(0.0016, 50.0016, 320);
  const base = new SimWorld({ half: 160, groundAt: () => 5 });
  const w = new WideWorld(base, { edge: 159, drop: -4, keyAt: (x, z) => a.keyAt(x, z) }), t = buildTile(raw(), { uv: UV });
  assert.equal(w.groundAt(300, 0), 5);                   // not there yet: carry on level
  w.add('1_0', { ...a.middle(1, 0), g: t.g, gn: t.gn, size: t.size, hit: t.hit, level: t.level });
  assert.ok(w.known(300, 0) && !w.known(0, 300));
  assert.ok(Math.abs(w.groundAt(320, 0) - (10 + 160 * 0.01 - 4)) < 1e-3);
  assert.equal(w.groundAt(159, 0), 5);
  const mid = w.groundAt(164, 0); assert.ok(Math.abs(mid - (5 + (w.outer(164, 0) - 5) / 2)) < 1e-6);
  // the house at +50, +50 of that square, roof at 16 m above the sea = 12 here; and the tree
  assert.ok(w.touch(370, 12.05, 50, 0.1) > 0); assert.equal(w.pool[0].kind, 'building');
  assert.equal(w.touch(370, 30, 50, 0.1), 0);
  assert.ok(w.foliage(340, w.groundAt(340, -30) + 5, -30) > 0);
  const h = w.sweep(370, 13, 50, 370, 11, 50); assert.ok(h && Math.abs(h.t - 0.5) < 1e-6 && h.ny === 1);
  w.remove('1_0'); assert.equal(w.touch(370, 12.05, 50, 0.1), 0);
});

test('goals are solid wherever they stand, not only in the spot itself, and go when the list changes', () => {
  const w = new WideWorld(new SimWorld({ half: 160, groundAt: () => 5 }), { edge: 159, drop: -4, keyAt: () => 'none' });
  const post = (x, z) => [x - 0.1, 9, z - 0.1, x + 0.1, 12, z + 0.1], hit = (x, z) => w.touch(x + 0.2, 7, z, 0.15) > 0;          // 9 m above the sea = 5 here
  const at = [[10, 20], [158.9, 0], [165, 3], [600, -420], [-703.9, 64], [-2000, 3000]];
  w.extra('goals', at.flatMap(([x, z]) => post(x, z)));
  for (const [x, z] of at) { assert.ok(hit(x, z), `${x}, ${z}`); assert.ok(!hit(x + 3, z)); }
  w.extra('goals', post(600, -420)); assert.ok(hit(600, -420) && !hit(10, 20) && !hit(-2000, 3000));
  w.extra('goals', []); assert.ok(!hit(600, -420)); assert.equal(w.squares.size, 0);
});

test('a fir feels like the cone it is drawn as: wide at the bottom, nothing beside its top', () => {
  const at = (fir) => new SimWorld({ half: 40, groundAt: () => 0, trees: [{ x: 0, z: 0, g: 0, r: 3, y0: 1, y1: 13, thick: 0.2, fir }] }), fir = at(true), oak = at(false);
  assert.ok(fir.foliage(2, 1.6, 0) > 0.3 && oak.foliage(2, 1.6, 0) === 0);
  assert.ok(fir.foliage(2, 10.5, 0) === 0 && oak.foliage(2, 10.5, 0) > 0.2);
  assert.ok(fir.foliage(0.1, 11, 0) > 0 && fir.foliage(0, 13.2, 0) === 0 && fir.foliage(0, 0.8, 0) === 0);
  assert.ok(fir.touch(0.3, 9.5, 0, 0.15) > 0 && oak.touch(0.3, 9.5, 0, 0.15) === 0);          // its trunk goes on up
});

test('a parked car is solid in its own shape, whichever way it stands, and a lamp post out to the end of its arm', () => {
  for (const [x, z] of [[3, 4], [20.3, -7.1], [8.8, 30.2], [-14, 2]]) for (const yaw of [0, 0.7, 2.4]) {
    const car = [x, z, yaw, 4.4, 1.8, 1.5], turn = carDice(x, z)() < 0.5 ? Math.PI : 0, slope = 0.12;
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, 2, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -yaw + turn, turn ? -slope : slope, 'YZX')), new THREE.Vector3(4.4, 1.5, 1.8));          // as country.js draws it
    const w = new SimWorld({ half: 60, groundAt: () => -9, tris: Float32Array.from(carShell(car, 2, slope)) }), g = carGeometry(1).attributes.position, v = new THREE.Vector3(); let miss = 0;
    for (let i = 0; i < g.count; i++) { if (g.getY(i) < 0.1) continue; v.fromBufferAttribute(g, i).applyMatrix4(m); if (!w.touch(v.x, v.y, v.z, 0.12)) miss++; } assert.ok(miss < g.count * 0.03, `${miss} of ${g.count}`);
    v.set(0, 0.5, 0.75).applyMatrix4(m); assert.equal(w.touch(v.x, v.y, v.z, 0.15), 0, 'nothing beside it');
  }
  const l = { x: 5, z: -3, h: 8, dx: 0.6, dz: 0.8 }, w = new SimWorld({ half: 40, groundAt: () => 0, boxes: Float32Array.from(lampBoxes(l, 1)) });
  for (const a of [0.2, 0.5, 0.8, 1.1, 1.45]) assert.ok(w.touch(5 + a * 0.6, 1 + 8.05, -3 + a * 0.8, 0.1) > 0, `${a} m out`);
  assert.equal(w.touch(5 + 0.6, 1 + 7.5, -3 + 0.8, 0.15), 0, 'room under the arm'); assert.equal(w.touch(5 - 0.4, 9, -3 - 0.5, 0.15), 0); assert.ok(w.touch(5.1, 3, -3, 0.1) > 0);
});

test('a lone low block is sorted like any other lump, a high one stays a block', () => {
  const t = buildTile(raw({ blk: [700, 9100, 270, 3100, 9100, 420] }), { uv: UV }), near = (l, w, x) => { for (let q = 0; q < l.length; q += w) if (Math.abs(l[q] - x) < 0.1 && Math.abs(l[q + 2] - 91) < 0.1) return true; return false; };
  assert.ok(near(t.bushes, 4, 7) && !near(t.boxes, 4, 7)); assert.ok(near(t.boxes, 4, 31) && !near(t.bushes, 4, 31));
});
