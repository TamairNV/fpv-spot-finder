// The video link, one field at a time: how strong the carrier is on each scan line and what the receiver makes of
// it. The average comes from the same link estimate as the Signal planner (signal.js); on top of that, reflections
// make the strength ripple over a few centimetres of flight, so a moving quad flickers in bands, as real analog does.
// Above about 10 dB carrier-to-noise FM video is clean but for grain; below it, clicks, slipping sync and lost colour.
// Pure: analog.js draws what this decides.
import { linkMargin, pathSamples, ANTENNAS } from './../signal.js';

export const LINES = 480;             // visible lines
export const TOTAL_LINES = 525;       // with the blanking in between, seen when the picture rolls
export const THRESHOLD_DB = 10;       // signal.js margin 0 = the picture breaking up = FM threshold
const WAVE = 299.792458 / 5800;
const K = (2 * Math.PI) / WAVE;
const FIELD_S = 1 / 60;
const PATHS = 8;
const STEP = 4;                       // fading is worked out every 4 lines and joined up
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lin = (db) => 10 ** (db / 10);

// The VTX antenna stands up from the quad: strong all round, weak straight up and down its own axis
export function quadAntennaDb(up, dir) {
  const c = up[0] * dir[0] + up[1] * dir[1] + up[2] * dir[2];
  return 10 * Math.log10(Math.max(0.07, 1 - c * c));
}

// Average margin (dB) and how much of the loss is things in the way
export function meanLink(settings, pilot, quad, grid) {
  const at = { x: quad.p[0], y: quad.p[1], z: quad.p[2] };
  const open = linkMargin(settings, pilot, at, []).margin;
  const got = linkMargin(settings, pilot, at, pathSamples(grid, pilot, at.x, at.z)).margin;
  const d = [pilot.x - at.x, pilot.y - at.y, pilot.z - at.z], l = Math.hypot(...d) || 1;
  return { margin: got + quadAntennaDb(quad.up, d.map((v) => v / l)), blocked: Math.max(0, open - got), dir: d.map((v) => v / l), dist: l };
}

export class VideoLink {
  constructor(seed = 7) {
    this.s = seed >>> 0 || 1;
    // [rho (linear CNR), sideways slip in samples, chroma phase error, brightness error] per line
    this.lines = new Float32Array(LINES * 4);
    this.rx = [0, 1].map(() => Array.from({ length: PATHS }, () => {
      const z = this.rand() * 2 - 1, a = this.rand() * 6.283, r = Math.sqrt(1 - z * z);
      return { k: [r * Math.cos(a) * K, z * 0.35 * K, r * Math.sin(a) * K], ph: this.rand() * 6.283, w: (this.rand() - 0.5) * 3 };
    }));
    this.margin = null;
    this.blocked = 0;
    this.slip = this.drift = this.phase = this.streak = 0;
    this.roll = this.rollV = 0;
    this.badV = this.goodV = 0;
    this.colour = 1;
    this.colourOn = true;
    this.quality = 1;
    this.t = 0;
  }

  rand() {
    let x = this.s;
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    this.s = x >>> 0;
    return this.s / 4294967296;
  }

  gauss() { return (this.rand() + this.rand() + this.rand() - 1.5) * 2; }

