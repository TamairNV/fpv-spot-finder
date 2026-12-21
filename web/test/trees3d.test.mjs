import test from 'node:test';
import assert from 'node:assert/strict';
import { crownGeometry, trunkGeometry, shapeOf, SHAPES } from '../src/trees3d.js';

test('every crown fills the measured size', () => {
  for (let s = 0; s < SHAPES.length; s++) {
    for (const cards of [26, 46]) {
      const g = crownGeometry(s, { cards }), p = g.attributes.position;
      let r = 0, lo = 9, hi = -9;
      for (let i = 0; i < p.count; i++) { r = Math.max(r, Math.hypot(p.getX(i), p.getZ(i))); lo = Math.min(lo, p.getY(i)); hi = Math.max(hi, p.getY(i)); }
      // only the clear corners of the leaf cards may pass the measured edge
      assert.ok(r > 0.9 && r < 1.25 && lo > -0.16 && lo < 0.05 && hi > 0.95 && hi < 1.16, `${SHAPES[s]} ${r} ${lo} ${hi}`);
      assert.ok(g.index.count / 3 < 320, 'cheap enough for 1500 of them');
      for (const a of ['position', 'normal', 'uv', 'color']) assert.ok(g.attributes[a].array.every(Number.isFinite), a);
      assert.ok(Math.max(...g.index.array) < p.count);
    }
  }
});

test('the same tree looks the same twice', () => {
  assert.deepEqual(crownGeometry(1).attributes.position.array, crownGeometry(1).attributes.position.array);
});

test('conifers only when the data says so; narrow broadleaves are tall ones', () => {
  assert.equal(SHAPES[shapeOf({ h: 20, r: 2, c: 3 }, 1, 0.2)], 'conifer');
  assert.equal(SHAPES[shapeOf({ h: 20, r: 2, c: 3 }, undefined, 0.2)], 'tall');
  assert.notEqual(SHAPES[shapeOf({ h: 12, r: 5, c: 4 }, 0, 0.9)], 'conifer');
});

test('the core faces outwards', () => {
  for (let s = 0; s < SHAPES.length; s++) {
    const g = crownGeometry(s, { cards: 0 }), p = g.attributes.position, ix = g.index.array;
    let v = 0;
    for (let i = 0; i < ix.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => [p.getX(ix[i + k]), p.getY(ix[i + k]), p.getZ(ix[i + k])]);
      v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    assert.ok(v > 0, `${SHAPES[s]} volume ${v}`);
  }
});

test('trunk is finite and starts at the ground', () => {
  const p = trunkGeometry().attributes.position;
  assert.ok(p.array.every(Number.isFinite));
  assert.ok(Math.abs(Math.min(...[...Array(p.count).keys()].map((i) => p.getY(i)))) < 0.05);
});
