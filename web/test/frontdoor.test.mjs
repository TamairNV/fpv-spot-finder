import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRingFacadeSpans, buildWallArrays, doorsAlong, frontSide, WIN_MODE } from '../src/scene3d.js';
import { streets } from '../src/sim/tilebuild.js';

const ring = (x, z) => [x, z + 8, 5, x + 12, z + 8, 5, x + 12, z, 5, x, z, 5];
const house = (x, z, o = {}) => ({ m: 'brick', k: 'house', t: 'hip', base: 0, eave: 5, ridge: 8, v: [], f: [], w: [ring(x, z)], ...o });
const build = (b, street = null) => buildWallArrays([b], () => 0, { n: 160, res: 2, half: 160, street });
/** which ways the fronts that may have a door look */
const facing = (w) => { const out = new Set(); for (let q = 0; q < w.aWallStyle.length / 4; q++) if (w.aWallStyle[q * 4] < 0.5 && w.aWallUV[q * 4 + 1] > 0 && Math.floor(w.aWallStyle[q * 4 + 1] / 10) !== 1) out.add(`${Math.round(w.normal[q * 3]) || 0},${Math.round(w.normal[q * 3 + 2]) || 0}`); return [...out]; };

test('the front door looks to the road', () => {
  for (let k = 0; k < 12; k++) {
    assert.deepEqual(facing(build(house(k * 13, 0), (x, z) => z > 16 && z < 22)), ['0,1']);
    assert.deepEqual(facing(build(house(k * 13, 0), (x, z) => z < -8 && z > -14)), ['0,-1']);
    assert.equal(facing(build(house(k * 13, 0))).length, 1, 'one side without a road too');
  }
});

test('a piece cut at a border picks its side without looking round', () => {
  const e = buildRingFacadeSpans(ring(0, 0)), a = [...frontSide(e, 3, 0.1, true, () => true)], b = [...frontSide(e, 3, 0.9, true)];
  assert.ok(a.length > 0); assert.deepEqual(a, b);
});

test('doors stand in the middle of a window\'s place, inside the wall', () => {
  for (const width of [7, 9.3, 14, 31]) for (const spacing of [2.5, 3.1, 3.5]) for (let seed = 1; seed < 9; seed++) {
    const at = doorsAlong(width, spacing, seed, 2); assert.ok(at.every((m) => m > 0.65 && m < width - 0.65));
    for (let q = 1; q < at.length; q++) assert.ok(Math.abs(at[q] - at[q - 1] - 2 * spacing) < 1e-9);
  }
  assert.deepEqual(doorsAlong(4, 3, 1, 2), [], 'a front with one window has none');
});

test('steps, porches, dishes and aerials wind outwards', () => {
  const tops = [{ kind: 0, x: 6, z: 4, yaw: 0, l: 1, w: 0.6, y0: 7, y1: 9 }];
  for (let k = 0; k < 40; k++) {
    const w = build(house(k * 7.3 - 140, (k % 9) * 11, { tops: tops.map((t) => ({ ...t, x: t.x + k * 7.3 - 140, z: t.z + (k % 9) * 11 })) }), (x, z) => (k % 2 ? z > (k % 9) * 11 + 14 : false)), P = w.position, N = w.normal;
    assert.ok(P.every(Number.isFinite) && N.every(Number.isFinite));
    for (let t = 0; t < P.length; t += 9) {
      const u = [0, 1, 2].map((i) => P[t + 3 + i] - P[t + i]), v = [0, 1, 2].map((i) => P[t + 6 + i] - P[t + i]), n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const size = Math.hypot(...n); if (size < 1e-6) continue;          // positions are single precision
      assert.ok((n[0] * N[t] + n[1] * N[t + 1] + n[2] * N[t + 2]) / size > 0.9, `house ${k}, triangle ${t / 9} of ${P.length / 9}: ${n.map((q) => (q / size).toFixed(2))} against ${N.slice(t, t + 3)}`);
    }
  }
});

test('only roads for cars count as the street', () => {
  const s = streets([[0, 60, 1, -500, 0, 500, 0], [3, 20, 0, 0, 300, 100, 300]]);
  assert.ok(s(10, 1)); assert.ok(!s(5, 31)); assert.ok(!s(10, 12)); assert.equal(streets([]), null); assert.equal(streets(undefined), null);
});

test('a bungalow with a low gutter has windows, and a door from 2.15 m; a low works does not', () => {
  const at = (eave, k) => { const r = ring(0, 0).map((q, i) => (i % 3 === 2 ? eave : q)); return build(house(0, 0, { k, eave, ridge: eave + 2, w: [r] }), (x, z) => z > 16 && z < 22); };
  const windows = (w) => { let n = 0; for (let q = 0; q < w.aWallStyle.length / 4; q++) if (w.aWallStyle[q * 4] < 0.5 && w.aWallUV[q * 4 + 1] > 0) n++; return n > 0; };
  assert.ok(windows(at(2.3, 'house'))); assert.deepEqual(facing(at(2.3, 'house')), ['0,1']);
  assert.ok(windows(at(1.8, 'house'))); assert.deepEqual(facing(at(1.8, 'house')), [], 'no door that low');
  assert.ok(!windows(at(1.5, 'house'))); assert.ok(!windows(at(1.8, 'warehouse')));
});

test('a house nobody named has two floors like a named one, and a lean-to\'s low edge does not take its windows', () => {
  const at = (k, ...y) => { const r = ring(0, 0).map((q, i) => (i % 3 === 2 ? y[(i - 2) / 3] : q)); return build(house(0, 0, { k, eave: Math.min(...y), ridge: 8, w: [r] })).aWallStyle; };
  const floor = (a) => Math.min(...Array.from(a).filter((_, i) => i % 4 === 0));
  assert.equal(floor(at('', 4.3, 4.3, 4.3, 4.3)).toFixed(3), floor(at('house', 4.3, 4.3, 4.3, 4.3)).toFixed(3)); assert.ok(floor(at('office', 4.3, 4.3, 4.3, 4.3)) > 0.27);
  assert.ok(floor(at('', 3.1, 3.1, 1.4, 1.4)) < 0.5); assert.ok(floor(at('', 1.4, 1.4, 1.4, 1.4)) >= WIN_MODE.NONE);
});
