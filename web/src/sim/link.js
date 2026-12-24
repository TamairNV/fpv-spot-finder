// The video link, one field at a time: how strong the carrier is on each scan line and what the receiver makes of
// it. The average comes from the same link estimate as the Signal planner (signal.js); on top of that, reflections
// make the strength ripple over a few centimetres of flight, so a moving quad flickers in bands, as real analog does.
// Above about 10 dB carrier-to-noise FM video is clean but for grain; below it, clicks, slipping sync and lost colour.
// Pure: analog.js draws what this decides.
import { ownTop, spanTop } from '../spans.js';
import { linkMargin, fresnelV, knifeEdgeDb, foliageDb, walkPath, ANTENNAS } from './../signal.js';
import { HARD } from './../previewcls.js';

export const LINES = 480;             // visible lines
export const TOTAL_LINES = 525;       // with the blanking in between, seen when the picture rolls
export const THRESHOLD_DB = 10;       // signal.js margin 0 = the picture breaking up = FM threshold
const WAVE = 299.792458 / 5800;
const K = (2 * Math.PI) / WAVE;
const FIELD_S = 1 / 60;
const PATHS = 8;
const TREE_EASE = 0.6;                // s
const CROWN_FILL = 0.65;              // how much of a crown's outline is leaf: the rest is gaps
const STEP = 4;                       // fading is worked out every 4 lines and joined up
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lin = (db) => 10 ** (db / 10);

// The VTX antenna stands up from the quad: strong all round, weak straight up and down its own axis
export function quadAntennaDb(up, dir) {
  const c = up[0] * dir[0] + up[1] * dir[1] + up[2] * dir[2];
  return 10 * Math.log10(Math.max(0.07, 1 - c * c));
}

const TREE = 4;
const SMALL_M2 = 16;                  // a hard thing up to this size is something radio gets round, not a wall
const small = new WeakMap();

// Per cell, for small hard things (posts, bins, stumps, thickets the laser couldn't see into): half their width in
// metres, or -1 among trees, where they are undergrowth. 0 = not one of them. Worked out once per spot.
export function smallThings(grid) {
  if (grid.small) return grid.small;
  let out = small.get(grid);
  if (out) return out;
  const w = grid.w ?? grid.n, { cls, h, res } = grid;
  out = new Float32Array(cls.length);
  small.set(grid, out);
  if (!w) return out;
  const seen = new Uint8Array(cls.length), most = SMALL_M2 / (res * res), reach = Math.ceil(4 / res);
  const solid = (k) => cls[k] !== TREE && h[k] >= 0.75;
  for (let k0 = 0; k0 < cls.length; k0++) {
    if (cls[k0] !== HARD || seen[k0] || !solid(k0)) continue;
    const got = [k0];
    let wall = false;
    seen[k0] = 1;
    for (let q = 0; q < got.length; q++) {
      const i = Math.floor(got[q] / w), j = got[q] % w;
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
        const a = i + di, b = j + dj, k = a * w + b;
        if (a < 0 || b < 0 || a >= w || b >= w || seen[k] || !solid(k)) continue;
        if (cls[k] !== HARD) { wall = true; continue; }        // leaning on a building: part of it
        seen[k] = 1; got.push(k);
      }
    }
    if (wall || got.length > most) continue;
    const i0 = Math.floor(k0 / w), j0 = k0 % w;
    let trees = 0, all = 0;
    for (let i = Math.max(0, i0 - reach); i <= Math.min(w - 1, i0 + reach); i++) {
      for (let j = Math.max(0, j0 - reach); j <= Math.min(w - 1, j0 + reach); j++) { all++; if (cls[i * w + j] === TREE) trees++; }
    }
    const v = trees > all * 0.35 ? -1 : (Math.sqrt(got.length) * res) / 2;
    for (const k of got) out[k] = v;
  }
  return out;
}

