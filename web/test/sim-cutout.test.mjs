import test from 'node:test';
import assert from 'node:assert/strict';
import { outside, facesOutside, cablesOutside } from '../src/sim/cutout.js';
import { buildTile } from '../src/sim/tilebuild.js';
import { buildWallArrays, buildingAnchors, isCut, parseScene } from '../src/scene3d.js';

const box = (x0, z0, x1, z1, y = 10) => ({ t: 'flat', k: '', m: 'brick', base: 0, eave: y, ridge: y, v: [x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1], f: [0, 2, 1, 0, 3, 2], w: [[x0, z1, y, x1, z1, y, x1, z0, y, x0, z0, y]] });
const area = (b) => { let a = 0; for (let q = 0; q < b.f.length; q += 3) { const [i, j, k] = [0, 1, 2].map((n) => b.f[q + n] * 3), v = b.v; a += Math.abs((v[j] - v[i]) * (v[k + 2] - v[i + 2]) - (v[j + 2] - v[i + 2]) * (v[k] - v[i])) / 2; } return a; };
const ringArea = (r) => { let a = 0; for (let q = 0; q < r.length; q += 3) { const n = (q + 3) % r.length; a += r[q] * r[n + 1] - r[n] * r[q + 1]; } return a / 2; };
const sum = (l) => l.reduce((a, b) => a + b, 0);
const HOLE = [-50, -50, 50, 50];

test('inside: nothing left; across an edge: the outer part, walls facing as before', () => {
  assert.deepEqual(outside(box(-10, -10, 10, 10), HOLE), []);
  const b = box(30, 0, 90, 20), [p, ...more] = outside(b, HOLE);
  assert.equal(more.length, 0);
  assert.ok(Math.abs(area(p) - 800) < 1e-6);
  assert.ok(Math.abs(ringArea(p.w[0]) - (ringArea(b.w[0]) * 800) / 1200) < 1e-6);        // same way round
  const at = { n: 160, res: 2, half: 160 }, faces = buildWallArrays([p], () => 0, at), x = [];
  for (let q = 0; q < faces.vertexCount; q += 3) if (Math.abs(faces.normal[q * 3]) > 0.9 && faces.position[q * 3] === 50 && faces.position[q * 3 + 3] === 50) x.push(q);
  assert.equal(x.length, 0, 'no wall across the building');
  assert.ok(isCut(p.cut, 50, 0, 50, 20) && !isCut(p.cut, 90, 0, 90, 20));
});

test('round the hole, over a corner, hollow, and a U across its legs', () => {
  assert.ok(Math.abs(sum(outside(box(-80, -80, 80, 80), HOLE).map(area)) - (160 * 160 - 100 * 100)) < 1e-6);
  assert.ok(Math.abs(sum(outside(box(30, 30, 80, 80), HOLE).map(area)) - (2500 - 400)) < 1e-6);
  const ring = [[40, 0], [90, 0], [90, 10], [45, 10], [45, 30], [90, 30], [90, 40], [40, 40]].reverse(), u = { ...box(0, 0, 1, 1), w: [ring.flatMap(([x, z]) => [x, z, 10])], v: [], f: [] };
  for (const [x0, z0, x1, z1] of [[40, 0, 90, 10], [40, 10, 45, 30], [40, 30, 90, 40]]) { const q = box(x0, z0, x1, z1), n = u.v.length / 3; u.v.push(...q.v); u.f.push(...q.f.map((k) => k + n)); }
  const [p] = outside(u, HOLE);
  assert.equal(p.w.length, 2, 'two legs, nothing across the gap');
  assert.ok(Math.abs(sum(p.w.map((r) => Math.abs(ringArea(r)))) - 800) < 1e-6);
  const yard = { ...box(30, 0, 90, 40), w: [box(30, 0, 90, 40).w[0], [[45, 10], [80, 10], [80, 30], [45, 30]].flatMap(([x, z]) => [x, z, 10])] }, [h] = outside(yard, HOLE);
  assert.ok(Math.abs(Math.abs(sum(h.w.map(ringArea))) - (40 * 40 - 30 * 20)) < 1e-6);
});

test('pieces of one building share its colours', () => {
  const cm = (b, s) => ({ ...b, base: 0, eave: 1000, ridge: 1000, v: b.v.map((q) => q * 100), w: b.w.map((r) => r.map((q) => q * 100)), ...(s ? { s } : {}) });
  const { scene } = parseScene({ v: 1, size: 32000, b: [cm(box(-160, 0, -150, 10), [15000, 200, 1000]), cm(box(0, 0, 5, 5))] });
  assert.deepEqual(buildingAnchors(scene.b).map((a) => a.map(Math.round)), [[150, 2, 10], [3, 3, 10]]);
});

test('in a square: a stadium roof is cut at the spot, a shed that ends at the border keeps its wall', () => {
  const d = facesOutside({ v: [-2, 5, 0, -2, 5, 4, 2, 5, 0], f: [0, 1, 2] }, [-320, -320, 0, 320]);
  assert.ok(Math.abs(area(d) - 2) < 1e-6);
  const cm = (b) => ({ ...b, eave: 1000, ridge: 1000, v: b.v.map((q) => q * 100), w: b.w.map((r) => r.map((q) => q * 100)) }), g = Array(65 * 65).fill(0), uv = [0.5, 1 / 320, 0, 0.5, 0, -1 / 320];
  const shed = cm(box(150, 0, 160, 10)), whole = buildTile({ v: 1, size: 32000, g, b: [shed] }, { uv }), piece = buildTile({ v: 1, size: 32000, g, b: [{ ...shed, s: [15500, 500, 1000], x: 1 }] }, { uv }), whole2 = buildTile({ v: 1, size: 32000, g, b: [{ ...shed, s: [15500, 500, 1000] }] }, { uv });
  assert.ok(piece.walls.vertexCount < whole.walls.vertexCount);
  assert.equal(whole2.walls.vertexCount, whole.walls.vertexCount, 'a seed alone is no cut');
  const rows = [box(0, -20, 10, -10), box(-10, -20, 0, 0), box(-10, 0, 0, 10)].map(cm), t = buildTile({ v: 1, size: 32000, g, b: rows }, { uv, hole: [-320, -320, 0, 0] });
  const colours = ({ walls: { color: c } }) => new Set(Array.from({ length: c.length / 3 }, (_, k) => c.slice(k * 3, k * 3 + 3).join())).size;
  assert.equal(colours(t), colours(buildTile({ v: 1, size: 32000, g, b: [rows[0]] }, { uv, hole: [-320, -320, 0, 0] })), 'one colour');
});

test('a wire meets the spot edge even when both vertices are outside', () => {
  const parts = cablesOutside([{ p: new Float32Array([-100, 10, 0, 100, 30, 0]) }], HOLE);
  assert.deepEqual(parts.map((c) => c.p), [[-100, 10, 0, -50, 15, 0], [50, 25, 0, 100, 30, 0]]);
});
