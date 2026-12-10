// Time-parameterised minimum-jerk trajectory solver with velocity tension, iterative segment
// time allocation, in-solver terrain/obstacle avoidance, and differential-flatness attitude.
// Pure JS (zero THREE imports, plain {x,y,z} vectors).

import { findDeckBottom } from './lineclamp.js';
import { clamp, vecNorm, vecDot, vecCross, orthoAttitude } from './tricks.js';

const G = 9.81;
const DEG2RAD = Math.PI / 180;
const LOW_THRUST = 2.45; // m/s^2 (~0.25 g): below this, thrust axis is carried through smoothly

export const TRAJ_LIMITS = {
  freestyle5: {
    vmax: 15.5, aMax: 24.0, jMax: 108.0, fMaxG: 3.9, fMinG: 0.34, fyMinG: 0.22,
    upYMin: 0.14, downMaxG: 0.74, wMaxDeg: 300, yawRateDeg: 380,
    tens: 22, tensY: 11, W: 30000, dt: 0.04, vStart: 3.0, vMinFrac: 0.30, glideSlope: 0.16,
  },
  cine5: {
    vmax: 10.6, aMax: 9.8, jMax: 35.0, fMaxG: 2.45, fMinG: 0.50, fyMinG: 0.50,
    upYMin: 0.55, downMaxG: 0.65, wMaxDeg: 195, yawRateDeg: 210,
    tens: 18, tensY: 9, W: 4000, dt: 0.05, vStart: 2.5, vMinFrac: 0.28, glideSlope: 0.14,
  },
  cine85: {
    vmax: 5.65, aMax: 5.6, jMax: 20.0, fMaxG: 2.25, fMinG: 0.50, fyMinG: 0.45,
    upYMin: 0.50, downMaxG: 0.58, wMaxDeg: 165, yawRateDeg: 180,
    tens: 15, tensY: 7, W: 2100, dt: 0.06, vStart: 2.0, vMinFrac: 0.30, glideSlope: 0.12,
  },
};

export function getTrajLimits(profileName) {
  return TRAJ_LIMITS[typeof profileName === 'string' ? profileName : 'freestyle5'] || TRAJ_LIMITS.freestyle5;
}

const d3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const isVertTag = (tg) => tg === 'power_loop' || tg === 'split_s' || tg === 'split_s_roll';
const smooth01 = (u) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(u, 0, 1));

function makeKnot(x, y, z, {
  tag = 'transit', trick = null, moveIdx = -1, src = 0, key = false, gate = false,
  axis = null, gapGroup = undefined, speedCap = 0, speedFloor = 0,
  w = 0.025, wXZ = w, wY = w, obsKnot = false, sideDodged = false,
} = {}) {
  return { x, y, z, tag, trick, moveIdx, src, key, gate, axis, gapGroup, speedCap, speedFloor, w, wXZ, wY, obsKnot, sideDodged };
}

// Thin dense plan points into solver knots.
// Gates, start, end, and arch anchors are pinned hard; trick arcs keep ~1.5-1.9 m spacing,
// orbits ~4 m, other points ~2 m. Explicit v2 gaps get +/-4 m corridor guide knots, and long
// spans (> 16 m) are subdivided so time allocation accelerates smoothly out of takeoff/corners.
export function extractKnots(rawPts) {
  const n = rawPts?.length || 0;
  if (n === 0) return [];

  const thinned = [];
  let last = null;
  for (let i = 0; i < n; i++) {
    const p = rawPts[i];
    const tag = p.tag || '';
    const isTrickArc = isVertTag(tag);
    const isGate = Boolean(p.gate);
    const isEndpoint = i === 0 || i === n - 1;
    const prevTag = i > 0 ? (rawPts[i - 1].tag || '') : '';
    const nextTag = i + 1 < n ? (rawPts[i + 1].tag || '') : '';
    const isTrickEdge = isTrickArc && (prevTag !== tag || nextTag !== tag);
    const isKey = isGate || isEndpoint || (Boolean(p.locked) && !isTrickArc);

    const minGap = tag === 'split_s_roll' ? 1.5 : (isTrickArc ? 1.9 : (tag === 'orbit' ? 4.0 : 2.0));
    if (last && !isKey && !isTrickEdge && d3(last, p) < minGap) continue;
    if (last && isKey && !last.key && d3(last, p) < 1.0) thinned.pop();

    let w = 0.025;
    if (isGate) w = 4.0;
    else if (i === 0) w = 1.8;
    else if (i === n - 1) w = 0.8;
    else if (isKey) w = 1.0;
    else if (isTrickArc) w = 0.65;
    else if (tag === 'power_loop_in' || tag === 'power_loop_out' || tag === 'split_s_in' || tag === 'split_s_out') w = 0.12;
    else if (tag === 'gap_in' || tag === 'gap_out' || tag === 'arch_in' || tag === 'arch_out' || tag === 'weave_in' || tag === 'weave_out' || tag === 'orbit') w = 0.04;

    last = makeKnot(p.x, p.y, p.z, {
      tag, trick: p.trick ?? null, moveIdx: p.moveIdx ?? -1, src: i, key: isKey, gate: isGate,
      axis: p.axis || null, gapGroup: p.gapGroup, speedCap: p.speedCap || 0, speedFloor: p.speedFloor || 0, w,
    });
    thinned.push(last);
  }

  // Insert horizontal corridor guide knots +-4 m along v2 gap axes for square hoop entry/exit
  const withCorridors = [];
  const corrD = 4.0;
  for (let i = 0; i < thinned.length; i++) {
    const k = thinned[i];
    if (k.gate && k.axis) {
      const prev = withCorridors.at(-1);
      const next = thinned[i + 1];
      if (prev && prev.gapGroup === k.gapGroup && d3(prev, k) > corrD + 1.5) {
        const f = corrD / d3(prev, k);
        withCorridors.push(makeKnot(k.x - k.axis.x * corrD, k.y + (prev.y - k.y) * f, k.z - k.axis.z * corrD, {
          tag: 'gap_corridor', trick: k.trick, moveIdx: k.moveIdx, src: prev.src + (k.src - prev.src) * (1 - f),
          gapGroup: k.gapGroup, speedCap: k.speedCap, w: 0.09, wXZ: 0.09, wY: 0.04,
        }));
      }
      withCorridors.push(k);
      if (next && next.gapGroup === k.gapGroup && d3(k, next) > corrD + 1.5) {
        const f = corrD / d3(k, next);
        withCorridors.push(makeKnot(k.x + k.axis.x * corrD, k.y + (next.y - k.y) * f, k.z + k.axis.z * corrD, {
          tag: 'gap_corridor', trick: k.trick, moveIdx: k.moveIdx, src: k.src + (next.src - k.src) * f,
          gapGroup: k.gapGroup, speedCap: k.speedCap, w: 0.09, wXZ: 0.09, wY: 0.04,
        }));
      }
    } else {
      withCorridors.push(k);
    }
  }

  // Subdivide long spans (> 16 m) into ~12 m light-weight transit knots
  const out = [];
  for (let i = 0; i < withCorridors.length; i++) {
    const a = withCorridors[i];
    out.push(a);
    if (i + 1 >= withCorridors.length) break;
    const b = withCorridors[i + 1];
    const dist = d3(a, b);
    if (dist > 16.0) {
      const subs = Math.ceil(dist / 12.0);
      for (let s = 1; s < subs; s++) {
        const f = s / subs;
        out.push(makeKnot(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, a.z + (b.z - a.z) * f, {
          tag: a.tag === b.tag ? a.tag : 'transit',
          trick: a.moveIdx === b.moveIdx ? a.trick : null,
          moveIdx: a.moveIdx === b.moveIdx ? a.moveIdx : -1,
          src: a.src + (b.src - a.src) * f,
          gapGroup: a.gapGroup != null && a.gapGroup === b.gapGroup ? a.gapGroup : undefined,
          speedCap: a.speedCap > 0 && b.speedCap > 0 ? a.speedCap * (1 - f) + b.speedCap * f : 0,
          speedFloor: a.speedFloor > 0 && b.speedFloor > 0 ? a.speedFloor * (1 - f) + b.speedFloor * f : 0,
          w: 0.015,
        }));
      }
    }
  }
  return out;
}

