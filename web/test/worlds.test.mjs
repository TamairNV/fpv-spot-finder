import test from 'node:test';
import assert from 'node:assert/strict';
import { Worlds, hill } from '../src/sim/worlds.js';

const unit = (i) => Array.from({ length: 10 }, (_, k) => Number(k === i));
const index = (tiles, lon = 0, v = '123') => ({
  tiles, gn: 65, size: 320, sea: { x0: 0, y0: 0, w: 3, h: 1, v },
  bng: { o: [0, 0, lon, 50], e: unit(4), n: unit(1), lon: unit(4), lat: unit(1) },
});
const region = (key) => ({ key, bbox: [0, 0, 960, 320], rev: 7 });
function world() {
  const a = new Worlds({ ...index(['0_0']), rev: 'first' }, 'https://example.org/app/data/home/world/');
  a.home = [160, 160];
  return a;
}

test('home squares can start before the list, and survive a missing or broken list', () => {
  for (const data of [null, {}, { v: 2, regions: [region('east')] }, { v: 1, regions: [region('../east')] }]) {
    const a = world();
    assert.equal(a.near(0, 0, 200).length, 1);
    a.list(data);
    assert.deepEqual(a.discover(0, 0, 1000), []);
    assert.equal(a.waiting(0, 0, 1000), false);
    assert.equal(a.source('0_0').rev, '?v=first');
  }
});

test('distance to the nearest corner, north up, one attempt even on failure', () => {
  const a = world(), r = { ...region('north'), bbox: [460, 560, 780, 880] };
  a.list({ v: 1, regions: [region('home'), r, r] });
  assert.deepEqual(a.discover(0, 0, 499), []);
  const [north] = a.discover(0, 0, 500);
  assert.ok(a.waiting(300, -400, 0));
  assert.deepEqual(a.discover(300, -400, 1000), []);
  assert.equal(a.install(north, null), false);
  assert.equal(a.waiting(300, -400, 0), false);
  assert.deepEqual(a.discover(300, -400, 1000), []);
});

test('home then list order despite reversed replies, shared origin but separate fits and revisions', () => {
  const a = world();
  a.list({ v: 1, regions: ['north', 'south', 'home'].map(region) });
  const [n, s] = a.discover(0, 0, 640);
  a.install(s, index(['0_0', '1_0', '2_0'], 2, '999'));
  assert.deepEqual(a.near(0, 0, 640).map((t) => t.key), ['0_0']);
  a.install(n, { ...index(['0_0', '1_0'], 1, '555'), rev: 'a b' });
  assert.deepEqual(a.near(0, 0, 640).map((t) => a.source(t.key).rev), ['?v=first', '?v=a%20b', '?v=7']);
  assert.equal(a.source('1_0').url, 'https://example.org/app/data/north/world/');
  assert.deepEqual([0, 1, 2, 3].map((x) => a.seaAt(x, 0)), [1, 5, 9, 0]);
  assert.deepEqual(n.atlas.middle(1, 0), { x: 320, z: 0 });
  assert.ok(Math.abs(n.atlas.picture(320, 0, 320).box[0] - a.picture(320, 0, 320).box[0] - 1 / 360) < 1e-12);
});

test('hills blend at both edges, decode each minimum and recognise flat sea', () => {
  const map = (x0, min) => ({ f: { x0, y1: 2000, step: 2000, w: 2, h: 2, min }, px: Array(4).fill([1, 41, 0, 255]).flat() });
  const maps = [map(0, -30), map(1000, -20)];
  for (const x of [1000, 1250, 1500, 2000, 3100]) {
    const p = hill(maps, x, 1000, -0.3);
    assert.ok(Math.abs(p.h - (Math.min(1000, x - 1000) / 100 - 0.3)) < 1e-9);
    assert.equal(p.wet, x === 1000);
  }
});

test('a broken preferred index releases the next source and cannot change the grid', () => {
  const a = world();
  a.list({ v: 1, regions: ['first', 'second'].map(region) });
  const [first, second] = a.discover(0, 0, 200);
  a.install(second, index(['1_0']));
  assert.equal(a.near(0, 0, 200).length, 1);
  assert.equal(a.install(first, { ...index(['1_0']), size: 640 }), false);
  assert.equal(a.near(0, 0, 200).length, 2);
  assert.equal(a.source(a.keyAt(161, 0)), second);
  assert.equal(a.waiting(0, 0, 200), false);
});
