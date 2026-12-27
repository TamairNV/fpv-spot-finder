// What the video link has to get through outside the spot: a coarse map (4 m) of ground, buildings and crowns, filled in
// as the squares arrive. Inside the spot the finer map the Signal planner uses still answers. Pure.
import { wayLoss } from './link.js';

export const CELL = 4;
const TREE = 4, BLOCK = 1, BLEND = 30;

// One square's own part, made with the square (tilebuild.js). bridges stay open: you can see under most of them.
export function radioCells({ roofs, trees, size, heightAt, tanks = [] }) {
  const n = Math.round(size / CELL), half = size / 2, h = new Float32Array(n * n), cls = new Uint8Array(n * n), cb = new Float32Array(n * n);
  const at = (v) => Math.floor((v + half) / CELL), shapes = [[roofs.position || [], roofs.index], ...tanks.map((r) => [r.v, r.f])];
  for (const [P, I] of shapes) for (let q = 0, count = I ? I.length : P.length / 3; q + 2 < count; q += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => (I ? I[q + k] : q + k) * 3), x = [P[a], P[b], P[c]], z = [P[a + 2], P[b + 2], P[c + 2]];
    const y = (P[a + 1] + P[b + 1] + P[c + 1]) / 3, D = (z[1] - z[2]) * (x[0] - x[2]) + (x[2] - x[1]) * (z[0] - z[2]);
    const put = (X, Z) => { const i = at(Z), j = at(X); if (i < 0 || j < 0 || i >= n || j >= n) return; const k = i * n + j, v = y - heightAt(X, Z); if (v > 0.75 && v > h[k]) { h[k] = v; cls[k] = BLOCK; } };
    put((x[0] + x[1] + x[2]) / 3, (z[0] + z[1] + z[2]) / 3);
    if (Math.abs(D) < 1e-6) continue;
    for (let i = at(Math.min(...z)); i <= at(Math.max(...z)); i++) for (let j = at(Math.min(...x)); j <= at(Math.max(...x)); j++) {
      const X = (j + 0.5) * CELL - half, Z = (i + 0.5) * CELL - half, u = ((z[1] - z[2]) * (X - x[2]) + (x[2] - x[1]) * (Z - z[2])) / D, v = ((z[2] - z[0]) * (X - x[2]) + (x[0] - x[2]) * (Z - z[2])) / D;
      if (u >= 0 && v >= 0 && u + v <= 1) put(X, Z);
    }
  }
  for (let q = 0; q < trees.length; q += 7) {
    const [x, , z, t, r, c] = trees.subarray ? trees.subarray(q, q + 7) : trees.slice(q, q + 7);
    for (let i = at(z - r); i <= at(z + r); i++) for (let j = at(x - r); j <= at(x + r); j++) {
      if (i < 0 || j < 0 || i >= n || j >= n) continue;
      const k = i * n + j, d = Math.hypot((j + 0.5) * CELL - half - x, (i + 0.5) * CELL - half - z);
      if (cls[k] === BLOCK || (d > r && (i !== at(z) || j !== at(x)))) continue;
      cb[k] = cls[k] === TREE ? Math.min(cb[k], c) : c;
      h[k] = Math.max(h[k], t); cls[k] = TREE;
    }
  }
  // Keep the ground too for rays beyond the fixed grid.
  const g = new Float32Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) g[i * n + j] = heightAt((j + 0.5) * CELL - half, (i + 0.5) * CELL - half);
  return { n, h, cls, cb, g };
}

export class WideRadio {
  /** fine: the spot's own grid; edge: where it ends; world: WideWorld; reach: metres from the middle */
  constructor(fine, edge, world, reach = 1500) {
    this.fine = fine; this.edge = edge; this.world = world;
    const n = 2 * Math.ceil(reach / CELL), m = n * n;
    this.grid = { n, res: CELL, g: new Float32Array(m).fill(-1e4), h: new Float32Array(m), cls: new Uint8Array(m), cb: new Float32Array(m), small: new Float32Array(m) };
    this.far = new Map();
    this.home();
  }

