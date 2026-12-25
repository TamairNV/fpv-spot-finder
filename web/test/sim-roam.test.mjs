import test from 'node:test';
import assert from 'node:assert/strict';
import { RoamMove } from '../src/sim/roammove.js';

// flat ground at 10 m, one block 20 x 20 x 30 m with its near side at z = -40, a lake east of x = 200
const block = { x0: -10, x1: 10, z0: -60, z1: -40, top: 40 };
const world = { pool: [{}], groundAt: () => 10, waterAt: (x) => (x > 200 ? 9.5 : NaN), touch(x, y, z, r) {
  const qx = Math.min(block.x1, Math.max(block.x0, x)), qy = Math.min(block.top, y), qz = Math.min(block.z1, Math.max(block.z0, z)), d = [x - qx, y - qy, z - qz], l = Math.hypot(...d);
  if (l >= r) return 0;
  this.pool[0] = l > 0 ? { nx: d[0] / l, ny: d[1] / l, nz: d[2] / l, depth: r - l, kind: 'building' } : { nx: 0, ny: 0, nz: 1, depth: r + block.z1 - z, kind: 'building' };
  return 1;
} };
const none = { ahead: 0, right: 0, up: 0 }, run = (m, want, s, w = world, where) => { for (let t = 0; t < s; t += 1 / 60) m.step(1 / 60, want, w, where); };
const near = (a, b, e) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`);

test('looking: yaw 0 is north, left is west, down is down', () => {
  const m = new RoamMove([0, 50, 0], 0, 0);
  assert.deepEqual(m.dir().map((v) => Math.round(v) + 0), [0, 0, -1]);
  m.turn(Math.PI / 2, 0); near(m.dir()[0], -1, 1e-9);
  m.turn(-Math.PI / 2, -9); near(m.dir()[1], -1, 0.01);          // never over the top
  const c = new RoamMove([0, 50, 0], 0, 0); assert.ok(c.dir(0.5, 0)[0] > 0 && c.dir(0, 0.5)[1] < 0);          // right and lower in the picture
});

test('keys glide over the ground, faster the higher you are, and it stops when you let go', () => {
  const low = new RoamMove([100, 14, 0]), high = new RoamMove([100, 210, 0]);
  run(low, { ...none, ahead: 1 }, 2); run(high, { ...none, ahead: 1 }, 2);
  assert.ok(low.p[2] < -8 && high.p[2] < low.p[2] * 5); near(high.p[1], 210, 0.01);
  run(low, none, 2); const at = low.p[2]; run(low, none, 1); near(low.p[2], at, 0.01);
});

test('never into the ground, a wall, or the lake', () => {
  const m = new RoamMove([0, 14, 0]);
  run(m, { ...none, ahead: 1 }, 20); assert.ok(m.p[2] > block.z1 + 0.6, `z ${m.p[2]}`);
  run(m, { ...none, up: -1 }, 5); near(m.p[1], 11.6, 0.01);
  const w = new RoamMove([300, 60, 0]); run(w, { ...none, up: -1 }, 20); near(w.p[1], 11.6, 0.01);
});

test('aim finds the ground and the block, and nothing in the sky', () => {
  const m = new RoamMove([100, 60, 0], 0, -Math.PI / 4), hit = m.aim(world, m.dir());
  near(hit.p[1], 10, 0.05); near(hit.p[2], -50, 0.1); assert.equal(hit.solid, false);
  const b = new RoamMove([0, 25, 0], 0, 0), wall = b.aim(world, b.dir()); assert.ok(wall.solid); near(wall.m, 40, 1.6);
  assert.equal(new RoamMove([0, 60, 0]).aim(world, [0, 0.5, -0.8]), null);
});

test('a double click ends just before the thing; the wheel goes by steps; a key takes over', () => {
  const m = new RoamMove([0, 25, 0], 0, 0);
  assert.ok(m.goTo(world, m.dir())); run(m, none, 4); near(m.p[2], -30, 2.5); assert.equal(m.to, null);
  const w = new RoamMove([100, 60, 0]); w.along([0, 0, -1], 20); w.along([0, 0, -1], 20); run(w, none, 4); near(w.p[2], -40, 0.5);
  w.along([0, 0, -1], 500); run(w, none, 0.1); w.step(1 / 60, { ...none, right: 1 }, world); assert.equal(w.to, null);
});

test('waits where the map is still coming, stops where it ends', () => {
  let here = 'coming'; const where = (x, z) => (z < -100 ? here : 'here'), m = new RoamMove([100, 60, 0]);
  m.along([0, 0, -1], 300); run(m, none, 4, world, where); assert.ok(m.p[2] > -101); assert.equal(m.held, 'coming');
  here = 'here'; run(m, none, 4, world, where); near(m.p[2], -300, 0.5);          // and goes on by itself
  here = 'none'; const e = new RoamMove([100, 60, 0]); e.along([0, 0, -1], 300); run(e, none, 4, world, where); assert.equal(e.to, null); assert.ok(e.p[2] > -101);
});

test('a gamepad moves and looks; a radio and resting sticks do nothing', async () => {
  const { padWant } = await import('../src/sim/roammove.js'), b = (o = {}) => Array.from({ length: 17 }, (_, i) => ({ value: o[i] || 0 }));
  const pad = (axes, buttons = b(), mapping = 'standard') => ({ axes, buttons, mapping });
  assert.equal(padWant(null), null);
  assert.equal(padWant(pad([0.05, -0.08, 0.1, 0])), null);
  assert.equal(padWant(pad([0, 0, -1, 0], b(), '')), null);
  const w = padWant(pad([0, -1, 1, 0], b({ 7: 1, 10: 1 })));
  assert.ok(Math.abs(w.ahead - 1) < 1e-9 && Math.abs(w.right) < 1e-9 && Math.abs(w.up - 1) < 1e-9 && w.fast && w.turn < -2 && Math.abs(w.tilt) < 1e-9);
});