// ---------- Terrain & obstacle clearance helpers

// 5-point spatial filter on bare ground so 2 m cells and 0.5 m steps turn into smooth slopes.
function sampleGroundSmooth(groundAt, x, z) {
  const g0 = groundAt(x, z);
  if (!Number.isFinite(g0)) return -Infinity;
  let sum = g0 * 0.4, wSum = 0.4;
  for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const gn = groundAt(x + ox, z + oz);
    if (Number.isFinite(gn)) { sum += gn * 0.15; wSum += 0.15; }
  }
  return sum / wSum;
}

// Unified terrain, obstacle, and bridge-deck underpass probe at (x, z, y).
function probeClearanceAt(x, z, y, groundAt, topAt, { groundClear = 1.5, obstacleClear = 2.0, deckClear = 1.5 } = {}) {
  const gRaw = groundAt ? groundAt(x, z) : -Infinity;
  const gSmooth = groundAt ? sampleGroundSmooth(groundAt, x, z) : -Infinity;
  const gEps = Number.isFinite(gRaw) ? gRaw + 0.01 : -Infinity;
  const minGround = Number.isFinite(gRaw) ? Math.max(gRaw, gSmooth) + groundClear : -Infinity;
  let obsTop = -Infinity;
  let underDeck = false;
  let ceiling = Infinity;

  if (topAt) {
    const topHere = topAt(x, z, y);
    const topFull = topAt(x, z, Infinity);
    const hasFullObs = Number.isFinite(topFull) && topFull > gEps;
    underDeck = hasFullObs && (!Number.isFinite(topHere) || topHere <= gEps);
    if (underDeck) {
      const deckBot = findDeckBottom(topAt, x, z, y, topFull, gEps);
      const deckCeil = deckBot - deckClear;
      if (minGround <= deckCeil) ceiling = deckCeil;
      else obsTop = topFull;
    } else if (Number.isFinite(topHere) && topHere > gEps) {
      obsTop = topHere;
    }
  }
  return { gRaw, gEps, minGround, obsTop, underDeck, ceiling, obstacleClear };
}

function isSideProbeClear(x, z, y, groundAt, topAt, groundClear, obstacleClear) {
  const g = groundAt ? groundAt(x, z) : -Infinity;
  if (Number.isFinite(g) && y < g + groundClear - 0.2) return false;
  if (!topAt) return true;
  const gEps = Number.isFinite(g) ? g + 0.01 : -Infinity;
  const top = topAt(x, z, y);
  return !(Number.isFinite(top) && top > gEps && y < top + obstacleClear - 0.2);
}

// Probe perpendicular to (tx, tz) for a sideways dodge around a lone crown when shorter than
// climbing `overM`. Verifies +/-3 m along flight axis so woodland walls trigger climbing over.
function findSidewaysEscape(x, y, z, tx, tz, overM, groundAt, topAt, groundClear, obstacleClear) {
  const tl = Math.hypot(tx, tz);
  if (tl < 0.2 || overM <= 2.5) return null;
  const fx = tx / tl, fz = tz / tl, px = -fz, pz = fx;
  const maxD = Math.min(5.5, overM * 0.7);
  for (let d = 1.5; d <= maxD + 1e-6; d += 1.5) {
    for (const sgn of [1, -1]) {
      const cx = x + px * sgn * d, cz = z + pz * sgn * d;
      if (
        isSideProbeClear(cx, cz, y, groundAt, topAt, groundClear, obstacleClear) &&
        isSideProbeClear(x + px * sgn * (d + 1.5), z + pz * sgn * (d + 1.5), y, groundAt, topAt, groundClear, obstacleClear) &&
        isSideProbeClear(cx + fx * 3, cz + fz * 3, y, groundAt, topAt, groundClear, obstacleClear) &&
        isSideProbeClear(cx - fx * 3, cz - fz * 3, y, groundAt, topAt, groundClear, obstacleClear)
      ) {
        return { x: x + px * sgn * (d + 0.8), z: z + pz * sgn * (d + 0.8), d, sgn, px, pz };
      }
    }
  }
  return null;
}

// Valley-filling altitude envelope across unlocked knots so the quad glides smoothly across
// closely spaced trees/hills without bobbing or leaking treetop heights across gates.
function smoothKnotAltitudes(K, maxSlope, clampOpts) {
  const n = K.length;
  if (n < 3 || maxSlope <= 0) return;
  const { groundAt, topAt } = clampOpts;
  const deckClear = clampOpts.deckClear ?? 1.5;

  const lockedY = new Uint8Array(n);
  const ceil = new Float64Array(n).fill(Infinity);
  for (let i = 0; i < n; i++) {
    const k = K[i];
    if (i === 0 || k.gate || (k.key && i < n - 1) || isVertTag(k.tag) || k.tag === 'dive' || k.tag === 'dive_out') {
      lockedY[i] = 1;
      continue;
    }
    if (topAt) {
      const pr = probeClearanceAt(k.x, k.z, k.y, groundAt, topAt, { deckClear });
      if (pr.ceiling < Infinity) ceil[i] = pr.ceiling;
    }
  }

  // Keep each orbit level so orbiting over low shrubs never bobs up and down
  for (let oi = 0; oi < n; ) {
    if (K[oi].tag !== 'orbit') { oi++; continue; }
    const mIdx = K[oi].moveIdx, o0 = oi;
    let maxY = K[oi].y, minCeil = ceil[oi];
    while (oi < n && K[oi].tag === 'orbit' && K[oi].moveIdx === mIdx) {
      if (K[oi].y > maxY) maxY = K[oi].y;
      if (ceil[oi] < minCeil) minCeil = ceil[oi];
      oi++;
    }
    const targetY = Math.min(minCeil, maxY);
    for (let j = o0; j < oi; j++) if (!lockedY[j] && K[j].y < targetY) K[j].y = targetY;
  }

  const carryFwd = new Float64Array(n);
  const carryBwd = new Float64Array(n);
  carryFwd[0] = K[0].y;
  for (let i = 1; i < n; i++) {
    const ds = Math.hypot(K[i].x - K[i - 1].x, K[i].z - K[i - 1].z);
    carryFwd[i] = lockedY[i] ? K[i].y : Math.max(K[i].y, carryFwd[i - 1] - maxSlope * ds);
  }
  carryBwd[n - 1] = K[n - 1].y;
  for (let i = n - 2; i >= 0; i--) {
    const ds = Math.hypot(K[i + 1].x - K[i].x, K[i + 1].z - K[i].z);
    carryBwd[i] = lockedY[i] ? K[i].y : Math.max(K[i].y, carryBwd[i + 1] - maxSlope * ds);
  }
  for (let i = 1; i < n - 1; i++) {
    if (lockedY[i]) continue;
    const target = Math.min(carryFwd[i], carryBwd[i]);
    if (target > K[i].y) K[i].y = Math.min(ceil[i], target);
  }
}

