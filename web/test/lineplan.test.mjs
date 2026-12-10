import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as lineplanMod from '../src/lineplan.js';
const { planWaypoints, isV2Line } = lineplanMod;
import { buildFlightPath, getProfile } from '../src/flightpath.js';

const flatEnv = (extra = {}) => ({
  takeoff: { x: 0, y: 0.3, z: 60 },
  groundAt: () => 0,
  topAt: () => 0,
  deckHeightAt: () => 12,
  findGate: () => null,
  findTree: () => null,
  profile: 'freestyle5',
  ...extra,
});

test('v1 moves are still planned like before (bend, gap, orbit, dive, arch weave, skim)', () => {
  const gateObj = { centre: { x: 10, y: 3.1, z: -20 }, r: 2.5 };
  const lineV1 = {
    score: 10.2,
    length_m: 260,
    moves: [
      ['gap', -2.74, 54.60, 10, 20],
      ['orbit', -2.74, 54.60, 40, 20, [-2.74, 54.60, 25, 25]],
      ['dive', -2.74, 54.60, 60, 0],
      ['arch', -2.74, 54.60, 40, -20],
      ['arch', -2.74, 54.60, 20, -20],
      ['skim', -2.74, 54.60, 0, -20],
    ],
  };

  assert.equal(isV2Line(lineV1), false);
  const plan = planWaypoints(lineV1, flatEnv({
    topAt: (x, z) => (Math.hypot(x - 60, z) < 4 ? 14 : 0),
    findGate: (x, z) => (Math.hypot(x - 10, z + 20) < 6 ? gateObj : null),
    findTree: (x, z) => (Math.hypot(x - 40, z + 20) < 8 ? [-2.74, 54.60, 16, 40, 20] : null),
  }));

  assert.equal(plan.version, 1);
  assert.equal(plan.moves.length, 6);
  // Starts at takeoff + (0, 2, 0)
  assert.deepEqual(
    { x: plan.points[0].x, y: plan.points[0].y, z: plan.points[0].z },
    { x: 0, y: 2.3, z: 60 },
  );
  // v1 gap snaps to gate centre and flags alignToLine: true
  assert.equal(plan.gates.length, 1);
  assert.equal(plan.gates[0].alignToLine, true);
  assert.deepEqual(plan.gates[0].centre, gateObj.centre);
  // Bend inserted before orbit
  assert.ok(plan.points.some((p) => p.tag === 'bend' && p.x === 25 && p.z === -25));
  // v1 orbit produces 13 circle points with radius max(6, 0.45*16) = 7.2
  const orbPts = plan.points.filter((p) => p.tag === 'orbit');
  assert.equal(orbPts.length, 13);
  for (const op of orbPts) {
    assert.ok(Math.abs(Math.hypot(op.x - 40, op.z + 20) - 7.2) < 1e-6);
  }
  // v1 dive goes to top + 10 (24) then pulls out 18 m ahead at ground + 3
  const divePt = plan.points.find((p) => p.tag === 'dive');
  assert.equal(divePt.y, 24);
  // Consecutive arches insert a weave midpoint
  assert.ok(plan.points.some((p) => p.tag === 'weave'));
  // Skim sits at ground + 2
  const skimPt = plan.points.find((p) => p.tag === 'skim');
  assert.equal(skimPt.y, 2);
});

