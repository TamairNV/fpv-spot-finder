import test from 'node:test';
import assert from 'node:assert/strict';
import { bushColour, bushGeometry, lightBush } from '../src/sim/bushes.js';

test('a bush fills its unit space, sits on the ground and has a middle that never thins out', () => {
  const g = bushGeometry(), { position: p, aLean: l, aRank: r, normal: n, uv } = g.attributes;
  let wide = 0, top = 0, low = 1, core = 0;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i) - l.getX(i), y = p.getY(i) - l.getY(i), z = p.getZ(i) - l.getZ(i);
    wide = Math.max(wide, Math.hypot(x, z)); top = Math.max(top, y); low = Math.min(low, y);
    if (!l.getX(i) && !l.getY(i) && !l.getZ(i)) { core++; assert.equal(r.getX(i), 0); assert.ok(Math.hypot(uv.getX(i) - 0.75, uv.getY(i) - 0.25) < 0.11, 'on the solid bit of the picture'); }
    else { assert.ok(r.getX(i) > 0 && r.getX(i) < 1); assert.ok(uv.getX(i) >= 0.5 && uv.getY(i) <= 0.5, 'its own quarter'); }
    assert.ok([n.getX(i), n.getY(i), n.getZ(i), p.getX(i), p.getY(i), p.getZ(i)].every(Number.isFinite));
  }
  assert.ok(core > 100); assert.ok(wide > 0.8 && wide < 1.45, `${wide}`); assert.ok(top > 0.85 && top < 1.4, `${top}`); assert.ok(low >= 0 && low < 0.1, `${low}`);
  assert.deepEqual([...bushGeometry().attributes.position.array.slice(0, 60)], [...p.array.slice(0, 60)], 'the same bush every time');
});

test('bush colours are greens, whatever the place and dice', () => {
  for (let i = 0; i < 400; i++) { const c = bushColour(i * 13.7 - 2000, i * 7.1, (i * 0.37) % 1, (i * 0.61) % 1); assert.ok(c.g > c.b && c.g >= c.r * 0.85 && c.g < 0.5, c.getHexString()); }
});

test('the light bush is a third of the triangles, as wide and as high', () => {
  const box = (g) => { g.computeBoundingBox(); return g.boundingBox; }, a = bushGeometry(), b = lightBush();
  assert.ok(b.index.count < a.index.count * 0.4, `${b.index.count / 3} of ${a.index.count / 3}`);
  for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(box(a).max[k] - box(b).max[k]) < 0.25, k);
});
