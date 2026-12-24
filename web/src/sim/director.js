// Films a flight that is already over. It knows where the quad is about to go, so a camera can be waiting there. Pure.
import { hidden, clearUpTo } from './outside.js';

const TAU = 2 * Math.PI, DEG = 180 / Math.PI, clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const luck = (a, b = 0) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

/** Where the film cuts: every four to seven seconds, never in the middle of a move, and with time to see how it ends */
export function cuts(reel) {
  const L = reel.length, out = [0];
  for (;;) {
    const t = out[out.length - 1]; if (L - t < 8.5) return out;
    let best = t + 5, least = Infinity;
    for (let u = t + 3.6; u < Math.min(t + 7, L - 4); u += 0.1) { const c = reel.turning(u) + reel.turning(u + 0.3) * 0.5 + Math.abs(u - t - 5) * 0.25; if (c < least) { least = c; best = u; } }
    out.push(best);
  }
}

export class Director {
  /** size: how big the quad is across, metres */
  constructor(reel, world, size = 0.25) {
    this.reel = reel; this.w = world; this.size = size; this.cuts = cuts(reel); this.shots = [];
  }

  floor(x, z) { const g = this.w.groundAt(x, z), h = this.w.waterAt?.(x, z); return Number.isFinite(h) ? Math.max(g, h) : g; }

  /** Is there room for a camera here? */
  free(e, r = 0.45) { return e.y > this.floor(e.x, e.z) + 0.3 && !this.w.touch(e.x, e.y, e.z, r) && !(this.w.foliage(e.x, e.y, e.z) > 0); }

  index(t) { let i = 0; while (i + 1 < this.cuts.length && this.cuts[i + 1] <= t) i++; return i; }

  /** The shot for the moment t, worked out the first time it's asked for */
  shot(t) { const i = this.index(t); return (this.shots[i] ||= this.plan(i)); }

  plan(i) {
    const t0 = this.cuts[i], t1 = this.cuts[i + 1] ?? this.reel.length, mid = (t0 + t1) / 2, last = i === this.cuts.length - 1;
    const a = this.reel.spot(t0, []), m = this.reel.smooth(mid, 0.6, []), b = this.reel.spot(t1, []);
    const gone = Math.hypot(b[0] - a[0], b[2] - a[2]), fast = gone / Math.max(0.5, t1 - t0);
    const way = gone > 2 ? Math.atan2(b[0] - a[0], b[2] - a[2]) : luck(i, 3) * TAU, over = m[1] - this.floor(m[0], m[2]);
    const side = luck(i, 1) < 0.5 ? 1 : -1, wish = ['stand', 'along', 'stand', 'crane'][i % 4], end = last ? b : m;
    const want = [];
    // on the ground, or as high as it takes, beside where it comes past (or where it ends up)
    for (let k = 0; k < 10; k++) {
      const s = k % 2 ? -side : side, far = (3 + (k >> 1) * 2.6) * (1 + Math.min(1, fast / 25)) + this.size * 6, ang = way + s * (TAU / 4) + (luck(i, k + 5) - 0.5) * 0.9;
      const x = end[0] + Math.sin(ang) * far, z = end[2] + Math.cos(ang) * far, g = this.floor(x, z);
      want.push({ kind: 'stand', eye: { x, y: Math.max(g + 0.7 + luck(i, k) * 1.6, end[1] + (luck(i, k + 9) - 0.45) * far * 0.5), z } });
    }
    // flying along beside it, level however it tumbles
    for (let k = 0; k < 8; k++) {
      const ang = way + (k % 2 ? -side : side) * (0.9 + (k >> 1) * 0.55), d = this.size * 5 + 1.1 + (k % 3) * 0.5;
      want.push({ kind: 'along', off: { x: Math.sin(ang) * d, y: d * (0.1 + 0.1 * (k % 4)), z: Math.cos(ang) * d } });
    }
    // round it, from above
    for (let k = 0; k < 4; k++) want.push({ kind: 'crane', from: way + Math.PI + k * (TAU / 4), turn: side * 0.16, d: this.size * 8 + 2 + (k % 2) * 2.5, up: 0.32 });
    let best = null, least = Infinity;
    for (const [k, s] of want.entries()) {
      Object.assign(s, { t0, t1, i });
      const c = this.cost(s) + (s.kind === wish ? 0 : 1.6) + k * 0.03 + (s.kind === 'crane' && fast > 14 ? 2 : 0) + (last && s.kind !== 'stand' ? 1 : 0) + (s.kind === 'stand' && over > 45 ? 2 : 0);
      if (c < least) { least = c; best = s; }
    }
    return best;
  }

