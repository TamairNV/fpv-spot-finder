// Pure FPV trick geometry & attitude generators (zero THREE imports, plain {x,y,z}).
// Coordinate convention matches preview3d.js: +X east, +Y up, +Z south (-dy BNG).
// Quad local basis: right = up x fwd, +Y = up (thrust axis), +Z = fwd (nose).

import { quadAttitude } from './linemotion.js';

export const WEAVE_OUT = 9;

// Per-drone flight dynamics (m/s, m/s^2, quadratic drag 1/m, corner speed v_turn -> r_min = v_turn^2 / a_lat).
export const FLIGHT_PROFILES = {
  freestyle5: { cruise: 17, a_lat: 25, a_accel: 14, a_brake: 18, drag: 0.035, v_turn: 10.0 },
  cine5:      { cruise: 11, a_lat: 10, a_accel: 6,  a_brake: 8,  drag: 0.045, v_turn: 6.5  },
  cine85:     { cruise: 6,  a_lat: 6,  a_accel: 4,  a_brake: 5,  drag: 0.15,  v_turn: 4.0  },
};

export function getProfile(profile = 'freestyle5') {
  const base = (typeof profile === 'string' ? FLIGHT_PROFILES[profile] : profile) || FLIGHT_PROFILES.freestyle5;
  const vTurn = base.v_turn ?? Math.min(base.cruise * 0.65, Math.sqrt(base.a_lat * 4));
  return {
    ...base,
    v_turn: vTurn,
    r_min: base.r_min ?? (vTurn * vTurn) / base.a_lat,
  };
}

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function vecNorm(v) {
  const l = Math.hypot(v.x, v.y, v.z);
  return l > 1e-9 ? { x: v.x / l, y: v.y / l, z: v.z / l } : null;
}

