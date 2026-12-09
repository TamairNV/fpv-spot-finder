import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeCls, HARD } from '../src/previewcls.js';

test('preview classes decode from the red channel', () => {
  assert.deepEqual([0, 40, 80, 120, 160, 200, 240].map(decodeCls), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(decodeCls(10), HARD);
  assert.equal(Math.round(10 / 40), 0); // what pre-VOM web code made of it: ground clutter
});
