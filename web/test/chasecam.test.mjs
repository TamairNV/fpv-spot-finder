import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCameraPath, gaussSmooth, holdMax } from '../src/chasecam.js';

// A flight as {totalTime, sampleAt, sampleAtS} from a position function
function flight(pos, totalTime, trickAt = () => null) {
  const e = 1e-3, vel = (t) => {
    const a = pos(t - e), b = pos(t + e);
    return { x: (b.x - a.x) / (2 * e), y: (b.y - a.y) / (2 * e), z: (b.z - a.z) / (2 * e) };
  };
  const N = 2000, S = [0];
  for (let i = 1; i <= N; i++) {
    const a = pos((i - 1) / N * totalTime), b = pos(i / N * totalTime);
    S.push(S[i - 1] + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
  }
  const sOf = (t) => S[Math.min(N, Math.max(0, Math.round(t / totalTime * N)))];
  return {
    totalTime,
    sampleAt: (t) => ({ position: pos(t), velocity: vel(t), s: sOf(t), trick: trickAt(t) }),
    sampleAtS: (s) => { let i = 0; while (i < N && S[i] < s) i++; return { position: pos(i / N * totalTime) }; },
  };
}
const run = (path, T, fps = 60) => {
  const C = [];
  for (let t = 0; t <= T; t += 1 / fps) {
    const c = {}, l = {};
    path.sampleAt(t, c, l);
    C.push({ t, c, l });
  }
  return C;
};
const maxAcc = (C, fps = 60) => {
  let m = 0;
  for (let i = 1; i < C.length - 1; i++) {
    const d = (k) => (C[i + 1].c[k] - 2 * C[i].c[k] + C[i - 1].c[k]) * fps * fps;
    m = Math.max(m, Math.hypot(d('x'), d('y'), d('z')));
  }
  return m;
};

test('gaussSmooth keeps a constant and does not shift a ramp', () => {
  assert.ok(gaussSmooth(new Array(50).fill(3), 0.5, 0.05).every((v) => Math.abs(v - 3) < 1e-9));
  const g = gaussSmooth(Array.from({ length: 101 }, (_, i) => i), 0.3, 0.05);
  assert.ok(Math.abs(g[50] - 50) < 1e-9);
});

test('holdMax covers the window either side', () => {
  assert.deepEqual([...holdMax([0, 0, 0, 5, 0, 0, 0], 0.1, 0.1)], [0, 0, 5, 5, 5, 0, 0]);
});

test('sits behind and above a straight run', () => {
  const path = buildCameraPath(flight((t) => ({ x: 0, y: 5, z: 10 * t }), 6), {});
  const c = {}, l = {};
  path.sampleAt(3, c, l);
  assert.ok(Math.abs(c.x) < 1e-6 && Math.abs(c.z - 20.5) < 0.1 && Math.abs(c.y - 8.2) < 0.05, JSON.stringify(c));
  assert.ok(l.z > 30, 'looks ahead of the quad');
});

test('a loop does not whip the camera round to the other side', () => {
  const w = 2 * Math.PI / 2, R = 3;   // a 2 s, 3 m loop between two straight runs
  const pos = (t) => {
    if (t < 2) return { x: 0, y: 5, z: 9.42 * t };
    if (t < 4) return { x: 0, y: 5 + R * (1 - Math.cos(w * (t - 2))), z: 18.84 + R * Math.sin(w * (t - 2)) };
    return { x: 0, y: 5, z: 18.84 + 9.42 * (t - 4) };
  };
  const C = run(buildCameraPath(flight(pos, 6, (t) => (t >= 2 && t < 4 ? 'power_loop' : null)), {}), 6);
  for (const f of C) assert.ok(f.c.z < pos(f.t).z - 4, `still behind at ${f.t.toFixed(2)}`);
  assert.ok(maxAcc(C) < 40, `acc ${maxAcc(C)}`);
});

test('climbs over a block of trees early, without a kick', () => {
  const topAt = (x, z) => (Math.abs(x) < 30 && z > 30 && z < 40 ? 14 : 0);
  const C = run(buildCameraPath(flight((t) => ({ x: 0, y: 5, z: 10 * t }), 8), { groundAt: () => 0, topAt }), 8);
  for (const f of C) assert.ok(f.c.y > topAt(f.c.x, f.c.z), `inside a crown at ${f.t.toFixed(2)}`);
  assert.ok(maxAcc(C) < 60, `acc ${maxAcc(C)}`);
});

test('same view for the same time, whatever was asked before; ends are safe', () => {
  const path = buildCameraPath(flight((t) => ({ x: 10 * Math.sin(t), y: 5, z: 8 * t }), 5), { mode: 'side' });
  const a = {}, b = {}, l = {};
  path.sampleAt(2.345, a, l); path.sampleAt(4.9, b, l); path.sampleAt(2.345, b, l);
  assert.deepEqual(a, b);
  for (const t of [-1, 0, 5, 99]) { path.sampleAt(t, a, l); assert.ok(Object.values({ ...a, ...l }).every(Number.isFinite)); }
  const still = buildCameraPath(flight(() => ({ x: 1, y: 2, z: 3 }), 0.01), {});
  still.sampleAt(0, a, l); assert.ok(Number.isFinite(a.x));
});
