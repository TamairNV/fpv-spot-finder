// Gulls and crows: they stand about in the open, take off when you come close, circle and come down somewhere else. Made up, all of it; they
// always get out of the way and you can't hit one. Pure; birdmesh.js draws them.
const FAR = 270, SHY = 26, WARY = 13;                       // metres: a flock you've left behind; standing birds take off; flying ones swerve
const ABOUT = [18, 40], REST = [20, 70];                    // seconds in the air and on the ground
const TAU = Math.PI * 2;

export class Birds {
  /** world: { ground(x, z) -> height or NaN, wet(x, z), free(x, y, z, r) -> nothing there } */
  constructor({ world, flocks = 3, each = 9, seed = 11 }) {
    this.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    this.world = world; this.most = flocks; this.each = each; this.max = flocks * each; this.flocks = []; this.time = 0; this.wait = 0; this.turn = 0;
  }

  between([a, b]) { return a + this.random() * (b - a); }

  /** Somewhere open and level to stand within reach of (x, z), or null */
  place(x, z, from, to) {
    const { world: w } = this;
    for (let i = 0; i < 6; i++) {
      const a = this.random() * TAU, d = from + this.random() * (to - from), u = x + Math.cos(a) * d, v = z + Math.sin(a) * d, y = w.ground(u, v);
      if (!Number.isFinite(y) || w.wet(u, v)) continue;
      let ok = true;
      for (let k = 0; k < 6 && ok; k++) { const p = u + Math.cos(k * 1.05) * 6, q = v + Math.sin(k * 1.05) * 6, h = w.ground(p, q); ok = Math.abs(h - y) < 1 && !w.wet(p, q) && w.free(p, h + 2.2, q, 1.8); }
      if (ok && w.free(u, y + 2.2, v, 1.8)) return [u, y, v];
    }
    return null;
  }

  settle(x, z, first) {
    const at = this.place(x, z, first ? 35 : 90, first ? 150 : 210); if (!at) return null;
    let water = false; for (let k = 0; k < 16 && !water; k++) { const d = k % 2 ? 90 : 190; water = this.world.wet(at[0] + Math.cos(k * 0.79) * d, at[2] + Math.sin(k * 0.79) * d); }
    const gull = water || this.random() < 0.35, n = 4 + Math.floor(this.random() * (this.each - 3)), up = this.random() < 0.4;
    const f = { at, gull, up, till: this.time + this.between(up ? ABOUT : REST) * this.random(), spin: this.random() < 0.5 ? 1 : -1, h: 20, birds: [] };
    for (let i = 0; i < n; i++) {
      const b = { a: this.random() * TAU, r: 9 + this.random() * 13, dh: this.random() * 9 - 3, pace: 0.85 + this.random() * 0.3, flap: this.random() * TAU, late: this.random() * 1.3, sit: !up, spot: this.stand(at), p: [0, 0, 0], v: [0, 0, 0], yaw: this.random() * TAU, bank: 0, pitch: 0, wing: 0, fold: up ? 0 : 1 };
      if (up) { b.p = [at[0] + Math.cos(b.a) * b.r, at[1] + f.h + b.dh, at[2] + Math.sin(b.a) * b.r]; b.v = [-Math.sin(b.a) * 8 * f.spin, 0, Math.cos(b.a) * 8 * f.spin]; } else b.p = [...b.spot];
      f.birds.push(b);
    }
    return f;
  }

  stand(at) {
    for (let i = 0; i < 5; i++) { const a = this.random() * TAU, d = Math.sqrt(this.random()) * 5.5, x = at[0] + Math.cos(a) * d, z = at[2] + Math.sin(a) * d, y = this.world.ground(x, z); if (Number.isFinite(y) && !this.world.wet(x, z) && this.world.free(x, y + 0.7, z, 0.5)) return [x, y, z]; }
    return [...at];
  }

  step(dt, eye) {
    dt = Math.min(dt, 0.05); this.time += dt; if (!dt) return;
    const [ex, ey, ez] = eye, { world: w } = this;
    this.flocks = this.flocks.filter((f) => Math.hypot(f.at[0] - ex, f.at[2] - ez) < FAR);
    if (this.flocks.length < this.most && this.time >= this.wait) { const f = this.settle(ex, ez, this.time < 4); if (f) this.flocks.push(f); this.wait = this.time + (this.time < 4 ? 0.2 : 2); }
    let n = 0; this.turn++;
    for (const f of this.flocks) {
      if (!f.up && f.birds.some((b) => b.sit && Math.hypot(b.p[0] - ex, b.p[1] - ey, b.p[2] - ez) < SHY)) { f.up = true; f.till = this.time + this.between(ABOUT); f.birds.forEach((b) => { b.late = Math.hypot(b.p[0] - ex, b.p[2] - ez) * 0.03 + this.random() * 0.5; }); }
      else if (this.time > f.till) {
        if (!f.up) { f.up = true; f.till = this.time + this.between(ABOUT); f.birds.forEach((b) => { b.late = this.random() * 2.5; }); }
        else { const at = this.place(f.at[0], f.at[2], 20, 80); f.till = this.time + (at && Math.hypot(at[0] - ex, at[2] - ez) > SHY * 1.6 ? this.between(REST) : 5); if (at && f.till > this.time + 6) { f.at = at; f.up = false; f.birds.forEach((b) => { b.spot = this.stand(at); b.late = this.random() * 5; }); } }
      }
      for (const b of f.birds) { this.fly(f, b, dt, ex, ey, ez, (n++ + this.turn) % 12 === 0); }
    }
  }