  /** What's wrong with a shot: standing in something, or the quad out of sight, or a speck, or too close to follow */
  cost(s) {
    let sum = 0; const eye = {}, look = {}, steps = 7;
    if (s.eye && !this.free(s.eye)) return 1e3;
    // a moving camera mustn't go through anything on the way
    if (!s.eye) for (let t = s.t0; t <= s.t1 && sum < 60; t += 0.08) { this.aim(s, t, eye, look); if (!this.free(eye, 0.35)) sum += 1.5; }
    for (let k = 0; k < steps; k++) {
      const t = s.t0 + ((k + 0.5) / steps) * (s.t1 - s.t0);
      this.aim(s, t, eye, look);
      const p = this.reel.spot(t, this.q ||= []), at = { x: p[0], y: p[1], z: p[2] }, d = Math.hypot(at.x - eye.x, at.y - eye.y, at.z - eye.z);
      const rise = Math.atan2(look.y - eye.y, Math.hypot(look.x - eye.x, look.z - eye.z));          // nothing but sky, or nothing but grass, behind it
      sum += Math.max(0, rise - 0.12) * 2.2 + Math.max(0, -rise - 0.5) * 1.5;
      sum += Math.min(3, hidden(this.w, eye, at, 40)) * 0.9 + Math.max(0, d / this.size - 260) * 0.01 + (d < this.size * 4 ? 1.5 : 0);
      if (sum > 60) return sum;
    }
    return sum;
  }

  aim(s, t, eye, look) {
    const r = this.reel, c = this.c ||= [];
    if (s.kind === 'stand') { eye.x = s.eye.x; eye.y = s.eye.y; eye.z = s.eye.z; } else {
      r.smooth(t, 0.8, c);
      if (s.kind === 'along') { eye.x = c[0] + s.off.x; eye.y = c[1] + s.off.y; eye.z = c[2] + s.off.z; } else {
        const a = s.from + (t - s.t0) * s.turn; eye.x = c[0] + Math.sin(a) * s.d; eye.y = c[1] + s.d * s.up; eye.z = c[2] + Math.cos(a) * s.d;
      }
      eye.y = Math.max(eye.y, this.floor(eye.x, eye.z) + 0.35);
    }
    r.smooth(t, s.kind === 'stand' ? 0.22 : 0.4, c);          // a hand on the tripod is never quite with it
    look.x = c[0]; look.y = c[1]; look.z = c[2];
  }

  /** Fills eye and look; gives the angle of view in degrees */
  frame(t, eye, look) {
    const s = this.shot(t); this.aim(s, t, eye, look);
    // nothing better to be had than a way through something: in front of it, then
    if (s.kind !== 'stand' && !this.free(eye, 0.2)) { const k = clearUpTo(this.w, look, eye, { own: this.size * 0.8 }); for (const a of ['x', 'y', 'z']) eye[a] = look[a] + (eye[a] - look[a]) * Math.max(k, 0.2); }
    if (s.kind !== 'stand') return s.kind === 'along' ? 40 : 38;
    // zooms to keep the quad a good size, slowly enough not to be noticed
    let d = 0; for (let k = -2; k <= 2; k++) { const p = this.reel.smooth(clamp(t + k * 0.35, s.t0, s.t1), 0.5, this.c); d += Math.hypot(p[0] - eye.x, p[1] - eye.y, p[2] - eye.z) / 5; }
    return clamp(2 * Math.atan((this.size * 4.6) / d) * DEG, 9, 58);
  }
}
