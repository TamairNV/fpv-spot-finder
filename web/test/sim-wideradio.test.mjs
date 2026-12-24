import test from 'node:test';
import assert from 'node:assert/strict';
import { radioCells, WideRadio } from '../src/sim/wideradio.js';
import { meanLink } from '../src/sim/link.js';

const flat = { n: 160, res: 2, g: new Float32Array(25600), h: new Float32Array(25600), cls: new Uint8Array(25600) };
const world = { groundAt: () => 0 };
const slab = (x0, x1, z0, z1, y) => ({ position: new Float32Array([x0, y, z0, x1, y, z0, x1, y, z1, x0, y, z1]), index: new Uint32Array([0, 1, 2, 0, 2, 3]) });
const cells = (roofs, trees = []) => radioCells({ roofs, trees: new Float32Array(trees), size: 320, heightAt: () => 0 });

test('a building outside the spot cuts the link behind it, not above it', () => {
  const r = new WideRadio(flat, 159, world);
  r.add(320, 0, 320, cells(slab(-60, -20, -80, 80, 25)));
  const pilot = { x: 0, y: 1.6, z: 0 };
  assert.ok(r.loss(pilot, { x: 380, y: 5, z: 0 }).solid > 15);
  assert.ok(r.loss(pilot, { x: 380, y: 120, z: 0 }).solid < 1);
  assert.equal(r.loss(pilot, { x: 100, y: 5, z: 0 }).trees, 0);
});

test('trees outside weaken it gently and only at their height', () => {
  const r = new WideRadio(flat, 159, world), T = [];
  for (let x = -100; x < 0; x += 8) for (let z = -40; z <= 40; z += 8) T.push(x, 0, z, 16, 5, 4, 0);
  r.add(320, 0, 320, cells({}, T));
  const pilot = { x: 0, y: 1.6, z: 0 }, low = r.loss(pilot, { x: 400, y: 9, z: 0 }), high = r.loss(pilot, { x: 400, y: 150, z: 0 });
  assert.ok(low.trees > 5, `${low.trees}`);
  assert.ok(high.trees < low.trees / 2);
});

test('no jump at the spot edge, and the link takes it as a grid', () => {
  const r = new WideRadio(flat, 159, world), pilot = { x: 0, y: 1.6, z: 0 };
  r.add(320, 0, 320, cells(slab(-155, -150, -80, 80, 12)));
  const a = r.loss(pilot, { x: 158.9, y: 4, z: 0 }), b = r.loss(pilot, { x: 159.3, y: 4, z: 0 });
  assert.ok(Math.abs(a.solid - b.solid) < 1.5, `${a.solid} ${b.solid}`);
  assert.equal(r.grid.small.length, r.grid.n ** 2);
  assert.equal(typeof meanLink, 'function');
});

test('the ray reaches a distant square in either direction and forgets it on eviction', () => {
  const r = new WideRadio(flat, 159, { ...world, drop: -80 });
  const pilot = { x: 0, y: 4, z: 0 };
  for (const x of [-1920, 1920]) {
    const at = { x, y: 5, z: 0 }, clear = r.loss(pilot, at).solid;
    const tile = cells(slab(-100, 100, -40, 40, 25));
    tile.g.fill(80);
    r.add(x, 0, 320, tile);
    assert.ok(r.loss(pilot, at).solid > clear + 10);
    assert.ok(r.loss(pilot, { ...at, y: 100 }).solid < 1);
    r.remove(x, 0);
    assert.equal(r.loss(pilot, at).solid, clear);
  }
});
