import test from 'node:test';
import assert from 'node:assert/strict';
import { StickTrace } from '../src/sim/sticks.js';
import { Wind } from '../src/sim/wind.js';
import { buildCourse, courseId, cleanBests, through, Run, Tape, lapTime } from '../src/sim/course.js';
import { Quad, STEP } from '../src/sim/physics.js';
import { QUADS, QUAD_KEYS } from '../src/sim/quads.js';
import { SimWorld } from '../src/sim/world.js';

const flat = () => new SimWorld({ half: 160, groundAt: () => 0 });
const s = (v) => ({ roll: v, pitch: 0, yaw: 0, throttle: 0.5 });

test('sticks are read back between the samples, and a slow radio is noticed', () => {
  const t = new StickTrace(), o = {};
  for (let i = 0; i <= 50; i++) t.push(i * 4, s(i / 50));
  t.at(102, o);
  assert.ok(Math.abs(o.roll - 0.51) < 1e-9);
  assert.equal(t.at(9999, o), true); assert.equal(o.roll, 1);
  assert.ok(t.smooth <= 0.0035, `${t.smooth}`);
  const slow = new StickTrace();
  for (let i = 0; i <= 400; i++) slow.push(i * 4, s(Math.floor(i / 4) / 100));
  assert.ok(slow.smooth > 0.007, `${slow.smooth}`);
  assert.equal(new StickTrace().at(1, o), false);
});

test('a stick held still and then moved does not start moving early', () => {
  const t = new StickTrace(), o = {};
  for (let i = 0; i < 50; i++) t.push(i * 4, s(0));
  t.push(200, s(1));
  t.at(150, o); assert.equal(o.roll, 0);
  t.at(196, o); assert.equal(o.roll, 0);
});

test('wind: right way, right strength, calmer low down and behind a building', () => {
  const w = new Wind({ mean: 8, gust: 12, from: 270, groundAt: () => 0, topAt: (x) => (x > -20 && x < -10 ? 15 : 0) });
  const mean = (p) => { let a = [0, 0, 0], n = 60000; w.open = 1; for (let i = 0; i < n; i++) { const v = w.step(p, 5, 0.005); a = a.map((x, k) => x + v[k] / n); } return a; };
  const high = mean([80, 30, 0]), low = mean([80, 1, 0]), lee = mean([0, 3, 0]);
  assert.ok(high[0] > 6 && high[0] < 13 && Math.abs(high[2]) < 1.5, `from the west blows east ${high}`);
  assert.ok(low[0] < high[0] * 0.7, `${low[0]} low`);
  assert.ok(lee[0] < 2.5, `${lee[0]} in the lee`);
});

test('wind pushes a hovering quad downwind, and still air changes nothing', () => {
  const fly = (wind) => { const q = new Quad(QUADS.freestyle5, { infiniteBattery: true }), w = flat(); q.reset(0, 30, 0); q.armed = true; q.mode = 'angle'; q.cmd.climb = 0; q.wind = wind; for (let i = 0; i < 3000; i++) q.step(w); return q; };
  assert.ok(Math.abs(fly([0, 0, 0]).p[0]) < 0.3);
  const q = fly([6, 0, 0]);
  assert.ok(q.p[0] > 1.5 && q.v[0] < 6, `${q.p[0]} m`);
});

const path = () => { const positions = [], S = []; for (let i = 0; i <= 200; i++) { positions.push({ x: 0, y: 5, z: -i }); S.push(i); } return { positions, s: S, totalLength: 200 }; };

test('course: gaps in order with guide rings between, and a finish', () => {
  const c = buildCourse(path(), [{ centre: { x: 0, y: 5, z: -120 }, r: 1.5 }, { centre: { x: 0.5, y: 5, z: -50 }, r: 2 }, { centre: { x: 90, y: 5, z: -50 }, r: 2 }]);
  assert.deepEqual(c.rings.filter((r) => r.gap).map((r) => Math.round(r.s)), [50, 120]);
  assert.ok(c.rings.every((r, i) => !i || r.s > c.rings[i - 1].s));
  assert.equal(c.rings.at(-1).s, 200);
  assert.ok(through(c.rings[0], [0, 5, 0], [0, 5, -199]));
  assert.equal(buildCourse({ positions: [], s: [], totalLength: 0 }), null);
});

test('a short line is flown there and back, and the turns cannot be cut', () => {
  const p = path(); p.positions = p.positions.slice(0, 51); p.s = p.s.slice(0, 51); p.totalLength = 50;
  const c = buildCourse(p, [{ centre: { x: 0, y: 5, z: -25 }, r: 1.5 }]);
  assert.equal(c.laps, 2);
  assert.equal(c.rings.filter((r) => r.gap).length, 4);
  assert.ok(c.rings.every((r, i) => !i || r.s >= c.rings[i - 1].s));
  const r = new Run(c); let z = 0, dir = -1, n = 0;
  while (!r.done && n++ < 5000) { z += dir * 0.4; if (z < -53) dir = 1; if (z > 3) dir = -1; r.step([0, 5, z], true, 1 / 60); }
  assert.ok(r.done, `stuck at ${r.next} of ${c.rings.length}`);
  assert.ok(n * 0.4 > 195, `${n * 0.4} m flown`);
});

