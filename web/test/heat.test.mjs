import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HEAT_PALETTE,
  ALPHA_TO_VAL,
  decodeAlphaGrid,
  lonToMercX,
  latToMercY,
  cornersToMercRect,
  heatBounds,
  scoreToBand,
  sampleTileBands,
} from '../src/heat.js';

test('HEAT_PALETTE matches Spotter design tokens', () => {
  assert.deepEqual(HEAT_PALETTE, ['#eef6c4', '#dcf27f', '#c6f432']);
});

test('ALPHA_TO_VAL is monotonic and inverts export.py alpha ramp', () => {
  assert.equal(ALPHA_TO_VAL[0], 0);
  assert.equal(ALPHA_TO_VAL[30], 1);
  assert.equal(ALPHA_TO_VAL[220], 255);
  assert.equal(ALPHA_TO_VAL[255], 255);
  for (let a = 1; a < 256; a++) {
    assert.ok(ALPHA_TO_VAL[a] >= ALPHA_TO_VAL[a - 1], `non-monotonic at alpha=${a}`);
  }
  for (const val of [1, 32, 64, 112, 128, 188, 220, 255]) {
    const lv = (val - 1) / 254;
    const alpha = Math.round(30 + 190 * Math.pow(lv, 1.2));
    assert.ok(Math.abs(ALPHA_TO_VAL[alpha] - val) <= 2, `round-trip ${val} -> a=${alpha} -> ${ALPHA_TO_VAL[alpha]}`);
  }
});

test('decodeAlphaGrid extracts alpha into value grid', () => {
  const rgba = new Uint8ClampedArray([
    0, 0, 0, 0,
    255, 0, 0, 30,
    0, 255, 0, 125,
    0, 0, 255, 220,
  ]);
  const grid = decodeAlphaGrid(rgba, 2, 2);
  assert.equal(grid.width, 2);
  assert.equal(grid.height, 2);
  assert.equal(grid.data[0], 0);
  assert.equal(grid.data[1], 1);
  assert.ok(grid.data[2] > 100 && grid.data[2] < 180);
  assert.equal(grid.data[3], 255);
});

test('Mercator projection helpers and bounds', () => {
  assert.equal(lonToMercX(0), 0.5);
  assert.equal(latToMercY(0), 0.5);
  assert.ok(latToMercY(55) < 0.5);

  const corners = [[-2.0, 55.2], [-1.2, 55.2], [-1.2, 54.8], [-2.0, 54.8]];
  assert.deepEqual(heatBounds(corners), [-2.0, 54.8, -1.2, 55.2]);

  const rect = cornersToMercRect(corners);
  assert.ok(rect.x0 < rect.x1);
  assert.ok(rect.y0 < rect.y1);
});

test('scoreToBand thresholds', () => {
  assert.equal(scoreToBand(0), 0);
  assert.equal(scoreToBand(31.9), 0);
  assert.equal(scoreToBand(32), 1);
  assert.equal(scoreToBand(111.9), 1);
  assert.equal(scoreToBand(112), 2);
  assert.equal(scoreToBand(187.9), 2);
  assert.equal(scoreToBand(188), 3);
  assert.equal(scoreToBand(255), 3);
});

test('sampleTileBands returns empty for non-overlapping tile', () => {
  const grid = { width: 16, height: 16, data: new Uint8Array(256).fill(255) };
  const rect = cornersToMercRect([[-2.0, 55.2], [-1.2, 55.2], [-1.2, 54.8], [-2.0, 54.8]]);
  const res = sampleTileBands(grid, rect, 10, 0, 0);
  assert.equal(res.hasAny, false);
  assert.ok(res.bands.every((b) => b === 0));
});

test('sampleTileBands aggregates full-coverage bands and attenuates sparse cells', () => {
  const tz = 10;
  const tx = 507;
  const ty = 323;
  const n = Math.pow(2, tz);
  const mercToLon = (x) => x * 360 - 180;
  const mercToLat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
  const corners = [
    [mercToLon(tx / n), mercToLat(ty / n)],
    [mercToLon((tx + 1) / n), mercToLat(ty / n)],
    [mercToLon((tx + 1) / n), mercToLat((ty + 1) / n)],
    [mercToLon(tx / n), mercToLat((ty + 1) / n)],
  ];
  const rect = cornersToMercRect(corners);

  // 96x96 grid: each of the 16x16 tile cells covers a 6x6 block (36 pixels)
  const w = 96;
  const data = new Uint8Array(w * w);
  const fillCell = (cellR, cellC, val, count = 36) => {
    let left = count;
    for (let dy = 0; dy < 6 && left > 0; dy++) {
      for (let dx = 0; dx < 6 && left > 0; dx++) {
        data[(cellR * 6 + dy) * w + (cellC * 6 + dx)] = val;
        left--;
      }
    }
  };

  fillCell(0, 0, 240, 36); // full coverage, high -> band 3
  fillCell(0, 1, 150, 36); // full coverage, mid  -> band 2
  fillCell(0, 2, 70, 36);  // full coverage, low  -> band 1
  fillCell(1, 0, 240, 1);  // 1 of 36 px -> 240 * sqrt(1/36) = 40 -> band 1 (not band 3)

  const res = sampleTileBands({ width: w, height: w, data }, rect, tz, tx, ty);
  assert.equal(res.hasAny, true);
  assert.equal(res.bands[0], 3);
  assert.equal(res.bands[1], 2);
  assert.equal(res.bands[2], 1);
  assert.equal(res.bands[16], 1);
  assert.equal(res.bands[17], 0);
});

test('sampleTileBands supports high-zoom single-pixel lookup', () => {
  const tz = 16;
  const tx = 32480;
  const ty = 20700;
  const n = Math.pow(2, tz);
  const mercToLon = (x) => x * 360 - 180;
  const mercToLat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
  const corners = [
    [mercToLon(tx / n), mercToLat(ty / n)],
    [mercToLon((tx + 1) / n), mercToLat(ty / n)],
    [mercToLon((tx + 1) / n), mercToLat((ty + 1) / n)],
    [mercToLon(tx / n), mercToLat((ty + 1) / n)],
  ];
  const rect = cornersToMercRect(corners);

  // Coarse 4x4 grid stretched across the whole tile -> multiple tile cells map to each source pixel
  const data = new Uint8Array(16);
  data[0] = 220;
  const res = sampleTileBands({ width: 4, height: 4, data }, rect, tz, tx, ty);
  assert.equal(res.hasAny, true);
  assert.equal(res.bands[0], 3);
  assert.equal(res.bands[16 * 8 + 8], 0);
});