test('v2 gap with axis yields straight approach/exit along axis, clamped centre height, and hoop facing axis', () => {
  const gateObj = { centre: { x: 20, y: 2.5, z: -10 }, r: 2.0 };
  const axis = [0.6, 0.8]; // BNG east=+0.6, north=+0.8 -> 3D (0.6, 0, -0.8)
  const line = {
    v: 2,
    style: 'flowy',
    moves: [
      ['gap', -2.74, 54.60, 20, 10, null, {
        trick: 'gap',
        name: 'Gap',
        diff: 1,
        axis,
        w: 5.5,
        h: 8.0, // 0.45 * 8 = 3.6 -> within [1.5, 4]
        gtype: 'hedge',
      }],
    ],
  };

  const plan = planWaypoints(line, flatEnv({
    groundAt: () => 10,
    findGate: () => gateObj,
    profile: 'freestyle5', // cruise 17 -> L = clamp(25.5, 6, 12) = 12
  }));

  assert.equal(plan.version, 2);
  const pIn = plan.points.find((p) => p.tag === 'gap_in');
  const pCtr = plan.points.find((p) => p.tag === 'gap');
  const pOut = plan.points.find((p) => p.tag === 'gap_out');
  assert.ok(pIn && pCtr && pOut, 'expected gap_in, gap, gap_out');

  // Centre height = ground (10) + clamp(0.45 * 8, 1.5, 4) = 13.6
  assert.ok(Math.abs(pCtr.y - 13.6) < 1e-9);
  assert.ok(Math.abs(pIn.x - (20 - 0.6 * 12)) < 1e-6);
  assert.ok(Math.abs(pIn.z - (-10 - (-0.8) * 12)) < 1e-6);
  assert.ok(Math.abs(pOut.x - (20 + 0.6 * 12)) < 1e-6);
  assert.ok(Math.abs(pOut.z - (-10 + (-0.8) * 12)) < 1e-6);

  // Approach -> centre -> exit are collinear along 3D axis (0.6, 0, -0.8)
  const d1 = { x: pCtr.x - pIn.x, z: pCtr.z - pIn.z };
  const d2 = { x: pOut.x - pCtr.x, z: pOut.z - pCtr.z };
  const l1 = Math.hypot(d1.x, d1.z);
  const l2 = Math.hypot(d2.x, d2.z);
  assert.ok(Math.abs(d1.x / l1 - 0.6) < 1e-6 && Math.abs(d1.z / l1 + 0.8) < 1e-6);
  assert.ok(Math.abs(d2.x / l2 - 0.6) < 1e-6 && Math.abs(d2.z / l2 + 0.8) < 1e-6);

  // Gate uses explicit axis and disables v1 alignGatesToLine
  assert.equal(plan.gates.length, 1);
  assert.equal(plan.gates[0].alignToLine, false);
  assert.ok(Math.abs(plan.gates[0].axis.x - 0.6) < 1e-6);
  assert.ok(Math.abs(plan.gates[0].axis.z + 0.8) < 1e-6);
});

test('v2 gap L scales with profile cruise speed (cine85 -> 9 m)', () => {
  const line = {
    v: 2,
    moves: [
      ['gap', 0, 0, 0, 0, null, { trick: 'gap', name: 'Gap', diff: 1, axis: [1, 0], w: 4, h: 20 }],
    ],
  };
  const plan = planWaypoints(line, flatEnv({ profile: 'cine85' })); // cruise 6 -> 1.5*6 = 9
  const pIn = plan.points.find((p) => p.tag === 'gap_in');
  const pCtr = plan.points.find((p) => p.tag === 'gap');
  const pOut = plan.points.find((p) => p.tag === 'gap_out');
  assert.ok(Math.abs(pCtr.x - pIn.x - 9) < 1e-6);
  assert.ok(Math.abs(pOut.x - pCtr.x - 9) < 1e-6);
  assert.equal(pCtr.y, 4); // clamped at max 4 m above ground=0
});

test('v2 skim plans a 6 m lead-in before from and runs along from -> to at ground + 2', () => {
  const line = {
    v: 2,
    moves: [
      ['skim', 0, 0, 10, 0, null, {
        trick: 'skim',
        name: 'Proximity skim',
        diff: 2,
        from: [0, 0],
        to: [30, 0],
        side: 1,
      }],
    ],
  };
  const plan = planWaypoints(line, flatEnv({ groundAt: (x) => x * 0.1 }));
  const pLead = plan.points.find((p) => p.tag === 'skim_in');
  const skims = plan.points.filter((p) => p.tag === 'skim' || p.tag === 'skim_out');
  assert.ok(pLead);
  assert.ok(Math.abs(pLead.x - (-6)) < 1e-6);
  assert.ok(Math.abs(pLead.y - (-0.6 + 2)) < 1e-6);
  assert.ok(Math.abs(skims[0].x - 0) < 1e-6);
  assert.ok(Math.abs(skims.at(-1).x - 30) < 1e-6);
  for (const s of skims) {
    assert.ok(Math.abs(s.y - (s.x * 0.1 + 2)) < 1e-6);
  }
});

