import test from 'node:test';
import assert from 'node:assert/strict';
import { VideoLink, meanLink, wayLoss, smallThings, quadAntennaDb, LINES } from '../src/sim/link.js';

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

// 1 m cells, 100 m across; put(x0, x1, z0, z1, class, height, crown base)
function field(...things) {
  const n = 100, N = n * n, g = { n, w: n, res: 1, half: 50, g: new Float32Array(N), h: new Float32Array(N), cls: new Uint8Array(N), cb: new Float32Array(N),
    idx: (x, z) => { const j = Math.floor(x + 50), i = Math.floor(z + 50); return i < 0 || j < 0 || i >= n || j >= n ? -1 : i * n + j; } };
  for (const [x0, x1, z0, z1, c, h, cb = 0] of things) for (let z = z0; z < z1; z++) for (let x = x0; x < x1; x++) { const k = g.idx(x + 0.5, z + 0.5); g.cls[k] = c; g.h[k] = h; g.cb[k] = cb; }
  return g;
}
const from = { x: -45, y: 1.7, z: 0.5 }, behind = (x) => ({ x, y: 1.7, z: 0.5 });

test('a post is not a wall: the signal gets round it, and undergrowth in a wood counts as leaves', () => {
  const wall = wayLoss(field([0, 1, -40, 40, 7, 3]), from, behind(4)).solid;
  const post = wayLoss(field([0, 1, 0, 1, 7, 3]), from, behind(4)).solid;
  assert.ok(wall > 25 && post < wall - 8, `wall ${wall} post ${post}`);
  const wood = field([-20, 20, -20, 20, 4, 12, 3], [0, 2, 0, 2, 7, 3]);
  assert.equal(smallThings(wood)[wood.idx(0.5, 0.5)], -1);
  assert.ok(wayLoss(wood, from, behind(4)).solid < 8);
  const shed = field([0, 1, 0, 1, 7, 3], [1, 9, -4, 4, 5, 4]);
  assert.equal(smallThings(shed)[shed.idx(0.5, 0.5)], 0, 'part of the building it leans on');
});

test('radio goes under a bridge, and is cut from above it', () => {
  const g = field([0, 12, -40, 40, 6, 9]);
  assert.ok(wayLoss(g, from, behind(20)).solid < 8, 'under');
  assert.ok(wayLoss(g, { ...from, y: 1.7 }, { x: 14, y: 9.4, z: 0.5 }).solid > 12, 'behind the deck');
});

test('a building corner counts however thin the slice the ray cuts off it', () => {
  const g = field([0, 6, 1, 7, 5, 8]);
  let cut = 0;
  for (let i = 0; i < 60; i++) if (wayLoss(g, { x: -40, y: 1.7, z: 0.5 }, { x: 5.9 + i / 20, y: 1.7, z: 1.02 + i * 0.0006 }).solid > 15) cut++;
  assert.equal(cut, 60);
});

test('deeper into a wood loses more, a little at a time; a building cuts it at once', () => {
  const wood = field([0, 50, -20, 20, 4, 12]);
  let last = 0;
  for (let x = 1; x < 45; x += 0.25) {
    const { trees, solid } = wayLoss(wood, from, behind(x));
    assert.ok(trees >= last - 0.2 && trees - last < 0.6, `at ${x} m: ${last} -> ${trees}`); assert.ok(solid < 7);
    last = trees;
  }
  assert.ok(last > 10 && last < 25, `45 m of wood ${last}`);
  const after = (m, n = 6) => { const l = new VideoLink(4), q = quad(0, 5, 0), a = { margin: 20, blocked: 0, trees: 0, dir: [1, 0, 0], dist: 50 }; l.field(a, q); for (let i = 0; i < n; i++) l.field({ ...a, margin: 0, ...m }, q); return l.margin; };
  assert.ok(after({ blocked: 20 }) < 2.5, 'wall, a tenth of a second'); assert.ok(after({ trees: 20 }) > 16, 'trees'); assert.ok(after({ trees: 20 }, 180) < 1);
  const m = meanLink(kit, from, quad(30, 1.7, 0.5), wood), o = meanLink(kit, from, quad(30, 1.7, 0.5), field());
  assert.ok(m.trees > 8 && Math.abs(o.margin - m.margin - m.trees - m.blocked + o.blocked) < 1e-6);
  const l = new VideoLink(4); l.field(m, quad(30, 1.7, 0.5)); l.forget(); l.field(o, quad(30, 1.7, 0.5)); assert.equal(l.margin, o.margin);
});
