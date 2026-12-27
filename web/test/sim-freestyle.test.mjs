import test from 'node:test';
import assert from 'node:assert/strict';
import { Freestyle, RUN_S, cleanScores, roomRound } from '../src/sim/freestyle.js';

const DT = 0.004;
function pilot() {
  const f = new Freestyle(), q = { p: [0, 20, 0], v: [0, 0, -8], w: [0, 0, 0], up: [0, 1, 0], crashed: null, armed: true };
  let tilt = 0;
  const go = (s, set = {}, room = {}) => { Object.assign(q, set); for (let t = 0; t < s; t += DT) { tilt += (q.w[0] || q.w[2]) * DT; q.up = [0, Math.cos(tilt), 0]; q.p = q.p.map((v, i) => v + q.v[i] * DT); f.step(q, true, room, DT); } return f.take(); };
  return { f, q, go };
}
const names = (n) => n.filter((e) => e.kind === 'move').map((e) => e.name);
const D = Math.PI * 2;

test('a roll, a double, a flip and a yaw spin are told apart', () => {
  const { go } = pilot();
  assert.deepEqual(names([...go(0.5, { w: [0, 0, D / 0.5] }), ...go(0.3, { w: [0, 0, 0] })]), ['Roll']);
  assert.deepEqual(names([...go(0.8, { w: [0, 0, -D / 0.4] }), ...go(0.3, { w: [0, 0, 0] })]), ['Double roll']);
  assert.deepEqual(names([...go(0.5, { w: [-D / 0.5, 0, 0] }), ...go(0.3, { w: [0, 0, 0] })]), ['Front flip']);
  assert.deepEqual(names([...go(0.8, { w: [0, D / 0.8, 0] }), ...go(0.3, { w: [0, 0, 0] })]), ['Yaw spin']);
});

test('ordinary flying is not a trick', () => {
  const { go } = pilot();
  assert.deepEqual(names([...go(1, { w: [0, 1.5, 0.4] }), ...go(0.25, { w: [0, 0, 3] }), ...go(0.25, { w: [0, 0, -3] }), ...go(0.4, { w: [2.4, 0, 0] }), ...go(0.5, { w: [0, 0, 0] })]), []);
});

test('a power loop climbs, a backflip does not', () => {
  const { go } = pilot();
  const up = go(0.6, { w: [D / 1.2, 0, 0], v: [0, 9, -6] }), over = go(0.6, { v: [0, -5, -6] });
  assert.deepEqual(names([...up, ...over, ...go(0.3, { w: [0, 0, 0], v: [0, 0, -8] })]), ['Power loop']);
  assert.deepEqual(names([...go(0.5, { w: [D / 0.5, 0, 0] }), ...go(0.3, { w: [0, 0, 0] })]), ['Backflip']);
});

test('over onto its back and off the other way: lower is a split-S, higher an Immelmann, neither if it goes on the way it was going', () => {
  const half = (vy, back) => { const { go } = pilot(); return names([...go(0.3), ...go(0.25, { w: [0, 0, D / 0.5] }), ...go(0.2, { w: [0, 0, 0] }), ...go(0.7, { w: [0, 0, Math.PI / 0.7], v: [0, vy, 0] }), ...go(0.5, { w: [0, 0, 0], v: [0, 0, back] })]); };
  assert.deepEqual(half(-6, 8), ['Split-S']); assert.deepEqual(half(6, 8), ['Immelmann']); assert.deepEqual(half(-6, -8), []);
});

test('different moves multiply, the same one wears out, a crash loses only what is not in the bank', () => {
  const { f, q, go } = pilot(), roll = () => [...go(0.5, { w: [0, 0, D / 0.5] }), ...go(0.25, { w: [0, 0, 0] })], flip = () => [...go(0.5, { w: [-D / 0.5, 0, 0] }), ...go(0.25, { w: [0, 0, 0] })];
  roll(); flip();
  assert.equal(f.multiplier, 1.5); assert.equal(f.pending, 330);
  assert.equal(go(3).find((e) => e.kind === 'bank').pts, 330);
  assert.ok(roll()[0].pts < 100);
  q.crashed = { kind: 'tree' };
  assert.equal(go(0.1)[0].kind, 'lost'); assert.equal(f.score, 330);
  q.crashed = null; flip(); assert.ok(f.score > 330);
});

