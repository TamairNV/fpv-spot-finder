import test from 'node:test';
import assert from 'node:assert/strict';
import { packRun, unpackRun } from '../src/sim/racelink.js';
import { Tape } from '../src/sim/course.js';
import { QUADS } from '../src/sim/quads.js';

const flight = (secs) => {          // round and round at 25 m/s, rolling at 600 degrees a second now and then
  const t = new Tape(), at = (s) => { const a = s * 0.6, r = Math.floor(s / 2) % 2 ? (s % 2) * 1.5 * Math.PI : 0; return { p: [40 * Math.cos(a) - 60, 12 + 6 * Math.sin(s), 40 * Math.sin(a) + 30], q: [Math.sin(r), 0, 0, Math.cos(r)] }; };
  for (let k = 0; k <= secs * 100; k++) t.add(at(k / 100), 0.01);
  return { t: Math.round(secs * 100) / 100, d: t.d };
};

test('a run comes out of a link as it went in', () => {
  const run = flight(31.4), code = packRun(run, { quad: 'whoop85', line: 2, course: 'zik0zj' }), got = unpackRun(code);
  assert.ok(code.length < 31.4 * 45, String(code.length)); assert.match(code, /^[\w-]+$/);
  assert.deepEqual([got.t, got.quad, got.line, got.course], [31.4, 'whoop85', 2, 'zik0zj']);
  const a = new Tape(run.d), b = new Tape(got.d), x = {}, y = {}; let far = 0, turned = 0; assert.ok(b.secs >= 31.4);
  for (let s = 0; s < 31.3; s += 0.05) { a.at(s, x); b.at(s, y); far = Math.max(far, Math.hypot(...x.p.map((v, i) => v - y.p[i]))); turned = Math.max(turned, 1 - Math.abs(x.q.reduce((m, v, i) => m + v * y.q[i], 0))); }
  assert.ok(far < 0.6, `${far}`); assert.ok(turned < 0.12, `${turned}`);
});

test('nothing but a whole run gets through', () => {
  const code = packRun(flight(8), { quad: 'freestyle5', line: 0, course: '1' });
  for (const bad of [null, '', 'x', code.slice(0, -20), code.slice(5), '!' + code, 'A'.repeat(400), '_'.repeat(400), 'a'.repeat(20000)]) assert.equal(unpackRun(bad), null, String(bad).slice(0, 20));
  assert.equal(packRun(flight(120), { quad: 'freestyle5', line: 0, course: '1' }), null); assert.equal(packRun(flight(8), { quad: 'nope', line: 0, course: '1' }), null);
  for (const k of Object.keys(QUADS)) assert.ok(packRun(flight(8), { quad: k, line: 0, course: '1' }), k);
});
