import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planWaypoints } from '../src/lineplan.js';
import { buildFlightPath } from '../src/flightpath.js';
import { moveCards, lineSummary, trickName, headingText, bearingDeg, fmtM, clearAround } from '../src/movecards.js';

const load = (f) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));
const fpFor = (spot, line = spot.line) => {
  const takeoff = spot.takeoff ? { x: spot.takeoff.dx, y: 0.3, z: -spot.takeoff.dy } : undefined;
  return buildFlightPath(planWaypoints(line, { takeoff }), { stepM: 0.5 });
};
const v2 = load('line-v2.json');

// a v2 line with one move, flown from a take-off south-west of it
const gapLine = (axis, extra = {}) => ({
  v: 2, style: 'technical', length_m: 80, takeoff_xy: [0, -40],
  moves: [['gap', 0, 0, 0, 0, null, { trick: 'gap', name: 'Gap', diff: 1, axis, w: 6, h: 5.5, gtype: 'hedge', ...extra }]],
});

test('headings: compass point and three-digit degrees', () => {
  assert.equal(headingText(45), 'NE (045°)');
  assert.equal(headingText(0), 'N (000°)');
  assert.equal(headingText(359.6), 'N (000°)');
  assert.equal(headingText(200), 'S (200°)');
  assert.equal(headingText(250), 'W (250°)');
  assert.equal(Math.round(bearingDeg(1, 0)), 90);
  assert.equal(fmtM(6), '6');
  assert.equal(fmtM(5.5), '5.5');
  assert.equal(fmtM(12.4), '12');
});

test('gap card: title from gtype/w/h, heading from axis', () => {
  const r = Math.SQRT1_2;
  const [c] = moveCards(gapLine([r, r]), null, {});
  assert.equal(c.title, 'Gap · hedge 6 m wide, 5.5 m high');
  assert.ok(c.facts.includes('Fly through heading NE (045°)'), c.facts.join(' | '));
  const [w] = moveCards(gapLine([-1, 0]), null, {});
  assert.ok(w.facts.includes('Fly through heading W (270°)'));
});

test('gap card with a flight path adds run-up and exit; gap spin adds the spin tip', () => {
  const line = gapLine([0, 1], { trick: 'gap_spin', name: 'Gap + yaw spin', diff: 3 });
  const fp = fpFor({ takeoff: { dx: 0, dy: -40 } }, line);
  const [c] = moveCards(line, fp, {});
  assert.equal(c.title, 'Gap + yaw spin · hedge 6 m wide, 5.5 m high');
  assert.ok(c.facts.includes('Fly through heading N (000°)'));
  assert.ok(c.facts.some((f) => /^\d+ m run-up$/.test(f)), c.facts.join(' | '));
  assert.ok(c.facts.some((f) => /^Exit straight for \d+ m$/.test(f)), c.facts.join(' | '));
  assert.ok(c.facts.includes('Full yaw spin in the gap, keep the throttle on'));
});

test('skim card: length, edge type and which side the edge is on', () => {
  const mk = (kind, side, style = 'flowy') => ({
    v: 2, style, moves: [[kind, 0, 0, 0, 0, null, { trick: 'skim', name: 'Proximity skim', diff: style === 'beginner' ? 1 : 2, from: [0, 0], to: [0, 30], side }]],
  });
  const [l] = moveCards(mk('edge', 1), null, {});
  assert.equal(l.title, 'Proximity skim · 30 m along the wood edge');
  assert.ok(l.facts.includes('Heading N (000°)'));
  assert.ok(l.facts.includes('2 m off, edge on your left'));
  const [r] = moveCards(mk('skim', -1), null, {});
  assert.ok(r.title.endsWith('along the tree line'));
  assert.ok(r.facts.includes('2 m off, edge on your right'));
  const [b] = moveCards(mk('wall', 1, 'beginner'), null, {});
  assert.ok(b.title.endsWith('along the wall'));
  assert.ok(b.facts.includes('4 m off, edge on your left'));
});

