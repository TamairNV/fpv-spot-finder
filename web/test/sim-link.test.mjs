import test from 'node:test';
import assert from 'node:assert/strict';
import { VideoLink, meanLink, quadAntennaDb, LINES } from '../src/sim/link.js';

const open = { res: 2, idx: () => 0, g: [0], h: [0], cls: [0] };
const pilot = { x: 0, y: 1.7, z: 0, heading: 0 };
const kit = { antenna: 'pagoda', powerMw: 25, system: 'analog' };
const quad = (x, y, z, v = [15, 0, 0]) => ({ p: [x, y, z], v, up: [0, 1, 0] });

// flies past at a fixed average margin and returns what the picture was like
function watch(margin, blocked, secs = 3, antenna) {
  const l = new VideoLink(5), out = { rows: 0, rho: [], slip: 0, rolled: 0, grey: 0, fields: 0 };
  for (let f = 0; f < secs * 60; f++) {
    const q = quad(20 + f * 0.25, 5, -60);
    l.field({ margin, blocked, dir: [-0.3, 0, 0.95] }, q, { antenna });
    out.fields++;
    for (let i = 0; i < LINES; i++) { out.rho.push(l.lines[i * 4]); out.slip = Math.max(out.slip, Math.abs(l.lines[i * 4 + 1])); }
    if (l.rollV) out.rolled++;
    if (l.colour < 0.5) out.grey++;
  }
  out.rho.sort((a, b) => a - b);
  out.p5 = 10 * Math.log10(out.rho[Math.floor(out.rho.length * 0.05)]);
  out.p95 = 10 * Math.log10(out.rho[Math.floor(out.rho.length * 0.95)]);
  assert.ok(l.lines.every(Number.isFinite));
  return out;
}

test('close and in the open: steady lines, colour, no rolling', () => {
  const m = meanLink(kit, pilot, quad(40, 8, -40), open);
  assert.ok(m.margin > 15 && m.blocked === 0, `${m.margin}`);
  const r = watch(m.margin, 0);
  assert.ok(r.slip < 1.5, `slip ${r.slip}`);
  assert.equal(r.rolled, 0); assert.equal(r.grey, 0);
});

test('it goes downhill in the right order: grain, colour, sync', () => {
  const mid = watch(3, 6), bad = watch(-5, 25), gone = watch(-22, 40);
  assert.ok(mid.rolled < mid.fields * 0.1, `rolling at +3 dB: ${mid.rolled}`);
  assert.ok(bad.grey > bad.fields * 0.4, `grey ${bad.grey}/${bad.fields}`);
  assert.ok(bad.slip > 5);
  assert.ok(gone.rolled > gone.fields * 0.5 && gone.grey > gone.fields * 0.9);
});

test('blocked links chop up; clear ones barely ripple; two receivers help', () => {
  const clear = watch(10, 0), blocked = watch(10, 25), two = watch(10, 25, 3, 'combo');
  assert.ok(clear.p95 - clear.p5 < 7, `clear ${clear.p95 - clear.p5}`);
  assert.ok(blocked.p95 - blocked.p5 > 11, `blocked ${blocked.p95 - blocked.p5}`);
  assert.ok(two.p5 > blocked.p5 + 2, `two ${two.p5} one ${blocked.p5}`);
});

test('fading follows the distance to the pilot, not where the map starts', () => {
  const amp = (shift) => { const l = new VideoLink(3), q = { p: [shift + 40, 10, 0], v: [0, 0, 0] }; return [0, 0.0005].map((d) => { l.t = 0; l.margin = 20; const f = l.field({ margin: 20, blocked: 14, dir: [-1, 0, d], dist: 40 }, q, { dt: 0 }); return f.lines[0]; }); };
  for (const shift of [0, 200]) { const [a, b] = amp(shift); assert.ok(Math.abs(Math.log(a / b)) < 0.2, `${shift}: ${a} ${b}`); }
});

test('banking the antenna at the pilot loses signal', () => {
  assert.ok(Math.abs(quadAntennaDb([0, 1, 0], [1, 0, 0])) < 1e-9);
  assert.ok(quadAntennaDb([1, 0, 0], [1, 0, 0]) < -10);
});
