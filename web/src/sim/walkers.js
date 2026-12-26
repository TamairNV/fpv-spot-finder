// People on the pavements and footpaths, and waiting on platforms. Made up, all of them: the map only has the paths. They stop for cars, look up
// at a quad that comes near and duck when it is on top of them; you can't hit one. Pure; walkermesh.js draws them.
import { BENCH, SHELTER } from './stations.js';
import { beside } from './roads.js';

const ACROSS_S = 6;                                     // seconds it takes to cross a road
const FAR = 165, SEE = 17, DUCK = 5;                    // metres: gone from there on; they look at the quad; they duck
const PAVED = 42, BUSY = 13, PATH = 95, WAIT_R = 130;              // metres of pavement, of pavement by the shops, or of footpath to each person; platforms this near have people
const TAU = Math.PI * 2, wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a)), near = (a, b, k) => a + (b - a) * Math.min(1, k);
const COATS = [0x23304a, 0x1c1d20, 0x5b2024, 0x3b4a35, 0x6b6e72, 0x8a5a2b, 0x2f5d73, 0xb9b2a4, 0x7c3b52, 0xc2602a, 0x33363c, 0x44587c], LEGS = [0x20242e, 0x2a3550, 0x18191b, 0x4a4238, 0x3c4046, 0x6a604e];
const DOGS = [0x1a1512, 0x7a5128, 0xb8925c, 0xd8d0c0, 0x4a2e1a, 0x55524e];
const SKINS = [0xe0b093, 0xd19b7a, 0xe8bfa4, 0xa8714e, 0x7a4c33, 0x55331f], HAIR = [0x2a1c12, 0x15100d, 0x5a3d22, 0x8a6a3c, 0x7d7a76, 0x3a2416, 0x7b2f1b];

export { beside };

/** Does a line come within r metres of here? */
export function comesNear(p, x, z, r) {
  for (let i = 2; i < p.length; i += 2) { const dx = p[i] - p[i - 2], dz = p[i + 1] - p[i - 1], l = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - p[i - 2]) * dx + (z - p[i - 1]) * dz) / l)); if (Math.hypot(p[i - 2] + dx * t - x, p[i - 1] + dz * t - z) < r) return true; }
  return false;
}

/** Where people walk: { p, wide: how far off the line, long, share: metres to each person }. roads: strokes of roads.js. kinds: { WALK, MAJOR, MINOR } */
export function ways(roads, { WALK, MAJOR, MINOR }) {
  const out = [], add = (p, wide, share, path = false) => { let long = 0; for (let i = 2; i < p.length; i += 2) long += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]); if (long > 3) out.push({ p, wide, long, share, path }); };
  for (const r of roads) {
    if (r.shut || r.p.length < 4) continue;
    if (r.kind === WALK) add([...r.p], Math.min(0.9, r.w * 0.3), PATH, true);
    else if ((r.kind === MAJOR || r.kind === MINOR) && r.pave) for (const s of r.ring ? [1] : [1, -1]) add(beside(r.p, s * (r.w / 2 + 1.4)), 0.25, r.busy ? BUSY : PAVED);          // past the lamps and bins at the kerb
  }
  return out;
}

/** Is this on the tarmac of one of these roads? roads: strokes a car can use */
export function onTarmac(roads, x, z) {
  for (const r of roads) if (x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1 && comesNear(r.p, x, z, r.w / 2 - 0.1)) return true;
  return false;
}

const placeOf = (t) => `${t.what} ${Math.round(t.x)} ${Math.round(t.z)}`;

export class Walkers {
  /** world: { ground(x, z) -> height or NaN, wet(x, z), free(x, y, z, r) }; cars() -> { n, pos, dir, speed } as Traffic has them */
  constructor({ world, cars = () => null, most = 36, seed = 5 }) {
    this.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    this.world = world; this.cars = cars; this.max = most; this.all = []; this.ways = []; this.want = 0; this.time = 0; this.turn = 0; this.stands = []; this.few = false; this.roads = [];
  }

  pick(list) { return list[Math.floor(this.random() * list.length)]; }

