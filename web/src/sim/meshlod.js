// Simpler versions of a square's own meshes for further off, made as it is built (tile.worker.js), whatever stands in it.
// Walls and roofs: their parts sorted by size, so that drawing fewer is only a shorter range of the same list. Ground: bigger triangles where
// the land allows, never further out than so many metres. Pure.

// From this far off (metres to the square's nearest edge): parts smaller than this go, and the ground may be this far out. About a pixel each
export const LEVELS = [[0, 0, 0], [90, 0.2, 0], [220, 0.5, 0.25], [450, 0.95, 0.6], [750, 1.6, 1.2]];

/** Which of LEVELS at d metres; ease 1 = a slow machine, one further */
export function levelAt(d, ease = 0) {
  let k = 0; while (k + 1 < LEVELS.length && d >= LEVELS[k + 1][0]) k++;
  return k ? Math.min(LEVELS.length - 1, k + ease) : 0;
}

const slots = (n) => { let c = 16; while (c < n * 2) c *= 2; return new Int32Array(c).fill(-1); };

/** Triangles that touch are one part. size[t]: how big triangle t's part looks: as wide as its widest face, or a quarter of its whole surface's side */
export function partSizes(p) {
  const n = p.length / 9, par = new Int32Array(n), size = new Float32Array(n), area = new Float32Array(n), wide = new Float32Array(n);
  const find = (a) => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  const tab = slots(n * 3), mask = tab.length - 1, q = new Int32Array(n * 9);
  for (let k = 0; k < q.length; k++) q[k] = Math.round(p[k] * 100);
  for (let t = 0; t < n; t++) {
    par[t] = t;
    for (let k = t * 9; k < t * 9 + 9; k += 3) {
      let h = (Math.imul(q[k], 73856093) ^ Math.imul(q[k + 1], 19349663) ^ Math.imul(q[k + 2], 83492791)); h = (h ^ (h >>> 15)) & mask;
      for (;;) {
        const o = tab[h];
        if (o < 0) { tab[h] = k; break; }
        if (q[o] === q[k] && q[o + 1] === q[k + 1] && q[o + 2] === q[k + 2]) { const a = find(t), b = find((o / 9) | 0); if (a !== b) par[a] = b; break; }
        h = (h + 1) & mask;
      }
    }
  }
  for (let t = 0; t < n; t++) {
    const k = t * 9, ax = p[k + 3] - p[k], ay = p[k + 4] - p[k + 1], az = p[k + 5] - p[k + 2], bx = p[k + 6] - p[k], by = p[k + 7] - p[k + 1], bz = p[k + 8] - p[k + 2];
    const a = Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx), l = Math.max(Math.hypot(ax, ay, az), Math.hypot(bx, by, bz), Math.hypot(ax - bx, ay - by, az - bz)), r = find(t);
    area[r] += a / 2; if (l > 0) wide[r] = Math.max(wide[r], a / l);
  }
  for (let t = 0; t < n; t++) { const r = find(t); size[t] = Math.max(wide[r], Math.sqrt(area[r]) / 4); }
  return size;
}

/** { position, normal, ... } three corners to a triangle -> the same with each corner once, an index with the big parts first, and
 *  steps: [start, count] in it for each of LEVELS. items: { position: 3, ... } */
