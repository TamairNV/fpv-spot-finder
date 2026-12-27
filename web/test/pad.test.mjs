import test from 'node:test';
import assert from 'node:assert/strict';
import { SimWorld } from '../src/sim/world.js';
import { WideWorld } from '../src/sim/wideworld.js';
import { clearPad, platform, roofed, shutIn } from '../src/sim/simworld.js';
import { Quad } from '../src/sim/physics.js';
import { QUADS } from '../src/sim/quads.js';

const walls = (l, n, r, s, h) => { const q = [[l, n], [r, n], [r, s], [l, s]], t = []; for (let i = 0; i < 4; i++) { const [a, b] = q[i], [c, d] = q[(i + 1) % 4]; t.push(a, 0, b, c, 0, d, c, h, d, a, 0, b, c, h, d, a, h, b); } return t; };
const hall = (l, n, r, s, h) => [...walls(l, n, r, s, h), l, h, n, r, h, n, r, h, s, l, h, n, r, h, s, l, h, s];
const world = (o = {}) => new SimWorld({ half: 100, groundAt: () => 0, ...o, tris: Float32Array.from(o.tris || []) });

test('never in a hall, however much room there is inside', () => {
  const w = world({ tris: hall(-45, -45, 45, 45, 9) }), [x, z] = clearPad(w, 0, 0);
  assert.ok(Math.max(Math.abs(x), Math.abs(z)) > 45, `${x} ${z}`);
  assert.ok(roofed(w, 0, 0) && !roofed(w, x, z));
  assert.ok(shutIn(w, 0, 0.3, 0) && !shutIn(w, x, 0.3, z));
  assert.ok(!shutIn(world({ tris: hall(-45, -45, 45, 45, 9).slice(18) }), 0, 0.3, 0), 'one side open: flying in and out is fine');
});

test('level ground close by is taken before the slope asked for', () => {
  const [x, z] = clearPad(world({ groundAt: (a) => (a > 2 ? 0.6 : a * 0.3) }), 0, 0); assert.ok(x > 2 && Math.hypot(x, z) < 6);
});

test('a quad put on the platform stays there on a steep hill, and lands on it from above', () => {
  for (const wide of [false, true]) {
    const hill = (x) => x * 0.7, base = world({ groundAt: hill, earthAt: hill }), w = wide ? new WideWorld(base, { edge: 100, drop: 0, keyAt: () => '' }) : base, o = (w.pad = platform(w, 4, 3));
    assert.ok(o.y >= hill(4 + o.r) && o.low < hill(4 - o.r));
    const q = new Quad(Object.values(QUADS)[0], { rates: undefined, seed: 3, infiniteBattery: true });
    q.reset(4, o.y + 0.1, 3, 0); for (let i = 0; i < 4000; i++) q.step(w);
    assert.ok(Math.hypot(q.p[0] - 4, q.p[2] - 3) < 0.05 && q.up[1] > 0.99 && q.p[1] > o.y, `${q.p}`);
    const h = w.sweep(4, o.y + 1, 3, 4, hill(4), 3); assert.ok(h && h.ny === 1);
    assert.ok(w.touch(4 + o.r + 0.05, o.y - 0.02, 3, 0.1) > 0);          // its side is solid too
  }
});

test('a wall between two cells of the index still shuts you in', () => {
  assert.ok(shutIn(world({ tris: hall(-5, -5, 3.5, 5, 6) }), 0, 0.3, 0));
});

test('looking for the take-off again finds the same place, platform or not', () => {
  for (const wide of [false, true]) {
    const base = world({ groundAt: (x) => x * 0.1 }), w = wide ? new WideWorld(base, { edge: 100, drop: 0, keyAt: () => '' }) : base, a = clearPad(w, 0, 0), o = (w.pad = platform(w, ...a));
    assert.deepEqual(clearPad(w, 0, 0), a); assert.equal(w.pad, o);
  }
});

test('no little wall stands up through the platform', () => {
  const w = world({ tris: walls(0.5, -4, 0.55, 4, 0.4) }), [x, z] = clearPad(w, 0, 0); assert.ok(Math.abs(x - 0.52) > 0.72 || Math.abs(z) > 4.6, `${x} ${z}`);
  assert.deepEqual(clearPad(world({ groundAt: (a) => a * 0.3 }), 0, 0), [0, 0]);          // a slope alone is no wall
});
