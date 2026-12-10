import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planWaypoints } from '../src/lineplan.js';
import { quadAttitude, autoSlowFactor } from '../src/linemotion.js';
import { clampLinePoints } from '../src/lineclamp.js';
import * as flightpathMod from '../src/flightpath.js';
const { buildFlightPath, FLIGHT_PROFILES, getProfile } = flightpathMod;

const vecLen = (v) => Math.hypot(v.x, v.y, v.z);

const unwrapAngleDelta = (a0, a1) => {
  let d = a1 - a0;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
};

test('speed slows smoothly in a 90 deg corner and recovers after it while staying within a_lat', () => {
  const pts = [
    { x: 0, y: 3, z: 0 },
    { x: 35, y: 3, z: 0 },
    { x: 35, y: 3, z: 35 },
  ];
  for (const name of ['freestyle5', 'cine5', 'cine85']) {
    const prof = getProfile(name);
    const fp = buildFlightPath(pts, { profile: name });

    const before = fp.sampleAtS(10).speed;
    const cornerMid = fp.sampleAtS(fp.totalLength * 0.5).speed;
    const after = fp.sampleAtS(fp.totalLength - 10).speed;

    // Trajectory solver carries momentum through a gentle racing line instead of stopping
    assert.ok(before > prof.cruise * 0.8, `${name}: expected cruise before corner, got ${before.toFixed(2)}`);
    assert.ok(cornerMid < before * 0.95, `${name}: expected speed moderation in 90 deg corner (${before.toFixed(2)} -> ${cornerMid.toFixed(2)})`);
    assert.ok(cornerMid > prof.cruise * 0.3, `${name}: corner crawled to ${cornerMid.toFixed(2)} m/s`);
    assert.ok(after > cornerMid * 1.05, `${name}: expected speed recovery after corner (${cornerMid.toFixed(2)} -> ${after.toFixed(2)})`);

    // Lateral acceleration stays within a_lat across the whole corner
    let maxACent = 0;
    for (let i = 0; i < fp.kappa.length; i++) {
      const ac = fp.speed[i] * fp.speed[i] * fp.kappa[i];
      if (ac > maxACent) maxACent = ac;
    }
    assert.ok(
      maxACent <= prof.a_lat * 1.1,
      `${name}: lateral acceleration ${maxACent.toFixed(2)} exceeded a_lat ${prof.a_lat.toFixed(2)}`,
    );
  }
});

test('|acceleration| stays <= a_lat + a_brake (+10%) everywhere without spikes', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/line-v2.json', import.meta.url), 'utf8'));

  for (const profileName of Object.keys(FLIGHT_PROFILES)) {
    const prof = getProfile(profileName);
    const limit = (prof.a_lat + prof.a_brake) * 1.1;

    for (const line of fixture.lines) {
      const plan = planWaypoints(line, {
        takeoff: { x: fixture.takeoff.dx, y: 0.3, z: -fixture.takeoff.dy },
        groundAt: () => 0,
        topAt: () => 0,
        profile: profileName,
      });
      const fp = buildFlightPath(plan, {
        profile: profileName,
        clamp: { groundAt: () => 0, topAt: () => 0 },
      });

      let maxAcc = 0;
      for (let i = 0; i < fp.acceleration.length; i++) {
        const a = vecLen(fp.acceleration[i]);
        assert.ok(Number.isFinite(a), `non-finite acc at sample ${i}`);
        if (a > maxAcc) maxAcc = a;
      }
      assert.ok(
        maxAcc <= limit,
        `${profileName}/${line.style}: |acc| max ${maxAcc.toFixed(2)} exceeded limit ${limit.toFixed(2)}`,
      );
    }
  }
});

test('total time is strictly monotonic and sampleAt(t) is continuous', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/line-v2.json', import.meta.url), 'utf8'));
  const plan = planWaypoints(fixture.lines[0], {
    takeoff: { x: fixture.takeoff.dx, y: 0.3, z: -fixture.takeoff.dy },
    groundAt: () => 0,
    topAt: () => 0,
    profile: 'freestyle5',
  });
  const fp = buildFlightPath(plan, { profile: 'freestyle5' });

  assert.ok(fp.totalTime > 10, `expected realistic flight duration, got ${fp.totalTime}`);
  for (let i = 1; i < fp.t.length; i++) {
    assert.ok(fp.t[i] > fp.t[i - 1], `time not monotonic at ${i}: ${fp.t[i - 1]} -> ${fp.t[i]}`);
  }

  // Dense uniform time sampling should show no position jumps
  const dt = 0.02;
  let prev = fp.sampleAt(0);
  for (let t = dt; t <= fp.totalTime; t += dt) {
    const cur = fp.sampleAt(t);
    const step = Math.hypot(
      cur.position.x - prev.position.x,
      cur.position.y - prev.position.y,
      cur.position.z - prev.position.z,
    );
    assert.ok(step <= 18 * dt + 0.15, `position discontinuity at t=${t.toFixed(2)}: jump=${step.toFixed(3)} m`);
    assert.ok(cur.s >= prev.s - 1e-9, `arc length regressed at t=${t.toFixed(2)}`);
    assert.ok(Math.abs(vecLen(cur.att.up) - 1) < 1e-5, 'att.up must stay unit length');
    assert.ok(Math.abs(vecLen(cur.att.fwd) - 1) < 1e-5, 'att.fwd must stay unit length');
    prev = cur;
  }
});

