import test from 'node:test';
import assert from 'node:assert/strict';
import { behindKerb, beside, strokes, hardCells, greenPark, paint, SPAN, MAJOR, MINOR, PARK, RAIL, corners, giveWays, junctions, tarmac } from '../src/sim/roads.js';

test('a square\'s roads come out in metres, broken ones are left out', () => {
  const s = strokes([[MAJOR, 73, 1, -1600, 0, 1600, 0], [MINOR, 56, 0, 5], 'x', [MINOR, 56, 0, 0, 0, 1], [MINOR, 56, 0, 0, NaN, 1, 1]], 1000, -50);
  assert.equal(s.length, 1);
  assert.deepEqual([...s[0].p], [840, -50, 1160, -50]);
  assert.equal(s[0].w, 7.3); assert.equal(s[0].pave, true);
  assert.deepEqual(strokes(undefined), []);
});

test('no grass on the road, its pavements or in a car park; grass right next to them', () => {
  const h = hardCells(strokes([[MAJOR, 73, 1, -1600, 0, 1600, 0], [PARK, 0, 0, 200, 500, 600, 500, 600, 900, 200, 900, 200, 500]]), 160, 320);
  const at = (x, z) => h[Math.floor((z + 160) / 2) * 160 + Math.floor((x + 160) / 2)];
  assert.equal(at(0, 1), 1); assert.equal(at(-150, 4.9), 1); assert.equal(at(0, 9), 0);
  assert.equal(at(40, 70), 1); assert.equal(at(10, 70), 0); assert.equal(at(40, 95), 0);
});

test('painted in order: pavements under roads, markings on top', () => {
  const log = [], g = { setTransform() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, quadraticCurveTo() {}, closePath() {}, setLineDash() {}, fill() { log.push(['fill', this.fillStyle]); }, stroke() { log.push([this.strokeStyle, +this.lineWidth.toFixed(2)]); } };
  paint(g, strokes([[MAJOR, 73, 1, -1600, 0, 1600, 0], [MINOR, 56, 0, 0, 0, 0, 900], [PARK, 0, 0, 0, 0, 90, 0, 90, 90, 0, 0], [RAIL, 34, 0, 0, 0, 5, 5]]), 0, 0, 1024, SPAN);
  const i = (c, w) => log.findIndex(([a, b]) => a === c && (w === undefined || b === w));
  assert.ok(i('#0f0', 11.1) < i('fill') && i('fill') < i('#00ff60') && i('#00ff60') < i('#f00', 7.3) && i('#f00', 7.3) < i('#f0f'));
  assert.equal(log.filter(([c]) => c === '#0f0').length, 1, 'no pavement out in the country');
  assert.ok(i('#0f0', 11.1) < i('#ffffb0') && i('#ffffb0') < i('#f00', 5.6) && i('#f00', 5.6) >= 0, 'a level crossing: tarmac over the rails, rails over the pavement');
});

test('a railway is told from a road, a field from a car park', () => {
  const h = hardCells(strokes([[RAIL, 34, 0, -1600, 0, 1600, 0], [MINOR, 56, 0, 0, -1600, 0, 1600]]), 160, 320);
  assert.equal(h[80 * 160 + 20], 2); assert.equal(h[80 * 160 + 80], 2, 'a level crossing'); assert.equal(h[20 * 160 + 80], 1);
  const [p] = strokes([[PARK, 0, 0, 0, 0, 400, 0, 400, 400, 0, 400, 0, 0]]);
  assert.equal(greenPark(p, 320, () => [0.3, 0.42, 0.25]), true);
  assert.equal(greenPark(p, 320, () => [0.4, 0.4, 0.4]), false);
});

test('side roads give way where they meet a road that runs on, on the left half of the road', () => {
  const road = (kind, ...p) => ({ kind, w: 6, pave: 1, p });
  const ways = (list, x, z, r) => giveWays(junctions(list, x, z, r));
  const main = road(MAJOR, -50, 0, 50, 0), side = road(MINOR, 0, 40, 0, 0);          // comes from the south, heading north
  const one = ways([main, side], 0, 0, 30);
  assert.equal(one.length, 1);
  const [ax, az, bx, bz] = one[0];
  assert.ok(Math.abs(ax) < 1e-9 && Math.abs(az - 3.15) < 1e-9, 'at the edge of the main road');
  assert.ok(bx < -2.5 && Math.abs(bz - az) < 1e-9, 'to the west: people drive on the left');
  assert.equal(ways([main, road(MINOR, 0, 0, 0, 40)], 0, 0, 30).length, 1, 'whichever way the map drew it');
  assert.equal(ways([road(MAJOR, -50, 0, 0, 0), road(MAJOR, 0, 0, 50, 0), side], 0, 0, 30).length, 1, 'the main road in two pieces');
  assert.equal(ways([road(MAJOR, 0, -50, 0, 0), side], 0, 0, 30).length, 0, 'a road that changes class just runs on');
  assert.equal(ways([road(MINOR, 0, 0, 50, 0), side], 0, 0, 30).length, 0, 'a bend');
  assert.equal(ways([road(MINOR, -50, 0, 50, 0), side], 0, 0, 30).length, 1, 'a side road of a side road');
  assert.equal(ways([road(MINOR, -50, 0, 0, 0), road(MINOR, 0, 0, 50, 0), side], 0, 0, 30).length, 1, 'three side roads: the two in line run on');
  assert.equal(ways([road(MINOR, -50, -50, 0, 0), road(MINOR, 0, 0, 50, -50), side], 0, 0, 30).length, 0, 'a fork: nobody can say');
  for (const x of [-30, 30]) {          // at 45 degrees it lies along the main road's edge, clear of it
    const [[a, b, c, d]] = ways([main, road(MINOR, x, 30, 0, 0)], 0, 0, 40);
    assert.ok(Math.abs(b - 3.15) < 1e-6 && Math.abs(d - 3.15) < 1e-6 && c < a - 2.9, `${[a, b, c, d]}`);
  }
  assert.equal(ways([main, side], 100, 100, 30).length, 0, 'out of reach');
});

