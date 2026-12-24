import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { bushColour, bushGeometry, lightBush, Thicket } from '../src/sim/bushes.js';

test('a bush fills its unit space, sits on the ground and has a middle that never thins out', () => {
  const g = bushGeometry(), { position: p, aLean: l, aRank: r, normal: n, uv } = g.attributes;
  let wide = 0, top = 0, low = 1, core = 0;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) - l.getX(i), y = p.getY(i) - l.getY(i), z = p.getZ(i) - l.getZ(i);
    wide = Math.max(wide, Math.hypot(x, z)); top = Math.max(top, y); low = Math.min(low, y);
    if (!l.getX(i) && !l.getY(i) && !l.getZ(i)) { core++; assert.equal(r.getX(i), 0); assert.ok(Math.hypot(uv.getX(i) - 0.75, uv.getY(i) - 0.25) < 0.11, 'on the solid bit of the picture'); }
    else { assert.ok(r.getX(i) > 0 && r.getX(i) < 1); assert.ok(uv.getX(i) >= 0.5 && uv.getY(i) <= 0.5, 'its own quarter'); }
    assert.ok([n.getX(i), n.getY(i), n.getZ(i), p.getX(i), p.getY(i), p.getZ(i)].every(Number.isFinite));
  }
  assert.ok(core > 100); assert.ok(wide > 0.8 && wide < 1.45, `${wide}`); assert.ok(top > 0.85 && top < 1.4, `${top}`); assert.ok(low >= 0 && low < 0.1, `${low}`);
  assert.deepEqual([...bushGeometry().attributes.position.array.slice(0, 60)], [...p.array.slice(0, 60)], 'the same bush every time');
});

test('bush colours are greens, whatever the place and dice', () => {
  for (let i = 0; i < 400; i++) { const c = bushColour(i * 13.7 - 2000, i * 7.1, (i * 0.37) % 1, (i * 0.61) % 1); assert.ok(c.g > c.b && c.g >= c.r * 0.85 && c.g < 0.5, c.getHexString()); }
});

test('the light bush is a third of the triangles, as wide and as high', () => {
  const box = (g) => { g.computeBoundingBox(); return g.boundingBox; }, a = bushGeometry(), b = lightBush();
  assert.ok(b.index.count < a.index.count * 0.4, `${b.index.count / 3} of ${a.index.count / 3}`);
  for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(box(a).max[k] - box(b).max[k]) < 0.25, k);
});

test('a far bush is the near one without its last sprigs', () => {
  const a = bushGeometry().attributes, b = bushGeometry({ upTo: 0.3, middle: [6, 2] }).attributes, sprigs = (g) => { const out = []; for (let i = 0; i < g.aRank.count; i++) if (g.aRank.getX(i) > 0 && g.aRank.getX(i) <= 0.3) out.push(g.position.getX(i), g.position.getY(i), g.position.getZ(i)); return out; };
  assert.ok(sprigs(b).length > 300); assert.deepEqual(sprigs(b), sprigs(a));
  assert.ok(Math.max(...b.aRank.array) >= 0.28 && Math.max(...b.aRank.array) <= 0.3);
});

test('the thicket draws every bush once, whole ones near you, and leaves its sources alone', () => {
  const src = new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial(), 200), M = new THREE.Matrix4(), c = new THREE.Color(0.2, 0.3, 0.1);
  for (let i = 0; i < 200; i++) { src.setMatrixAt(i, M.makeScale(1, i === 7 ? 0 : 2, 1).setPosition(i * 2 - 200, 5, 10)); src.setColorAt(i, c); }
  const before = src.instanceMatrix.array.slice(), t = new Thicket(new THREE.MeshBasicMaterial());
  for (const eye of [0, 40, -150]) {
    assert.ok(t.due(eye, 0, false)); t.gather([[src, 100, 3, 0]], eye, 0, false); assert.ok(!t.due(eye + 5, 0, false) && t.due(eye + 5, 0, true) && t.due(eye + 8, 0, false));
    const xs = [];
    t.meshes.forEach((o, k) => { for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, M); const [x, y, z] = [12, 13, 14].map((e) => M.elements[e]); xs.push(x); assert.equal(y, 8); assert.equal(k === 0, Math.hypot(x - eye, z) < 68);
      assert.ok(o.boundingSphere.center.distanceTo(new THREE.Vector3(x, y, z)) + 2 < o.boundingSphere.radius); } });
    assert.deepEqual(xs.sort((a, b) => a - b), Array.from({ length: 200 }, (_, i) => i * 2 - 100).filter((_, i) => i !== 7));
  }
  assert.deepEqual(src.instanceMatrix.array, before);
  t.gather([], 0, 0, false); assert.ok(t.meshes.every((o) => !o.visible));
});
