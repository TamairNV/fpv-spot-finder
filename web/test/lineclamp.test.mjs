import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampLinePoints, sampleCurveAtStep } from '../src/lineclamp.js';

const straightLine = (lenM, y = 2) =>
  Array.from({ length: lenM + 1 }, (_, i) => ({ x: i, y, z: 0 }));

test('sampleCurveAtStep samples roughly every 1 m including endpoints', () => {
  const pts = sampleCurveAtStep((u) => ({ x: u * 25, y: 3, z: -u * 10 }), 26.9, 1);
  assert.equal(pts.length, 28);
  assert.deepEqual(pts[0], { x: 0, y: 3, z: -0 });
  assert.deepEqual(pts.at(-1), { x: 25, y: 3, z: -10 });
});

test('lifts points dipping into terrain to at least ground + 1.5 m', () => {
  // Hill rises to 10 m in the middle while line stays at y = 5
  const groundAt = (x) => (x >= 15 && x <= 25 ? 10 : 0);
  const pts = straightLine(40, 5);
  const clamped = clampLinePoints(pts, { groundAt, topAt: (x) => groundAt(x) });

  for (const p of clamped) {
    assert.ok(p.y >= groundAt(p.x) + 1.5 - 1e-9, `point at x=${p.x} dipped below ground+1.5 (${p.y})`);
  }
  // Open flat ground with no obstacle stays at 5 m (not lifted when already above ground+1.5)
  assert.ok(Math.abs(clamped[0].y - 5) < 0.05);
  assert.ok(clamped[20].y >= 11.5 - 1e-9);
});

test('does not confuse bare ground returned by topAt with an obstacle', () => {
  const groundAt = () => 10;
  const topAt = () => 10; // matches preview3d.js when h < 0.75
  const pts = straightLine(20, 11.6); // already above ground+1.5 (11.5), below ground+2 (12.0)
  const clamped = clampLinePoints(pts, { groundAt, topAt });
  for (const p of clamped) {
    assert.equal(p.y, 11.6);
  }
});

test('lifts points over obstacles to at least obstacle top + 2 m', () => {
  const groundAt = () => 0;
  const topAt = (x) => (x >= 18 && x <= 22 ? 8 : 0);
  const pts = straightLine(40, 3);
  const clamped = clampLinePoints(pts, { groundAt, topAt });

  for (const p of clamped) {
    const top = topAt(p.x);
    if (top > 0) assert.ok(p.y >= top + 2 - 1e-9, `obstacle clearance failed at x=${p.x}: y=${p.y}`);
  }
  assert.ok(clamped[20].y >= 10 - 1e-9);
});

test('exempts obstacle clearance within 3 m of a flown-through gate while keeping ground + 1.5 m', () => {
  const groundAt = () => 0;
  // Flanking trees bleed into LiDAR cells right around x = 20
  const topAt = (x) => (x >= 18 && x <= 22 ? 12 : 0);
  const pts = straightLine(40, 3);
  const gates = [{ centre: { x: 20, y: 3, z: 0 } }];
  const clamped = clampLinePoints(pts, { groundAt, topAt, gates });

  // All points from x=18..22 are within 3 m of x=20, so none should be lifted over the 12 m trees
  assert.equal(clamped[20].y, 3);
  assert.equal(clamped[18].y, 3);
  assert.equal(clamped[22].y, 3);

  // If the gate path itself dips below ground + 1.5 m, ground clearance still applies
  const lowPts = straightLine(40, 0.5);
  const lowClamped = clampLinePoints(lowPts, {
    groundAt,
    topAt,
    gates: [{ x: 20, y: 0.5, z: 0 }],
  });
  assert.ok(lowClamped[20].y >= 1.5 - 1e-9);
  assert.ok(lowClamped[20].y < 2.0);
});

