// Trains on the map's own railways, over its bridges too. Pure: country.js draws them, trainbody.js is what they look like.
// Which line a train takes, how long it is and when it comes are made up; the track is the map's.
export const COACH = { l: 20, w: 2.72, h: 3.78, top: 3.84, up: 0.12, gap: 0.8, bogie: 6.9 };
const WALL = 0.9;                                  // metres up or down in one step of 4
const STEP = 4, CELL = 24, MEET = 2.6, ALONG = 0.9;          // metres: between a route's points; of the look-up grid; how far apart the ends of two lines may lie, and how much alike they run
const GAP = 170, SIDE = 6;                                   // a tunnel or a bridge we don't have: carried on across, if the line goes on this far ahead and this little to the side
const CRUISE = 21, BRAKE = 0.8, PULL = 0.5, SWAY = 1.1;      // m/s, m/s2: the last is what a bend may ask for
const LOOK = 600, SAME = 2.4;                                // how far a driver looks ahead: two trains at full speed need 450 m between them to stop; a train closer to the side than this is on the same track
const STAY = 16, NEXT = 110;                                 // seconds at a platform, at least; metres to go before the next stop counts: a track can have a platform on both sides
const FAR = 980, WAIT = 14;                                  // gone from there on; seconds at the end of a line before it goes back
const GRID = 2.6, FILL = 5, EVEN = 3, AROUND = FILL * 2 + EVEN;          // a line's heights: metres between them; how many either side a dip is filled from, and it's evened out over
const key = (i, j) => i * 100003 + j, cell = (v) => Math.floor(v / CELL);

/** The lines, [{ p: [x, z, ...], y? }], and a way along them */
export class Rails {
  /** tight: [[x, z, metres, height]], where a train has too little room under a deck; metres -1: none at all, height = the deck's */
  constructor(list, tight = []) {
    this.lines = []; this.grid = new Map(); this.tight = tight.filter((t) => t[2] >= 0); this.shut = tight.filter((t) => t[2] < 0);
    for (const r of list) {
      const n = r.p.length / 2, s = new Float64Array(n);
      for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(r.p[i * 2] - r.p[i * 2 - 2], r.p[i * 2 + 1] - r.p[i * 2 - 1]);
      if (!(s[n - 1] > 1)) continue;
      const k = this.lines.push({ p: r.p, y: r.y || null, s, len: s[n - 1] }) - 1;
      for (let i = 0; i + 1 < n; i++) {
        const [a, b, c, d] = [r.p[i * 2], r.p[i * 2 + 1], r.p[i * 2 + 2], r.p[i * 2 + 3]];
        for (let u = cell(Math.min(a, c) - 6); u <= cell(Math.max(a, c) + 6); u++) for (let v = cell(Math.min(b, d) - 6); v <= cell(Math.max(b, d) + 6); v++) {
          const q = key(u, v); if (!this.grid.has(q)) this.grid.set(q, []); this.grid.get(q).push([k, i]);
        }
      }
    }
  }

  at(u, v) { return this.grid.get(key(u, v)) || []; }

  /** Where line k is, `at` metres along: [x, z, height or NaN, dx, dz] */
  spot(k, at) {
    const { p, y, s, len } = this.lines[k], n = s.length; at = Math.max(0, Math.min(len, at));
    let a = 0, b = n - 2; while (a < b) { const m = (a + b + 1) >> 1; if (s[m] <= at) a = m; else b = m - 1; }
    while (a > 0 && s[a + 1] === s[a]) a--;
    const l = s[a + 1] - s[a] || 1, t = Math.min(1, (at - s[a]) / l), x = p[a * 2], z = p[a * 2 + 1], ex = p[a * 2 + 2] - x, ez = p[a * 2 + 3] - z;
    return [x + ex * t, z + ez * t, y ? y[a] + (y[a + 1] - y[a]) * t : NaN, ex / l, ez / l];
  }

