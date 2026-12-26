import test from 'node:test';
import assert from 'node:assert/strict';
import { astride } from '../src/sim/cars.js';

test('a fence through a car, beside it, ending in it', () => {
  const car = [10, 5, Math.PI / 2, 4.4, 1.8], bar = (...p) => [{ p }];          // stands north to south
  assert.ok(astride(car, bar(0, 5, 20, 5))); assert.ok(astride(car, bar(0, 6.5, 10, 6.5)), 'ends in it');
  assert.ok(astride(car, bar(9, 0, 9.5, 5, 9.5, 9)), 'along it');
  assert.ok(!astride(car, bar(0, 7.4, 20, 7.4))); assert.ok(!astride(car, bar(11, 0, 11, 10))); assert.ok(!astride(car, bar(0, 5, 8.9, 5)));
  assert.ok(!astride(car, [])); assert.ok(!astride(car, bar(1, 1)));
});
