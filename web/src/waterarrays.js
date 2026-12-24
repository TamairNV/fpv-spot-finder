// Water in the 3D view: a smoothed river level and a shore-traced surface, as plain arrays. Pure (no three.js), so the
// simulator's tile worker can use it too; water3d.js wraps it for the page.
import { hexToSrgb, srgbTripletToLinear } from './scene3d.js';

// ---------- water helpers (class 1 = water)

// Per-cell water surface height (NaN off the water): the lowest ground within 2 cells, then averaged over
// 5x5, so LiDAR noise on the surface and bank cells don't make the river step up and down.
export function waterLevels(cls, g, n) {
  let any = false;
  for (let k = 0; k < n * n; k++) if (cls[k] === 1) { any = true; break; }
  if (!any) return null;
  const lo = new Float32Array(n * n).fill(NaN), out = new Float32Array(n * n).fill(NaN);
  const R = 2;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const k = i * n + j;
      if (cls[k] !== 1) continue;
      let m = Infinity;
      for (let di = -R; di <= R; di++) for (let dj = -R; dj <= R; dj++) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
        const kk = ii * n + jj;
        if (cls[kk] === 1 && g[kk] < m) m = g[kk];
      }
      lo[k] = m;
    }
  }
  flatten(cls, lo, n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const k = i * n + j;
      if (cls[k] !== 1) continue;
      let sum = 0, c = 0;
      for (let di = -R; di <= R; di++) for (let dj = -R; dj <= R; dj++) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
        const v = lo[ii * n + jj];
        if (v === v) { sum += v; c++; }
      }
      out[k] = sum / c + 0.12;
    }
  }
  return out;
}

// How many cells every water cell is from the shore, up to `most`; Infinity further out. The square's own border isn't a shore: the
// water goes on next door
function fromShore(cls, n, most) {
  const dist = new Float32Array(n * n);
  let frontier = [];
  for (let k = 0; k < n * n; k++) {
    if (cls[k] !== 1) continue;
    const i = (k / n) | 0, j = k % n;
    const edge = (j > 0 && cls[k - 1] !== 1) || (j < n - 1 && cls[k + 1] !== 1) || (i > 0 && cls[k - n] !== 1) || (i < n - 1 && cls[k + n] !== 1);
    if (edge) { dist[k] = 1; frontier.push(k); } else dist[k] = Infinity;
  }
  for (let d = 2; frontier.length && d <= most; d++) {
    const next = [];
    for (const k of frontier) {
      for (const kk of [k - 1, k + 1, k - n, k + n]) {
        if (kk >= 0 && kk < n * n && dist[kk] === Infinity && Math.abs((kk % n) - (k % n)) < 2) { dist[kk] = d; next.push(kk); }
      }
    }
    frontier = next;
  }
  return dist;
}

// Wide water lies flat right up to the shore: a beach the laser saw at low tide made it climb the sand, in steps. The last WIDE cells
// take the level of the open water beside them; not at the square's border, where next door has to come to the same answer.
const WIDE = 12;
function flatten(cls, lo, n) {
  const dist = fromShore(cls, n, WIDE), least = (from, step, line) => {
    const to = new Float32Array(n * n).fill(Infinity);
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
      let m = Infinity;
      for (let q = Math.max(0, b - WIDE); q <= Math.min(n - 1, b + WIDE); q++) { const v = from[a * line + q * step]; if (v < m) m = v; }
      to[a * line + b * step] = m;
    }
    return to;
  };
  let open = new Float32Array(n * n).fill(Infinity), any = false;
  for (let k = 0; k < n * n; k++) if (dist[k] >= WIDE && dist[k] < Infinity) { open[k] = lo[k]; any = true; }
  if (!any) return;
  open = least(least(open, 1, n), n, 1);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const k = i * n + j, w = Math.min(1, (Math.min(i, j, n - 1 - i, n - 1 - j) - 2) / 6);
    if (w > 0 && cls[k] === 1 && dist[k] < WIDE && open[k] < lo[k]) lo[k] += (open[k] - lo[k]) * w;
  }
}

export const SURF_M = 24;      // metres from the shore that surf reaches (shimmer() in preview3d.js)
const WATER_ISO = 0.375;
const SHALLOW = srgbTripletToLinear(hexToSrgb(0x3f9bb0));
const DEEP = srgbTripletToLinear(hexToSrgb(0x123f63));

// How wet each corner is, from the 6x6 cells round it rather than the 4 it touches: diagonal shores come out as lines instead of teeth.
// Only beside water at least 5 cells wide (narrow streams would vanish) and off the square's border (next door has to agree): NaN elsewhere.
const SOFT = [1, 5, 10, 10, 5, 1].map((v) => v / 32);
function softShore(cls, dist, n) {
  const N = n + 1, out = new Float32Array(N * N).fill(NaN), row = new Float32Array(n * N);
  let any = false;
  for (let k = 0; k < n * n; k++) if (dist[k] === 3) {
    const i = (k / n) | 0, j = k % n;
    for (let ci = Math.max(4, i - 5); ci <= Math.min(N - 5, i + 6); ci++) for (let cj = Math.max(4, j - 5); cj <= Math.min(N - 5, j + 6); cj++) out[ci * N + cj] = 0;
    any = true;
  }
  if (!any) return out;
  for (let i = 0; i < n; i++) for (let cj = 3; cj < N - 3; cj++) {
    let v = 0;
    for (let q = 0; q < 6; q++) if (cls[i * n + cj - 3 + q] === 1) v += SOFT[q];
    row[i * N + cj] = v;
  }
  for (let ci = 4; ci < N - 4; ci++) for (let cj = 4; cj < N - 4; cj++) {
    const c = ci * N + cj;
    if (out[c] !== out[c]) continue;
    for (let q = 0; q < 6; q++) out[c] += row[(ci - 3 + q) * N + cj] * SOFT[q];
  }
  return out;
}

