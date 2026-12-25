import test from 'node:test';
import assert from 'node:assert/strict';
import { STOP, stationBoxes, stationThings } from '../src/sim/stations.js';
import { quayFloor, quayTops } from '../src/quayfloor.js';
import { Trains, COACH } from '../src/sim/trains.js';

const flat = () => 0, line = (...p) => ({ p });
const place = (t) => { const o = t.route.at(t.s, []); return o; };

test('only what is right gets through', () => {
  const got = stationThings([[0, 100, -200, 300, 1571, 0], [1, 0, 0, 300, 0, 'Test Halt'], [4, 0, 0, 200, 0, 80], [4, 0, 0, 200, 0, 0], [9, 0, 0, 0, 0, 0], [2, 'x', 0, 0, 0, 0], null, [1, 2]]);
  assert.deepEqual(got.map((t) => t.what), [0, 1, 4]);
  assert.equal(got[0].x, 1); assert.equal(got[0].y, 3); assert.equal(got[1].name, 'Test Halt'); assert.equal(got[2].long, 80);
  assert.deepEqual(stationThings(undefined), []);
});

test('a shelter is open to the track and shut behind', () => {
  const b = stationBoxes(stationThings([[0, 0, 0, 0, 1571, 0]]));          // faces +z
  const inside = (x, y, z) => { for (let q = 0; q < b.length; q += 6) if (x > b[q] && y > b[q + 1] && z > b[q + 2] && x < b[q + 3] && y < b[q + 4] && z < b[q + 5]) return true; return false; };
  assert(!inside(0, 1.2, 0.5) && !inside(1, 1.2, 0) && inside(0.4, 1.2, -0.62) && inside(0, 2.42, 0) && inside(2.02, 1, -0.3));
});

test('you stand on a platform, not in it', () => {
  const f = quayFloor(quayTops([{ k: 'platform', v: [0, 1, 0, 0, 1, 4, 20, 1, 4, 20, 1, 0], f: [0, 1, 2, 0, 2, 3] }]));
  assert.equal(f(5, 2), 1); assert.equal(f(5, 5), -Infinity);
});

function run(stops, seconds, seed = 5, rails = [line(-1500, 0, 1500, 0)]) {
  const t = new Trains({ ground: flat, seed, most: 1 }); t.setRails(rails); t.stops = stops;
  const stood = []; let left = null;
  for (let i = 0; i < seconds * 20; i++) {
    t.step(0.05, 0, 0); const o = t.list[0]; if (!o) { left = null; continue; }
    const long = o.n * (COACH.l + COACH.gap), mid = o.route.at(o.s - long / 2, [])[0];
    if (o.v < 0.05) { if (!left) { left = { at: mid, t: 0 }; stood.push(left); } left.t += 0.05; } else left = null;
  }
  return stood.filter((q) => q.t > 1);
}

test('a train stops at a platform, its middle at the middle, once, and goes on', () => {
  const stood = run([{ x: 40, z: 0.1 }, { x: 41, z: -0.1 }], 150);          // a platform on either side
  assert(stood.length >= 1, 'it stopped');
  assert(Math.abs(stood[0].at - 40) < 2.5, `at ${stood[0].at}`); assert(stood[0].t > 14 && stood[0].t < 30, `${stood[0].t} s`);
  assert(stood.filter((q) => Math.abs(q.at - 40) < 60).length <= 2, 'not again and again');
});

test('not for a platform on the track beside it', () => {
  assert.equal(run([{ x: 40, z: 3.4 }], 60).length, 0);
});

test('stops in the data are the middle of the track', () => assert.equal(STOP, 4));

test('not for a station under the bridge it is on', () => {
  assert.equal(run([{ x: 40, z: 0.1, y: -12 }], 60).length, 0);
  assert(run([{ x: 40, z: 0.1, y: 0.4 }], 150).length > 0);
});

test('you can hit all of a lamp and a board', () => {
  const at = (b, x, y, z) => { for (let q = 0; q < b.length; q += 6) if (x > b[q] && y > b[q + 1] && z > b[q + 2] && x < b[q + 3] && y < b[q + 4] && z < b[q + 5]) return true; return false; };
  const lamp = stationBoxes([{ what: 2, x: 0, y: 0, z: 0, a: 0 }]), board = stationBoxes([{ what: 1, x: 0, y: 0, z: 0, a: 0 }]), bench = stationBoxes([{ what: 3, x: 0, y: 0, z: 0, a: 0 }]);
  assert(at(lamp, 0, 2, 0) && at(lamp, 0.9, 4.54, 0) && !at(lamp, 0.9, 3, 0)); assert(at(board, 0, 1, 1.05) && !at(board, 0, 1, 0)); assert(at(bench, -0.25, 0.8, 0) && !at(bench, 0.1, 0.8, 0));
});

test('the ground under an open roof is paved', async () => {
  const { hardCells, FLOOR } = await import('../src/sim/roads.js');
  const got = hardCells([{ kind: FLOOR, w: 0, pave: false, p: Float32Array.from([-10, -10, 10, -10, 10, 10, -10, 10]) }], 40, 80);
  assert.equal(got.reduce((n, v) => n + v, 0), 100);
});
