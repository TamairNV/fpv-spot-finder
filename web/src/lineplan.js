// Pure waypoint planner for Watch line (v1 and v2 line JSON, zero THREE imports).
// Converts line moves + environment lookups into ordered 3D control points with tags,
// gate alignment instructions, move anchors, and trick metadata.

import {
  WEAVE_OUT,
  clamp,
  getProfile,
  buildPowerLoop,
  buildSplitS,
  buildOverTop,
  buildDropTurn,
  buildSingleWeave,
} from './tricks.js';

const DECK_T = 2.5;
const SKIM_CROWN_CLEAR = 2.5;

const SKIM_RING_8 = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071],
];

function hasCrownAt(x, z, y, groundAt, topAt) {
  const g = groundAt(x, z);
  const top = topAt(x, z, y);
  return Number.isFinite(top) && Number.isFinite(g) && top > g + 0.75 && top > y - 0.5;
}

function isSkimPointClear(x, z, y, clearM, groundAt, topAt) {
  if (hasCrownAt(x, z, y, groundAt, topAt)) return false;
  const rMid = clearM * 0.5;
  for (let i = 0; i < 8; i++) {
    const [cx, cz] = SKIM_RING_8[i];
    if (hasCrownAt(x + cx * rMid, z + cz * rMid, y, groundAt, topAt)) return false;
    if (hasCrownAt(x + cx * clearM, z + cz * clearM, y, groundAt, topAt)) return false;
  }
  return true;
}

// Compute the lateral shift along `away` needed at (x, z) so the skim stays >= clearM from crowns.
export function skimLateralShift(x, z, away, groundAt, topAt, clearM = SKIM_CROWN_CLEAR, maxShift = 10) {
  const y0 = groundAt(x, z) + 2;
  if (isSkimPointClear(x, z, y0, clearM, groundAt, topAt)) return 0;

  for (let s = 0.5; s <= maxShift + 1e-6; s += 0.5) {
    const cx = x + away.x * s;
    const cz = z + away.z * s;
    const cy = groundAt(cx, cz) + 2;
    if (isSkimPointClear(cx, cz, cy, clearM, groundAt, topAt)) return s;
  }

  // Fallback for narrow corridors (crowns on both sides): pick shift maximizing nearest obstacle distance
  let bestShift = 0;
  let bestDist = -1;
  const lim = Math.min(6, maxShift);
  for (let s = 0; s <= lim + 1e-6; s += 0.5) {
    const cx = x + away.x * s;
    const cz = z + away.z * s;
    const cy = groundAt(cx, cz) + 2;
    let dClear = clearM;
    if (hasCrownAt(cx, cz, cy, groundAt, topAt)) {
      dClear = 0;
    } else {
      for (let r = 0.5; r <= clearM + 1e-6; r += 0.5) {
        let hit = false;
        for (let i = 0; i < 8; i++) {
          const [ox, oz] = SKIM_RING_8[i];
          if (hasCrownAt(cx + ox * r, cz + oz * r, cy, groundAt, topAt)) { hit = true; break; }
        }
        if (hit) { dClear = r; break; }
      }
    }
    if (dClear > bestDist) {
      bestDist = dClear;
      bestShift = s;
    }
  }
  return bestShift;
}

// Plain move names for moves without v2 trick data (v1 lines, or a v2 move the pipeline left plain).
export const KIND_NAME = {
  gap: 'Gap', orbit: 'Orbit', dive: 'Dive', skim: 'Proximity skim', edge: 'Edge run', wall: 'Wall run',
  arch: 'Arch', weave: 'Arch weave', over_top: 'Over the top', drop_turn: 'Drop turn', point: 'Waypoint',
};

export const MOVE_COLOUR = {
  gap: '#ff3b7f',
  gap_spin: '#ff3b7f',
  orbit: '#ffb800',
  power_loop: '#f97316',
  over_top: '#f59e0b',
  split_s: '#a855f7',
  drop_turn: '#c084fc',
  dive: '#b36bff',
  skim: '#38bdf8',
  edge: '#38bdf8',
  wall: '#38bdf8',
  arch: '#fb923c',
  weave: '#fb923c',
  point: '#4ade80',
};

export const STYLE_ORDER = ['custom', 'flowy', 'technical', 'beginner'];
export const STYLE_LABEL = {
  flowy: 'Flowy',
  technical: 'Technical',
  beginner: 'Beginner',
  custom: 'Mine',
};

export function isV2Line(line) {
  if (!line) return false;
  if (line.v === 2) return true;
  return Boolean(line.moves?.some((m) => m.length >= 7 && m[6] && typeof m[6] === 'object'));
}

function norm2(dx, dz) {
  const l = Math.hypot(dx, dz);
  return l > 1e-6 ? { x: dx / l, z: dz / l } : { x: 0, z: -1 };
}

function bngAxisTo3D(axis) {
  if (!Array.isArray(axis) || axis.length < 2) return null;
  const ux = Number(axis[0]);
  const uy = Number(axis[1]);
  const l = Math.hypot(ux, uy);
  if (!Number.isFinite(l) || l < 1e-6) return null;
  return { x: ux / l, z: -uy / l };
}