export function sorted(mesh, items) {
  const names = Object.keys(items), n = mesh.position.length / 3, size = partSizes(mesh.position);
  const bits = names.map((k) => new Int32Array(mesh[k].buffer, mesh[k].byteOffset, mesh[k].length)), wide = names.map((k) => items[k]);
  const tab = slots(n), mask = tab.length - 1, at = new Int32Array(n), first = new Int32Array(n); let m = 0;
  const same = (a, b) => { for (let k = 0; k < bits.length; k++) for (let i = 0, w = wide[k]; i < w; i++) if (bits[k][a * w + i] !== bits[k][b * w + i]) return false; return true; };
  for (let v = 0; v < n; v++) {
    let h = 0; for (let k = 0; k < bits.length; k++) for (let i = 0, w = wide[k]; i < w; i++) h = Math.imul(h ^ bits[k][v * w + i], 16777619) ^ (h >>> 13);
    h = (h ^ (h >>> 16)) & mask;
    for (;;) { const o = tab[h]; if (o < 0) { tab[h] = m; first[m] = v; at[v] = m++; break; } if (same(first[o], v)) { at[v] = o; break; } h = (h + 1) & mask; }
  }
  const out = { vertexCount: m };
  names.forEach((k, j) => { const w = wide[j], a = (out[k] = new Float32Array(m * w)); for (let v = 0; v < m; v++) for (let i = 0; i < w; i++) a[v * w + i] = mesh[k][first[v] * w + i]; });
  // by level, the last one's parts first; within one they stay in the order they came, a building at a time
  const cls = new Uint8Array(n / 3), index = (out.index = new Uint32Array(n)), steps = []; let w = 0;
  for (let t = 0; t < cls.length; t++) { let k = 0; while (k + 1 < LEVELS.length && size[t] >= LEVELS[k + 1][1]) k++; cls[t] = k; }
  for (let k = LEVELS.length - 1; k >= 0; k--) { for (let t = 0; t < cls.length; t++) if (cls[t] === k) for (let c = 0; c < 3; c++) index[w++] = at[t * 3 + c]; steps[k] = [0, w]; }
  out.steps = steps;
  return out;
}

/** Heights g on a square grid of gn x gn (gn = a power of two + 1) -> triangles of it, nowhere more than err metres out, for each err.
 *  Halved right triangles (Evans, Kirkpatrick and Townsend 2001): a corner that is needed brings the ones it hangs on, so there are no cracks */
export function coarser(g, gn, errs) {
  const N = gn - 1; if (N < 2 || N & (N - 1)) return null;
  const E = new Float32Array(gn * gn), H = (x, y) => g[y * gn + x], all = N * N * 2 - 2, ends = (i) => {
    let id = i + 2, ax = 0, ay = 0, bx = 0, by = 0, cx = 0, cy = 0;
    if (id & 1) bx = by = cx = N; else ax = ay = cy = N;
    while ((id >>= 1) > 1) { const mx = (ax + bx) >> 1, my = (ay + by) >> 1; if (id & 1) { bx = ax; by = ay; ax = cx; ay = cy; } else { ax = bx; ay = by; bx = cx; by = cy; } cx = mx; cy = my; }
    return [ax, ay, bx, by];
  };
  for (let i = all - 1; i >= 0; i--) {
    const [ax, ay, bx, by] = ends(i), mx = (ax + bx) >> 1, my = (ay + by) >> 1, cx = mx + my - ay, cy = my + ax - mx, k = my * gn + mx;
    // how far out this triangle is anywhere in it, not just at its middle: errors of several steps add up
    let e = E[k]; const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay), ha = H(ax, ay), hb = H(bx, by), hc = H(cx, cy);
    for (let y = Math.min(ay, by, cy); y <= Math.max(ay, by, cy); y++) for (let x = Math.min(ax, bx, cx); x <= Math.max(ax, bx, cx); x++) {
      const u = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / d, v = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / d;
      if (u >= 0 && v >= 0 && u + v <= 1) e = Math.max(e, Math.abs(ha + u * (hb - ha) + v * (hc - ha) - H(x, y)));
    }
    if (i < all - N * N) e = Math.max(e, E[((ay + cy) >> 1) * gn + ((ax + cx) >> 1)], E[((by + cy) >> 1) * gn + ((bx + cx) >> 1)]);
    E[k] = e;
  }
  return errs.map((err) => {
    const out = [], cut = (ax, ay, bx, by, cx, cy) => {
      const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
      if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && E[my * gn + mx] > err) { cut(cx, cy, ax, ay, mx, my); cut(bx, by, cx, cy, mx, my); } else out.push(ay * gn + ax, by * gn + bx, cy * gn + cx);
    };
    cut(0, 0, N, N, N, 0); cut(N, N, 0, 0, 0, N);
    return out;
  });
}