test('v2 orbit enters tangentially around tree with radius max(6, 0.45*h)', () => {
  const line = {
    v: 2,
    moves: [
      ['orbit', 0, 0, 0, 0, null, {
        trick: 'orbit',
        name: 'Orbit',
        diff: 1,
        tree: [0, 0, 20], // rad = max(6, 9) = 9
      }],
    ],
  };
  const plan = planWaypoints(line, flatEnv({ takeoff: { x: 0, y: 0.3, z: 30 } }));
  const orb = plan.points.filter((p) => p.tag === 'orbit');
  assert.ok(orb.length >= 20);
  for (const p of orb) {
    assert.ok(Math.abs(Math.hypot(p.x, p.z) - 9) < 1e-6);
  }
  // Entry vector from start (0, 30) to orb[0] should be perpendicular to radius at orb[0]
  const start = plan.points[0];
  const entry = { x: orb[0].x - start.x, z: orb[0].z - start.z };
  const radial = { x: orb[0].x, z: orb[0].z };
  const cosAng = (entry.x * radial.x + entry.z * radial.z) / (Math.hypot(entry.x, entry.z) * Math.hypot(radial.x, radial.z));
  assert.ok(Math.abs(cosAng) < 0.02, `expected tangential entry (dot ~0), got ${cosAng}`);
  // And aligned with first orbit chord (same direction, not backward)
  const chord = { x: orb[1].x - orb[0].x, z: orb[1].z - orb[0].z };
  const align = (entry.x * chord.x + entry.z * chord.z) / (Math.hypot(entry.x, entry.z) * Math.hypot(chord.x, chord.z));
  assert.ok(align > 0.95, `expected forward tangential alignment, got ${align}`);
});

test('v2 dive goes above crown top + 4 m and down past crown side to ground + 2 m', () => {
  const line = {
    v: 2,
    moves: [
      ['dive', 0, 0, 0, 20, null, {
        trick: 'dive',
        name: 'Dive',
        diff: 1,
        tree: [0, 20, 20],
      }],
    ],
  };
  const plan = planWaypoints(line, flatEnv({ takeoff: { x: 0, y: 0.3, z: 20 } }));
  const divePts = plan.points.filter((p) => p.tag === 'dive' || p.tag === 'dive_out');
  const maxY = Math.max(...divePts.map((p) => p.y));
  const last = divePts.at(-1);
  assert.ok(maxY >= 24 - 1e-6, `expected apex >= crown+4 (24), got ${maxY}`);
  assert.ok(Math.abs(last.y - 2) < 1e-6, `expected pullout at 2 m, got ${last.y}`);
});

test('fixture line-v2.json contains all 3 styles and all 9 trick types and plans cleanly', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/line-v2.json', import.meta.url), 'utf8'));
  assert.equal(fixture.lines.length, 3);
  assert.deepEqual(new Set(fixture.lines.map((l) => l.style)), new Set(['technical', 'flowy', 'beginner']));

  const tricksSeen = new Set();
  for (const line of fixture.lines) {
    assert.equal(line.v, 2);
    for (const m of line.moves) {
      assert.equal(m.length, 7);
      tricksSeen.add(m[6].trick);
    }
    const plan = planWaypoints(line, flatEnv({
      takeoff: { x: fixture.takeoff.dx, y: 0.3, z: -fixture.takeoff.dy },
    }));
    assert.ok(plan.points.length > 10);
    assert.equal(plan.moves.length, line.moves.length);
  }

  for (const expected of ['gap', 'gap_spin', 'orbit', 'power_loop', 'split_s', 'dive', 'skim', 'arch', 'weave']) {
    assert.ok(tricksSeen.has(expected), `fixture missing trick type: ${expected}`);
  }
});