  /** The ground's (or the deck's) own height `at` metres along line k; past its end, that of the line it goes on as, null if there's none.
   * NaN: not known yet */
  bare(k, at, ground, deep = 0) {
    const L = this.lines[k];
    if (at < 0 || at > L.len) {
      const e = at < 0 ? 0 : 1, ends = L.ends ||= [], over = at < 0 ? -at : at - L.len;
      if (ends[e] === undefined) { ends[e] = this.onward({ k, at: e ? L.len : 0, sign: e ? 1 : -1 }, false); }
      const w = ends[e];
      return w && deep < 3 ? this.bare(w.k, w.at + w.sign * over, ground, deep + 1) : null;
    }
    const i = Math.round(at / GRID), raw = L.raw ||= new Float64Array(Math.ceil(L.len / GRID) + 2).fill(NaN);
    if (Number.isNaN(raw[i])) { const p = this.spot(k, i * GRID); const g = Number.isFinite(p[2]) ? ground(p[0], p[1]) : NaN; const up = Number.isFinite(p[2]) ? Math.max(p[2], ...[-1, 1].map((q) => this.spot(k, i * GRID + (q * GRID) / 2)[2]).filter((y) => y < p[2] + 0.4)) + 0.02 : NaN;          // clear of a deck that isn't quite even
      raw[i] = Number.isFinite(p[2]) ? (g > up && g < up + 0.8 ? g : up) : ground(p[0], p[1]); }          // a deck's foot lies in the ground
    return raw[i];
  }

  /** How high the track lies there, the same for whatever runs on it and for what's drawn: dips where a street goes under a bridge we
   * don't have are filled, steps evened out. NaN where the ground isn't known */
  height(k, at, ground) {
    const L = this.lines[k], even = L.even ||= new Map(), f = Math.max(0, Math.min(L.len, at)) / GRID, i = Math.floor(f);
    const one = (j) => {
      const had = even.get(j); if (had !== undefined) return had;
      const h = [], d = [], c = []; let all = true;
      for (let q = -AROUND; q <= AROUND; q++) { const v = this.bare(k, (j + q) * GRID, ground); h.push(v ?? NaN); if (Number.isNaN(v)) all = false; }
      const mid = h[AROUND]; if (Number.isNaN(mid)) return NaN;
      for (let q = FILL; q < h.length - FILL; q++) { let m = -Infinity; for (let r = -FILL; r <= FILL; r++) if (h[q + r] > m) m = h[q + r]; d.push(m); }
      for (let q = FILL; q < d.length - FILL; q++) { let m = Infinity; for (let r = -FILL; r <= FILL; r++) if (d[q + r] > -Infinity && d[q + r] < m) m = d[q + r]; c.push(m); }
      let sum = 0, w = 0; for (let q = 0; q < c.length; q++) if (Number.isFinite(c[q])) { const u = EVEN + 1 - Math.abs(q - EVEN); sum += c[q] * u; w += u; }
      const y = Math.max(sum / w, mid - 0.03);
      if (all) even.set(j, y);
      return y;
    };
    const a = one(i); if (f - i < 1e-6) return a;
    const b = (i + 1) * GRID > L.len + GRID ? a : one(i + 1);
    return Number.isNaN(b) ? a : a + (b - a) * (f - i);
  }

  /** How high a train rides there. The survey leaves less room under some road bridges than there is: it goes that much lower, its wheels in the
   * ballast, and slowly down and up again to either side */
  ride(k, at, ground) {
    const y = this.height(k, at, ground); if (!this.tight.length) return y;
    const [x, z] = this.spot(k, at); let low = 0;
    for (const [a, b, m, h] of this.tight) { if (Math.abs(y - h) > 2) continue; const u = Math.abs(a - x), w = Math.abs(b - z); if (u < 40 && w < 40) low = Math.max(low, m * Math.min(1, (40 - Math.hypot(u, w)) / 30)); }
    return y - low;
  }

  /** Is there a deck across the track at (x, z), too low for a train that rides at y? */
  blocked(x, z, y) { return this.shut.some(([a, b, , h]) => Math.abs(a - x) < 2.5 && Math.abs(b - z) < 2.5 && y < h - 0.5 && y > h - 4.6); }

