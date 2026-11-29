// Motion helpers for Watch line: frame-rate independent smoothing, and how a quad sits in the air.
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
