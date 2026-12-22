import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTrack, nearestOn, legOf, stretch, AHEAD } from '../src/sim/linetrack.js';
import { buildCourse } from '../src/sim/course.js';
import { cleanSettings } from '../src/sim/settings.js';

// fn(k 0..1) -> { at, up }: a path shaped like buildFlightPath's answer
function pathOf(fn, n = 400) {
  const P = [], U = [], s = [0];
  for (let i = 0; i < n; i++) { const { at, up = [0, 1, 0] } = fn(i / (n - 1)); P.push({ x: at[0], y: at[1], z: at[2] }); U.push({ x: up[0], y: up[1], z: up[2] }); if (i) s.push(s[i - 1] + Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y, P[i].z - P[i - 1].z)); }
  return { positions: P, s, totalLength: s.at(-1), totalTime: 10, sampleAt: (t) => ({ att: { up: U[Math.round((t / 10) * (n - 1))] } }) };
}
const straight = (L) => pathOf((k) => ({ at: [k * L, 5, 0] }));
const loop = pathOf((k) => { const a = k * 2 * Math.PI; return { at: [6 * Math.sin(a), 8 - 6 * Math.cos(a), k * 0.5], up: [-Math.sin(a), Math.cos(a), 0] }; });

test('the ribbon runs half a metre under the path, and never under the ground', () => {
  const t = makeTrack(straight(100));
  assert.ok(t.pts.every((q) => Math.abs(q.c[1] - 4.5) < 1e-6 && Math.abs(q.right[1]) < 1e-6));
  assert.equal(t.pts.at(-1).s, t.length);
  assert.ok(makeTrack(straight(100), { groundAt: () => 4.8 }).pts.every((q) => Math.abs(q.c[1] - 4.95) < 1e-6));
  assert.ok(makeTrack(straight(100), { groundAt: () => 7 }).pts.every((q) => q.c[1] <= 5), 'nor above the path');
});

test('round a loop the ribbon stays on the outside', () => {
  const t = makeTrack(loop);
  for (const q of t.pts.slice(3)) assert.ok(Math.hypot(q.c[0], q.c[1] - 8) > 6.3, `${q.s}`);
});

test('straight up off the pad, and a roll in the middle: no NaN, no broken frame', () => {
  const up = makeTrack(pathOf((k) => ({ at: k < 0.3 ? [0, k * 40, 0] : [(k - 0.3) * 80, 12, 0] })));
  const roll = makeTrack(pathOf((k) => ({ at: [k * 60, 9, 0], up: k > 0.5 ? [0, -1, 0] : [0, 1, 0] })));
  const down = makeTrack(pathOf((k) => ({ at: [0, 60 - k * 50, 0] })));
  for (const t of [up, roll, down]) for (const q of t.pts) {
    assert.ok([...q.c, ...q.up, ...q.right].every(Number.isFinite));
    assert.ok(Math.abs(Math.hypot(...q.up) - 1) < 1e-6 && Math.abs(Math.hypot(...q.right) - 1) < 1e-6);
  }
  assert.ok(roll.pts.at(-1).up[1] < -0.95, 'ends up upside down');
});

test('nothing to follow gives no track', () => {
  assert.equal(makeTrack(null), null);
  assert.equal(makeTrack(pathOf((k) => ({ at: [k * 4, 2, 0] }))), null);
});

test('where the line crosses itself you stay on your own bit; far off, the nearest one counts', () => {
  const eight = makeTrack(pathOf((k) => { const a = k * 2 * Math.PI; return { at: [40 * Math.sin(a), 5, 20 * Math.sin(2 * a)] }; }));
  const mid = eight.length / 2;
  assert.ok(Math.abs(nearestOn(eight, [0, 5, 0], mid) - mid) < 3);
  assert.ok(nearestOn(eight, [0, 5, 0], 2) < 5);
  const far = eight.pts[Math.round(eight.pts.length * 0.75)];
  assert.ok(Math.abs(nearestOn(eight, far.at, 5) - far.s) < 2);
});

test('there and back: the leg turns round, and stops at the ring that has to be flown', () => {
  const path = straight(60), c = buildCourse(path, [{ centre: { x: 30, y: 5, z: 0 }, r: 1.5 }]), t = makeTrack(path);
  assert.ok(c.laps >= 1);
  let back = 0;
  c.rings.forEach((r, i) => {
    const g = legOf(c, i), home = Math.floor((r.s - 1e-6) / 60) % 2 === 1;
    assert.equal(g.dir, home ? -1 : 1, `ring ${i}`);
    assert.ok(g.lo >= -1e-6 && g.hi <= 60 + 1e-6 && g.hi > g.lo, `ring ${i} ${g.lo} ${g.hi}`);
    assert.ok(r.c[0] >= g.lo - 0.5 && r.c[0] <= g.hi + 0.5, 'the ring is on it');
    back += home;
  });
  assert.ok(back > 0);
  assert.equal(legOf(c, c.rings.length), null);
  const gap = c.rings.findIndex((r) => r.gap);
  for (const [i, x, dir] of [[gap, 50, 1], [c.rings.findIndex((r) => r.gap && r.s > 60), 10, -1]]) {
    const w = stretch(t, { show: 'next', p: [x, 5, 0], course: c, next: i });
    assert.equal(w.dir, dir);
    assert.ok((30 - w.at) * dir > 3 && (30 - w.at) * dir < 7, `past a missed gap the line still starts before it: ${w.at}`);
  }
  assert.equal(stretch(t, { show: 'next', p: [50, 5, 0], course: c, next: c.rings.length }), null);
});

test('stretch: off, next, whole', () => {
  const t = makeTrack(straight(200));
  assert.equal(stretch(t, { show: 'off', p: [0, 5, 0] }), null);
  const n = stretch(t, { show: 'next', p: [80, 9, 3] });
  assert.ok(Math.abs(n.at - 80) < 1.1 && n.ahead === AHEAD && n.dir === 1);
  assert.ok(stretch(t, { show: 'next', p: [300, 5, 0] }).at <= 180.1, 'something left to see at the end');
  assert.equal(stretch(t, { show: 'all', p: [80, 5, 0] }).ahead, Infinity);
  assert.equal(stretch(t, { show: 'all', p: [80, 5, 0] }).s, null, 'nothing to look up every frame');
});

test('settings: off when flying around, on when flying the line, rubbish ignored', () => {
  assert.deepEqual(cleanSettings().showLine, { free: 'off', line: 'next' });
  assert.deepEqual(cleanSettings({ showLine: { free: 'all', line: 'x' } }).showLine, { free: 'all', line: 'next' });
  assert.deepEqual(cleanSettings({ showLine: 3 }).showLine, { free: 'off', line: 'next' });
});