// Pre-clear soft knots that start underground or inside obstacles (respecting gate exemptions).
function clearKnots(K, clampOpts, glideSlope = 0.16) {
  const { groundAt, topAt } = clampOpts;
  const groundClear = clampOpts.groundClear ?? 1.5;
  const obstacleClear = clampOpts.obstacleClear ?? 2.0;
  const deckClear = clampOpts.deckClear ?? 1.5;
  const gateR2 = (clampOpts.gateRadius ?? 3.0) ** 2;
  const gates = (clampOpts.gates || []).map((g) => g.centre || g);

  for (let i = 0; i < K.length; i++) {
    const k = K[i];
    if (k.gate) continue;
    let nearGate = false;
    for (const gt of gates) {
      const dx = k.x - gt.x, dz = k.z - gt.z, dy = gt.y != null ? k.y - gt.y : 0;
      if (dx * dx + dy * dy + dz * dz <= gateR2) { nearGate = true; break; }
    }
    const pr = probeClearanceAt(k.x, k.z, k.y, groundAt, topAt, { groundClear, obstacleClear, deckClear });
    if (Number.isFinite(pr.minGround) && k.y < pr.minGround) k.y = pr.minGround;
    if (nearGate || !topAt) continue;

    if (pr.ceiling < Infinity) {
      if (k.y > pr.ceiling) k.y = pr.ceiling;
      continue;
    }
    const isVert = isVertTag(k.tag);
    const effClear = isVert ? 0.5 : obstacleClear;
    if (Number.isFinite(pr.obsTop) && k.y < pr.obsTop + effClear) {
      const over = pr.obsTop + effClear - k.y;
      if (!isVert && !k.key && K.length >= 2) {
        const prev = K[Math.max(0, i - 1)], next = K[Math.min(K.length - 1, i + 1)];
        const esc = findSidewaysEscape(k.x, k.y, k.z, next.x - prev.x, next.z - prev.z, over, groundAt, topAt, groundClear, obstacleClear);
        if (esc) {
          k.x = esc.x; k.z = esc.z;
          const gNew = groundAt ? groundAt(k.x, k.z) : -Infinity;
          if (Number.isFinite(gNew) && k.y < gNew + groundClear) k.y = gNew + groundClear;
          continue;
        }
      }
      k.y = pr.obsTop + effClear;
    }
  }
  smoothKnotAltitudes(K, glideSlope, clampOpts);
}

// ---------- Banded LDL^T minimum-jerk + tension trajectory solver (half-bandwidth 3)

function factorBanded3(N, A0, A1, A2, A3, D, L1, L2, L3) {
  for (let i = 0; i < N; i++) {
    let d = A0[i] + 1e-9;
    if (i >= 1) d -= L1[i - 1] * L1[i - 1] * D[i - 1];
    if (i >= 2) d -= L2[i - 2] * L2[i - 2] * D[i - 2];
    if (i >= 3) d -= L3[i - 3] * L3[i - 3] * D[i - 3];
    D[i] = d;
    const invD = 1 / d;
    if (i + 1 < N) {
      let v = A1[i];
      if (i >= 1) v -= L1[i - 1] * L2[i - 1] * D[i - 1];
      if (i >= 2) v -= L2[i - 2] * L3[i - 2] * D[i - 2];
      L1[i] = v * invD;
    }
    if (i + 2 < N) {
      let v = A2[i];
      if (i >= 1) v -= L1[i - 1] * L3[i - 1] * D[i - 1];
      L2[i] = v * invD;
    }
    if (i + 3 < N) L3[i] = A3[i] * invD;
  }
}

function solveBanded3(N, D, L1, L2, L3, y) {
  for (let i = 0; i < N; i++) {
    let v = y[i];
    if (i >= 1) v -= L1[i - 1] * y[i - 1];
    if (i >= 2) v -= L2[i - 2] * y[i - 2];
    if (i >= 3) v -= L3[i - 3] * y[i - 3];
    y[i] = v;
  }
  for (let i = 0; i < N; i++) y[i] /= D[i];
  for (let i = N - 1; i >= 0; i--) {
    let v = y[i];
    if (i + 1 < N) v -= L1[i] * y[i + 1];
    if (i + 2 < N) v -= L2[i] * y[i + 2];
    if (i + 3 < N) v -= L3[i] * y[i + 3];
    y[i] = v;
  }
}

// Minimise integral(jerk^2) + tension * integral(vel^2) + sum w*(p(t_k) - knot_k)^2 on uniform dt.
// Horizontal (tens, wXZ) and vertical (tensY, wY) weights may differ so vertical terrain knots
// never stiffen horizontal corners.
export function solveTrajectory(K, T, opts = {}) {
  const dtReq = opts.dt ?? 0.04;
  const lam = opts.lam ?? 1;
  const W = opts.W ?? 30000;
  const tens = opts.tens ?? 22;
  const tensY = opts.tensY ?? tens;
  const v0 = opts.v0 || null;
  const wV0 = opts.wV0 ?? 0;
  const wAccEnd = opts.wAccEnd ?? 0;

  const kn = K.length;
  const tk = new Float64Array(kn);
  for (let i = 0; i < T.length; i++) tk[i + 1] = tk[i] + T[i];
  const tot = tk[kn - 1];
  const N = Math.max(8, Math.ceil(tot / dtReq) + 1);
  const dt = tot / (N - 1);

  const A0 = new Float64Array(N), A1 = new Float64Array(N), A2 = new Float64Array(N), A3 = new Float64Array(N);
  const bx = new Float64Array(N), by = new Float64Array(N), bz = new Float64Array(N);

  // 1) Integral of jerk^2 (3rd-difference finite stencil)
  const q = lam / (dt ** 5);
  for (let i = 0; i + 3 < N; i++) {
    A0[i] += q; A0[i + 1] += q * 9; A0[i + 2] += q * 9; A0[i + 3] += q;
    A1[i] -= q * 3; A1[i + 1] -= q * 9; A1[i + 2] -= q * 3;
    A2[i] += q * 3; A2[i + 1] += q * 3;
    A3[i] -= q;
  }

  // 2) Gentle launch velocity constraint at t = 0
  if (v0 && wV0 > 0) {
    const alpha = wV0 / (dt * dt);
    A0[0] += alpha; A0[1] += alpha; A1[0] -= alpha;
    const dx = v0.x * dt, dy = v0.y * dt, dz = v0.z * dt;
    bx[0] -= alpha * dx; bx[1] += alpha * dx;
    by[0] -= alpha * dy; by[1] += alpha * dy;
    bz[0] -= alpha * dz; bz[1] += alpha * dz;
  }

  // 3) Soft end-acceleration damping so the last second finishes composed
  if (wAccEnd > 0 && N >= 4) {
    const beta = wAccEnd / (dt ** 4);
    const k = N - 3;
    A0[k] += beta; A0[k + 1] += beta * 4; A0[k + 2] += beta;
    A1[k] -= beta * 2; A1[k + 1] -= beta * 2;
    A2[k] += beta;
  }

  const applyTensionAndKnots = (d0, d1, tVal, weightKey, rhsList) => {
    if (tVal > 0) {
      const nu = tVal / dt;
      for (let i = 0; i + 1 < N; i++) { d0[i] += nu; d0[i + 1] += nu; d1[i] -= nu; }
    }
    for (let k = 0; k < kn; k++) {
      const p = K[k];
      const wk = W * (p[weightKey] ?? p.w);
      if (wk <= 0) continue;
      const u = clamp(tk[k] / dt, 0, N - 1 - 1e-9);
      const i = Math.floor(u), f = u - i, a = 1 - f;
      d0[i] += wk * a * a; d0[i + 1] += wk * f * f; d1[i] += wk * a * f;
      for (const [arr, coord] of rhsList) {
        arr[i] += wk * a * p[coord];
        arr[i + 1] += wk * f * p[coord];
      }
    }
  };

  let splitAxes = Math.abs(tensY - tens) > 1e-9;
  for (let k = 0; !splitAxes && k < kn; k++) {
    if (Math.abs((K[k].wXZ ?? K[k].w) - (K[k].wY ?? K[k].w)) > 1e-9) splitAxes = true;
  }

  const D = new Float64Array(N), L1 = new Float64Array(N), L2 = new Float64Array(N), L3 = new Float64Array(N);
  if (!splitAxes) {
    applyTensionAndKnots(A0, A1, tens, 'wXZ', [[bx, 'x'], [by, 'y'], [bz, 'z']]);
    factorBanded3(N, A0, A1, A2, A3, D, L1, L2, L3);
    solveBanded3(N, D, L1, L2, L3, bx);
    solveBanded3(N, D, L1, L2, L3, by);
    solveBanded3(N, D, L1, L2, L3, bz);
  } else {
    const A0y = Float64Array.from(A0), A1y = Float64Array.from(A1);
    applyTensionAndKnots(A0, A1, tens, 'wXZ', [[bx, 'x'], [bz, 'z']]);
    applyTensionAndKnots(A0y, A1y, tensY, 'wY', [[by, 'y']]);
    factorBanded3(N, A0, A1, A2, A3, D, L1, L2, L3);
    solveBanded3(N, D, L1, L2, L3, bx);
    solveBanded3(N, D, L1, L2, L3, bz);
    factorBanded3(N, A0y, A1y, A2, A3, D, L1, L2, L3);
    solveBanded3(N, D, L1, L2, L3, by);
  }
  return { N, dt, tk, tot, px: bx, py: by, pz: bz };
}

