// Pure flight path builder and time/arc-length sampler for Watch line (zero THREE imports).
// Solves position directly over uniform time via trajectory.js (min-jerk + tension + in-solver
// terrain/obstacle avoidance) and reads quad attitude directly from differential flatness.

import { planTrajectory, computeAttitudes } from './trajectory.js';
import { FLIGHT_PROFILES, getProfile, clamp, attToQuat } from './tricks.js';

export { FLIGHT_PROFILES, getProfile };

const dist3 = (a, b) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);

function dedupPoints(rawPts) {
  const out = [];
  const idxMap = new Int32Array(rawPts.length);
  for (let i = 0; i < rawPts.length; i++) {
    const p = rawPts[i];
    if (out.length === 0) {
      idxMap[i] = 0;
      out.push({ ...p, srcIdx: 0 });
      continue;
    }
    const prev = out[out.length - 1];
    if (dist3(prev, p) < 0.05) {
      if ((p.locked || p.gate) && !prev.locked && !prev.gate) {
        out[out.length - 1] = { ...p, srcIdx: out.length - 1 };
      }
      idxMap[i] = out.length - 1;
      continue;
    }
    idxMap[i] = out.length;
    out.push({ ...p, srcIdx: out.length });
  }
  return { points: out, idxMap };
}

function binarySearch(arr, target) {
  let lo = 0;
  let hi = arr.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= target) lo = mid;
    else hi = mid;
  }
  return lo;
}

function makeEmptySample() {
  return {
    t: 0,
    s: 0,
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    acceleration: { x: 0, y: 0, z: 0 },
    speed: 0,
    att: { up: { x: 0, y: 1, z: 0 }, fwd: { x: 0, y: 0, z: 1 } },
    attOverride: null,
    moveIdx: -1,
    trick: null,
  };
}

function makeEmptySampleS() {
  return {
    s: 0,
    t: 0,
    position: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    speed: 0,
  };
}

function inferProfileName(profileOpt, profile) {
  if (typeof profileOpt === 'string' && FLIGHT_PROFILES[profileOpt]) return profileOpt;
  if (profile.cruise <= 7.5) return 'cine85';
  if (profile.cruise <= 13) return 'cine5';
  return 'freestyle5';
}

// Quintic Hermite interpolation on one axis over interval [0, h] at u in [0, 1].
// Guarantees C^2 continuity across sample knots and exact derivative consistency:
//   p'(t) === v(t), v'(t) === a(t).
function evalHermite5(p0, v0, a0, p1, v1, a1, h, u) {
  const dp = p1 - p0;
  const V0 = h * v0;
  const V1 = h * v1;
  const A0 = h * h * a0;
  const A1 = h * h * a1;
  const c2 = 0.5 * A0;
  const c3 = 10 * dp - 6 * V0 - 4 * V1 - 1.5 * A0 + 0.5 * A1;
  const c4 = -15 * dp + 8 * V0 + 7 * V1 + 1.5 * A0 - A1;
  const c5 = 6 * dp - 3 * V0 - 3 * V1 - 0.5 * A0 + 0.5 * A1;

  const p = p0 + u * (V0 + u * (c2 + u * (c3 + u * (c4 + u * c5))));
  const v = (V0 + u * (2 * c2 + u * (3 * c3 + u * (4 * c4 + 5 * u * c5)))) / h;
  const a = (2 * c2 + u * (6 * c3 + u * (12 * c4 + 20 * u * c5))) / (h * h);
  return [p, v, a];
}