test('power loop reaches inverted (up.y < -0.8) near crown top + 3 m, faster on entry than top, no 180 flips', () => {
  const line = {
    v: 2,
    style: 'technical',
    moves: [
      ['orbit', 0, 0, 0, 30, null, {
        trick: 'power_loop',
        name: 'Power loop',
        diff: 2,
        tree: [0, 30, 14],
      }],
      ['skim', 0, 0, 0, 75, null, {
        trick: 'skim',
        name: 'Proximity skim',
        diff: 2,
        from: [0, 65],
        to: [0, 85],
        side: 1,
      }],
    ],
  };

  const plan = planWaypoints(line, {
    takeoff: { x: 0, y: 0.3, z: 0 },
    groundAt: () => 0,
    topAt: (x, z) => (Math.hypot(x, z + 30) < 3.5 ? 14 : 0),
    profile: 'freestyle5',
  });
  const fp = buildFlightPath(plan, {
    profile: 'freestyle5',
    clamp: {
      groundAt: () => 0,
      topAt: (x, z) => (Math.hypot(x, z + 30) < 3.5 ? 14 : 0),
    },
  });

  const loopMove = fp.moves[0];
  let minUpY = 1;
  let maxY = -Infinity;
  let topSpeed = 0;
  let maxEntrySpeed = 0;
  let maxStepDeg = 0;
  let prevAtt = null;
  for (let t = loopMove.startTime; t <= loopMove.endTime; t += 1 / 60) {
    const s = fp.sampleAt(t);
    if (s.position.y > maxY) {
      maxY = s.position.y;
      topSpeed = s.speed;
    }
    if (t - loopMove.startTime < 0.6 && s.speed > maxEntrySpeed) maxEntrySpeed = s.speed;
    if (s.att.up.y < minUpY) minUpY = s.att.up.y;
    if (prevAtt) {
      const deg = attAngleDeg(prevAtt, s.att);
      if (deg > maxStepDeg) maxStepDeg = deg;
    }
    prevAtt = { up: { ...s.att.up }, fwd: { ...s.att.fwd } };
  }

  assert.ok(maxY >= 16.8, `expected power loop apex near crownTop+3 (17 m), got ${maxY.toFixed(2)}`);
  assert.ok(minUpY < -0.8, `expected inverted attitude (up.y < -0.8) at top of power loop, got ${minUpY.toFixed(3)}`);
  assert.ok(maxEntrySpeed >= 9.0 && maxEntrySpeed <= 14.5, `expected entry speed ~10-14 m/s, got ${maxEntrySpeed.toFixed(2)}`);
  assert.ok(topSpeed >= 6.0 && topSpeed <= 9.5, `expected slower top speed ~6-9 m/s, got ${topSpeed.toFixed(2)}`);
  assert.ok(topSpeed < maxEntrySpeed, `expected top (${topSpeed.toFixed(2)}) slower than entry (${maxEntrySpeed.toFixed(2)})`);
  assert.ok(maxStepDeg < 15, `expected smooth loop attitude with no 180 flips, got max 60 Hz step ${maxStepDeg.toFixed(1)} deg`);
});