  fly(f, b, dt, ex, ey, ez, look) {
    b.late -= dt;
    if (b.sit && (!f.up || b.late > 0)) { b.fold = Math.min(1, b.fold + dt * 3); b.wing = 0; b.bank = b.pitch = 0; return; }
    if (b.sit) { b.sit = false; const a = Math.atan2(b.p[2] - ez, b.p[0] - ex) + this.random() - 0.5; b.v = [Math.cos(a) * 3, 3.5, Math.sin(a) * 3]; }
    b.fold = Math.max(0, b.fold - dt * 5);
    const { p, v } = b, down = !f.up && b.late <= 0, w = this.world, cruise = (f.gull ? 9.5 : 8.5) * b.pace;
    let tx, ty, tz, home = Infinity;
    if (down) { [tx, ty, tz] = b.spot; home = Math.hypot(tx - p[0], tz - p[2]); ty += Math.min(14, Math.max(0, home - 1.2) * 0.45); } else {
      b.a += (dt * cruise * f.spin) / b.r; tx = f.at[0] + Math.cos(b.a) * b.r; tz = f.at[2] + Math.sin(b.a) * b.r; ty = f.at[1] + f.h + b.dh + Math.sin(this.time * 0.4 + b.flap) * 2;
    }
    if (look) { const g = w.ground(p[0], p[2]); b.low = Number.isFinite(g) ? g : p[1] - 9; b.shut = !w.free(p[0] + v[0] * 0.5, p[1] + 0.3, p[2] + v[2] * 0.5, 1.2); }
    let ax = tx - p[0], ay = ty - p[1], az = tz - p[2]; const d = Math.hypot(ax, ay, az) || 1, want = down ? Math.min(cruise, 1.2 + home * 0.55 + Math.abs(ay) * 0.4) : Math.min(cruise * 1.35, cruise * 0.8 + d * 0.25);
    ax = (ax / d) * want - v[0]; ay = (ay / d) * want - v[1]; az = (az / d) * want - v[2];
    let k = Math.min(1, 9 / (Math.hypot(ax, ay, az) * 2 || 1)) * 2; ax *= k; ay *= k; az *= k;
    if (b.shut) ay += 12;
    const ox = p[0] - ex, oy = p[1] - ey, oz = p[2] - ez, o = Math.hypot(ox, oy, oz); let scared = false;
    if (o < WARY) { k = (34 * (1 - o / WARY) + 6) / (o || 1); ax += ox * k; ay += oy * k * 0.7 + 3; az += oz * k; scared = true; }
    v[0] += ax * dt; v[1] += ay * dt; v[2] += az * dt;
    const s = Math.hypot(...v), top = scared ? 17 : 13; if (s > top) for (let i = 0; i < 3; i++) v[i] *= top / s;
    for (let i = 0; i < 3; i++) p[i] += v[i] * dt;
    if (b.low !== undefined && p[1] < b.low + (down ? Math.min(1.5, home * 0.12) : 1.5)) { v[1] = Math.max(2, v[1]); p[1] = Math.max(p[1], Math.min(b.low, p[1] + 4 * dt)); }
    if (down && home < 0.5 && p[1] < b.spot[1] + 0.6) { b.sit = true; p[0] = b.spot[0]; p[1] = b.spot[1]; p[2] = b.spot[2]; v[0] = v[1] = v[2] = 0; return; }
    if (down) p[1] = Math.max(p[1], b.spot[1] - 0.5 + Math.min(2, home * 0.1));
    const flat = Math.hypot(v[0], v[2]);
    if (flat > 0.5) { const yaw = Math.atan2(v[2], v[0]), turn = Math.atan2(Math.sin(yaw - b.yaw), Math.cos(yaw - b.yaw)), t = Math.max(-5 * dt, Math.min(5 * dt, turn)); b.yaw += t; b.bank += (Math.max(-1, Math.min(1, (t / dt) * 0.5)) - b.bank) * Math.min(1, dt * 6); }
    b.pitch += (Math.atan2(v[1], Math.max(3, flat)) * 0.7 - b.pitch) * Math.min(1, dt * 6);
    // gulls glide between a few beats; both work hard going up
    const hard = scared || v[1] > 1.2 || down ? 1 : f.gull ? Math.max(0, Math.sin(this.time * 0.9 + b.a)) ** 0.5 : 0.8;
    b.flap += dt * TAU * (f.gull ? 2.6 : 3.6) * (0.6 + 0.6 * hard); b.wing = 0.14 + Math.sin(b.flap) * 0.62 * hard;
  }
}
