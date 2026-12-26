import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScene, buildWallArrays } from '../src/scene3d.js';

const house = (o) => ({ v: 1, size: 32000, b: [{ t: 'flat', k: 'office', m: 'brick', base: 0, eave: 600, ridge: 600, v: [-500, 600, -500, 500, 600, -500, 500, 600, 500, -500, 600, 500], f: [0, 2, 1, 0, 3, 2], w: [[-500, -500, 600, -500, 500, 600, 500, 500, 600, 500, -500, 600]], o }] });
const walls = (o) => { const s = parseScene(house(o)).scene; return buildWallArrays(s.b, () => 0, { n: 160, res: 2, half: 160 }); };

test('everything on a roof faces outwards, belongs to its building and keeps its own colour', () => {
  const plain = walls(undefined), a = walls([[0, 100, 50, 30, 150, 80, 500, 800], [2, -200, 0, 0, 300, 200, 500, 780, 90, 610]]);
  assert.ok(a.vertexCount > plain.vertexCount + 100);
  assert.equal(a.wallMeta[0].endVert, plain.vertexCount); assert.equal(a.triRanges[1] * 3, a.vertexCount);
  assert.ok(a.bBoxes[0][4] > 7.9 && a.bBoxes[0][4] < 8.3, String(a.bBoxes[0][4]));
  const P = a.position, N = a.normal;
  for (let q = plain.vertexCount; q < a.vertexCount; q += 3) {
    const v = (k) => [0, 1, 2].map((o) => P[(q + k) * 3 + o]), [p0, p1, p2] = [v(0), v(1), v(2)], e = p1.map((s, i) => s - p0[i]), f = p2.map((s, i) => s - p0[i]);
    const n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], d = n[0] * N[q * 3] + n[1] * N[q * 3 + 1] + n[2] * N[q * 3 + 2];
    assert.ok(d > 1e-6, `triangle ${q} winds the wrong way`);
  }
  // the first stack side looks away from the stack's middle
  const q = plain.vertexCount * 3; assert.ok((P[q] - 1) * N[q] + (P[q + 2] - 0.5) * N[q + 2] > 0);
});

test('nonsense is left out', () => { assert.equal(walls([[0, 1, 2], 'x', [0, 0, 0, 0, 100, 50, 900, 800]]).vertexCount, walls(undefined).vertexCount); });