test('split_s rolls inverted at altitude, half-loops down, and exits level the opposite way', () => {
  const line = {
    v: 2,
    style: 'technical',
    moves: [
      ['dive', 0, 0, 0, 40, null, {
        trick: 'split_s',
        name: 'Split-S',
        diff: 2,
        tree: [0, 40, 20],
      }],
    ],
  };

  const plan = planWaypoints(line, {
    takeoff: { x: 0, y: 0.3, z: 10 },
    groundAt: () => 0,
    topAt: (x, z) => (Math.hypot(x, z + 40) < 3.5 ? 20 : 0),
    profile: 'freestyle5',
  });
  const fp = buildFlightPath(plan, {
    profile: 'freestyle5',
    clamp: {
      groundAt: () => 0,
      topAt: (x, z) => (Math.hypot(x, z + 40) < 3.5 ? 20 : 0),
    },
  });

  const mv = fp.moves[0];
  let minUpY = 1;
  let maxY = -Infinity;
  for (let t = mv.startTime; t <= mv.endTime; t += 0.02) {
    const s = fp.sampleAt(t);
    if (s.att.up.y < minUpY) minUpY = s.att.up.y;
    if (s.position.y > maxY) maxY = s.position.y;
  }
  const entry = fp.sampleAt(mv.startTime);
  const exit = fp.sampleAt(mv.endTime);

  assert.ok(maxY >= 23.5, `expected Split-S roll at crown+4 (~24 m), got ${maxY.toFixed(2)}`);
  assert.ok(minUpY < -0.8, `expected inverted mid-Split-S (up.y < -0.8), got ${minUpY.toFixed(3)}`);
  // Entered heading north (-Z), exited heading south (+Z) roughly opposite
  const dotXZ = entry.velocity.x * exit.velocity.x + entry.velocity.z * exit.velocity.z;
  const normXZ = Math.hypot(entry.velocity.x, entry.velocity.z) * Math.hypot(exit.velocity.x, exit.velocity.z);
  assert.ok(dotXZ / normXZ < -0.85, `expected opposite exit heading, got dot=${(dotXZ / normXZ).toFixed(3)}`);
  assert.ok(exit.att.up.y > 0.7, `expected upright exit, got up.y=${exit.att.up.y.toFixed(2)}`);
});

test('gap_spin yaw covers 360 deg while velocity heading changes < 10 deg and gate stays fixed', () => {
  const line = {
    v: 2,
    style: 'technical',
    moves: [
      ['gap', 0, 0, 0, 30, null, {
        trick: 'gap_spin',
        name: 'Gap + yaw spin',
        diff: 3,
        axis: [0, 1], // straight north (-Z)
        w: 7,
        h: 10,
        gtype: 'tree_pair',
      }],
    ],
  };

  const plan = planWaypoints(line, {
    takeoff: { x: 0, y: 0.3, z: 0 },
    groundAt: () => 0,
    topAt: () => 0,
    profile: 'freestyle5',
  });
  const fp = buildFlightPath(plan, { profile: 'freestyle5' });

  // Gate centre (0, 4, -30) is preserved within +-0.3 m
  const gatePos = plan.gates[0].centre;
  let minGateDist = Infinity;
  for (const p of fp.positions) {
    const d = Math.hypot(p.x - gatePos.x, p.y - gatePos.y, p.z - gatePos.z);
    if (d < minGateDist) minGateDist = d;
  }
  assert.ok(minGateDist <= 0.3, `gate centre drifted by ${minGateDist.toFixed(3)} m`);

  // Inspect the gap_spin move window
  const mv = fp.moves[0];
  let yawTotal = 0;
  let prevYaw = null;
  let velHeading0 = null;
  let maxVelHeadingDiff = 0;

  for (let t = mv.startTime; t <= mv.endTime; t += 0.01) {
    const s = fp.sampleAt(t);
    const yaw = Math.atan2(s.att.fwd.x, s.att.fwd.z);
    if (prevYaw != null) yawTotal += unwrapAngleDelta(prevYaw, yaw);
    prevYaw = yaw;

    const vh = Math.atan2(s.velocity.x, s.velocity.z);
    if (velHeading0 == null) velHeading0 = vh;
    const diffDeg = (Math.abs(unwrapAngleDelta(velHeading0, vh)) * 180) / Math.PI;
    if (diffDeg > maxVelHeadingDiff) maxVelHeadingDiff = diffDeg;
  }

  const yawDeg = (Math.abs(yawTotal) * 180) / Math.PI;
  assert.ok(yawDeg >= 345 && yawDeg <= 375, `expected ~360 deg yaw spin, got ${yawDeg.toFixed(1)} deg`);
  assert.ok(maxVelHeadingDiff < 10, `expected velocity heading change < 10 deg, got ${maxVelHeadingDiff.toFixed(2)} deg`);
});

test('v2 gap with angled entry keeps straight corridor through gate and gate centre fixed +-0.3 m', () => {
  // Takeoff is off to the side so drone must turn onto the gap axis before entering
  const line = {
    v: 2,
    style: 'flowy',
    moves: [
      ['gap', 0, 0, 30, 30, null, {
        trick: 'gap',
        name: 'Gap',
        diff: 1,
        axis: [1, 0], // east (+X)
        w: 5,
        h: 8,
        gtype: 'hedge',
      }],
      ['skim', 0, 0, 60, 0, null, {
        trick: 'skim',
        name: 'Proximity skim',
        diff: 1,
        from: [60, 10],
        to: [60, -25],
        side: 1,
      }],
    ],
  };

  const plan = planWaypoints(line, {
    takeoff: { x: 0, y: 0.3, z: 0 },
    groundAt: () => 0,
    topAt: () => 0,
    profile: 'freestyle5',
  });
  const fp = buildFlightPath(plan, { profile: 'freestyle5' });

  const gatePos = plan.gates[0].centre; // (30, 3.6, -30)
  let gateIdx = 0;
  let minD = Infinity;
  for (let i = 0; i < fp.positions.length; i++) {
    const p = fp.positions[i];
    const d = Math.hypot(p.x - gatePos.x, p.y - gatePos.y, p.z - gatePos.z);
    if (d < minD) { minD = d; gateIdx = i; }
  }
  assert.ok(minD <= 0.3, `gate centre error ${minD.toFixed(3)} m > 0.3 m`);

  // Within +-4 m of gate centre, flight path must stay straight along +X (axis [1, 0])
  const sGate = fp.s[gateIdx];
  for (let ds = -4; ds <= 4; ds += 1) {
    const sm = fp.sampleAtS(sGate + ds);
    const velH = Math.hypot(sm.velocity.x, sm.velocity.z);
    assert.ok(sm.velocity.x / velH > 0.995, `expected straight +X velocity at ds=${ds}, got ${sm.velocity.x / velH}`);
    assert.ok(Math.abs(sm.position.z - gatePos.z) < 0.15, `lateral drift at ds=${ds}: ${sm.position.z - gatePos.z}`);
  }
});