function moveTargetHint(move, gapL) {
  if (!move) return null;
  const bend = Array.isArray(move[5]) ? move[5] : null;
  if (bend) return { x: bend[2], z: -bend[3] };
  const xMeta = move.length >= 7 && move[6] && typeof move[6] === 'object' ? move[6] : null;
  if (xMeta?.from) return { x: xMeta.from[0], z: -xMeta.from[1] };
  if (xMeta?.axis && (xMeta.trick === 'gap' || xMeta.trick === 'gap_spin' || move[0] === 'gap')) {
    const ax = bngAxisTo3D(xMeta.axis);
    if (ax) return { x: move[3] - ax.x * gapL, z: -move[4] - ax.z * gapL };
  }
  if (xMeta?.tree) return { x: xMeta.tree[0], z: -xMeta.tree[1] };
  return { x: move[3], z: -move[4] };
}

function wrapDelta(from, to, dir) {
  let d = to - from;
  if (dir < 0) {
    while (d > 0) d -= 2 * Math.PI;
    while (d <= -2 * Math.PI) d += 2 * Math.PI;
  } else {
    while (d < 0) d += 2 * Math.PI;
    while (d >= 2 * Math.PI) d -= 2 * Math.PI;
  }
  return d;
}

// Compute a tangential-entry (and optional tangential-exit) circle orbit around (cx, cz).
function buildTangentialOrbit({ cx, cz, rad, y, prev, nextHint, moveIdx }) {
  const vx = prev.x - cx;
  const vz = prev.z - cz;
  const dist = Math.hypot(vx, vz);
  const dir = -1; // consistent orbit direction (matches v1)
  let a0;
  if (dist > rad + 0.5) {
    const phi = Math.atan2(vz, vx);
    const alpha = Math.acos(clamp(rad / dist, -1, 1));
    // For tangent T = dir * (-sin a0, cos a0), (P - prev).T = dist * dir * sin(a0 - phi) > 0
    a0 = phi + dir * alpha;
  } else {
    a0 = Math.atan2(vz, vx);
  }

  let sweep = dir * 2 * Math.PI;
  if (nextHint) {
    const nx = nextHint.x - cx;
    const nz = nextHint.z - cz;
    const nDist = Math.hypot(nx, nz);
    if (nDist > rad + 1.5) {
      const phiN = Math.atan2(nz, nx);
      const alphaN = Math.acos(clamp(rad / nDist, -1, 1));
      // Exit tangent: (next - P).T > 0 => dir * sin(aExit - phiN) < 0 => aExit = phiN - dir * alphaN
      const aExit = phiN - dir * alphaN;
      const baseDelta = wrapDelta(a0, aExit, dir); // in (-2pi, 0] for dir=-1
      // Pick closest sweep to one full turn in [1.5*pi, 2.5*pi]
      const cand1 = baseDelta; // in (-2pi, 0]
      const cand2 = baseDelta + dir * 2 * Math.PI; // in (-4pi, -2pi]
      const target = dir * 2 * Math.PI;
      const chosen = Math.abs(cand2 - target) < Math.abs(cand1 - target) ? cand2 : cand1;
      if (Math.abs(chosen) >= 1.5 * Math.PI && Math.abs(chosen) <= 2.5 * Math.PI) {
        sweep = chosen;
      }
    }
  }

  const arcLen = Math.abs(sweep) * rad;
  const steps = Math.max(24, Math.ceil(arcLen / 0.35));
  const pts = [];
  for (let k = 0; k <= steps; k++) {
    const a = a0 + (k / steps) * sweep;
    pts.push({
      x: cx + Math.cos(a) * rad,
      y,
      z: cz + Math.sin(a) * rad,
      tag: 'orbit',
      moveIdx,
      trick: 'orbit',
      smoothCurve: k > 0 && k < steps,
    });
  }
  return pts;
}

// Probe vertical room on both sides of a tree for power_loop / split_s.
// Checks both the bottom corridor AND (for power_loop) the ascending/descending loop faces
// so trees hemmed in by neighbouring canopy are honestly replaced by upright moves.
function probeVerticalTrickRoom({
  cx, cz, dx, dz, pxBase, pzBase, baseLat, alongMin, alongMax, topY, groundAt, topAt, checkLoopArc = false,
}) {
  const candidates = [
    { sideSign: 1, lat: baseLat },
    { sideSign: -1, lat: baseLat },
    { sideSign: 1, lat: Math.min(9.0, baseLat + 1.5) },
    { sideSign: -1, lat: Math.min(9.0, baseLat + 1.5) },
  ];
  let best = null;
  for (const cand of candidates) {
    let floorY = -Infinity;
    for (let a = alongMin; a <= alongMax + 1e-6; a += 2) {
      const sx = cx + dx * a + pxBase * cand.lat * cand.sideSign;
      const sz = cz + dz * a + pzBase * cand.lat * cand.sideSign;
      const g = groundAt(sx, sz);
      const t = topAt(sx, sz, Infinity);
      const f = Number.isFinite(t) && t > g + 0.5 ? t + 2.5 : g + 2.0;
      if (f > floorY) floorY = f;
    }
    let effTopY = topY;
    let availH = effTopY - floorY;
    // Also verify ascending/descending loop faces clear neighbouring trees (not just bottom pass)
    if (checkLoopArc && availH >= 9.0) {
      const Ry = clamp(availH / 2, 4.5, 6.5);
      const botY = effTopY - 2 * Ry;
      const midY = botY + Ry;
      const Rx = clamp(Math.max(Math.sqrt(3.75 * Ry) / 0.88, 0.85 * Ry), 3.8, 5.6);
      let maxHit = 0;
      for (let k = 1; k < 36; k++) {
        const phi = (k / 36) * 2 * Math.PI;
        const along = Rx * Math.sin(phi) * (1 + 0.12 * Math.cos(phi));
        const y = midY - Ry * Math.cos(phi);
        const ch = Math.cos(phi * 0.5);
        const ch2 = ch * ch;
        const latHere = cand.lat * ch2 * ch2;
        const sx = cx + dx * along + pxBase * latHere * cand.sideSign;
        const sz = cz + dz * along + pzBase * latHere * cand.sideSign;
        const g = groundAt(sx, sz);
        let tMax = topAt(sx, sz, Infinity);
        for (const [ox, oz] of [[0.8, 0], [-0.8, 0], [0, 0.8], [0, -0.8]]) {
          const tn = topAt(sx + ox, sz + oz, Infinity);
          if (Number.isFinite(tn) && tn > tMax) tMax = tn;
        }
        const req = Number.isFinite(tMax) && tMax > g + 0.5 ? tMax + 0.8 : g + 1.5;
        if (req - y > maxHit) maxHit = req - y;
      }
      if (maxHit > 3.5) {
        availH = 0; // neighbouring canopy blocks the vertical loop face
      } else if (maxHit > 0) {
        // Shift whole loop smoothly upward instead of distorting individual knots
        effTopY += maxHit;
        floorY += maxHit;
        availH = effTopY - floorY;
      }
    }
    if (!best || availH > best.availH + 0.4) {
      best = { sideSign: cand.sideSign, lat: cand.lat, floorY, topY: effTopY, availH };
    }
  }
  return best;
}

