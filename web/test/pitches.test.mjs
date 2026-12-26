import test from 'node:test';
import assert from 'node:assert/strict';
import { pitches, goals, frame, goalBoxes, within, paintPitches, SOCCER, RUGBY, TENNIS, COURT } from '../src/sim/pitches.js';

// 100 x 64 m, its long side 30 degrees off east, round (12, -7)
const at = (l, w, turn = Math.PI / 6, x = 12, z = -7) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([a, b]) => [x + (Math.cos(turn) * a * l - Math.sin(turn) * b * w) / 2, z + (Math.sin(turn) * a * l + Math.cos(turn) * b * w) / 2].map((v) => Math.round(v * 10)));
const row = (sport, l, w, ...o) => [sport, 0, 1, ...at(l, w, ...o)];

test('a pitch comes back as it was mapped, and rubbish is left out', () => {
  const [p, ...rest] = pitches([row(SOCCER, 100, 64), [1, 2], row(SOCCER, 100, 64).slice(1), [0, 0, 1, ...Array(8).fill(NaN)], [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]]);
  assert.equal(rest.length, 0);
  assert.ok(Math.abs(p.l - 100) < 0.2 && Math.abs(p.w - 64) < 0.2 && Math.abs(p.x - 12) < 0.1 && Math.abs(p.z + 7) < 0.1);
  assert.ok(within(p, 12, -7) && !within(p, 12, 60));
  assert.deepEqual(pitches(null), []);
});

test('two goals, at the ends, facing each other', () => {
  const [p] = pitches([row(SOCCER, 100, 64)]), g = goals(p);
  assert.equal(g.length, 2);
  assert.ok(Math.abs(Math.hypot(g[0].x - g[1].x, g[0].z - g[1].z) - 99.8) < 0.3);
  for (const o of g) {
    assert.ok((o.x - p.x) * o.bx + (o.z - p.z) * o.bz > 0, 'the net is behind the line');
    assert.ok(Math.abs(o.c * o.bx + o.s * o.bz) < 1e-9);
    assert.deepEqual([o.wide, o.high], [7.32, 2.44]);
  }
  assert.equal(goals(pitches([row(SOCCER, 40, 20)])[0]).length + goals(pitches([row(TENNIS, 36, 18)])[0]).length, 0);
});

test('you can fly through a goal\'s mouth but not through a post, the bar or the net', () => {
  const ground = pitches([row(SOCCER, 100, 64, 0, 0, 0)])[0], o = goals({ ...ground, grand: true })[1], solid = (b) =>  (x, y, z, r = 0.12) => { for (let q = 0; q < b.length; q += 6) if (x + r > b[q] && x - r < b[q + 3] && y + r > b[q + 1] && y - r < b[q + 4] && z + r > b[q + 2] && z - r < b[q + 5]) return true; return false; };
  const hit = solid(goalBoxes(frame(o))), park = solid(goalBoxes(frame(goals(ground)[1])));
  assert.ok(!hit(o.x, 1.2, 0) && hit(o.x, 1.2, 3.66) && hit(o.x, 2.44, 1));
  let through = true; for (let d = 0; d < 3; d += 0.05) if (hit(o.x + d, 1.2, 0)) through = false;
  assert.ok(!through, 'the net stops you');
  for (let d = -1; d < 3; d += 0.05) assert.ok(!park(o.x + d, 1.7, 0), 'no net in a park');
  const r = goals(pitches([row(RUGBY, 120, 70, 0, 0, 0)])[0])[0], f = goalBoxes(frame(r));
  assert.equal(frame(r).net.length, 0); assert.ok(Math.max(...f.filter((_, q) => q % 6 === 4)) > 9);
});

test('everything painted stays on the pitch, and nothing is left set', () => {
  for (const [sport, l, w] of [[SOCCER, 100, 64], [SOCCER, 60, 40], [SOCCER, 31, 18], [RUGBY, 122, 70], [RUGBY, 90, 50], [TENNIS, 36, 18], [TENNIS, 34, 33], [TENNIS, 70, 36], [COURT, 28, 15], [COURT, 20, 11]]) {
    let deep = 0; const seen = [], M = [];
    const g = new Proxy({}, { get: (o, k) => (k in o ? o[k] : (...a) => {
      if (k === 'save') { deep++; M.push(null); } if (k === 'restore') { deep--; M.pop(); }
      if (k === 'createRadialGradient') return { addColorStop() {} };
      for (const v of a) if (typeof v === 'number') assert.ok(Number.isFinite(v), `${k} ${a}`);
      if (k === 'rect' && deep === 1) seen.push(a);
      if (k === 'arc') assert.ok(a[2] > 0, `${sport} ${l} ${a}`);
    }), set: (o, k, v) => { o[k] = v; return true; } });
    paintPitches(g, pitches([row(sport, l, w)]));
    assert.equal(deep, 0);
    for (const [x, z, a, b] of seen) assert.ok(x >= -l / 2 - 0.1 && x + a <= l / 2 + 0.1 && z >= -w / 2 - 0.1 && z + b <= w / 2 + 0.1, `${sport} ${l} x ${w}: ${[x, z, a, b]}`);
  }
});