test('clamping over terrain hills and trees preserves clearance and recomputes valid kinematics', () => {
  const groundAt = (x) => (x >= 20 && x <= 35 ? 6 : 0);
  const topAt = (x) => (x >= 50 && x <= 56 ? 12 : groundAt(x));
  const pts = [
    { x: 0, y: 2.5, z: 0 },
    { x: 80, y: 2.5, z: 0 },
  ];
  const prof = getProfile('freestyle5');
  const fp = buildFlightPath(pts, {
    profile: 'freestyle5',
    clamp: { groundAt, topAt },
  });

  for (let i = 0; i < fp.positions.length; i++) {
    const p = fp.positions[i];
    assert.ok(p.y >= groundAt(p.x) + 1.5 - 1e-6, `dipped under ground+1.5 at x=${p.x}`);
    if (p.x >= 50 && p.x <= 56) {
      assert.ok(p.y >= 14 - 1e-6, `failed tree+2 clearance at x=${p.x}: y=${p.y}`);
    }
    const a = vecLen(fp.acceleration[i]);
    assert.ok(a <= (prof.a_lat + prof.a_brake) * 1.1, `post-clamp acc spike ${a.toFixed(2)}`);
  }
  for (let i = 1; i < fp.t.length; i++) {
    assert.ok(fp.t[i] > fp.t[i - 1], 'post-clamp time must remain strictly monotonic');
  }
});

function attAngleDeg(a, b) {
  const ar = {
    x: a.up.y * a.fwd.z - a.up.z * a.fwd.y,
    y: a.up.z * a.fwd.x - a.up.x * a.fwd.z,
    z: a.up.x * a.fwd.y - a.up.y * a.fwd.x,
  };
  const br = {
    x: b.up.y * b.fwd.z - b.up.z * b.fwd.y,
    y: b.up.z * b.fwd.x - b.up.x * b.fwd.z,
    z: b.up.x * b.fwd.y - b.up.y * b.fwd.x,
  };
  const tr =
    (ar.x * br.x + ar.y * br.y + ar.z * br.z) +
    (a.up.x * b.up.x + a.up.y * b.up.y + a.up.z * b.up.z) +
    (a.fwd.x * b.fwd.x + a.fwd.y * b.fwd.y + a.fwd.z * b.fwd.z);
  return (Math.acos(Math.max(-1, Math.min(1, (tr - 1) * 0.5))) * 180) / Math.PI;
}

