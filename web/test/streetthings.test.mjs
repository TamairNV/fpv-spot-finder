import test from 'node:test';
import assert from 'node:assert/strict';
import { streetThings } from '../src/sim/streetthings.js';
import { BENCH, BIN, BUS, PHONE, SHELTER, stationBoxes } from '../src/sim/stations.js';

const main = { kind: 0, w: 7, pave: true, p: Float32Array.of(-160, 0, 160, 0) }, side = { kind: 1, w: 5.5, pave: true, p: Float32Array.of(0, 0, 0, 160) }, flat = () => 4;
const yes = () => true, no = () => false, put = (o = {}, roads = [main, side]) => streetThings(roads, 320, { town: yes, ground: flat, ...o });

test('a shopping street gets its bins and benches, a quiet one only the bus shelter on its main road', () => {
  const t = put().things, kinds = new Set(t.map((o) => o.what)); assert.ok(kinds.has(BIN) && kinds.has(BENCH) && t.length > 15, String(t.length));
  assert.ok(put({ town: no }).things.every((o) => o.what === SHELTER || o.what === BUS)); assert.equal(put({ town: no }, [side]).things.length, 0);
  assert.equal(put({}, [{ ...main, pave: false }]).things.length, 0, 'no pavement, nothing'); assert.deepEqual(put().things, t, 'the same each time');
});

test('nothing stands in a road, on top of something else or in a wall', () => {
  const wall = [-160, 5, 160, 5, 9], t = put({ walls: wall, trees: [{ x: 30, z: -4 }], round: [{ x: 60, z: -4, r: 2.2 }], bad: (x) => x < -100 }).things;
  for (const o of t) {
    assert.ok(Math.abs(o.z) > 3.5 && (Math.abs(o.x) > 2.75 || o.z < 0), JSON.stringify(o)); assert.ok(Math.hypot(o.x - 30, o.z + 4) > 1 && Math.hypot(o.x - 60, o.z + 4) > 2.8 && o.x >= -100); assert.ok(o.what !== SHELTER || o.z < 0, 'no room for a shelter by the wall');
    for (const q of t) if (q !== o && !(o.what === BUS || q.what === BUS)) assert.ok(Math.hypot(o.x - q.x, o.z - q.z) >= 5);
  }
});

test('a shelter stands on level ground only, open to the road, on its own slab', () => {
  const { things, slabs } = put({ town: no }), s = things.filter((o) => o.what === SHELTER); assert.ok(s.length >= 1); assert.equal(slabs.length, s.length);
  for (const o of s) assert.ok(Math.sin(o.a) * o.z < 0, 'it faces the road'); assert.equal(put({ town: no, ground: (x, z) => z * 0.4 }).things.length, 0);
});

test('each can be flown into', () => { for (const o of put().things) { const b = stationBoxes([o]); assert.ok(b.length >= 6 && b.length % 6 === 0 && b.every(Number.isFinite), String(o.what)); } assert.ok(PHONE); });

test('the pole of a bus stop keeps clear too, and its sign faces the traffic', () => {
  const pole = (o = {}) => put({ town: no, ...o }, [main]).things.filter((q) => q.what === BUS), [b] = pole(), at = (o) => pole(o).some((q) => Math.hypot(q.x - b.x, q.z - b.z) < 0.4);
  assert.ok(b && at()); assert.ok(Math.abs(Math.cos(b.a)) < 1e-6, 'the sign stands across the road, not along it'); assert.ok(Math.sin(b.a) * b.z > 0, 'over the pavement, not over the road');
  for (const [name, o] of Object.entries({ tree: { trees: [{ x: b.x, z: b.z }] }, lamp: { lamps: [{ x: b.x, z: b.z }] }, water: { bad: (x, z) => Math.hypot(x - b.x, z - b.z) < 0.3 }, fence: { lines: [{ p: [b.x, b.z - 0.6, b.x, b.z + 0.6] }] } })) {
    assert.ok(!at(o), name); assert.equal(pole(o).length, 1, `${name}: it goes to the other end of the shelter`);
  }
});
