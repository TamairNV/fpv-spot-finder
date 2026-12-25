// The last two minutes of flying, kept so they can be watched back. Pure.

export const REEL_S = 120, GAP = 0.02;          // seconds kept, seconds between two pictures
const N = 17;          // p3 q4 v3 | motors, battery used, cell, amps, throttle, flight time, flags

export class Reel {
  constructor(seconds = REEL_S) { this.max = Math.round(seconds / GAP); this.d = new Float32Array(this.max * N); this.clear(); }

  clear() { this.n = 0; this.from = 0; this.wait = 0; this.still = 0; this.stale = false; }

  /** The next flight starts a new film, but the old one can be watched until it does */
  cut() { if (this.n) this.stale = true; }

  /** Once a physics step or so. q: a Quad */
  add(q, dt) {
    if (!q.armed && !q.crashed && (this.stale || !this.n)) return;          // disarmed in the air: it still falls
    this.wait -= dt;
    if (this.wait > 0) return;
    const quiet = q.v[0] ** 2 + q.v[1] ** 2 + q.v[2] ** 2 < 0.04 && q.w[0] ** 2 + q.w[1] ** 2 + q.w[2] ** 2 < 0.04;
    if (this.stale || !this.n) { if (quiet || q.crashed) return; this.clear(); }          // it begins with the take-off
    if ((this.still = quiet ? this.still + GAP : 0) > 2.5) return;          // lying in the grass isn't worth film
    this.wait = Math.max(0, this.wait + GAP);
    if (this.n === this.max) { this.from = (this.from + 1) % this.max; this.n--; }
    const i = ((this.from + this.n) % this.max) * N, d = this.d;
    d.set(q.p, i); d.set(q.q, i + 3); d.set(q.v, i + 7);
    d[i + 10] = (q.n[0] + q.n[1] + q.n[2] + q.n[3]) / 4;
    d[i + 11] = q.used; d[i + 12] = q.cell; d[i + 13] = q.amps; d[i + 14] = q.cmd.climb == null ? q.cmd.throttle : d[i + 10]; d[i + 15] = q.flightT;
    d[i + 16] = (q.armed ? 1 : 0) + (q.crashed ? 2 : 0) + (q.mode === 'angle' ? 4 : 0);
    this.n++;
  }

  /** The way flown, seen from above: [[x, z], ...], a point every `gap` seconds and the last one */
  way(gap = 0.5) {
    const out = [], step = Math.max(1, Math.round(gap / GAP)), put = (k) => { const i = ((this.from + k) % this.max) * N; out.push([this.d[i], this.d[i + 2]]); };
    for (let k = 0; k < this.n - 1; k += step) put(k);
    if (this.n) put(this.n - 1);
    return out;
  }

  /** seconds of film */
  get length() { return Math.max(0, this.n - 1) * GAP; }

  /** Puts the moment t in q: p, q, v, n and what the goggles show */
  at(t, q) {
    const f = Math.min(this.n - 1, Math.max(0, t / GAP)), a = Math.min(this.n - 1, Math.floor(f)), b = Math.min(this.n - 1, a + 1), k = f - a, d = this.d;
    const i = ((this.from + a) % this.max) * N, j = ((this.from + b) % this.max) * N, mix = (o) => d[i + o] + (d[j + o] - d[i + o]) * k;
    for (let o = 0; o < 3; o++) { q.p[o] = mix(o); q.v[o] = mix(7 + o); }
    const s = d[i + 3] * d[j + 3] + d[i + 4] * d[j + 4] + d[i + 5] * d[j + 5] + d[i + 6] * d[j + 6] < 0 ? -1 : 1;
    let l = 0;
    for (let o = 0; o < 4; o++) { q.q[o] = d[i + 3 + o] * (1 - k) + s * d[j + 3 + o] * k; l += q.q[o] ** 2; }
    l = Math.sqrt(l) || 1;
    for (let o = 0; o < 4; o++) q.q[o] /= l;
    q.n.fill(mix(10));
    q.used = mix(11); q.cell = mix(12); q.amps = mix(13); q.cmd.throttle = mix(14); q.flightT = mix(15);
    const g = d[i + 16]; q.armed = Boolean(g & 1); q.down = Boolean(g & 2); q.mode = g & 4 ? 'angle' : 'acro';
    return q;
  }

  /** Where it was at t; o: what to read (0 place, 7 speed) */
  spot(t, out = [0, 0, 0], o = 0) {
    const f = Math.min(this.n - 1, Math.max(0, t / GAP)), a = Math.min(this.n - 1, Math.floor(f)), b = Math.min(this.n - 1, a + 1), k = f - a, d = this.d;
    const i = ((this.from + a) % this.max) * N + o, j = ((this.from + b) % this.max) * N + o;
    for (let c = 0; c < 3; c++) out[c] = d[i + c] + (d[j + c] - d[i + c]) * k;
    return out;
  }

  /** The way it went without the shakes: the mean place within `w` seconds of t */
  smooth(t, w, out = [0, 0, 0]) {
    const p = this.pt ||= [0, 0, 0]; let sum = 0;
    out[0] = out[1] = out[2] = 0;
    for (let i = -6; i <= 6; i++) {
      const u = i / 6.5, g = (1 - u * u) ** 2;
      this.spot(t + u * w, p); sum += g;
      for (let c = 0; c < 3; c++) out[c] += p[c] * g;
    }
    for (let c = 0; c < 3; c++) out[c] /= sum;
    return out;
  }

  /** How fast it was turning about its nose and its side at t, rad/s */
  turning(t) {
    const q = (u) => { const i = ((this.from + Math.min(this.n - 1, Math.max(0, Math.round(u / GAP)))) % this.max) * N + 3; return this.d.subarray(i, i + 4); };
    const a = q(t - 0.06), b = q(t + 0.06), dot = Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]));
    return (2 * Math.acos(dot)) / 0.12;
  }
}
