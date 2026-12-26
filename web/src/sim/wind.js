// Wind over the spot: the forecast's average and gusts, slower near the ground and behind buildings and trees, and
// rougher there too. Pure. Metres per second; from: degrees the wind blows from.
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const MPH = 0.44704;
const LOOK = [4, 9, 16, 28, 45, 70];

export class Wind {
  // groundAt(x, z), topAt(x, z): heights of the ground and of whatever stands on it
  constructor({ mean, gust = mean * 1.4, from = 240, groundAt, topAt, seed = 5 }) {
    this.mean = mean;
    this.sd = clamp((gust - mean) / 2.5, mean * 0.08, mean * 0.5);
    const a = (from * Math.PI) / 180; this.from = from;
    this.dir = [-Math.sin(a), Math.cos(a)];          // blows towards; x east, z south
    this.groundAt = groundAt;
    this.topAt = topAt;
    this.s = seed >>> 0 || 1;
    this.v = [0, 0, 0];
    this.calm();
  }

  calm() { this.g = [0, 0, 0]; this.slow = 0; this.open = 1; }

  gauss() {
    let t = 0;
    for (let i = 0; i < 3; i++) { this.s = (Math.imul(this.s, 1664525) + 1013904223) >>> 0; t += this.s / 4294967296; }
    return (t - 1.5) * 2;
  }

  // 1 in the open, down to about 0.2 tucked in behind something tall
  shelter(x, y, z) {
    let best = 0;
    for (const d of LOOK) {
      const above = this.topAt(x - this.dir[0] * d, z - this.dir[1] * d) - y;
      if (above > 0) best = Math.max(best, clamp((above / d) * 2.6, 0, 1));
    }
    return 1 - 0.8 * best;
  }

  // Wind at the quad. speed: how fast it flies through the gusts, which is how fast they come at it
  step(p, speed, dt) {
    const [x, y, z] = p, h = Math.max(0.3, y - this.groundAt(x, z));
    this.open += (this.shelter(x, y, z) - this.open) * Math.min(1, dt / 0.15);
    const mean = this.mean * clamp(Math.log(h / 0.1 + 1) / Math.log(101), 0.1, 1.35) * this.open;
    const size = clamp(h * 1.5, 4, 40), k = Math.min(1, ((speed + mean + 1) / size) * dt), kick = Math.sqrt(2 * k);
    const sd = this.sd * clamp(h / 6, 0.35, 1) * (0.75 + 0.6 * (1 - this.open));
    for (let i = 0; i < 3; i++) this.g[i] += -this.g[i] * k + this.gauss() * kick * sd * (i === 1 ? 0.5 : i === 2 ? 0.8 : 0.9);
    const ks = Math.min(1, dt / 5);                  // the slow swell of gusts and lulls
    this.slow += -this.slow * ks + this.gauss() * Math.sqrt(2 * ks) * this.sd * 0.7;
    const along = Math.max(0, mean + this.slow * this.open) + this.g[0];
    this.v[0] = this.dir[0] * along - this.dir[1] * this.g[2];
    this.v[1] = this.g[1];
    this.v[2] = this.dir[1] * along + this.dir[0] * this.g[2];
    return this.v;
  }
}
