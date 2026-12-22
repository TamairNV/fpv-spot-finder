import test from 'node:test';
import assert from 'node:assert/strict';
import { pickTour, TourRun, tourKey } from '../src/sim/tour.js';
const M = (kind, x, z, h) => ({ kind, x, z, h, y: h });
const all = [M('building', 300, 0, 60), M('building', 320, 10, 58), M('building', -300, 100, 20), M('tower', 0, 250, 40), M('tree', 0, -300, 25), M('bridge', 200, 250, 12), M('tree', 40, 10, 30), M('building', 2000, 0, 200)];
test('a varied tour, spread out, nothing too near or far, the same every time', () => {
  const t = pickTour(all, [0, 0]);
  assert.equal(t.stops.length, 5);
  assert.deepEqual(new Set(t.stops.map((s) => s.kind)), new Set(['building', 'tower', 'tree', 'bridge', 'building2']));
  assert.ok(t.stops.every((s) => Math.hypot(s.x, s.z) < 620 && Math.hypot(s.x, s.z) > 90));
  assert.equal(tourKey('a', t), tourKey('a', pickTour([...all].reverse(), [0, 0])));
  assert.equal(pickTour([M('tree', 100, 0, 20)], [0, 0]), null);
  assert.equal(pickTour([M('tree', NaN, 0, 20), ...all.slice(0, 2)], [0, 0]), null);
});
test('the clock runs from lift-off, places count in order, and it ends at home', () => {
  const t = pickTour(all, [0, 0]), r = new TourRun(t, [0, 1, 0]);
  assert.equal(r.step([0, 0, 0], false, 1), null); assert.equal(r.t, 0);
  assert.equal(r.step(t.stops[1].c, true, 1), null);
  for (const s of t.stops) assert.equal(r.step(s.c, true, 1), 'there');
  assert.equal(r.step([0, 5, 0], true, 1), 'done'); assert.equal(r.t, 7); assert.equal(r.target, null);
});