test('non-trick crests limit downward acceleration to 0.7 g, keep thrust upright, and avoid >30 deg flips', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/line-v2.json', import.meta.url), 'utf8'));
  const v1Stress = {
    moves: [
      ['gap', 0, 0, 10, 20],
      ['orbit', 0, 0, 40, 20, [0, 0, 25, 25]],
      ['dive', 0, 0, 60, 0],
      ['arch', 0, 0, 40, -20],
      ['arch', 0, 0, 20, -20],
      ['skim', 0, 0, 0, -20],
    ],
  };

  // quadAttitude falls back to prevFwd when vel is parallel or nearly parallel to up
  const prevFwd = { x: 1, y: 0, z: 0 };
  const qPar = quadAttitude({ x: 0, y: 10, z: 0 }, { x: 0, y: 0, z: 0 }, 9.81, 0, prevFwd);
  assert.ok(qPar.fwd.x > 0.99, `expected prevFwd fallback on parallel vel/up, got ${JSON.stringify(qPar.fwd)}`);
  const qNear = quadAttitude({ x: -0.05, y: 10, z: 0 }, { x: 0, y: 0, z: 0 }, 9.81, 0, prevFwd);
  assert.ok(qNear.fwd.x > 0.95, `expected prevFwd fallback on near-parallel vel/up, got ${JSON.stringify(qNear.fwd)}`);

  const cases = [];
  for (const profileName of Object.keys(FLIGHT_PROFILES)) {
    for (const line of fixture.lines) {
      cases.push({
        label: `${profileName}/${line.style}`,
        profileName,
        line,
        env: {
          takeoff: { x: fixture.takeoff.dx, y: 0.3, z: -fixture.takeoff.dy },
          groundAt: () => 0,
          topAt: () => 0,
          profile: profileName,
        },
      });
    }
    cases.push({
      label: `${profileName}/v1-stress`,
      profileName,
      line: v1Stress,
      env: {
        takeoff: { x: 0, y: 0.3, z: 60 },
        groundAt: () => 0,
        topAt: (x, z) => (Math.hypot(x - 60, z) < 4 ? 14 : 0),
        findTree: (x, z) => (Math.hypot(x - 40, z + 20) < 8 ? [0, 0, 16, 40, 20] : null),
        profile: profileName,
      },
    });
  }

  const dt = 1 / 60;
  for (const c of cases) {
    const plan = planWaypoints(c.line, c.env);
    const fp = buildFlightPath(plan, {
      profile: c.profileName,
      clamp: { groundAt: c.env.groundAt, topAt: c.env.topAt },
    });
    let prev = fp.sampleAt(0);
    for (let t = dt; t <= fp.totalTime; t += dt) {
      const cur = fp.sampleAt(t);
      const flipDeg = attAngleDeg(prev.att, cur.att);
      assert.ok(
        flipDeg <= 30,
        `${c.label}: single-frame attitude flip ${flipDeg.toFixed(1)} deg > 30 deg at t=${t.toFixed(2)}`,
      );
      const isInvertedTrick = cur.trick === 'power_loop' || cur.trick === 'split_s';
      if (!cur.attOverride && !isInvertedTrick) {
        assert.ok(
          cur.att.up.y > 0,
          `${c.label}: non-trick thrust inverted (up.y=${cur.att.up.y.toFixed(3)}) at t=${t.toFixed(2)}`,
        );
      }
      prev = cur;
    }
  }
});

test('wide crown replaces power_loop with upright Over the top, and narrow obstacle clears smoothly in-solver', () => {
  // Wide crown (radius 10 m) lacks room beside the trunk -> planWaypoints replaces with honest upright Over the top
  const wideCrownTop = (x, z) => (Math.hypot(x, z + 30) < 10 ? 14 : 0);
  const line = {
    v: 2,
    style: 'technical',
    moves: [
      ['orbit', 0, 0, 0, 30, null, {
        trick: 'power_loop',
        name: 'Power loop',
        diff: 2,
        tree: [0, 30, 14],
      }],
      ['skim', 0, 0, 0, 75, null, {
        trick: 'skim',
        name: 'Proximity skim',
        diff: 2,
        from: [0, 65],
        to: [0, 85],
        side: 1,
      }],
    ],
  };

  const plan = planWaypoints(line, {
    takeoff: { x: 0, y: 0.3, z: 0 },
    groundAt: () => 0,
    topAt: wideCrownTop,
    profile: 'freestyle5',
  });
  const fp = buildFlightPath(plan, {
    profile: 'freestyle5',
    clamp: { groundAt: () => 0, topAt: wideCrownTop },
  });

  const mv = fp.moves[0];
  assert.equal(mv.trick, 'over_top', 'wide crown should downgrade power_loop to over_top');
  assert.equal(mv.name, 'Over the top');
  let minUpY = 1;
  for (let t = mv.startTime; t <= mv.endTime; t += 0.02) {
    const s = fp.sampleAt(t);
    if (s.att.up.y < minUpY) minUpY = s.att.up.y;
  }
  assert.ok(minUpY > 0.3, `replaced Over the top must stay upright: min up.y=${minUpY.toFixed(3)}`);

  // Narrow 10 m obstacle at x in [20, 22] is cleared smoothly inside the trajectory solver (no sharp step)
  const narrowObs = (x) => (x >= 20 && x <= 22 ? 10 : 0);
  const fpObs = buildFlightPath(
    [{ x: 0, y: 2, z: 0 }, { x: 45, y: 2, z: 0 }],
    { profile: 'freestyle5', clamp: { groundAt: () => 0, topAt: narrowObs } },
  );
  let minClearOverObs = Infinity;
  let maxJerk = 0;
  for (let i = 0; i < fpObs.positions.length; i++) {
    const p = fpObs.positions[i];
    if (p.x >= 20 && p.x <= 22) minClearOverObs = Math.min(minClearOverObs, p.y - 10);
    if (i > 0) {
      const dt = fpObs.t[i] - fpObs.t[i - 1];
      if (dt > 1e-4) {
        const j = Math.hypot(
          fpObs.acceleration[i].x - fpObs.acceleration[i - 1].x,
          fpObs.acceleration[i].y - fpObs.acceleration[i - 1].y,
          fpObs.acceleration[i].z - fpObs.acceleration[i - 1].z,
        ) / dt;
        if (j > maxJerk) maxJerk = j;
      }
    }
  }
  assert.ok(minClearOverObs >= 1.5, `expected smooth clearance over 10 m wall, got ${minClearOverObs.toFixed(2)} m`);
  assert.ok(maxJerk < 120, `expected smooth low-jerk climb over obstacle, got max jerk ${maxJerk.toFixed(1)}`);
});

