import test from 'node:test';
import assert from 'node:assert/strict';
import { drives, markDrives } from '../src/sim/drives.js';
import { carRoom, DRIVE, MINOR } from '../src/sim/roads.js';

const house = [0, 0, 10, 0, 6, 10, 0, 10, 8, 6, 10, 8, 0, 8, 6, 0, 8, 0, 0, 6], road = (x, z) => (z > 18 ? 1 : 0);          // the street runs along z = 18 and beyond

test('a car in front of a house gets a drive down to the street', () => {
  const [d] = drives([[5, 12, Math.PI / 2, 4.2]], house, road);
  assert.equal(d.kind, DRIVE);
  assert.ok(d.p[1] > 9 && d.p[1] < 10 && d.p[3] > 18 && d.p[3] < 20.2, String(d.p));
});

test('one along the street has only a pad, one across a house from it too', () => {
  const [d] = drives([[5, 12, 0, 4.2]], house, road);
  assert.ok(Math.abs(d.p[2] - d.p[0]) < 5.5);
  const [b] = drives([[5, -4, Math.PI / 2, 4.2]], house, (x, z) => (z > 4 && z < 6 ? 1 : 0));
  assert.ok(b.p[3] < 0, String(b.p));
});

test('not through the corners of a building, nor on to a railway', () => {
  const kite = [5, 14, 7, 16, 6, 7, 16, 5, 18, 6, 5, 18, 3, 16, 6, 3, 16, 5, 14, 6], [d] = drives([[5, 10, Math.PI / 2, 4.2]], kite, (x, z) => (z > 19 ? 1 : 0));
  assert.ok(d.p[3] < 13, String(d.p));
  const [r] = drives([[5, 12, Math.PI / 2, 4.2]], house, (x, z) => (z > 16 ? 2 : 0));
  assert.ok(r.p[3] < 15, String(r.p));
});

test('none on a road, or away from buildings', () => {
  assert.equal(drives([[5, 20, 0, 4.2], [60, 12, 0, 4.2]], house, road).length, 0);
});

test('no grass on them; and they are no roads to the cars', () => {
  const hard = new Uint8Array(160 * 160), list = drives([[5, 12, Math.PI / 2, 4.2]], house, road), at = (x, z, k = hard) => k[Math.floor((z + 160) / 2) * 160 + Math.floor((x + 160) / 2)];
  markDrives(hard, list, 320); assert.equal(at(5, 13), 1); assert.equal(at(25, 13), 0);
  const away = new Uint8Array(160 * 160); markDrives(away, list, 320, 100, 0); assert.equal(at(-95, 13, away), 1);
  assert.equal(carRoom(list, 320)(80, 80), true);          // still no roads known here
  assert.equal(carRoom([...list, { kind: MINOR, w: 5, p: [-50, 30, 50, 30] }], 320)(5, 13), false);
});
