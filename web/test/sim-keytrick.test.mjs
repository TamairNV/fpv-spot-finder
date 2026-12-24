import test from 'node:test';
import assert from 'node:assert/strict';
import { Quad } from '../src/sim/physics.js';
import { QUADS } from '../src/sim/quads.js';
import { SimWorld } from '../src/sim/world.js';
import { KeyTrick } from '../src/sim/keytrick.js';
import { Freestyle } from '../src/sim/freestyle.js';

test('a keyboard flip goes once round, ends level, keeps its height, and counts as what it is', () => {
  for (const key of Object.keys(QUADS)) for (const [axis, dir, name] of [['roll', 1, 'Roll'], ['roll', -1, 'Roll'], ['pitch', 1, 'Front flip'], ['pitch', -1, 'Backflip']]) for (const fwd of [0, 0.6]) for (const slow of [false, true]) {
    const q = new Quad(QUADS[key], { infiniteBattery: true }), w = new SimWorld({ half: 160, groundAt: () => 0 }), f = new Freestyle();
    q.reset(0, 12, 0); q.armed = true; q.mode = 'angle';
    if (slow) q.rates = { ...q.rates, type: 'actual', roll: { rc: 7, srate: 20, expo: 0 }, pitch: { rc: 7, srate: 20, expo: 0 } };          // somebody's gentle rates
    let trick = null, low = 99, said = [];
    for (let i = 0; i < 60 * 7; i++) {
      Object.assign(q.cmd, { roll: 0, pitch: fwd, yaw: 0, throttle: 0, climb: 0 }); q.mode = 'angle';
      if (i === 120) trick = new KeyTrick(axis, dir);
      if (trick?.step(q, q.cmd, 1 / 60)) trick = null;
      for (let k = 0; k < 17; k++) q.step(w);
      f.step(q, true, {}, 0.017);
      if (i > 120) low = Math.min(low, q.p[1]);
      said.push(...f.take().filter((e) => e.kind === 'move').map((e) => e.name));
    }
    const what = `${key} ${axis} ${dir} ${fwd} ${slow}`;
    assert.equal(trick, null, what); assert.ok(!q.crashed, what); assert.ok(low > 9, `${what}: down to ${low.toFixed(1)} m`);
    assert.ok(q.up[1] > (fwd ? 0.6 : 0.99), `${what}: not level again, ${q.up[1].toFixed(2)}`);
    assert.deepEqual(said, [name], what);
  }
});
