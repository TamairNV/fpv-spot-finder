import test from 'node:test';
import assert from 'node:assert/strict';
import { Logbook, cleanLog, mergeLog, GOALS, progress, flownFor } from '../src/sim/logbook.js';

const at = (o = {}) => ({ spot: 'a', quad: 'freestyle5', light: 'summer', down: true, home: [0, 0, 0], famous: [], ...o });
const quad = (o = {}) => ({ p: [0, 20, 0], v: [0, 0, 0], w: [0, 0, 0], up: [0, 1, 0], right: [1, 0, 0], q: [0, 0, 0, 1], toWorld: (v) => v, armed: true, crashed: null, speed: 0, ...o });
const fly = (b, q, a, secs, off = true) => { for (let t = 0; t < secs; t += 0.01) b.step(q, off, a, 0.01); };

test('time, distance and speed add up in the air only', () => {
  const b = new Logbook(null, () => '2026-12-24');
  fly(b, quad({ v: [10, 0, 0] }), at(), 10); fly(b, quad(), at(), 10, false);
  assert.ok(Math.abs(b.log.secs - 10) < 0.05); assert.ok(Math.abs(b.log.m - 100) < 0.5); assert.equal(b.log.top, 10); assert.equal(b.log.level, 10);
  assert.deepEqual(b.log.spots, ['a']); assert.deepEqual(b.log.quads, ['freestyle5']);
});

test('a goal is told once, and kept', () => {
  const b = new Logbook(null, () => '2026-12-24');
  fly(b, quad(), at(), 61); assert.equal(b.take(), 'Goal: Off the ground'); fly(b, quad(), at(), 5); assert.equal(b.take(), null);
  const c = new Logbook(JSON.parse(JSON.stringify(b.log))); assert.equal(c.log.done.first, '2026-12-24'); assert.equal(c.take(), null); assert.equal(c.next.id, 'lesson');
});

test('there and back means landing at home after being away, and a crash in between spoils it', () => {
  const b = new Logbook(null), go = (x) => quad({ p: [x, 20, 0] });
  fly(b, go(0), at(), 1); fly(b, go(0), at(), 1, false); assert.equal(b.log.back, 0);
  fly(b, go(250), at(), 1); fly(b, { ...go(100), crashed: { how: 'hit' } }, at(), 1, false); fly(b, go(0), at(), 1, false); assert.equal(b.log.back, 0); assert.equal(b.log.crashes, 1);
  fly(b, go(250), at(), 1); fly(b, go(1), at(), 1, false); assert.equal(b.log.back, 1); fly(b, go(1), at(), 1, false); assert.equal(b.log.back, 1);
});

test('a dive is no speed record in level flight; famous places are seen from near', () => {
  const b = new Logbook(null), a = at({ famous: [{ n: 'Angel', x: 50, z: 0 }, { n: 'Far', x: 500, z: 0 }] });
  fly(b, quad({ v: [10, -40, 0] }), a, 2); assert.equal(b.log.level, 0); assert.ok(b.log.top > 40); assert.deepEqual(b.log.seen, ['Angel']); assert.equal(b.take(), 'Angel: in the logbook');
});

test('a damaged save starts clean, and every goal has its words', () => {
  for (const x of [null, 5, 'x', [], { secs: 'NaN', m: -4, spots: 'a', seen: [1, {}], moves: 3, done: { first: 5 } }]) { const l = cleanLog(x); assert.equal(l.secs, 0); assert.deepEqual(l.seen, []); assert.deepEqual(l.done, {}); for (const g of GOALS) { const [p, w] = progress(g, l); assert.ok(p === 0 && typeof w === 'string'); } }
  assert.equal(new Set(GOALS.map((g) => g.id)).size, GOALS.length); assert.equal(flownFor(3700), '1 h 1 min');
});

test('motors off high over home is no landing', () => {
  const b = new Logbook(null); fly(b, quad({ p: [250, 20, 0] }), at(), 1); fly(b, quad({ p: [0, 10, 0], armed: false }), at({ down: false }), 1, false); assert.equal(b.log.back, 0);
});

test('a speed has to be held in one go, and landing settles what was reached', () => {
  const b = new Logbook(null), q = quad({ v: [30, 0, 0] });
  fly(b, q, at(), 0.4); fly(b, quad(), at(), 0.1, false); fly(b, q, at(), 0.4); assert.equal(b.log.level, 0);
  b.log.secs = 59.9; fly(b, q, at(), 0.2); fly(b, quad(), at(), 0.02, false); assert.ok(b.log.done.first);
});

test('two tabs add up, saving twice does not', () => {
  const a = new Logbook({ secs: 100, moves: { roll: 1 }, seen: ['A'] }), b = new Logbook({ secs: 100, moves: { roll: 1 }, seen: ['A'] });
  a.log.secs += 10; a.log.moves.roll++; a.log.seen.push('B'); b.log.secs += 5; b.log.top = 9;
  let saved = a.toSave({ secs: 100, moves: { roll: 1 }, seen: ['A'] }); saved = b.toSave(JSON.parse(JSON.stringify(saved))); saved = b.toSave(JSON.parse(JSON.stringify(saved)));
  assert.equal(saved.secs, 115); assert.equal(saved.moves.roll, 2); assert.deepEqual(saved.seen, ['A', 'B']); assert.equal(saved.top, 9); assert.equal(typeof mergeLog(null, cleanLog(null), cleanLog(null)).secs, 'number');
});