  /** Low things at the spot that aren't there after all: [x, z][], each a cell of `res` metres. The spot's own grid is left alone: others use it */
  forget(gone, res) {
    if (!gone.length) return;
    const f = this.fine, half = (f.n * f.res) / 2, h = f.h.slice(), { grid: w } = this, e = Math.floor(this.edge / CELL);
    for (const [x, z] of gone) for (let i = Math.floor((z - res / 2 + half) / f.res + 1e-6); (i + 0.5) * f.res - half < z + res / 2; i++) for (let j = Math.floor((x - res / 2 + half) / f.res + 1e-6); (j + 0.5) * f.res - half < x + res / 2; j++) {
      const k = i * f.n + j; if (i >= 0 && j >= 0 && i < f.n && j < f.n && f.cls[k] !== TREE && h[k] < 3.2) h[k] = 0;
    }
    this.fine = Object.create(f, { h: { value: h } });          // a new one: what link.js worked out goes by the grid
    for (let i = -e; i < e; i++) for (let j = -e; j < e; j++) { const k = (i + w.n / 2) * w.n + j + w.n / 2; w.h[k] = w.cls[k] = w.cb[k] = 0; }
    this.home();
  }

  home() {
    const { fine: f, grid: w } = this, e = Math.floor(this.edge / CELL), half = (f.n * f.res) / 2;
    for (let i = -e; i < e; i++) for (let j = -e; j < e; j++) {
      const k = (i + w.n / 2) * w.n + j + w.n / 2, a = Math.floor((i * CELL + half) / f.res), b = Math.floor((j * CELL + half) / f.res);
      w.g[k] = f.g[a * f.n + b];
      for (let q = 0; q < CELL / f.res; q++) for (let r = 0; r < CELL / f.res; r++) {
        const s = Math.min(f.n - 1, a + q) * f.n + Math.min(f.n - 1, b + r);
        if (f.h[s] > w.h[k]) { w.h[k] = f.h[s]; w.cls[k] = f.cls[s] === TREE ? TREE : BLOCK; w.cb[k] = f.cb?.[s] || 0; }
      }
    }
  }

  remove(x, z) { this.far.delete(`${x}_${z}`); }

  add(x, z, size, cells) {
    const { grid: w, world } = this, { n, h, cls, cb } = cells, from = (v) => Math.ceil((v - size / 2) / CELL - 0.5);
    const end = w.n * CELL / 2, d = Math.max(Math.abs(x), Math.abs(z));
    if (d + size / 2 > end) {
      this.far.set(`${x}_${z}`, { ...cells, x, z, res: CELL, small: w.small, drop: world.drop || 0 });
      if (d - size / 2 >= end) return;
    }
    for (let i = from(z); (i + 0.5) * CELL < z + size / 2; i++) for (let j = from(x); (j + 0.5) * CELL < x + size / 2; j++) {
      const X = (j + 0.5) * CELL, Z = (i + 0.5) * CELL, a = i + w.n / 2, b = j + w.n / 2;
      if (a < 0 || b < 0 || a >= w.n || b >= w.n || Math.max(Math.abs(X), Math.abs(Z)) < this.edge) continue;
      const k = a * w.n + b, s = Math.min(n - 1, Math.floor((Z - z + size / 2) / CELL)) * n + Math.min(n - 1, Math.floor((X - x + size / 2) / CELL));
      w.g[k] = cells.g[s] + (world.drop || 0); w.h[k] = h[s]; w.cls[k] = cls[s]; w.cb[k] = cb[s];
    }
  }

  loss(from, at) {
    const out = Math.max(Math.abs(at.x), Math.abs(at.z)) - this.edge;
    if (out <= 0) return wayLoss(this.fine, from, at);
    const b = wayLoss(this.grid, from, at, this.far.values());
    if (out >= BLEND) return b;
    const a = wayLoss(this.fine, from, at), f = out / BLEND;         // no jump in the picture at the edge
    return { solid: a.solid + (b.solid - a.solid) * f, trees: a.trees + (b.trees - a.trees) * f };
  }
}