test('smooths lifts so there are no sharp vertical steps', () => {
  const groundAt = () => 0;
  const topAt = (x) => (x >= 20 && x <= 22 ? 10 : 0);
  const pts = straightLine(45, 2); // raw jump would be 10 m in 1 m
  const clamped = clampLinePoints(pts, { groundAt, topAt });

  let maxStep = 0;
  for (let i = 1; i < clamped.length; i++) {
    maxStep = Math.max(maxStep, Math.abs(clamped[i].y - clamped[i - 1].y));
  }
  // Raw cliff is 10 m; smoothed ramp must be dramatically gentler and ramp up before x = 20
  assert.ok(maxStep < 2.0, `expected smooth ramp, got maxStep=${maxStep}`);
  assert.ok(clamped[17].y > 2.5 && clamped[17].y < clamped[20].y, 'ramps up before obstacle');
  assert.ok(clamped[25].y > 2.5 && clamped[25].y < clamped[22].y, 'ramps down after obstacle');
  // Peak obstacle clearance is still strictly preserved
  assert.ok(clamped[20].y >= 12 - 1e-9);
  assert.ok(clamped[22].y >= 12 - 1e-9);
});

test('passes point y to topAt so flying under a viaduct arch is not lifted over the deck', () => {
  const groundAt = () => 0;
  // Deck is at height 15 with thickness 2.5 -> flying below 12.5 sees ground (0)
  const topAt = (x, _z, y) => (x >= 18 && x <= 22 ? (y < 12.5 ? 0 : 15) : 0);
  const pts = straightLine(40, 5);
  const clamped = clampLinePoints(pts, { groundAt, topAt });
  assert.equal(clamped[20].y, 5);
});

test('a 12 m tree 4 m past a gate does not lift the path out of the gate', () => {
  const groundAt = () => 0;
  // Gate at x = 20 (y = 3); tall 12 m tree sits 4 m past the gate at x = 24..26
  const topAt = (x) => (x >= 24 && x <= 26 ? 12 : 0);
  const pts = straightLine(45, 3);
  const gates = [{ centre: { x: 20, y: 3, z: 0 } }];
  const clamped = clampLinePoints(pts, { groundAt, topAt, gates });

  // Path must still pass straight through the hoop (lift 0 at gate samples)
  assert.equal(clamped[20].y, 3);
  assert.equal(clamped[19].y, 3);
  assert.equal(clamped[21].y, 3);
  // Tree 4 m past the gate is still cleared by >= 2 m
  assert.ok(clamped[24].y >= 14 - 1e-9, `expected >= 14 over tree, got ${clamped[24].y}`);
  assert.ok(clamped[26].y >= 14 - 1e-9, `expected >= 14 over tree, got ${clamped[26].y}`);
});

test('deck arch never places any sample inside the DECK slab even with nearby obstacles or low clearance', () => {
  // Case A: arch from x=18..22 (deck slab [12.5, 15.0]), tall 15 m tree right past the arch at x=24..26
  const groundA = () => 0;
  const topA = (x, _z, y) => {
    if (x >= 18 && x <= 22) return y < 12.5 ? 0 : 15;
    if (x >= 24 && x <= 26) return 15;
    return 0;
  };
  const clampedA = clampLinePoints(straightLine(45, 5), { groundAt: groundA, topAt: topA });
  for (let x = 18; x <= 22; x++) {
    const y = clampedA[x].y;
    assert.ok(y <= 11.0 + 1e-6, `under-arch sample at x=${x} got pushed near/into deck slab: y=${y}`);
    assert.ok(!(y >= 12.5 && y < 17.0), `sample at x=${x} landed inside deck slab: y=${y}`);
  }
  assert.ok(clampedA[24].y >= 17 - 1e-9, `tree past arch must still be cleared: ${clampedA[24].y}`);

  // Case B: ground rises under deck (deck slab [12.5, 15.0], ground = 11.5) so ground+1.5=13 would enter slab -> must go above deck top + 2 m
  const groundB = (x) => (x >= 18 && x <= 22 ? 11.5 : 0);
  const topB = (x, _z, y) => (x >= 18 && x <= 22 ? (y < 12.5 ? 11.5 : 15) : 0);
  const clampedB = clampLinePoints(straightLine(40, 5), { groundAt: groundB, topAt: topB });
  for (let x = 18; x <= 22; x++) {
    const y = clampedB[x].y;
    assert.ok(y >= 17 - 1e-9, `low-arch sample at x=${x} must climb over deck top+2 (>=17), got y=${y}`);
  }
});
