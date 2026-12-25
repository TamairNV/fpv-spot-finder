import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { NearTrees, TRUNK, within } from '../src/sim/neartrees.js';

const lot = (n, step) => { const o = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.Material(), n), M = new THREE.Matrix4(); for (let i = 0; i < n; i++) { o.setMatrixAt(i, M.makeTranslation(i * step, 1, 0)); o.setColorAt(i, new THREE.Color(i / 100, 0, 0)); } return o; };
const xs = (o) => Array.from({ length: o.count }, (_, i) => o.instanceMatrix.array[i * 16 + 12]).sort((a, b) => a - b);

test('every tree is drawn once: near ones by the pool, where they stand, the others by their square', () => {
  const g = new THREE.BufferGeometry(), N = new NearTrees([g, g, g, g], new THREE.Material(), g, new THREE.Material(), 50), a = lot(30, 10), t = lot(30, 10), was = a.instanceMatrix.array.slice();
  const lots = [[a, 1, 1000, 5, 0], [t, TRUNK, 1000, 5, 0]];
  N.gather(lots, 1100, 0, 45);
  assert.deepEqual(xs(N.meshes[1]), [1060, 1070, 1080, 1090, 1100, 1110, 1120, 1130, 1140]); assert.deepEqual(xs(N.meshes[TRUNK]), xs(N.meshes[1])); assert.equal(N.meshes[1].instanceMatrix.array[13], 6);
  assert.equal(a.count, 21); assert.ok(xs(a).every((x) => Math.abs(x - 100) > 45));
  for (let i = 0; i < a.count; i++) assert.ok(Math.abs(a.instanceColor.array[i * 3] - a.instanceMatrix.array[i * 16 + 12] / 1000) < 1e-6, 'its own colour');
  N.gather(lots, 1290, 0, 45); assert.equal(a.count + N.meshes[1].count, 30); assert.deepEqual([...xs(a), ...xs(N.meshes[1]).map((x) => x - 1000)], Array.from({ length: 30 }, (_, i) => i * 10));
  N.gather(lots, 5000, 0, 45); assert.equal(a.count, 30); assert.equal(N.meshes[1].count, 0); assert.deepEqual(a.instanceMatrix.array, was);
  N.gather(lots, 1100, 0, 45); N.gather(lots, 1100, 0, 0); assert.equal(a.count, 30); assert.equal(N.meshes[TRUNK].count, 0);
  N.gather(lots, 1100, 0, 45); N.dispose(); assert.deepEqual(a.instanceMatrix.array, was); assert.equal(a.count, 30);
});

test('too many: the nearest ones, crown and trunk alike', () => {
  const g = new THREE.BufferGeometry(), N = new NearTrees([g, g, g, g], new THREE.Material(), g, new THREE.Material(), 8), a = lot(100, 1), b = lot(100, 1), t = lot(100, 1);
  N.gather([[a, 0, 0, 0, 0], [b, 2, 0, 0, 0.3], [t, TRUNK, 0, 0, 0]], 0, 0, 60);
  assert.equal(N.meshes[0].count + N.meshes[2].count, 8); assert.deepEqual(xs(N.meshes[TRUNK]), xs(N.meshes[0]));
  assert.equal(within([1, 1, 1], 9, 2), 0); assert.equal(within([1, 2], 9, 2), 9);
});

test('a thinned crown keeps its outline and its cover', async () => {
  const { boughGeometry, thinned } = await import('../src/sim/boughs.js'), full = boughGeometry(3), less = thinned(full, 1 / 3);
  assert.equal(less.index.count * 3, full.index.count); assert.equal(less.index.array.reduce((a, b) => Math.max(a, b)), less.attributes.position.count - 1);
  full.computeBoundingBox(); less.computeBoundingBox(); const h = (g) => g.boundingBox.max.y - g.boundingBox.min.y; assert.ok(Math.abs(h(full) - h(less)) < 0.35, `${h(full)} ${h(less)}`);
  const area = (g) => { const p = new THREE.Vector3(), q = new THREE.Vector3(), r = new THREE.Vector3(), a = g.attributes.position, t = g.index.array; let s = 0; for (let k = 0; k < t.length; k += 3) { p.fromBufferAttribute(a, t[k]); q.fromBufferAttribute(a, t[k + 1]).sub(p); r.fromBufferAttribute(a, t[k + 2]).sub(p); s += q.cross(r).length() / 2; } return s; };
  assert.ok(Math.abs(area(less) / area(full) - 1) < 0.15);
});
