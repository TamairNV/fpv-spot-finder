// Level crossings: where a road the cars use crosses a railway on the ground. Pure; crossingmesh.js draws them, traffic.js keeps the cars
// behind them. That there is a crossing is the map's; half barriers with lamps are what most have, not what each one is known to have.
const SOON = 17, LAMPS = 2.2, FALL = 5, RISE = 4;          // seconds: shut this long before a train; lamps before the arm moves; down; up
const CLEAR = 3.6, CLUSTER = 17;                            // metres from the middle of a track to the arm; tracks this close make one crossing
const UP = 1.42;                                            // the arm's angle when it's open, radians
export const ARM_Y = 1.02, MOST = 12;                     // crossings at once
const POST = 0.55;                                          // the post, off the edge of the road

/** roads: strokes the cars use, on the ground; rails: a Rails (trains.js) -> [{ x, z, dx, dz, w, reach }], (dx, dz) along the road */
export function findCrossings(roads, rails, ground = null) {
  const hits = [], cell = (v) => Math.floor(v / 24);
  for (const r of roads) for (let q = 0; q + 3 < r.p.length; q += 2) {
    const a = r.p[q], b = r.p[q + 1], ex = r.p[q + 2] - a, ez = r.p[q + 3] - b, l = Math.hypot(ex, ez), done = new Set(); if (!l) continue;
    for (let u = cell(Math.min(a, a + ex)); u <= cell(Math.max(a, a + ex)); u++) for (let v = cell(Math.min(b, b + ez)); v <= cell(Math.max(b, b + ez)); v++) for (const [k, i] of rails.at(u, v)) {
      if (rails.lines[k].y || done.has(k * 1e5 + i)) continue; done.add(k * 1e5 + i);
      const { p } = rails.lines[k], c = p[i * 2], d = p[i * 2 + 1], gx = p[i * 2 + 2] - c, gz = p[i * 2 + 3] - d, m = Math.hypot(gx, gz), x = ex * gz - ez * gx;
      if (!m || Math.abs(x) < 0.4 * l * m) continue;          // side by side, not across: a tram in the street
      const t = ((c - a) * gz - (d - b) * gx) / x, s = ((c - a) * ez - (d - b) * ex) / x;
      if (t >= 0 && t <= 1 && s >= 0 && s <= 1) { if (ground && rails.height(k, rails.lines[k].s[i] + m * s, ground) - ground(a + ex * t, b + ez * t) > UNDER) continue; hits.push({ x: a + ex * t, z: b + ez * t, dx: ex / l, dz: ez / l, w: r.w, sin: Math.abs(x) / (l * m), cos: Math.abs(ex * gx + ez * gz) / (l * m) }); }
    }
  }
  const out = [];
  for (const h of hits) {
    const c = out.find((o) => Math.abs(o.dx * h.dx + o.dz * h.dz) > 0.8 && o.at.some((g) => Math.hypot(g.x - h.x, g.z - h.z) < CLUSTER) && Math.abs((h.x - o.x) * o.dz - (h.z - o.z) * o.dx) < 5);
    if (c) c.at.push(h); else out.push({ ...h, at: [h] });
  }
  return out.map(({ x, z, dx, dz, w, at }) => {
    const s = at.map((g) => (g.x - x) * dx + (g.z - z) * dz), lo = Math.min(...s), hi = Math.max(...s), m = (lo + hi) / 2;
    const wide = Math.max(w, ...at.map((g) => g.w));          // where the road crosses at an angle, a post beside it would stand nearer to the track
    return { x: x + dx * m, z: z + dz * m, dx, dz, w: wide, y: ground ? ground(x + dx * m, z + dz * m) : NaN, at: at.map((g) => [g.x, g.z]), reach: (hi - lo) / 2 + Math.max(...at.map((g) => (CLEAR + (wide / 2 + POST) * g.cos) / g.sin)) };
  });
}

export class Crossings {
  constructor() { this.list = []; this.wait = 0; }

  /** Squares came or went: those that stay keep what they were doing. The closest ones to (x, z) */
  set(found, x = 0, z = 0) {
    const far = (c) => Math.hypot(c.x - x, c.z - z);
    this.list = [...found].sort((a, b) => far(a) - far(b)).slice(0, MOST).map((c) => { const o = this.list.find((q) => Math.hypot(q.x - c.x, q.z - c.z) < 6); return Object.assign(o || { shut: false, on: 0, arm: 1 }, c); });
    return this.list;
  }

  step(dt, trains) {
    if ((this.wait -= dt) <= 0) {
      this.wait = 0.25;
      for (const c of this.list) c.shut = trains.some((t) => coming(t, c));
    }
    for (const c of this.list) {
      c.on = c.shut ? c.on + dt : 0;
      c.arm = c.shut ? (c.on > LAMPS ? Math.max(0, c.arm - dt / FALL) : c.arm) : Math.min(1, c.arm + dt / RISE);
    }
  }

  /** The two arms: f(x, z, fx, fz, length, angle, crossing); (x, z) the post, (fx, fz) the way the cars it stops are going */
  each(f) {
    for (const c of this.list) for (const s of [1, -1]) {
      const fx = c.dx * s, fz = c.dz * s, side = c.w / 2 + POST;
      f(c.x - fx * c.reach + fz * side, c.z - fz * c.reach - fx * side, fx, fz, c.w / 2 + 0.35, c.arm * UP, c);
    }
  }

  /** Does a ball at (x, y, z) touch a post or an arm? */
  hit(x, y, z, r, ground) {
    let got = false;
    this.each((px, pz, fx, fz, long, a) => {
      if (got || Math.abs(x - px) > 8 || Math.abs(z - pz) > 8) return;
      const h = y - ground(px, pz), u = -(x - px) * fz + (z - pz) * fx, v = (x - px) * fx + (z - pz) * fz;          // across the road, along it
      if (h < 2.75 + r && Math.hypot(u, v) < (h < 1.2 ? 0.24 : 0.1) + r) { got = true; return; }
      const t = Math.max(0, Math.min(long, u * Math.cos(a) + (h - ARM_Y) * Math.sin(a)));
      got = Math.hypot(u - t * Math.cos(a), v + 0.2, h - ARM_Y - t * Math.sin(a)) < r + 0.06;
    });
    return got;
  }

  /** Metres to the closest one that is ringing */
  near(x, z) { let d = Infinity; for (const c of this.list) if (c.shut) d = Math.min(d, Math.hypot(c.x - x, c.z - z)); return d; }
}

const P = [], MEETS = 4.5, UNDER = 3;                       // metres: a road this far below the track goes under it
function coming(t, c) {
  const long = t.s - t.back, to = t.s + t.v * SOON + 25;
  t.route.at(t.s, P); if (Math.hypot(P[0] - c.x, P[2] - c.z) > to - t.s + t.back + 40) return false;
  // by where its own track meets the road: not one on the next track over, nor on a bridge overhead
  for (let s = long - 6; s <= to; s += 6) { t.route.at(s, P); if (c.at.some(([x, z]) => Math.hypot(P[0] - x, P[2] - z) < MEETS) && !(P[1] - c.y > UNDER)) return true; }
  return false;
}