function makeDegeneratePath(rawPts, profile) {
  const p0 = rawPts[0] ? { x: rawPts[0].x, y: rawPts[0].y, z: rawPts[0].z } : { x: 0, y: 0, z: 0 };
  const zero = { x: 0, y: 0, z: 0 };
  const defAtt = { up: { x: 0, y: 1, z: 0 }, fwd: { x: 0, y: 0, z: 1 } };
  return {
    profile,
    rMin: profile.r_min,
    s: new Float64Array([0]),
    t: new Float64Array([0]),
    kappa: new Float64Array([0]),
    speed: new Float64Array([0]),
    positions: [p0],
    velocity: [zero],
    acceleration: [zero],
    att: [defAtt],
    moves: [],
    totalLength: 0,
    totalTime: 0,
    sampleAt: (_timeSec, out = null) => {
      const res = out || makeEmptySample();
      if (!res.position) res.position = { x: 0, y: 0, z: 0 };
      if (!res.velocity) res.velocity = { x: 0, y: 0, z: 0 };
      if (!res.acceleration) res.acceleration = { x: 0, y: 0, z: 0 };
      if (!res.att) res.att = { up: { x: 0, y: 1, z: 0 }, fwd: { x: 0, y: 0, z: 1 } };
      if (!res.att.up) res.att.up = { x: 0, y: 1, z: 0 };
      if (!res.att.fwd) res.att.fwd = { x: 0, y: 0, z: 1 };
      res.t = 0; res.s = 0; res.speed = 0;
      res.position.x = p0.x; res.position.y = p0.y; res.position.z = p0.z;
      res.velocity.x = 0; res.velocity.y = 0; res.velocity.z = 0;
      res.acceleration.x = 0; res.acceleration.y = 0; res.acceleration.z = 0;
      res.att.up.x = 0; res.att.up.y = 1; res.att.up.z = 0;
      res.att.fwd.x = 0; res.att.fwd.y = 0; res.att.fwd.z = 1;
      res.attOverride = null; res.moveIdx = -1; res.trick = null;
      return res;
    },
    sampleAtS: (_distM, out = null) => {
      const res = out || makeEmptySampleS();
      if (!res.position) res.position = { x: 0, y: 0, z: 0 };
      if (!res.velocity) res.velocity = { x: 0, y: 0, z: 0 };
      res.t = 0; res.s = 0; res.speed = 0;
      res.position.x = p0.x; res.position.y = p0.y; res.position.z = p0.z;
      res.velocity.x = 0; res.velocity.y = 0; res.velocity.z = 0;
      return res;
    },
  };
}