test('tree cards: height, radius, clear ground, entry heading', () => {
  const fp = fpFor(v2);
  const cards = moveCards(v2.line, fp, { spot: v2, groundAt: () => 0, topAt: () => 0 });
  const loop = cards.find((c) => c.trick === 'power_loop');
  assert.equal(loop.title, 'Power loop · 14 m tree');
  assert.ok(loop.facts.some((f) => /^Loop radius about \d+ m$/.test(f)));
  assert.ok(loop.facts.some((f) => /^Enter heading [NESW]{1,2} \(\d{3}°\)$/.test(f)));
  assert.ok(loop.facts.includes('30+ m clear all round'));
  const weave = cards.filter((c) => c.trick === 'weave');
  assert.equal(weave.length, 2);
  assert.ok(weave[0].facts.includes('Arch 1 of 2'));
  assert.equal(weave[0].title, 'Arch weave · 6 m wide, 11 m high');
});

test('clear ground skips the tree itself and finds the next obstacle', () => {
  // tree crown radius 3 m at the origin, a hedge ring 10 m out
  const top = (x, z) => { const d = Math.hypot(x, z); return d < 3 || (d >= 10 && d < 11) ? 5 : 0; };
  const c = clearAround(0, 0, () => 0, top);
  assert.equal(c.capped, false);
  assert.ok(c.clear >= 6 && c.clear <= 8, String(c.clear));
});

test('clearAround: continuous canopy to maxR is tight (0 m, not capped) and never prints 0+ m', () => {
  const c = clearAround(0, 0, () => 0, () => 10);
  assert.equal(c.clear, 0);
  assert.equal(c.capped, false);
  const cards = moveCards(v2.line, null, { spot: v2, groundAt: () => 0, topAt: () => 10 });
  const loop = cards.find((x) => x.trick === 'power_loop');
  assert.ok(!loop.facts.some((f) => f.includes('0+ m')), loop.facts.join(' | '));
  assert.ok(loop.facts.some((f) => f.startsWith('Tight:')), loop.facts.join(' | '));
});

test('clearAround: out-of-grid -Infinity stops at boundary and does not read as clear', () => {
  assert.equal(clearAround(0, 0, () => 0, () => -Infinity), null);
  // 3 m crown inside a grid ending 10 m east of the tree
  const top = (x, z) => (x > 10 ? -Infinity : (Math.hypot(x, z) < 3 ? 10 : 0));
  const c = clearAround(0, 0, () => 0, top);
  assert.equal(c.capped, false);
  assert.ok(c.clear >= 6 && c.clear <= 8.5, String(c.clear));
});

test('weave arch 2+ trusts flown direction when xm.axis is 180 deg reversed', () => {
  const reversed = structuredClone(v2.line);
  // arch 2 (move 5) had axis [0, 1]; flip it to [0, -1] while lineplan still weaves north through it
  reversed.moves[5][6].axis = [0, -1];
  const fp = fpFor(v2, reversed);
  const cards = moveCards(reversed, fp, { spot: v2 });
  assert.ok(cards[4].facts.includes('Fly through heading S (180°)'), cards[4].facts.join(' | '));
  assert.ok(cards[5].facts.includes('Fly through heading N (000°)'), cards[5].facts.join(' | '));
});

test('v2 dive entry heading uses climb-in approach, not mid-turn apex', () => {
  const flowy = v2.lines.find((l) => l.style === 'flowy');
  const fp = fpFor(v2, flowy);
  const cards = moveCards(flowy, fp, { spot: v2 });
  const dive = cards.find((c) => c.trick === 'dive');
  const hdgFact = dive.facts.find((f) => f.startsWith('Enter heading '));
  const m = hdgFact && hdgFact.match(/^Enter heading NE \((\d{3})°\)$/);
  assert.ok(m, `expected NE entry heading, got ${hdgFact}`);
  const deg = Number(m[1]);
  assert.ok(deg >= 35 && deg <= 60, `expected climb-in near 45-50 deg, got ${deg}`);
});