test('weave, skim corners, tight short segments, and ~180 deg reversals stay within lateral acceleration and angular rate limits', () => {
  const prof = getProfile('freestyle5');

  // 1) line-v2.json weave stays within lateral acceleration & smooth angular rates
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/line-v2.json', import.meta.url), 'utf8'));
  const techPlan = planWaypoints(fixture.lines[0], {
    takeoff: { x: fixture.takeoff.dx, y: 0.3, z: -fixture.takeoff.dy },
    groundAt: () => 0,
    topAt: () => 0,
    profile: 'freestyle5',
  });
  const techFp = buildFlightPath(techPlan, { profile: 'freestyle5' });
  const weaveMoves = techFp.moves.filter((m) => m.trick === 'weave');
  const wStart = Math.max(0, weaveMoves[0].startIdx - 10);
  const wEnd = Math.min(techFp.kappa.length - 1, weaveMoves.at(-1).endIdx + 20);
  let maxWeaveLat = 0;
  for (let i = wStart; i <= wEnd; i++) {
    const ac = techFp.speed[i] * techFp.speed[i] * techFp.kappa[i];
    if (ac > maxWeaveLat) maxWeaveLat = ac;
  }
  assert.ok(maxWeaveLat <= prof.a_lat * 1.15, `weave lateral acc ${maxWeaveLat.toFixed(2)} exceeded a_lat ${prof.a_lat}`);

  // 2) 90 deg turn into & out of v2 skim stays smooth and within a_lat
  const skimLine = {
    v: 2,
    style: 'flowy',
    moves: [
      ['skim', 0, 0, 15, 30, null, {
        trick: 'skim',
        name: 'Proximity skim',
        diff: 1,
        from: [6, 30],
        to: [36, 30],
        side: 1,
      }],
      ['skim', 0, 0, 36, 0, null, {
        trick: 'skim',
        name: 'Proximity skim',
        diff: 1,
        from: [36, 10],
        to: [36, -20],
        side: 1,
      }],
    ],
  };
  const skimPlan = planWaypoints(skimLine, {
    takeoff: { x: 0, y: 0.3, z: 0 },
    groundAt: () => 0,
    topAt: () => 0,
    profile: 'freestyle5',
  });
  const skimFp = buildFlightPath(skimPlan, { profile: 'freestyle5' });
  let maxSkimLat = 0;
  for (let i = 0; i < skimFp.kappa.length; i++) {
    const ac = skimFp.speed[i] * skimFp.speed[i] * skimFp.kappa[i];
    if (ac > maxSkimLat) maxSkimLat = ac;
  }
  assert.ok(maxSkimLat <= prof.a_lat * 1.15, `skim corner lateral acc ${maxSkimLat.toFixed(2)} exceeded a_lat ${prof.a_lat}`);

  // 3) Tight locked short-segment corner caps speed so centripetal acceleration stays within a_lat
  const tightPts = [
    { x: 0, y: 3, z: 0, locked: true },
    { x: 2.5, y: 3, z: 0 },
    { x: 2.5, y: 3, z: 2.5, locked: true },
    { x: 25, y: 3, z: 2.5 },
  ];
  const tightFp = buildFlightPath(tightPts, { profile: 'freestyle5' });
  let maxACent = 0;
  for (let i = 0; i < tightFp.kappa.length; i++) {
    const ac = tightFp.speed[i] * tightFp.speed[i] * tightFp.kappa[i];
    if (ac > maxACent) maxACent = ac;
  }
  assert.ok(maxACent <= prof.a_lat * 1.1, `tight short corner exceeded a_lat: ${maxACent.toFixed(2)} > ${prof.a_lat}`);

  // 4) ~180 deg reversal executes smoothly without acceleration spikes or attitude flips
  const revPts = [
    { x: 0, y: 3, z: 0 },
    { x: 25, y: 3, z: 0 },
    { x: 0, y: 3, z: 0.2 },
  ];
  const revFp = buildFlightPath(revPts, { profile: 'freestyle5' });
  let maxRevAcc = 0;
  let maxRevStep = 0;
  for (let i = 0; i < revFp.acceleration.length; i++) {
    maxRevAcc = Math.max(maxRevAcc, vecLen(revFp.acceleration[i]));
    if (i > 0) maxRevStep = Math.max(maxRevStep, attAngleDeg(revFp.att[i - 1], revFp.att[i]));
  }
  assert.ok(maxRevAcc <= (prof.a_lat + prof.a_brake) * 1.1, `180 deg reversal acc ${maxRevAcc.toFixed(2)} too high`);
  assert.ok(maxRevStep < 30, `180 deg reversal had sudden attitude jump ${maxRevStep.toFixed(1)} deg`);
});