  /** Lines within r of (x, z) that run along (dx, dz): [{ k, at, sign, d, off }], off = metres to the right of it */
  along(x, z, dx, dz, r = MEET, alike = ALONG) {
    const got = new Map();
    for (const [k, i] of this.grid.get(key(cell(x), cell(z))) || []) {
      const { p, s } = this.lines[k], a = p[i * 2], b = p[i * 2 + 1], ex = p[i * 2 + 2] - a, ez = p[i * 2 + 3] - b, l = Math.hypot(ex, ez); if (!l) continue;
      const c = (ex * dx + ez * dz) / l; if (Math.abs(c) < alike) continue;
      const t = Math.max(0, Math.min(1, ((x - a) * ex + (z - b) * ez) / (l * l))), u = a + ex * t - x, w = b + ez * t - z, d = Math.hypot(u, w);
      if (d <= r && !(got.get(k)?.d <= d)) got.set(k, { k, at: s[i] + l * t, sign: Math.sign(c), d, alike: Math.abs(c), off: w * dx - u * dz });
    }
    return [...got.values()];
  }

  /** From the end of a line on to the next one; w: { k, at, sign }. gaps: across a gap too, if nothing joins it */
  onward(w, gaps = true) {
    const [x, z, , ex, ez] = this.spot(w.k, w.at), dx = ex * w.sign, dz = ez * w.sign;
    let best = null, worst = Infinity;
    for (const c of this.along(x, z, dx, dz)) {
      const left = c.sign > 0 ? this.lines[c.k].len - c.at : c.at;
      if (c.k === w.k || left < 1) continue;
      const [, , , ax, az] = this.spot(c.k, c.at + c.sign * Math.min(left, 12)), bad = c.d + 12 * (1 - (ax * dx + az * dz) * c.sign);          // the straightest way on
      if (bad < worst) { worst = bad; best = c; }
    }
    if (best) return { k: best.k, at: best.at, sign: best.sign, over: 0 };
    if (!gaps) return null;
    for (let k = 0; k < this.lines.length; k++) if (k !== w.k) for (const sign of [1, -1]) {
      const at = sign > 0 ? 0 : this.lines[k].len, [u, v, , ax, az] = this.spot(k, at), f = (u - x) * dx + (v - z) * dz, off = Math.abs((v - z) * dx - (u - x) * dz);
      if (f < 0.5 || f > GAP || off > Math.min(SIDE, 1 + f * 0.12) || (ax * dx + az * dz) * sign < 0.94) continue;
      if (f + off * 4 < worst) { worst = f + off * 4; best = { k, at, sign, over: Math.hypot(u - x, v - z) }; }
    }
    return best;
  }
}

/** A way along the rails, a point every 4 metres, laid as it is needed. ground(x, z): NaN where nothing is known yet */
export class Route {
  constructor(rails, from, ground) {
    this.rails = rails; this.ground = ground; this.w = { ...from }; this.x = []; this.z = []; this.y = []; this.gap = []; this.end = false;
    this.lay();
  }

  get length() { return (this.x.length - 1) * STEP; }

  /** gap: 1 where the line isn't there and it goes straight across */
  put(x, z, y, gap) { this.x.push(x); this.z.push(z); this.y.push(Number.isFinite(y) ? y : this.y[this.y.length - 1] ?? 0); this.gap.push(gap); }
  /** False: the track there stands a wall higher or lower than here (a bank the survey doesn't know), or a deck lies across it; no train goes on */
  lay() {
    const { k, at } = this.w, [x, z] = this.rails.spot(k, at), y = this.rails.ride(k, at, this.ground), n = this.y.length;
    if (n && !this.gap[n - 1] && Number.isFinite(y) && this.sure && Math.abs(y - this.y[n - 1]) > WALL) return false;
    if (this.rails.shut.length && this.rails.blocked(x, z, y)) return false;
    this.put(x, z, y, 0); this.sure = Number.isFinite(y);
    return true;
  }