test('moveCards headings and runs are independent of 0.5 m spacing (uniform-time 50 Hz fp)', () => {
  const flowy = v2.lines.find((l) => l.style === 'flowy');
  const fp05 = fpFor(v2, flowy);
  // Resample the same trajectory uniformly in time at 50 Hz (non-uniform spatial step)
  const dt = 0.02;
  const n = Math.max(2, Math.ceil(fp05.totalTime / dt) + 1);
  const positions = new Array(n);
  const s = new Float64Array(n);
  const t = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const ti = i === n - 1 ? fp05.totalTime : i * dt;
    const sp = fp05.sampleAt(ti);
    positions[i] = { x: sp.position.x, y: sp.position.y, z: sp.position.z };
    s[i] = sp.s;
    t[i] = ti;
  }
  const idxForT = (tt) => Math.min(n - 1, Math.max(0, Math.round(tt / dt)));
  const fpTime = {
    ...fp05,
    positions,
    s,
    t,
    moves: fp05.moves.map((mv) => ({
      ...mv,
      startIdx: idxForT(mv.startTime),
      anchorIdx: idxForT(mv.anchorTime),
      endIdx: idxForT(mv.endTime),
    })),
  };
  const c05 = moveCards(flowy, fp05, { spot: v2 });
  const cTime = moveCards(flowy, fpTime, { spot: v2 });
  assert.equal(cTime.length, c05.length);
  for (let i = 0; i < c05.length; i++) {
    assert.deepEqual(cTime[i].facts, c05[i].facts, `move ${i} (${c05[i].trick})`);
  }
});

test('v1 line: cards from kind + gaps_list/lone_list, fewer facts', () => {
  const v1 = { length_m: 410, moves: v2.line.moves.map((m) => m.slice(0, 5)) };
  const cards = moveCards(v1, null, { spot: v2 });
  assert.equal(cards.length, v1.moves.length);
  assert.equal(cards[0].title, 'Gap · two trees 7.5 m wide, 12 m high');
  assert.ok(cards[0].facts.includes('Fly through heading N (000°)'));
  assert.equal(cards[1].title, 'Orbit · 14 m tree');
  assert.ok(cards[1].facts[0].startsWith('Circle the 14 m tree'));
  assert.equal(cards[6].name, 'Proximity skim');
  assert.ok(cards.every((c) => c.startT == null));
});

test('card times follow the flight path and never go backwards', () => {
  for (const spot of [v2, load('spot-427-360.json')]) {
    const fp = fpFor(spot);
    const cards = moveCards(spot.line, fp, { spot });
    assert.equal(cards.length, fp.moves.length);
    let prev = -Infinity;
    for (const c of cards) {
      assert.ok(Number.isFinite(c.startT) && c.endT >= c.startT, JSON.stringify(c));
      assert.ok(c.startT >= prev);
      assert.ok(c.endS >= c.startS);
      assert.ok(c.endT <= fp.totalTime + 1e-6);
      prev = c.startT;
    }
  }
});

test('line summary: style, moves, length, hardest move', () => {
  assert.equal(lineSummary(v2.line), 'Technical · 7 moves · 410 m · ●●●');
  assert.equal(lineSummary({ length_m: 318, moves: [['gap', 0, 0, 0, 0]] }), '1 move · 320 m');
  assert.equal(lineSummary({ moves: [] }), '');
  // moves outside the 3D tile aren't flown, so they aren't counted
  assert.equal(lineSummary({ moves: [['gap', 0, 0, 10, 0], ['skim', 0, 0, 200, 0]] }, 160), '1 move');
  assert.equal(trickName({ trick: 'power_loop', name: 'Power loop' }, 'cine85'), 'Over the top');
  assert.equal(trickName({ trick: 'power_loop', name: 'Power loop' }, 'freestyle5'), 'Power loop');
});

test('move card CSS: scroll-snap strip, positioning, mobile compact layout, reduced-motion guard', () => {
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.p3d-cards\s*\{[^}]*position:\s*relative/);
  assert.match(css, /\.p3d-cards\s*\{[^}]*scroll-snap-type:\s*x\s+mandatory/);
  assert.match(css, /\.p3d-scrub\.has-cards\s+\.p3d-move-now\s*\{\s*display:\s*none;/);
  assert.doesNotMatch(css, /\.p3d-scrub-slow\b/);
  const mobile = css.slice(css.indexOf('@media (max-width: 820px)'));
  assert.match(mobile, /\.p3d-card\s*\{[^}]*flex:\s*0\s+0\s+100%/);
  assert.match(mobile, /\.p3d-scrub\.has-cards\s+\.p3d-scrub-lbl\s*\{\s*display:\s*none;/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[^\n]*\.p3d-card[^}]*transition:\s*none/);
});
