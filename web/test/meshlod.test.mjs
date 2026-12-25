import test from 'node:test';
import assert from 'node:assert/strict';
import { LEVELS, coarser, levelAt, partSizes, sorted } from '../src/sim/meshlod.js';

const quad = (a, b, c, d) => [...a, ...b, ...c, ...a, ...c, ...d];
const box = (x, y, z, w, h, d) => { const p = (i, j, k) => [x + i * w, y + j * h, z + k * d]; return [quad(p(0, 0, 0), p(1, 0, 0), p(1, 1, 0), p(0, 1, 0)), quad(p(1, 0, 1), p(0, 0, 1), p(0, 1, 1), p(1, 1, 1)), quad(p(0, 0, 1), p(0, 0, 0), p(0, 1, 0), p(0, 1, 1)), quad(p(1, 0, 0), p(1, 0, 1), p(1, 1, 1), p(1, 1, 0))].flat(); };

test('small parts go with distance, big ones and round walls of narrow strips never', () => {
  const drum = []; for (let k = 0; k < 40; k++) { const a = (k / 40) * 6.2832, b = ((k + 1) % 40 / 40) * 6.2832, P = (t, y) => [50 + 3 * Math.cos(t), y, 3 * Math.sin(t)]; drum.push(...quad(P(a, 0), P(b, 0), P(b, 12), P(a, 12))); }
  const pot = box(0, 9, 0, 0.2, 0.32, 0.2), house = box(0, 0, 0, 8, 5, 7), pos = Float32Array.from([...pot, ...drum, ...house]), size = partSizes(pos);
  assert.ok(size[0] < 0.3 && size[8] > 2 && size[size.length - 1] > 4, [size[0], size[8], size.at(-1)].join());
  const uv = new Float32Array((pos.length / 3) * 2), m = sorted({ position: pos, uv }, { position: 3, uv: 2 });
  assert.deepEqual(m.steps[0], [0, pos.length / 3]);
  assert.equal(m.steps.at(-1)[1], pos.length / 3 - pot.length / 3);
  for (let k = 1; k < LEVELS.length; k++) assert.ok(m.steps[k][1] <= m.steps[k - 1][1]);
  // each corner once, and the same triangles as before
  assert.equal(m.vertexCount, 8 + 80 + 8);
  const tri = (at) => { const out = []; for (let t = 0; t < pos.length / 9; t++) out.push(Array.from({ length: 9 }, (_, i) => at(t, i).toFixed(3)).join()); return out.sort(); };
  assert.deepEqual(tri((t, i) => m.position[m.index[t * 3 + ((i / 3) | 0)] * 3 + (i % 3)]), tri((t, i) => pos[t * 9 + i]));
});

test('corners that differ in anything stay apart, and nothing at all is fine', () => {
  const pos = Float32Array.from(quad([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0])), a = new Float32Array(6); a[3] = 1;
  assert.equal(sorted({ position: pos, a }, { position: 3, a: 1 }).vertexCount, 5);
  const none = sorted({ position: new Float32Array(0) }, { position: 3 }); assert.equal(none.index.length, 0); assert.deepEqual(none.steps.at(-1), [0, 0]);
});

test('coarser ground: covers the square once, faces up, and stays within its limit', () => {
  const gn = 33, g = new Float32Array(gn * gn); for (let i = 0; i < gn; i++) for (let j = 0; j < gn; j++) g[i * gn + j] = j < 16 ? 0 : 3 * Math.sin(j / 3) * Math.cos(i / 4);
  const errs = [0, 0.3, 1], got = coarser(g, gn, errs);
  got.forEach((t, k) => {
    let area = 0; const seen = new Float32Array(gn * gn).fill(-1);
    for (let q = 0; q < t.length; q += 3) {
      const [a, b, c] = [t[q], t[q + 1], t[q + 2]].map((v) => [v % gn, (v / gn) | 0, g[v]]), n = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]); area += n / 2;          // z is down the picture: up is this way round
      assert.ok(n > 0);
      for (let i = Math.min(a[1], b[1], c[1]); i <= Math.max(a[1], b[1], c[1]); i++) for (let j = Math.min(a[0], b[0], c[0]); j <= Math.max(a[0], b[0], c[0]); j++) {
        const u = ((j - a[0]) * (c[1] - a[1]) - (i - a[1]) * (c[0] - a[0])) / -n, v = ((b[0] - a[0]) * (i - a[1]) - (b[1] - a[1]) * (j - a[0])) / -n; if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
        const e = Math.abs(a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]) - g[i * gn + j]); seen[i * gn + j] = Math.max(seen[i * gn + j], e);
      }
    }
    assert.equal(area, 32 * 32); assert.ok(seen.every((e) => e >= 0));
    assert.ok(Math.max(...seen) <= errs[k] * 3 + 1e-4, `${errs[k]}: ${Math.max(...seen)}`);
  });
  assert.ok(got[0].length > 2 * got[1].length && got[1].length > got[2].length);
  assert.equal(coarser(new Float32Array(100), 10, [1]), null);
});

test('levels: everything close to, one further on a slow machine', () => { assert.equal(levelAt(0), 0); assert.equal(levelAt(89, 1), 0); assert.equal(levelAt(300), 2); assert.equal(levelAt(300, 1), 3); assert.equal(levelAt(5000, 1), LEVELS.length - 1); });
