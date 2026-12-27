import test from 'node:test';
import assert from 'node:assert/strict';
import { Rails, Route, Trains, COACH } from '../src/sim/trains.js';
import { coachGeometry } from '../src/sim/trainbody.js';

const line = (x0, z0, x1, z1, y) => ({ kind: 5, p: Float32Array.from([x0, z0, x1, z1]), ...(y ? { y: Float32Array.from(y) } : {}) });
const flat = () => 10;

test('a route goes from line to line, whichever way each was drawn', () => {
  const r = new Rails([line(-900, 0, -100, 0), line(300, 0.4, -100, 0.2), line(300, 0.4, 900, 0)]), w = new Route(r, { k: 0, at: 700, sign: 1 }, flat);
  assert.ok(w.to(900));
  const p = w.at(900, []);
  assert.ok(Math.abs(p[0] - 700) < 3 && Math.abs(p[2]) < 0.6 && Math.abs(p[1] - 10) < 1e-6);
});

test('the straightest way on is taken at a fork', () => {
  const r = new Rails([line(-400, 0, 0, 0), line(0, 0, 300, 90), line(0, 0, 400, 4)]), w = new Route(r, { k: 0, at: 0, sign: 1 }, flat);
  w.to(700); assert.ok(Math.abs(w.at(700, [])[2]) < 5);
});

test('a tunnel is gone through evenly, a street under a missing bridge is not followed down', () => {
  const g = (x) => (x > 100 && x < 220 ? 60 : x > 300 && x < 312 ? 4 : 10), r = new Rails([line(-300, 0, 100, 0), line(220, 1, 700, 1)]), w = new Route(r, { k: 0, at: 0, sign: 1 }, g);
  assert.ok(w.to(900));
  for (let s = 0; s < 900; s += 3) { const y = w.at(s, [])[1]; assert.ok(y > 9 && y < 11, `${s}: ${y}`); }
});

test('over a bridge it runs at the height of the deck', () => {
  const r = new Rails([line(-300, 0, 0, 0), line(0, 0, 200, 0, [10, 10]), line(200, 0, 500, 0)]), w = new Route(r, { k: 0, at: 0, sign: 1 }, (x) => (x > 5 && x < 195 ? -15 : 10));
  w.to(760); for (let s = 0; s < 760; s += 5) assert.ok(Math.abs(w.at(s, [])[1] - 10) < 0.3, `${s}`);
});

const run = (list, secs = 60, ground = flat, seed = 5) => {
  const t = new Trains({ ground, seed }); t.setRails(list);
  const seen = []; for (let i = 0; i < secs * 60; i++) { t.step(1 / 60, 0, 60); if (i % 30 === 0) seen.push(t.list.map((q) => ({ s: q.s, v: q.v, p: [...t.pos.slice(0, 3)] }))); }
  return [t, seen];
};

test('trains come, keep left and stay coupled', () => {
  const tracks = [line(-1500, 0, 1500, 0), line(1500, 3.4, -1500, 3.4)];          // z grows southwards: eastbound on the left is the northern one
  for (const seed of [1, 2, 3, 4, 5]) {
    const [t] = run(tracks, 20, flat, seed);
    assert.ok(t.list.length >= 1);
    for (const q of t.list) { const a = q.route.at(q.s, []), b = q.route.at(q.s - 10, []), east = a[0] > b[0]; assert.ok(Math.abs(a[2] - (east ? 0 : 3.4)) < 0.3, `${east} ${a[2]}`); }
    for (let i = 1; i < t.list[0].n; i++) { const d = Math.hypot(t.pos[i * 3] - t.pos[i * 3 - 3], t.pos[i * 3 + 2] - t.pos[i * 3 - 1]); assert.ok(Math.abs(d - COACH.l - COACH.gap) < 0.1); }
  }
});

test('it stops before the end of the line and comes back', () => {
  const [t, seen] = run([line(-700, 0, 300, 0)], 150);
  assert.ok(seen.flat().every((q) => q.p[0] < 300));
  assert.ok(seen.flat().some((q) => q.v < 0.1));
  assert.ok(t.time > 100);
});

test('new squares do not make a train jump', () => {
  const t = new Trains({ ground: flat }); t.setRails([line(-1500, 0, 1500, 0)]);
  while (!t.n) t.step(1 / 60, 0, 60);
  let was = t.pos.slice(0, 3);
  for (let i = 0; i < 900; i++) {
    if (i % 90 === 0) t.setRails([line(i % 180 ? -1500 : -1400, 0, 200, 0), line(1500, 0.1, 200, 0.1)]);
    t.step(1 / 60, 0, 60); const now = t.pos.slice(0, 3); assert.ok(Math.hypot(now[0] - was[0], now[2] - was[2]) < 0.6); was = now;
  }
});

test('no line, no train', () => { const [t] = run([], 5); assert.equal(t.n, 0); assert.equal(t.near(0, 0, 0), null); assert.equal(t.hit(0, 1, 0, 0.2), -1); });

test('you can hit a coach, not the air beside it', () => {
  const [t] = run([line(-1500, 0, 1500, 0)], 20), [x, y, z] = t.pos;
  assert.equal(t.hit(x, y + 2, z, 0.1), 0); assert.equal(t.hit(x, y + 2, z + 1.8, 0.1), -1); assert.equal(t.hit(x + 5, y + 4.1, z, 0.1), -1); assert.equal(t.hit(x, y + 3.91, z, 0.1), 0); assert.equal(t.hit(x + 9.5, y + 2, z + 1.4, 0.1), 0);
});