test('kerbs run round the corners where roads meet', () => {
  const road = (kind, w, ...p) => ({ kind, w, pave: 1, p }), n = junctions([road(MAJOR, 8, -50, 0, 50, 0), road(MINOR, 6, 0, 40, 0, 0)], 0, 0, 30);
  assert.equal(n.length, 1); assert.equal(n[0].arms.length, 3);
  const c = corners(n);
  assert.equal(c.length, 2, 'none on the far side of the main road');
  for (const [a, m, b] of c) {
    assert.ok(Math.abs(Math.abs(m[0]) - 3) < 1e-6 && Math.abs(m[1] - 4) < 1e-6, 'where the two kerbs would cross');
    for (const e of [a, b]) assert.ok(Math.abs(Math.hypot(e[0] - m[0], e[1] - m[1]) - 5) < 1e-6);
  }
  assert.ok(corners(n, 1.9).every(([, m]) => Math.abs(Math.abs(m[0]) - 4.9) < 1e-6 && Math.abs(m[1] - 5.9) < 1e-6), 'the back of the pavement');
  assert.equal(junctions([road(MAJOR, 8, -50, 0, 0, 0), road(MAJOR, 8, 0, 0, 50, 5)], 0, 0, 30).length, 0, 'a road in two pieces is no junction');
});

test('what the third number of a road says, and who gives way on one-way roads', () => {
  const [a, b, c] = strokes([[0, 73, 6, 0, 0, 100, 0], [1, 56, 1, 0, 0, 100, 0], [0, 73, 0, 0, 0, 100, 0]]);
  assert.ok(a.one && a.fast && !a.pave && b.pave && !b.one && !c.one && !c.fast); assert.equal(tarmac(a), 9.3); assert.equal(tarmac(b), 5.6);
  const S = (kind, ...p) => ({ kind, w: 7.3, one: true, p: Float32Array.from(p) }), ring = [S(MAJOR, -30, 0, 0, 0), S(MAJOR, 0, 0, 30, 0)];
  assert.equal(giveWays(junctions([...ring, S(MAJOR, 0, 30, 0, 0)], 0, 0, 40)).length, 1, 'onto it'); assert.equal(giveWays(junctions([...ring, S(MAJOR, 0, 0, 0, 30)], 0, 0, 40)).length, 0, 'off it');
});

test('a piece of a roundabout has its pavement on the outside only', () => {
  const arc = (a, b, r) => [...Array(7).keys()].flatMap((k) => { const t = a + ((b - a) * k) / 6; return [Math.cos(t) * r * 10, Math.sin(t) * r * 10]; });
  assert.ok(strokes([[1, 56, 3, ...arc(0, 1.5, 15)]])[0].ring, 'clockwise, as everybody drives here'); assert.ok(!strokes([[1, 56, 3, ...arc(1.5, 0, 15)]])[0].ring); assert.ok(!strokes([[1, 56, 1, ...arc(0, 1.5, 15)]])[0].ring, 'a bend both ways use');
  assert.ok(!strokes([[1, 56, 3, ...arc(0, 0.5, 200)]])[0].ring); const at = beside([15, 0, 0, 15], 1); assert.ok(Math.hypot(at[0], at[1]) > 15.5, 'left is outside');
});

test('bushes step back behind the pavement, or go where there is no room', () => {
  const road = strokes([[1, 60, 1, -500, 0, 500, 0]]), at = behindKerb(road, [[0, 4], [10, 9], [20, 0], [30, 4.5], [40, 4], [40.2, 6]], [28, 6.2, 32, 6.2, 0]);
  assert.ok(at[0][0] === 0 && at[0][1] > 5.6 && at[0][1] < 6, 'from the pavement to behind it'); assert.deepEqual(at[1], [10, 9]); assert.equal(at[2], null, 'in the middle of the road'); assert.equal(at[3], null, 'a wall there'); assert.equal(at[4], null, 'another bush there');
  const bend = strokes([[1, 60, 1, -500, 0, 0, 0], [1, 60, 1, 0, 0, 0, 500]]), q = behindKerb(bend, [[-4.4, 4.4]])[0]; assert.ok(!q || (Math.abs(q[0]) > 5.6 && q[1] > 5.6));
});

test('a car park cut at the border must be greener to count as a field', () => {
  const rgb = (x) => (x < 45 ? [0.3, 0.42, 0.25] : [0.4, 0.4, 0.4]), whole = { p: [0, 0, 60, 0, 60, 60, 0, 60] }, cut = { p: [0, -160.5, 60, -160.5, 60, -100, 0, -100] };
  assert.equal(greenPark(whole, 320, rgb), true); assert.equal(greenPark(cut, 320, rgb), false);
  assert.equal(greenPark(cut, 320, () => [0.3, 0.42, 0.25]), true);
});