test('v1 orbit entry/exit points are not smoothCurve and fly smoothly within a_lat', () => {
  const lineV1 = {
    moves: [
      ['gap', 0, 0, 10, 20],
      ['orbit', 0, 0, 40, 20, [0, 0, 25, 25]],
      ['dive', 0, 0, 60, 0],
    ],
  };

  for (const profileName of ['freestyle5', 'cine5', 'cine85']) {
    const prof = getProfile(profileName);
    const plan = planWaypoints(lineV1, flatEnv({
      findTree: (x, z) => (Math.hypot(x - 40, z + 20) < 8 ? [0, 0, 16, 40, 20] : null),
      profile: profileName,
    }));
    const orbPts = plan.points.filter((p) => p.tag === 'orbit');
    assert.equal(orbPts.length, 13);
    assert.ok(!orbPts[0].smoothCurve, 'v1 orbit radial entry k=0 must not be smoothCurve');
    assert.ok(!orbPts[12].smoothCurve, 'v1 orbit radial exit k=12 must not be smoothCurve');

    const fp = buildFlightPath(plan, { profile: profileName });
    const orbMove = fp.moves[1];
    const i0 = Math.max(0, orbMove.startIdx - 15);
    const i1 = Math.min(fp.kappa.length - 1, orbMove.endIdx + 15);
    let maxLatAcc = 0;
    for (let i = i0; i <= i1; i++) {
      const ac = fp.speed[i] * fp.speed[i] * fp.kappa[i];
      if (ac > maxLatAcc) maxLatAcc = ac;
    }
    assert.ok(
      maxLatAcc <= prof.a_lat * 1.15,
      `${profileName}: v1 orbit lateral acc ${maxLatAcc.toFixed(2)} > a_lat ${prof.a_lat.toFixed(2)}`,
    );
  }
});

test('mobile scrubber drops colliding tick labels while keeping dots, chips >= 36 px, single-row scrub head, and pre-play fullscreen chips', () => {
  assert.equal(typeof lineplanMod.layoutScrubTicks, 'function', 'layoutScrubTicks must be exported');

  // Realistic v2 technical moves on a narrow 360 px phone rail (~300 px wide)
  const moves = [
    { u: 0.06, label: 'Gap + yaw spin' },
    { u: 0.19, label: 'Power loop' },
    { u: 0.36, label: 'Gap' },
    { u: 0.50, label: 'Split-S' },
    { u: 0.70, label: 'Arch weave' },
    { u: 0.76, label: 'Arch weave' },
    { u: 0.85, label: 'Proximity skim' },
  ];
  const laid = lineplanMod.layoutScrubTicks(moves, 300);
  assert.equal(laid.length, moves.length, 'must keep every tick dot even when labels collide');

  // Verify zero horizontal overlap between any two visible labels on the same row (top or alt)
  for (const rowAlt of [false, true]) {
    const visible = laid.filter((t) => t.showLabel && t.alt === rowAlt);
    for (let i = 1; i < visible.length; i++) {
      assert.ok(
        visible[i - 1].right < visible[i].left,
        `tick labels overlapped on row alt=${rowAlt}: "${visible[i - 1].label}" (${visible[i - 1].right.toFixed(1)}) vs "${visible[i].label}" (${visible[i].left.toFixed(1)})`,
      );
    }
  }
  // At least one of the tightly packed labels at 300 px should be dropped rather than colliding
  assert.ok(laid.some((t) => !t.showLabel), 'expected colliding label to be dropped on narrow 300 px rail');
  // Wide desktop rail (600 px) with well-spaced ticks keeps all labels visible
  const wideLaid = lineplanMod.layoutScrubTicks([
    { u: 0.1, label: 'Gap + yaw spin' },
    { u: 0.5, label: 'Power loop' },
    { u: 0.9, label: 'Proximity skim' },
  ], 600);
  assert.ok(wideLaid.every((t) => t.showLabel), 'expected well-spaced desktop labels to stay visible');

  // Verify mobile CSS rules for chips >= 36 px, single-row scrub head, and pre-play fullscreen chips
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.p3d-scrub-head\s*\{[^}]*flex-wrap:\s*nowrap/, '.p3d-scrub-head must stay on one row');
  const mobileBlock = css.slice(css.indexOf('@media (max-width: 820px)'));
  const chipMatch = mobileBlock.match(/\.p3d-style-chip\s*\{[^}]*min-height:\s*(\d+)px/);
  assert.ok(chipMatch && Number(chipMatch[1]) >= 36, `mobile .p3d-style-chip min-height must be >= 36px, got ${chipMatch?.[1]}`);
  assert.match(mobileBlock, /\.p3d-wrap\.full:not\(\.playing\)\s+\.p3d-full-styles\s*\{[^}]*display:\s*(?:inline-)?flex/, 'fullscreen mobile must show pre-playback style chips');
});

