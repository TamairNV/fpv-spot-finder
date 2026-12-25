import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lampsAlong, withRoom, inTheWay, CLOSE } from '../src/sim/lamps.js';
import { SKIES } from '../src/sim/skies.js';

const road = (p, more = {}) => ({ kind: 1, w: 6, pave: true, p, ...more });

test('lamps stand beside streets, side by side, never on tarmac or in a crowd', () => {
  const at = lampsAlong([road([-150, 0, 150, 0])], 320);
  assert.equal(at.length, 10); assert.ok(at.every((l) => Math.abs(Math.abs(l.z) - 3.75) < 1e-6)); assert.ok(at.some((l) => l.z > 0) && at.some((l) => l.z < 0));
  assert.ok(at.every((l) => l.dz === -Math.sign(l.z) && l.h === 6));          // the arm reaches over the road
  const cross = lampsAlong([road([-150, 0, 150, 0]), road([0, -150, 0, 150]), road([-150, 1, 150, 1])], 320);
  cross.forEach((a, i) => { assert.ok(!(Math.abs(a.x) < 3.3 || Math.abs(a.z) < 3.3), 'off the road'); cross.slice(i + 1).forEach((b) => assert.ok(Math.hypot(a.x - b.x, a.z - b.z) >= CLOSE)); });
});

test('no lamps along country lanes, footpaths and railways, or without roads', () => {
  assert.equal(lampsAlong([road([-150, 0, 150, 0], { pave: false }), road([-150, 50, 150, 50], { kind: 3 }), road([0, 0, 0, 0])], 320).length, 0); assert.equal(lampsAlong([], 320).length, 0);
});

test('only the night has its lights on', () => { assert.deepEqual(Object.keys(SKIES).filter((k) => SKIES[k].night), ['night']); });

test('no lamp in a wall, a tree, the water or the line', () => {
  const l = (x) => ({ x, z: 0, dx: 0, dz: 1, h: 6 }), all = () => [l(0), l(20), l(40), l(60)];
  assert.deepEqual(withRoom(all(), { walls: [-30, 0.4, 5, 0.4, 6], trees: [{ x: 20.5, z: 0 }], bad: (x) => x > 50 }).map((q) => q.x), [40]);
  assert.equal(withRoom(all(), {}).length, 4);
  assert.ok(inTheWay(l(10), [{ x: 0, z: 0 }, { x: 9, z: 1 }])); assert.ok(!inTheWay(l(10), [{ x: 0, z: 0 }]));
});
