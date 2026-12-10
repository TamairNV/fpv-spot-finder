import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMasks, drawLegalTile, sample, TILE } from '../src/legalfx.js';
import { cornersToMercRect } from '../src/heat.js';

const W = 60, H = 60;
const codes = new Uint8Array(W * H);
for (let y = 20; y < 40; y++) for (let x = 20; x < 40; x++) codes[y * W + x] = 1;
const masks = buildMasks(codes, W, H);

test('masks are soft at the edge, solid inside, empty outside', () => {
  assert.ok(sample(masks.a, W, H, 30, 30) > 0.99);
  assert.ok(sample(masks.a, W, H, 5, 5) < 0.01);
  const edge = sample(masks.a, W, H, 20, 30);
  assert.ok(edge > 0.2 && edge < 0.8, `edge ${edge}`);
  assert.equal(masks.r, null, 'no prohibited code -> no red mask');
});

test('a tile over the zone draws an outline and a see-through interior', () => {
  const rect = cornersToMercRect([[-1.62, 55.0], [-1.60, 55.0], [-1.60, 54.99], [-1.62, 54.99]]);
  const z = 15, n = 2 ** z;
  const cx = (rect.x0 + rect.x1) / 2, cy = (rect.y0 + rect.y1) / 2;
  const out = new Uint8ClampedArray(TILE * TILE * 4);
  assert.equal(drawLegalTile(masks, rect, z, Math.floor(cx * n), Math.floor(cy * n), out), true);
  let maxA = 0, inner = 0;
  for (let i = 3; i < out.length; i += 4) { maxA = Math.max(maxA, out[i]); if (out[i] > 0 && out[i] < 120) inner++; }
  assert.ok(maxA > 200, 'outline is near opaque');
  assert.ok(inner > 1000, 'interior is mostly see-through');
  assert.equal(drawLegalTile(masks, rect, z, 0, 0, out), false, 'tile far away draws nothing');
});
