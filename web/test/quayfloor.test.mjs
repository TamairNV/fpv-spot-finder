import test from 'node:test';
import assert from 'node:assert/strict';
import { quayFloor, quayTops } from '../src/quayfloor.js';
import { bridgeSpans } from '../src/spans.js';

const quay = { k: 'quay', v: [0, -2, 0, 20, -2, 0, 0, 3, 0, 20, 3, 0, 0, 3, -10, 20, 4, -10], f: [0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4] };

test('you stand on the paving, not on the wall or beside it', () => {
  const tops = quayTops([quay, { k: 'deck', v: quay.v, f: quay.f }]);
  assert.equal(tops.length, 18);
  const at = quayFloor(tops);
  assert.equal(at(10, -0.01).toFixed(1), '3.0');
  assert.equal(at(19.9, -9.9).toFixed(1), '4.0');
  assert.equal(at(10, 0.5), -Infinity);
  assert.equal(at(-1, -5), -Infinity);
});

test('without a quay there is nothing to stand on', () => {
  assert.equal(quayTops([{ k: 'deck', v: quay.v, f: quay.f }]), null);
  assert.equal(quayFloor(null)(0, 0), -Infinity);
});

test('a quay is no bridge: nothing goes under it', () => assert.equal(bridgeSpans({ br: [quay] }, 160, 2, 160), null));

test('the edge of a quay is flat to land on: the quad meets its paving, not the drop beside it', async () => {
  const { SimWorld } = await import('../src/sim/world.js');
  const paved = quayFloor(quayTops([quay])), tris = [];
  for (const q of quay.f) tris.push(...quay.v.slice(q * 3, q * 3 + 3));
  const w = new SimWorld({ half: 40, groundAt: (x, z) => Math.max(-1, paved(x, z)), earthAt: () => -1, quay: paved, tris: Float32Array.from(tris) });
  const n = w.touch(10, 3.1, -0.2, 0.2);
  assert.ok(n > 0);
  for (let k = 0; k < n; k++) assert.ok(w.pool[k].ny > 0.95, `pushed sideways: ${w.pool[k].ny}`);
});
