import test from 'node:test';
import assert from 'node:assert/strict';
import { groundUrlFor, parseScene } from '../src/scene3d.js';

test('ground picture sits next to the preview', () => {
  assert.equal(groundUrlFor('data/newcastle/previews/500-262.png?v=3'), 'data/newcastle/ground/500-262.webp?v=3');
});
test('only a scene that says so has one', () => {
  assert.equal(parseScene({ v: 1, size: 32000, ground: 1 }).scene.hasGround, true);
  assert.equal(parseScene({ v: 1, size: 32000 }).scene.hasGround, false);
});
