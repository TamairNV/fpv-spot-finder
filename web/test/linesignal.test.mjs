import { test } from 'node:test';
import assert from 'node:assert/strict';
import { marginsAlong, marginJob, runJob, stations, zonesOf, zonesToRuns, worstZoneIn, facingLine } from '../src/linesignal.js';
import { GREEN_DB, pathSamples } from '../src/signal.js';

// Straight east-west flight path at a fixed height, with the sampleAtS/totalLength shape of buildFlightPath.
function straightFp(x0, x1, y = 5, z = 0) {
  const L = Math.abs(x1 - x0), dir = Math.sign(x1 - x0) || 1;
  return {
    totalLength: L,
    sampleAtS(s, out) {
      const c = Math.max(0, Math.min(L, s));
      out.position.x = x0 + dir * c; out.position.y = y; out.position.z = z;
      return out;
    },
  };
}

// 1 m height grid like the 3D preview's (cells centred, x = east, z = -north), flat and empty.
function grid(n = 400, res = 1) {
  const half = (n * res) / 2;
  const g = new Float32Array(n * n), h = new Float32Array(n * n), cls = new Uint8Array(n * n);
  return {
    n, res, half, g, h, cls,
    idx(x, z) {
      const j = Math.floor((x + half) / res), i = Math.floor((z + half) / res);
      return i < 0 || j < 0 || i >= n || j >= n ? -1 : i * n + j;
    },
    groundAt(x, z) { const k = this.idx(x, z); return k < 0 ? 0 : g[k]; },
  };
}

const pilot = { x: 0, z: 0, y: 1.7 };

test('stations are <= 2 m apart and end exactly at the path end', () => {
  const st = stations(straightFp(0, 101));
  assert.ok(st.s.length >= 51);
  for (let i = 1; i < st.s.length; i++) assert.ok(st.s[i] - st.s[i - 1] <= 2 + 1e-6);
  assert.ok(Math.abs(st.s.at(-1) - 101) < 1e-4);
  assert.ok(Math.abs(st.pts.at(-1).x - 101) < 1e-4);
});

test('open field: green near the pilot, red far past range', () => {
  const near = marginsAlong(straightFp(20, 200), pilot, {}, grid());
  assert.ok(near instanceof Float32Array);
  assert.ok(near.every((m) => m >= GREEN_DB), `min ${Math.min(...near)}`);
  const far = marginsAlong(straightFp(2000, 2400), pilot, {}, null);
  assert.ok(far.every((m) => m < 0), `max ${Math.max(...far)}`);
  const zones = zonesOf(marginsAlong(straightFp(20, 2400), pilot, {}, null));
  assert.equal(zones[0], 0);
  assert.equal(zones.at(-1), 2);
});

test('a wall between pilot and quad turns the line red behind it', () => {
  const env = grid();
  for (let zi = -60; zi < 60; zi++) {        // wall 10 m high, 2 m thick, x = 50..52, z = -60..60
    for (const wx of [50.5, 51.5]) {
      const k = env.idx(wx, zi + 0.5);
      env.h[k] = 10;
      env.cls[k] = 3;                         // not the tree class (4): solid, not canopy
    }
  }
  const fp = straightFp(20, 100);
  const m = marginsAlong(fp, pilot, {}, env);
  const s = stations(fp).s;
  const zones = zonesOf(m);
  for (let i = 0; i < s.length; i++) {
    const x = 20 + s[i];
    if (x < 45) assert.equal(zones[i], 0, `in front at x=${x}: ${m[i]}`);
    if (x > 56) assert.equal(zones[i], 2, `behind at x=${x}: ${m[i]}`);
  }
  // same sampling as the Signal planner: the wall shows up in pathSamples
  assert.ok(pathSamples(env, { x: 0, z: 0 }, 80, 0).some((p) => p.top >= 10));
});

