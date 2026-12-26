import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { NearTrees, TRUNK, uMelt, within } from '../src/sim/neartrees.js';

const lot = (n, step) => { const o = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.Material(), n), M = new THREE.Matrix4(); for (let i = 0; i < n; i++) { o.setMatrixAt(i, M.makeTranslation(i * step, 1, 0)); o.setColorAt(i, new THREE.Color(i / 100, 0, 0)); } return o; };
const xs = (o) => Array.from({ length: o.count }, (_, i) => o.instanceMatrix.array[i * 16 + 12]).sort((a, b) => a - b);

test('near trees are drawn by the pool, where they stand, the others by their square, and both only where one kind turns into the other', () => {
  const g = new THREE.BufferGeometry(), N = new NearTrees([g, g, g, g], new THREE.Material(), g, new THREE.Material(), 50), a = lot(30, 10), t = lot(30, 10), was = a.instanceMatrix.array.slice();
  const lots = [[a, 1, 1000, 5, 0], [t, TRUNK, 1000, 5, 0]];
  N.gather(lots, 1100, 0, 45);
  assert.deepEqual(xs(N.meshes[1]), [1060, 1070, 1080, 1090, 1100, 1110, 1120, 1130, 1140]); assert.deepEqual(xs(N.meshes[TRUNK]), xs(N.meshes[1])); assert.equal(N.meshes[1].instanceMatrix.array[13], 6);
  assert.equal(a.count, 25); assert.ok(xs(a).every((x) => Math.abs(x - 100) >= 26)); assert.equal(t.count, 21, 'trunks change at once');
  for (let i = 0; i < a.count; i++) assert.ok(Math.abs(a.instanceColor.array[i * 3] - a.instanceMatrix.array[i * 16 + 12] / 1000) < 1e-6, 'its own colour');
  N.gather(lots, 1290, 0, 45); assert.deepEqual([...new Set([...xs(a), ...xs(N.meshes[1]).map((x) => x - 1000)])].sort((p, q) => p - q), Array.from({ length: 30 }, (_, i) => i * 10), 'none missing');
  N.gather(lots, 5000, 0, 45); assert.equal(a.count, 30); assert.equal(N.meshes[1].count, 0); assert.deepEqual(a.instanceMatrix.array, was);
  N.gather(lots, 1100, 0, 45); N.gather(lots, 1100, 0, 0); assert.equal(a.count, 30); assert.equal(N.meshes[TRUNK].count, 0);
  N.gather(lots, 1100, 0, 45); N.dispose(); assert.deepEqual(a.instanceMatrix.array, was); assert.equal(a.count, 30);
});

test('wherever you are between two looks, a tree that has begun to change is drawn both ways', () => {
  const g = new THREE.BufferGeometry(), N = new NearTrees([g, g, g, g], new THREE.Material(), g, new THREE.Material(), 500), a = lot(200, 1);
  N.gather([[a, 1, 0, 0, 0]], 0, 0, 95); const near = new Set(xs(N.meshes[1])), far = new Set(xs(a));
  for (const x of [-8, -3, 0, 5, 8]) {
    N.melt(x, 0); const [, , all, none] = uMelt.value.toArray(); assert.ok(none > all && all > 50);
    for (let i = 0; i < 200; i++) { const d = Math.abs(i - x); if (d < none) assert.ok(near.has(i), `${i} leaf by leaf from ${x}`); if (d > all) assert.ok(far.has(i), `${i} light from ${x}`); }
  }
  N.gather([[a, 1, 0, 0, 0]], 0, 0, 0); N.melt(0, 0); assert.ok(uMelt.value.w < 0, 'none near: all light');
});

test('too many: the nearest ones, crown and trunk alike', () => {
  const g = new THREE.BufferGeometry(), N = new NearTrees([g, g, g, g], new THREE.Material(), g, new THREE.Material(), 60), a = lot(100, 1), b = lot(100, 1), t = lot(100, 1);
  N.gather([[a, 0, 0, 0, 0], [b, 2, 0, 0, 0.3], [t, TRUNK, 0, 0, 0]], 0, 0, 60);
  assert.equal(N.meshes[0].count + N.meshes[2].count, 60); assert.deepEqual(xs(N.meshes[TRUNK]), xs(N.meshes[0]));
  // so thick a wood that melt() shows only the light ones: none may be taken out of them
  const M = new NearTrees([g, g, g, g], new THREE.Material(), g, new THREE.Material(), 8), c = lot(100, 1); M.gather([[c, 0, 0, 0, 0], [t, TRUNK, 0, 0, 0]], 0, 0, 60); assert.equal(c.count, 100); assert.equal(M.meshes[0].count, 0);
  assert.equal(within([1, 1, 1], 9, 2), 0); assert.equal(within([1, 2], 9, 2), 9);
});

test('a thinned crown keeps its outline and its cover', async () => {
  const { boughGeometry, thinned } = await import('../src/sim/boughs.js'), full = boughGeometry(3), less = thinned(full, 1 / 3);
  assert.equal(less.index.count * 3, full.index.count); assert.equal(less.index.array.reduce((a, b) => Math.max(a, b)), less.attributes.position.count - 1);
  full.computeBoundingBox(); less.computeBoundingBox(); const h = (g) => g.boundingBox.max.y - g.boundingBox.min.y; assert.ok(Math.abs(h(full) - h(less)) < 0.35, `${h(full)} ${h(less)}`);
  const area = (g) => { const p = new THREE.Vector3(), q = new THREE.Vector3(), r = new THREE.Vector3(), a = g.attributes.position, t = g.index.array; let s = 0; for (let k = 0; k < t.length; k += 3) { p.fromBufferAttribute(a, t[k]); q.fromBufferAttribute(a, t[k + 1]).sub(p); r.fromBufferAttribute(a, t[k + 2]).sub(p); s += q.cross(r).length() / 2; } return s; };
  assert.ok(Math.abs(area(less) / area(full) - 1) < 0.15);
});
