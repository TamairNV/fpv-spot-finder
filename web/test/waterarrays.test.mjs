import test from 'node:test';
import assert from 'node:assert/strict';
import { waterArrays, waterLevels, tideBed, eachCell, shoreBeyond } from '../src/waterarrays.js';

const grid = (n, wet) => { const c = new Uint8Array(n * n); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) c[i * n + j] = wet(i, j) ? 1 : 0; return c; };
const make = (cls, n, res, o) => waterArrays(cls, waterLevels(cls, new Float32Array(n * n), n), n, res, (n * res) / 2, o);
const shoreAt = (w, x) => { let v = -1; for (let q = 0; q < w.aShore.length; q++) if (Math.abs(w.position[q * 3] - x) < 1e-3 && Math.abs(w.position[q * 3 + 2]) < 20) v = Math.max(v, w.aShore[q]); return v; };

test('open water is 24 m from any shore, whatever the size of a cell', () => {
  for (const res of [1, 2]) assert.ok(make(grid(40, () => true), 40, res).aShore.every((v) => v === 24));
});

test('the distance from the shore carries on across a border', () => {
  const n = 60, right = make(grid(n, (i, j) => j < 3), n, 2), beyond = []; for (let i = -12; i < n + 12; i++) beyond.push(i, n + 3);
  const left = make(grid(n, () => true), n, 2, { beyond }), alone = make(grid(n, () => true), n, 2);
  assert.equal(shoreAt(alone, 60), 24);
  assert.ok(Math.abs(shoreAt(left, 60) - shoreAt(right, -60)) <= 2.01, `${shoreAt(left, 60)} ${shoreAt(right, -60)}`);
});

test('what is cut away is not a shore', () => {
  const n = 40, cut = grid(n, (i, j) => i > 10 && i < 30 && j > 10 && j < 30), w = make(grid(n, () => true), n, 2, { cut });
  assert.ok(w.aShore.every((v) => v === 24)); assert.ok(w.position.length < make(grid(n, () => true), n, 2).position.length);
});

test('a diagonal shore is a line, not a saw', () => {
  const n = 60, res = 2, cls = new Uint8Array(n * n), wl = new Float32Array(n * n).fill(NaN);
  const slope = 0.45, line = (i) => 20 + i * slope;                       // water to the left of it
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (j + 0.5 < line(i + 0.5)) { cls[i * n + j] = 1; wl[i * n + j] = 5; }
  const p = waterArrays(cls, wl, n, res, 60).position, off = [];
  // the furthest the water comes on each row of corners, against the true line
  for (let i = 8; i < n - 8; i++) { let x = -Infinity; for (let q = 0; q < p.length; q += 3) if (Math.abs(p[q + 2] - (i * res - 60)) < 1e-3) x = Math.max(x, p[q]); off.push(x + 60 - line(i) * res); }
  const mid = off.reduce((a, b) => a + b) / off.length;
  assert.ok(Math.max(...off.map((v) => Math.abs(v - mid))) < 0.45, `${off.map((v) => v.toFixed(2))}`);
  assert.ok(Math.abs(mid) < 1.2); for (let q = 1; q < p.length; q += 3) assert.equal(p[q], 5);
});

test('a stream one cell wide is still there', () => {
  const n = 60, cls = new Uint8Array(n * n), wl = new Float32Array(n * n).fill(NaN);
  for (let i = 0; i < n; i++) { cls[i * n + 30] = 1; wl[i * n + 30] = 2; }
  const p = waterArrays(cls, wl, n, 2, 60).position, rows = new Set(); for (let q = 2; q < p.length; q += 3) rows.add(Math.round(p[q])); assert.ok(rows.size > 55);
});

test('streams, islets and causeways by wide water stay what they are', () => {
  const n = 60, res = 2, area = (w, x0, x1, z0, z1) => { let s = 0; for (let q = 0; q < w.position.length; q += 9) { const p = w.position, cx = (p[q] + p[q + 3] + p[q + 6]) / 3, cz = (p[q + 2] + p[q + 5] + p[q + 8]) / 3; if (cx > x0 && cx < x1 && cz > z0 && cz < z1) s += Math.abs((p[q + 3] - p[q]) * (p[q + 8] - p[q + 2]) - (p[q + 6] - p[q]) * (p[q + 5] - p[q + 2])) / 2; } return s; };
  const covers = (w, x, z) => { const p = w.position; for (let q = 0; q < p.length; q += 9) { const s = [0, 3, 6].map((a) => { const b = (a + 3) % 9; return Math.sign((p[q + b] - p[q + a]) * (z - p[q + a + 2]) - (p[q + b + 2] - p[q + a + 2]) * (x - p[q + a])); }); if (Math.abs(s[0] + s[1] + s[2]) === 3) return true; } return false; };
  const stream = make(grid(n, (i, j) => j < 25 || j === 28), n, res); assert.ok(area(stream, -5, 0, -30, 30) > 40);
  const islet = make(grid(n, (i, j) => !(i >= 30 && i < 32 && j >= 30 && j < 32)), n, res); assert.ok(!covers(islet, 2.1, 1.93));
  const road = make(grid(n, (i, j) => j < 29 || j > 30), n, res); assert.ok([-20, 0, 20].every((z) => !covers(road, 0.07, z + 0.31)));
});

test('the tide stands where the scene says, and carries on into a dock', () => {
  const n = 20, cls = new Uint8Array(400).fill(1), g = new Float32Array(400).fill(-2); for (let i = 0; i < n; i++) for (let j = 10; j < n; j++) g[i * n + j] = 0.58;
  const runs = []; for (let i = 0; i < n; i++) runs.push(i, 0, 10);
  const wl = waterLevels(cls, tideBed(g, [[0.7, ...runs]], n), n); assert.ok(wl.every((v) => Math.abs(v - 0.7) < 1e-5)); assert.equal(g[0], -2);
  let c = 0; eachCell([0, 0, 1e12, 3, 18, 50, 99, 0, 5], n, () => c++); assert.equal(c, 22);
});

test('a shore outside the square is found, and only there', () => {
  const n = 20, b = shoreBeyond((i, j) => j < 23, n, 12);
  assert.equal(b.length / 2, n + 24); for (let q = 0; q < b.length; q += 2) assert.equal(b[q + 1], 23);
  assert.deepEqual(shoreBeyond((i, j) => j < 10, n, 3).length, 2 * 2 * 3);          // the shore inside is the square's own business
});
