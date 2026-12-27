import test from 'node:test';
import assert from 'node:assert/strict';
import { Pace } from '../src/sim/pace.js';

// a machine: how long a frame takes at a level
const run = (p, seconds, cost, share) => { let n = 0; for (let t = 0; t < seconds;) { const c = cost(p.level), dt = Math.max(1 / 60, c); if (p.frame(dt, dt * share)) n++; t += dt; } return n; };

test('a machine that keeps up is left alone', () => {
  const p = new Pace();
  assert.equal(run(p, 120, () => 0.012, 0.3), 0);
  assert.deepEqual(p.level, { trees: 0, near: 0, grass: 0, pixels: 0 });
});

test('slow processor: scenery goes, the picture stays sharp', () => {
  const p = new Pace();
  run(p, 15, (l) => 0.036 - 0.008 * l.grass - 0.01 * l.near, 0.95);
  assert.deepEqual(p.level, { trees: 0, near: 1, grass: 1, pixels: 0 });
});

test('slow graphics card: pixels first', () => {
  const p = new Pace();
  run(p, 15, (l) => 0.032 - 0.008 * l.pixels, 0.2);
  assert.deepEqual(p.level, { trees: 0, near: 0, grass: 0, pixels: 1 });
});

test('a passing load: everything comes back', () => {
  const p = new Pace();
  run(p, 6, () => 0.04, 0.2);
  assert.ok(p.taken.length > 1);
  run(p, 400, () => 0.01, 0.2);
  assert.deepEqual(p.level, { trees: 0, near: 0, grass: 0, pixels: 0 });
});

test('no hunting up and down: a step that fails once is not tried again', () => {
  const p = new Pace(), cost = (l) => (l.pixels ? 0.015 : 0.03);
  run(p, 60, cost, 0.2);
  assert.equal(run(p, 600, cost, 0.2), 0);
  assert.equal(p.level.pixels, 1);
});

test('a few late frames and a hidden page do nothing, and it stops at the bottom', () => {
  const p = new Pace();
  let n = 0;
  for (let i = 0; i < 3000; i++) if (p.frame(i % 12 ? 1 / 60 : 0.05, 0.005)) n++;
  for (let i = 0; i < 100; i++) if (p.frame(3, 0.01)) n++;
  assert.equal(n, 0);
  run(p, 60, () => 0.08, 0.5);
  assert.deepEqual(p.level, { trees: 1, near: 1, grass: 1, pixels: 3 });
});

test('graphics card: not all the pixels before anything else', () => {
  const p = new Pace(), seen = [];
  for (let i = 0; i < 3000; i++) if (p.frame(0.05, 0.005)) seen.push(p.taken.at(-1));
  assert.deepEqual(seen, ['pixels', 'near', 'pixels', 'grass', 'trees', 'pixels']);
});

test('a step that will not come back does not hold up the others', () => {
  const p = new Pace();
  for (let i = 0; i < 160; i++) p.frame(0.05, 0.005);
  const last = p.taken.at(-1), before = p.taken.length;
  assert.ok(before >= 3);
  run(p, 600, (l) => (l[last] < p.taken.filter((s) => s === last).length || l[last] === 0 ? 0.03 : 0.01), 0.2);
  assert.equal(p.level[last] > 0, true);
  assert.equal(p.taken.length, p.level[last]);
});

test('only what makes a difference is given up, or tried again', () => {
  const p = new Pace(), chase = { grass: true };
  for (let i = 0; i < 3000; i++) p.frame(0.05, 0.005, chase);
  assert.deepEqual(p.taken, ['grass']);
  const q = new Pace();
  for (let i = 0; i < 60; i++) q.frame(0.05, 0.005);
  assert.deepEqual(q.taken, ['pixels']);
  for (let i = 0; i < 9000; i++) q.frame(1 / 60, 0.005, chase);
  assert.deepEqual(q.taken, ['pixels'], 'pixels wait for the goggles');
});

test('always a bit behind the screen counts as slow; keeping up with a slower screen, or one hiccup, does not', () => {
  const fly = (dts, s) => { const p = new Pace(); let n = 0; for (let t = 0, i = 0; t < s; i++) { const dt = dts[i % dts.length]; t += dt; if (p.frame(dt, dt * 0.8)) n++; } return n; };
  assert.ok(fly([0.0167, 0.0333, 0.0167], 12) >= 1);          // 45 a second on a 60 Hz screen
  assert.ok(fly([0.0166, 0.0218, 0.0236, 0.0218], 12) >= 1);
  assert.equal(fly([0.0201, 0.0199, 0.02], 30), 0);           // 50 Hz
  assert.equal(fly([1 / 60], 30), 0);
  assert.equal(fly([1 / 75], 30), 0);
  assert.equal(fly([...Array(300).fill(1 / 60), 0.4], 30), 0);
});

test('behind the loading screen: a slow card gives things up at once, a fast one nothing, a 30 Hz screen gets them back', () => {
  const run = (cost) => { const p = new Pace(); let n = 0; while (n++ < 12) { const [dt, work] = cost(p.level); if (!p.gauge(Array(11).fill([dt, work]))) break; } return p; };
  assert.equal(run(() => [1 / 60, 0.004]).taken.length, 0);
  const p = run((l) => [Math.max(1 / 60, 0.038 * 0.7 ** l.pixels * 0.85 ** l.near), 0.006]);
  assert.deepEqual(p.taken, ['pixels', 'near', 'pixels']);
  const s = run(() => [1 / 30, 0.006]);
  assert.deepEqual([s.taken.length, ...Object.values(s.level)], [0, 0, 0, 0, 0]);
  for (let i = 0; i < 2000; i++) s.frame(1 / 30, 0.006);
  assert.equal(s.taken.length, 0, 'nor later, in flight');
  assert.equal(run(() => [1 / 30, 0.017]).taken.length, 0, 'half the time spent on our own work is no reason either');
  assert.ok(run(() => [1 / 37.5, 0.004]).taken.length >= 6); assert.ok(run(() => [1 / 40, 0.004]).taken.length >= 6);          // a card that just can't
  assert.ok(run(() => [1 / 25, 0.035]).taken.length >= 3);          // a slow processor that nothing helps keeps them off
});
