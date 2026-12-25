import test from 'node:test';
import assert from 'node:assert/strict';
import { Reel, GAP } from '../src/sim/reel.js';
import { Director, cuts } from '../src/sim/director.js';
import { Quad, STEP } from '../src/sim/physics.js';
import { QUADS } from '../src/sim/quads.js';
import { SimWorld } from '../src/sim/world.js';

const world = () => new SimWorld({ half: 400, groundAt: () => 0 });
const blank = () => ({ p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], n: [0, 0, 0, 0], cmd: {} });
function flight(seconds, reel, each = () => {}) {
  const q = new Quad(QUADS.freestyle5, { infiniteBattery: true }), w = world(), was = [];
  q.reset(0, 0.1, 0); for (let i = 0; i < 700; i++) q.step(w);
  q.flightT = 0; q.armed = true; q.mode = 'angle';
  for (let i = 0; i < seconds / STEP; i++) {
    const t = i * STEP; Object.assign(q.cmd, { roll: 0.4 * Math.sin(t * 0.7), pitch: 0.5, yaw: 0.1 * Math.sin(t * 0.3), climb: t < 3 ? 3 : 0 });
    each(q, t); q.step(w); reel.add(q, STEP); was.push([...q.p]);
  }
  return { q, w, was };
}

test('the film shows where it was, starting at take-off, and forgets what is over two minutes old', () => {
  const reel = new Reel(10), { was } = flight(6, reel);
  assert.ok(reel.length > 5 && reel.length <= 6, `${reel.length}`);
  const s = blank(), last = was.length - 1;
  for (const back of [0, 1, 2.51, 4]) {
    reel.at(reel.length - back, s); const p = was[Math.round(last - back / STEP)];
    assert.ok(Math.hypot(s.p[0] - p[0], s.p[1] - p[1], s.p[2] - p[2]) < 0.6, `${back} s from the end`);
    assert.ok(Math.abs(Math.hypot(...s.q) - 1) < 1e-6);
  }
  const long = new Reel(10); flight(25, long);
  assert.ok(Math.abs(long.length - 10) < 2 * GAP); assert.ok(long.at(0, s).flightT > 13);
});

test('after a reset the last flight can still be watched, until the next one takes off', () => {
  const reel = new Reel(20), { q, w } = flight(5, reel), n = reel.n;
  reel.cut(); q.reset(0, 0.1, 0); for (let i = 0; i < 700; i++) q.step(w); q.flightT = 0; q.armed = true; q.cmd.climb = -1;
  for (let i = 0; i < 300; i++) reel.add(q, STEP); assert.equal(reel.n, n);
  q.v[1] = 1; for (let i = 0; i < 21; i++) reel.add(q, STEP); assert.ok(reel.n < 3, `${reel.n}`);
});

test('cuts come every few seconds, not in the middle of a flip', () => {
  const reel = new Reel(60); flight(40, reel, (q, t) => { if (t > 9.5 && t < 10.1) { q.mode = 'acro'; q.cmd.roll = 1; } else q.mode = 'angle'; });
  const c = cuts(reel);
  assert.ok(c.length > 5); for (let i = 1; i < c.length; i++) { assert.ok(c[i] - c[i - 1] > 3.5 && c[i] - c[i - 1] < 7.1); assert.ok(reel.turning(c[i]) < 4, `${c[i]}`); }
  assert.ok(reel.length - c[c.length - 1] >= 3.9);
});

