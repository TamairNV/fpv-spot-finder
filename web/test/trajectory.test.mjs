import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planWaypoints } from '../src/lineplan.js';
import { buildFlightPath, getProfile } from '../src/flightpath.js';
import { moveCards } from '../src/movecards.js';

const G = 9.81;
const DEG = 180 / Math.PI;
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const angDeg = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * DEG;
const percentile = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0;
};

const lineV2 = JSON.parse(readFileSync(new URL('./fixtures/line-v2.json', import.meta.url), 'utf8'));
const spot427 = JSON.parse(readFileSync(new URL('./fixtures/spot-427-360.json', import.meta.url), 'utf8'));

test('attitude up matches finite-difference acceleration (< 5 deg) and sampleAt p/v/a agree smoothly at 60 Hz', () => {
  const dt = 1 / 60;
  for (const profile of ['freestyle5', 'cine5', 'cine85']) {
    const prof = getProfile(profile);
    const line = lineV2.lines.find((l) => l.style === 'flowy');
    const plan = planWaypoints(line, {
      takeoff: { x: lineV2.takeoff.dx, y: 0.3, z: -lineV2.takeoff.dy },
      groundAt: () => 0,
      topAt: () => 0,
      profile,
    });
    const fp = buildFlightPath(plan, { profile });

    const S = [];
    for (let t = 0; t <= fp.totalTime; t += dt) {
      const sp = fp.sampleAt(t);
      S.push({
        p: { ...sp.position },
        v: { ...sp.velocity },
        a: { ...sp.acceleration },
        up: { ...sp.att.up },
        ov: Boolean(sp.attOverride),
      });
    }

    const tiltErrs = [];
    let maxVelDiff = 0;
    let maxAccDiff = 0;
    for (let i = 2; i < S.length - 2; i++) {
      const c = S[i];
      const vx = (S[i + 1].p.x - S[i - 1].p.x) / (2 * dt);
      const vy = (S[i + 1].p.y - S[i - 1].p.y) / (2 * dt);
      const vz = (S[i + 1].p.z - S[i - 1].p.z) / (2 * dt);
      maxVelDiff = Math.max(maxVelDiff, Math.hypot(vx - c.v.x, vy - c.v.y, vz - c.v.z));

      const ax = (S[i + 2].p.x - 2 * c.p.x + S[i - 2].p.x) / (4 * dt * dt);
      const ay = (S[i + 2].p.y - 2 * c.p.y + S[i - 2].p.y) / (4 * dt * dt);
      const az = (S[i + 2].p.z - 2 * c.p.z + S[i - 2].p.z) / (4 * dt * dt);
      maxAccDiff = Math.max(maxAccDiff, Math.hypot(ax - c.a.x, ay - c.a.y, az - c.a.z));

      const V = Math.hypot(vx, vy, vz);
      const fx = ax + prof.drag * V * vx;
      const fy = ay + G + prof.drag * V * vy;
      const fz = az + prof.drag * V * vz;
      const fl = Math.hypot(fx, fy, fz);
      if (!c.ov && fl > 2.5) {
        tiltErrs.push(angDeg(c.up, { x: fx / fl, y: fy / fl, z: fz / fl }));
      }
    }

    const maxTiltErr = Math.max(...tiltErrs);
    const p95TiltErr = percentile(tiltErrs, 0.95);
    assert.ok(p95TiltErr < 2.0, `${profile}: p95 tilt error ${p95TiltErr.toFixed(2)} deg >= 2 deg`);
    assert.ok(maxTiltErr < 5.0, `${profile}: max tilt error ${maxTiltErr.toFixed(2)} deg >= 5 deg`);
    assert.ok(maxVelDiff < 0.08, `${profile}: Hermite p'(t) vs v(t) mismatch ${maxVelDiff.toFixed(4)} m/s`);
    assert.ok(maxAccDiff < 0.8, `${profile}: Hermite p''(t) vs a(t) mismatch ${maxAccDiff.toFixed(4)} m/s^2`);
  }
});

