import test from 'node:test';
import assert from 'node:assert/strict';
import { cards, KINDS, satTiles } from '../src/simplaces.js';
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
