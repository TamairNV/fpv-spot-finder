import test from 'node:test';
import assert from 'node:assert/strict';
import { Rails } from '../src/sim/trains.js';
import { layTracks, SPACING, MOST } from '../src/sim/tracks.js';

const line = (a, b, c, d, y) => ({ p: Float32Array.from([a, b, c, d]), ...(y ? { y: Float32Array.from(y) } : {}) });
const rows = (v, n) => Array.from({ length: v.length / n }, (_, i) => v.slice(i * n, i * n + n));

test('sleepers lie at their spacing, rails join up, both near the camera only', () => {
  const t = layTracks(new Rails([line(-500, 3, 500, 3)]), 40, 0, () => 7), s = rows(t.sleepers, 5), r = rows(t.rails, 6);
  assert.ok(s.length > 150 && s.length < 190, `${s.length}`); assert.ok(s.every(([x, y, z]) => Math.abs(x - 40) < 59 && Math.abs(y - 7) < 1e-9 && Math.abs(z - 3) < 1e-6));
  for (let i = 1; i < s.length; i++) assert.ok(Math.abs(s[i][0] - s[i - 1][0] - SPACING) < 0.03);
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1][0] + r[i - 1][5] / 2 >= r[i][0] - r[i][5] / 2 - 1e-6);
});

test('steps in the ground are evened out; a bridge has its own height; nothing where the ground is unknown', () => {
  const y = rows(layTracks(new Rails([line(-100, 0, 100, 0)]), 0, 0, (x) => (x > 0 ? 0.6 : 0)).rails, 6).map((q) => q[1]); for (let i = 1; i < y.length; i++) assert.ok(y[i] - y[i - 1] < 0.3, `${y[i] - y[i - 1]}`);
  assert.ok(rows(layTracks(new Rails([line(-50, 0, 50, 0, [20, 20])]), 0, 0, () => 1).rails, 6).every((q) => q[1] === 20));
  assert.equal(layTracks(new Rails([line(-50, 0, 50, 0)]), 0, 0, () => NaN).rails.length, 0);
});

test('level with the road at a crossing', () => {
  const t = layTracks(new Rails([line(-100, 0, 100, 0)]), 0, 0, () => 0, [{ x: 0, z: 0, dx: 0, dz: 1, w: 6, reach: 5 }]);
  assert.ok(rows(t.sleepers, 5).every(([x]) => Math.abs(x) > 3)); assert.ok(rows(t.rails, 6).some((q) => q[1] === -0.1));
});

test('a marshalling yard keeps to the closest ones', () => {
  const t = layTracks(new Rails(Array.from({ length: 30 }, (_, i) => line(-300, i * 4, 300, i * 4))), 0, 0, () => 0);
  assert.equal(t.sleepers.length / 5, MOST.sleepers); assert.equal(t.rails.length / 6, MOST.rails); assert.ok(rows(t.sleepers, 5).every(([x, , z]) => Math.hypot(x, z) < 45));
});