test('power loop is inverted at the top without 180 deg attitude flips, faster at entry than top', () => {
  const line = {
    v: 2,
    style: 'technical',
    moves: [
      ['orbit', 0, 0, 0, 32, null, {
        trick: 'power_loop',
        name: 'Power loop',
        diff: 2,
        tree: [0, 32, 13],
      }],
      ['skim', 0, 0, 0, 72, null, {
        trick: 'skim',
        name: 'Proximity skim',
        diff: 2,
        from: [0, 62],
        to: [0, 82],
        side: 1,
      }],
    ],
  };
  const topAt = (x, z) => (Math.hypot(x, z + 32) < 3.5 ? 13 : 0);
  const plan = planWaypoints(line, {
    takeoff: { x: 0, y: 0.3, z: 0 },
    groundAt: () => 0,
    topAt,
    profile: 'freestyle5',
  });
  const fp = buildFlightPath(plan, { profile: 'freestyle5', clamp: { groundAt: () => 0, topAt } });
  const mv = fp.moves[0];
  assert.equal(mv.trick, 'power_loop');

  const dt = 1 / 60;
  let minUpY = 1;
  let invSecs = 0;
  let maxRateDeg = 0;
  let maxY = -Infinity;
  let topSpeed = 0;
  let entrySpeed = 0;
  let prev = null;
  for (let t = mv.startTime; t <= mv.endTime; t += dt) {
    const sp = fp.sampleAt(t);
    if (sp.att.up.y < minUpY) minUpY = sp.att.up.y;
    if (sp.att.up.y < -0.3) invSecs += dt;
    if (sp.position.y > maxY) { maxY = sp.position.y; topSpeed = sp.speed; }
    if (t - mv.startTime < 0.5 && sp.speed > entrySpeed) entrySpeed = sp.speed;
    if (prev) {
      const rate = Math.max(angDeg(prev.up, sp.att.up), angDeg(prev.fwd, sp.att.fwd)) / dt;
      if (rate > maxRateDeg) maxRateDeg = rate;
    }
    prev = { up: { ...sp.att.up }, fwd: { ...sp.att.fwd } };
  }

  assert.ok(minUpY < -0.85, `expected inverted top (up.y < -0.85), got ${minUpY.toFixed(3)}`);
  assert.ok(invSecs >= 0.35, `expected >= 0.35 s inverted, got ${invSecs.toFixed(2)} s`);
  assert.ok(maxRateDeg < 450, `unexpected attitude flip / high rate in power loop: ${maxRateDeg.toFixed(1)} deg/s`);
  assert.ok(entrySpeed > topSpeed, `expected entry (${entrySpeed.toFixed(1)}) faster than top (${topSpeed.toFixed(1)})`);
  assert.ok(mv.endTime - mv.startTime <= 5.5, `power loop too slow: ${(mv.endTime - mv.startTime).toFixed(2)} s`);
});

test('body rate, jerk, thrust, and build-time bounds hold on fixtures for freestyle5, cine5, and cine85', () => {
  const limits = {
    freestyle5: { jerk99: 80, maxRate: 720, thrustMax: 4.5 },
    cine5:      { jerk99: 35, maxRate: 400, thrustMax: 2.8 },
    cine85:     { jerk99: 20, maxRate: 400, thrustMax: 2.6 },
  };
  const top427 = (x, z) => {
    for (const l of spot427.lone_list || []) {
      if (Math.hypot(x - l[3], z + l[4]) < 3.5) return l[2];
    }
    return 0;
  };
  const fixtures = [
    ...lineV2.lines.map((line) => ({
      name: `v2/${line.style}`,
      line,
      takeoff: { x: lineV2.takeoff.dx, y: 0.3, z: -lineV2.takeoff.dy },
      topAt: () => 0,
    })),
    ...spot427.lines.map((line) => ({
      name: `427/${line.style}`,
      line,
      takeoff: { x: 0, y: 0.3, z: 0 },
      topAt: top427,
    })),
  ];

  const dt = 1 / 60;
  for (const [profile, lim] of Object.entries(limits)) {
    const prof = getProfile(profile);
    for (const fx of fixtures) {
      // best of 3: a single cold run measures the JIT and whatever else the machine is doing
      let plan, fp, ms = Infinity;
      for (let run = 0; run < 3; run++) {
        const t0 = performance.now();
        plan = planWaypoints(fx.line, {
          takeoff: fx.takeoff,
          groundAt: () => 0,
          topAt: fx.topAt,
          profile,
        });
        fp = buildFlightPath(plan, {
          profile,
          clamp: { groundAt: () => 0, topAt: fx.topAt, gates: plan.gates.map((g) => g.centre) },
        });
        ms = Math.min(ms, performance.now() - t0);
      }
      assert.ok(ms < 50, `${profile} ${fx.name}: build time ${ms.toFixed(1)} ms >= 50 ms`);

      const jerks = [];
      let maxRate = 0;
      let maxThrust = 0;
      let prev = null;
      for (let t = 0; t <= fp.totalTime; t += dt) {
        const sp = fp.sampleAt(t);
        const V = sp.speed;
        const fl = Math.hypot(
          sp.acceleration.x + prof.drag * V * sp.velocity.x,
          sp.acceleration.y + G + prof.drag * V * sp.velocity.y,
          sp.acceleration.z + prof.drag * V * sp.velocity.z,
        );
        maxThrust = Math.max(maxThrust, fl / G);
        if (prev) {
          jerks.push(Math.hypot(
            sp.acceleration.x - prev.a.x,
            sp.acceleration.y - prev.a.y,
            sp.acceleration.z - prev.a.z,
          ) / dt);
          if (sp.trick !== 'gap_spin') {
            const w = Math.max(angDeg(prev.up, sp.att.up), angDeg(prev.fwd, sp.att.fwd)) / dt;
            if (w > maxRate) maxRate = w;
          }
        }
        prev = { a: { ...sp.acceleration }, up: { ...sp.att.up }, fwd: { ...sp.att.fwd } };
      }

      const j99 = percentile(jerks, 0.99);
      assert.ok(j99 <= lim.jerk99, `${profile} ${fx.name}: jerk p99 ${j99.toFixed(1)} > ${lim.jerk99}`);
      assert.ok(maxRate <= lim.maxRate, `${profile} ${fx.name}: maxRate ${maxRate.toFixed(1)} > ${lim.maxRate}`);
      assert.ok(maxThrust <= lim.thrustMax, `${profile} ${fx.name}: thrustMax ${maxThrust.toFixed(2)} g > ${lim.thrustMax}`);
    }
  }
});