  /** New squares came in: on from the last point laid, along the new lines */
  renew(rails) {
    const n = this.x.length, [x, z, , ex, ez] = n > 1 ? [this.x[n - 1], this.z[n - 1], 0, this.x[n - 1] - this.x[n - 2], this.z[n - 1] - this.z[n - 2]] : this.rails.spot(this.w.k, this.w.at), l = (Math.hypot(ex, ez) || 1) * (n > 1 ? 1 : this.w.sign);
    const nearest = (u, v, dx, dz) => rails.along(u, v, dx, dz, 1.5).sort((a, b) => a.d - b.d)[0];
    for (let i = 0; n > 1 && i < n; i++) if (!this.gap[i]) {                     // heights nobody knew yet when it was laid
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), dx = this.x[b] - this.x[a], dz = this.z[b] - this.z[a], m = Math.hypot(dx, dz) || 1, on = nearest(this.x[i], this.z[i], dx / m, dz / m); if (!on) continue;
      const y = rails.ride(on.k, on.at, this.ground); if (Number.isFinite(y)) this.y[i] = y;
    }
    for (let i = 1; i < n; i++) if (this.gap[i] && !this.gap[i - 1]) {          // and evenly across the gaps between them
      let j = i; while (j < n && this.gap[j]) j++;
      if (j < n) for (let q = i; q < j; q++) this.y[q] = this.y[i - 1] + ((this.y[j] - this.y[i - 1]) * (q - i + 1)) / (j - i + 1);
    }
    const c = nearest(x, z, ex / l, ez / l);
    if (!c) return;                                            // its square is gone: it goes on by the old ones
    this.rails = rails; this.w = { k: c.k, at: c.at, sign: c.sign }; this.end = false;
  }

  /** The same way back from s metres along; -> [the route, how far along it that place `long` metres behind is] */
  turned(s, long) {
    const k = Math.min(this.x.length - 1, Math.ceil(s / STEP)), r = Object.create(Route.prototype);
    Object.assign(r, { rails: this.rails, ground: this.ground, w: null, end: true });
    for (const c of ['x', 'y', 'z', 'gap']) r[c] = this[c].slice(0, k + 1).reverse();
    r.renew(this.rails);                                       // no track there any more: it ends where it once began
    return [r, k * STEP - s + long];
  }

  /** Lay it to s metres. False: the line ends before that */
  to(s) {
    while (this.length < s && !this.end) {
      let need = STEP; const from = { ...this.w };
      for (let turns = 0; need > 1e-6; turns++) {
        const { w } = this, len = this.rails.lines[w.k].len, left = w.sign > 0 ? len - w.at : w.at;
        if (left >= need) { w.at += w.sign * need; break; }
        w.at += w.sign * left; need -= left;
        const next = turns < 40 && this.rails.onward(w);
        if (!next) { this.end = true; return false; }
        if (next.over > 0) {                                   // straight across, evenly up or down, still a point every STEP metres
          const a = this.rails.spot(w.k, w.at), b = this.rails.spot(next.k, next.at), y1 = this.rails.ride(next.k, next.at, this.ground), y0 = this.y[this.y.length - 1];
          if (Math.abs(y1 - y0) > WALL * Math.max(1, next.over / STEP / 3)) { this.w = from; this.end = true; return false; }
          for (; need <= next.over; need += STEP) { const t = need / next.over; this.put(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, Number.isFinite(y1) ? y0 + (y1 - y0) * t : NaN, 1); }
          need -= next.over;
        }
        this.w = { k: next.k, at: next.at, sign: next.sign };
      }
      if (!this.lay()) { this.w = from; this.end = true; return false; }
    }
    return this.length >= s;
  }

  /** [x, height, z] s metres along */
  at(s, out) {
    const n = this.x.length, f = Math.max(0, Math.min(n - 1.001, s / STEP)), i = Math.floor(f), t = f - i;
    if (n < 2) { out[0] = this.x[0]; out[1] = this.y[0]; out[2] = this.z[0]; return out; }
    out[0] = this.x[i] + (this.x[i + 1] - this.x[i]) * t; out[2] = this.z[i] + (this.z[i + 1] - this.z[i]) * t; out[1] = this.y[i] + (this.y[i + 1] - this.y[i]) * t;
    return out;
  }

  /** How sharply it turns round s, 1/metres */
  bend(s) {
    const p = this.at(s - 14, []), q = this.at(s, []), r = this.at(s + 14, []), a = Math.atan2(q[2] - p[2], q[0] - p[0]), b = Math.atan2(r[2] - q[2], r[0] - q[0]);
    return Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))) / 14;
  }
}

