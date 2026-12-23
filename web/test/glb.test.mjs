import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readGlb } from '../src/glb.js';

const file = fs.readFileSync(new URL('../public/models/pilot-1.glb', import.meta.url));
const buf = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);

test('the pilot file: life size, feet on the ground, facing -z, goggles in front', () => {
  const { meshes, images } = readGlb(buf), m = meshes.pilot, lo = [9, 9, 9], hi = [-9, -9, -9];
  for (let i = 0; i < m.position.length; i++) { lo[i % 3] = Math.min(lo[i % 3], m.position[i]); hi[i % 3] = Math.max(hi[i % 3], m.position[i]); }
  assert.ok(Math.abs(lo[1]) < 0.005, `feet at ${lo[1]}`);
  assert.ok(hi[1] > 1.72 && hi[1] < 1.8, `${hi[1]} m tall`);
  assert.ok(hi[0] - lo[0] < 0.75, 'arms down, not a T');
  assert.ok(lo[2] < -0.3 && hi[2] < 0.25, 'the radio is held out towards -z');
  assert.equal(images.length, 3);
  assert.ok(images.every((i) => i.type === 'image/webp'));
});

test('light enough, and both versions only use points that exist', () => {
  const { meshes } = readGlb(buf), near = meshes.pilot, far = meshes['pilot-far'], n = near.position.length / 3;
  assert.equal(near.position, far.position, 'shared, not copied');
  assert.equal(near.normal.length / 3, n); assert.equal(near.uv.length / 2, n);
  assert.ok(near.index.length / 3 < 18000); assert.ok(far.index.length / 3 < 6000);
  for (const m of [near, far]) assert.ok(m.index.every((i) => i < n));
  assert.ok(near.uv.every((u) => u >= 0 && u <= 1));
  assert.ok(file.length < 620e3, `${file.length} bytes`);
});

test('anything else is refused', () => {
  assert.throws(() => readGlb(new ArrayBuffer(4)));
  assert.throws(() => readGlb(new TextEncoder().encode('<!doctype html><title>404</title> not a model').buffer));
});
