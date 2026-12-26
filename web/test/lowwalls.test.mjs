import test from 'node:test';
import assert from 'node:assert/strict';
import { lowWalls } from '../src/lowwalls.js';

const deck = (y, half = 5) => ({ k: 'deck', v: [-half, y, -50, half, y, -50, half, y, 50, -half, y, 50], f: [0, 2, 1, 0, 3, 2] });
const wall = (h, p = [-20, 0, 20, 0]) => ({ k: 'wall', h, p }), ground = () => 0, long = (l) => l.reduce((s, b) => s + b.p[b.p.length - 2] - b.p[0], 0);

test('a wall that would come up through a bridge stops below its deck', () => {
  const got = lowWalls([wall(4)], [deck(4.1)], ground), low = got.filter((b) => b.h < 4);
  assert.equal(got.length, 3); assert.equal(low.length, 1); assert.ok(Math.abs(low[0].h - 2.9) < 1e-6);
  assert.ok(low[0].p[0] <= -5 && low[0].p[2] >= 5); assert.equal(long(got), 40);
});

test('with no room under the deck it is gone there, and only there', () => {
  const got = lowWalls([wall(1.5)], [deck(0.8)], ground);
  assert.equal(got.length, 2); assert.ok(got.every((b) => b.h === 1.5)); assert.ok(long(got) > 27 && long(got) < 31);
});

test('what fits, stands elsewhere, or has no bridge near stays the very same', () => {
  const bars = [wall(2), wall(6, [-20, 80, 20, 80])];
  assert.equal(lowWalls(bars, [deck(7)], ground), bars); assert.equal(lowWalls(bars, [{ ...deck(2), k: 'steel' }], ground), bars); assert.equal(lowWalls(bars, null, ground), bars);
});

test('corners are kept, and a deck level with the ground takes nothing away', () => {
  const l = [{ k: 'hedge', h: 3, p: [-20, 0, -10, 0, -10, 10, 20, 10] }], got = lowWalls(l, [deck(3)], ground);
  assert.deepEqual(got[0].p.slice(0, 6), [-20, 0, -10, 0, -10, 10]); assert.ok(got.every((b) => b.k === 'hedge'));
  assert.equal(lowWalls(l, [deck(0.05)], ground), l);
});