export function vecDot(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function vecCross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function orthoAttitude(fwdRaw, upRaw) {
  const fwd = vecNorm(fwdRaw) || { x: 0, y: 0, z: 1 };
  const d = vecDot(upRaw, fwd);
  const up = vecNorm({
    x: upRaw.x - fwd.x * d,
    y: upRaw.y - fwd.y * d,
    z: upRaw.z - fwd.z * d,
  }) || vecNorm(vecCross(fwd, Math.abs(fwd.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }));
  return { up, fwd };
}

// Convert orthonormal { up, fwd } basis (columns [right=up x fwd, up, fwd]) to unit quaternion {x,y,z,w}.
export function attToQuat(att) {
  const { up, fwd } = orthoAttitude(att.fwd, att.up);
  const right = vecNorm(vecCross(up, fwd)) || { x: 1, y: 0, z: 0 };
  const m00 = right.x, m01 = up.x, m02 = fwd.x;
  const m10 = right.y, m11 = up.y, m12 = fwd.y;
  const m20 = right.z, m21 = up.z, m22 = fwd.z;
  const tr = m00 + m11 + m22;
  let x, y, z, w;
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    w = 0.25 / s;
    x = (m21 - m12) * s;
    y = (m02 - m20) * s;
    z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const l = Math.hypot(x, y, z, w) || 1;
  return { x: x / l, y: y / l, z: z / l, w: w / l };
}

export function quatToAtt(q) {
  const { x, y, z, w } = q;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  const up = { x: 2 * (xy - wz), y: 1 - 2 * (xx + zz), z: 2 * (yz + wx) };
  const fwd = { x: 2 * (xz + wy), y: 2 * (yz - wx), z: 1 - 2 * (xx + yy) };
  return orthoAttitude(fwd, up);
}

export function slerpAtt(a, b, t) {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const qa = attToQuat(a);
  let qb = attToQuat(b);
  let dot = qa.x * qb.x + qa.y * qb.y + qa.z * qb.z + qa.w * qb.w;
  if (dot < 0) {
    dot = -dot;
    qb = { x: -qb.x, y: -qb.y, z: -qb.z, w: -qb.w };
  }
  let s0, s1;
  if (dot > 0.9995) {
    s0 = 1 - t;
    s1 = t;
  } else {
    const theta = Math.acos(clamp(dot, -1, 1));
    const sinT = Math.sin(theta);
    s0 = Math.sin((1 - t) * theta) / sinT;
    s1 = Math.sin(t * theta) / sinT;
  }
  const x = qa.x * s0 + qb.x * s1;
  const y = qa.y * s0 + qb.y * s1;
  const z = qa.z * s0 + qb.z * s1;
  const w = qa.w * s0 + qb.w * s1;
  const l = Math.hypot(x, y, z, w) || 1;
  return quatToAtt({ x: x / l, y: y / l, z: z / l, w: w / l });
}

const smooth01 = (u) => {
  const t = clamp(u, 0, 1);
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
};

// Power loop: taller-than-wide vertical 360 deg loop over a tree.
// Bottom pass runs beside the trunk (`lat`) so the quad clears foliage on entry/exit,
// while the lateral offset follows cos^4(phi/2) -> exact zero lateral offset, slope, and
// curvature at the apex (phi = pi), so differential flatness produces true inverted flight
// (up.y ~ -1) over the crown with top radius ~3.7-4.2 m and wider bottom pull-out (~6 m).
export function buildPowerLoop({
  centre,
  ground = 0,
  crownTop,
  treeHeight = 12,
  dir,
  rMin = 4,
  steps = 40,
  leadM = 10,
  sideSign = 1,
  latOffset = null,
  floorY = null,
  moveIdx = 0,
}) {
  const h = Math.max(6, treeHeight);
  const topY = Math.max(crownTop ?? (ground + h), ground + h) + 3.5;
  const minBot = Math.max(ground + 2.5, floorY ?? (ground + 2.5));
  const minRy = Math.max(4.5, rMin * 1.05);
  const maxRy = 6.5;
  const Ry = clamp((topY - minBot) / 2, minRy, maxRy);
  const botY = topY - 2 * Ry;
  const midY = botY + Ry;
  // Teardrop asymmetry: tighter radius at top (~3.7-4.0 m) so v^2/r > g at 7.5 m/s,
  // wider radius at bottom (~6.0 m) so bottom pull-up at 11-12 m/s stays <= 3.8 g.
  const asym = 0.12;
  const Rx = clamp(Math.max(Math.sqrt(3.75 * Ry) / (1 - asym), 0.85 * Ry), 3.8, 5.6);
  const loopSteps = Math.max(steps, Math.ceil((2 * Math.PI * Math.hypot(Rx, Ry) * 0.72) / 0.35));

  const dLen = Math.hypot(dir.x, dir.z) || 1;
  const dx = dir.x / dLen;
  const dz = dir.z / dLen;
  const sgn = sideSign < 0 ? -1 : 1;
  // Horizontal perpendicular to travel direction
  const px = -dz * sgn;
  const pz = dx * sgn;
  const lat = latOffset ?? clamp(2.5 + h * 0.25, 5.2, 8.0);

  const pts = [];
  // Straight run-in at bottom altitude beside the tree so entry reaches ~11-13 m/s
  if (leadM > 0.5) {
    pts.push({
      x: centre.x + px * lat - dx * leadM,
      y: botY,
      z: centre.z + pz * lat - dz * leadM,
      tag: 'power_loop_in',
      moveIdx,
      trick: 'power_loop',
      locked: false,
      speedCap: 13.5,
      att: null,
    });
  }

  const loopStartOffset = pts.length;
  for (let i = 0; i <= loopSteps; i++) {
    const u = i / loopSteps;
    const phi = u * 2 * Math.PI;
    const s = Math.sin(phi);
    const c = Math.cos(phi);
    const along = Rx * s * (1 + asym * c);
    const y = midY - Ry * c;
    // cos^4(phi/2): 1 at bottom beside trunk, exact zero value/1st/2nd/3rd derivs at apex (phi = pi)
    const ch = Math.cos(phi * 0.5);
    const ch2 = ch * ch;
    const latHere = lat * ch2 * ch2;
    // ~12 m/s at bottom entry/exit, ~7.5-8.5 m/s over the top -> inverted naturally (v^2/r > g)
    const topWeight = 0.5 * (1 - c); // 0 at bottom, 1 at top
    const speedCap = 12.8 - 4.4 * topWeight;
    const speedFloor = 7.6 - 0.6 * topWeight;

    pts.push({
      x: centre.x + dx * along + px * latHere,
      y,
      z: centre.z + dz * along + pz * latHere,
      tag: 'power_loop',
      moveIdx,
      trick: 'power_loop',
      locked: true,
      speedCap,
      speedFloor,
      att: null,
    });
  }
  const loopEndOffset = pts.length - 1;

  if (leadM > 0.5) {
    pts.push({
      x: centre.x + px * lat + dx * leadM,
      y: botY,
      z: centre.z + pz * lat + dz * leadM,
      tag: 'power_loop_out',
      moveIdx,
      trick: 'power_loop',
      locked: false,
      speedCap: 13.5,
      att: null,
    });
  }

  return {
    points: pts,
    radius: Ry,
    topY,
    loopStartOffset,
    loopEndOffset,
    anchorOffset: loopStartOffset + Math.round(loopSteps / 2),
  };
}

// Split-S: enter over the crown at altitude (crownTop + 4 m), fly a ~0.55 s nearly ballistic
// parabolic arc (thrust < 0.35 g) while executing a smooth 180 deg axial half-roll, then pull
// through an inverted vertical half-loop (R ~ 4.4-5.6 m) exiting level the opposite way.
export function buildSplitS({
  centre,
  ground = 0,
  crownTop,
  treeHeight = 18,
  dir,
  rMin = 4,
  rollDist = 5.4,
  rollSteps = 12,
  loopSteps = 24,
  exitLeadM = 7,
  sideSign = 1,
  latOffset = null,
  floorY = null,
  moveIdx = 0,
}) {
  const h = Math.max(10, treeHeight);
  const topY = Math.max(crownTop ?? (ground + h), ground + h) + 4;
  // Exact zero-g parabola at vRoll = 8.2 m/s: ay = -8*popH*v^2/L^2 = -9.81 m/s^2 (~0.66 s low-g)
  const vRoll = 8.2;
  const tRoll = rollDist / vRoll;
  const popH = 0.125 * 9.81 * tRoll * tRoll;
  const endSlope = (4 * popH) / rollDist;
  const psi0 = Math.atan(endSlope);
  const cosPsi0 = Math.cos(psi0);
  const sinPsi0 = Math.sin(psi0);
  const minR = Math.max(4.4, rMin * 1.0);
  const maxR = Math.max(minR, 5.6);
  const minBot = Math.max(ground + 2.5, floorY ?? (ground + 2.5));
  const availR = (topY - minBot) / (1 + cosPsi0);
  const R = clamp(availR, minR, maxR);
  const midY = topY - R * cosPsi0;
  const botY = midY - R;
  const actualTop = topY + popH;
  const sweep = Math.PI - psi0;
  const halfSteps = Math.max(loopSteps, Math.ceil((sweep * R) / 0.35));

  const dLen = Math.hypot(dir.x, dir.z) || 1;
  const dx = dir.x / dLen;
  const dz = dir.z / dLen;
  const sgn = sideSign < 0 ? -1 : 1;
  const rx = dz * sgn;
  const rz = -dx * sgn;
  const lat = latOffset ?? clamp(2.5 + h * 0.24, 5.5, 8.2);
  // Start roll just ahead of crown so roll completes right past crown top
  const rollStartAlong = 2.5 - rollDist;

  const pts = [];

  // Phase 1: ballistic parabolic arc (zero lateral offset) where thrust drops near 0 g for 180 deg roll
  for (let i = 0; i <= rollSteps; i++) {
    const u = i / rollSteps;
    const along = rollStartAlong + u * rollDist;
    const y = topY + 4 * popH * u * (1 - u);
    pts.push({
      x: centre.x + dx * along,
      y,
      z: centre.z + dz * along,
      tag: 'split_s_roll',
      moveIdx,
      trick: 'split_s',
      locked: true,
      speedCap: 8.6,
      speedFloor: 7.4,
      att: null,
    });
  }

  // Phase 2: vertical half-loop down (psi: psi0 -> pi); stays purely vertical through inverted top
  // (u <= 0.30) and glides laterally to `lat` on the lower pull-out to clear the trunk
  const loopOriginAlong = rollStartAlong + rollDist;
  const loopCenterAlong = loopOriginAlong - R * sinPsi0;
  for (let i = 1; i <= halfSteps; i++) {
    const u = i / halfSteps;
    const psi = psi0 + u * sweep;
    const s = Math.sin(psi);
    const c = Math.cos(psi);
    const along = loopCenterAlong + R * s;
    const y = midY + R * c;
    const latHere = u <= 0.30 ? 0 : lat * smooth01((u - 0.30) / 0.70);
    const speedCap = 10.6 + 2.0 * u;
    const speedFloor = 7.8 + 1.4 * u;
    pts.push({
      x: centre.x + dx * along + rx * latHere,
      y,
      z: centre.z + dz * along + rz * latHere,
      tag: 'split_s',
      moveIdx,
      trick: 'split_s',
      locked: true,
      speedCap,
      speedFloor,
      att: null,
    });
  }
  const loopEndOffset = pts.length - 1;

  // Phase 3: level exit the opposite way (-dir)
  pts.push({
    x: centre.x + dx * (loopCenterAlong - exitLeadM) + rx * lat,
    y: botY,
    z: centre.z + dz * (loopCenterAlong - exitLeadM) + rz * lat,
    tag: 'split_s_out',
    moveIdx,
    trick: 'split_s',
    locked: false,
    speedCap: 12.8,
    att: null,
  });

  return {
    points: pts,
    radius: R,
    topY: actualTop,
    loopStartOffset: 0,
    loopEndOffset,
    anchorOffset: rollSteps,
  };
}

// Honest upright alternative to power_loop when the drone profile cannot invert (cine5/cine85)
// or the tree crown/surroundings lack vertical clearance: smooth climb over the crown and back down.
export function buildOverTop({
  centre,
  ground = 0,
  crownTop,
  treeHeight = 12,
  dir,
  groundAt = null,
  moveIdx = 0,
}) {
  const h = Math.max(6, treeHeight);
  const topY = Math.max(crownTop ?? (ground + h), ground + h) + 3.5;
  const dLen = Math.hypot(dir.x, dir.z) || 1;
  const dx = dir.x / dLen;
  const dz = dir.z / dLen;
  const span = clamp(12 + h * 0.45, 14, 22);
  const yAt = (x, z, fallback) => (groundAt ? Math.max(fallback, groundAt(x, z) + 2.5) : fallback);

  const inX = centre.x - dx * span;
  const inZ = centre.z - dz * span;
  const outX = centre.x + dx * span;
  const outZ = centre.z + dz * span;
  const lowY = ground + Math.max(3.5, Math.min(7, h * 0.35));

  const pts = [
    { x: inX, y: yAt(inX, inZ, lowY), z: inZ, tag: 'over_top_in', moveIdx, trick: 'over_top' },
    { x: centre.x, y: topY, z: centre.z, tag: 'over_top', moveIdx, trick: 'over_top' },
    { x: outX, y: yAt(outX, outZ, lowY), z: outZ, tag: 'over_top_out', moveIdx, trick: 'over_top' },
  ];
  return { points: pts, topY, anchorOffset: 1 };
}

// Honest upright alternative to split_s when the profile cannot invert or the site lacks room:
// climb smoothly over the tree, bank through a wide upright descending 180 deg turn, exit reversed.
export function buildDropTurn({
  centre,
  ground = 0,
  crownTop,
  treeHeight = 18,
  dir,
  rMin = 4,
  sideSign = 1,
  floorY = null,
  moveIdx = 0,
}) {
  const h = Math.max(10, treeHeight);
  const topY = Math.max(crownTop ?? (ground + h), ground + h) + 3.5;
  const botY = Math.max(ground + 3.0, floorY ?? (ground + 3.0), Math.min(topY - 4, ground + 4.5));
  const R = Math.max(rMin * 1.45, 6.5);
  const dLen = Math.hypot(dir.x, dir.z) || 1;
  const dx = dir.x / dLen;
  const dz = dir.z / dLen;
  const sgn = sideSign < 0 ? -1 : 1;
  const rx = dz * sgn;
  const rz = -dx * sgn;
  const steps = 10;

  const pts = [
    {
      x: centre.x - dx * 4,
      y: topY,
      z: centre.z - dz * 4,
      tag: 'drop_turn_in',
      moveIdx,
      trick: 'drop_turn',
    },
  ];
  const turnCentreAlong = 2;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const ang = u * Math.PI; // 0: +dir, pi/2: +side, pi: -dir
    const along = turnCentreAlong + R * Math.sin(ang);
    const side = R * (1 - Math.cos(ang));
    const y = topY + (botY - topY) * smooth01(u);
    pts.push({
      x: centre.x + dx * along + rx * side,
      y,
      z: centre.z + dz * along + rz * side,
      tag: 'drop_turn',
      moveIdx,
      trick: 'drop_turn',
    });
  }
  pts.push({
    x: centre.x + dx * (turnCentreAlong - 8) + rx * (2 * R),
    y: botY,
    z: centre.z + dz * (turnCentreAlong - 8) + rz * (2 * R),
    tag: 'drop_turn_out',
    moveIdx,
    trick: 'drop_turn',
  });
  return { points: pts, radius: R, topY, anchorOffset: Math.round(steps / 2) + 1 };
}

