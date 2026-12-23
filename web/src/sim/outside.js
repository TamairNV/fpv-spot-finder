// Where a camera outside the quad can stand and still see it: not in a wall, not behind a bough or a hill. Pure.

const UP = 0.02;
/** Is something in the way between a and b, less than a metre apart? The ground a hair under the quad is in nobody's way */
function inWay(w, a, b, r, hill) {
  const g = w.groundAt(b.x, b.z), y = Math.max(b.y, g + r + UP);
  if (hill && b.y < g) return true;
  return Boolean(w.sweep?.(a.x, a.y, a.z, b.x, b.y, b.z)) || w.touch(b.x, y, b.z, r) > 0 || w.foliage(b.x, y, b.z) > 0;
}
const on = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k });
const apart = (a, b) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);

/** How far from a towards b (0..1) you get before something is in the way; the first `own` metres are the quad's */
export function clearUpTo(world, a, b, { step = 0.2, r = 0.1, own = 0.1 } = {}) {
  const d = apart(a, b); let was = a;
  for (let s = Math.min(own, d); ; s = Math.min(d, s + step)) {
    const p = on(a, b, d ? s / d : 1);
    if (inWay(world, was, p, r, false)) return Math.max(0, (s - step) / d);
    if (s >= d) return 1;
    was = p;
  }
}

/** Metres of the way from the eye to the quad that something hides, counting what's right before the eye most */
export function hidden(world, eye, at, far = 60) {
  const d = apart(eye, at), end = Math.min(far, d - 0.5); let sum = 0, was = eye;
  for (let s = 0.5; s < end; s += Math.min(1, 0.5 + s * 0.03)) {
    const p = on(eye, at, s / d);
    if (inWay(world, was, p, 0.1, true)) sum += s < 12 ? 2 : 1;
    was = p;
  }
  return sum;
}

/** Somebody on the ground watching: from `home` if it can be seen from there, else from the nearest place near it that has a view */
export function standFor(world, home, at, up = 1.7) {
  let best = home, least = hidden(world, home, at);
  for (const r of [3, 6, 10, 16, 24]) {
    if (least < 0.5) break;
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * 2 * Math.PI + r, x = home.x + Math.cos(a) * r, z = home.z + Math.sin(a) * r, eye = { x, y: world.groundAt(x, z) + up, z };
      if (Number.isFinite(world.waterAt?.(x, z)) || inWay(world, eye, eye, 0.3, false)) continue;
      const h = hidden(world, eye, at) + r * 0.02;
      if (h < least - 0.3) { least = h; best = eye; }
    }
  }
  return best;
}
