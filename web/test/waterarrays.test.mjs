import test from 'node:test';
import assert from 'node:assert/strict';
import { waterArrays, waterLevels } from '../src/waterarrays.js';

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
