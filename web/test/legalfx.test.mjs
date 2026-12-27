import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMasks, codesFromRgba, drawLegalTile, sample, TILE } from '../src/legaldraw.js';
import { jobQueue } from '../src/jobqueue.js';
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

test('codesFromRgba: alpha 90 slate = A3, alpha 110 red = prohibited, clear = 0', () => {
  assert.deepEqual([...codesFromRgba(Uint8ClampedArray.from([51, 65, 85, 90, 194, 31, 78, 110, 51, 65, 85, 0]), 3)], [1, 2, 0]);
});

test('a tile wholly inside a zone is plain hatch, with no outline', () => {
  const solid = buildMasks(new Uint8Array(W * H).fill(1), W, H);
  const rect = { x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6 };
  const out = new Uint8ClampedArray(TILE * TILE * 4);
  assert.equal(drawLegalTile(solid, rect, 6, 32, 32, out), true);
  const alphas = new Set();
  for (let i = 3; i < out.length; i += 4) alphas.add(out[i]);
  assert.ok(Math.max(...alphas) <= Math.round(0.24 * 255) + 1 && Math.min(...alphas) > 0, [...alphas].join());
});

test('jobQueue keeps to its limit and drops jobs aborted while waiting', async () => {
  let now = 0, peak = 0;
  const ran = [], gone = { aborted: false };
  const add = jobQueue(2, async (j) => { ran.push(j); peak = Math.max(peak, ++now); await new Promise((r) => setTimeout(r, 5)); now--; return j; });
  const all = [add(1), add(2), add(3, gone), add(4)];
  gone.aborted = true;
  assert.deepEqual(await Promise.all(all), [1, 2, null, 4]);
  assert.deepEqual(ran, [1, 2, 4]);
  assert.equal(peak, 2);
});