test('the coaches look outwards and are no bigger than they are to hit', () => {
  for (const cab of [0, 1]) {
    const g = coachGeometry(Boolean(cab)), p = g.getAttribute('position'), i = g.index.array; let vol = 0;
    for (let t = 0; t < i.length; t += 3) { const [a, b, c] = [i[t], i[t + 1], i[t + 2]].map((k) => [p.getX(k), p.getY(k), p.getZ(k)]); vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; }
    assert.ok(vol > 100 && vol < 220, `${vol}`);
    for (let k = 0; k < p.count; k++) assert.ok(Math.abs(p.getZ(k)) < 1.42 && p.getY(k) > -0.01 && p.getY(k) < 3.9 && Math.abs(p.getX(k)) < 10.5);
    assert.ok(i.length / 3 < 1600, `${i.length / 3} triangles`);
  }
});

test('two trains on one track stop short of each other', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const t = new Trains({ ground: flat, seed }); t.setRails([line(-700, 0, 700, 0)]); let most = 0;
    for (let i = 0; i < 300 * 30; i++) {
      t.step(1 / 30, 0, 60); most = Math.max(most, t.list.length); if (t.list.length < 2 || i % 10) continue;
      const [a, b] = t.list.map((q) => { const p = q.route.at(q.s, [])[0], r = q.route.at(q.s - q.n * (COACH.l + COACH.gap), [])[0]; return [Math.min(p, r), Math.max(p, r)]; });
      assert.ok(a[1] < b[0] || b[1] < a[0], `seed ${seed}, ${i / 30} s: ${a} ${b}`);
    }
  }
});

test('it goes back the way it came, past a junction, and its coaches stay put', () => {
  const t = new Trains({ ground: flat, seed: 1, most: 1 }); t.setRails([line(-800, 160, 0, 0), line(-150, 0, 0, 0), line(0, 0, 20, 0)]);
  let was = null, stood = 0, worst = 0;
  for (let i = 0; i < 400 * 30; i++) {
    t.step(1 / 30, 0, 60); const q = t.list[0]; if (!q) { was = null; stood = 0; continue; }
    const now = [q.route.at(q.s, [])[0], q.route.at(q.s - q.n * (COACH.l + COACH.gap), [])[0]].sort((a, b) => a - b); if (was) assert.ok(Math.abs(now[0] - was[0]) < 1, `${was} ${now}`); was = now;
    stood = q.v < 0.1 ? stood + 1 / 30 : 0; worst = Math.max(worst, stood);
  }
  assert.ok(worst < 60, `${worst}`);
});

test('points stay 4 metres apart across a gap', () => {
  const r = new Rails([line(-97.9, 0, 0, 0), line(5.9, 0, 400, 0)]), w = new Route(r, { k: 0, at: 0, sign: 1 }, flat); w.to(300);
  for (let i = 1; i < w.x.length; i++) assert.ok(Math.abs(w.x[i] - w.x[i - 1] - 4) < 1e-6, `${i}`);
});

test('the lamps know front from back when it stands still', () => { const [t] = run([line(-1500, 0, 1500, 0)], 20); assert.equal(t.cab[0], 1); assert.equal(t.cab[t.list[0].n - 1], 2); });

test('two at full speed head-on stop in time, one on a bridge above is no obstacle', () => {
  for (const up of [0, 9]) {
    const t = new Trains({ ground: flat }); t.setRails([line(-1500, 0, 1500, 0), line(1500, 0.5, -1500, 0.5, [10 + up, 10 + up])]); t.next = Infinity;
    const make = (k, at) => { const route = new Route(t.rails, { k, at, sign: 1 }, flat); route.to(700); return { route, s: 90, v: 24.1, n: 4, tint: 0, pace: 1.15, still: 0, t: 0 }; };
    t.list = [make(0, 700), make(1, 700)]; let least = Infinity, slow = Infinity;
    for (let i = 0; i < 60 * (up ? 28 : 50); i++) { t.step(1 / 60, 0, 60); if (t.list.length < 2) break; const [a, b] = t.list.map((q) => q.route.at(q.s, [])[0]); least = Math.min(least, b - a); slow = Math.min(slow, t.list[0].v); }
    if (up) assert.ok(slow > 15, `${slow}`); else assert.ok(least > 10 && slow < 0.5, `${least} ${slow}`);
  }
});

test('no train climbs a wall: the line ends there, also after new squares came in', () => {
  const g = (x) => (x > 100 ? 16 : 10), r = new Rails([line(-300, 0, 600, 0)]), w = new Route(r, { k: 0, at: 0, sign: 1 }, g);
  assert.equal(w.to(700), false);
  assert.ok(w.end && w.x[w.x.length - 1] < 125);
  w.renew(new Rails([line(-300, 0, 600, 0)])); assert.equal(w.to(700), false);
  for (let i = 1; i < w.y.length; i++) assert.ok(Math.abs(w.y[i] - w.y[i - 1]) <= 0.9);
  const hill = new Route(new Rails([line(-300, 0, 600, 0)]), { k: 0, at: 0, sign: 1 }, (x) => 10 + x * 0.05); assert.ok(hill.to(800));
});

test('a train ends its run before a deck that lies across the track, and passes under one with room', async () => {
  const { lowDecks } = await import('../src/sim/deckroads.js'), line = { kind: 5, w: 3, p: Float32Array.from([-300, 0, 300, 0]) }, ground = () => 10;
  for (const [deck, far] of [[12, false], [12.7, false], [13.2, true], [14, true], [17, true]]) {
    const tight = lowDecks([line], (x) => (Math.abs(x) < 6 ? deck : NaN), ground), r = new Route(new Rails([line], tight), { k: 0, at: 10, sign: 1 }, ground);
    assert.equal(r.to(550), far, `${deck}`); if (!far) assert.ok(Math.max(...r.x) < -4 && Math.max(...r.x) > -14, `${Math.max(...r.x)}`);
  }
});
