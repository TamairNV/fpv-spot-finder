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

test('a view survives a link', async () => {
  const { readLook, writeLook } = await import('../src/simplaces.js');
  const s = writeLook({ bng: [424292.4, 564611.6], up: 61.7, way: -90.2, tilt: -31.4 });
  assert.equal(s, '424292,564612,62,270,-31');
  assert.deepEqual(readLook(s), { bng: [424292, 564612], up: 62, way: 270, tilt: -31 });
  for (const bad of [null, '', '1,2,3', '424292,564612,62,400,-31', '424292,564612,62,270,-31;x', '424292,564612,-4,270,0']) assert.equal(readLook(bad), null);
});
