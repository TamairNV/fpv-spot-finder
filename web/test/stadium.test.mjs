import test from 'node:test';
import assert from 'node:assert/strict';
import { WIN_MODE, buildRingFacadeSpans, buildWallArrays } from '../src/scene3d.js';

const box = (k, m) => ({ k, m, base: 0, eave: 25, ridge: 25, v: [], f: [], w: [[0, 0, 25, 30, 0, 25, 30, -20, 25, 0, -20, 25]] });

test('a ground gets its own front, in one colour however many pieces it is in', () => {
  const far = box('stadium', 'concrete'); far.w = [far.w[0].map((v, i) => (i % 3 === 2 ? v : v + 90))];
  const d = buildWallArrays([box('stadium', 'metal'), far, box('', 'metal')], () => 0, { n: 160, res: 2, half: 160 });
  const by = new Map(), at = (a, i) => a[i];
  for (let i = 0; i < d.aWallStyle.length / 4; i++) { const id = d.aBldId[i], m = at(d.aWallStyle, i * 4); if (m !== WIN_MODE.NONE) (by.get(id) || by.set(id, new Set()).get(id)).add(`${m}:${[0, 1, 2].map((q) => d.color[i * 3 + q].toFixed(3))}`); }
  const [a, b, c] = [0, 1, 2].map((q) => [...by.get(q)]);
  assert.deepEqual(a, b); assert.ok(a[0].startsWith(`${WIN_MODE.STADIUM}:`)); assert.ok(c[0].startsWith(`${WIN_MODE.METAL}:`));
});

test('columns run on round a gently curved stand', () => {
  const ring = []; for (let i = 0; i < 24; i++) { const t = -i / 24 * Math.PI * 2; ring.push(60 * Math.cos(t), 60 * Math.sin(t), 20); }
  assert.ok(buildRingFacadeSpans(ring).every((e) => e.u0 === 0));
  assert.ok(buildRingFacadeSpans(ring, 0.9).filter((e) => e.u0 > 0).length >= 22);
});