export function planWaypoints(line, env = {}) {
  const groundAt = env.groundAt || (() => 0);
  const topAt = env.topAt || ((x, z) => groundAt(x, z));
  const deckHeightAt = env.deckHeightAt || (() => 12);
  const findGate = env.findGate || (() => null);
  const findTree = env.findTree || (() => null);
  const half = env.half ?? Infinity;

  const prof = getProfile(env.profile);
  const cruise = env.cruiseSpeed ?? prof.cruise;
  const rMin = prof.r_min;
  const gapL = clamp(1.5 * cruise, 6, 12);
  // Inverted vertical tricks (power_loop / split_s) require both thrust authority >= 1.3 g
  // and speed authority v^2/r >= 1.3 g (r ~ 4.5 m); cine5 and cine85 use upright moves instead.
  const canInvertProfile = prof.a_lat >= 1.3 * 9.81 && (prof.cruise * prof.cruise) / 4.5 >= 1.3 * 9.81;

  const rawMoves = line?.moves || [];
  const moves = Number.isFinite(half)
    ? rawMoves.filter((m) => Math.abs(m[3]) <= half && Math.abs(m[4]) <= half)
    : rawMoves.slice();

  if (!moves.length) {
    return {
      version: isV2Line(line) ? 2 : 1,
      style: line?.style || null,
      points: [],
      moves: [],
      gates: [],
      tricks: [],
    };
  }

  // Starting point: 2 m above takeoff pad (exact match with preview3d.js)
  let tx = 0;
  let tz = 0;
  let ty;
  if (env.takeoff) {
    tx = env.takeoff.x ?? 0;
    tz = env.takeoff.z ?? 0;
    ty = env.takeoff.y != null ? env.takeoff.y : groundAt(tx, tz) + 0.3;
  } else if (
    Array.isArray(line?.takeoff_xy) &&
    line.takeoff_xy.length >= 2 &&
    Math.abs(line.takeoff_xy[0]) <= 2000 &&
    Math.abs(line.takeoff_xy[1]) <= 2000
  ) {
    tx = line.takeoff_xy[0];
    tz = -line.takeoff_xy[1];
    ty = groundAt(tx, tz) + 0.3;
  } else {
    ty = groundAt(0, 0) + 0.3;
  }

  const points = [{ x: tx, y: ty + 2, z: tz, tag: 'start', locked: true }];
  const moveMeta = [];
  const gates = [];
  const tricks = [];

  let weaveCount = 0;
  let weaveSign = 1;
  let lastArchPos = null;
  let lastArchExitDir = null;
  let gapGroupSeq = 0;
  let anyV2 = line?.v === 2;

  const isArchLike = (m) => {
    if (!m) return false;
    const xm = m.length >= 7 && m[6] && typeof m[6] === 'object' ? m[6] : null;
    const tr = xm?.trick || m[0];
    return tr === 'arch' || tr === 'weave';
  };

  for (let i = 0; i < moves.length; i++) {
    const move = moves[i];
    const [kind, , , dx, dy, bendRaw, xRaw] = move;
    const bend = Array.isArray(bendRaw) ? bendRaw : null;
    const xMeta = move.length >= 7 && xRaw && typeof xRaw === 'object' ? xRaw : null;
    if (xMeta) anyV2 = true;

    let trick = xMeta?.trick || kind;
    let name = xMeta?.name || KIND_NAME[kind] || kind;
    const diff = xMeta?.diff ?? null;
    let colour = MOVE_COLOUR[trick] || MOVE_COLOUR[kind] || '#ffffff';

    if (bend) {
      const bx = bend[2];
      const bz = -bend[3];
      points.push({ x: bx, y: groundAt(bx, bz) + 2.5, z: bz, tag: 'bend' });
    }

    const x = dx;
    const z = -dy;
    const prev = points.at(-1);
    const into = norm2(x - prev.x, z - prev.z);
    const ground = groundAt(x, z);

    let startPtIdx = points.length;
    let anchorPtIdx = points.length;
    let endPtIdx = points.length;
    let mark;
    let moveGate = null;
    let moveAxis = null;

    if (xMeta && (trick === 'gap' || trick === 'gap_spin') && bngAxisTo3D(xMeta.axis)) {
      const axis = bngAxisTo3D(xMeta.axis);
      moveAxis = { x: axis.x, y: 0, z: axis.z };
      const h = xMeta.h ?? 6;
      const cy = ground + clamp(0.45 * h, 1.5, 4);
      const axX = x - axis.x * gapL;
      const axZ = z - axis.z * gapL;
      const exX = x + axis.x * gapL;
      const exZ = z + axis.z * gapL;
      const axY = Math.max(cy, groundAt(axX, axZ) + 1.5);
      const exY = Math.max(cy, groundAt(exX, exZ) + 1.5);
      const groupId = ++gapGroupSeq;

      const gateObj = findGate(x, z, 6);
      const centre = { x, y: cy, z };
      const r = xMeta.w ? Math.max(xMeta.w / 2, 1) : (gateObj?.r ?? 2);
      moveGate = { centre, r, gateObj, axis: moveAxis, alignToLine: false };
      gates.push(moveGate);

      startPtIdx = points.length;
      points.push({
        x: axX,
        y: axY,
        z: axZ,
        tag: 'gap_in',
        moveIdx: i,
        trick,
        gapGroup: groupId,
        corridorEnd: 'in',
        corridorLen: gapL,
      });
      anchorPtIdx = points.length;
      points.push({
        x,
        y: cy,
        z,
        tag: trick,
        moveIdx: i,
        trick,
        locked: true,
        gate: true,
        gapGroup: groupId,
        axis: moveAxis,
      });
      endPtIdx = points.length;
      points.push({
        x: exX,
        y: exY,
        z: exZ,
        tag: 'gap_out',
        moveIdx: i,
        trick,
        gapGroup: groupId,
        corridorEnd: 'out',
        corridorLen: gapL,
      });

      if (trick === 'gap_spin') {
        tricks.push({
          type: 'gap_spin',
          moveIdx: i,
          centre,
          axis: moveAxis,
          span: clamp(2 * gapL - 2, 10, 14),
        });
      }
      mark = { x, y: cy + r + 3, z };
    } else if (xMeta && trick === 'skim' && Array.isArray(xMeta.from) && Array.isArray(xMeta.to)) {
      const fx = xMeta.from[0], fz = -xMeta.from[1];
      const ex = xMeta.to[0], ez = -xMeta.to[1];
      const segLen = Math.hypot(ex - fx, ez - fz);
      const dir = segLen > 1e-3 ? { x: (ex - fx) / segLen, z: (ez - fz) / segLen } : into;
      // Edge is on left (side=1) or right (side=-1); shift laterally away from the crown edge (>= 2.5 m)
      let away;
      if (xMeta.side === 1 || xMeta.side === -1) {
        away = { x: -xMeta.side * dir.z, z: xMeta.side * dir.x };
      } else {
        const right = { x: -dir.z, z: dir.x };
        const left = { x: dir.z, z: -dir.x };
        const mx = (fx + ex) * 0.5, mz = (fz + ez) * 0.5;
        const sR = skimLateralShift(mx, mz, right, groundAt, topAt);
        const sL = skimLateralShift(mx, mz, left, groundAt, topAt);
        away = sR <= sL ? right : left;
      }

      const lx0 = fx - dir.x * 6;
      const lz0 = fz - dir.z * 6;
      const steps = Math.max(1, Math.ceil(segLen / 8));
      const rawSkim = [{ x: lx0, z: lz0 }];
      for (let k = 0; k <= steps; k++) {
        const frac = k / steps;
        rawSkim.push({ x: fx + (ex - fx) * frac, z: fz + (ez - fz) * frac });
      }

      // Probe finely (~2 m intervals) along the entire skim run for lateral crown clearance >= 2.5 m
      const probeN = Math.max(4, Math.ceil((segLen + 6) / 2));
      const probePts = new Array(probeN + 1);
      const probeShifts = new Float64Array(probeN + 1);
      let maxShift = 0;
      for (let p = 0; p <= probeN; p++) {
        const dAlong = -6 + ((segLen + 6) * p) / probeN;
        const px = fx + dir.x * dAlong;
        const pz = fz + dir.z * dAlong;
        probePts[p] = { x: px, z: pz, dAlong };
        const sh = skimLateralShift(px, pz, away, groundAt, topAt, SKIM_CROWN_CLEAR);
        probeShifts[p] = sh;
        if (sh > maxShift) maxShift = sh;
      }

      const wpShifts = new Float64Array(rawSkim.length);
      if (maxShift > 0) {
        let uniformOk = maxShift <= 5.0;
        if (uniformOk) {
          for (let p = 0; p <= probeN; p++) {
            const cx = probePts[p].x + away.x * maxShift;
            const cz = probePts[p].z + away.z * maxShift;
            if (!isSkimPointClear(cx, cz, groundAt(cx, cz) + 2, SKIM_CROWN_CLEAR, groundAt, topAt)) {
              uniformOk = false;
              break;
            }
          }
        }
        if (uniformOk) {
          // Uniform lateral offset keeps the skim straight and fast while clearing every crown by >= 2.5 m
          wpShifts.fill(maxShift);
        } else {
          // Smooth upper-envelope shift per waypoint when an isolated crown bulge sticks out far
          for (let wi = 0; wi < rawSkim.length; wi++) {
            const dWp = wi === 0 ? -6 : (segLen * (wi - 1)) / steps;
            let best = 0;
            for (let p = 0; p <= probeN; p++) {
              if (Math.abs(probePts[p].dAlong - dWp) <= Math.max(4.5, segLen / steps)) {
                if (probeShifts[p] > best) best = probeShifts[p];
              }
            }
            wpShifts[wi] = best;
          }
          for (let pass = 0; pass < 2; pass++) {
            for (let wi = 1; wi < wpShifts.length; wi++) {
              const carry = wpShifts[wi - 1] - 2.0;
              if (carry > wpShifts[wi]) wpShifts[wi] = carry;
            }
            for (let wi = wpShifts.length - 2; wi >= 0; wi--) {
              const carry = wpShifts[wi + 1] - 2.0;
              if (carry > wpShifts[wi]) wpShifts[wi] = carry;
            }
          }
        }
      }

      const lx = rawSkim[0].x + away.x * wpShifts[0];
      const lz = rawSkim[0].z + away.z * wpShifts[0];
      points.push({
        x: lx,
        y: groundAt(lx, lz) + 2,
        z: lz,
        tag: 'skim_in',
        moveIdx: i,
        trick: 'skim',
      });
      startPtIdx = points.length;
      for (let k = 0; k <= steps; k++) {
        const sh = wpShifts[k + 1];
        const px = rawSkim[k + 1].x + away.x * sh;
        const pz = rawSkim[k + 1].z + away.z * sh;
        points.push({
          x: px,
          y: groundAt(px, pz) + 2,
          z: pz,
          tag: k === steps ? 'skim_out' : 'skim',
          moveIdx: i,
          trick: 'skim',
        });
      }
      endPtIdx = points.length - 1;
      anchorPtIdx = startPtIdx + Math.floor((endPtIdx - startPtIdx) / 2);
      const mid = points[anchorPtIdx];
      mark = { x: mid.x, y: mid.y + 4, z: mid.z };
    } else if (xMeta && trick === 'orbit' && Array.isArray(xMeta.tree)) {
      const cx = xMeta.tree[0], cz = -xMeta.tree[1], h = xMeta.tree[2] || 10;
      const rad = Math.max(6, 0.45 * h);
      const gTree = groundAt(cx, cz);
      const y = gTree + Math.max(3, h * 0.5);
      const nextHint = moveTargetHint(moves[i + 1], gapL);
      const orbPts = buildTangentialOrbit({ cx, cz, rad, y, prev, nextHint, moveIdx: i });
      startPtIdx = points.length;
      for (const op of orbPts) points.push(op);
      endPtIdx = points.length - 1;
      anchorPtIdx = startPtIdx + Math.floor(orbPts.length / 2);
      mark = { x: cx, y: y + h * 0.5 + 3, z: cz };
    } else if (xMeta && trick === 'power_loop') {
      const cx = Array.isArray(xMeta.tree) ? xMeta.tree[0] : x;
      const cz = Array.isArray(xMeta.tree) ? -xMeta.tree[1] : z;
      const h = (Array.isArray(xMeta.tree) ? xMeta.tree[2] : null) || 12;
      const gTree = groundAt(cx, cz);
      const crownTop = Math.max(gTree + h, topAt(cx, cz));
      const dir = norm2(cx - prev.x, cz - prev.z);
      const baseLat = clamp(2.5 + h * 0.25, 5.2, 8.0);
      const room = probeVerticalTrickRoom({
        cx, cz, dx: dir.x, dz: dir.z, pxBase: -dir.z, pzBase: dir.x,
        baseLat, alongMin: -10, alongMax: 10, topY: crownTop + 3.5, groundAt, topAt,
        checkLoopArc: true,
      });
      if (canInvertProfile && room && room.availH >= 9.0) {
        const res = buildPowerLoop({
          centre: { x: cx, z: cz },
          ground: gTree,
          crownTop: Math.max(crownTop, room.topY - 3.5),
          treeHeight: h,
          dir,
          rMin,
          sideSign: room.sideSign,
          latOffset: room.lat,
          floorY: room.floorY,
          moveIdx: i,
        });
        const baseIdx = points.length;
        for (const lp of res.points) points.push(lp);
        startPtIdx = baseIdx + res.loopStartOffset;
        endPtIdx = baseIdx + res.loopEndOffset;
        anchorPtIdx = baseIdx + res.anchorOffset;
        tricks.push({
          type: 'power_loop',
          moveIdx: i,
          centre: { x: cx, y: res.topY, z: cz },
          radius: res.radius,
        });
        mark = { x: cx, y: res.topY + 3, z: cz };
      } else {
        trick = 'over_top';
        name = KIND_NAME.over_top;
        colour = MOVE_COLOUR.over_top;
        const res = buildOverTop({
          centre: { x: cx, z: cz },
          ground: gTree,
          crownTop,
          treeHeight: h,
          dir,
          groundAt,
          moveIdx: i,
        });
        startPtIdx = points.length;
        for (const op of res.points) points.push(op);
        endPtIdx = points.length - 1;
        anchorPtIdx = startPtIdx + res.anchorOffset;
        mark = { x: cx, y: res.topY + 3, z: cz };
      }
    } else if (xMeta && trick === 'split_s') {
      const cx = Array.isArray(xMeta.tree) ? xMeta.tree[0] : x;
      const cz = Array.isArray(xMeta.tree) ? -xMeta.tree[1] : z;
      const h = (Array.isArray(xMeta.tree) ? xMeta.tree[2] : null) || 18;
      const gTree = groundAt(cx, cz);
      const crownTop = Math.max(gTree + h, topAt(cx, cz));
      const dir = norm2(cx - prev.x, cz - prev.z);
      const baseLat = clamp(2.5 + h * 0.24, 5.5, 8.2);
      const room = probeVerticalTrickRoom({
        cx, cz, dx: dir.x, dz: dir.z, pxBase: dir.z, pzBase: -dir.x,
        baseLat, alongMin: -2, alongMax: 8, topY: crownTop + 4, groundAt, topAt,
      });
      if (canInvertProfile && room && room.availH >= 9.0) {
        const res = buildSplitS({
          centre: { x: cx, z: cz },
          ground: gTree,
          crownTop,
          treeHeight: h,
          dir,
          rMin,
          sideSign: room.sideSign,
          latOffset: room.lat,
          floorY: room.floorY,
          moveIdx: i,
        });
        // Level-in lead point at approach altitude so climb completes at ~8 m/s before the ballistic roll
        const p0 = res.points[0];
        const leadDist = Math.hypot(p0.x - prev.x, p0.z - prev.z);
        if (leadDist > 12) {
          points.push({
            x: p0.x - dir.x * 8,
            y: p0.y - 1.4,
            z: p0.z - dir.z * 8,
            tag: 'split_s_in',
            moveIdx: i,
            trick: 'split_s',
            speedCap: 10.5,
          });
        }
        const baseIdx = points.length;
        for (const sp of res.points) points.push(sp);
        startPtIdx = baseIdx + res.loopStartOffset;
        endPtIdx = baseIdx + res.loopEndOffset;
        anchorPtIdx = baseIdx + res.anchorOffset;
        tricks.push({
          type: 'split_s',
          moveIdx: i,
          centre: { x: cx, y: res.topY, z: cz },
          radius: res.radius,
        });
        mark = { x: cx, y: res.topY + 3, z: cz };
      } else {
        trick = 'drop_turn';
        name = KIND_NAME.drop_turn;
        colour = MOVE_COLOUR.drop_turn;
        const res = buildDropTurn({
          centre: { x: cx, z: cz },
          ground: gTree,
          crownTop,
          treeHeight: h,
          dir,
          rMin,
          sideSign: room ? room.sideSign : 1,
          floorY: room ? room.floorY : gTree + 3,
          moveIdx: i,
        });
        startPtIdx = points.length;
        for (const dp of res.points) points.push(dp);
        endPtIdx = points.length - 1;
        anchorPtIdx = startPtIdx + res.anchorOffset;
        mark = { x: cx, y: res.topY + 3, z: cz };
      }
    } else if (xMeta && trick === 'dive' && Array.isArray(xMeta.tree)) {
      const cx = xMeta.tree[0], cz = -xMeta.tree[1], h = xMeta.tree[2] || 18;
      const gTree = groundAt(cx, cz);
      const crownTop = Math.max(gTree + h, topAt(cx, cz));
      const inDir = norm2(cx - prev.x, cz - prev.z);
      const nextHint = moveTargetHint(moves[i + 1], gapL);
      // Dive down the crown side curving smoothly toward the next move if present (max 80 deg turn over apex)
      let exitDir = inDir;
      if (nextHint && Math.hypot(nextHint.x - cx, nextHint.z - cz) > 14) {
        const toNext = norm2(nextHint.x - cx, nextHint.z - cz);
        const dot = clamp(inDir.x * toNext.x + inDir.z * toNext.z, -1, 1);
        const ang = Math.acos(dot);
        if (ang <= (80 * Math.PI) / 180) {
          exitDir = toNext;
        } else {
          const cross = inDir.x * toNext.z - inDir.z * toNext.x;
          const sign = cross >= 0 ? 1 : -1;
          const a = sign * (75 * Math.PI) / 180;
          const c = Math.cos(a), s = Math.sin(a);
          exitDir = { x: inDir.x * c - inDir.z * s, z: inDir.x * s + inDir.z * c };
        }
      }
      const sideOff = clamp(2.5 + h * 0.22, 5.5, 8.0);
      const distPrev = Math.hypot(cx - prev.x, cz - prev.z);

      if (distPrev > 18) {
        const clX = cx - inDir.x * 14;
        const clZ = cz - inDir.z * 14;
        points.push({
          x: clX,
          y: Math.max(gTree + h * 0.72, groundAt(clX, clZ) + 6),
          z: clZ,
          tag: 'dive_in',
          moveIdx: i,
          trick: 'dive',
        });
      }
      startPtIdx = points.length;
      anchorPtIdx = startPtIdx;
      points.push({
        x: cx + exitDir.x * 2,
        y: crownTop + 4.5,
        z: cz + exitDir.z * 2,
        tag: 'dive',
        moveIdx: i,
        trick: 'dive',
      });
      const midX = cx + exitDir.x * (sideOff + 6);
      const midZ = cz + exitDir.z * (sideOff + 6);
      points.push({
        x: midX,
        y: gTree + Math.max(4.5, h * 0.25),
        z: midZ,
        tag: 'dive',
        moveIdx: i,
        trick: 'dive',
      });
      const outX = cx + exitDir.x * (sideOff + 18);
      const outZ = cz + exitDir.z * (sideOff + 18);
      endPtIdx = points.length;
      points.push({ x: outX, y: groundAt(outX, outZ) + 2, z: outZ, tag: 'dive_out', moveIdx: i, trick: 'dive' });
      mark = { x: cx, y: crownTop + 8, z: cz };
    } else if (xMeta && (trick === 'arch' || trick === 'weave')) {
      const underH = xMeta.h ?? Math.max(4, deckHeightAt(x, z) - DECK_T);
      const y = ground + clamp(0.45 * underH, 1.5, Math.max(1.5, Math.min(4.5, underH - 1.8)));
      const axis = bngAxisTo3D(xMeta.axis);
      const prevIsArch = i > 0 && isArchLike(moves[i - 1]);
      const nextIsArch = i + 1 < moves.length && isArchLike(moves[i + 1]);

      if (trick === 'weave' && !prevIsArch && !nextIsArch) {
        const wPts = buildSingleWeave({
          centre: { x, z },
          y,
          axis: axis || into,
          groundAt,
          moveIdx: i,
        });
        startPtIdx = points.length;
        for (const wp of wPts) points.push(wp);
        endPtIdx = points.length - 1;
        anchorPtIdx = startPtIdx + 2;
        lastArchPos = { x, z };
        lastArchExitDir = axis || into;
      } else if (prevIsArch && lastArchPos) {
        const link = norm2(x - lastArchPos.x, z - lastArchPos.z);
        const perp = { x: -link.z, z: link.x };
        if (weaveCount === 0 && lastArchExitDir) {
          weaveSign = (perp.x * lastArchExitDir.x + perp.z * lastArchExitDir.z) >= 0 ? 1 : -1;
        } else {
          weaveSign = -weaveSign;
        }
        weaveCount++;
        const mx = (lastArchPos.x + x) / 2 + perp.x * weaveSign * WEAVE_OUT;
        const mz = (lastArchPos.z + z) / 2 + perp.z * weaveSign * WEAVE_OUT;
        startPtIdx = points.length;
        points.push({
          x: mx,
          y: Math.max(y, groundAt(mx, mz) + 3),
          z: mz,
          tag: 'weave',
          moveIdx: i,
          trick,
        });
        anchorPtIdx = points.length;
        points.push({ x, y, z, tag: trick, moveIdx: i, trick, locked: true });
        endPtIdx = anchorPtIdx;
        // Exiting this arch goes toward the opposite side of the swing
        lastArchExitDir = { x: -perp.x * weaveSign, z: -perp.z * weaveSign };
        if (!nextIsArch) {
          const outDist = Math.max(8, rMin * 2);
          const exX = x + lastArchExitDir.x * outDist;
          const exZ = z + lastArchExitDir.z * outDist;
          endPtIdx = points.length;
          points.push({
            x: exX,
            y: Math.max(y, groundAt(exX, exZ) + 2),
            z: exZ,
            tag: 'weave_out',
            moveIdx: i,
            trick,
          });
          // If the next move lies back on the opposite side of the viaduct, swing wide to avoid a 180 deg hairpin
          const nextHint = moveTargetHint(moves[i + 1], gapL);
          if (nextHint) {
            const toN = norm2(nextHint.x - exX, nextHint.z - exZ);
            if (toN.x * lastArchExitDir.x + toN.z * lastArchExitDir.z < -0.35) {
              const sideDir = (link.x * toN.x + link.z * toN.z) >= 0 ? 1 : -1;
              const swingSide = Math.max(WEAVE_OUT + 2, rMin * 2.8);
              const swingFwd = Math.max(4, rMin);
              const swX = exX + link.x * sideDir * swingSide + lastArchExitDir.x * swingFwd;
              const swZ = exZ + link.z * sideDir * swingSide + lastArchExitDir.z * swingFwd;
              endPtIdx = points.length;
              points.push({
                x: swX,
                y: Math.max(y, groundAt(swX, swZ) + 2),
                z: swZ,
                tag: 'weave_out',
                moveIdx: i,
                trick,
              });
            }
          }
        }
        lastArchPos = { x, z };
      } else if (nextIsArch) {
        // First arch in a multi-arch weave
        weaveCount = 0;
        const enterDir = axis || into;
        startPtIdx = points.length;
        if (axis) {
          const inDist = Math.max(7, rMin * 1.75);
          const inX = x - axis.x * inDist;
          const inZ = z - axis.z * inDist;
          points.push({
            x: inX,
            y: Math.max(y, groundAt(inX, inZ) + 2),
            z: inZ,
            tag: 'weave_in',
            moveIdx: i,
            trick,
          });
        }
        anchorPtIdx = points.length;
        points.push({ x, y, z, tag: trick, moveIdx: i, trick, locked: true });
        endPtIdx = anchorPtIdx;
        lastArchPos = { x, z };
        lastArchExitDir = enterDir;
      } else {
        // Single v2 arch
        const archL = clamp(0.8 * cruise, 5, 9);
        startPtIdx = points.length;
        if (axis) {
          const inX = x - axis.x * archL;
          const inZ = z - axis.z * archL;
          points.push({
            x: inX,
            y: Math.max(y, groundAt(inX, inZ) + 1.5),
            z: inZ,
            tag: 'arch_in',
            moveIdx: i,
            trick: 'arch',
            corridorEnd: 'in',
            corridorLen: archL,
          });
        }
        anchorPtIdx = points.length;
        points.push({ x, y, z, tag: 'arch', moveIdx: i, trick: 'arch', locked: true });
        endPtIdx = anchorPtIdx;
        if (axis) {
          const exX = x + axis.x * archL;
          const exZ = z + axis.z * archL;
          endPtIdx = points.length;
          points.push({
            x: exX,
            y: Math.max(y, groundAt(exX, exZ) + 1.5),
            z: exZ,
            tag: 'arch_out',
            moveIdx: i,
            trick: 'arch',
            corridorEnd: 'out',
            corridorLen: archL,
          });
        }
        lastArchPos = { x, z };
        lastArchExitDir = axis || into;
      }
      mark = { x, y: ground + underH + DECK_T + 4, z };
    } else {
      // ---------- v1 fallback (exact behaviour ported from preview3d.js buildLine) ----------
      if (kind === 'orbit') {
        const tree = findTree(x, z, 8);
        const h = Array.isArray(tree) ? tree[2] : (tree?.h ?? 10);
        const rad = Math.max(6, h * 0.45);
        const y = ground + Math.max(3, h * 0.5);
        const a0 = Math.atan2(-into.z, -into.x);
        startPtIdx = points.length;
        for (let k = 0; k <= 12; k++) {
          const a = a0 - (k / 12) * 2 * Math.PI;
          points.push({
            x: x + Math.cos(a) * rad,
            y,
            z: z + Math.sin(a) * rad,
            tag: 'orbit',
            moveIdx: i,
            trick: 'orbit',
          });
        }
        endPtIdx = points.length - 1;
        anchorPtIdx = startPtIdx + 6;
        mark = { x, y: y + h * 0.5 + 3, z };
      } else if (kind === 'dive') {
        const top = topAt(x, z);
        startPtIdx = points.length;
        anchorPtIdx = startPtIdx;
        points.push({ x, y: top + 10, z, tag: 'dive', moveIdx: i, trick: 'dive' });
        const fx = x + into.x * 18;
        const fz = z + into.z * 18;
        endPtIdx = points.length;
        points.push({ x: fx, y: groundAt(fx, fz) + 3, z: fz, tag: 'dive_out', moveIdx: i, trick: 'dive' });
        mark = { x, y: top + 14, z };
      } else if (kind === 'arch') {
        const deck = deckHeightAt(x, z);
        const y = ground + Math.max(3, (deck - DECK_T) * 0.4);
        if (i > 0 && moves[i - 1][0] === 'arch') {
          const side = (weaveCount++ % 2 ? 1 : -1) * WEAVE_OUT;
          const mx = (prev.x + x) / 2 - into.z * side;
          const mz = (prev.z + z) / 2 + into.x * side;
          points.push({
            x: mx,
            y: Math.max(y, groundAt(mx, mz) + 3),
            z: mz,
            tag: 'weave',
            moveIdx: i,
            trick: 'arch',
          });
        }
        startPtIdx = points.length;
        anchorPtIdx = startPtIdx;
        endPtIdx = startPtIdx;
        points.push({ x, y, z, tag: 'arch', moveIdx: i, trick: 'arch', locked: true });
        mark = { x, y: ground + deck + 4, z };
      } else if (kind === 'gap') {
        const gateObj = findGate(x, z, 6);
        const p = gateObj?.centre
          ? { x: gateObj.centre.x, y: gateObj.centre.y, z: gateObj.centre.z }
          : { x, y: ground + 2.5, z };
        if (gateObj) {
          moveGate = { centre: p, r: gateObj.r ?? 2, gateObj, axis: null, alignToLine: true };
          gates.push(moveGate);
        }
        startPtIdx = points.length;
        anchorPtIdx = startPtIdx;
        endPtIdx = startPtIdx;
        points.push({ x: p.x, y: p.y, z: p.z, tag: 'gap', moveIdx: i, trick: 'gap', locked: true, gate: true });
        mark = { x: p.x, y: p.y + (gateObj?.r ?? 2) + 3, z: p.z };
      } else {
        startPtIdx = points.length;
        anchorPtIdx = startPtIdx;
        endPtIdx = startPtIdx;
        const y = ground + (Number.isFinite(xMeta?.y) ? clamp(xMeta.y, 1, 60) : 2);
        points.push({ x, y, z, tag: kind, moveIdx: i, trick });
        mark = { x, y: y + 4, z };
      }
    }

    if (trick !== 'arch' && trick !== 'weave') {
      lastArchPos = null;
      lastArchExitDir = null;
    }

    moveMeta.push({
      idx: i,
      kind,
      trick,
      name,
      diff,
      colour,
      startPtIdx,
      anchorPtIdx,
      endPtIdx,
      mark,
      gate: moveGate,
      axis: moveAxis,
    });
  }

  return {
    version: anyV2 ? 2 : 1,
    style: line?.style || null,
    points,
    moves: moveMeta,
    gates,
    tricks,
  };
}

