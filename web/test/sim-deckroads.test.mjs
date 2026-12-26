import test from 'node:test';
import assert from 'node:assert/strict';
import { deckTops, overDecks, joinDecks, liftRoads } from '../src/sim/deckroads.js';
import { Roads, Traffic } from '../src/sim/traffic.js';
import { MAJOR } from '../src/sim/roads.js';

// a flat deck 8 m wide along x from a to b, y high; facing up as the pipeline writes it
const deck = (a, b, y) => ({ k: 'deck', v: [a, y, -4, b, y, -4, b, y, 4, a, y, 4], f: [0, 2, 1, 0, 3, 2] });
const road = (...p) => ({ kind: MAJOR, w: 7, p: Float32Array.from(p) });

test('a road over a deck knows its height, and how high the ground is past it', () => {
  const top = deckTops([deck(-50, 50, 10), { ...deck(-50, 50, 12), k: 'steel' }]);
  assert.equal(top(0, 0), 10); assert.ok(Number.isNaN(top(0, 5)));
  const [r, ...more] = overDecks([road(-62, 0, 62, 0)], top, () => 9.5);
  assert.equal(more.length, 0); assert.equal(r.p.length, r.y.length * 2);
  assert.equal(r.y[0], 9.5); assert.equal(r.y[r.y.length >> 1], 10);
});

test('no bridge to carry it, no road: over water, down a gorge; a crack in the deck is bridged', () => {
  assert.deepEqual(overDecks([road(-50, 0, 50, 0)], deckTops([]), () => NaN), []);
  const half = overDecks([road(-60, 0, 60, 0)], deckTops([deck(-60, 0, 10)]), (x) => (x > 50 ? 10 : -20));
  assert.ok(half.every((r) => { for (let i = 1; i < r.y.length; i++) if (Math.abs(r.y[i] - r.y[i - 1]) > 2) return false; return true; }));
  const crack = overDecks([road(-60, 0, 60, 0)], deckTops([deck(-60, -4, 10), deck(5, 60, 10)]), () => 0);
  assert.equal(crack.length, 1); assert.ok(crack[0].y.every((y) => y === 10));
});

const river = () => {
  const low = [road(-200, 0.3, -48, 0.3), road(48, 0, 200, 0), road(0, -100, 0, 100)];          // the last one runs underneath
  return [low, overDecks([road(-62, 0, 62, 0)], deckTops([deck(-50, 50, 10)]), () => 10)];
};

test('a deck is cut back to where the ground road stops, and meets it exactly', () => {
  const [low, high] = river(), out = joinDecks(low, high);
  assert.equal(out.length, 1);
  const { p, on, y } = out[0];
  assert.deepEqual(on, [true, true]); assert.equal(p.length, y.length * 2);
  assert.ok(Math.abs(p[0] + 48) < 0.01 && Math.abs(p[1] - 0.3) < 0.01); assert.equal(p[p.length - 2], 48);
});

test('two bridges on one stretch, a junction on the way, and a tail that lies on the road altogether', () => {
  const deckline = overDecks([road(0, 0, 200, 0)], () => 5, () => 5);
  const two = joinDecks([road(-50, 0, 14, 0), road(60, 0, 80, 0), road(80, 0, 110, 0), road(180, 0, 300, 0)], deckline);
  assert.deepEqual(two.map((r) => [Math.round(r.p[0]), Math.round(r.p[r.p.length - 2])]), [[14, 60], [110, 180]]);
  assert.deepEqual(joinDecks([road(-50, 0, 0, 0), road(0, 0, 200, 0)], deckline), []);
  const cut = joinDecks([road(-50, 0, 14, 0)], deckline);          // it goes on in the next square
  assert.deepEqual(cut.map((r) => r.on), [[true, false]]);
});

