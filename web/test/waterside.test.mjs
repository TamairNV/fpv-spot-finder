import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScene, wallColorSrgb } from '../src/scene3d.js';
import { fillWater } from '../src/previewcls.js';

test("water goes on under what the scene draws itself", () => {
  const cls = Uint8Array.from([1, 4, 7, 6, 1, 0, 3, 2, 0]), n = 3, scene = { water: [0, 0, 3, 1, 0, 2], hasTrees: true, blk: new Float32Array(0) };
  assert.deepEqual([...fillWater(cls, scene, n, null)], [1, 1, 1, 6, 1, 0, 3, 2, 0]);                       // no bridge in the scene: the preview's own deck stays
  assert.deepEqual([...fillWater(cls, scene, n, new Map([[3, []]]))], [1, 1, 1, 1, 1, 0, 3, 2, 0]);
  assert.equal(cls[1], 4);                                                                                 // the picture's own copy is shared
  assert.equal(fillWater(cls, {}, n, null), cls); assert.equal(fillWater(cls, null, n, null), cls);
});

test('a scene file with odd water still loads', () => {
  const base = { v: 1, size: 32000, b: [] };
  assert.equal(parseScene({ ...base, water: 'x' }).scene?.water, undefined);
  assert.deepEqual(parseScene({ ...base, water: [0, 1, 2] }).scene?.water, [0, 1, 2]);
});

test('piers are one plain stone colour', () => {
  const [r, g, b] = wallColorSrgb({ k: 'pier', m: 'stone' }, 0.1, 0.5);
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 0.1);
});

test('a wall runs level over a dip and down a hill', async () => {
  const { overDips } = await import('../src/scene3d.js'), hill = Array.from({ length: 20 }, (_, i) => 20 - i);
  assert.deepEqual([...overDips(hill)].slice(4, 16), hill.slice(4, 16));
  assert.deepEqual([...overDips([5, 5, 5, 5, 3, 4, 5, 5, 5, 5])], Array(10).fill(5));
  assert.ok(overDips([9, 9, 9, 9, 0, 9, 9, 9, 9])[4] <= 2.5);          // but never a tower across a gorge
});