test('cameras stand in the open, see the quad, and use more than one kind of shot', () => {
  const reel = new Reel(60), { w } = flight(45, reel), d = new Director(reel, w, 0.25), eye = {}, look = {}, kinds = new Set();
  let worst = 0, small = 0, n = 0, far = 0, was = null;
  const t0 = performance.now(); for (let i = 0; i < d.cuts.length; i++) d.shot(d.cuts[i] + 0.01); worst = (performance.now() - t0) / d.cuts.length;
  for (let t = 0; t < reel.length; t += 1 / 30) {
    const fov = d.frame(t, eye, look), s = d.shot(t), p = reel.spot(t), a = Math.hypot(p[0] - eye.x, p[1] - eye.y, p[2] - eye.z);
    kinds.add(s.kind); n++;
    assert.ok(eye.y > 0.25 && Number.isFinite(fov) && fov >= 9 && fov <= 58, `${s.kind} ${eye.y} ${fov}`);
    const v = [p[0] - eye.x, p[1] - eye.y, p[2] - eye.z], u = [look.x - eye.x, look.y - eye.y, look.z - eye.z], off = Math.acos(Math.min(1, (v[0] * u[0] + v[1] * u[1] + v[2] * u[2]) / a / Math.hypot(...u))) * 57.3;
    if (off > fov / 2) far++; if (0.25 / a / (2 * Math.tan(fov / 115)) < 0.012) small++;
    if (was && was.i === s.i) assert.ok(Math.hypot(eye.x - was.x, eye.y - was.y, eye.z - was.z) < 1.6, `${s.kind} jumps at ${t}`);
    was = { ...eye, i: s.i };
  }
  assert.ok(kinds.size > 1, [...kinds].join()); assert.ok(far / n < 0.02, `out of the picture ${far} of ${n}`); assert.ok(small / n < 0.1, `a speck in ${small} of ${n}`);
  assert.ok(worst < 40, `${worst} ms to plan a shot`);
});

test('a very short flight can be watched too', () => {
  const reel = new Reel(20), { w } = flight(0.6, reel), d = new Director(reel, w), e = {}, l = {};
  assert.ok(Number.isFinite(d.frame(0, e, l)) && Number.isFinite(d.frame(reel.length, e, l)));
});

test('it sounds higher coming at you, lower going away', async () => {
  const { doppler } = await import('../src/sim/sound.js'), ear = { x: 0, y: 0, z: 0 };
  const near = (v, w) => assert.ok(Math.abs(v - w) < 0.002, `${v}`);
  near(doppler([0, 0, -20], [0, 0, 30], ear), 343 / 313); near(doppler([0, 0, 20], [0, 0, 30], ear), 343 / 373); near(doppler([5, 0, 0], [0, 0, 30], ear), 1);
  assert.ok(Number.isFinite(doppler([0, 0, 0], [0, 0, 30], ear)));
});

test('disarmed in the air, the film shows it falling', () => {
  const reel = new Reel(20), { q, w } = flight(5, reel), n = reel.n; q.armed = false;
  for (let i = 0; i < 0.8 / STEP; i++) { q.step(w); reel.add(q, STEP); }
  assert.ok(Math.abs(reel.n - n - 40) <= 1); const s = blank(); assert.equal(reel.at(reel.length, s).armed, false);
  let far = 0; const a = [], b = []; for (let t = 0; t < reel.length; t += GAP) { reel.spot(t, a); reel.spot(t + GAP, b); far = Math.max(far, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])); } assert.ok(far < 0.8, `${far}`);
});

test('a camera flying along keeps out of a post on the way', () => {
  const reel = new Reel(60); flight(30, reel);
  for (const place of [6, 9, 12, 17, 21]) {
    const open = new Director(reel, world(), 0.25), e = {}, l = {}; let post = null;
    for (let t = place; t < place + 3 && !post; t += 0.05) if (open.shot(t).kind !== 'stand') { open.frame(t, e, l); post = { ...e }; }
    if (!post) continue;
    const w = world(), solid = (x, y, z, r) => (Math.hypot(x - post.x, z - post.z) < 0.15 + r ? 1 : 0);
    const d = new Director(reel, { groundAt: () => 0, waterAt: () => NaN, foliage: () => 0, touch: solid, sweep: () => null }, 0.25);
    for (let t = 0; t < reel.length; t += 1 / 30) { d.frame(t, e, l); assert.ok(!solid(e.x, e.y, e.z, 0), `in the post at ${t.toFixed(2)}`); }
  }
});

test('the way flown, for the map: evenly spaced, with the last point', () => {
  const r = new Reel(10), q = { armed: true, crashed: null, p: [0, 5, 0], q: [0, 0, 0, 1], v: [10, 0, 0], w: [0, 0, 0], n: [0, 0, 0, 0], used: 0, cell: 4, amps: 0, cmd: { throttle: 0.5 }, flightT: 0, mode: 'acro' };
  assert.deepEqual(r.way(), []);
  for (let i = 0; i < 1000; i++) { q.p = [i * 0.04, 5, -i * 0.02]; r.add(q, 0.004); }
  const w = r.way(0.5); assert.ok(w.length >= 8 && w.length <= 10); assert.ok(Math.abs(w[1][0] - w[0][0] - 5) < 0.3); assert.ok(w[w.length - 1][0] > 39);
});