// 4th-order interior / 2nd-order boundary velocity, acceleration, jerk, thrust, and tilt rate.
export function computeDerivatives(S, drag) {
  const { N, dt, px, py, pz } = S;
  const vx = new Float64Array(N), vy = new Float64Array(N), vz = new Float64Array(N);
  const ax = new Float64Array(N), ay = new Float64Array(N), az = new Float64Array(N);
  const speed = new Float64Array(N), jerk = new Float64Array(N);
  const fx = new Float64Array(N), fy = new Float64Array(N), fz = new Float64Array(N);
  const fMag = new Float64Array(N), tiltRate = new Float64Array(N);

  const i2dt = 1 / (2 * dt), i12dt = 1 / (12 * dt), idt2 = 1 / (dt * dt), i12dt2 = 1 / (12 * dt * dt);
  const derivAxis = (p, v, a) => {
    v[0] = (-3 * p[0] + 4 * p[1] - p[2]) * i2dt;
    a[0] = (2 * p[0] - 5 * p[1] + 4 * p[2] - p[3]) * idt2;
    v[1] = (p[2] - p[0]) * i2dt;
    a[1] = (p[2] - 2 * p[1] + p[0]) * idt2;
    for (let i = 2; i < N - 2; i++) {
      v[i] = (-p[i + 2] + 8 * p[i + 1] - 8 * p[i - 1] + p[i - 2]) * i12dt;
      a[i] = (-p[i + 2] + 16 * p[i + 1] - 30 * p[i] + 16 * p[i - 1] - p[i - 2]) * i12dt2;
    }
    v[N - 2] = (p[N - 1] - p[N - 3]) * i2dt;
    a[N - 2] = (p[N - 1] - 2 * p[N - 2] + p[N - 3]) * idt2;
    v[N - 1] = (3 * p[N - 1] - 4 * p[N - 2] + p[N - 3]) * i2dt;
    a[N - 1] = (2 * p[N - 1] - 5 * p[N - 2] + 4 * p[N - 3] - p[N - 4]) * idt2;
  };
  derivAxis(px, vx, ax);
  derivAxis(py, vy, ay);
  derivAxis(pz, vz, az);

  for (let i = 0; i < N; i++) {
    const sp = Math.hypot(vx[i], vy[i], vz[i]);
    speed[i] = sp;
    const dc = sp * drag;
    fx[i] = ax[i] + vx[i] * dc;
    fy[i] = ay[i] + G + vy[i] * dc;
    fz[i] = az[i] + vz[i] * dc;
    fMag[i] = Math.hypot(fx[i], fy[i], fz[i]);
  }
  for (let i = 0; i < N; i++) {
    const i0 = Math.max(0, i - 1), i1 = Math.min(N - 1, i + 1), span = (i1 - i0) * dt;
    jerk[i] = Math.hypot(ax[i1] - ax[i0], ay[i1] - ay[i0], az[i1] - az[i0]) / span;
    const fm = fMag[i];
    if (fm > 1.2) {
      const dfx = (fx[i1] - fx[i0]) / span, dfy = (fy[i1] - fy[i0]) / span, dfz = (fz[i1] - fz[i0]) / span;
      tiltRate[i] = Math.hypot(fy[i] * dfz - fz[i] * dfy, fz[i] * dfx - fx[i] * dfz, fx[i] * dfy - fy[i] * dfx) / (fm * fm);
    }
  }
  return { vx, vy, vz, ax, ay, az, speed, jerk, fx, fy, fz, fMag, tiltRate };
}

// Running maximum over +/-halfWin samples followed by binomial blur passes.
function smoothEnvelope(arr, halfWin, blurPasses) {
  const n = arr.length;
  let cur = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let m = -Infinity;
    for (let k = Math.max(0, i - halfWin); k <= Math.min(n - 1, i + halfWin); k++) {
      if (arr[k] > m) m = arr[k];
    }
    cur[i] = m;
  }
  let next = new Float64Array(n);
  for (let p = 0; p < blurPasses; p++) {
    next[0] = cur[0]; next[n - 1] = cur[n - 1];
    for (let i = 1; i < n - 1; i++) {
      const a = cur[i - 1], b = cur[i], c = cur[i + 1];
      next[i] = (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c)) ? (0.25 * a + 0.5 * b + 0.25 * c) : b;
    }
    [cur, next] = [next, cur];
  }
  return cur;
}

// ---------- In-solver terrain, obstacle, and bridge-deck clearance refinement