test('runs merge adjacent samples and tile the path', () => {
  const runs = zonesToRuns(Uint8Array.from([0, 0, 1, 1, 2, 0]), Float32Array.from([0, 2, 4, 6, 8, 10]));
  assert.deepEqual(runs, [
    { s0: 0, s1: 3, zone: 0 }, { s0: 3, s1: 7, zone: 1 }, { s0: 7, s1: 9, zone: 2 }, { s0: 9, s1: 10, zone: 0 },
  ]);
  assert.deepEqual(zonesToRuns(Uint8Array.from([1, 1, 1]), Float32Array.from([0, 2, 4])), [{ s0: 0, s1: 4, zone: 1 }]);
  assert.deepEqual(zonesToRuns(new Uint8Array(0), new Float32Array(0)), []);
  assert.equal(worstZoneIn(runs, 0, 2), 0);
  assert.equal(worstZoneIn(runs, 5, 7.5), 2);
  assert.equal(worstZoneIn(runs, 20, 30), -1);
});

test('job slices never do more than maxPerSlice samples', () => {
  const job = marginJob(straightFp(0, 300), pilot, {}, grid(), { maxPerSlice: 10 });
  const counts = [];
  while (!job.done) counts.push(job.step(Infinity));
  assert.ok(counts.every((c) => c <= 10 && c > 0));
  assert.equal(counts.reduce((a, b) => a + b, 0), job.count);
  assert.deepEqual(Array.from(job.margins), Array.from(marginsAlong(straightFp(0, 300), pilot, {}, grid())));
});

test('job slices stop when the time budget runs out', () => {
  let clock = 0;
  const job = marginJob(straightFp(0, 300), pilot, {}, null, { maxPerSlice: 1000, now: () => (clock += 1) });
  assert.ok(job.step(6) <= 6);
});

test('runJob spreads the work over scheduled slices and resolves with every margin', async () => {
  const queue = [];
  const job = marginJob(straightFp(0, 200), pilot, {}, grid(), { maxPerSlice: 8 });
  const counts = [];
  const { promise } = runJob(job, { schedule: (fn) => queue.push(fn) });
  while (queue.length) {
    const before = job.next;
    queue.shift()({ timeRemaining: () => 50 });
    counts.push(job.next - before);
  }
  const done = await promise;
  assert.ok(done.done);
  assert.ok(counts.length >= Math.ceil(job.count / 8));
  assert.ok(counts.every((c) => c <= 8));
});

test('runJob cancel stops further slices', () => {
  const queue = [];
  const job = marginJob(straightFp(0, 200), pilot, {}, null, { maxPerSlice: 4 });
  const run = runJob(job, { schedule: (fn) => queue.push(fn) });
  queue.shift()();
  run.cancel();
  while (queue.length) queue.shift()();
  assert.equal(job.next, 4);
});

test('runJob yields with zero work when timeRemaining is 0 without didTimeout, and progresses on didTimeout', async () => {
  const queue = [];
  const job = marginJob(straightFp(0, 40), pilot, {}, grid(), { maxPerSlice: 8 });
  const { promise } = runJob(job, { schedule: (fn) => queue.push(fn) });
  // Zero remaining time and not timed out -> must not step
  queue.shift()({ timeRemaining: () => 0, didTimeout: false });
  assert.equal(job.next, 0);
  assert.equal(queue.length, 1);
  // Zero remaining time with didTimeout -> makes forward progress
  queue.shift()({ timeRemaining: () => 0, didTimeout: true });
  assert.ok(job.next > 0);
  while (queue.length) queue.shift()({ timeRemaining: () => 50, didTimeout: false });
  const done = await promise;
  assert.ok(done.done);
});

test('pilot faces the middle of the line by default', () => {
  assert.equal(Math.round(facingLine({ x: 0, z: 0 }, [{ x: 10, z: 0 }, { x: 20, z: 0 }])), 90);
  assert.equal(Math.round(facingLine({ x: 0, z: 0 }, [{ x: 0, z: -10 }])), 0);
});
