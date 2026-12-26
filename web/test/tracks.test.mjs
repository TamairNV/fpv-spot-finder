import test from 'node:test';
import assert from 'node:assert/strict';
import { Rails, Route } from '../src/sim/trains.js';
import { layTracks, SPACING, MOST } from '../src/sim/tracks.js';

const line = (a, b, c, d, y) => ({ p: Float32Array.from([a, b, c, d]), ...(y ? { y: Float32Array.from(y) } : {}) });
const rows = (v, n) => Array.from({ length: v.length / n }, (_, i) => v.slice(i * n, i * n + n));

test('sleepers lie at their spacing, rails join up, both near the camera only', () => {
  const t = layTracks(new Rails([line(-500, 3, 500, 3)]), 40, 0, () => 7), s = rows(t.sleepers, 5), r = rows(t.rails, 6);
  assert.ok(s.length > 150 && s.length < 190, `${s.length}`); assert.ok(s.every(([x, y, z]) => Math.abs(x - 40) < 59 && Math.abs(y - 7) < 1e-6 && Math.abs(z - 3) < 1e-6));
  for (let i = 1; i < s.length; i++) assert.ok(Math.abs(s[i][0] - s[i - 1][0] - SPACING) < 0.03);
  for (let i = 1; i < r.length; i++) assert.ok(r[i - 1][0] + r[i - 1][5] / 2 >= r[i][0] - r[i][5] / 2 - 1e-6);
});

test('steps in the ground are evened out; a bridge has its own height; nothing where the ground is unknown', () => {
  const y = rows(layTracks(new Rails([line(-100, 0, 100, 0)]), 0, 0, (x) => (x > 0 ? 0.6 : 0)).rails, 6).map((q) => q[1]); for (let i = 1; i < y.length; i++) assert.ok(y[i] - y[i - 1] < 0.3, `${y[i] - y[i - 1]}`);
  assert.ok(rows(layTracks(new Rails([line(-50, 0, 50, 0, [20, 20])]), 0, 0, () => 1).rails, 6).every((q) => Math.abs(q[1] - 20.02) < 1e-6))          // 2 cm clear of the deck;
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

test('sleepers stay where they are when the camera moves on; a line that comes back is laid only where it is near', () => {
  const r = new Rails([line(-500, 3, 500, 3)]), a = rows(layTracks(r, 0, 0, () => 0).sleepers, 5), b = rows(layTracks(r, 14, 0, () => 0).sleepers, 5), at = new Set(a.map((q) => q[0].toFixed(3)));
  assert.ok(b.filter((q) => at.has(q[0].toFixed(3))).length > 100);
  const u = layTracks(new Rails([{ p: Float32Array.from([-600, 0, 400, 0, 400, 60, -600, 60]) }]), -300, 0, () => 0); assert.ok(rows(u.rails, 6).every(([x, , z]) => Math.hypot(x + 300, z) < 123)); assert.ok(rows(u.rails, 6).some((q) => q[2] === 60));
});

test('a train runs on the track that is drawn, up a ramp, over a dip and on to a bridge', () => {
  const g = (x) => (x < 0 ? 0 : x < 10 ? x / 5 : 2) - (Math.abs(x + 60) < 5 ? 4 : 0), r = new Rails([line(-200, 0, 60, 0), line(60, 0, 100, 0, [2, 2])]), w = new Route(r, { k: 0, at: 0, sign: 1 }, g); w.to(290);
  const laid = rows(layTracks(r, 0, 0, g).rails, 6); assert.ok(laid.length > 55);
  for (const [x, y] of laid) { const h = w.at(x + 200, [])[1]; assert.ok(Math.abs(h - y) < 0.12, `${x} ${y} ${h}`); if (Math.abs(x + 60) < 5) assert.ok(y > -0.5, `${x} ${y}`); assert.ok(y > (x < 0 ? 0 : x < 10 ? x / 5 : 2) - 0.6); }
});

test('heights nobody knew yet are filled in when the ground comes', () => {
  let known = false; const g = (x) => (known || x < 0 ? 5 : NaN), r = () => new Rails([line(-200, 0, 200, 0)]), w = new Route(r(), { k: 0, at: 0, sign: 1 }, (x) => (known ? 9 : g(x))); w.to(390);
  known = true; w.renew(r()); assert.ok(Math.abs(w.at(350, [])[1] - 9) < 1e-6);
});

test('ground that comes later: even across a gap, and the same on both sides of a join', () => {
  let known = false; const g = (x) => (x < 25 ? 0 : known ? 4 : NaN), make = () => new Rails([line(-100, 0, 0, 0), line(40, 0, 200, 0)]), w = new Route(make(), { k: 0, at: 0, sign: 1 }, g); w.to(250);
  known = true; w.renew(make()); for (let s = 0; s < 246; s += 4) assert.ok(Math.abs(w.at(s + 4, [])[1] - w.at(s, [])[1]) < 0.8, `${s}`);
  known = false; const r = new Rails([line(-52, 0, 0, 0), line(0, 0, 52, 0)]), h = (x) => (x <= 0 ? 0 : known ? 3 : NaN); r.height(0, 52, h); known = true;
  assert.ok(Math.abs(r.height(0, 52, h) - r.height(1, 0, h)) < 0.05);
});

test('a yard in five hundred bits is laid quickly', () => {
  const r = new Rails(Array.from({ length: 500 }, (_, i) => line((i % 25) * 8 - 100, Math.floor(i / 25) * 6 - 60, (i % 25) * 8 - 95, Math.floor(i / 25) * 6 - 60))); layTracks(new Rails(r.lines), 0, 0, () => 0);
  const t = performance.now(); layTracks(r, 0, 0, () => 0); const ms = performance.now() - t; assert.ok(ms < 25, `${ms}`);
});

test('from high up there are no rails to draw', async () => {
  const { layTracks } = await import('../src/sim/tracks.js');
  const { Rails } = await import('../src/sim/trains.js');
  const net = new Rails([{ kind: 5, w: 4, p: Float32Array.from([-200, 0, 200, 0]) }]), flat = () => 0;
  const at = (y) => layTracks(net, 0, 0, flat, [], undefined, y);
  assert.ok(at(3).rails.length > 0 && at(3).sleepers.length > 0);
  assert.equal(at(70).sleepers.length, 0); assert.ok(at(70).rails.length > 0 && at(70).rails.length < at(3).rails.length);
  assert.equal(at(100).rails.length, 0);
});
