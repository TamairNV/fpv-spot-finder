import test from 'node:test'; import assert from 'node:assert/strict';
import { buildingAnchors, wallColorSrgb } from '../src/scene3d.js';
const part = (x, z, w, extra = {}) => ({ m: 'brick', k: 'house', t: 'flat', base: 0, eave: 5, v: [x, 5, z, x + w, 5, z, x + w, 5, z + w, x, 5, z + w], w: [[x, z, 5, x + w, z, 5, x + w, z + w, 5, x, z + w, 5]], ...extra });
test('parts that touch are one building, others are not', () => {
  const a = buildingAnchors([part(0, 0, 5), part(5, 0, 5, { eave: 12 }), part(40, 0, 5), part(45, 0, 5, { m: 'stone' })]);
  assert.deepEqual(a[0], a[1]); assert.equal(a[0][2], 12); assert.notDeepEqual(a[1], a[2]); assert.notDeepEqual(a[2], a[3]);
});
test('streets differ, tall blocks are not painted like cottages', () => {
  const b = part(0, 0, 5), seen = new Set([0.1, 0.3, 0.5, 0.7, 0.9, 1].map((s) => wallColorSrgb(b, 0.2, 0.5, s).join()));
  assert.ok(seen.size >= 4); assert.notDeepEqual(wallColorSrgb(b, 0.2, 0.95, 0.1, 5), wallColorSrgb(b, 0.2, 0.95, 0.1, 20));
});
