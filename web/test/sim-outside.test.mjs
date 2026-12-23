import test from 'node:test';
import assert from 'node:assert/strict';
import { clearUpTo, hidden, standFor } from '../src/sim/outside.js';

const open = { groundAt: () => 0, waterAt: () => NaN, touch: () => 0, foliage: () => 0 };
const wallAt = (x0) => ({ ...open, touch: (x, y, z, r) => (Math.abs(x - x0) < 0.2 + r ? 1 : 0) });

test('a camera behind the quad stops short of a wall', () => {
  const a = { x: 0, y: 2, z: 0 }, b = { x: 4, y: 2, z: 0 };
  assert.equal(clearUpTo(open, a, b), 1);
  const k = clearUpTo(wallAt(2), a, b);
  assert.ok(k > 0.2 && k * 4 < 1.8, String(k));
});

test('someone in a bush steps out of it, someone in the open stays', () => {
  const at = { x: 40, y: 5, z: 0 }, home = { x: 0, y: 1.7, z: 0 };
  assert.equal(standFor(open, home, at), home);
  const bush = { ...open, foliage: (x, y, z) => (Math.hypot(x, z) < 4 ? 1 : 0) }, eye = standFor(bush, home, at);
  assert.ok(Math.hypot(eye.x, eye.z) >= 4 && Math.hypot(eye.x, eye.z) < 12);
  assert.ok(hidden(bush, eye, at) < 0.5);
});

test('never in the water', () => {
  const w = { ...open, foliage: (x, y, z) => (Math.hypot(x, z) < 2 ? 1 : 0), waterAt: (x) => (x > 0 ? 0 : NaN) };
  assert.ok(standFor(w, { x: 0, y: 1.7, z: 0 }, { x: -30, y: 6, z: 20 }).x <= 0);
});