// Scan trajectory S for terrain/obstacle/deck violations and update or insert soft knots in (K, T)
// so subsequent solves + time allocation adapt every climb, underpass, and sideways dodge smoothly.
function refineClearanceKnots(S, kin, K, T, L, clampOpts) {
  const { groundAt, topAt } = clampOpts;
  const groundClear = clampOpts.groundClear ?? 1.5;
  const obstacleClear = clampOpts.obstacleClear ?? 2.0;
  const deckClear = clampOpts.deckClear ?? 1.5;
  const gateR2 = (clampOpts.gateRadius ?? 3.0) ** 2;
  const gates = (clampOpts.gates || []).map((g) => g.centre || g);
  const { N, dt, px, py, pz, tk } = S;
  const { vx, vz } = kin;

  const inVertTrick = new Uint8Array(N);
  for (let k = 0; k < K.length - 1; k++) {
    if (!isVertTag(K[k].tag)) continue;
    for (let i = Math.max(0, Math.floor(tk[k] / dt)); i <= Math.min(N - 1, Math.ceil(tk[k + 1] / dt)); i++) {
      inVertTrick[i] = 1;
    }
  }

  const nearGate = new Uint8Array(N), atGateCentre = new Uint8Array(N);
  const rawGroundReq = new Float64Array(N).fill(-Infinity);
  const rawObsTop = new Float64Array(N).fill(-Infinity);
  const ceilY = new Float64Array(N).fill(Infinity);
  const violType = new Uint8Array(N); // 0=ok, 1=ground, 2=obs, 3=deck-ceil
  const violAmt = new Float64Array(N);

  for (let i = 0; i < N; i++) {
    const x = px[i], y = py[i], z = pz[i];
    for (const gt of gates) {
      const dx = x - gt.x, dz = z - gt.z, dy = gt.y != null ? y - gt.y : 0;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 <= gateR2) {
        nearGate[i] = 1;
        if (d2 <= 0.45 * 0.45) atGateCentre[i] = 1;
        break;
      }
    }
    const pr = probeClearanceAt(x, z, y, groundAt, topAt, { groundClear, obstacleClear, deckClear });
    rawGroundReq[i] = pr.minGround;
    if (atGateCentre[i] || nearGate[i] || !topAt) continue;

    if (pr.ceiling < Infinity) {
      ceilY[i] = pr.ceiling;
      if (y > pr.ceiling + 0.05) { violType[i] = 3; violAmt[i] = y - pr.ceiling; }
    } else if (Number.isFinite(pr.obsTop)) {
      rawObsTop[i] = pr.obsTop + (inVertTrick[i] ? 0.45 : obstacleClear);
    }
  }

  const smoothGroundReq = smoothEnvelope(rawGroundReq, Math.max(1, Math.round(0.22 / dt)), Math.max(2, Math.round(0.26 / dt)));

  let maxViol = 0, maxUnderGround = 0;
  for (let i = 0; i < N; i++) {
    if (atGateCentre[i] || violType[i] === 3) {
      if (violAmt[i] > maxViol) maxViol = violAmt[i];
      continue;
    }
    const y = py[i];
    if (Number.isFinite(rawGroundReq[i])) {
      maxUnderGround = Math.max(maxUnderGround, (rawGroundReq[i] - groundClear + 0.55) - y);
    }
    const gReq = Number.isFinite(rawGroundReq[i])
      ? Math.max(rawGroundReq[i], Number.isFinite(smoothGroundReq[i]) ? smoothGroundReq[i] : -Infinity)
      : -Infinity;
    const oReq = !nearGate[i] ? rawObsTop[i] : -Infinity;
    const gNeed = Number.isFinite(gReq) ? Math.min(ceilY[i], gReq) - y : 0;
    const oNeed = Number.isFinite(oReq) ? Math.min(ceilY[i], oReq) - y : 0;

    if (oNeed > 0.14 && oNeed >= gNeed) {
      violType[i] = 2; violAmt[i] = oNeed; if (oNeed > maxViol) maxViol = oNeed;
    } else if (gNeed > 0.08) {
      violType[i] = 1; violAmt[i] = gNeed; if (gNeed > maxViol) maxViol = gNeed;
    }
  }
  if (maxViol < 0.10 && maxUnderGround <= 0) return { K, T, maxViol, maxUnderGround, changed: false };

  // Group contiguous violations into runs and pick vertical lift or sideways lone-crown dodge targets
  const actions = [];
  for (let i = 0; i < N; ) {
    const vt = violType[i];
    if (vt === 0) { i++; continue; }
    const r0 = i, refTop = rawObsTop[i];
    i++;
    while (i < N && violType[i] === vt && (vt !== 2 || Math.abs(rawObsTop[i] - refTop) <= 6.0)) i++;
    const r1 = i - 1;

    let runLen = 0;
    for (let k = r0 + 1; k <= r1; k++) runLen += Math.hypot(px[k] - px[k - 1], pz[k] - pz[k - 1]);

    let sideChoice = null;
    if (vt === 2 && runLen <= 11.0) {
      let peakK = r0;
      for (let k = r0 + 1; k <= r1; k++) if (violAmt[k] > violAmt[peakK]) peakK = k;
      if (!inVertTrick[peakK]) {
        let avgVx = 0, avgVz = 0;
        for (let k = r0; k <= r1; k++) { avgVx += vx[k]; avgVz += vz[k]; }
        sideChoice = findSidewaysEscape(px[peakK], py[peakK], pz[peakK], avgVx, avgVz, violAmt[peakK], groundAt, topAt, groundClear, obstacleClear);
      }
    }

    const numAnchors = sideChoice ? 1 : Math.max(1, Math.min(5, Math.ceil(runLen / 6.5)));
    for (let a = 0; a < numAnchors; a++) {
      const sub0 = r0 + Math.floor((a * (r1 - r0 + 1)) / numAnchors);
      const sub1 = Math.min(r1, r0 + Math.floor(((a + 1) * (r1 - r0 + 1)) / numAnchors) - 1);
      let pk = sub0;
      for (let k = sub0 + 1; k <= sub1; k++) if (violAmt[k] > violAmt[pk]) pk = k;
      if (violAmt[pk] < 0.08) continue;

      const gEnv = Number.isFinite(smoothGroundReq[pk]) ? smoothGroundReq[pk] : -Infinity;
      const vertY = vt === 2
        ? Math.min(ceilY[pk], rawObsTop[pk] + Math.min(1.2, 0.55 + 0.25 * violAmt[pk]))
        : (vt === 3
          ? Math.max(rawGroundReq[pk], ceilY[pk] - 0.35)
          : Math.min(ceilY[pk], Math.max(rawGroundReq[pk], gEnv) + Math.min(0.85, 0.35 + 0.25 * violAmt[pk])));

      let tx = px[pk], ty = vertY, tz = pz[pk], isSide = false;
      if (vt === 2 && sideChoice) {
        const pushD = sideChoice.d + 0.9;
        tx = px[pk] + sideChoice.px * sideChoice.sgn * pushD;
        tz = pz[pk] + sideChoice.pz * sideChoice.sgn * pushD;
        const gNew = groundAt ? groundAt(tx, tz) : -Infinity;
        ty = Number.isFinite(gNew) ? Math.max(py[pk], gNew + groundClear) : py[pk];
        isSide = true;
      }
      const urgentGround = vt === 1 && Number.isFinite(rawGroundReq[pk]) && py[pk] < rawGroundReq[pk] - groundClear + 0.85;
      actions.push({ t: pk * dt, x: tx, y: ty, z: tz, vertY, vt, isSide, viol: violAmt[pk], urgentGround });
    }
  }
  if (!actions.length) return { K, T, maxViol, maxUnderGround, changed: false };

  const newK = K.slice(), newT = T.slice(), newTk = Array.from(tk);
  let changed = false;
  const canLift = (kc, idx, vt) => {
    if (!kc || kc.gate) return false;
    if (idx === 0 && vt !== 1) return false;
    if (isVertTag(kc.tag) && vt !== 1) return false;
    if (kc.key && !kc.obsKnot && idx < newK.length - 1 && vt !== 1) return false;
    return true;
  };

  for (let ai = actions.length - 1; ai >= 0; ai--) {
    const act = actions[ai];
    let seg = 0;
    while (seg < newT.length - 1 && newTk[seg + 1] < act.t) seg++;

    const mergeDist = act.urgentGround ? 1.2 : (act.isSide ? 7.0 : 5.0);
    const mergeTime = act.urgentGround ? 0.14 : (act.isSide ? 1.2 : 1.0);
    let nearIdx = -1, bestD = Infinity;
    for (const cand of [seg, seg + 1]) {
      const kc = newK[cand];
      if (!canLift(kc, cand, act.vt) || (act.isSide && kc.key)) continue;
      const dHoriz = Math.hypot(kc.x - act.x, kc.z - act.z);
      if (!act.isSide && act.vt !== 3 && act.viol > 1.2 && dHoriz > 1.8 && kc.y >= act.vertY - 0.3) continue;
      if (Math.abs(newTk[cand] - act.t) < mergeTime && dHoriz < mergeDist && dHoriz < bestD) {
        bestD = dHoriz; nearIdx = cand;
      }
    }

    const segHoriz = Math.hypot(newK[seg + 1].x - newK[seg].x, newK[seg + 1].z - newK[seg].z);
    if (
      !act.isSide && !act.urgentGround && act.vt !== 3 && segHoriz < 14.0 &&
      canLift(newK[seg], seg, act.vt) && canLift(newK[seg + 1], seg + 1, act.vt) &&
      !isVertTag(newK[seg].tag) && !isVertTag(newK[seg + 1].tag)
    ) {
      for (const idx of [seg, seg + 1]) {
        newK[idx].y = Math.max(newK[idx].y, act.y);
        if ((newK[idx].wY ?? newK[idx].w) < 0.18) newK[idx].wY = 0.18;
      }
      changed = true;
      continue;
    }

    if (nearIdx >= 0) {
      const kc = newK[nearIdx];
      if (act.isSide) {
        kc.x = act.x; kc.z = act.z; kc.y = Math.max(kc.y, act.y);
        kc.wXZ = Math.min(0.45, Math.max(0.16, (kc.wXZ ?? kc.w) * 1.6));
      } else {
        kc.y = act.vt === 3 ? Math.min(kc.y, act.y) : Math.max(kc.y, act.urgentGround ? act.vertY + 0.5 : act.y);
        if ((kc.wXZ ?? kc.w) === 0) { kc.x = act.x; kc.z = act.z; }
        const wMax = act.urgentGround ? 2.6 : (act.vt === 1 ? 1.2 : 0.85);
        const wInit = act.urgentGround ? 0.65 : (act.vt === 1 ? 0.24 : 0.22);
        kc.wY = Math.min(wMax, Math.max(wInit, (kc.wY ?? kc.w) * 1.65));
      }
      kc.obsKnot = true;
      changed = true;
      continue;
    }

    // Never push a gate centre; keep obstacle pushes >= 0.22 s from gates, ground >= 0.04 s
    const gateGap = act.vt !== 1 ? 0.22 : 0.04;
    if (
      (newK[seg].gate && act.t - newTk[seg] < gateGap) ||
      (newK[seg + 1].gate && newTk[seg + 1] - act.t < gateGap)
    ) continue;

    const useSide = act.isSide && !newK[seg].sideDodged && !newK[seg + 1].sideDodged;
    if (!act.urgentGround && !useSide) {
      let nudged = false;
      for (const idx of [seg, seg + 1]) {
        if (Math.hypot(newK[idx].x - act.x, newK[idx].z - act.z) < 2.0 && canLift(newK[idx], idx, act.vt)) {
          newK[idx].y = Math.max(newK[idx].y, act.vertY);
          newK[idx].wY = Math.min(0.85, Math.max(0.24, (newK[idx].wY ?? newK[idx].w) * 1.6));
          nudged = true; changed = true; break;
        }
      }
      if (nudged) continue;
    }

    const spanT = Math.max(0.12, newT[seg]);
    const frac = clamp((act.t - newTk[seg]) / spanT, 0.12, 0.88);
    const a = newK[seg], b = newK[seg + 1];
    const wVert = act.urgentGround ? 0.65 : (act.vt === 1 ? 0.24 : 0.22);
    const ins = makeKnot(
      useSide ? act.x : a.x + (b.x - a.x) * frac,
      useSide ? act.y : (act.urgentGround ? act.vertY + 0.5 : act.vertY),
      useSide ? act.z : a.z + (b.z - a.z) * frac,
      {
        tag: a.tag === b.tag ? a.tag : 'avoid',
        trick: a.moveIdx === b.moveIdx ? a.trick : null,
        moveIdx: a.moveIdx === b.moveIdx ? a.moveIdx : -1,
        src: a.src + (b.src - a.src) * frac,
        speedCap: a.speedCap > 0 && b.speedCap > 0 ? a.speedCap * (1 - frac) + b.speedCap * frac : 0,
        speedFloor: a.speedFloor > 0 && b.speedFloor > 0 ? a.speedFloor * (1 - frac) + b.speedFloor * frac : 0,
        w: wVert, wXZ: useSide ? 0.14 : 0, wY: useSide ? 0 : wVert,
        obsKnot: true, sideDodged: useSide,
      },
    );
    const t1 = Math.max(0.1, spanT * frac, d3(a, ins) / (L.vmax * 0.85));
    const t2 = Math.max(0.1, spanT * (1 - frac), d3(ins, b) / (L.vmax * 0.85));
    newK.splice(seg + 1, 0, ins);
    newT.splice(seg, 1, t1, t2);
    newTk.splice(seg + 1, 0, newTk[seg] + t1);
    changed = true;
  }

  if (changed) smoothKnotAltitudes(newK, L.glideSlope ?? 0.16, clampOpts);
  return { K: newK, T: newT, maxViol, maxUnderGround, changed };
}