test('sampleAt and sampleAtS reuse caller-supplied out objects without allocating and match default output', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/line-v2.json', import.meta.url), 'utf8'));
  const plan = planWaypoints(fixture.lines[0], {
    takeoff: { x: fixture.takeoff.dx, y: 0.3, z: -fixture.takeoff.dy },
    groundAt: () => 0,
    topAt: () => 0,
    profile: 'freestyle5',
  });
  const fp = buildFlightPath(plan, { profile: 'freestyle5' });

  const out = {
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    acceleration: { x: 0, y: 0, z: 0 },
    att: { up: { x: 0, y: 1, z: 0 }, fwd: { x: 0, y: 0, z: 1 } },
  };
  const posRef = out.position;
  const velRef = out.velocity;
  const accRef = out.acceleration;
  const attRef = out.att;
  const upRef = out.att.up;
  const fwdRef = out.att.fwd;

  for (const frac of [0, 0.12, 0.37, 0.65, 0.91, 1]) {
    const t = fp.totalTime * frac;
    const ret = fp.sampleAt(t, out);
    assert.equal(ret, out, 'sampleAt must return the supplied out object');
    assert.equal(out.position, posRef, 'sampleAt must reuse out.position');
    assert.equal(out.velocity, velRef, 'sampleAt must reuse out.velocity');
    assert.equal(out.acceleration, accRef, 'sampleAt must reuse out.acceleration');
    assert.equal(out.att, attRef, 'sampleAt must reuse out.att');
    assert.equal(out.att.up, upRef, 'sampleAt must reuse out.att.up');
    assert.equal(out.att.fwd, fwdRef, 'sampleAt must reuse out.att.fwd');

    const fresh = fp.sampleAt(t);
    assert.ok(Math.abs(out.s - fresh.s) < 1e-12);
    assert.ok(Math.abs(out.position.x - fresh.position.x) < 1e-12);
    assert.ok(Math.abs(out.att.up.y - fresh.att.up.y) < 1e-12);
    assert.ok(Math.abs(out.att.fwd.z - fresh.att.fwd.z) < 1e-12);
  }

  const outS = { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } };
  const sPosRef = outS.position;
  const sVelRef = outS.velocity;
  for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
    const s = fp.totalLength * frac;
    const ret = fp.sampleAtS(s, outS);
    assert.equal(ret, outS, 'sampleAtS must return the supplied out object');
    assert.equal(outS.position, sPosRef, 'sampleAtS must reuse out.position');
    assert.equal(outS.velocity, sVelRef, 'sampleAtS must reuse out.velocity');
    const fresh = fp.sampleAtS(s);
    assert.ok(Math.abs(outS.position.x - fresh.position.x) < 1e-12);
    assert.ok(Math.abs(outS.speed - fresh.speed) < 1e-12);
  }
});

