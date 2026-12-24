// Keyboard and gamepad flying: what the quad does by itself. Not for a radio: that flies as the real thing does. Pure.
const clamp = (v, m) => Math.max(-m, Math.min(m, v));

/** Leans against the way it still moves, on the axis nobody is pressing: let go and it stops, turn and it follows its nose.
 *  v: [x, y, z] m/s; fwd: where the nose points; lean: { pitch, roll } asked for, -1..1 -> the same with braking in it */
export function steady(v, fwd, { pitch, roll }) {
  const l = Math.hypot(fwd[0], fwd[2]);
  if (l < 0.2) return { pitch, roll };             // on its nose or tail: which way is forward?
  const fx = fwd[0] / l, fz = fwd[2] / l, on = v[0] * fx + v[2] * fz, side = -v[0] * fz + v[2] * fx, free = (k) => Math.max(0, 1 - Math.abs(k) / 0.3);
  return { pitch: pitch - clamp(on * 0.1, 0.6) * free(pitch), roll: roll - clamp(side * (pitch ? 0.06 : 0.1), 0.5) * free(roll) };
}

/** The climb asked for, m/s, slower towards the ground: hold down and it lands. h: metres over the ground */
export const easeDown = (climb, h) => Math.max(climb, -0.9 - 1.4 * Math.max(0, h));