  // mean: meanLink(); quad: { p, v }; dt since the last field
  field(mean, quad, { antenna = 'pagoda', dt = FIELD_S } = {}) {
    this.t += dt;
    const ease = this.margin == null ? 1 : Math.min(1, dt / 0.05);
    this.margin = (this.margin ?? 0) + (mean.margin - (this.margin ?? 0)) * ease;
    this.blocked += (mean.blocked - this.blocked) * ease;
    const cnr = this.margin + THRESHOLD_DB;

    // Rician fading: a direct path plus reflections. In the clear the direct one wins; behind a building there's
    // little but reflections and the picture chops.
    const kf = lin(clamp(12 - this.blocked * 0.75, -6, 12));
    const direct = Math.sqrt(kf / (kf + 1)), scatter = Math.sqrt(1 / (kf + 1) / PATHS);
    const two = (ANTENNAS[antenna]?.parts.length || 1) > 1;      // two receivers: the better one each moment
    const { p, v } = quad, los = mean.dir;
    const amp = new Float32Array(LINES / STEP + 1);
    for (let r = 0; r < (two ? 2 : 1); r++) {
      const base = [], rate = [];
      for (const s of this.rx[r]) {
        const kx = s.k[0] - los[0] * K, ky = s.k[1] - los[1] * K, kz = s.k[2] - los[2] * K;
        // the direct wave's phase is the distance itself, not a flat wave across the map
        base.push((s.k[0] * p[0] + s.k[1] * p[1] + s.k[2] * p[2] + K * (mean.dist || 0) + s.ph + s.w * this.t) % 6.283185307179586);
        rate.push(kx * v[0] + ky * v[1] + kz * v[2]);
      }
      for (let q = 0; q < amp.length; q++) {
        const t = ((q * STEP) / LINES) * FIELD_S;
        let re = direct, im = 0;
        for (let i = 0; i < PATHS; i++) {
          const a = base[i] + rate[i] * t;
          re += scatter * Math.cos(a); im += scatter * Math.sin(a);
        }
        amp[q] = Math.max(amp[q], re * re + im * im);
      }
    }

    const L = this.lines, mean0 = lin(cnr);
    let sum = 0, vs = 0;
    for (let i = 0; i < LINES; i++) {
      const q = Math.floor(i / STEP), f = i / STEP - q;
      const rho = clamp(mean0 * (amp[q] * (1 - f) + amp[q + 1] * f), 0.01, 1e5);
      const noise = Math.min(0.42, 0.4 / Math.sqrt(rho));
      // horizontal sync: each line's pulse is timed off its own noisy edge, or missed; a flywheel evens it out
      const missed = this.rand() < 0.85 * Math.exp(-0.55 * rho);
      const seen = missed ? (this.rand() - 0.5) * 150 : this.gauss() * noise * 2.2;
      const e = seen - this.slip;
      this.drift = clamp(this.drift * 0.985 + e * 0.004, -2.5, 2.5);
      this.slip = clamp(this.slip + e * 0.2 + this.drift, -140, 140);
      this.phase += (this.gauss() * noise * 1.5 - this.phase) * 0.12;
      // black level is measured on the same noisy porch, so weak lines come out lighter or darker
      this.streak += (this.gauss() * noise * 0.55 - this.streak) * 0.45;
      L[i * 4] = rho; L[i * 4 + 1] = this.slip; L[i * 4 + 2] = this.phase; L[i * 4 + 3] = this.streak;
      const s = 1 - Math.exp(-rho);
      sum += s;
      if (i < 24) vs += s / 24;
    }
    this.quality = sum / LINES;

    // vertical sync: a few bad fields are ridden out, then the picture rolls until it catches again
    const good = this.rand() < clamp((vs - 0.62) / 0.26, 0, 1);
    this.badV = good ? 0 : this.badV + 1;
    this.goodV = good ? this.goodV + 1 : 0;
    if (this.badV > 4 && !this.rollV) this.rollV = (this.rand() < 0.5 ? -1 : 1) * (500 + this.rand() * 2400);
    if (this.rollV) {
      this.roll = (((this.roll + this.rollV * dt) % TOTAL_LINES) + TOTAL_LINES) % TOTAL_LINES;
      if (this.goodV > 2) this.roll = this.rollV = 0;
    }

    // colour needs the burst to lock; it drops to black and white first and comes back a moment later
    if (this.colourOn && this.quality < 0.86) this.colourOn = false;
    else if (!this.colourOn && this.quality > 0.94) this.colourOn = true;
    this.colour = clamp(this.colour + (this.colourOn ? dt / 0.12 : -dt / 0.05), 0, 1);
    return this;
  }
}