// ---------- Iterative segment time allocation

function allocateTimes(K, TInit, L, drag, { iters = 36, dt, v0, wV0, wAccEnd } = {}) {
  const n = K.length - 1;
  const segDist = new Float64Array(n), segAllowDown = new Uint8Array(n);
  const segCap = new Float64Array(n), segFloor = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    segDist[i] = d3(K[i], K[i + 1]);
    const tA = K[i].tag, tB = K[i + 1].tag;
    if ((isVertTag(tA) && isVertTag(tB)) || tA === 'split_s_roll' || tB === 'split_s_roll') segAllowDown[i] = 1;
    const cA = K[i].speedCap || 0, cB = K[i + 1].speedCap || 0;
    segCap[i] = cA > 0 && cB > 0 ? 0.5 * (cA + cB) : (cA || cB || 0);
    const fA = K[i].speedFloor || 0, fB = K[i + 1].speedFloor || 0;
    segFloor[i] = fA > 0 && fB > 0 ? 0.5 * (fA + fB) : 0;
  }

  const T = TInit.slice();
  const r = new Float64Array(n), rCrest = new Float64Array(n);
  const fMax = L.fMaxG * G, fMin = (L.fMinG ?? 0.35) * G, fyMin = (L.fyMinG ?? 0.25) * G;
  const upYMin = L.upYMin ?? 0.16;
  const bankSlope = Math.sqrt(Math.max(0.1, 1 / (upYMin * upYMin) - 1));
  const downMax = L.downMaxG * G;
  const wMaxRad = L.wMaxDeg * DEG2RAD, wTrickRad = Math.min(390, L.wMaxDeg * 1.32) * DEG2RAD;
  const jTarget = L.jMax * 0.5, vMinFrac = L.vMinFrac ?? 0.26;
  let S = null, kin = null;

  for (let it = 0; it < iters; it++) {
    S = solveTrajectory(K, T, { dt, lam: 1, tens: L.tens, tensY: L.tensY ?? L.tens, W: L.W, v0, wV0, wAccEnd });
    kin = computeDerivatives(S, drag);
    const { N, dt: sDt, tk } = S;
    const { speed, ax, ay, az, jerk, fx, fy, fz, fMag, tiltRate } = kin;
    rCrest.fill(0);

    for (let i = 0; i < n; i++) {
      const i0 = Math.max(0, Math.floor(tk[i] / sDt));
      const i1 = Math.min(N - 1, Math.ceil(tk[i + 1] / sDt));
      const vmaxSeg = segCap[i] > 0 ? Math.min(L.vmax, segCap[i]) : L.vmax;
      const allowDown = segAllowDown[i] === 1;
      const wLim = allowDown ? wTrickRad : wMaxRad;

      let m = 0, mCrest = 0, jSum2 = 0, jPeak = 0;
      for (let q = i0; q <= i1; q++) {
        const jq = jerk[q];
        jSum2 += jq * jq;
        if (jq > jPeak) jPeak = jq;

        let rq = Math.max(speed[q] / vmaxSeg, Math.sqrt(Math.hypot(ax[q], ay[q], az[q]) / L.aMax));
        const fm = fMag[q];
        if (fm > fMax) rq = Math.max(rq, Math.sqrt(Math.max(1, (fm - G) / Math.max(1, fMax - G))));
        if (!allowDown) {
          if (ay[q] < -downMax) { const rd = Math.sqrt((-ay[q]) / downMax); rq = Math.max(rq, rd); mCrest = Math.max(mCrest, rd); }
          if (fy[q] < fyMin) { const rfy = Math.sqrt(Math.max(1, (G - fy[q]) / Math.max(1, G - fyMin))); rq = Math.max(rq, rfy); mCrest = Math.max(mCrest, rfy); }
          if (fm < fMin) { const rfm = Math.sqrt(Math.max(1, (G - fm) / Math.max(1, G - fMin))); rq = Math.max(rq, rfm); mCrest = Math.max(mCrest, rfm); }
          if (fm > 1.0 && fy[q] < upYMin * fm) {
            const fHAllow = Math.max(1.0, Math.max(fy[q], fyMin) * bankSlope);
            rq = Math.max(rq, Math.sqrt(Math.max(1, Math.hypot(fx[q], fz[q]) / fHAllow)));
          }
        }
        if (tiltRate[q] > wLim) rq = Math.max(rq, Math.cbrt(tiltRate[q] / wLim));
        if (rq > m) m = rq;
      }
      const jRms = Math.sqrt(jSum2 / Math.max(1, i1 - i0 + 1));
      r[i] = Math.max(m, Math.cbrt(jRms / jTarget), Math.cbrt(jPeak / (L.jMax * 1.15)));
      rCrest[i] = mCrest;
    }

    // Spread vertical crest slowdown symmetrically to neighbouring segments to avoid fast-slow Gibbs overshoot
    for (let i = 0; i < n; i++) {
      const c = rCrest[i];
      if (c <= 1.05) continue;
      if (i > 0 && !segAllowDown[i - 1]) r[i - 1] = Math.max(r[i - 1], 0.5 + 0.5 * c);
      if (i + 1 < n && !segAllowDown[i + 1]) r[i + 1] = Math.max(r[i + 1], 0.5 + 0.5 * c);
    }

    const alpha = it < 16 ? 0.55 : 0.3;
    let maxRelChange = 0;
    for (let i = 0; i < n; i++) {
      const d = segDist[i];
      const vmaxSeg = segCap[i] > 0 ? Math.min(L.vmax, segCap[i]) : L.vmax;
      const rBlend = 0.5 * r[i] + 0.25 * (i > 0 ? r[i - 1] : r[i]) + 0.25 * (i + 1 < n ? r[i + 1] : r[i]);
      const scale = clamp(Math.pow(Math.max(0.05, rBlend), alpha), 0.75, 1.35);
      const tMin = Math.max(0.06, d / (vmaxSeg * 1.08));
      const tMax = segFloor[i] > 0 ? Math.max(tMin * 1.08, d / segFloor[i]) : d / (vmaxSeg * vMinFrac) + 0.25;
      const tNew = clamp(T[i] * scale, tMin, tMax);
      maxRelChange = Math.max(maxRelChange, Math.abs(tNew - T[i]) / Math.max(1e-4, T[i]));
      T[i] = tNew;
    }
    if (it >= 12 && maxRelChange < 0.004) break;
  }
  return { T, S, kin };
}