test('v2 skim shifts laterally >= 2.5 m clear of tree crown edges instead of skimming into foliage', () => {
  // Tree line sits at x <= -0.5 (14 m tall) while raw skim runs north along x = 0 (only 0.5 m off edge, side=1 left)
  const treeEdgeTop = (x, z) => (x <= -0.5 && z <= 10 && z >= -40 ? 14 : 0);
  const line = {
    v: 2,
    style: 'technical',
    moves: [
      ['edge', 0, 0, 0, 15, null, {
        trick: 'skim',
        name: 'Proximity skim',
        diff: 2,
        from: [0, 0],
        to: [0, 30],
        side: 1, // edge is on the left (-X when heading north -Z) -> shift +X
      }],
    ],
  };

  const plan = planWaypoints(line, flatEnv({
    takeoff: { x: 4, y: 0.3, z: 20 },
    groundAt: () => 0,
    topAt: treeEdgeTop,
  }));
  const skimPts = plan.points.filter((p) => p.tag === 'skim' || p.tag === 'skim_in' || p.tag === 'skim_out');
  assert.ok(skimPts.length >= 4);
  for (const p of skimPts) {
    assert.ok(p.x >= 2.0 - 1e-6, `expected skim shifted >= 2.5 m from crown edge at x=-0.5 (x >= 2.0), got x=${p.x}`);
    assert.equal(p.y, 2, 'skim should shift laterally clear rather than climbing over the crown');
  }

  // Also test side = -1 (tree line on right, x >= +1.0 when heading north -Z -> shift -X to x <= -1.5)
  const rightEdgeTop = (x, z) => (x >= 1.0 && z <= 10 && z >= -40 ? 12 : 0);
  const lineR = {
    v: 2,
    style: 'technical',
    moves: [
      ['edge', 0, 0, 0, 15, null, {
        trick: 'skim',
        name: 'Proximity skim',
        diff: 2,
        from: [0, 0],
        to: [0, 30],
        side: -1,
      }],
    ],
  };
  const planR = planWaypoints(lineR, flatEnv({
    takeoff: { x: -4, y: 0.3, z: 20 },
    groundAt: () => 0,
    topAt: rightEdgeTop,
  }));
  const skimPtsR = planR.points.filter((p) => p.tag === 'skim' || p.tag === 'skim_in' || p.tag === 'skim_out');
  for (const p of skimPtsR) {
    assert.ok(p.x <= -1.5 + 1e-6, `expected right-edge skim shifted to x <= -1.5, got x=${p.x}`);
    assert.equal(p.y, 2);
  }
});

test('moves without trick data get a plain capitalised name, not the raw kind', async () => {
  const { KIND_NAME } = await import('../src/lineplan.js');
  assert.equal(KIND_NAME.edge, 'Edge run');
  assert.equal(KIND_NAME.wall, 'Wall run');
  assert.equal(KIND_NAME.skim, 'Proximity skim');
});