test('gates are hit within 0.4 m even with nearby obstacles', () => {
  const line = lineV2.lines.find((l) => l.style === 'flowy');
  const plan = planWaypoints(line, {
    takeoff: { x: lineV2.takeoff.dx, y: 0.3, z: -lineV2.takeoff.dy },
    groundAt: () => 0,
    topAt: () => 0,
    profile: 'freestyle5',
  });
  assert.ok(plan.gates.length >= 2);
  // Place a 12 m obstacle just 4 m beyond the first gate to verify gate centre is never pushed
  const g0 = plan.gates[0].centre;
  const topAt = (x, z) => (Math.hypot(x - (g0.x + 4), z - g0.z) < 2.2 ? 12 : 0);

  for (const profile of ['freestyle5', 'cine5', 'cine85']) {
    const fp = buildFlightPath(plan, {
      profile,
      clamp: { groundAt: () => 0, topAt, gates: plan.gates.map((g) => g.centre) },
    });
    for (const g of plan.gates) {
      let minDist = Infinity;
      for (let t = 0; t <= fp.totalTime; t += 1 / 60) {
        const p = fp.sampleAt(t).position;
        const d = Math.hypot(p.x - g.centre.x, p.y - g.centre.y, p.z - g.centre.z);
        if (d < minDist) minDist = d;
      }
      assert.ok(minDist <= 0.4, `${profile}: missed gate by ${minDist.toFixed(3)} m (> 0.4 m)`);
    }
  }
});

test('flat straight line stays straight with gentle takeoff launch', () => {
  const pts = [
    { x: 0, y: 3, z: 0, tag: 'start', locked: true },
    { x: 60, y: 3, z: 0 },
  ];
  const fp = buildFlightPath(pts, { profile: 'freestyle5' });
  const v0 = fp.sampleAt(0).speed;
  const vMid = fp.sampleAt(fp.totalTime * 0.5).speed;
  assert.ok(v0 >= 1.5 && v0 <= 4.5, `expected gentle launch (~3 m/s), got ${v0.toFixed(2)} m/s`);
  assert.ok(vMid > v0 * 2.5, `expected acceleration to cruise along straight (${v0.toFixed(1)} -> ${vMid.toFixed(1)})`);

  for (let i = 0; i < fp.positions.length; i++) {
    const p = fp.positions[i];
    assert.ok(Math.abs(p.y - 3) < 1e-3, `vertical drift on flat straight: y=${p.y}`);
    assert.ok(Math.abs(p.z) < 1e-3, `lateral drift on flat straight: z=${p.z}`);
  }
});