/** The dry cells just outside a square (row, column, ...) that touch water: `beyond` below. wet(i, j) is asked for cells inside and out */
export function shoreBeyond(wet, n, reach) {
  const w = n + 2 * reach + 2, m = new Uint8Array(w * w), out = [];
  for (let i = 0; i < w; i++) for (let j = 0; j < w; j++) m[i * w + j] = wet(i - reach - 1, j - reach - 1) ? 1 : 0;
  for (let i = 1; i < w - 1; i++) for (let j = 1; j < w - 1; j++) {
    const k = i * w + j, a = i - reach - 1, b = j - reach - 1;
    if (m[k] || (a >= 0 && b >= 0 && a < n && b < n)) continue;
    if (m[k - 1] || m[k + 1] || m[k - w] || m[k + w]) out.push(a, b);
  }
  return out;
}

// Triangles { position, color, normal, aShore: metres from the shore, 24 at most }, or null. cut: cells that are water but not to be drawn. beyond: [row, column, ...] of
// shore cells just outside the square, so distances carry on across its border
export function waterArrays(cls, wl, n, res, half, { cut = null, beyond = null } = {}) {
  const SURF = Math.ceil(SURF_M / res);
  const N = n + 1;                       // corner grid
  const f = new Float32Array(N * N), H = new Float32Array(N * N), D = new Float32Array(N * N), S = new Float32Array(N * N);
  // distance (cells) from the shore, for depth shading
  const dist = fromShore(cls, n, SURF);
  if (beyond?.length) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const k = i * n + j;
    if (cls[k] !== 1 || Math.min(i, j, n - 1 - i, n - 1 - j) >= SURF) continue;
    for (let q = 0; q < beyond.length; q += 2) { const d = Math.abs(beyond[q] - i) + Math.abs(beyond[q + 1] - j); if (d < dist[k]) dist[k] = d; }
  }
  const soft = softShore(cls, dist, n), hard = new Float32Array(N * N);
  for (let ci = 0; ci < N; ci++) {
    for (let cj = 0; cj < N; cj++) {
      let w = 0, tot = 0, h = 0, dd = 0, ss = 0;
      for (const [i, j] of [[ci - 1, cj - 1], [ci - 1, cj], [ci, cj - 1], [ci, cj]]) {
        if (i < 0 || j < 0 || i >= n || j >= n) continue;
        tot++;
        const k = i * n + j;
        if (cls[k] === 1) { w++; h += wl[k]; dd += Math.min(dist[k], 6); ss += Math.min(dist[k], SURF); }
      }
      const c = ci * N + cj;
      hard[c] = tot ? w / tot : 0;
      f[c] = soft[c] === soft[c] ? soft[c] : hard[c];
      // the line may run up to 3 cells outside the water's own: the level there is that of the nearest water
      if (!w && f[c] >= WATER_ISO) for (let R = 2; R < 4 && !w; R++) for (let i = Math.max(0, ci - R); i < Math.min(n, ci + R); i++) for (let j = Math.max(0, cj - R); j < Math.min(n, cj + R); j++) if (cls[i * n + j] === 1) { w++; h += wl[i * n + j]; }
      H[c] = w ? h / w : NaN;
      D[c] = w ? dd / w : 0;
      S[c] = w ? ss / w : 0;
    }
  }
  const pos = [], col = [], shore = [];
  const put = (x, y, z, depth, off) => {
    pos.push(x, y, z); shore.push(off * res);
    const t = Math.min(1, Math.max(0, (depth - 0.5) / 4));
    for (let q = 0; q < 3; q++) col.push(SHALLOW[q] + (DEEP[q] - SHALLOW[q]) * t);
  };
  const cornerPt = (c) => [(c % N) * res - half, H[c], ((c / N) | 0) * res - half, D[c], S[c]];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (cut?.[i * n + j]) continue;
      const cs = [i * N + j, i * N + j + 1, (i + 1) * N + j + 1, (i + 1) * N + j];
      const inside = cs.map((c) => f[c] >= WATER_ISO);
      const cnt = inside.filter(Boolean).length;
      let poly;
      if (cnt === 0) {
        if (cls[i * n + j] !== 1 || cs.some((c) => hard[c] >= WATER_ISO)) continue;
        poly = cs.map(cornerPt);   // a lone water cell: keep it (thin streams), as a plain square
        for (const p of poly) if (p[1] !== p[1]) p[1] = wl[i * n + j];
      } else {
        poly = [];
        for (let e = 0; e < 4; e++) {
          const a = cs[e], b = cs[(e + 1) % 4];
          if (inside[e]) poly.push(cornerPt(a));
          if (inside[e] !== inside[(e + 1) % 4]) {
            const t = (WATER_ISO - f[a]) / (f[b] - f[a]);
            const pa = cornerPt(a), pb = cornerPt(b);
            const wet = inside[e] ? pa : pb;
            poly.push([pa[0] + (pb[0] - pa[0]) * t, wet[1], pa[2] + (pb[2] - pa[2]) * t, 0, 0]);
          }
        }
      }
      for (let q = 1; q + 1 < poly.length; q++) {
        for (const p of [poly[0], poly[q + 1], poly[q]]) put(p[0], p[1], p[2], p[3], p[4]);
      }
    }
  }
  if (!pos.length) return null;
  const normal = new Float32Array(pos.length);
  for (let q = 1; q < normal.length; q += 3) normal[q] = 1;   // flat water: straight-up normals, even highlights
  return { position: new Float32Array(pos), color: new Float32Array(col), normal, aShore: new Float32Array(shore) };
}