export function buildFlightPath(planOrPoints, opts = {}) {
  const isPlan = !Array.isArray(planOrPoints) && planOrPoints && Array.isArray(planOrPoints.points);
  const rawPts = isPlan ? planOrPoints.points : (Array.isArray(planOrPoints) ? planOrPoints : []);
  const planMoves = isPlan ? (planOrPoints.moves || []) : [];
  const planGates = isPlan ? (planOrPoints.gates || []) : [];
  const planTricks = isPlan ? (planOrPoints.tricks || []) : [];

  const profile = getProfile(opts.profile);
  const profileName = inferProfileName(opts.profile, profile);

  if (rawPts.length < 2) return makeDegeneratePath(rawPts, profile);

  const { points: deduped, idxMap } = dedupPoints(rawPts);
  if (deduped.length < 2) return makeDegeneratePath(deduped, profile);

  const clampOpts = opts.clamp && (opts.clamp.groundAt || opts.clamp.topAt)
    ? {
        ...opts.clamp,
        gates: opts.clamp.gates ?? planGates.map((gt) => gt.centre || gt),
      }
    : null;

  const solved = planTrajectory(deduped, {
    profileName,
    drag: profile.drag,
    startSpeed: opts.startSpeed,
    clampOpts,
  });
  if (!solved) return makeDegeneratePath(deduped, profile);

  const { K, S, kin, limits } = solved;
  const { N, dt, tk, tot, px, py, pz } = S;
  const { vx, vy, vz, ax, ay, az, speed } = kin;

  // Build public sample arrays (uniform in time)
  const t = new Float64Array(N);
  const s = new Float64Array(N);
  const kappa = new Float64Array(N);
  const positions = new Array(N);
  const velocity = new Array(N);
  const acceleration = new Array(N);

  for (let i = 0; i < N; i++) {
    t[i] = i * dt;
    positions[i] = { x: px[i], y: py[i], z: pz[i] };
    velocity[i] = { x: vx[i], y: vy[i], z: vz[i] };
    acceleration[i] = { x: ax[i], y: ay[i], z: az[i] };

    if (i > 0) {
      s[i] = s[i - 1] + Math.hypot(px[i] - px[i - 1], py[i] - py[i - 1], pz[i] - pz[i - 1]);
    }

    const sp = speed[i];
    if (sp > 0.2) {
      const cx = vy[i] * az[i] - vz[i] * ay[i];
      const cy = vz[i] * ax[i] - vx[i] * az[i];
      const cz = vx[i] * ay[i] - vy[i] * ax[i];
      kappa[i] = Math.hypot(cx, cy, cz) / (sp * sp * sp);
    }
  }

  const totalLength = s[N - 1] || 0;
  const totalTime = tot || 0;

  // Map knot tags, move indices, tricks, and continuous source indices onto uniform-time samples
  const sampleTags = new Array(N);
  const sampleTrick = new Array(N);
  const sampleMoveIdx = new Int32Array(N);
  const sampleSrc = new Float64Array(N);
  let kSeg = 0;
  for (let i = 0; i < N; i++) {
    const ti = t[i];
    while (kSeg < K.length - 2 && tk[kSeg + 1] < ti) kSeg++;
    const a = K[kSeg];
    const b = K[kSeg + 1];
    const span = tk[kSeg + 1] - tk[kSeg];
    const f = span > 1e-9 ? clamp((ti - tk[kSeg]) / span, 0, 1) : 0;
    const ref = f < 0.5 ? a : b;
    sampleTags[i] = ref.tag;
    sampleTrick[i] = ref.trick ?? null;
    sampleMoveIdx[i] = ref.moveIdx ?? -1;
    sampleSrc[i] = a.src + (b.src - a.src) * f;
  }

  // Differential-flatness quad attitudes + gap_spin / Split-S handling
  const { att, isOverride, spinMask } = computeAttitudes(S, kin, {
    yawRateDeg: limits.yawRateDeg,
    wMaxDeg: limits.wMaxDeg,
    sampleTags,
    planTricks,
    sampleMoveIdx,
  });
  for (let i = 0; i < N; i++) {
    if (spinMask[i]) sampleTrick[i] = 'gap_spin';
  }

  // Precompute hemisphere-aligned unit quaternions for zero-allocation slerp in sampleAt
  const attQuat = new Float64Array(N * 4);
  for (let i = 0; i < N; i++) {
    const q = attToQuat(att[i]);
    if (i > 0) {
      const pi = (i - 1) * 4;
      const qDot = attQuat[pi] * q.x + attQuat[pi + 1] * q.y + attQuat[pi + 2] * q.z + attQuat[pi + 3] * q.w;
      if (qDot < 0) {
        q.x = -q.x; q.y = -q.y; q.z = -q.z; q.w = -q.w;
      }
    }
    const bi = i * 4;
    attQuat[bi] = q.x;
    attQuat[bi + 1] = q.y;
    attQuat[bi + 2] = q.z;
    attQuat[bi + 3] = q.w;
  }

  // Map planned moves monotonically onto sample indices, times, and arc lengths
  let minIdx = 0;
  const moves = planMoves.map((m) => {
    const startSrc = idxMap[clamp(m.startPtIdx ?? 0, 0, idxMap.length - 1)];
    const anchorSrc = idxMap[clamp(m.anchorPtIdx ?? m.startPtIdx ?? 0, 0, idxMap.length - 1)];
    const endSrc = idxMap[clamp(m.endPtIdx ?? m.anchorPtIdx ?? m.startPtIdx ?? 0, 0, idxMap.length - 1)];

    let startIdx = minIdx;
    while (startIdx < N - 1 && sampleSrc[startIdx] < startSrc - 1e-4) startIdx++;
    let anchorIdx = startIdx;
    while (anchorIdx < N - 1 && sampleSrc[anchorIdx] < anchorSrc - 1e-4) anchorIdx++;
    let endIdx = anchorIdx;
    while (endIdx < N - 1 && sampleSrc[endIdx] < endSrc - 1e-4) endIdx++;
    minIdx = startIdx;

    const startTime = t[startIdx];
    const anchorTime = t[anchorIdx];
    const endTime = t[endIdx];
    return {
      ...m,
      startIdx,
      anchorIdx,
      endIdx,
      startTime,
      anchorTime,
      endTime,
      startS: s[startIdx],
      anchorS: s[anchorIdx],
      endS: s[endIdx],
      u: totalTime > 0 ? startTime / totalTime : 0,
    };
  });

  function sampleAt(timeSec, out = null) {
    const tc = clamp(Number.isFinite(timeSec) ? timeSec : 0, 0, totalTime);
    const uIdx = dt > 1e-9 ? tc / dt : 0;
    const i = clamp(Math.floor(uIdx), 0, N - 2);
    const j = i + 1;
    const f = clamp(uIdx - i, 0, 1);
    const omf = 1 - f;

    const res = out || makeEmptySample();
    if (!res.position) res.position = { x: 0, y: 0, z: 0 };
    if (!res.velocity) res.velocity = { x: 0, y: 0, z: 0 };
    if (!res.acceleration) res.acceleration = { x: 0, y: 0, z: 0 };
    if (!res.att) res.att = { up: { x: 0, y: 1, z: 0 }, fwd: { x: 0, y: 0, z: 1 } };
    if (!res.att.up) res.att.up = { x: 0, y: 1, z: 0 };
    if (!res.att.fwd) res.att.fwd = { x: 0, y: 0, z: 1 };

    // Quintic Hermite interpolation: p'(t) === v(t) and v'(t) === a(t) smoothly across all samples
    const [rx, rvx, rax] = evalHermite5(px[i], vx[i], ax[i], px[j], vx[j], ax[j], dt, f);
    const [ry, rvy, ray] = evalHermite5(py[i], vy[i], ay[i], py[j], vy[j], ay[j], dt, f);
    const [rz, rvz, raz] = evalHermite5(pz[i], vz[i], az[i], pz[j], vz[j], az[j], dt, f);

    res.position.x = rx; res.position.y = ry; res.position.z = rz;
    res.velocity.x = rvx; res.velocity.y = rvy; res.velocity.z = rvz;
    res.acceleration.x = rax; res.acceleration.y = ray; res.acceleration.z = raz;
    res.t = tc;
    res.s = s[i] + (s[j] - s[i]) * f;
    res.speed = Math.hypot(rvx, rvy, rvz);

    // Zero-allocation quaternion slerp
    const bi = i * 4, bj = j * 4;
    const qax = attQuat[bi], qay = attQuat[bi + 1], qaz = attQuat[bi + 2], qaw = attQuat[bi + 3];
    let qbx = attQuat[bj], qby = attQuat[bj + 1], qbz = attQuat[bj + 2], qbw = attQuat[bj + 3];
    let qDot = qax * qbx + qay * qby + qaz * qbz + qaw * qbw;
    if (qDot < 0) {
      qDot = -qDot;
      qbx = -qbx; qby = -qby; qbz = -qbz; qbw = -qbw;
    }
    let s0, s1;
    if (qDot > 0.9995) {
      s0 = omf;
      s1 = f;
    } else {
      const ang = Math.acos(clamp(qDot, -1, 1));
      const invSin = 1 / Math.sin(ang);
      s0 = Math.sin(omf * ang) * invSin;
      s1 = Math.sin(f * ang) * invSin;
    }
    let qx = qax * s0 + qbx * s1;
    let qy = qay * s0 + qby * s1;
    let qz = qaz * s0 + qbz * s1;
    let qw = qaw * s0 + qbw * s1;
    const qInv = 1 / (Math.hypot(qx, qy, qz, qw) || 1);
    qx *= qInv; qy *= qInv; qz *= qInv; qw *= qInv;

    const xx = qx * qx, yy = qy * qy, zz = qz * qz;
    const xy = qx * qy, xz = qx * qz, yz = qy * qz;
    const wx = qw * qx, wy = qw * qy, wz = qw * qz;
    res.att.up.x = 2 * (xy - wz);
    res.att.up.y = 1 - 2 * (xx + zz);
    res.att.up.z = 2 * (yz + wx);
    res.att.fwd.x = 2 * (xz + wy);
    res.att.fwd.y = 2 * (yz - wx);
    res.att.fwd.z = 1 - 2 * (xx + yy);

    res.attOverride = (isOverride[i] || isOverride[j]) ? res.att : null;
    const refIdx = f < 0.5 ? i : j;
    res.moveIdx = sampleMoveIdx[refIdx];
    res.trick = sampleTrick[refIdx];
    return res;
  }

  function sampleAtS(distM, out = null) {
    const sc = clamp(Number.isFinite(distM) ? distM : 0, 0, totalLength);
    const i = binarySearch(s, sc);
    const j = Math.min(N - 1, i + 1);
    const ds = s[j] - s[i];
    const f = ds > 1e-9 ? clamp((sc - s[i]) / ds, 0, 1) : 0;

    const res = out || makeEmptySampleS();
    if (!res.position) res.position = { x: 0, y: 0, z: 0 };
    if (!res.velocity) res.velocity = { x: 0, y: 0, z: 0 };

    if (j > i) {
      const [rx, rvx] = evalHermite5(px[i], vx[i], ax[i], px[j], vx[j], ax[j], dt, f);
      const [ry, rvy] = evalHermite5(py[i], vy[i], ay[i], py[j], vy[j], ay[j], dt, f);
      const [rz, rvz] = evalHermite5(pz[i], vz[i], az[i], pz[j], vz[j], az[j], dt, f);
      res.position.x = rx; res.position.y = ry; res.position.z = rz;
      res.velocity.x = rvx; res.velocity.y = rvy; res.velocity.z = rvz;
      res.speed = Math.hypot(rvx, rvy, rvz);
    } else {
      res.position.x = px[i]; res.position.y = py[i]; res.position.z = pz[i];
      res.velocity.x = vx[i]; res.velocity.y = vy[i]; res.velocity.z = vz[i];
      res.speed = speed[i];
    }

    res.s = sc;
    res.t = t[i] + (t[j] - t[i]) * f;
    return res;
  }

  return {
    profile,
    rMin: profile.r_min,
    s,
    t,
    kappa,
    speed,
    positions,
    velocity,
    acceleration,
    att,
    moves,
    totalLength,
    totalTime,
    sampleAt,
    sampleAtS,
  };
}

