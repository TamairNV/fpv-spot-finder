import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fsplDb, antennaGainDb, knifeEdgeDb, foliageDb, zoneOf, linkMargin, DEFAULTS,
} from '../src/signal.js';

const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);
// pilot at origin facing north (−z); target `d` metres away on bearing `brg` (deg cw from north)
const pilot = { x: 0, y: 1.7, z: 0, heading: 0 };
const at = (d, brg, y = 5) => ({ x: Math.sin((brg * Math.PI) / 180) * d, y, z: -Math.cos((brg * Math.PI) / 180) * d });
const clear = (k = 20) => Array.from({ length: k }, (_, i) => ({ u: (i + 1) / (k + 1), ground: 0, top: 0, tree: false }));

test('fspl at 1 km, 5.8 GHz', () => near(fsplDb(1000), 107.7, 0.2));

test('25 mW pagoda analog: green at 100 m, red at 2 km', () => {
  const s = { ...DEFAULTS };
  assert.equal(linkMargin(s, pilot, at(100, 0), clear()).zone, 0);
  assert.equal(linkMargin(s, pilot, at(2000, 0), clear()).zone, 2);
});

test('patch back is weak', () => {
  const s = { ...DEFAULTS, antenna: 'patch' };
  assert.equal(linkMargin(s, pilot, at(150, 0), clear()).zone, 0);
  assert.equal(linkMargin(s, pilot, at(150, 180), clear()).zone, 2);
});

test('patch is 3 dB down at 45 degrees', () => {
  near(antennaGainDb('patch', 0, 0) - antennaGainDb('patch', 45, 0), 3, 0.2);
  near(antennaGainDb('patch', 0, 0) - antennaGainDb('patch', -45, 0), 3, 0.2);
});

test('knife edge clear', () => {
  assert.equal(knifeEdgeDb(-2), 0);
  near(knifeEdgeDb(0), 6.0, 0.1);
  assert.ok(Number.isFinite(knifeEdgeDb(-0.7)));
});

test('near-zero distance', () => {
  const r = linkMargin({ ...DEFAULTS }, pilot, { x: 0, y: 5, z: 0 }, []);
  assert.ok(Number.isFinite(r.margin));
  assert.equal(r.zone, 0);
});

test('foliage 30 m', () => {
  const f = foliageDb(30);
  assert.ok(f > 14 && f < 18, String(f));
  assert.ok(foliageDb(10000) <= 40);
  assert.equal(foliageDb(0), 0);
});

test('a 20 m wall halfway blocks to amber or red', () => {
  const samples = clear().map((s) => (Math.abs(s.u - 0.5) < 0.03 ? { ...s, top: 20 } : s));
  assert.ok(linkMargin({ ...DEFAULTS }, pilot, at(150, 0), samples).zone >= 1);
});

test('trees weaken, not block, a short path', () => {
  const thin = clear().map((s) => (Math.abs(s.u - 0.5) < 0.03 ? { ...s, top: 10, tree: true } : s));
  const r = linkMargin({ ...DEFAULTS }, pilot, at(60, 0), thin);
  const r0 = linkMargin({ ...DEFAULTS }, pilot, at(60, 0), clear());
  assert.ok(r.margin < r0.margin);
  assert.ok(r.zone <= 1);
});

test('zones', () => {
  assert.equal(zoneOf(10), 0);
  assert.equal(zoneOf(9.9), 1);
  assert.equal(zoneOf(0), 1);
  assert.equal(zoneOf(-0.1), 2);
});