test('gaps, skimming and dives', () => {
  const { go } = pilot();
  assert.deepEqual(names([...go(0.1, {}, { side: 1.3 }), ...go(0.5)]), ['Gap']);
  assert.deepEqual(names([...go(2, { v: [0, 0, -12] }, { low: 0.4 }), ...go(0.6)]), ['24 m skim']);
  assert.deepEqual(names([...go(1.5, { v: [0, -14, 0] }), ...go(0.2, { v: [0, 0, -8] })]), ['21 m dive']);
});

test('the clock starts at take-off, banks what is open at the end, and nothing counts after', () => {
  const { f, q, go } = pilot(), g = new Freestyle();
  g.step(q, false, {}, 1); assert.equal(g.t, 0);
  go(RUN_S - 1); go(0.5, { w: [0, 0, D / 0.5] }); go(0.2, { w: [0, 0, 0] });
  const e = go(0.5); assert.deepEqual(e.map((x) => x.kind), ['bank', 'done']); assert.equal(f.score, 100);
  assert.deepEqual(names([...go(0.5, { w: [0, 0, D / 0.5] }), ...go(0.3, { w: [0, 0, 0] })]), []); assert.equal(f.score, 100);
});

test('room round the quad: a corridor is a gap, one wall is not', () => {
  const wall = (...xs) => ({ pool: [{ kind: 'building' }], groundAt: () => 0, touch: (x, y, z, r) => (xs.some((w) => Math.abs(x - w) < r) ? 1 : 0) }), q = { p: [0, 3, 0], v: [0, 0, -8] };
  assert.ok(roomRound(wall(-1.5, 1.5), q).side < 2); assert.equal(roomRound(wall(1.5), q).side, 9); assert.equal(roomRound(wall(0.8), q).near, 1.05);
});

test('stored scores: rubbish out', () => { assert.deepEqual(cleanScores({ a: 5, b: 'x', c: -1 }), { a: 5 }); assert.deepEqual(cleanScores([1]), {}); assert.deepEqual(cleanScores(null), {}); });

test('no points for spinning on and on, for a tumble, or for one kind of move at many lengths', () => {
  let { f, go } = pilot(); go(60, { w: [0, 7, 0], v: [0, 0, 0] }); go(4, { w: [0, 0, 0] }); assert.ok(f.score < 600, String(f.score));
  ({ f, go } = pilot()); assert.deepEqual(names([...go(1.2, { w: [6.28, 0, 6.28] }), ...go(0.4, { w: [0, 0, 0] })]), []);
  ({ f, go } = pilot()); for (const s of [1, 1.1, 1.2]) { go(s, { v: [0, -14, 0] }); go(0.2, { v: [0, 0, -8] }); } assert.equal(f.moves.length, 3); assert.equal(f.multiplier, 1);
  // rolling round the camera's axis takes some yaw, and still counts
  ({ f, go } = pilot()); assert.deepEqual(names([...go(0.5, { w: [0, 6, D / 0.5] }), ...go(0.3, { w: [0, 0, 0] })]), ['Roll']);
});

test('a backflip on the way up is no power loop', () => {
  const { go } = pilot(); assert.deepEqual(names([...go(0.5, { w: [D / 0.5, 0, 0], v: [0, 10, -5] }), ...go(0.3, { w: [0, 0, 0] })]), ['Backflip']);
});

test('motors off in the air loses the combo, landing first keeps it', () => {
  let { f, q, go } = pilot(); go(0.5, { w: [0, 0, D / 0.5] }); go(0.2, { w: [0, 0, 0] }); q.armed = false; f.step(q, false, {}, DT);
  assert.equal(f.take()[0].kind, 'lost'); assert.equal(f.pending, 0);
  ({ f, q, go } = pilot()); go(0.5, { w: [0, 0, D / 0.5] }); go(0.2, { w: [0, 0, 0] }); f.step(q, false, {}, DT); q.armed = false; f.step(q, false, {}, DT); assert.equal(f.pending, 100);
});

test('under it: a deck counts, the wall beside you does not', () => {
  const at = (f) => ({ pool: [{ kind: 'bridge' }], groundAt: () => 0, touch(x, y, z, r) { const n = f(x, y, r); if (n) this.pool[0].ny = n.ny; return n ? 1 : 0; } }), q = { p: [0, 3, 0], v: [0, 0, -8] };
  assert.ok(roomRound(at((x, y, r) => y + r > 5 && { ny: -1 }), q).over < 2.5);
  assert.equal(roomRound(at((x, y, r) => x + r > 0.3 && { ny: 0 }), q).over, 9);
});