// What the straight line from pilot to quad runs into: dB lost over (or round) the worst solid edge, and dB lost in
// leaves. A crown is thin at its edges and thick in the middle, so flying behind one fades rather than switches.
export function wayLoss(grid, from, at, far) {
  if (!grid?.g) return { solid: 0, trees: 0 };
  const half = grid.n * grid.res / 2;
  const dy = at.y - from.y, dist = Math.hypot(at.x - from.x, dy, at.z - from.z);
  let worst = -Infinity, leaves = 0;
  // Translate the full ray so distances along it still refer to the pilot.
  function cross(part, start, x, z) {
    const { g, cls, cb } = part, things = smallThings(part);
    walkPath(part, start, x, z, (k, u, span = part.res / Math.max(dist, part.res)) => {
      if (part !== grid && Math.max(Math.abs(from.x + (at.x - from.x) * u), Math.abs(from.z + (at.z - from.z) * u)) < half) return;
      const y = start.y + dy * u, ground = g[k];
      const top = ownTop(part, k, y), hk = top - ground;       // under a bridge is open air
      const leafy = hk > 0 && (cls[k] === TREE || things[k] < 0);
      let v = fresnelV((leafy ? ground : top) - y, u * dist, (1 - u) * dist);
      // round the side of a small thing, if that's the shorter way
      if (things[k] > 0 && ground < y) v = Math.min(v, fresnelV(things[k], u * dist, (1 - u) * dist));
      const bridge = spanTop(part, k, y);
      if (bridge > ground) v = Math.max(v, fresnelV(bridge - y, u * dist, (1 - u) * dist));       // solid, whatever else grows there
      if (v > worst) worst = v;
      if (leafy && top > y) {
        const base = cls[k] === TREE && cb ? ground + cb[k] : -Infinity;
        leaves += span * dist * clamp(Math.min(top - y, y - base) / 1.2, 0, 1);
      }
    }, true);
  }
  cross(grid, from, at.x, at.z);
  if (far && Math.max(Math.abs(at.x), Math.abs(at.z), Math.abs(from.x), Math.abs(from.z)) >= half) {
    for (const p of far) cross(p, { x: from.x - p.x, y: from.y - p.drop, z: from.z - p.z }, at.x - p.x, at.z - p.z);
  }
  return { solid: knifeEdgeDb(worst), trees: foliageDb(leaves * CROWN_FILL) };
}

// Average margin (dB), and how much of the loss is solid things and how much is trees
export function meanLink(settings, pilot, quad, grid) {
  const at = { x: quad.p[0], y: quad.p[1], z: quad.p[2] };
  const open = linkMargin(settings, pilot, at, []).margin, { solid, trees } = grid?.loss ? grid.loss(pilot, at) : wayLoss(grid, pilot, at);
  const d = [pilot.x - at.x, pilot.y - at.y, pilot.z - at.z], l = Math.hypot(...d) || 1;
  return { margin: open - solid - trees + quadAntennaDb(quad.up, d.map((v) => v / l)), blocked: solid, trees, dir: d.map((v) => v / l), dist: l };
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
    this.blocked = this.trees = 0;
    this.slip = this.drift = this.phase = this.streak = 0;
    this.roll = this.rollV = 0;
    this.badV = this.goodV = 0;
    this.colour = 1;
    this.colourOn = true;
    this.quality = 1;
    this.t = 0;
  }

  // A new flight, or goggles back on: nothing left over from where the quad was
  forget() { this.margin = null; this.blocked = this.trees = 0; }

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
    const trees = mean.trees || 0, clear = (this.margin ?? 0) + this.trees;
    // a wall cuts the picture at once; leaves let it slip away (many small gaps, not one edge)
    this.trees += (trees - this.trees) * (this.margin == null ? 1 : Math.min(1, dt / TREE_EASE));
    this.margin = clear + (mean.margin + trees - clear) * ease - this.trees;
    this.blocked += (mean.blocked - this.blocked) * ease;
    const cnr = this.margin + THRESHOLD_DB;

    // Rician fading: a direct path plus reflections. In the clear the direct one wins; behind a building there's
    // little but reflections and the picture chops. Trees dim the direct one more than they scatter it.
    const kf = lin(clamp(12 - this.blocked * 0.75 - this.trees * 0.3, -6, 12));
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