export class Trains {
  /** most: trains at once; ground(x, z) -> height or NaN */
  constructor({ ground, most = 2, seed = 5, coaches = 4 }) {
    this.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    this.ground = ground; this.most = most; this.max = most * coaches; this.coaches = coaches; this.list = []; this.rails = new Rails([]); this.time = 0; this.next = 0; this.n = 0; this.first = true;
    this.stops = [];                                           // where trains call: [{ x, z, y: the ground's }], the middle of a platform, on its track
    this.pos = new Float32Array(this.max * 3); this.dir = new Float32Array(this.max * 4); this.cab = new Uint8Array(this.max); this.tint = new Uint8Array(this.max); this.speed = new Float32Array(this.max * 3);
  }

  setRails(list) {
    this.rails = list instanceof Rails ? list : new Rails(list);
    for (const t of this.list) t.route.renew(this.rails);
  }

  /** A train on its way past (x, z), or nothing this time */
  call(x, z) {
    const { rails, random } = this, L = rails.lines; if (!L.length) return null;
    const total = L.reduce((a, l) => a + l.len, 0);
    for (let tries = 0; tries < 6; tries++) {
      let u = random() * total, k = 0; while (k < L.length - 1 && u > L[k].len) u -= L[k++].len;
      const [a, b, , ex, ez] = rails.spot(k, u), d = Math.hypot(a - x, b - z);
      if (d < (this.first ? 260 : 560) || d > (this.first ? 620 : FAR - 160)) continue;
      const sign = (x - a) * ex + (z - b) * ez > 0 ? 1 : -1, dx = ex * sign, dz = ez * sign;
      // Keep left: with another track close by on the left, this one is for the trains coming the other way
      if (rails.along(a, b, dx, dz, 5.5).some((c) => c.k !== k && c.off < -2.2)) continue;
      const n = 2 + Math.floor(random() * (this.coaches - 1)), long = n * (COACH.l + COACH.gap), route = new Route(rails, { k, at: u, sign }, this.ground);
      if (!Number.isFinite(this.ground(a, b)) || !route.to(long + 420)) continue;
      let near = Infinity; const p = [];
      for (let s = long; s < route.length; s += 20) { route.at(s, p); near = Math.min(near, Math.hypot(p[0] - x, p[2] - z)); }
      if (near > 380 || this.list.some((t) => this.meets(t, route))) continue;
      return { route, s: long + 2, v: CRUISE * 0.8, n, tint: Math.floor(random() * 4), pace: 0.85 + random() * 0.3, still: 0, t: 0 };
    }
    return null;
  }

  // Do two trains run on the same track?
  meets(t, route) {
    const p = [], q = [];
    for (let s = Math.max(0, t.s - 100); s < t.route.length; s += 16) { t.route.at(s, p); for (let u = 0; u < route.length; u += 16) { route.at(u, q); if (Math.hypot(p[0] - q[0], p[2] - q[2]) < 9 && this.same(t.route, s, route, u)) return true; } }
    return false;
  }

  same(a, s, b, u) {
    const p = a.at(s, []), q = b.at(u, []), r = a.at(s + 8, []), dx = r[0] - p[0], dz = r[2] - p[2], l = Math.hypot(dx, dz) || 1;
    return Math.abs(((q[0] - p[0]) * dz - (q[2] - p[2]) * dx) / l) < 2;
  }

