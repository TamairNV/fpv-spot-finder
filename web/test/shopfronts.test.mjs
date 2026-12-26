import test from 'node:test';
import assert from 'node:assert/strict';
import { NAMES, drawShop, forecourts, shopping, shopsAlong, squares, SHOP_H } from '../src/shopfronts.js';
import { buildRingFacadeSpans, buildWallArrays, WIN_MODE } from '../src/scene3d.js';

const block = (x, z, o = {}) => ({ m: 'concrete', k: 'retail', t: 'flat', base: 0, eave: 12, ridge: 12, v: [x, 12, z], f: [], w: [[x, z + 10, 12, x + 20, z + 10, 12, x + 20, z, 12, x, z, 12]], ...o });
const south = (x, z) => z > 16 && z < 22, at = (o) => ({ street: south, busy: false, ground: () => 0, top: () => 12, seed: 5, ...o });
const build = (list, o = {}) => buildWallArrays(list, o.ground || (() => 0), { n: 160, res: 2, half: 160, street: o.street || south });
const shops = (w) => { let n = 0; for (let q = 0; q < w.aWallStyle.length / 4; q++) if (w.aWallStyle[q * 4] === WIN_MODE.SHOP) n++; return n / 12; };

test('shops face the street, side by side along the whole wall', () => {
  const s = shopsAlong(block(0, 0), buildRingFacadeSpans(block(0, 0).w[0]), at());
  assert.equal(s.length, 3); assert.ok(s.every((o) => o.e.dx > 0.99));
  assert.equal(s[0].from, 0); assert.ok(Math.abs(s[2].to - 20) < 1e-9); assert.equal(s[0].to, s[1].from);
  assert.equal(shops(build([block(0, 0)])), 3);
});

test('none on a house, without a road, on a low wall or a steep one', () => {
  const edges = buildRingFacadeSpans(block(0, 0).w[0]), b = block(0, 0);
  assert.equal(shopsAlong(block(0, 0, { k: 'house' }), edges, at({ busy: true })).length, 0);
  assert.equal(shopsAlong(b, edges, at({ street: null })).length, 0); assert.equal(shopsAlong(b, edges, at({ street: () => false })).length, 0);
  assert.equal(shopsAlong(b, edges, at({ top: () => 3.2 })).length, 0);
  assert.equal(shopsAlong(b, edges, at({ ground: (x) => x * 0.3 })).length, 0);
});

test('on a gentle slope each has its own floor, never below the ground', () => {
  const s = shopsAlong(block(0, 0), buildRingFacadeSpans(block(0, 0).w[0]), at({ ground: (x) => x * 0.08 }));
  assert.equal(s.length, 3); assert.ok(s[2].y > s[1].y && s[1].y > s[0].y);
  for (const o of s) { assert.ok(o.y >= Math.max(o.from, o.to - 0.2) * 0.08 - 0.02); assert.ok(o.low < o.from * 0.08); }
});

test('an unnamed building has shops in a shopping street only', () => {
  const many = Array.from({ length: 9 }, (_, k) => block(k * 9 - 30, 40)), plain = block(0, 0, { k: '' });
  assert.ok(shopping(many)(0, 30)); assert.ok(!shopping(many)(0, 300)); assert.ok(!shopping([])(0, 0));
  assert.equal(shops(build([plain])), 0);
  const edges = buildRingFacadeSpans(plain.w[0]), hit = Array.from({ length: 97 }, (_, k) => shopsAlong(plain, edges, at({ busy: true, seed: k + 1 })).length > 0).filter(Boolean).length;
  assert.ok(hit > 75 && hit < 95, String(hit));
});

test('every face of a shop, awning too, winds the way its normal says', () => {
  for (const awning of [false, true]) {
    const s = { ...shopsAlong(block(0, 0), buildRingFacadeSpans(block(0, 0).w[0]), at())[1], awning }; let n = 0;
    drawShop(s, ([a, b, c, d], m, col) => {
      for (const [p, q, r] of [[a, b, c], [a, c, d]]) { const u = q.map((v, i) => v - p[i]), v = r.map((w, i) => w - p[i]), x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; assert.ok(x[0] * m[0] + x[1] * m[1] + x[2] * m[2] > 1e-6); }
      assert.ok(col.every((v) => v >= 0 && v <= 1)); assert.ok(Math.max(a[1], b[1], c[1], d[1]) <= s.y + SHOP_H + 1e-9); n++;
    });
    assert.equal(n, awning ? 12 : 8);
  }
});

test('the ground before them is paved as far as the road', () => {
  const p = forecourts([block(0, 0)], south); assert.ok(p.length >= 2);
  assert.ok(p.every((q) => q.length === 8 && q.every(Number.isFinite))); assert.ok(p.some((q) => Math.max(q[1], q[3], q[5], q[7]) > 15.9));
  assert.deepEqual(forecourts([block(0, 0)], null), []); assert.deepEqual(forecourts([block(0, 0, { k: 'house' })], south), []);
});

test('thirty-two names, each once', () => { assert.equal(NAMES.length, 32); assert.equal(new Set(NAMES).size, 32); });

test('a town square is paved, its lawn is not', () => {
  const grey = [0.4, 0.4, 0.4], green = [0.2, 0.4, 0.15], busy = (x) => x > 0, all = squares(busy, () => grey, 160), some = squares(busy, (x, z) => (x > 50 && x < 100 && z > 0 && z < 20 ? green : grey), 160);
  const area = (l) => l.reduce((o, p) => o + (p[2] - p[0]) * 5, 0); assert.equal(all.length, 64); assert.ok(Math.abs(area(all) - 160 * 320) < 60);
  assert.ok(Math.abs(area(all) - area(some) - 50 * 20) < 30); assert.deepEqual(squares(() => false, () => grey, 160), []);
});
