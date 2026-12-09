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

// Power loop: vertical 360 deg loop in the plane of travel over the tree.
// Bottom pass runs beside the trunk (latOffset) so the quad clears foliage on entry/exit,
// while the top passes directly over the crown at crownTop + 3 m inverted (up.y ~ -1).
export function buildPowerLoop({
  centre,
  ground = 0,
  crownTop,
  treeHeight = 12,
  dir,
  rMin = 4,
  steps = 40,
  leadM = 9,
  moveIdx = 0,
}) {
  const h = Math.max(6, treeHeight);
  const topY = Math.max(crownTop ?? (ground + h), ground + h) + 3;
  const minR = Math.max(5.2, rMin * 1.15);
  const botY = Math.max(ground + 2.5, topY - 2 * Math.min(12, Math.max(minR, (topY - (ground + 2.5)) / 2)));
  const R = Math.max(minR, (topY - botY) / 2);
  const actualTop = botY + 2 * R;
  const midY = botY + R;
  const loopSteps = Math.max(steps, Math.ceil((2 * Math.PI * R) / 0.35));

  const dLen = Math.hypot(dir.x, dir.z) || 1;
  const dx = dir.x / dLen;
  const dz = dir.z / dLen;
  // Horizontal perpendicular to travel direction (right side of travel in XZ)
  const px = -dz;
  const pz = dx;
  const lat = clamp(2.5 + h * 0.25, 5.2, 8.0);

  const pts = [];
  // Short straight lead-in at bottom altitude beside the tree (unlocked so entry turn fillets smoothly)
  if (leadM > 0.5) {
    pts.push({
      x: centre.x + px * lat - dx * leadM,
      y: botY,
      z: centre.z + pz * lat - dz * leadM,
      tag: 'power_loop_in',
      moveIdx,
      trick: 'power_loop',
      locked: false,
      speedCap: 11.5,
      att: null,
    });
  }

  for (let i = 0; i <= loopSteps; i++) {
    const u = i / loopSteps;
    const phi = u * 2 * Math.PI;
    const s = Math.sin(phi);
    const c = Math.cos(phi);
    const along = R * s;
    const y = midY - R * c;
    // Lateral offset is `lat` at bottom (phi=0, 2pi) and 0 directly over the crown (phi=pi).
    // Derivative wrt phi is -0.5 * lat * sin(phi), which vanishes at bottom and top!
    const latHere = lat * 0.5 * (1 + c);
    const dAlong = R * c;
    const dY = R * s;
    const dLat = -0.5 * lat * s;

    const fwdRaw = {
      x: dx * dAlong + px * dLat,
      y: dY,
      z: dz * dAlong + pz * dLat,
    };
    // Loop-plane inward up vector pitches smoothly through 360 deg:
    // phi=0 -> +Y, phi=pi/2 -> -dir, phi=pi -> -Y (inverted!), phi=3pi/2 -> +dir, phi=2pi -> +Y.
    const upRaw = {
      x: -dx * s,
      y: c,
      z: -dz * s,
    };
    const att = orthoAttitude(fwdRaw, upRaw);
    // Slightly slower (~9.5-10.5 m/s) over the top, ~11.5 m/s at bottom pull-in/pull-out
    const topWeight = 0.5 * (1 - c); // 0 at bottom, 1 at top
    const speedCap = 11.5 - 1.5 * topWeight;
    // Smooth blend at very start/end of loop so attitude transitions cleanly from cruise
    const edge = Math.min(u, 1 - u);
    const blend = edge < 0.08 ? smooth01(edge / 0.08) : 1;

    pts.push({
      x: centre.x + dx * along + px * latHere,
      y,
      z: centre.z + dz * along + pz * latHere,
      tag: 'power_loop',
      moveIdx,
      trick: 'power_loop',
      locked: true,
      speedCap,
      att,
      attBlend: blend,
    });
  }

  if (leadM > 0.5) {
    pts.push({
      x: centre.x + px * lat + dx * leadM,
      y: botY,
      z: centre.z + pz * lat + dz * leadM,
      tag: 'power_loop_out',
      moveIdx,
      trick: 'power_loop',
      locked: false,
      speedCap: 11.5,
      att: null,
    });
  }

  return {
    points: pts,
    radius: R,
    topY: actualTop,
    anchorOffset: leadM > 0.5 ? Math.round(loopSteps / 2) + 1 : Math.round(loopSteps / 2),
  };
}

