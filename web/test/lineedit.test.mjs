import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../src/lineedit.js';

const gaps = [[0, 0, 5, 8, 20, 0, 1, 0, 'tree_line'], [0, 0, 2.5, 6, -40, 30, 0, 1, 'hedge']];
const trees = [[0, 0, 15, 0, 40], [0, 0, 4, 10, 10]];
const env = { gaps, trees, treeH: (x, y) => (Math.hypot(x + 60, y + 60) < 3 ? 12 : 0), half: 160 };
const start = () => L.toCustom({ moves: [['gap', 1, 2, 20, 0, null, { trick: 'gap', name: 'Gap', axis: [1, 0], w: 5, h: 8, gtype: 'tree_line', diff: 1 }], ['skim', 1, 2, 60, 10, [1, 2, 40, 5], null]] }, [0, 0], 160);

test('toCustom copies, keeps only moves in the tile and marks the line as mine', () => {
  const src = { style: 'flowy', moves: [['skim', 0, 0, 5, 5], ['skim', 0, 0, 500, 5]] };
  const l = L.toCustom(src, [1, 2], 160);
  assert.equal(l.style, 'custom'); assert.equal(l.moves.length, 1); assert.equal(l.moves[0].length, 7);
  l.moves[0][3] = 99; assert.equal(src.moves[0][3], 5);
});

test('gaps only go on gaps, tree moves only on trees, waypoints anywhere inside the tile', () => {
  assert.equal(L.addMove(start(), 'gap', 100, 100, env), null);
  assert.deepEqual(L.addMove(start(), 'gap', -38, 26, env).line.moves.find((m) => m[3] === -40)[6].w, 2.5);
  assert.equal(L.addMove(start(), 'power_loop', 100, 100, env), null);
  const a = L.addMove(start(), 'power_loop', 3, 45, env);
  assert.deepEqual(a.line.moves[a.i][6].tree, [0, 40, 15]);
  const b = L.addMove(start(), 'orbit', -58, -62, env);   // an unlisted crown
  assert.ok(Math.hypot(b.line.moves[b.i][3] + 60, b.line.moves[b.i][4] + 60) < 3.01);
  const c = L.addMove(start(), 'point', 900, 0, env);
  assert.equal(c.line.moves[c.i][3], 160 - L.EDGE_M);
});

test('a new move goes where it adds least distance', () => {
  assert.equal(L.insertIndex(start(), 10, 0), 0);
  assert.equal(L.insertIndex(start(), 42, 5), 1);
  assert.equal(L.insertIndex(start(), 90, 12), 2);
});

test('gaps turn round to suit the route, unless the pilot chose', () => {
  let l = L.moveTakeoff(start(), 100, 0, env);
  l = L.removeMove(l, 1);
  assert.deepEqual(l.moves[0][6].axis.map(Math.round), [-1, 0]);
  l = L.moveTakeoff(L.flip(l, 0), 100, 5, env);
  assert.deepEqual(l.moves[0][6].axis.map(Math.round), [1, 0]);
});

test('moving a point drops bends either side and never touches the original', () => {
  const a = start(), before = JSON.stringify(a);
  const b = L.moveTo(a, 1, 70, 20, env);
  assert.equal(b.moves[1][5], null); assert.equal(JSON.stringify(a), before);
  assert.equal(L.moveTo(a, 0, 100, 100, env), null);
});

test('change trick, height, order', () => {
  const l = start();
  assert.equal(L.setTrick(l, 0, 'gap_spin').moves[0][6].diff, 3);
  assert.equal(L.setTrick(l, 0, 'orbit'), null);
  assert.equal(L.setHeight(l, 1, 500).moves[1][6].y, 60);
  assert.equal(L.trickOf(L.setHeight(l, 1, 5).moves[1]), 'skim');
  assert.equal(L.reorderMove(l, 0, -1), null);
  assert.equal(L.reorderMove(l, 0, 1).i, 1);
});

test('a line survives the trip through a link', () => {
  let l = start();
  l = L.addMove(l, 'split_s', 0, 40, env).line;
  l = L.addMove(l, 'point', -30, -12.3, env).line;
  l = L.flip(l, l.moves.findIndex((m) => m[0] === 'gap'));
  l.moves.push(['skim', null, null, 5, 5, null, { trick: 'skim', name: 'Proximity skim', from: [1, 2], to: [3.5, -4], side: -1 }]);
  const code = L.encodeLine(l, [-1.64, 54.966]);
  assert.match(code, /^[\w-]+$/); assert.ok(code.length < 160, String(code.length));
  const d = L.decodeLine(code);
  assert.deepEqual(d.centre, [-1.64, 54.966]);
  assert.deepEqual(d.line.moves.map(L.trickOf), l.moves.map(L.trickOf));
  d.line.moves.forEach((m, i) => {
    assert.ok(Math.abs(m[3] - l.moves[i][3]) < 0.06 && Math.abs(m[4] - l.moves[i][4]) < 0.06);
    const a = L.xOf(m)?.axis, b = L.xOf(l.moves[i])?.axis;
    if (b) assert.ok(a[0] * b[0] + a[1] * b[1] > 0.999);
  });
  assert.equal(L.encodeLine(d.line, d.centre), code);
});

test('broken or hostile links are refused, not guessed at', () => {
  const code = L.encodeLine(start(), [-1.64, 54.966]);
  for (const bad of [null, '', 'x', '<script>', code.slice(0, -3), code.slice(0, 10) + 'A' + code.slice(11) + 'A', 'A'.repeat(601), 'AAAAAAAAAAAAAAAAAAAAAAAA']) assert.equal(L.decodeLine(bad), null);
  let n = 0;
  for (let k = 0; k < code.length; k++) for (const ch of 'AZ_9') if (code[k] !== ch) n += L.decodeLine(code.slice(0, k) + ch + code.slice(k + 1)) ? 1 : 0;
  assert.ok(n <= 4, `${n} altered links accepted`);
});

test('shiftLine keeps the line in the same place on the ground', () => {
  const l = start(), to = [-1.6390, 54.9665], s = L.shiftLine(l, [-1.64, 54.966], to);
  assert.ok(Math.abs(s.moves[0][3] - (20 - 63.9)) < 1 && Math.abs(s.moves[0][4] + 55.6) < 1);
});