test('cars drive over the bridge, not down to the river, and nobody turns off onto the road below', () => {
  const [low, high] = river(), list = [...low, ...joinDecks(low, high)], { lanes } = new Roads(list);
  assert.equal(lanes.filter((l) => l.b.out.length > 2).length, 0);
  const t = new Traffic({ groundAt: (x, z) => (Math.abs(x) < 47 ? 0 : 10) });
  t.setRoads(list); t.step(0, 0, 0);
  let over = 0, below = 0;
  for (let i = 0; i < 60 * 120; i++) {
    t.step(1 / 60, 0, 0); if (i % 200 === 0) t.setRoads(list);
    for (const c of t.cars.slice(0, t.n)) {
      if (Math.abs(c.x) > 40) continue;
      if (Math.abs(c.z) < 3.5 && Math.abs(Math.cos(c.yaw)) > 0.9) { over++; assert.ok(Math.abs(c.y - 10) < 0.3, `${c.x} ${c.y}`); } else { below++; assert.ok(c.y < 0.3, `${c.x} ${c.z} ${c.y}`); }
    }
  }
  assert.ok(over > 100 && below > 100, `${over} ${below}`);
});

test('a bridge of a few metres still joins, one the road never left adds nothing, a missing one carries nobody', () => {
  const short = overDecks([road(-16, 0, 16, 0)], deckTops([deck(-4, 4, 10)]), () => 10);
  const [r, ...more] = joinDecks([road(-90, 0, -1.5, 0), road(1.5, 0, 90, 0)], short);
  assert.deepEqual([r.p[0], r.p[r.p.length - 2], ...r.on, more.length], [-1.5, 1.5, true, true, 0]);
  assert.deepEqual(joinDecks([road(-90, 0, 90, 0)], short), []);
  assert.ok(overDecks([road(-100, 0, 100, 0)], deckTops([]), () => 0).every((s) => s.p.every((v, q) => q % 2 || Math.abs(v) > 80)));
});

test('a road stays on its own deck where another bridge crosses over it', () => {
  const [r, ...more] = overDecks([road(-62, 0, 62, 0)], deckTops([deck(-50, 50, 10), deck(-7, 7, 17)]), () => 10);
  assert.equal(more.length, 0); assert.ok(r.y.every((y) => y === 10));
});

test('a road the map runs along the ground below a bridge goes over it; none squeezes through under a low deck', () => {
  const br = [deck(-20, 20, 10)], top = deckTops(br), valley = (x) => 10 - Math.max(0, 6 - Math.abs(x) * 0.3) - (Math.abs(x) >= 20 ? 0 : 0.2);
  const { low, over } = liftRoads([road(-100, 0, 100, 0)], top, valley, 320);
  assert.equal(over.length, 1); assert.equal(low.length, 2); assert.ok(low.every((r) => !r.shut));
  assert.ok(over[0].p[0] <= -24 && over[0].p[over[0].p.length - 2] >= 24);
  const up = overDecks(over, top, valley), all = joinDecks(low, up);
  assert.equal(all.length, 1); assert.deepEqual(all[0].on, [true, true]);
  assert.ok(Math.min(...all[0].y) > 9.5);
  const under = (y) => liftRoads([road(0, -100, 0, 100)], deckTops([deck(-20, 20, y)]), () => 0, 320);
  assert.equal(under(7).low.length, 1); assert.equal(under(7).over.length, 0);          // room enough: straight on
  assert.equal(under(3).low.filter((r) => r.shut).length, 1); assert.equal(under(3).low.length, 3);
});

test('the middle of a long bridge nobody mapped goes over it, a road that only passes under it stays', async () => {
  const { liftRoads } = await import('../src/sim/deckroads.js');
  const along = { kind: 0, w: 7, p: Float32Array.from([-160, 0, 160, 0]) }, across = { kind: 0, w: 7, p: Float32Array.from([0, -160, 0, 160]) };
  const top = (x, z) => (Math.abs(z) < 6 ? 8 : NaN), got = liftRoads([along, across], top, () => 0, 320);
  assert.equal(got.over.length, 1); assert.equal(got.over[0].p[0], -160);
  assert.equal(got.low.length, 1); assert.equal(got.low[0].p[1], -160);
});

