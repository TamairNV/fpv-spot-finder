import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { bodyGeometry, KINDS, kindFor, NearCars } from '../src/sim/carbody.js';

test('every car fills one metre each way, stands on its wheels and is sound', () => {
  for (const k of KINDS) {
    const g = bodyGeometry(k), n = g.getAttribute('normal'); g.computeBoundingBox();
    const { min, max } = g.boundingBox;
    assert.ok(Math.abs(max.x - min.x - 1) < 0.02 && Math.abs(max.y - 1) < 1e-3 && Math.abs(min.y) < 1e-3 && max.z < 0.6 && min.z > -0.6, k);
    assert.ok(g.index.count / 3 < 1500); for (const x of n.array) assert.ok(Number.isFinite(x));
  }
  assert.equal(KINDS[kindFor(5, 2.2, 0.1)], 'van'); assert.equal(KINDS[kindFor(4.3, 1.5, 0.1)], 'hatch');
});

test('cars close by are drawn once: properly, and left out of the plain ones', () => {
  const u = { value: new THREE.Vector3() }, near = new NearCars(null, u), o = new THREE.InstancedMesh(null, null, 300), M = new THREE.Matrix4();
  for (let i = 0; i < 300; i++) { o.setMatrixAt(i, i === 5 ? new THREE.Matrix4().makeScale(0, 0, 0) : M.makeScale(4.3, 1.5, 1.8).setPosition(i, 0, 0)); o.setColorAt(i, new THREE.Color(1, 0, 0)); }
  near.gather([[o, 100, 2, 0]], 100, 0, false);
  const all = () => near.meshes.reduce((s, m) => s + m.count, 0);
  assert.equal(all(), 89); assert.equal(u.value.z, 90); assert.equal(near.due(104, 0, false), false); assert.equal(near.due(110, 0, false), true);       // 0 to 89 but the one taken away
  near.meshes.find((m) => m.count).getMatrixAt(0, M); assert.equal(M.elements[13], 2); assert.ok(M.elements[12] >= 100);
  near.gather([[o, 0, 0, 0], [o, 0, 0, 3]], 45, 0, false);
  assert.ok(all() > 150 && all() <= 160 && u.value.z < 90);            // no more than the card should have, the rest stay plain
  let inside = 0; for (const z of [0, 3]) for (let i = 0; i < 300; i++) if (i !== 5 && Math.hypot(i - 45, z) < u.value.z) inside++;
  assert.equal(all(), inside);            // each one once
});