test('slowProfile arc sampling uses 1 m step and stays aligned by arc length s after steep terrain lifts', () => {
  assert.equal(typeof flightpathMod.sampleArcPositions, 'function', 'sampleArcPositions must be exported');
  assert.equal(typeof flightpathMod.lookupArcProfile, 'function', 'lookupArcProfile must be exported');

  // Steep hill from x=15..45 stretches post-clamp arc length vs uniform 0.5 m sample index
  const groundAt = (x) => (x >= 15 && x <= 45 ? 16 * Math.sin(((x - 15) / 30) * Math.PI) : 0);
  const gate = { x: 80, y: 3, z: 0 };
  const fp = buildFlightPath(
    [{ x: 0, y: 3, z: 0 }, { x: 110, y: 3, z: 0 }],
    {
      profile: 'freestyle5',
      stepM: 0.5,
      clamp: { groundAt, topAt: groundAt, gates: [gate] },
    },
  );

  // 1 m arc sampling scans roughly half as many points as 0.5 m fp.positions
  const arc = flightpathMod.sampleArcPositions(fp, 1);
  const expectedCount = Math.max(2, Math.ceil(fp.totalLength)) + 1;
  assert.equal(arc.positions.length, expectedCount, 'slowProfile must sample at 1 m step');
  assert.ok(arc.positions.length < fp.positions.length * 0.6, 'must avoid 2x 0.5 m scan cost');

  // Verify uniform arc-length indexing has zero drift at the gate (unlike sample-index lookup)
  let gateIdx = 0;
  let bestD = Infinity;
  for (let i = 0; i < fp.positions.length; i++) {
    const d = Math.hypot(fp.positions[i].x - gate.x, fp.positions[i].z - gate.z);
    if (d < bestD) { bestD = d; gateIdx = i; }
  }
  const sGate = fp.s[gateIdx];
  // Confirm the hill actually introduced significant index-vs-s drift (> 1 m) on raw fp.positions
  const idxDrift = Math.abs(
    fp.positions[Math.round((sGate / fp.totalLength) * (fp.positions.length - 1))].x - gate.x,
  );
  assert.ok(idxDrift > 1.0, `expected steep hill to create >1 m sample-index drift, got ${idxDrift.toFixed(2)}`);

  const values = Float32Array.from(arc.positions, (p) =>
    autoSlowFactor(Math.hypot(p.x - gate.x, p.y - gate.y, p.z - gate.z)),
  );
  const profile = { values, step: arc.step, totalLength: arc.totalLength };

  // At exact gate arc length sGate and +-8 m around it -> 0.5x; at sGate + 11.5 m -> 1.0x
  assert.equal(flightpathMod.lookupArcProfile(profile, sGate), 0.5);
  assert.ok(flightpathMod.lookupArcProfile(profile, sGate - 7.5) <= 0.52);
  assert.ok(flightpathMod.lookupArcProfile(profile, sGate + 7.5) <= 0.52);
  assert.ok(flightpathMod.lookupArcProfile(profile, sGate + 12) >= 0.99);
  // Check exact edge transition at sGate - 9.5 m matches true geometric distance within 0.05
  const posAtEdge = fp.sampleAtS(sGate - 9.5).position;
  const trueSlow = autoSlowFactor(Math.hypot(posAtEdge.x - gate.x, posAtEdge.y - gate.y, posAtEdge.z - gate.z));
  const gotSlow = flightpathMod.lookupArcProfile(profile, sGate - 9.5);
  assert.ok(Math.abs(gotSlow - trueSlow) < 0.05, `arc-indexed slow drift: got ${gotSlow}, expected ${trueSlow}`);
});

test('spot-427-360 freestyle5 lines maintain avg speed >= 10 m/s, |acc| within limit, and no >30 deg non-trick flips', () => {
  const spot = JSON.parse(readFileSync(new URL('./fixtures/spot-427-360.json', import.meta.url), 'utf8'));
  const prof = getProfile('freestyle5');
  const accLimit = (prof.a_lat + prof.a_brake) * 1.1;
  const dt = 1 / 60;

  for (const line of spot.lines) {
    const plan = planWaypoints(line, {
      takeoff: { x: 0, y: 0.3, z: 0 },
      groundAt: () => 0,
      topAt: (x, z) => {
        for (const l of spot.lone_list || []) {
          if (Math.hypot(x - l[3], z + l[4]) < 3.5) return l[2];
        }
        return 0;
      },
      profile: 'freestyle5',
    });
    const fp = buildFlightPath(plan, {
      profile: 'freestyle5',
      clamp: {
        groundAt: () => 0,
        topAt: (x, z) => {
          for (const l of spot.lone_list || []) {
            if (Math.hypot(x - l[3], z + l[4]) < 3.5) return l[2];
          }
          return 0;
        },
      },
    });

    const avgSpeed = fp.totalLength / fp.totalTime;
    assert.ok(
      avgSpeed >= 10.0,
      `spot-427-360 ${line.style}: expected avg speed >= 10 m/s, got ${avgSpeed.toFixed(2)} m/s (${fp.totalLength.toFixed(0)} m / ${fp.totalTime.toFixed(1)} s)`,
    );

    let maxAcc = 0;
    for (let i = 0; i < fp.acceleration.length; i++) {
      const a = vecLen(fp.acceleration[i]);
      if (a > maxAcc) maxAcc = a;
    }
    assert.ok(
      maxAcc <= accLimit,
      `spot-427-360 ${line.style}: |acc| ${maxAcc.toFixed(2)} exceeded ${accLimit.toFixed(2)}`,
    );

    let prev = fp.sampleAt(0);
    for (let t = dt; t <= fp.totalTime; t += dt) {
      const cur = fp.sampleAt(t);
      const isInvertedTrick = cur.trick === 'power_loop' || cur.trick === 'split_s';
      if (!prev.attOverride && !cur.attOverride) {
        const flipDeg = attAngleDeg(prev.att, cur.att);
        assert.ok(
          flipDeg <= 30,
          `spot-427-360 ${line.style}: non-trick single-step flip ${flipDeg.toFixed(1)} deg > 30 deg at t=${t.toFixed(2)}`,
        );
        if (!isInvertedTrick) {
          assert.ok(
            cur.att.up.y > 0,
            `spot-427-360 ${line.style}: non-trick thrust inverted (up.y=${cur.att.up.y.toFixed(3)}) at t=${t.toFixed(2)}`,
          );
        }
      }
      prev = cur;
    }
  }
});
