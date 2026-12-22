import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScene, buildBridgeArrays, bridgeCells } from '../src/scene3d.js';
import { previewObjectFilter } from '../src/previewcls.js';

const deck = { k: 'deck', v: [-1000, 900, -400, 1000, 900, -400, 1000, 900, 400, -1000, 900, 400], f: [0, 2, 1, 0, 3, 2] };
const raw = (br) => ({ v: 1, size: 8000, src: 'laz', b: [], br });

test('a bridge is read, faces up, and takes the ground picture', () => {
  const s = parseScene(raw([deck])).scene;
  assert.ok(s.hasBridges);
  const a = buildBridgeArrays(s.br, { n: 40, res: 2, half: 40 });
  assert.equal(a.vertexCount, 6);
  for (let i = 0; i < 6; i++) { assert.ok(a.normal[i * 3 + 1] > 0.99); assert.ok(Math.abs(a.position[i * 3 + 1] - 9) < 1e-5); assert.ok(a.uv[i * 2] > 0.3 && a.uv[i * 2] < 0.7); }
});

test('a broken part is left out, the rest stays', () => {
  const s = parseScene(raw([{ k: 'deck', v: [0, 0, 0], f: [0, 1, 2] }, { ...deck, f: [0, 1, 9] }, { ...deck, k: 'spire' }, null, deck])).scene;
  assert.equal(s.br.length, 1);
  assert.ok(!parseScene(raw(undefined)).scene.hasBridges);
});

test('the old deck blocks go where a bridge is drawn, and only there', () => {
  const s = parseScene(raw([deck])).scene, keep = previewObjectFilter(s, 40, 2, 40), at = (x, z) => Math.floor((z + 40) / 2) * 40 + Math.floor((x + 40) / 2);
  assert.equal(keep(at(0, 0), 6, 9), false);
  assert.equal(keep(at(30, 30), 6, 9), true);
  assert.equal(bridgeCells(s, 40, 2, 40)[at(30, 30)], 0);
});