  /** roads: the strokes cars use, for crossing them */
  setWays(list, roads = []) {
    this.ways = list;
    this.roads = roads.map(({ p, w }) => { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (let i = 0; i < p.length; i += 2) { x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]); z0 = Math.min(z0, p[i + 1]); z1 = Math.max(z1, p[i + 1]); } return { p, w, x0: x0 - w / 2, x1: x1 + w / 2, z0: z0 - w / 2, z1: z1 + w / 2 }; });
  }

  /** Would somebody who sets off from (x, z) along (ux, uz) at `pace` have a car on top of them, or right in front, before they are across? */
  risky(cars, x, z, ux, uz, pace) {
    for (let c = 0; c < cars.n; c++) {
      const cx = cars.pos[c * 3] - x, cz = cars.pos[c * 3 + 2] - z, v = cars.speed?.[c] || 0, d = Math.hypot(cx, cz); if (d > 12 + v * ACROSS_S) continue;
      const q = c * 4, yaw = cars.dir ? -2 * Math.atan2(cars.dir[q + 1], cars.dir[q + 3]) : 0, a = Math.cos(yaw), b = Math.sin(yaw);
      for (let t = 0; t <= ACROSS_S; t += 0.25) {
        const dx = ux * pace * t - cx - a * v * t, dz = uz * pace * t - cz - b * v * t, on = dx * a + dz * b;
        if (on > -2.8 && on < 3 + v * 0.8 && Math.abs(dz * a - dx * b) < 1.6) return true;
      }
    }
    return false;
  }

  /** things: what stands on the platforms (stations.js), in the simulator's metres */
  setPlatforms(things) {          // the same bench may come again as a new object: known by its place
    const was = new Map((this.stands || []).map((s) => [placeOf(s), s]));
    this.stands = things.filter((t) => t.what === BENCH || t.what === SHELTER).map((t) => { const s = was.get(placeOf(t)); return s ? Object.assign(s, t) : t; });
  }

  person(x, y, z, yaw) {
    const child = this.random() < 0.08, tall = child ? 0.62 + this.random() * 0.16 : 0.92 + this.random() * 0.13;
    return { x, y, z, yaw, tall, wide: 0.92 + this.random() * 0.2, pace: (1.05 + this.random() * 0.5) * (child ? 0.8 : 1), phase: this.random() * TAU, go: 0, look: 0, tip: 0, duck: 0, held: 0, seen: 0, arm: 0, points: this.random() < 0.22, v: 0,
      coat: this.pick(COATS), legs: this.pick(LEGS), skin: this.pick(SKINS), hair: this.pick(HAIR), hat: this.random() < 0.2 ? this.pick(COATS) : 0, bag: !child && this.random() < 0.25, idle: this.random() * 9 };
  }

  ok(x, z, y0 = null) {
    const y = this.world.ground(x, z);
    return Number.isFinite(y) && (y0 === null || Math.abs(y - y0) < 0.7) && !this.world.wet(x, z) && this.world.free(x, y + 1.05, z, 0.32) ? y : null;
  }

  // Somebody new on one of the ways, `from` to `to` metres off; now and then with somebody beside them
  arrive(ex, ez, from, to) {
    let sum = 0; const list = this.ways; if (!list.length) return false;
    for (const w of list) sum += w.long / w.share;
    let r = this.random() * sum, way = list[0]; for (const w of list) { way = w; if ((r -= w.long / w.share) <= 0) break; }
    let m = this.random() * way.long, i = 2; const { p } = way;
    for (; i < p.length - 2; i += 2) { const l = Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]); if (m <= l) break; m -= l; }
    const dx = p[i] - p[i - 2], dz = p[i + 1] - p[i - 1], l = Math.hypot(dx, dz) || 1, t = Math.min(1, m / l), dir = this.random() < 0.5 ? 1 : -1, off = (this.random() * 2 - 1) * way.wide;
    const x = p[i - 2] + dx * t + (dz / l) * off, z = p[i - 1] + dz * t - (dx / l) * off, d = Math.hypot(x - ex, z - ez);
    if (d < from || d > to) return false;
    const y = this.ok(x, z); if (y === null || this.all.some((o) => Math.hypot(o.x - x, o.z - z) < 1.4)) return false;
    const a = Object.assign(this.person(x, y, z, Math.atan2(dz * dir, dx * dir)), { way, at: dir > 0 ? i : i - 2, dir, off, check: this.random() * 0.4, go: 1 }); this.all.push(a);
    if (way.path && this.random() < 0.3) a.dog = { colour: this.pick(DOGS), size: 0.4 + this.random() * 0.42, x: x - Math.cos(a.yaw), z: z - Math.sin(a.yaw), y, yaw: a.yaw, v: 0, phase: 0, roam: this.random() * 9 };
    else if (this.random() < 0.28 && this.all.length < this.max) this.all.push(Object.assign(this.person(x, y, z, a.yaw), { with: a, side: this.random() < 0.5 ? 0.72 : -0.72, pace: a.pace, go: 1 }));
    return true;
  }

  // A few on each platform round you, by its benches and shelters
  waiting(ex, ez) {
    for (const s of this.stands) {
      if (this.all.length >= this.max || Math.hypot(s.x - ex, s.z - ez) > WAIT_R || this.all.some((o) => o.stand === s) || s.asked) continue;
      s.asked = true;
      for (let n = Math.floor(this.random() * 3.4); n > 0 && this.all.length < this.max; n--) {
        const u = (this.random() * 2 - 1) * 4.5, f = 0.9 + this.random() * 0.7, x = s.x - Math.sin(s.a) * u + Math.cos(s.a) * f, z = s.z + Math.cos(s.a) * u + Math.sin(s.a) * f;
        const y = s.street ? this.ok(x, z, s.y) : s.y;          // a platform is higher than the ground, a pavement isn't
        if (y === null || (s.street && onTarmac(this.roads, x, z)) || !this.world.free(x, y + 1.1, z, 0.25) || this.all.some((o) => Math.hypot(o.x - x, o.z - z) < 0.8)) continue;
        this.all.push(Object.assign(this.person(x, y, z, s.a + (this.random() - 0.5) * 1.6), { stand: s }));
      }
    }
  }

  /** quad: [x, y, z] of something in the air worth looking at, or null */
  step(dt, eye, quad = null) {
    dt = Math.min(dt, 0.05); if (!dt) return; this.time += dt; this.turn++;
    const [ex, , ez] = eye, first = this.time < 1.5;
    this.all = this.all.filter((a) => { const o = a.with || a; if (a.gone || o.gone || Math.hypot(a.x - ex, a.z - ez) > FAR) { a.gone = true; if (a.stand) a.stand.asked = false; return false; } return true; });
    if (this.turn % 30 === 1) { let s = 0; for (const w of this.ways) s += w.long / w.share; this.want = Math.min(this.max, Math.round(s * (this.few ? 0.3 : 1))); this.waiting(ex, ez); }
    for (let k = first ? 12 : 2; k > 0 && this.all.length < this.want; k--) this.arrive(ex, ez, first ? 6 : 70, first ? 140 : 150);
    const cars = this.cars();
    for (const a of this.all) {
      this.watch(a, dt, quad);
      if (a.with) this.follow(a, dt); else if (a.way) this.walk(a, dt, cars); else { a.go = near(a.go, 0, dt * 6); a.idle += dt; }
      a.phase += (TAU * a.v * dt) / (1.42 * a.tall);
      if (a.dog) this.heel(a, a.dog, dt);
    }
  }

  // Head up at the quad, all the way round to it if it stays, down when it's too close
  watch(a, dt, quad) {
    let look = a.way || a.with ? 0 : Math.sin(a.idle * 0.35 + a.phase) * 0.7, tip = 0, duck = 0;
    if (quad) {
      const x = quad[0] - a.x, y = quad[1] - a.y - 1.6 * a.tall, z = quad[2] - a.z, flat = Math.hypot(x, z), d = Math.hypot(flat, y);
      if (d < SEE) { a.seen = Math.min(2.2, a.seen + dt * 1.6); look = wrap(Math.atan2(z, x) - a.yaw); tip = Math.atan2(y, Math.max(0.6, flat)); if (d < DUCK && y < 3) duck = Math.min(1, (DUCK - d) / 2.2); } else a.seen = Math.max(0, a.seen - dt);
      if (a.seen > 0.7 && d < SEE && Math.abs(look) > 0.5) a.yaw = wrap(a.yaw + Math.max(-2.4 * dt, Math.min(2.4 * dt, look)));
    } else a.seen = Math.max(0, a.seen - dt);
    a.look = near(a.look, Math.max(-1.25, Math.min(1.25, look)), dt * 7); a.tip = near(a.tip, Math.max(-0.5, Math.min(0.95, tip)), dt * 7);
    a.duck = near(a.duck, duck, dt * (duck > a.duck ? 14 : 3)); a.arm = near(a.arm, a.points && a.seen > 1.2 && duck < 0.1 ? 1 : 0, dt * 5);
  }

  // A dog trots about near its person: a bit ahead, a bit behind, from one side to the other
  heel(a, g, dt) {
    g.roam += dt * 0.35; const f = 0.9 + 1.5 * Math.sin(g.roam * 1.7), s = 1.3 * Math.sin(g.roam), c = Math.cos(a.yaw), d = Math.sin(a.yaw), dx = a.x + c * f - d * s - g.x, dz = a.z + d * f + c * s - g.z, far = Math.hypot(dx, dz);
    g.v = near(g.v, far < 0.35 ? 0 : Math.min(3.4, a.v * 0.7 + far * 0.9), dt * 4);
    if (g.v > 0.05) g.yaw = wrap(g.yaw + Math.max(-6 * dt, Math.min(6 * dt, wrap(Math.atan2(dz, dx) - g.yaw))));
    const x = g.x + Math.cos(g.yaw) * g.v * dt, z = g.z + Math.sin(g.yaw) * g.v * dt, y = this.world.ground(x, z);
    if (Number.isFinite(y) && Math.abs(y - g.y) < 0.8 && !this.world.wet(x, z) && this.world.free(x, y + 0.6, z, 0.2)) { g.x = x; g.z = z; g.y = near(g.y, y, dt * 12); } else { g.v = 0; g.roam += dt; if (far > 5) { g.x = a.x; g.z = a.z; g.y = a.y; } }
    g.phase += (TAU * g.v * dt) / (0.95 * g.size + 0.25);
  }

  follow(a, dt) {
    const o = a.with, s = a.side, c = Math.cos(o.yaw), d = Math.sin(o.yaw);
    if ((a.check = (a.check || 0) - dt) < 0) { a.check = 0.25; const m = o.x + d * s + c * 0.5, n = o.z - c * s + d * 0.5; a.behind = this.ok(m, n, o.y) === null; }          // no room for two: one goes behind the other
    const tx = o.x + (a.behind ? -c * 0.95 : d * s), tz = o.z - (a.behind ? d * 0.95 : c * s), x = near(a.x, tx, dt * 4), z = near(a.z, tz, dt * 4), y = this.world.ground(x, z);
    a.v = o.v; a.go = near(a.go, o.go, dt * 8); a.phase += (o.phase - a.phase) * 0; a.held = o.held;
    if (Number.isFinite(y) && Math.abs(y - a.y) < 1 && !this.world.wet(x, z) && this.world.free(x, y + 0.9, z, 0.2)) { a.x = x; a.z = z; a.y = near(a.y, y, dt * 10); }
    if (a.seen < 0.5) a.yaw = wrap(a.yaw + wrap(o.yaw - a.yaw) * Math.min(1, dt * 6));
  }

  walk(a, dt, cars) {
    const { way } = a, { p } = way; let i = a.at;
    // where next: the line's next point, off to their own side of it
    const j = Math.max(0, Math.min(p.length - 2, i - a.dir * 2)), dx0 = (p[i] - p[j]) * a.dir, dz0 = (p[i + 1] - p[j + 1]) * a.dir, l0 = Math.hypot(dx0, dz0) || 1;
    const tx = p[i] + (dz0 / l0) * a.off, tz = p[i + 1] - (dx0 / l0) * a.off, dx = tx - a.x, dz = tz - a.z, d = Math.hypot(dx, dz), to = Math.atan2(dz, dx);
    if (d < 0.7) { i += a.dir * 2; if (i < 0 || i >= p.length) this.onward(a); else a.at = i; return; }
    a.held = Math.max(0, a.held - dt);
    if ((a.check -= dt) < 0) {
      a.check = 0.3 + this.random() * 0.1;
      const k = Math.min(d, 0.9) / d;
      if (this.ok(a.x + dx * k, a.z + dz * k, a.y) === null) { if (++a.shut > 1) { a.gone = Math.hypot(a.x - a.sx, a.z - a.sz) < 2; } a.shut ||= 1; a.sx = a.x; a.sz = a.z; this.back(a); return; }
      a.road = onTarmac(this.roads, a.x, a.z);
      if (cars && !a.road) {
        // at the kerb: over when nothing comes, and then without stopping
        if (this.roads.length && onTarmac(this.roads, a.x + (dx / d) * 0.9, a.z + (dz / d) * 0.9) && this.risky(cars, a.x, a.z, dx / d, dz / d, a.pace)) a.held = 0.5;
        for (let c = 0; c < cars.n; c++) {
          const cx = cars.pos[c * 3], cz = cars.pos[c * 3 + 2], here = Math.hypot(cx - a.x, cz - a.z); if (here > 14) continue;
          // in their way within the next steps, and not already past them
          if (here > 1.9 && Math.hypot(cx - a.x - (dx / d) * 2.4, cz - a.z - (dz / d) * 2.4) < (this.roads.length ? 2.2 : 3.4)) a.held = 0.7;
        }
      }
    }
    const stop = !a.road && (a.held > 0 || a.seen > 0.7 || a.duck > 0.15);
    if (!stop) a.yaw = wrap(a.yaw + Math.max(-5 * dt, Math.min(5 * dt, wrap(to - a.yaw))));
    const facing = Math.max(0, Math.cos(wrap(to - a.yaw)));
    a.v = near(a.v, stop ? 0 : a.pace * facing, dt * 5); a.go = near(a.go, Math.min(1, a.v / (a.pace * 0.7)), dt * 8);
    const x = a.x + (dx / d) * a.v * dt, z = a.z + (dz / d) * a.v * dt, y = this.world.ground(x, z);
    if (!Number.isFinite(y)) { a.gone = true; return; }
    a.x = x; a.z = z; a.y = Math.abs(y - a.y) < 1 ? near(a.y, y, dt * 12) : y;
  }

  back(a) { a.dir = -a.dir; a.at = Math.max(0, Math.min(a.way.p.length - 2, a.at + a.dir * 2)); a.off = -a.off; }

  // The end of a line: on along another one that comes by, else back
  onward(a) {
    const from = a.way, next = [];
    for (const w of this.ways) if (w !== from) for (let i = 0; i < w.p.length; i += 2) if (Math.hypot(w.p[i] - a.x, w.p[i + 1] - a.z) < 5.5) { next.push([w, i]); break; }
    if (!next.length) { a.at = a.dir > 0 ? from.p.length - 2 : 0; this.back(a); return; }
    const [w, i] = this.pick(next), end = i === 0 ? 1 : i === w.p.length - 2 ? -1 : this.random() < 0.5 ? 1 : -1;
    a.way = w; a.dir = end; a.at = i; a.off = (this.random() * 2 - 1) * w.wide; a.shut = 0;
  }
}

/** How the legs stand: { hip: its height, legs: [[thigh, knee], ...] } in radians, for a leg of two equal halves `half` long */
export function gait({ phase, go, duck }, half) {
  const legs = [0, Math.PI].map((o) => { const s = Math.sin(phase + o), c = Math.cos(phase + o); return [0.44 * s * go + duck * 1.15, (0.12 + 0.85 * Math.max(0, c) ** 1.4) * go + duck * 2]; });
  return { legs, hip: Math.max(...legs.map(([t, k]) => half * Math.cos(t) + half * Math.cos(t - k))) };
}
