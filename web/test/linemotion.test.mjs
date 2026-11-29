import { test } from 'node:test';
import assert from 'node:assert/strict';
import { damp, quadAttitude } from '../src/linemotion.js';

const finite = (v) => [v.x, v.y, v.z].every(Number.isFinite);
const len = (v) => Math.hypot(v.x, v.y, v.z);

test('damp converges and is frame-rate independent', () => {
  assert.equal(damp(0, 1, 5, 0), 0);
  assert.ok(Math.abs(damp(0, 1, 5, 100) - 1) < 1e-9);
  const twice = damp(damp(0, 1, 5, 1 / 60), 1, 5, 1 / 60);
  assert.ok(Math.abs(twice - damp(0, 1, 5, 1 / 30)) < 1e-9);
});

test('hover is level', () => {
  const { up, fwd } = quadAttitude({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
  assert.ok(Math.abs(up.y - 1) < 1e-9);
  assert.ok(Math.abs(len(fwd) - 1) < 1e-9);
});

test('accelerating forward tilts the nose down (up leans forward)', () => {
  const { up, fwd } = quadAttitude({ x: 0, y: 0, z: 10 }, { x: 0, y: 0, z: 5 });
  assert.ok(up.z > 0.3);
  assert.ok(fwd.z > 0.8);
  assert.ok(Math.abs(up.x * fwd.x + up.y * fwd.y + up.z * fwd.z) < 1e-9, 'fwd is perpendicular to up');
});

test('turning left banks into the turn', () => {
  // moving +z, centripetal acceleration toward +x (centre of the turn)
  const { up } = quadAttitude({ x: 0, y: 0, z: 12 }, { x: 8, y: 0, z: 0 });
  assert.ok(up.x > 0.3);
});

test('degenerate tangent', () => {
  const { up, fwd } = quadAttitude({ x: 0, y: 0, z: 0 }, { x: 0, y: -9.81, z: 0 });
  assert.ok(finite(up) && finite(fwd));
  const r2 = quadAttitude({ x: 0, y: 5, z: 0 }, { x: 0, y: 0, z: 0 });
  assert.ok(finite(r2.up) && finite(r2.fwd));
});