// ---------- Differential-flatness attitude with parallel transport & yaw-rate limit

function parallelTransport(fwdPrev, upPrev, up) {
  const c = vecDot(upPrev, up);
  if (1 + c > 1e-5) {
    const k = vecDot(fwdPrev, up) / (1 + c);
    return vecNorm({ x: fwdPrev.x - k * (upPrev.x + up.x), y: fwdPrev.y - k * (upPrev.y + up.y), z: fwdPrev.z - k * (upPrev.z + up.z) });
  }
  const d = vecDot(fwdPrev, up);
  return vecNorm({ x: fwdPrev.x - up.x * d, y: fwdPrev.y - up.y * d, z: fwdPrev.z - up.z * d });
}

function rotateAroundAxis(v, axis, rad) {
  const c = Math.cos(rad), s = Math.sin(rad), kxv = vecCross(axis, v), kdv = vecDot(axis, v), omc = 1 - c;
  return {
    x: v.x * c + kxv.x * s + axis.x * kdv * omc,
    y: v.y * c + kxv.y * s + axis.y * kdv * omc,
    z: v.z * c + kxv.z * s + axis.z * kdv * omc,
  };
}

function slerpUnitVec(a, b, t, fallbackAxis = null) {
  const c = clamp(vecDot(a, b), -1, 1);
  if (c > 0.9999) return vecNorm({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }) || a;
  if (c < -0.999) {
    const ax = fallbackAxis || vecNorm(vecCross(a, Math.abs(a.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }));
    return vecNorm(rotateAroundAxis(a, ax, Math.PI * t)) || a;
  }
  const theta = Math.acos(c), invSin = 1 / Math.sin(theta);
  const w0 = Math.sin((1 - t) * theta) * invSin, w1 = Math.sin(t * theta) * invSin;
  return vecNorm({ x: a.x * w0 + b.x * w1, y: a.y * w0 + b.y * w1, z: a.z * w0 + b.z * w1 }) || a;
}

