import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildBarrierArrays } from '../src/scene3d.js';
import { hedgeGeometry, nearestPieces, NearHedges, REACH } from '../src/sim/hedgerow.js';
const bars = buildBarrierArrays([{ k: 'hedge', h: 1.6, p: [0, 0, 10, 0, 10, 20] }, { k: 'wall', h: 1, p: [0, 5, 9, 5] }], (x) => x * 0.1);
test('a row for every piece of hedge, none for walls', () => {
  const r = bars.leafy; let along = 0;
  for (let q = 0; q < r.length; q += 7) { along += r[q + 4]; assert.ok(Math.abs(r[q + 1] - r[q] * 0.1) < 1e-5); assert.ok(Math.abs(r[q + 6] - 1.6) < 1e-6); }
  assert.ok(Math.abs(along - 30) < 1e-3); assert.ok(Math.abs(Math.sin(r[3]) - 1) < 1e-6 && Math.abs(Math.cos(r[r.length - 4]) - 1) < 1e-6);
});
test('nearest first, inside reach, never more than the pool', () => {
  const got = nearestPieces([[bars.leafy, 0, 0, 0], [bars.leafy, 500, 0, 0]], 0, 0);
  assert.equal(got.length, bars.leafy.length / 7); assert.ok(got.every((g, i) => g[0] < REACH && (!i || g[0] >= got[i - 1][0])));
  assert.equal(nearestPieces([[bars.leafy, 0, 0, 0]], 0, 0, REACH, 4).length, 4);
});
test('drawn where the hedge is; nothing on a slow machine', () => {
  const h = new NearHedges(new THREE.MeshBasicMaterial()), M = new THREE.Matrix4(), v = new THREE.Vector3();
  h.gather([[bars.leafy, 100, -5, 0]], 100, 0, false); assert.equal(h.mesh.count, bars.leafy.length / 7);
  for (let i = 0; i < h.mesh.count; i++) { h.mesh.getMatrixAt(i, M); for (const z of [-0.5, 0.5]) { v.set(0, 0, z).applyMatrix4(M); assert.ok(v.x > 99.8 && v.x < 110.2 && v.z > -0.2 && v.z < 20.2, `${v.x} ${v.z}`); } }
  assert.ok(!h.due(101, 0, false) && h.due(110, 0, false) && h.due(100, 0, true));
  h.gather([[bars.leafy, 100, 0, 0]], 100, 0, true); assert.equal(h.mesh.count, 0);
  const g = hedgeGeometry(); assert.equal(g.getAttribute('aLean').count, g.getAttribute('position').count);
});
test('tall fences are filled in, field fences stay open', () => {
  const n = (h) => buildBarrierArrays([{ k: 'fence', h, p: [0, 0, 8, 0] }], () => 0).panel.vertexCount;
  assert.equal(n(1.2), 0); assert.equal(n(2), 24); assert.equal(n(2.4), 24);
});
