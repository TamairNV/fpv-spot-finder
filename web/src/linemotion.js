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

const CHASE_RING_8 = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071],
];

function chaseNeedY(x, z, yRef, groundAt, topAt, clearM, sideRadius) {
  const g0 = groundAt ? groundAt(x, z) : 0;
  let need = Number.isFinite(g0) ? g0 + 1.8 : -Infinity;
  const check = (qx, qz) => {
    const g = groundAt ? groundAt(qx, qz) : g0;
    const t = topAt ? topAt(qx, qz, yRef) : g;
    if (Number.isFinite(t) && Number.isFinite(g) && t > g + 0.75) {
      const req = t + clearM;
      if (req > need) need = req;
    }
  };
  check(x, z);
  if (sideRadius > 0) {
    const rMid = sideRadius * 0.5;
    for (let i = 0; i < 8; i++) {
      const [cx, cz] = CHASE_RING_8[i];
      check(x + cx * rMid, z + cz * rMid);
      check(x + cx * sideRadius, z + cz * sideRadius);
    }
  }
  return need;
}

// Keep Chase camera outside obstacle crowns: if `pos` is inside or below the top of an obstacle
// (within `sideRadius`), shift sideways toward the open flight-path side away from the edge,
// or lift above obstacle tops + `clearM` if obstacles enclose both sides. Reuses `out` if passed.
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

  const baseNeed = chaseNeedY(px, pz, py, groundAt, topAt, clearM, sideRadius);
  if (py >= baseNeed) {
    res.x = px; res.y = py; res.z = pz;
    return res;
  }

  // Horizontal unit axis perpendicular to flight direction
  let fx = vel ? vel.x : 0;
  let fz = vel ? vel.z : 0;
  let fLen = Math.hypot(fx, fz);
  if (fLen < 0.25 && quad) {
    fx = quad.x - px;
    fz = quad.z - pz;
    fLen = Math.hypot(fx, fz);
  }
  if (fLen < 1e-4) { fx = 0; fz = -1; fLen = 1; }
  fx /= fLen;
  fz /= fLen;
  const rx = -fz;
  const rz = fx;

  // Prefer the side toward the quad / flight path when both sides tie
  const toQuadSide = quad ? (quad.x - px) * rx + (quad.z - pz) * rz : 0;
  const prefSign = toQuadSide >= 0 ? 1 : -1;
  const signs = [prefSign, -prefSign];

  // 1) Try moving sideways to the open flight-path side while staying at chase height
  const step = 1.5;
  for (let d = step; d <= maxSideShift + 1e-6; d += step) {
    for (let si = 0; si < 2; si++) {
      const sgn = signs[si];
      const cx = px + rx * sgn * d;
      const cz = pz + rz * sgn * d;
      const need = chaseNeedY(cx, cz, py, groundAt, topAt, clearM, sideRadius);
      if (py >= need) {
        res.x = cx;
        res.y = py;
        res.z = cz;
        return res;
      }
    }
  }

  // 2) Obstacles enclose both sides: pick the lowest-ceiling shift + vertical lift above crowns
  let bestX = px;
  let bestZ = pz;
  let bestY = baseNeed;
  let bestScore = baseNeed - py;
  for (let d = step; d <= maxSideShift + 1e-6; d += step) {
    for (let si = 0; si < 2; si++) {
      const sgn = signs[si];
      const cx = px + rx * sgn * d;
      const cz = pz + rz * sgn * d;
      const need = chaseNeedY(cx, cz, Math.max(py, baseNeed), groundAt, topAt, clearM, sideRadius);
      const yCand = Math.max(py, need);
      const score = (yCand - py) + d * 0.25;
      if (score < bestScore - 1e-6) {
        bestScore = score;
        bestX = cx;
        bestZ = cz;
        bestY = yCand;
      }
    }
  }

  res.x = bestX;
  res.y = bestY;
  res.z = bestZ;
  return res;
}
