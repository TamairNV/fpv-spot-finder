// Where a camera outside the quad can stand and still see it: not in a wall, not behind a bough. Pure.

// the ground itself is in nobody's way: the quad may be sitting on it
function inWay(w, x, y, z, r) {
  const h = Math.max(y, w.groundAt(x, z) + r + 0.02);
  return w.touch(x, h, z, r) > 0 || w.foliage(x, h, z) > 0;
}

/** How far from a towards b (0..1) you get before something is in the way; the first 0.3 m are the quad's own */
export function clearUpTo(world, a, b, { step = 0.35, r = 0.16 } = {}) {
  const d = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  for (let s = 0.3; s < d; s += step) {
    const k = s / d;
    if (inWay(world, a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k, r)) return Math.max(0, (s - step) / d);
  }
  return 1;
}

/** Metres of the way from the eye to the quad that something hides, counting what's right before the eye most */
export function hidden(world, eye, at, far = 60) {
  const d = Math.hypot(at.x - eye.x, at.y - eye.y, at.z - eye.z), end = Math.min(far, d - 0.6); let sum = 0;
  for (let s = 0, step = 0.5; s < end; s += step, step = 0.5 + s * 0.05) {
    const k = s / d;
    if (inWay(world, eye.x + (at.x - eye.x) * k, eye.y + (at.y - eye.y) * k, eye.z + (at.z - eye.z) * k, 0.12)) sum += step * (s < 12 ? 3 : 1);
  }
  return sum;
}

/** Somebody on the ground watching: from `home` if it can be seen from there, else from the nearest place near it that has a view */
export function standFor(world, home, at, up = 1.7) {
  let best = home, least = hidden(world, home, at);
  for (const r of [3, 6, 10, 16, 24]) {
    if (least < 0.5) break;
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * 2 * Math.PI + r, x = home.x + Math.cos(a) * r, z = home.z + Math.sin(a) * r, water = world.waterAt?.(x, z), eye = { x, y: world.groundAt(x, z) + up, z };
      if (water === water && water !== undefined) continue;
      if (inWay(world, x, eye.y, z, 0.3)) continue;
      const h = hidden(world, eye, at) + r * 0.02;
      if (h < least - 0.3) { least = h; best = eye; }
    }
  }
  return best;
}
