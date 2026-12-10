// Motion, camera, occluder-fade and slow-motion helpers for Watch line (pure, zero-THREE).
// A quad's thrust points along its "up" axis, so to follow a path it tilts that axis toward
// (acceleration + gravity): nose down to speed up, rolled into a turn. Plain {x,y,z} in, out.

// Exponential smoothing toward target; the same result whether it runs at 30 or 144 fps.
export function damp(current, target, lambda, dt) {
  return target + (current - target) * Math.exp(-lambda * dt);
}

export const dampFactor = (lambda, dt) => 1 - Math.exp(-lambda * dt);

const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const norm = (v) => {
  const l = Math.hypot(v.x, v.y, v.z);
  return l > 1e-9 ? { x: v.x / l, y: v.y / l, z: v.z / l } : null;
};
const flatten = (v, up) => {
  const d = dot(v, up);
  return norm({ x: v.x - up.x * d, y: v.y - up.y * d, z: v.z - up.z * d });
};

// drag: quadratic drag coefficient (per metre). At cruise the thrust has to cancel drag as well as gravity,
// which is why a real quad flies nose-down even at constant speed.
// prevFwd: optional previous forward vector used as fallback when heading is (nearly) parallel to up.
export function quadAttitude(vel, acc, g = 9.81, drag = 0, prevFwd = null) {
  const velLen = Math.hypot(vel.x, vel.y, vel.z);
  const sp = velLen * drag;
  const up = norm({ x: acc.x + vel.x * sp, y: acc.y + g + vel.y * sp, z: acc.z + vel.z * sp }) || { x: 0, y: 1, z: 0 };

  // Align yaw with horizontal travel direction projected orthogonal to `up` (so pitching/flaring
  // during steep climbs or dives never crosses a `vel || ±up` singularity and flips yaw 180 deg).
  // Fall back smoothly to `prevFwd` when motion is nearly vertical or horizontal heading is nearly || up.
  let fwd = null;
  const hLen = Math.hypot(vel.x, vel.z);
  if (velLen > 1e-6 && hLen > 1e-6) {
    const hFrac = hLen / velLen;
    const hx = vel.x / hLen;
    const hz = vel.z / hLen;
    const d = hx * up.x + hz * up.z;
    const px = hx - up.x * d;
    const py = -up.y * d;
    const pz = hz - up.z * d;
    const pLen = Math.hypot(px, py, pz);
    const quality = Math.min(hFrac, pLen);
    if (quality >= 0.2) {
      fwd = { x: px / pLen, y: py / pLen, z: pz / pLen };
    } else if (quality > 0.05 && prevFwd) {
      const fVel = { x: px / pLen, y: py / pLen, z: pz / pLen };
      const fPrev = flatten(prevFwd, up);
      if (fPrev) {
        if (dot(fVel, fPrev) < -0.5) {
          fwd = fPrev;
        } else {
          const u = (quality - 0.05) / 0.15;
          const w = u * u * (3 - 2 * u);
          fwd = norm({
            x: fPrev.x * (1 - w) + fVel.x * w,
            y: fPrev.y * (1 - w) + fVel.y * w,
            z: fPrev.z * (1 - w) + fVel.z * w,
          }) || fPrev;
        }
      } else {
        fwd = fVel;
      }
    } else if (!prevFwd && pLen > 1e-9) {
      fwd = { x: px / pLen, y: py / pLen, z: pz / pLen };
    }
  }
  if (!fwd && prevFwd) fwd = flatten(prevFwd, up);
  if (!fwd) fwd = flatten({ x: 0, y: 0, z: 1 }, up) || flatten({ x: 1, y: 0, z: 0 }, up);
  return { up, fwd };
}

export const CAM_MODES = ['chase', 'fpv', 'pilot', 'side', 'top'];

export const CAM_META = {
  chase: { label: 'Chase', fov: 72 },
  fpv: { label: 'FPV', fov: 100 },
  pilot: { label: 'Pilot', fov: 60 },
  side: { label: 'Side', fov: 62 },
  top: { label: 'Top', fov: 55 },
};

export function validCamMode(raw) {
  if (typeof raw !== 'string') return 'chase';
  const cleaned = raw.trim().replace(/^"|"$/g, '').toLowerCase();
  return CAM_MODES.includes(cleaned) ? cleaned : 'chase';
}

