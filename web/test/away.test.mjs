import test from 'node:test';
import assert from 'node:assert/strict';
import { readBlock, houseShape, clumpShape } from '../src/sim/away.js';

const looksOut = (p, k, n) => {          // does a triangle's own front face the way n points?
  const v = (i) => [p[k[i] * 3], p[k[i] * 3 + 1], p[k[i] * 3 + 2]], [a, b, c] = [v(0), v(1), v(2)], u = b.map((q, i) => q - a[i]), w = c.map((q, i) => q - a[i]);
  return (u[1] * w[2] - u[2] * w[1]) * n[0] + (u[2] * w[0] - u[0] * w[2]) * n[1] + (u[0] * w[1] - u[1] * w[0]) * n[2] > 0;
};

test('every face of a building and of a clump looks outwards', () => {
  const h = houseShape();
  for (let t = 0; t < h.position.length / 9; t++) assert.ok(looksOut(h.position, [t * 3, t * 3 + 1, t * 3 + 2], [...h.side.slice(t * 9, t * 9 + 3)]), `building ${t}`);
  const c = clumpShape();
  for (let t = 0; t < c.index.length; t += 3) { const k = c.index.slice(t, t + 3), m = [0, 1, 2].map((q) => k.reduce((s, i) => s + c.position[i * 3 + q], 0) / 3); assert.ok(looksOut(c.position, k, [m[0], m[1] * 0.5, m[2]]), `clump ${t / 3}`); }
});

const file = (houses, big, near, far, wet = [], pts = [], tris = [], lines = []) => {
  const b = new ArrayBuffer(32 + houses.length * 12 + (near.length + far.length + pts.length) * 8 + (wet.length + tris.length + lines.length) * 4), v = new DataView(b);
  [houses.length, big, near.length, far.length, wet.length, pts.length, tris.length, lines.length].forEach((n, i) => v.setUint32(i * 4, n, true));
  let o = 32;
  for (const [x, z, eave, l, w, turn, rise, m, roof] of houses) { v.setInt16(o, x, true); v.setInt16(o + 2, z, true); v.setUint16(o + 4, eave, true); [l, w, turn, rise, m, roof].forEach((n, i) => v.setUint8(o + 6 + i, n)); o += 12; }
  for (const [x, z, h, r] of [...near, ...far]) { v.setInt16(o, x, true); v.setInt16(o + 2, z, true); v.setUint8(o + 4, h); v.setUint8(o + 5, r); o += 8; }
  for (const q of wet) { q.forEach((n, i) => v.setUint8(o + i, n)); o += 4; }
  for (const [x, y, z, look, q] of pts) { v.setInt16(o, x, true); v.setInt16(o + 2, z, true); v.setInt16(o + 4, y, true); v.setUint8(o + 6, look); v.setUint8(o + 7, q); o += 8; }
  for (const k of [...tris, ...lines]) { v.setUint32(o, k, true); o += 4; }
  return b;
};

test('a block is read as it was written, on the ground it stands on', () => {
  const q = readBlock(file([[100, -200, 65, 12, 8, 0, 30, 2, 1]], 1, [[0, 0, 40, 50]], [[-6000, 6000, 80, 110]]), new Uint8Array(16).fill(1), (x, z) => x + z);
  assert.equal(q.n, 1); assert.equal(q.big, 1);
  assert.deepEqual([...q.at], [10, -10, -20, 0]); assert.deepEqual([...q.box], [6, 4, 6.5, 3]);
  assert.deepEqual([...q.fine.at], [0, 0, 0, 10]); assert.equal(q.fine.r[0], 5); assert.equal(q.coarse.n, 1);
});

test("a neighbour's squares are left to the neighbour", () => {
  const mine = new Uint8Array(16); mine[0] = 1;          // the south-west one: x -640..-320, z 320..640
  const q = readBlock(file([[-5000, 5000, 50, 9, 9, 0, 0, 0, 0], [5000, 5000, 50, 9, 9, 0, 0, 0, 0], [-5000, -5000, 50, 9, 9, 0, 0, 0, 0]], 3, [], []), mine, () => 0);
  assert.equal(q.n, 1); assert.equal(q.big, 1); assert.equal(q.at[0], -500);
});

test('a broken file is no block', () => { assert.throws(() => readBlock(new ArrayBuffer(36), new Uint8Array(16), () => 0)); });

test('rivers come in strips from the north-west, and stay out of the open sea', () => {
  const q = readBlock(file([], 0, [], [], [[0, 0, 4], [127, 126, 2]]), new Uint8Array(16).fill(1), (x, z, sea) => (sea && z > 0 ? null : x));
  assert.equal(q.water.n, 1); assert.deepEqual([...q.water.at], [-640, -640, -635, 40]); assert.equal(q.water.ends[0], -600);
});

test('a bridge stands at its own height, and only where the square is ours', () => {
  const mine = new Uint8Array(16); mine[5] = 1;
  const pts = [[0, 250, 0, 0, 5], [100, 250, 0, 0, 5], [0, 250, 100, 0, 5], [0, 9000, 0, 0, 6], [100, 9000, 0, 0, 6], [0, 9000, 100, 0, 6]];
  const q = readBlock(file([], 0, [], [], [], pts, [0, 1, 2, 3, 4, 5], [0, 1, 3, 4]), mine, () => 0);
  assert.deepEqual([...q.solid.tris], [0, 1, 2]); assert.deepEqual([...q.solid.lines], [0, 1]);
  assert.equal(q.top, 25); assert.deepEqual([...q.solid.pos.slice(0, 6)], [0, 25, 0, 10, 25, 0]);
});
