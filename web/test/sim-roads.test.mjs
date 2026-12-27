import test from 'node:test';
import assert from 'node:assert/strict';
import { strokes, hardCells, greenPark, paint, SPAN, MAJOR, MINOR, PARK, RAIL } from '../src/sim/roads.js';

test('a square\'s roads come out in metres, broken ones are left out', () => {
  const s = strokes([[MAJOR, 73, 1, -1600, 0, 1600, 0], [MINOR, 56, 0, 5], 'x', [MINOR, 56, 0, 0, 0, 1], [MINOR, 56, 0, 0, NaN, 1, 1]], 1000, -50);
  assert.equal(s.length, 1);
  assert.deepEqual([...s[0].p], [840, -50, 1160, -50]);
  assert.equal(s[0].w, 7.3); assert.equal(s[0].pave, true);
  assert.deepEqual(strokes(undefined), []);
});

test('no grass on the road, its pavements or in a car park; grass right next to them', () => {
  const h = hardCells(strokes([[MAJOR, 73, 1, -1600, 0, 1600, 0], [PARK, 0, 0, 200, 500, 600, 500, 600, 900, 200, 900, 200, 500]]), 160, 320);
  const at = (x, z) => h[Math.floor((z + 160) / 2) * 160 + Math.floor((x + 160) / 2)];
  assert.equal(at(0, 1), 1); assert.equal(at(-150, 4.9), 1); assert.equal(at(0, 9), 0);
  assert.equal(at(40, 70), 1); assert.equal(at(10, 70), 0); assert.equal(at(40, 95), 0);
});

test('painted in order: pavements under roads, markings on top', () => {
  const log = [], g = { setTransform() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, setLineDash() {}, fill() { log.push(['fill', this.fillStyle]); }, stroke() { log.push([this.strokeStyle, +this.lineWidth.toFixed(2)]); } };
  paint(g, strokes([[MAJOR, 73, 1, -1600, 0, 1600, 0], [MINOR, 56, 0, 0, 0, 0, 900], [PARK, 0, 0, 0, 0, 90, 0, 90, 90, 0, 0], [RAIL, 34, 0, 0, 0, 5, 5]]), 0, 0, 1024, SPAN);
  const i = (c, w) => log.findIndex(([a, b]) => a === c && (w === undefined || b === w));
  assert.ok(i('#0f0', 11.1) < i('fill') && i('fill') < i('#00ff60') && i('#00ff60') < i('#f00', 7.3) && i('#f00', 7.3) < i('#f0f'));
  assert.equal(log.filter(([c]) => c === '#0f0').length, 1, 'no pavement out in the country');
  assert.ok(i('#ffffb0') < log.length - 1 && log.at(-1)[1] === 1.34);
});

test('a railway is told from a road, a field from a car park', () => {
  const h = hardCells(strokes([[RAIL, 34, 0, -1600, 0, 1600, 0], [MINOR, 56, 0, 0, -1600, 0, 1600]]), 160, 320);
  assert.equal(h[80 * 160 + 20], 2); assert.equal(h[80 * 160 + 80], 2, 'a level crossing'); assert.equal(h[20 * 160 + 80], 1);
  const [p] = strokes([[PARK, 0, 0, 0, 0, 400, 0, 400, 400, 0, 400, 0, 0]]);
  assert.equal(greenPark(p, 320, () => [0.3, 0.42, 0.25]), true);
  assert.equal(greenPark(p, 320, () => [0.4, 0.4, 0.4]), false);
});
