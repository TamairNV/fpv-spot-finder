// What the quad can hit. Built from the same triangles, boxes, trees and wires that are on screen, so what you
// see is what you hit. Pure: plain arrays in, contacts out. Metres; x east, y up, z south.

const CELL = 4;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Closest point on triangle abc to p (Ericson, Real-Time Collision Detection 5.1.5), into out[0..2]
function closestOnTri(px, py, pz, t, i, out) {
  const ax = t[i], ay = t[i + 1], az = t[i + 2];
  const abx = t[i + 3] - ax, aby = t[i + 4] - ay, abz = t[i + 5] - az;
  const acx = t[i + 6] - ax, acy = t[i + 7] - ay, acz = t[i + 8] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const set = (v, w) => { out[0] = ax + abx * v + acx * w; out[1] = ay + aby * v + acy * w; out[2] = az + abz * v + acz * w; };
  if (d1 <= 0 && d2 <= 0) return set(0, 0);
  const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return set(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return set(d1 / (d1 - d3), 0);
  const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return set(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return set(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return set(1 - w, w);
  }
  const den = 1 / (va + vb + vc);
  return set(vb * den, vc * den);
}

export class SimWorld {
  /**
   * groundAt(x, z) -> y; waterAt(x, z) -> surface y or NaN; half: metres from the middle to the edge
   * tris: Float32Array, 9 per triangle; boxes: Float32Array, 6 per box (min xyz, max xyz)
   * trees: [{ x, z, y0 (crown bottom), y1 (crown top), r, g (ground), thick, fir }]; bushes: Float32Array x,y,z,r,ry
   * wires: Float32Array, 6 per segment
   */
  constructor({ half, groundAt, earthAt = null, quay = null, waterAt = () => NaN, tris = new Float32Array(0), boxes = new Float32Array(0), trees = [], bushes = new Float32Array(0), wires = new Float32Array(0) }) {
    this.half = half;
    this.groundAt = groundAt;
    this.earthAt = earthAt;          // without the quays, which `quay` gives
    this.quay = quay;
    this.waterAt = waterAt;
    this.tris = tris;
    this.boxes = boxes;
    this.trees = trees;
    this.bushes = bushes;
    this.wires = wires;
    this.nc = Math.ceil((half * 2) / CELL) + 2;
    this.lists = {
      tris: this.index(tris.length / 9, (i, b) => {
        const k = i * 9;
        b[0] = Math.min(tris[k], tris[k + 3], tris[k + 6]); b[1] = Math.max(tris[k], tris[k + 3], tris[k + 6]);
        b[2] = Math.min(tris[k + 2], tris[k + 5], tris[k + 8]); b[3] = Math.max(tris[k + 2], tris[k + 5], tris[k + 8]);
      }),
      boxes: this.index(boxes.length / 6, (i, b) => {
        const k = i * 6;
        b[0] = boxes[k]; b[1] = boxes[k + 3]; b[2] = boxes[k + 2]; b[3] = boxes[k + 5];
      }),
      trees: this.index(trees.length, (i, b) => {
        const t = trees[i];
        b[0] = t.x - t.r; b[1] = t.x + t.r; b[2] = t.z - t.r; b[3] = t.z + t.r;
      }),
      bushes: this.whereBushes(),
      wires: this.index(wires.length / 6, (i, b) => {
        const k = i * 6;
        b[0] = Math.min(wires[k], wires[k + 3]); b[1] = Math.max(wires[k], wires[k + 3]);
        b[2] = Math.min(wires[k + 2], wires[k + 5]); b[3] = Math.max(wires[k + 2], wires[k + 5]);
      }),
    };
    this.pool = Array.from({ length: 24 }, () => ({ nx: 0, ny: 1, nz: 0, depth: 0, kind: '' }));
    this.count = 0;
    this.pt = [0, 0, 0];
  }

  /** Is there anything here to stand on: everywhere but at the very edge */
  known(x, z) { return Math.max(Math.abs(x), Math.abs(z)) < this.half - 8; }

  whereBushes() { const { bushes } = this; return this.index(bushes.length / 5, (i, b) => { const k = i * 5, r = bushes[k + 3]; b[0] = bushes[k] - r; b[1] = bushes[k] + r; b[2] = bushes[k + 2] - r; b[3] = bushes[k + 2] + r; }); }
  /** After some of them were moved */
  bushesMoved() { this.lists.bushes = this.whereBushes(); }

  cellOf(v) { return clamp(Math.floor((v + this.half) / CELL) + 1, 0, this.nc - 1); }

  // Grid of cells -> item numbers, padded by 0.3 m so a sphere up to that size only has to look in its own cell
  index(count, bounds) {
    const { nc } = this, b = [0, 0, 0, 0], PAD = 0.3;
    const start = new Uint32Array(nc * nc + 1);
    const range = (i) => {
      bounds(i, b);
      return [this.cellOf(b[0] - PAD), this.cellOf(b[1] + PAD), this.cellOf(b[2] - PAD), this.cellOf(b[3] + PAD)];
    };
    for (let i = 0; i < count; i++) {
      const [x0, x1, z0, z1] = range(i);
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) start[z * nc + x + 1]++;
    }
    for (let c = 0; c < nc * nc; c++) start[c + 1] += start[c];
    const items = new Uint32Array(start[nc * nc]), at = start.slice(0, nc * nc);
    for (let i = 0; i < count; i++) {
      const [x0, x1, z0, z1] = range(i);
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) items[at[z * nc + x]++] = i;
    }
    return { start, items };
  }

  add(nx, ny, nz, depth, kind) {
    if (this.count >= this.pool.length) return;
    const c = this.pool[this.count++];
    c.nx = nx; c.ny = ny; c.nz = nz; c.depth = depth; c.kind = kind;
  }

  addFromPoint(px, py, pz, r, qx, qy, qz, kind) {
    const dx = px - qx, dy = py - qy, dz = pz - qz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (!(d2 < r * r) || d2 < 1e-12) return;       // written so that NaN is refused too
    const d = Math.sqrt(d2);
    this.add(dx / d, dy / d, dz / d, r - d, kind);
  }

  // Everything a sphere touches. Fills this.pool[0 .. count-1] and returns count.
  touch(x, y, z, r) {
    this.count = 0;
    const at = this.earthAt || this.groundAt, g = at(x, z);          // a quay is among the triangles: here it would be a slope at its edge
    if (y - r < g) {
      const e = 0.4;
      let nx = at(x - e, z) - at(x + e, z), nz = at(x, z - e) - at(x, z + e), ny = 2 * e;
      const l = Math.hypot(nx, ny, nz);
      nx /= l; ny /= l; nz /= l;
      const depth = (g - y) * ny + r;
      if (depth > 0) this.add(nx, ny, nz, depth, 'ground');
    }
    if (this.pad) {                                // a round slab, level, its sides down into the slope
      const o = this.pad, dx = x - o.x, dz = z - o.z, d = Math.hypot(dx, dz);
      if (d < o.r) { if (y - r < o.y && y > o.low) { const side = o.r - d, up = o.y - y; if (up <= side || d < 1e-6) this.add(0, 1, 0, up + r, 'ground'); else this.add(dx / d, 0, dz / d, side + r, 'ground'); } }
      else if (d < o.r + r && y > o.low - r) this.addFromPoint(x, y, z, r, o.x + (dx / d) * o.r, clamp(y, o.low, o.y), o.z + (dz / d) * o.r, 'ground');
    }
    const c = this.cellOf(z) * this.nc + this.cellOf(x), L = this.lists, pt = this.pt;
    for (let q = L.tris.start[c]; q < L.tris.start[c + 1]; q++) {
      const i = L.tris.items[q] * 9, t = this.tris;
      if (Math.min(t[i + 1], t[i + 4], t[i + 7]) > y + r || Math.max(t[i + 1], t[i + 4], t[i + 7]) < y - r) continue;
      closestOnTri(x, y, z, t, i, pt);
      this.addFromPoint(x, y, z, r, pt[0], pt[1], pt[2], 'building');
    }
    for (let q = L.boxes.start[c]; q < L.boxes.start[c + 1]; q++) {
      const i = L.boxes.items[q] * 6, b = this.boxes;
      if (b[i + 1] > y + r || b[i + 4] < y - r) continue;
      const qx = clamp(x, b[i], b[i + 3]), qy = clamp(y, b[i + 1], b[i + 4]), qz = clamp(z, b[i + 2], b[i + 5]);
      if (qx === x && qy === y && qz === z) {        // centre inside: out through the nearest side
        const d = [x - b[i], b[i + 3] - x, y - b[i + 1], b[i + 4] - y, z - b[i + 2], b[i + 5] - z];
        let m = 0;
        for (let a = 1; a < 6; a++) if (d[a] < d[m]) m = a;
        const s = m % 2 ? 1 : -1;
        this.add(m < 2 ? s : 0, m === 2 || m === 3 ? s : 0, m > 3 ? s : 0, d[m] + r, 'building');
      } else this.addFromPoint(x, y, z, r, qx, qy, qz, 'building');
    }
    for (let q = L.trees.start[c]; q < L.trees.start[c + 1]; q++) {
      const t = this.trees[L.trees.items[q]];
      if (y > t.y0 + (t.y1 - t.y0) * (t.fir ? 0.8 : 0.55) || y < t.g - 1) continue;    // the trunk ends inside the crown
      const dx = x - t.x, dz = z - t.z, d = Math.hypot(dx, dz), lim = t.thick + r;
      if (d < lim && d > 1e-6) this.add(dx / d, 0, dz / d, lim - d, 'tree');
    }
    for (let q = L.wires.start[c]; q < L.wires.start[c + 1]; q++) {
      const i = L.wires.items[q] * 6, w = this.wires;
      const ex = w[i + 3] - w[i], ey = w[i + 4] - w[i + 1], ez = w[i + 5] - w[i + 2];
      const u = clamp(((x - w[i]) * ex + (y - w[i + 1]) * ey + (z - w[i + 2]) * ez) / (ex * ex + ey * ey + ez * ez || 1), 0, 1);
      this.addFromPoint(x, y, z, r + 0.02, w[i] + ex * u, w[i + 1] + ey * u, w[i + 2] + ez * u, 'wire');
    }
    return this.count;
  }

  // How deep in leaves a point is: 0 outside, towards 1 in the middle of a crown or bush
  foliage(x, y, z) {
    const c = this.cellOf(z) * this.nc + this.cellOf(x), L = this.lists;
    let best = 0;
    for (let q = L.trees.start[c]; q < L.trees.start[c + 1]; q++) {
      const t = this.trees[L.trees.items[q]];
      if (y < t.y0 || y > t.y1) continue;
      const my = (t.y0 + t.y1) / 2, ry = Math.max(0.3, (t.y1 - t.y0) / 2), rr = t.r * 0.9;    // the outermost leaves are thin
      // a fir is a cone, widest at the bottom, as it is drawn (boughs.js); the others are near enough an egg
      const wide = t.fir ? (1.2 - 0.8 * (y - t.y0) / Math.max(0.6, t.y1 - t.y0)) ** 2 : 1 - ((y - my) / ry) ** 2;
      const d = wide - ((x - t.x) / rr) ** 2 - ((z - t.z) / rr) ** 2;
      if (d > best) best = d;
    }
    for (let q = L.bushes.start[c]; q < L.bushes.start[c + 1]; q++) {
      const i = L.bushes.items[q] * 5, b = this.bushes, r = b[i + 3];
      const d = 1 - (((x - b[i]) / r) ** 2 + ((z - b[i + 2]) / r) ** 2 + ((y - b[i + 1]) / b[i + 4]) ** 2);
      if (d > best) best = d;
    }
    return Math.min(1, best * 2.2);
  }

  // First building surface between two points a step apart: { t, nx, ny, nz } facing where it came from, or null.
  // Stops a fast quad ending up on the wrong side of a wall.
  sweep(ax, ay, az, bx, by, bz) {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const c = this.cellOf(bz) * this.nc + this.cellOf(bx), L = this.lists.tris, t = this.tris;
    let best = null;
    if (this.pad && ay > this.pad.y && by <= this.pad.y) { const o = this.pad, u = (ay - o.y) / (ay - by); if (Math.hypot(ax + dx * u - o.x, az + dz * u - o.z) < o.r) best = { t: u, nx: 0, ny: 1, nz: 0 }; }
    for (let q = L.start[c]; q < L.start[c + 1]; q++) {
      const i = L.items[q] * 9;
      const e1x = t[i + 3] - t[i], e1y = t[i + 4] - t[i + 1], e1z = t[i + 5] - t[i + 2];
      const e2x = t[i + 6] - t[i], e2y = t[i + 7] - t[i + 1], e2z = t[i + 8] - t[i + 2];
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-12) continue;
      const inv = 1 / det, sx = ax - t[i], sy = ay - t[i + 1], sz = az - t[i + 2];
      const u = (sx * px + sy * py + sz * pz) * inv;
      if (u < 0 || u > 1) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * inv;
      if (v < 0 || u + v > 1) continue;
      const w = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (w < 0 || w > 1 || (best && w >= best.t)) continue;
      let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      const l = Math.hypot(nx, ny, nz) || 1, s = nx * dx + ny * dy + nz * dz > 0 ? -1 : 1;
      nx *= s / l; ny *= s / l; nz *= s / l;
      best = { t: w, nx, ny, nz };
    }
    return best;
  }
}