test('discrete 2 m / 0.5 m terrain steps produce a smooth path with required ground clearance', () => {
  // Staircase terrain: 0.5 m vertical step every 2 m cell up to 6 m, then flat, then down
  const groundAt = (x) => {
    const cell = Math.floor(x / 2);
    if (cell < 5) return 0;
    if (cell < 17) return (cell - 4) * 0.5;
    if (cell < 25) return 6.0;
    if (cell < 37) return Math.max(0, (37 - cell) * 0.5);
    return 0;
  };
  const pts = [
    { x: 0, y: 2, z: 0, tag: 'start', locked: true },
    { x: 90, y: 2, z: 0 },
  ];
  const fp = buildFlightPath(pts, {
    profile: 'freestyle5',
    clamp: { groundAt, topAt: groundAt },
  });

  const jerks = [];
  let minClear = Infinity;
  let prevA = null;
  for (let t = 0; t <= fp.totalTime; t += 1 / 60) {
    const sp = fp.sampleAt(t);
    const g = groundAt(sp.position.x);
    minClear = Math.min(minClear, sp.position.y - g);
    if (prevA) {
      jerks.push(Math.hypot(
        sp.acceleration.x - prevA.x,
        sp.acceleration.y - prevA.y,
        sp.acceleration.z - prevA.z,
      ) * 60);
    }
    prevA = { ...sp.acceleration };
  }
  assert.ok(minClear >= 1.2, `terrain clearance dipped to ${minClear.toFixed(2)} m`);
  assert.ok(percentile(jerks, 0.99) < 40, `terrain steps leaked high jerk: p99=${percentile(jerks, 0.99).toFixed(1)}`);
});

test('sideways dodge goes around a lone tall crown when shorter than climbing over', () => {
  // Tall narrow 18 m lone tree centred at (30, 0), radius 2.5 m -> sideways shift (~5 m) is much shorter than climbing +17 m
  const loneTree = (x, z) => (Math.hypot(x - 30, z) <= 2.5 ? 18 : 0);
  const pts = [
    { x: 0, y: 3, z: 0, tag: 'start', locked: true },
    { x: 60, y: 3, z: 0 },
  ];
  const fp = buildFlightPath(pts, {
    profile: 'freestyle5',
    clamp: { groundAt: () => 0, topAt: loneTree },
  });

  let maxLat = 0;
  let maxY = 0;
  let inside = 0;
  for (let t = 0; t <= fp.totalTime; t += 1 / 60) {
    const p = fp.sampleAt(t).position;
    if (Math.abs(p.z) > maxLat) maxLat = Math.abs(p.z);
    if (p.y > maxY) maxY = p.y;
    if (loneTree(p.x, p.z) > 0 && p.y < loneTree(p.x, p.z)) inside++;
  }
  assert.equal(inside, 0, 'path must stay outside the lone crown');
  assert.ok(maxLat >= 2.5, `expected sideways dodge around lone 18 m crown, got max |z|=${maxLat.toFixed(2)} m`);
  assert.ok(maxY < 14, `expected sideways dodge instead of climbing over 18 m crown, got maxY=${maxY.toFixed(2)} m`);
});

test('cine5 and cine85 replace power_loop and split_s with upright Over the top / Drop turn and update moveCards', () => {
  const tech = lineV2.lines.find((l) => l.style === 'technical');
  for (const profile of ['cine5', 'cine85']) {
    const plan = planWaypoints(tech, {
      takeoff: { x: lineV2.takeoff.dx, y: 0.3, z: -lineV2.takeoff.dy },
      groundAt: () => 0,
      topAt: () => 0,
      profile,
    });
    const fp = buildFlightPath(plan, { profile });

    const tricks = fp.moves.map((m) => m.trick);
    assert.ok(!tricks.includes('power_loop'), `${profile} must not plan power_loop`);
    assert.ok(!tricks.includes('split_s'), `${profile} must not plan split_s`);
    assert.ok(tricks.includes('over_top'), `${profile} should replace power_loop with over_top`);
    assert.ok(tricks.includes('drop_turn'), `${profile} should replace split_s with drop_turn`);

    // Entire flight stays upright (up.y >= 0.5)
    let minUpY = 1;
    for (let t = 0; t <= fp.totalTime; t += 1 / 60) {
      minUpY = Math.min(minUpY, fp.sampleAt(t).att.up.y);
    }
    assert.ok(minUpY >= 0.5, `${profile}: expected upright flight everywhere, got min up.y=${minUpY.toFixed(2)}`);

    // moveCards picks up the honest upright names and instructions
    const cards = moveCards(tech, fp, { spot: lineV2 });
    const overCard = cards.find((c) => c.trick === 'over_top');
    const dropCard = cards.find((c) => c.trick === 'drop_turn');
    assert.ok(overCard && overCard.name === 'Over the top' && overCard.title.startsWith('Over the top'), 'over_top card label');
    assert.ok(dropCard && dropCard.name === 'Drop turn' && dropCard.title.startsWith('Drop turn'), 'drop_turn card label');
    assert.ok(overCard.facts.some((f) => /over the top/i.test(f)), `unexpected over_top facts: ${overCard.facts}`);
    assert.ok(dropCard.facts.some((f) => /bank round/i.test(f)), `unexpected drop_turn facts: ${dropCard.facts}`);
  }
});