test('a road among the rails of one bridge runs on the floor below: not drawn; what crosses or runs beside them is', async () => {
  const { offRails } = await import('../src/sim/deckroads.js'), rail = { kind: 5, w: 3.4, p: [0, 0, 200, 0] }, road = (p, w = 5.4) => ({ kind: 1, w, p }), len = (r) => r.p.slice(2).reduce((s, v, q) => (q % 2 ? s + Math.hypot(r.p[q + 1] - r.p[q - 1], v - r.p[q]) : s), 0);
  const over = road([100, -40, 100, 40]), beside = road([0, 9, 200, 9]);
  assert.deepEqual(offRails([rail, over, beside], 5), [rail, over, beside]); assert.deepEqual(offRails([over], 5), [over]);
  assert.deepEqual(offRails([rail, road([20, 1, 180, 1])], 5), [rail]);
  const [, a, b, ...more] = offRails([rail, road([-60, 1, 260, 1])], 5); assert.equal(more.length, 0);          // its two ends are left
  for (const r of [a, b]) assert.ok(len(r) > 50 && len(r) < 62, `${len(r)}`); assert.equal(a.p[0], -60); assert.equal(b.p[b.p.length - 2], 260);
});

test('a road whose mapped bridge ends too early stays on the deck until the deck does', async () => {
  const { stayUp, lowDecks } = await import('../src/sim/deckroads.js'), S = (...p) => ({ kind: 0, w: 7, p: Float32Array.from(p) });
  const top = (x, z) => (Math.abs(x) < 50 && Math.abs(z) < 6 ? 10 : NaN), ground = () => 0;
  for (const rest of [S(20, 0, 100, 0), S(100, 0, 20, 0), S(10, 0.5, 100, 0)]) {          // from its end on, the other way round, overlapping it
    const { low, over } = stayUp([rest], [S(-20, 0, 20, 0)], top, ground), xs = (r) => [...r.p].filter((_, i) => i % 2 === 0);
    assert.equal(over.length, 1); assert.ok(Math.max(...xs(over[0])) >= 49 && Math.max(...xs(over[0])) < 56);
    assert.equal(low.length, 1); assert.ok(Math.abs(Math.min(...xs(low[0])) - Math.max(...xs(over[0]))) < 0.1);
  }
  const under = S(0, -60, 0, 60), two = stayUp([under], [S(-20, 0, 20, 0)], top, ground); assert.equal(two.over.length, 0); assert.equal(two.low[0], under);
  const chain = stayUp([S(20, 0, 30, 0), S(30, 0, 45, 0)], [S(-20, 0, 20, 0)], top, ground); assert.equal(chain.over.length, 2, 'and the next piece after it');
  const t = lowDecks([S(0, -60, 0, 60)], (x, z) => (Math.abs(z) < 5 ? 4 : NaN), ground); assert.ok(t.length > 2 && t.every((q) => Math.abs(q[1]) < 5 && Math.abs(q[2] - 0.9) < 1e-6));
});

test('of a deck drawn twice the upper one counts, not a lower floor', () => {
  const flat_ = (y) => ({ k: 'deck', v: [-10, y, -10, 10, y, -10, 10, y, 10, -10, y, 10], f: [0, 2, 1, 0, 3, 2] }), t = deckTops([flat_(5), flat_(5.3), flat_(12)]);
  assert.equal(t(0, 0, 4.9), 5.3); assert.equal(t(0, 0), 12); assert.equal(t(0, 0, 11), 12);
});

test('a stroke that ends a step outside its square stays on the deck there', () => {
  const t = deckTops([deck(-60, 160, 10)]), [r] = overDecks([road(100, 0, 161.5, 0)], t, () => 6, 160);
  assert.equal(r.p[r.p.length - 2], 161.5); assert.equal(r.y[r.y.length - 1], 10);
});
