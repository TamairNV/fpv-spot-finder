// The spot's own collision world with the country around it: the same questions (world.js), answered from whichever
// squares are near. Ground outside the spot is the squares' own; a 10 m collar in between leads from one to the other.
// Pure.
import { SimWorld } from './world.js';
import { heightOn } from './atlas.js';
import { quayFloor } from '../quayfloor.js';

export const COLLAR = 10;

export class WideWorld {
  /** base: SimWorld of the spot; edge: metres from the middle to where the spot's drawn ground ends; drop: y of the sea in the sim's axes */
  constructor(base, { edge, drop, keyAt }) {
    this.base = base;
    this.half = base.half;
    this.edge = edge;
    this.drop = drop;
    this.keyAt = keyAt;
    this.squares = new Map();
    this.pool = base.pool;
    this.count = 0;
    this.inner = base.earthAt || base.groundAt;
    this.quay = base.quay || (() => -Infinity);
    this.groundAt = (x, z) => Math.max(this.height(x, z), this.paved(x, z));
    this.waterAt = (x, z) => this.water(x, z);
    base.groundAt = this.groundAt;
    base.earthAt = (x, z) => this.height(x, z);
    this.waterIn = base.waterAt;
    base.waterAt = this.waterAt;
  }

  add(key, { x, z, g, gn, size, hit, level, quay }) {
    const w = Object.assign(Object.create(SimWorld.prototype), hit, { pool: this.pool, count: 0, pt: [0, 0, 0], groundAt: () => -1e9, waterAt: () => NaN });
    this.squares.set(key, { x, z, g, gn, size, w, level, paved: quay && quayFloor(quay) });
  }

  /** More things to hit, in the spot's own axes but for the height: [x0, y0, z0, x1, y1, z1, ...], y above the sea */
  extra(key, boxes) {
    if (!boxes.length) { this.squares.delete(key); return; }
    const none = new Float32Array(0), w = new SimWorld({ half: this.edge + 4, groundAt: () => -1e9, tris: none, boxes: Float32Array.from(boxes), trees: [], bushes: none, wires: none });
    w.pool = this.pool;
    this.squares.set(key, { x: 0, z: 0, w });
  }

  remove(key) { this.squares.delete(key); }

  known(x, z) { return Math.max(Math.abs(x), Math.abs(z)) <= this.edge || this.squares.has(this.keyAt(x, z)); }

  outer(x, z) {
    const s = this.squares.get(this.keyAt(x, z));
    return s ? heightOn(s.g, s.gn, s.size, x - s.x, z - s.z) + this.drop : null;
  }

  /** A quay's paving, -Infinity where there's none */
  paved(x, z) {
    if (Math.max(Math.abs(x), Math.abs(z)) <= this.edge) return this.quay(x, z);
    const s = this.squares.get(this.keyAt(x, z));
    return s?.paved ? s.paved(x - s.x, z - s.z) + this.drop : -Infinity;
  }

  height(x, z) {
    const e = this.edge, over = Math.max(Math.abs(x), Math.abs(z)) - e;
    if (over <= 0) return this.inner(x, z);
    const near = this.inner(Math.min(e, Math.max(-e, x)), Math.min(e, Math.max(-e, z))), out = this.outer(x, z);
    if (out == null) return near;
    return over >= COLLAR ? out : near + ((out - near) * over) / COLLAR;
  }

  water(x, z) {
    if (Math.max(Math.abs(x), Math.abs(z)) <= this.edge) return this.waterIn(x, z);
    const s = this.squares.get(this.keyAt(x, z));
    if (!s?.level) return NaN;
    const { n, wl } = s.level, r = s.size / n, j = Math.min(n - 1, Math.floor((x - s.x + s.size / 2) / r)), i = Math.min(n - 1, Math.floor((z - s.z + s.size / 2) / r));
    return i < 0 || j < 0 ? NaN : wl[i * n + j] + this.drop;
  }

  *around(x, z, m = 0) { for (const s of this.squares.values()) if (Math.abs(x - s.x) < s.w.half + m && Math.abs(z - s.z) < s.w.half + m) yield s; }

  touch(x, y, z, r) {
    const b = this.base;
    let n = b.touch(x, y, z, r);          // the ground anywhere, and the spot's own things (its edge cells are kept to its edge)
    for (const s of this.around(x, z)) {
      // each world fills the pool from the start: let this one carry on where the last stopped
      const w = s.w, pool = this.pool;
      w.pool = this.spare ||= Array.from({ length: 24 }, () => ({ nx: 0, ny: 1, nz: 0, depth: 0, kind: '' }));
      const c = w.touch(x - s.x, y - this.drop, z - s.z, r);
      for (let q = 0; q < c && n < pool.length; q++) Object.assign(pool[n++], w.pool[q]);
    }
    return (this.count = b.count = n);
  }

  foliage(x, y, z) {
    let f = this.base.foliage(x, y, z);
    for (const s of this.around(x, z)) f = Math.max(f, s.w.foliage(x - s.x, y - this.drop, z - s.z));
    return f;
  }

  sweep(ax, ay, az, bx, by, bz) {
    let best = this.base.sweep(ax, ay, az, bx, by, bz);
    for (const s of this.around(bx, bz)) {
      const h = s.w.sweep(ax - s.x, ay - this.drop, az - s.z, bx - s.x, by - this.drop, bz - s.z);
      if (h && (!best || h.t < best.t)) best = h;
    }
    return best;
  }
}