test('run: guides may be skipped, gaps may not, and the clock starts in the air', () => {
  const c = buildCourse(path(), [{ centre: { x: 0, y: 5, z: -100 }, r: 1.5 }]), r = new Run(c), gap = c.rings.findIndex((x) => x.gap);
  for (let i = 0; i < 60; i++) r.step([0, 0, 0], false, 1 / 60);
  assert.equal(r.t, 0);
  const go = (x, from, to) => { let last; for (let z = from; z > to; z -= 0.5) last = r.step([x, 5, z], true, 1 / 60) || last; return last; };
  go(4, 0, -140);
  assert.equal(r.next, gap, 'past the gap but not through it');
  r.step([9, 5, -80], true, 1 / 60); r.step([0, 5, -80], true, 1 / 60);
  assert.equal(go(0, -80, -110), 'gap');
  assert.equal(go(0, -110, -201), 'done');
  assert.ok(r.done && r.t > 5);
});

test('tape: plays back where the quad was, and survives storage', () => {
  const t = new Tape(), q = { p: [0, 0, 0], q: [0, 0, 0, 1] };
  for (let i = 0; i < 300; i++) { q.p = [i / 60, 2, -i / 30]; t.add(q, 1 / 60); }
  const u = new Tape(JSON.parse(JSON.stringify(t.d))), o = {};
  assert.ok(u.at(2.55, o));
  assert.ok(Math.abs(o.p[0] - 2.55) < 0.06 && Math.abs(o.p[2] + 5.1) < 0.12, `${o.p}`);
  assert.equal(new Tape().at(1, o), false);
  assert.equal(lapTime(75.26), '1:15.3');
  assert.equal(lapTime(59.96), '1:00.0');
});

test('turtle mode: every quad gets back on its feet from upside down', () => {
  for (const key of QUAD_KEYS) for (const [roll, pitch] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const q = new Quad(QUADS[key], { infiniteBattery: true }), w = flat();
    q.reset(0, 0.3, 0); q.q = [0, 0, 1, 0.02]; q.updateBasis(); q.crash('ground', 5);
    for (let i = 0; i < 1500; i++) q.step(w);
    assert.ok(q.up[1] < 0, `${key} rests on its back`);
    let left = 6000;
    for (; left && q.crashed; left--) { q.pickUp(); Object.assign(q.cmd, { roll: q.turtle ? roll : 0, pitch: q.turtle ? pitch : 0 }); q.step(w); }
    assert.ok(!q.crashed && q.up[1] > 0.6 && !q.armed, `${key} ${roll},${pitch} up ${q.up[1].toFixed(2)}`);
    assert.ok(q.p[1] < 3, `${key} hopped ${q.p[1].toFixed(1)} m`);
  }
  const q = new Quad(QUADS.freestyle5); q.reset(0, 1, 0); q.crash('building', 30);
  assert.equal(q.pickUp(), false, 'too hard a hit');
});

test('a gap flown twice is two rings, and a turn home is never left out', () => {
  // out past a gap at z -30, round, and back through it
  const positions = [], S = [];
  for (let i = 0; i <= 200; i++) { positions.push({ x: i <= 100 ? 0 : 0.2, y: 5, z: i <= 100 ? -i : i - 200 }); S.push(i); }
  const c = buildCourse({ positions, s: S, totalLength: 200 }, [{ centre: { x: 0.1, y: 5, z: -30 }, r: 2 }, { centre: { x: 0.1, y: 5, z: -30 }, r: 2 }]);
  assert.deepEqual(c.rings.filter((r) => r.gap).map((r) => r.s), [30, 170]);
  const p = path(); p.positions = p.positions.slice(0, 41); p.s = p.s.slice(0, 41); p.totalLength = 40;
  const d = buildCourse(p, [{ centre: { x: 0, y: 5, z: -6 }, r: 1.5 }]);
  assert.equal(d.rings.filter((r) => r.turn && Math.abs(r.c[2]) < 0.01).length, d.laps);
  assert.notEqual(courseId(c), courseId(d));
  assert.equal(courseId(d), courseId(buildCourse(p, [{ centre: { x: 0, y: 5, z: -6 }, r: 1.5 }])));
});

test('saved bests: rubbish is left out', () => {
  const good = { k: 'a', t: 12.3, d: Array(21).fill(0) };
  assert.deepEqual(cleanBests([good, null, 5, { k: 'b', t: 'x', d: [] }, { k: 'c', t: 3, d: [1, 2] }, { k: 'd', t: -1, d: good.d }, { k: 'e', t: 2, d: Array(14).fill('no') }]), [good]);
  for (const x of [null, 7, 'x', { find: 1, filter: 2 }]) assert.deepEqual(cleanBests(x), []);
});
