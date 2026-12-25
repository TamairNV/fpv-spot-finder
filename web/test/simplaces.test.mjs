import test from 'node:test';
import assert from 'node:assert/strict';
import { cards, famousCards, KINDS, satTiles, notBuilt } from '../src/simplaces.js';
const f = (id, score, title, o = {}) => ({ properties: { id, score, title, locality: 'Brasside', preview: { file: `previews/${id}.png` }, components: {}, stats: {}, ...o } });
const all = [f('1', 50, 'Old Mill', { stats: { bando_m: 10 } }), f('2', 80, 'Finchale Bridge', { components: { bridge: 1 }, stats: { bridge_m: 0 } }), f('3', 90, 'No model', { preview: null }), { properties: { id: '4', score: 10, preview: { file: 'x' } } }];
test('best first, only spots with a model, by kind and by words', () => {
  assert.deepEqual(cards(all).map((x) => x.id), ['2', '1', '4']);
  assert.deepEqual(cards(all, { kind: 'ruin' }).map((x) => x.id), ['1']);
  assert.deepEqual(cards(all, { kind: 'bridge' }).map((x) => x.id), ['2']);
  assert.deepEqual(cards(all, { find: 'brass BRIDGE' }).map((x) => x.id), ['2']);
  assert.deepEqual(cards(all, { not: '2' }).map((x) => x.id), ['1', '4']);
  for (const [k] of KINDS) cards(all, { kind: k });
});
test('satellite tiles cover the picture with the place in the middle', () => {
  const t = satTiles([-1.6131, 54.9783], 173, 130);
  assert.ok(t.length >= 1 && t.length <= 4);
  assert.ok(Math.min(...t.map((q) => q.x)) <= 0 && Math.max(...t.map((q) => q.x)) + 256 >= 173 && Math.min(...t.map((q) => q.y)) <= 0 && Math.max(...t.map((q) => q.y)) + 256 >= 130);
  assert.match(t[0].url, /tile\/16\/20\d\d\d\/32\d\d\d$/);
});

test('a challenge in a link: points and quad, or nothing', async () => {
  const { readDare } = await import('../src/simplaces.js');
  assert.deepEqual(readDare('1190.freestyle5'), { beat: 1190, quad: 'freestyle5' });
  for (const s of [null, '', '0.freestyle5', '-5.freestyle5', '12', '1e9.x', '1190.<b>x</b>', '99999999.cine5']) assert.equal(readDare(s), null, String(s));
});

test('famous things lead to the nearest spot, and face them', () => {
  const at = (id, x, y) => ({ properties: { id, preview: { file: `${id}.png`, bng: [x, y] } } }), list = [at('a', 0, 0), at('b', 300, 0), at('c', 9000, 0)];
  const all = [{ n: 'Tyne Bridge', e: 290, y: 40, at: [-1.6, 54.9] }, { n: 'Far Tower', e: 5000, y: 0, at: [0, 0] }];
  assert.deepEqual(famousCards(all, list).map((x) => [x.id, x.title, x.look]), [['b', 'Tyne Bridge', [290, 40]]]);
  assert.equal(famousCards(all, list, { find: 'tower' }).length, 0);
  assert.ok(famousCards(all, list, { not: 'b' })[0].here);
  assert.deepEqual(famousCards(undefined, list), []);
});
test('a famous thing with no spot of this drone near it borrows another drone\'s', () => {
  const at = (id, x, y) => ({ properties: { id, preview: { file: id, bng: [x, y] } } }), angel = [{ n: 'Angel', e: 1000, y: 1000, at: [0, 0] }];
  assert.deepEqual(famousCards(angel, [at('a', 5000, 5000)], { others: [['cine5', [at('b', 1100, 1000)]]] }).map((x) => [x.id, x.drone]), [['b', 'cine5']]);
  assert.deepEqual(famousCards(angel, [at('a', 1300, 1000)], { others: [['cine5', [at('b', 1100, 1000)]]] }).map((x) => [x.id, x.drone]), [['a', undefined]]);
  assert.equal(famousCards(angel, [], { not: 'b', others: [['cine5', [at('b', 1100, 1000)]]] })[0].here, false);      // the same id with another drone is another place
});

test('taking off at an address: nearest spot, which regions, the link', async () => {
  const { nearestTo, worldsAt, readAt } = await import('../src/simplaces.js');
  const f = (id, bng, file = 'a.png') => ({ properties: { id, preview: { file, bng } } });
  assert.equal(nearestTo([f('a', [0, 0]), f('b', [90, 0]), f('c', [101, 0], null)], [100, 0]).p.id, 'b');
  assert.equal(nearestTo([], [0, 0]), null);
  const data = { regions: [{ key: 'n', bbox: [0, 10, 20, 30] }, { key: 'd', bbox: [0, 0, 20, 12] }] };
  assert.deepEqual(worldsAt(data, [5, 11]), ['n', 'd']); assert.deepEqual(worldsAt(data, [5, 31]), []); assert.deepEqual(worldsAt(null, [5, 5]), []);
  assert.deepEqual(readAt('425000,564000'), [425000, 564000]); assert.equal(readAt('1,2'), null); assert.equal(readAt(null), null);
});

test('an address in the middle of a house: take-off outside, with room, looking at it', async () => {
  const { SimWorld } = await import('../src/sim/world.js'); const { clearPad, outlook, ahead } = await import('../src/sim/simworld.js');
  const box = (l, n, r, s, h) => { const q = [[l, n], [r, n], [r, s], [l, s]], t = []; for (let i = 0; i < 4; i++) { const [a, b] = q[i], [c, d] = q[(i + 1) % 4]; t.push(a, 0, b, c, 0, d, c, h, d, a, 0, b, c, h, d, a, h, b); } t.push(l, h, n, r, h, n, r, h, s, l, h, n, r, h, s, l, h, s); return t; };
  const w = new SimWorld({ half: 100, groundAt: () => 0, tris: Float32Array.from([...box(-6, -5, 6, 5, 7), ...box(-6, 9, 6, 19, 7)]) }); w.known = () => true;
  const [x, z] = clearPad(w, 0, 0, true); assert.ok(Math.abs(x) > 6 || Math.abs(z) > 5, `${x} ${z}`); for (let q = 0; q < 8; q++) assert.ok(ahead(w, x, z, q * 0.7854, 5) >= 5);
  const h = (outlook(w, x, z, [0, 0]) * Math.PI) / 180; assert.ok(ahead(w, x, z, h, 30) >= 8 || ahead(w, x, z, h, 30) === 30);
});

test('the map greys out everything but the regions you can fly', () => {
  const regions = [{ bbox: [100, 100, 200, 200] }, { bbox: [150, 50, 250, 150] }], rings = notBuilt(regions, (e, n) => [e, n], 100);
  const inside = (x, y) => rings.filter((r) => x > r[0][0] && x < r[2][0] && y > r[0][1] && y < r[2][1]).length;
  for (const [x, y] of [[110, 110], [190, 190], [160, 140], [240, 60]]) assert.equal(inside(x, y), 0);
  for (const [x, y] of [[110, 60], [240, 190], [10, 10], [300, 120]]) assert.equal(inside(x, y), 1);
  assert.deepEqual(notBuilt([], (e, n) => [e, n]), []); assert.deepEqual(notBuilt(undefined, null), []);
});
