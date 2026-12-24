import test from 'node:test';
import assert from 'node:assert/strict';
import { buildingAnchors } from '../src/scene3d.js';

const part = (x0, z0, x1, z1, tall, m = 'concrete', k = '') => ({ m, k, base: 5, eave: 5 + tall, v: [x0, 5 + tall, z0, x1, 5 + tall, z0, x1, 5 + tall, z1, x0, 5 + tall, z1], w: [[x0, z0, 5, x1, z0, 5, x1, z1, 5, x0, z1, 5]] });

test('a tower in many parts, listed in any order, is one building with its turrets', () => {
  const b = [part(0, 0, 4, 4, 40), part(90, 0, 100, 10, 8), part(20, 0, 24, 4, 42), part(4, 0, 20, 10, 36), part(200, 0, 210, 10, 40), part(24, 0, 27, 3, 12)];
  const a = buildingAnchors(b);
  assert.deepEqual(a[0], a[2]);
  assert.deepEqual(a[0], a[3]);
  assert.deepEqual(a[0], a[5]);
  assert.deepEqual(a[0], [12, 5, 42]);          // its largest part, its tallest wall
  assert.notDeepEqual(a[0], a[1]);
  assert.notDeepEqual(a[0], a[4]);
});

test('a tower alone keeps its own name whatever else stands there, and one cut at a border goes by the name it was given', () => {
  const pair = [part(0, 0, 5, 10, 8), part(5, 0, 17, 10, 21)];
  assert.deepEqual(buildingAnchors(pair), buildingAnchors([...pair, part(100, 0, 110, 10, 30)]).slice(0, 2));
  const a = buildingAnchors([{ ...part(0, 0, 10, 10, 30), seed: [-7, 3, 44] }, part(10, 0, 40, 10, 30)]);
  assert.deepEqual(a[1], [-7, 3, 44]);
});

test('towers of another kind, and the low houses next door, keep their own colour', () => {
  const a = buildingAnchors([part(0, 0, 10, 10, 40), part(50, 0, 60, 10, 8), part(10, 0, 20, 10, 40, 'brick'), part(70, 0, 80, 10, 8), part(0, 10, 12, 20, 9)]);
  assert.equal(new Set(a.map(String)).size, 5);
});

test('touching is judged in whole centimetres, as the pipeline does', () => {
  const f = (x) => Math.fround(x), a = buildingAnchors([part(0, 0, 20, 10, 25), part(f(20.3), 0, 31, 10, 25)]);
  assert.notDeepEqual(a[0], a[1]);
  const b = buildingAnchors([part(f(0.2), 0, f(10.2), 10, 25), part(f(10.2), 0, f(20.2), 10, 25)]);
  assert.deepEqual(b[0].slice(0, 1).map((v) => +v.toFixed(1)), [5.2]);
});
