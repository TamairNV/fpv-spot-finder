import test from 'node:test';
import assert from 'node:assert/strict';
import { photoSize } from '../src/videoplan.js';

test('a photo has the shape of the view', () => {
  assert.deepEqual(photoSize(1440, 900, 2560), [2560, 1600]);
  assert.deepEqual(photoSize(390, 844, 1920), [888, 1920]);
  assert.deepEqual(photoSize(0, 0, 2560), [2560, 1440]);
  const [w, h] = photoSize(4000, 300, 2560);
  assert.ok(w / h < 2.41);
});