export function nextCamMode(mode) {
  const i = CAM_MODES.indexOf(validCamMode(mode));
  return CAM_MODES[(i + 1) % CAM_MODES.length];
}

// Compute a right-handed Three.js camera basis (columns: right, up, back where camera looks down -back)
// mounted on the quad with `uptiltDeg` upward camera tilt relative to quad forward (`+Z` local).
// When `level` is true (prefers-reduced-motion), holds a flat level horizon (no roll or pitch wobble).
export function fpvCameraBasis(fwd, up, uptiltDeg = 25, level = false) {
  if (level) {
    const look = norm({ x: fwd.x, y: 0, z: fwd.z }) || { x: 0, y: 0, z: 1 };
    const camUp = { x: 0, y: 1, z: 0 };
    const right = { x: -look.z, y: 0, z: look.x };
    const back = { x: -look.x, y: 0, z: -look.z };
    return { right, up: camUp, back, look };
  }
  const t = (uptiltDeg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const look = norm({
    x: fwd.x * c + up.x * s,
    y: fwd.y * c + up.y * s,
    z: fwd.z * c + up.z * s,
  }) || { x: 0, y: 0, z: 1 };
  const camUp = norm({
    x: up.x * c - fwd.x * s,
    y: up.y * c - fwd.y * s,
    z: up.z * c - fwd.z * s,
  }) || { x: 0, y: 1, z: 0 };
  const right = norm({
    x: look.y * camUp.z - look.z * camUp.y,
    y: look.z * camUp.x - look.x * camUp.z,
    z: look.x * camUp.y - look.y * camUp.x,
  }) || { x: -1, y: 0, z: 0 };
  const back = { x: -look.x, y: -look.y, z: -look.z };
  return { right, up: camUp, back, look };
}

// Automatic slow motion multiplier near a gate or close obstacle (~0.5x within radius, smooth ramp out).
export function autoSlowFactor(distM, { radius = 8, minFactor = 0.5, fade = 3 } = {}) {
  if (!Number.isFinite(distM) || distM >= radius + fade) return 1;
  if (distM <= radius) return minFactor;
  const t = (distM - radius) / fade;
  const s = t * t * (3 - 2 * t);
  return minFactor + (1 - minFactor) * s;
}

// Step an occluder instance's opacity: fades down to minAlpha (~0.25) when hit, eases back to 1 over ~0.4 s.
export function occluderFadeStep(alpha, hit, dt, { minAlpha = 0.25, fadeInS = 0.12, fadeOutS = 0.4 } = {}) {
  const span = 1 - minAlpha;
  if (hit) {
    return Math.max(minAlpha, alpha - (span / fadeInS) * dt);
  }
  return Math.min(1, alpha + (span / fadeOutS) * dt);
}

const clamp01 = (u) => (u <= 0 ? 0 : (u >= 1 ? 1 : u));

// C^2 quintic smootherstep on [0, 1] (zero 1st and 2nd derivatives at endpoints)
function smoother01(u) {
  const t = clamp01(u);
  return t * t * t * (10 + t * (-15 + 6 * t));
}

// Smooth radial kernel: 1 inside rInner, C^2 quintic decay to 0 at rOuter
function radialWeight(r, rInner, rOuter) {
  if (r <= rInner) return 1;
  if (r >= rOuter) return 0;
  return 1 - smoother01((r - rInner) / (rOuter - rInner));
}

// Smooth ground floor (ground + 1.8 m) evaluated on a fixed 1 m world lattice so 2 m cells
// and 0.5 m terrain steps never produce discontinuous jumps as the camera moves.
function smoothGroundFloor(x, z, groundAt) {
  if (!groundAt) return -Infinity;
  const rInner = 0.25;
  const rOuter = 1.65;
  const i0 = Math.floor(x - rOuter);
  const i1 = Math.ceil(x + rOuter);
  const j0 = Math.floor(z - rOuter);
  const j1 = Math.ceil(z + rOuter);
  let wSum = 0;
  let gSum = 0;
  for (let ix = i0; ix <= i1; ix++) {
    const dx = ix - x;
    for (let iz = j0; iz <= j1; iz++) {
      const dz = iz - z;
      const r = Math.hypot(dx, dz);
      if (r >= rOuter) continue;
      const g = groundAt(ix, iz);
      if (!Number.isFinite(g)) continue;
      const w = radialWeight(r, rInner, rOuter);
      wSum += w;
      gSum += w * g;
    }
  }
  if (wSum > 1e-6) return gSum / wSum + 1.8;
  const g0 = groundAt(x, z);
  return Number.isFinite(g0) ? g0 + 1.8 : -Infinity;
}

// Smooth vertical lift and height-normalized obstacle occupancy in [0, 1] around (x, z).
// Evaluates groundAt/topAt strictly on a fixed 1 m world lattice with a C^2 radial kernel
// (rInner >= 1.25 m guarantees every point inside a crown gets weight 1.0) and count-invariant
// Lehmer smooth maxima so both lift and lateral avoidance transition smoothly across cell edges.
function smoothObstacleField(x, z, yRef, groundAt, topAt, clearM, sideRadius) {
  if (!topAt) return { lift: 0, occ: 0 };
  const rInner = Math.max(1.25, Math.min(1.5, sideRadius * 0.45));
  const rOuter = Math.max(rInner + 3.5, sideRadius + 2.0);
  const i0 = Math.floor(x - rOuter);
  const i1 = Math.ceil(x + rOuter);
  const j0 = Math.floor(z - rOuter);
  const j1 = Math.ceil(z + rOuter);

  let vMax = 0;
  let oMax = 0;
  for (let ix = i0; ix <= i1; ix++) {
    const dx = ix - x;
    for (let iz = j0; iz <= j1; iz++) {
      const dz = iz - z;
      const r = Math.hypot(dx, dz);
      if (r >= rOuter) continue;
      const g = groundAt ? groundAt(ix, iz) : 0;
      const t = topAt(ix, iz, yRef);
      if (!Number.isFinite(t) || !Number.isFinite(g)) continue;
      const hObs = t - g;
      if (hObs <= 0.5) continue;
      const ex = t + clearM + 0.25 - yRef;
      if (ex <= 0) continue;
      const w = radialWeight(r, rInner, rOuter) * smoother01((hObs - 0.5) / 0.5);
      const o = w * smoother01(ex / 2.0);
      const v = w * ex;
      if (v > vMax) vMax = v;
      if (o > oMax) oMax = o;
    }
  }
  if (vMax <= 1e-7) return { lift: 0, occ: 0 };

  const invV = 1 / vMax;
  const invO = oMax > 1e-7 ? 1 / oMax : 0;
  let vNum = 0, vDen = 0;
  let oNum = 0, oDen = 0;
  for (let ix = i0; ix <= i1; ix++) {
    const dx = ix - x;
    for (let iz = j0; iz <= j1; iz++) {
      const dz = iz - z;
      const r = Math.hypot(dx, dz);
      if (r >= rOuter) continue;
      const g = groundAt ? groundAt(ix, iz) : 0;
      const t = topAt(ix, iz, yRef);
      if (!Number.isFinite(t) || !Number.isFinite(g)) continue;
      const hObs = t - g;
      if (hObs <= 0.5) continue;
      const ex = t + clearM + 0.25 - yRef;
      if (ex <= 0) continue;
      const w = radialWeight(r, rInner, rOuter) * smoother01((hObs - 0.5) / 0.5);
      const v = w * ex;
      if (v > 1e-7) {
        const u = v * invV;
        const u2 = u * u, u4 = u2 * u2, u14 = u4 * u4 * u4 * u2;
        vNum += u14 * u;
        vDen += u14;
      }
      if (invO > 0) {
        const o = w * smoother01(ex / 2.0);
        if (o > 1e-7) {
          const u = o * invO;
          const u2 = u * u, u6 = u2 * u2 * u2;
          oNum += u6 * u;
          oDen += u6;
        }
      }
    }
  }
  return {
    lift: vDen > 1e-12 ? vMax * (vNum / vDen) : 0,
    occ: oDen > 1e-12 ? oMax * (oNum / oDen) : 0,
  };
}

// Keep Chase camera continuously outside obstacle crowns: if `pos` approaches or enters an
// obstacle within `sideRadius`, smoothly shifts sideways toward the open flight-path side
// (via Boltzmann softmin over fixed shift offsets) or smoothly lifts above crown tops + `clearM`
// when enclosed. Output is C^2-continuous as the quad moves across discrete grid cell edges.
export function placeChaseCamera({
  pos,
  quad,
  vel,
  groundAt,
  topAt,
  clearM = 2.5,
  sideRadius = 3.0,
  maxSideShift = 7.5,
  out = null,
}) {
  const res = out || { x: 0, y: 0, z: 0 };
  const px = pos.x, py = pos.y, pz = pos.z;

  if (!topAt && !groundAt) {
    res.x = px; res.y = py; res.z = pz;
    return res;
  }

  const baseGround = smoothGroundFloor(px, pz, groundAt);
  if (!topAt) {
    res.x = px;
    res.y = Math.max(py, baseGround);
    res.z = pz;
    return res;
  }

  // Smooth horizontal unit axis perpendicular to flight direction (blends vel with quad-pos at low speed)
  const vx = vel ? vel.x : 0;
  const vz = vel ? vel.z : 0;
  const vLen = Math.hypot(vx, vz);
  const qx = quad ? quad.x - px : 0;
  const qz = quad ? quad.z - pz : 0;
  const qLen = Math.hypot(qx, qz);
  const wVel = smoother01((vLen - 0.2) / 0.8);
  let fx = 0;
  let fz = 0;
  if (vLen > 1e-5) { fx += wVel * (vx / vLen); fz += wVel * (vz / vLen); }
  if (qLen > 1e-5) { fx += (1 - wVel) * (qx / qLen); fz += (1 - wVel) * (qz / qLen); }
  const fLen = Math.hypot(fx, fz);
  if (fLen > 1e-4) { fx /= fLen; fz /= fLen; }
  else { fx = 0; fz = -1; }
  const rx = -fz;
  const rz = fx;

  // Evaluate height-normalized smooth obstacle occupancy along fixed lateral offsets
  const shiftStep = 0.5;
  const halfN = Math.max(1, Math.round(maxSideShift / shiftStep));
  const count = 2 * halfN + 1;
  const shifts = new Float64Array(count);
  const occs = new Float64Array(count);
  let maxOcc = 0;

  for (let k = 0; k < count; k++) {
    const s = (k - halfN) * shiftStep;
    shifts[k] = s;
    const cx = px + rx * s;
    const cz = pz + rz * s;
    const f = smoothObstacleField(cx, cz, py, groundAt, topAt, clearM, sideRadius);
    occs[k] = f.occ;
    if (f.occ > maxOcc) maxOcc = f.occ;
  }

  // Open space across the whole scan corridor: exact chase position (no discontinuity as maxOcc -> 0)
  if (maxOcc <= 1e-6) {
    res.x = px;
    res.y = Math.max(py, baseGround);
    res.z = pz;
    return res;
  }

  // Smooth preference toward quad side (vanishes smoothly as maxOcc -> 0)
  const toQuadSide = quad ? (quad.x - px) * rx + (quad.z - pz) * rz : 0;
  const pref = Math.tanh(toQuadSide * 0.5) * 0.14 * maxOcc;

  const costs = new Float64Array(count);
  let minCost = Infinity;
  for (let k = 0; k < count; k++) {
    const s = shifts[k];
    // Height-independent occupancy penalty keeps lateral motion smooth regardless of tree height
    const cost = 4.2 * occs[k] + 0.24 * Math.sqrt(s * s + 1.0) - pref * s;
    costs[k] = cost;
    if (cost < minCost) minCost = cost;
  }

  const gamma = 1.1;
  let sNum = 0;
  let sDen = 0;
  for (let k = 0; k < count; k++) {
    const w = Math.exp(-gamma * (costs[k] - minCost));
    sNum += w * shifts[k];
    sDen += w;
  }
  const sFinal = sDen > 1e-12 ? sNum / sDen : 0;

  const fxPos = px + rx * sFinal;
  const fzPos = pz + rz * sFinal;
  const finalLift = smoothObstacleField(fxPos, fzPos, py, groundAt, topAt, clearM, sideRadius).lift;
  const finalGround = smoothGroundFloor(fxPos, fzPos, groundAt);

  res.x = fxPos;
  res.y = Math.max(py + finalLift, finalGround);
  res.z = fzPos;
  return res;
}
