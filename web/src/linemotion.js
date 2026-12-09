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
export function quadAttitude(vel, acc, g = 9.81, drag = 0) {
  const sp = Math.hypot(vel.x, vel.y, vel.z) * drag;
  const up = norm({ x: acc.x + vel.x * sp, y: acc.y + g + vel.y * sp, z: acc.z + vel.z * sp }) || { x: 0, y: 1, z: 0 };
  const fwd = flatten(vel, up) || flatten({ x: 0, y: 0, z: 1 }, up) || flatten({ x: 1, y: 0, z: 0 }, up);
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
