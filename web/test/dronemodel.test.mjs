import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { QUADS } from '../src/sim/quads.js';
import { blade, DroneModel } from '../src/sim/dronemodel.js';
import { fall, inSun } from '../src/sim/castshadow.js';

// the labels are painted on a canvas: here, one that does nothing
const g2d = new Proxy({}, { get: (t, k) => (k === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : k === 'createLinearGradient' ? () => ({ addColorStop() {} }) : () => {}), set: () => true });
globalThis.document ||= { createElement: () => ({ getContext: () => g2d }) };

for (const [key, spec] of Object.entries(QUADS)) test(`${key}: true size, props where the physics has its motors, few meshes`, () => {
  const m = new DroneModel(key, spec, null), [lx, lz] = spec.arm;
  m.group.updateMatrixWorld(true);
  let draws = 0, tris = 0;
  m.group.traverse((o) => {
    if (!o.isMesh) return;
    const p = o.geometry.attributes.position.array, n = o.geometry.attributes.normal.array;
    assert.ok(p.every(Number.isFinite) && n.every(Number.isFinite), 'no broken points');
    assert.ok(o.geometry.index.array.every((i) => i < p.length / 3));
    if (o.material !== m.props[0].disc.material && !m.props.some((q) => q.disc === o)) { draws++; tris += o.geometry.index.count / 3; }
  });
  assert.ok(draws <= 7, `${draws} meshes`); assert.ok(tris < 42000, `${tris} triangles`);
  assert.deepEqual(m.props.map((q) => [Math.sign(q.g.position.x), Math.sign(q.g.position.z), q.dir]), [[-1, -1, 1], [1, -1, -1], [-1, 1, -1], [1, 1, 1]]);
  for (const q of m.props) { assert.ok(Math.abs(Math.abs(q.g.position.x) - lx) < 1e-9 && Math.abs(Math.abs(q.g.position.z) - lz) < 1e-9); }
  const hull = new THREE.Box3().setFromObject(m.body.children[0]), wide = spec.duct || 0.0145;
  assert.ok(hull.max.x < lx + wide * 1.12 && hull.max.x > lx + wide * 0.85, `half width ${hull.max.x}`);
  const rest = Math.min(spec.body.y - spec.body.r, spec.duct ? -spec.duct * 0.8 : spec.motorY * 0.7 - spec.propR * 0.92);
  assert.ok(Math.abs(new THREE.Box3().setFromObject(m.body).min.y - rest) < 1e-3, 'stands on the ground');
  m.spin([0, 0, 0, 0], 0.02); assert.ok(m.props.every((q) => q.g.visible && !q.disc.visible) && !m.blurred);
  m.spin([0.6, 0.6, 0.6, 0.6], 0.02); assert.ok(m.props.every((q) => !q.g.visible && q.disc.visible) && m.blurred);
  let left = 0; m.group.traverse((o) => { if (o.isMesh) { left++; o.geometry.addEventListener('dispose', () => left--); } });
  m.dispose(); assert.ok(left <= 0, 'every shape let go');
});

test('a blade stays inside its circle and is mirrored for the other direction', () => {
  const a = blade(0.0648, 0.006, 0.02, 1).attributes.position, b = blade(0.0648, 0.006, 0.02, -1).attributes.position;
  for (let i = 0; i < a.count; i++) {
    assert.ok(Math.hypot(a.getX(i), a.getZ(i)) < 0.0648 * 1.02);
    assert.ok(Math.abs(a.getZ(i) + b.getZ(i)) < 1e-9 && Math.abs(a.getY(i) - b.getY(i)) < 1e-9);
  }
});

test('a shadow falls away from the sun, on a slope too', () => {
  const dir = new THREE.Vector3(1, 1, 0).normalize();
  const f = fall(0, 10, 0, dir, () => 0); assert.ok(Math.abs(f.x + 10) < 1e-6 && f.y === 0 && f.z === 0);
  const hill = (x) => -x * 0.2, s = fall(0, 10, 0, dir, hill);          // rises on the side the shadow falls
  assert.ok(Math.abs(s.x + 10 / 1.2) < 0.2, `${s.x}`); assert.ok(Math.abs(s.y - hill(s.x)) < 1e-9);
  assert.equal(fall(3, -1, 2, dir, () => 0).x, 3, 'under the ground: right here');
});

test('in the sun, behind a wall, under leaves, behind a hill', () => {
  const dir = new THREE.Vector3(1, 1, 0).normalize(), open = { groundAt: () => 0, sweep: () => null, foliage: () => 0 };
  assert.equal(inSun(open, 0, 0.1, 0, dir), 1);
  assert.equal(inSun({ ...open, sweep: (ax, ay, az, bx) => (ax < 8 && bx >= 8 ? { t: 0.5 } : null) }, 0, 0.1, 0, dir), 0);
  const leaves = inSun({ ...open, foliage: (x) => (x > 4 && x < 5.5 ? 0.6 : 0) }, 0, 0.1, 0, dir); assert.ok(leaves > 0.2 && leaves < 0.95);
  assert.equal(inSun({ ...open, groundAt: (x) => (x > 20 ? 60 : 0) }, 0, 0.1, 0, dir), 0);
});