// Compute differential-flatness attitude at every uniform-time sample:
// 1) up = f / |f| with zero damping wherever thrust >= threshold; carry smoothly through low-thrust
//    windows (ballistic Split-S performs a 180 deg axial roll about velocity, then pitches into pull-through).
// 2) forward = 3D velocity projected perpendicular to up, parallel-transported with Pythagorean yaw-rate cap.
// 3) gap_spin = smooth 360 deg body yaw about the physical `up` axis (< 500 deg/s).
export function computeAttitudes(S, kin, {
  yawRateDeg = 380, wMaxDeg = 300, sampleTags = null, planTricks = [], sampleMoveIdx = null,
} = {}) {
  const { N, dt, px, pz } = S;
  const { vx, vy, vz, speed, fx, fy, fz, fMag } = kin;

  // Step 1: exact physical thrust axis `up[i]`
  const upArr = new Array(N), lowMask = new Uint8Array(N), isOverride = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const thresh = (sampleTags && sampleTags[i] === 'split_s_roll') ? 0.50 * G : LOW_THRUST;
    if (fMag[i] >= thresh) {
      const inv = 1 / fMag[i];
      upArr[i] = { x: fx[i] * inv, y: fy[i] * inv, z: fz[i] * inv };
    } else {
      lowMask[i] = 1;
    }
  }

  const maxLowRateRad = Math.min(Math.max(wMaxDeg * 1.25, 340), 390) * DEG2RAD;
  for (let i = 0; i < N; ) {
    if (!lowMask[i]) { i++; continue; }
    let a = i;
    while (i < N && lowMask[i]) i++;
    let b = i - 1;

    let isSplitSRoll = false;
    if (sampleTags) {
      for (let k = Math.max(0, a - 2); k <= Math.min(N - 1, b + 2); k++) {
        if (sampleTags[k] === 'split_s_roll') { isSplitSRoll = true; break; }
      }
    }

    const upA0 = a > 0 && upArr[a - 1] ? upArr[a - 1] : { x: 0, y: 1, z: 0 };
    const upB0 = b + 1 < N && upArr[b + 1] ? upArr[b + 1] : upA0;
    const rawAng = isSplitSRoll ? Math.PI * 1.4 : Math.acos(clamp(vecDot(upA0, upB0), -1, 1));
    const minSamples = Math.ceil(((Math.PI * 0.5) * rawAng) / Math.max(1e-3, maxLowRateRad * dt));
    if (minSamples > b - a + 1) {
      const pad = Math.ceil((minSamples - (b - a + 1)) * 0.5);
      a = Math.max(1, a - pad);
      b = Math.min(N - 2, b + pad);
      while (i <= b && i < N) i++;
    }

    const upStart = a > 0 && upArr[a - 1] ? upArr[a - 1] : { x: 0, y: 1, z: 0 };
    const upEnd = b + 1 < N && upArr[b + 1] ? upArr[b + 1] : upStart;
    const count = b - a + 1;
    const mid = Math.floor((a + b) * 0.5);
    const vMid = vecNorm({ x: vx[mid], y: vy[mid], z: vz[mid] }) || { x: 0, y: 0, z: 1 };

    if (isSplitSRoll) {
      const upInv = vecNorm(rotateAroundAxis(upStart, vMid, Math.PI)) || { x: 0, y: -1, z: 0 };
      const rollFrac = 0.72;
      for (let k = a; k <= b; k++) {
        const u = (k - a + 1) / (count + 1);
        upArr[k] = u <= rollFrac
          ? (vecNorm(rotateAroundAxis(upStart, vMid, Math.PI * smooth01(u / rollFrac))) || upStart)
          : slerpUnitVec(upInv, upEnd, smooth01((u - rollFrac) / (1 - rollFrac)));
        isOverride[k] = 1;
      }
    } else {
      const pitchAxis = vecNorm(vecCross(upStart, vMid));
      for (let k = a; k <= b; k++) {
        upArr[k] = slerpUnitVec(upStart, upEnd, smooth01((k - a + 1) / (count + 1)), pitchAxis);
      }
    }
  }

  // Step 2: full-3D velocity projection + parallel transport + yaw-rate limit
  const fwdArr = new Array(N);
  const maxYawStep = yawRateDeg * DEG2RAD * dt;
  {
    const up0 = upArr[0];
    let f0 = null;
    for (let k = 0; k < Math.min(N, 8); k++) {
      if (speed[k] <= 0.25) continue;
      const vh = { x: vx[k] / speed[k], y: vy[k] / speed[k], z: vz[k] / speed[k] };
      const d = vecDot(vh, up0);
      const proj = { x: vh.x - up0.x * d, y: vh.y - up0.y * d, z: vh.z - up0.z * d };
      if (Math.hypot(proj.x, proj.y, proj.z) > 0.2) { f0 = vecNorm(proj); break; }
    }
    if (!f0) {
      const ref = Math.abs(up0.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
      const d = vecDot(ref, up0);
      f0 = vecNorm({ x: ref.x - up0.x * d, y: ref.y - up0.y * d, z: ref.z - up0.z * d });
    }
    fwdArr[0] = f0;
  }

  for (let k = 1; k < N; k++) {
    const up = upArr[k];
    const fPt = parallelTransport(fwdArr[k - 1], upArr[k - 1], up) || fwdArr[k - 1];
    const rPt = vecNorm(vecCross(up, fPt)) || { x: 1, y: 0, z: 0 };
    const sp = speed[k];
    if (sp <= 0.25) { fwdArr[k] = fPt; continue; }

    const vh = { x: vx[k] / sp, y: vy[k] / sp, z: vz[k] / sp };
    const d = vecDot(vh, up);
    const pxV = vh.x - up.x * d, pyV = vh.y - up.y * d, pzV = vh.z - up.z * d;
    const pLen = Math.hypot(pxV, pyV, pzV);
    const wPerp = pLen <= 0.24 ? 0 : (pLen >= 0.45 ? 1 : smooth01((pLen - 0.24) / 0.21));
    const wVel = wPerp * (sp >= 1.0 ? 1 : smooth01((sp - 0.25) / 0.75));
    if (wVel <= 1e-4) { fwdArr[k] = fPt; continue; }

    const fVel = { x: pxV / pLen, y: pyV / pLen, z: pzV / pLen };
    const cosY = clamp(vecDot(fVel, fPt), -1, 1), sinY = clamp(vecDot(fVel, rPt), -1, 1);
    if (cosY < -0.92 && wPerp < 0.85) { fwdArr[k] = fPt; continue; }

    const ptAng = Math.acos(clamp(vecDot(fwdArr[k - 1], fPt), -1, 1));
    const availYaw = ptAng < maxYawStep ? Math.sqrt(Math.max(0, maxYawStep * maxYawStep - ptAng * ptAng)) : 0;
    const stepYaw = clamp(Math.atan2(sinY, cosY) * wVel, -availYaw, availYaw);
    const c = Math.cos(stepYaw), s = Math.sin(stepYaw);
    fwdArr[k] = vecNorm({ x: fPt.x * c + rPt.x * s, y: fPt.y * c + rPt.y * s, z: fPt.z * c + rPt.z * s }) || fPt;
  }

  // Step 3: gap_spin 360 deg yaw about the physical `up` axis
  const spinMask = new Uint8Array(N);
  for (const tr of planTricks) {
    if (tr.type !== 'gap_spin') continue;
    let bestIdx = -1, bestD2 = Infinity, anyIdx = -1, anyD2 = Infinity;
    for (let k = 0; k < N; k++) {
      const d2 = (px[k] - tr.centre.x) ** 2 + (pz[k] - tr.centre.z) ** 2;
      if (d2 < anyD2) { anyD2 = d2; anyIdx = k; }
      if ((tr.moveIdx == null || !sampleMoveIdx || sampleMoveIdx[k] === tr.moveIdx) && d2 < bestD2) {
        bestD2 = d2; bestIdx = k;
      }
    }
    const idx = bestIdx >= 0 ? bestIdx : anyIdx;
    if (idx < 0) continue;

    const tCentre = idx * dt;
    const halfSpan = Math.max(0.80, ((tr.span || 12) * 0.5) / Math.max(4, speed[idx]));
    const t0 = Math.max(0, tCentre - halfSpan), t1 = Math.min((N - 1) * dt, tCentre + halfSpan);
    const dur = Math.max(0.4, t1 - t0);
    for (let k = 0; k < N; k++) {
      const tk = k * dt;
      if (tk < t0 - 1e-6 || tk > t1 + 1e-6) continue;
      const yaw = 2 * Math.PI * smooth01((tk - t0) / dur);
      const up = upArr[k], f0 = fwdArr[k];
      const r0 = vecNorm(vecCross(up, f0)) || { x: 1, y: 0, z: 0 };
      const c = Math.cos(yaw), s = Math.sin(yaw);
      fwdArr[k] = vecNorm({ x: f0.x * c + r0.x * s, y: f0.y * c + r0.y * s, z: f0.z * c + r0.z * s }) || f0;
      spinMask[k] = 1;
      isOverride[k] = 1;
    }
  }

  const att = new Array(N);
  for (let k = 0; k < N; k++) att[k] = orthoAttitude(fwdArr[k], upArr[k]);
  return { att, isOverride, spinMask };
}

// ---------- Top-level trajectory planner

export function planTrajectory(rawPts, {
  profileName = 'freestyle5', drag = 0.035, startSpeed = undefined, clampOpts = null,
} = {}) {
  const L = getTrajLimits(profileName);
  let K = extractKnots(rawPts);
  const n = K.length - 1;
  if (n < 1) return null;

  const hasClamp = Boolean(clampOpts && (clampOpts.groundAt || clampOpts.topAt));
  if (hasClamp) clearKnots(K, clampOpts, L.glideSlope);

  let T = new Array(n);
  for (let i = 0; i < n; i++) {
    const cap = K[i].speedCap > 0 && K[i + 1].speedCap > 0 ? Math.min(L.vmax, 0.5 * (K[i].speedCap + K[i + 1].speedCap)) : L.vmax;
    T[i] = Math.max(0.12, d3(K[i], K[i + 1]) / (cap * 0.65));
  }

  let v0 = null, wV0 = 0;
  const effStart = startSpeed !== undefined ? startSpeed : (K[0].tag === 'start' ? L.vStart : null);
  if (effStart != null && effStart > 0) {
    const dir0 = vecNorm({ x: K[1].x - K[0].x, y: K[1].y - K[0].y, z: K[1].z - K[0].z }) || { x: 0, y: 0, z: 1 };
    const sp0 = Math.min(effStart, L.vmax * 0.65);
    v0 = { x: dir0.x * sp0, y: dir0.y * sp0, z: dir0.z * sp0 };
    wV0 = L.W * 0.015;
  }
  const wAccEnd = L.W * 0.002;

  const warmDt = T.reduce((a, b) => a + b, 0) > 25 ? Math.min(0.1, L.dt * 1.5) : L.dt;
  let res = allocateTimes(K, T, L, drag, { iters: 36, dt: warmDt, v0, wV0, wAccEnd });
  T = res.T;
  if (warmDt !== L.dt) {
    res = allocateTimes(K, T, L, drag, { iters: 12, dt: L.dt, v0, wV0, wAccEnd });
    T = res.T;
  }

  if (hasClamp) {
    for (let pass = 0; pass < 10; pass++) {
      const ref = refineClearanceKnots(res.S, res.kin, K, T, L, clampOpts);
      if (!ref.changed || (ref.maxViol < 0.10 && ref.maxUnderGround <= 0)) break;
      if (pass >= 7 && ref.maxUnderGround <= 0) break;
      K = ref.K; T = ref.T;
      res = allocateTimes(K, T, L, drag, { iters: pass < 3 ? 16 : 12, dt: L.dt, v0, wV0, wAccEnd });
      T = res.T;
    }
  }
  return { K, T, S: res.S, kin: res.kin, limits: L };
}