// Sample positions at uniform arc-length intervals `stepM` (default 1 m) for arc-indexed profiles.
export function sampleArcPositions(fp, stepM = 1) {
  const totalLength = fp?.totalLength || 0;
  if (!fp || totalLength <= 0 || !fp.positions?.length) {
    return { positions: [], step: stepM, totalLength: 0 };
  }
  const count = Math.max(2, Math.ceil(totalLength / Math.max(0.1, stepM)));
  const step = totalLength / count;
  const positions = new Array(count + 1);
  const out = makeEmptySampleS();
  for (let k = 0; k <= count; k++) {
    fp.sampleAtS(k * step, out);
    positions[k] = { x: out.position.x, y: out.position.y, z: out.position.z };
  }
  return { positions, step, totalLength };
}

// Linearly interpolate a uniform-arc-length profile `{ values, step, totalLength }` at arc length `s`.
export function lookupArcProfile(profile, s) {
  const vals = profile?.values;
  if (!vals || vals.length < 2) return 1;
  const last = vals.length - 1;
  const step = profile.step > 0 ? profile.step : (profile.totalLength > 0 ? profile.totalLength / last : 1);
  const f = clamp((Number.isFinite(s) ? s : 0) / step, 0, last);
  const i = Math.min(last - 1, Math.floor(f));
  const frac = f - i;
  return vals[i] * (1 - frac) + vals[i + 1] * frac;
}