// Gap spin attitude override: smooth 360 deg body yaw around the physical thrust axis while
// velocity and tilt remain 100% physical.
export function gapSpinAttitude(vel, acc, frac, { g = 9.81, drag = 0.035, dir = 1 } = {}) {
  const u = clamp(frac, 0, 1);
  const base = quadAttitude(vel, acc, g, drag);
  const up = base.up;
  const fwd0 = base.fwd;
  const right0 = vecNorm(vecCross(up, fwd0)) || { x: 1, y: 0, z: 0 };

  const yaw = dir * 2 * Math.PI * smooth01(u);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const fwd = vecNorm({
    x: fwd0.x * c + right0.x * s,
    y: fwd0.y * c + right0.y * s,
    z: fwd0.z * c + right0.z * s,
  }) || fwd0;
  return { up, fwd };
}

// Single-arch weave S-curve (when a lone `weave` move appears without adjacent arches).
// Multi-arch weaves use alternating WEAVE_OUT swing points between consecutive arches in lineplan.js.
export function buildSingleWeave({ centre, y, axis, groundAt, moveIdx = 0, out = WEAVE_OUT }) {
  const aLen = Math.hypot(axis.x, axis.z) || 1;
  const ax = axis.x / aLen;
  const az = axis.z / aLen;
  const px = -az;
  const pz = ax;
  const gY = (x, z) => (groundAt ? Math.max(y, groundAt(x, z) + 2) : y);
  const p0x = centre.x - ax * out + px * (out * 0.65);
  const p0z = centre.z - az * out + pz * (out * 0.65);
  const p1x = centre.x - ax * 3.5;
  const p1z = centre.z - az * 3.5;
  const p3x = centre.x + ax * 3.5;
  const p3z = centre.z + az * 3.5;
  const p4x = centre.x + ax * out - px * (out * 0.65);
  const p4z = centre.z + az * out - pz * (out * 0.65);
  return [
    { x: p0x, y: gY(p0x, p0z), z: p0z, tag: 'weave_in', moveIdx, trick: 'weave' },
    { x: p1x, y, z: p1z, tag: 'weave', moveIdx, trick: 'weave' },
    { x: centre.x, y, z: centre.z, tag: 'weave', moveIdx, trick: 'weave', locked: true },
    { x: p3x, y, z: p3z, tag: 'weave', moveIdx, trick: 'weave' },
    { x: p4x, y: gY(p4x, p4z), z: p4z, tag: 'weave_out', moveIdx, trick: 'weave' },
  ];
}
