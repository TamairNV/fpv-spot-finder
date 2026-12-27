import test from 'node:test';
import assert from 'node:assert/strict';
import { radioCells } from '../src/sim/wideradio.js';
import { bridgeSpans, spanTop } from '../src/spans.js';
import { TANK, besideTanks, roofAt, tankParts, tankWalls } from '../src/tanks.js';

const row = (kind, x, z, r, base, eave, top, round = 50, paint = 0, ...rings) => [kind, x, z, r, base, eave, top, round, paint, ...rings];
const faces = (p) => { const o = []; for (let q = 0; q < p.f.length; q += 3) o.push([0, 1, 2].map((k) => p.v.slice(p.f[q + k] * 3, p.f[q + k] * 3 + 3))); return o; };
const normal = ([a, b, c]) => { const u = b.map((q, i) => q - a[i]), w = c.map((q, i) => q - a[i]); return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]]; };
const TOWER = row(TANK.TOWER, 0, 0, 3000, 600, 2000, 10000, 50, 0, 3000, 1300, 2400, 3500, 1800, 7600, 1950, 10000);

test('a tank stands where the row says, as high and as wide, its skin facing out', () => {
  const parts = tankParts([row(TANK.ROOFED, 1000, -2000, 800, 500, 2000, 2160)], 160), tank = parts.find((p) => p.k === 'tank');
  let top = -1e9, wide = 0;
  for (const t of faces(tank)) for (const [x, y, z] of t) { top = Math.max(top, y); wide = Math.max(wide, Math.hypot(x - 10, z + 20)); }
  assert.ok(Math.abs(top - 21.6) < 0.01 && Math.abs(wide - 8.06) < 0.01, `${top} ${wide}`);
  for (const t of faces(tank)) {
    const n = normal(t), m = [0, 1, 2].map((i) => (t[0][i] + t[1][i] + t[2][i]) / 3);
    if (Math.abs(n[1]) < 1e-6) assert.ok(n[0] * (m[0] - 10) + n[2] * (m[2] + 20) > 0);
    if (m[1] > 20.2) assert.ok(n[1] > 0);
  }
  assert.ok(parts.some((p) => p.k === 'gantry'));          // stairs and a rail
});

test('a dome bulges, a cone does not', () => {
  assert.equal(roofAt(1, 10, 14, 0.7), 10);
  assert.equal(roofAt(0, 10, 14, 0.7), 14);
  assert.ok(Math.abs(roofAt(0.5, 10, 14, 0.7) - 12.8) < 1e-9);
  assert.ok(Math.abs(roofAt(0.5, 10, 14, 0.5) - 12) < 1e-9);
});

test('a cooling tower is hollow: open sky over its floor, a shell all round', () => {
  const parts = tankParts([TOWER], 160), over = [];
  for (const p of parts) for (const t of faces(p)) {
    const [a, b, c] = t, s = (p, q) => (q[0] - p[0]) * (3.1 - p[2]) - (q[2] - p[2]) * (2.3 - p[0]), d = [s(a, b), s(b, c), s(c, a)];
    if (d.every((q) => q > 0) || d.every((q) => q < 0)) over.push((a[1] + b[1] + c[1]) / 3);
  }
  assert.equal(Math.round(Math.max(...over)), 20);          // under it only its own underside
  const shell = parts.find((p) => p.k === 'concrete');
  assert.ok(faces(shell).some((t) => t.every(([x, y, z]) => y > 70 && Math.hypot(x, z) < 19.8)));
});

test('a tank on the border: each square draws its own half, and nothing twice', () => {
  const area = (parts) => parts.filter((p) => p.k === 'tank').flatMap(faces).reduce((a, t) => a + Math.hypot(...normal(t)) / 2, 0);
  const whole = area(tankParts([row(TANK.ROOFED, 0, 0, 900, 0, 1000, 1200)], 160));
  const left = tankParts([row(TANK.ROOFED, 15800, 0, 900, 0, 1000, 1200)], 160), right = tankParts([row(TANK.ROOFED, -16200, 0, 900, 0, 1000, 1200)], 160);
  assert.ok(Math.abs(area(left) + area(right) - whole) < 0.5, `${area(left)} ${area(right)} ${whole}`);
  for (const p of left) for (const t of faces(p)) for (const [x] of t) assert.ok(x <= 160 + 1e-9);
});

test('rows that make no sense are left out', () => {
  assert.deepEqual(tankParts([null, [0, 1], row(TANK.ROOFED, 0, 0, NaN, 0, 1000, 1200), row(TANK.ROOFED, 0, 0, 900, 1000, 0, 0), row(TANK.TOWER, 0, 0, 900, 0, 1000, 1200)], 160), []);
  assert.deepEqual(tankParts(undefined, 160), []);
});

test('cars and people get to know where its wall is', () => {
  const w = tankWalls([row(TANK.ROOFED, 1000, 0, 500, 200, 1200, 1300)]);
  assert.equal(w.length, 16 * 5);
  for (let q = 0; q < w.length; q += 5) { assert.ok(Math.abs(Math.hypot(w[q] - 10, w[q + 1]) - 5) < 1e-9); assert.equal(w[q + 4], 10); }
});

test('nobody parks beside a tank', () => {
  const by = besideTanks([row(TANK.ROOFED, 1000, 0, 500, 200, 1200, 1300)]);
  assert.ok(by(20, 0)); assert.ok(!by(40, 0)); assert.ok(!besideTanks(undefined)(0, 0));
});

test('a tank is full for what plans a line, a tower is not, and its stairs are where the row says', () => {
  for (const [r, solid] of [[row(TANK.ROOFED, 0, 0, 900, 0, 1000, 1200), 1], [row(TANK.OPEN, 0, 0, 900, 0, 1000, 600), 1], [[2, 0, 0, 900, 0, 200, 6000, 50, 0, 900, 200, 700, 3000, 750, 6000], 0]]) {
    const n = 20, res = 2, grid = { n, res, g: new Float32Array(n * n), h: new Float32Array(n * n), cls: new Uint8Array(n * n) };
    const spans = bridgeSpans({ br: tankParts([r], 20) }, n, res, 20), k = 10 * n + 10;
    assert.equal(spanTop({ ...grid, spans }, k, 5) > 5, Boolean(solid));
  }
  const stairs = (look) => tankParts([[...row(TANK.ROOFED, 0, 0, 900, 0, 1000, 1200).slice(0, 8), look]], 160).find((p) => p.k === 'gantry').v.slice(0, 3);
  assert.notDeepEqual(stairs(0), stairs(4 * 20));
});

test('the video link outside the spot meets a tank', () => {
  const tanks = tankParts([row(TANK.ROOFED, 0, 0, 900, 0, 3000, 3100)], 160).filter((p) => p.k !== 'gantry'), r = radioCells({ roofs: {}, trees: [], size: 320, heightAt: () => 0, tanks });
  const at = (x, z) => r.h[Math.floor((z + 160) / (320 / r.n)) * r.n + Math.floor((x + 160) / (320 / r.n))];
  assert.ok(at(0, 0) > 28); assert.equal(at(60, 0), 0);
});