// Split-S: approach at altitude (crownTop + 4 m), half-roll 180 deg to inverted,
// then pull a vertical half-loop down past the crown side to exit level the opposite way.
export function buildSplitS({
  centre,
  ground = 0,
  crownTop,
  treeHeight = 18,
  dir,
  rMin = 4,
  rollDist = 9,
  rollSteps = 12,
  loopSteps = 24,
  exitLeadM = 7,
  moveIdx = 0,
}) {
  const h = Math.max(10, treeHeight);
  const topY = Math.max(crownTop ?? (ground + h), ground + h) + 4;
  const minR = Math.max(5.2, rMin * 1.15);
  const botY = Math.max(ground + 2.5, topY - 2 * Math.min(11, Math.max(minR, (topY - (ground + 2.5)) / 2)));
  const R = Math.max(minR, (topY - botY) / 2);
  const actualTop = botY + 2 * R;
  const midY = botY + R;
  const halfSteps = Math.max(loopSteps, Math.ceil((Math.PI * R) / 0.35));

  const dLen = Math.hypot(dir.x, dir.z) || 1;
  const dx = dir.x / dLen;
  const dz = dir.z / dLen;
  // Right horizontal vector (up x fwd in our right-handed basis is (-dz, 0, dx)? Wait: (0,1,0)x(dx,0,dz) = (dz, 0, -dx))
  const rx = dz;
  const rz = -dx;
  const lat = clamp(2.5 + h * 0.24, 5.5, 8.2);
  // Start roll slightly before the crown so roll finishes right past the crown top
  const rollStartAlong = 3 - rollDist;

  const pts = [];

  // Phase 1: level half-roll from upright (+Y) to inverted (-Y) along +dir
  for (let i = 0; i <= rollSteps; i++) {
    const u = i / rollSteps;
    const along = rollStartAlong + u * rollDist;
    const roll = Math.PI * smooth01(u);
    const fwd = { x: dx, y: 0, z: dz };
    const up = {
      x: rx * Math.sin(roll),
      y: Math.cos(roll),
      z: rz * Math.sin(roll),
    };
    pts.push({
      x: centre.x + dx * along,
      y: actualTop,
      z: centre.z + dz * along,
      tag: 'split_s_roll',
      moveIdx,
      trick: 'split_s',
      locked: true,
      speedCap: 10.5,
      att: orthoAttitude(fwd, up),
      attBlend: u < 0.12 ? smooth01(u / 0.12) : 1,
    });
  }

  // Phase 2: vertical half-loop down (psi: 0 -> pi), gliding laterally to `lat` so the -dir exit clears the trunk
  const loopOriginAlong = rollStartAlong + rollDist;
  for (let i = 1; i <= halfSteps; i++) {
    const u = i / halfSteps;
    const psi = u * Math.PI;
    const s = Math.sin(psi);
    const c = Math.cos(psi);
    const along = loopOriginAlong + R * s;
    const y = midY + R * c;
    const latHere = lat * 0.5 * (1 - c);

    const dAlong = R * c;
    const dY = -R * s;
    const dLat = 0.5 * lat * s;

    const fwdRaw = {
      x: dx * dAlong + rx * dLat,
      y: dY,
      z: dz * dAlong + rz * dLat,
    };
    // psi=0 -> up=-Y (inverted), psi=pi/2 -> up=-dir (diving), psi=pi -> up=+Y (level opposite!)
    const upRaw = {
      x: -dx * s,
      y: -c,
      z: -dz * s,
    };
    const att = orthoAttitude(fwdRaw, upRaw);
    const speedCap = 10.0 + 1.5 * u;
    pts.push({
      x: centre.x + dx * along + rx * latHere,
      y,
      z: centre.z + dz * along + rz * latHere,
      tag: 'split_s',
      moveIdx,
      trick: 'split_s',
      locked: true,
      speedCap,
      att,
      attBlend: 1,
    });
  }

  // Phase 3: level exit the opposite way (-dir), blending attitude back to physics
  const blendDist = Math.min(4, exitLeadM * 0.35);
  const blendSteps = 2;
  for (let i = 1; i <= blendSteps; i++) {
    const u = i / blendSteps;
    const along = loopOriginAlong - u * blendDist;
    pts.push({
      x: centre.x + dx * along + rx * lat,
      y: botY,
      z: centre.z + dz * along + rz * lat,
      tag: 'split_s_out',
      moveIdx,
      trick: 'split_s',
      locked: i < blendSteps,
      speedCap: 12.5,
      att: i < blendSteps ? orthoAttitude({ x: -dx, y: 0, z: -dz }, { x: 0, y: 1, z: 0 }) : null,
      attBlend: i < blendSteps ? 1 - smooth01(u) : 0,
    });
  }
  pts.push({
    x: centre.x + dx * (loopOriginAlong - exitLeadM) + rx * lat,
    y: botY,
    z: centre.z + dz * (loopOriginAlong - exitLeadM) + rz * lat,
    tag: 'split_s_out',
    moveIdx,
    trick: 'split_s',
    locked: false,
    speedCap: 12.5,
    att: null,
  });

  return {
    points: pts,
    radius: R,
    topY: actualTop,
    anchorOffset: rollSteps,
  };
}

// Gap spin attitude override: smooth 360 deg body yaw around thrust axis while velocity continues straight.
// Flattens tilt slightly mid-spin so the 360 yaw reads cleanly in Chase and FPV views.
export function gapSpinAttitude(vel, acc, frac, { g = 9.81, drag = 0.035, dir = 1 } = {}) {
  const u = clamp(frac, 0, 1);
  const base = quadAttitude(vel, acc, g, drag);
  // Gently level the thrust axis mid-spin (0 at ends -> smooth join with cruise attitude)
  const levelW = 0.65 * Math.sin(Math.PI * u);
  const up = vecNorm({
    x: base.up.x * (1 - levelW),
    y: base.up.y * (1 - levelW) + levelW,
    z: base.up.z * (1 - levelW),
  }) || base.up;

  // Project base.fwd orthogonal to up, then rotate by yaw = 2*pi*smooth(u) around up
  const d = vecDot(base.fwd, up);
  const fwd0 = vecNorm({
    x: base.fwd.x - up.x * d,
    y: base.fwd.y - up.y * d,
    z: base.fwd.z - up.z * d,
  }) || base.fwd;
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
