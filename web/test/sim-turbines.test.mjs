import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { HUB_OUT, TIP_MS, TurbineMeshes, Turbines, headGeometry, rotorGeometry, spin, towerGeometry } from '../src/sim/turbines.js';

const one = (from = 180, mean = 6) => { const T = new Turbines(); T.add([[1000, 2000, 50, 80, 45], [1004, 2001, 50, 80, 45], [NaN, 0, 0, 80, 45], [2000, 2000, 0, 0, 45]], [900, 2100], -40); T.blow(from, mean); return T; };

test('a turbine two regions both list stands there once, in the simulator\u2019s metres', () => {
  const T = one(); assert.equal(T.list.length, 1); const t = T.list[0]; assert.deepEqual([t.x, t.z, t.y], [100, 100, 10]);
});

test('blades never go faster at the tip than they may, and never stand quite still', () => {
  for (const R of [10, 25, 46]) { assert.ok(spin(40, R) * R <= TIP_MS + 1e-9); assert.ok(spin(0, R) > 0); assert.ok(spin(5, R) < spin(8, R)); }
});

test('the shapes face outwards', () => {
  for (const g of [towerGeometry(), headGeometry(), rotorGeometry(true), rotorGeometry(false)]) {
    const p = g.attributes.position; let v = 0; const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let i = 0; i < p.count; i += 3) { a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2); v += a.dot(b.cross(c)) / 6; }
    assert.ok(v > 0, `${v}`); assert.ok(p.count < 9000);
  }
});

test('you hit what is drawn: points of the drawn blades, whatever the wind and the moment', () => {
  const g = rotorGeometry(true).attributes.position, v = new THREE.Vector3(), M = new THREE.Matrix4();
  for (const from of [0, 77, 180, 301]) {
    const T = one(from), m = new TurbineMeshes(); T.step(1.7); m.put(T, { x: 100, z: 100 }); const near = m.meshes[2]; assert.equal(near.count, 1); near.getMatrixAt(0, M);
    let n = 0, hit = 0; for (let i = 0; i < g.count; i += 7) { v.fromBufferAttribute(g, i).applyMatrix4(M); n++; if (T.hit(v.x, v.y, v.z, 0.1, 0)) hit++; }
    assert.ok(hit / n > 0.97, `${from}: ${hit} of ${n}`);
    // half way between two blades, well out: free
    const t = T.list[0], a = Math.PI / 3 - t.a, f = from * Math.PI / 180, q = 25, s = Math.sin(a) * q, up = Math.cos(a) * q, o = HUB_OUT * 45;
    assert.equal(T.hit(t.x + Math.cos(f) * s + Math.sin(f) * o, t.y + 80 + up, t.z + Math.sin(f) * s - Math.cos(f) * o, 0.1, 0), null);
    m.dispose();
  }
});

test('the drawn blades move the way a hit throws you', () => {
  const T = one(40, 7), t = T.list[0], g = new THREE.Vector3(0, 30, 0), at = () => { const m = new TurbineMeshes(), M = new THREE.Matrix4(); m.put(T, { x: 100, z: 100 }); m.meshes[2].getMatrixAt(0, M); m.dispose(); return new THREE.Vector3(0, 30 / 45, 0).applyMatrix4(M); };
  T.step(0.4); const p = at(), h = T.hit(p.x, p.y, p.z, 0.2); assert.equal(h.part, 'blade'); T.step(0.001); const q = at().sub(p).divideScalar(0.001);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(q.getComponent(k) - h.v[k]) < 0.6, `${q.toArray()} ${h.v}`);
  assert.ok(g && t);
});

test('the tower stands: outside free, inside pushed out', () => {
  const T = one(), h = T.hit(101, 30, 100, 0.1); assert.equal(h.part, 'tower'); assert.ok(h.n[0] > 0.99 && h.out > 0.5); assert.equal(T.hit(103, 30, 100, 0.1), null); assert.equal(T.hit(100, 300, 100, 0.1), null);
  assert.equal(T.hit(100, 10 + 80, 100, 0.1).part, 'tower', 'the head');
});