// Lay out scrubber move tick labels across two staggered rows (top / alt) without horizontal
// overlap. Colliding labels are dropped (showLabel: false) while keeping every tick dot clickable.
export function layoutScrubTicks(moves, railWidthPx = 300, { charPx = 6.2, padPx = 4, minGapPx = 6 } = {}) {
  const list = Array.isArray(moves) ? moves : [];
  const width = Math.max(80, Number.isFinite(railWidthPx) ? railWidthPx : 300);
  let topRight = -Infinity;
  let altRight = -Infinity;

  return list.map((mv) => {
    const u = clamp(Number.isFinite(mv?.u) ? mv.u : 0, 0, 1);
    const pct = u * 100;
    const cx = u * width;
    const label = String(mv?.label ?? mv?.name ?? '');
    const estW = Number.isFinite(mv?.labelWidth) && mv.labelWidth > 0
      ? mv.labelWidth
      : (label.length * charPx + padPx);

    let edge = '';
    let left = cx - estW * 0.5;
    let right = cx + estW * 0.5;
    if (left < 0) {
      edge = 'left';
      left = cx;
      right = cx + estW;
    } else if (right > width) {
      edge = 'right';
      left = cx - estW;
      right = cx;
    }

    const inBounds = left >= -2 && right <= width + 2;
    let showLabel = false;
    let alt = false;
    if (label && inBounds) {
      if (left >= topRight + minGapPx) {
        showLabel = true;
        alt = false;
        topRight = right;
      } else if (left >= altRight + minGapPx) {
        showLabel = true;
        alt = true;
        altRight = right;
      }
    }
    return { u, pct, edge, alt, showLabel, left, right, label };
  });
}