  step(dt, x, z) {
    this.time += dt;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const t = this.list[i], { route } = t, long = t.n * (COACH.l + COACH.gap);
      route.to(t.s + LOOK);
      if (!((t.look = (t.look || 0) - dt) > 0)) { t.look = 0.25; t.room = this.clear(t); if (t.call === undefined) t.call = this.nextStop(t, long); }
      let want = CRUISE * t.pace;
      for (let s = t.s - long; s < t.s + 80; s += 14) { const k = route.bend(s); if (k > 1e-4) want = Math.min(want, Math.sqrt(SWAY / k + 2 * BRAKE * Math.max(0, s - t.s))); }
      if (route.end) want = Math.min(want, Math.sqrt(2 * BRAKE * Math.max(0, route.length - 6 - t.s)));
      if (t.room < Infinity) { t.room -= t.v * dt; want = Math.min(want, Math.sqrt(2 * BRAKE * Math.max(0, t.room - 12))); }
      if (t.call !== undefined) {
        const left = t.call - t.s; want = Math.min(want, Math.sqrt(2 * BRAKE * Math.max(0, left)));
        if (left < 1.2 && t.v < 0.5) { t.stay = (t.stay ?? STAY + this.random() * 10) - dt; want = 0; if (t.stay <= 0) { t.served = t.call; t.call = t.stay = undefined; } }
      }
      t.v += Math.max(-1.6 * BRAKE * dt, Math.min(PULL * dt, want - t.v)); t.v = Math.max(0, t.v);
      t.s = Math.min(route.length - 2, t.s + t.v * dt);
      const p = route.at(t.s - long / 2, this.p ||= []), d = Math.hypot(p[0] - x, p[2] - z);
      if (d > FAR || !Number.isFinite(d)) { this.list.splice(i, 1); continue; }
      t.still = t.v < 0.3 && t.stay === undefined ? t.still + dt : 0;
      if (t.still > WAIT) this.back(t);
    }
    if (this.list.length < this.most && this.time >= this.next) {
      const t = this.call(x, z);
      if (t) { this.list.push(t); this.next = this.time + 25 + this.random() * 45; this.first = false; } else this.next = this.time + (this.first ? 0.25 : 1.5);
    }
    this.write();
  }

  // The driver walks to the other end: the coaches stay on the rails they are on
  back(t) {
    const long = t.n * (COACH.l + COACH.gap); [t.route, t.s] = t.route.turned(t.s, long);
    t.still = t.v = 0; t.look = 0; t.call = t.stay = t.served = undefined;
  }

  // Where its front stands when it stops at the next platform, or nothing: none ahead, or it couldn't stop in time any more
  nextStop(t, long) {
    if (!this.stops.length) return undefined;
    const p = this.p ||= [], from = Math.max(t.served === undefined ? 0 : t.served - long / 2 + NEXT, t.s - long / 2 + (t.v * t.v) / (1.9 * BRAKE) + 1);
    for (let s = Math.ceil(from / STEP) * STEP; s < Math.min(t.route.length, t.s + LOOK - 60) - long / 2; s += STEP) {
      t.route.at(s, p);
      for (const o of this.stops) if (Math.abs(o.x - p[0]) < 3 && Math.abs(o.z - p[2]) < 3 && Math.hypot(o.x - p[0], o.z - p[2]) < 2.7 && !(Math.abs(o.y - p[1]) > 4) && this.beside(t.route, s, o)) return s + long / 2;
    }
    return undefined;
  }

  // On this very track, not on the one next to it
  beside(route, s, o) {
    const a = route.at(s - 2, []), b = route.at(s + 2, []), l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
    return Math.abs(((o.x - a[0]) * (b[2] - a[2]) - (o.z - a[2]) * (b[0] - a[0])) / l) < 1.2;
  }

  /** For the level crossings: where each train is on its way, and how long */
  under() { return this.list.map((t) => ({ route: t.route, s: t.s, v: t.v, back: t.n * (COACH.l + COACH.gap) })); }

  // Metres to a coach of another train on the track ahead, half of it if that one comes this way
  clear(t) {
    let best = Infinity; const p = this.p ||= [];
    for (const o of this.list) if (o !== t) {
      const q = o.route.at(o.s, []); if (Math.hypot(q[0] - t.route.at(t.s, p)[0], q[2] - p[2]) > LOOK + 100) continue;
      const cars = []; for (let i = 0; i < o.n; i++) { const m = o.s - (i + 0.5) * (COACH.l + COACH.gap), a = o.route.at(m + 10, []), b = o.route.at(m - 10, []), l = Math.hypot(a[0] - b[0], a[2] - b[2]) || 1; cars.push([(a[0] + b[0]) / 2, (a[2] + b[2]) / 2, (a[0] - b[0]) / l, (a[2] - b[2]) / l, a[1]]); }
      for (let s = t.s + 2; s < Math.min(t.route.length, t.s + LOOK) && s < best; s += 5) {
        t.route.at(s, p);
        const c = cars.find(([x, z, dx, dz, y]) => Math.abs(p[1] - y) < 4 && Math.abs((p[0] - x) * dx + (p[2] - z) * dz) < COACH.l / 2 + 3 && Math.abs((p[0] - x) * dz - (p[2] - z) * dx) < SAME); if (!c) continue;
        const f = t.route.at(s + 4, []); best = Math.min(best, o.v > 0.3 && (f[0] - p[0]) * c[2] + (f[2] - p[2]) * c[3] < 0 ? (s - t.s) / 2 : s - t.s); break;
      }
    }
    return best;
  }

  write() {
    const a = this.a ||= [], b = this.b ||= [];
    this.n = 0;
    for (const t of this.list) for (let i = 0; i < t.n; i++) {
      const mid = t.s - (i + 0.5) * (COACH.l + COACH.gap), k = this.n++, last = i === t.n - 1 && i > 0;
      t.route.at(mid + COACH.bogie, a); t.route.at(mid - COACH.bogie, b);
      const f = last ? -1 : 1, dx = (a[0] - b[0]) * f, dy = (a[1] - b[1]) * f, dz = (a[2] - b[2]) * f, yaw = Math.atan2(dz, dx), pitch = Math.atan2(dy, Math.hypot(dx, dz)), l = Math.hypot(a[0] - b[0], a[2] - b[2]) || 1;
      const s = Math.sin(-yaw / 2), c = Math.cos(yaw / 2), h = Math.sin(pitch / 2), g = Math.cos(pitch / 2);
      this.pos[k * 3] = (a[0] + b[0]) / 2; this.pos[k * 3 + 1] = (a[1] + b[1]) / 2; this.pos[k * 3 + 2] = (a[2] + b[2]) / 2;
      this.dir[k * 4] = s * h; this.dir[k * 4 + 1] = s * g; this.dir[k * 4 + 2] = c * h; this.dir[k * 4 + 3] = c * g;
      this.speed[k * 3] = (t.v * (a[0] - b[0])) / l; this.speed[k * 3 + 1] = 0; this.speed[k * 3 + 2] = (t.v * (a[2] - b[2])) / l;
      this.cab[k] = i === 0 ? 1 : last ? 2 : 0; this.tint[k] = t.tint;
    }
  }

  /** Which coach a ball at (x, y, z) touches, or -1 */
  hit(x, y, z, r) {
    for (let i = 0; i < this.n; i++) {
      const dx = x - this.pos[i * 3], dy = y - this.pos[i * 3 + 1], dz = z - this.pos[i * 3 + 2]; if (Math.abs(dx) > 13 || Math.abs(dz) > 13 || dy > 6 || dy < -3) continue;
      const [a, b, c, d] = [this.dir[i * 4], this.dir[i * 4 + 1], this.dir[i * 4 + 2], this.dir[i * 4 + 3]];
      const u = (1 - 2 * (b * b + c * c)) * dx + 2 * (a * b + c * d) * dy + 2 * (a * c - b * d) * dz, v = 2 * (a * b - c * d) * dx + (1 - 2 * (a * a + c * c)) * dy + 2 * (b * c + a * d) * dz, w = 2 * (a * c + b * d) * dx + 2 * (b * c - a * d) * dy + (1 - 2 * (a * a + b * b)) * dz;
      if (Math.hypot(Math.max(0, Math.abs(u) - COACH.l / 2), Math.max(0, v - COACH.up - COACH.top, 0.2 + COACH.up - v), Math.max(0, Math.abs(w) - COACH.w / 2)) <= r) return i;
    }
    return -1;
  }

  /** The closest coach to (x, y, z): [metres to its side, m/s, which] or null */
  near(x, y, z) {
    let best = null;
    for (let i = 0; i < this.n; i++) {
      const vx = this.speed[i * 3], vz = this.speed[i * 3 + 2], v = Math.hypot(vx, vz), dx = x - this.pos[i * 3], dz = z - this.pos[i * 3 + 2], d = Math.max(0, Math.hypot(dx, dz, y - this.pos[i * 3 + 1] - 1.5) - 3);
      if (!best || d < best[0]) best = [d, v, i];
    }
    return best;
  }
}
