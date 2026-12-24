// A few measured roofs (about 1 in 700) come out as spikes: laser hits on cranes, trees or glass read as surfaces.
// Where a roof is mostly near-upright faces, its heights are pulled in to those of its flatter parts. Pure.
const KEEP = /church|cathedral|chapel|tower|spire|castle|monument|ruin|rock/;

/** v: Float32Array or number[] x, y, z in metres; f: corners; w: wall rings (x, y, z along the top). Changes v and w in place; true if it did. */
export function calmRoof({ v, f, w, k = '', base = -Infinity }) {
  if (KEEP.test(k)) return false;
  let steep = 0, flat = 0; const at = [], ways = new Float64Array(12);
  for (let q = 0; q < f.length; q += 3) {
    const a = f[q] * 3, b = f[q + 1] * 3, c = f[q + 2] * 3;
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2], wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const ny = Math.abs(uz * wx - ux * wz), l = Math.hypot(uy * wz - uz * wy, ny, ux * wy - uy * wx);
    if (l < 1e-6) continue;
    flat += ny / 2;
    if (ny / l < 0.35) { steep += l / 2; ways[Math.floor(((Math.atan2(uy * wz - uz * wy, ux * wy - uy * wx) / Math.PI + 2) % 1) * 12) % 12] += l / 2; }
    if (ny / l > 0.6) at.push([(v[a + 1] + v[b + 1] + v[c + 1]) / 3, ny / 2]);
  }
  // `flat` is the plan area. A tower on a low block has plenty of steep faces too, but its roofs are still nearly all flat
  const good = at.reduce((s, x) => s + x[1], 0);
  if (steep < 20 || steep < flat * 0.4) return false;
  if (good > flat * 0.6) return mend(v, f, w);
  // a tall A-frame is steep as well, but all one way; spikes point everywhere
  const [w1, w2] = [...ways].sort((a, b) => b - a);
  if (w1 + w2 > steep * 0.8) return false;
  if (good < flat * 0.15) { at.length = 0; for (let q = 0; q < f.length; q++) at.push([v[f[q] * 3 + 1], 1]); }
  at.sort((a, b) => a[0] - b[0]);
  const sum = at.reduce((s, x) => s + x[1], 0), part = (p) => { let s = 0; for (const [y, area] of at) if ((s += area) >= p * sum) return y; return at.at(-1)[0]; };
  const mid = part(0.5), lo = Math.max(base + 2, mid - Math.min(2.5, mid - part(0.2))), hi = Math.max(lo, mid + Math.min(2.5, part(0.8) - mid));
  const calm = (a) => { for (let q = 1; q < a.length; q += 3) a[q] = Math.min(hi, Math.max(lo, a[q])); };
  calm(v); w.forEach(calm);
  return true;
}

const CRUMB = 12;            // m2: less than this with cliffs all round isn't a roof of its own
// Pieces of roof (corners joined by gentle faces) too small to be real take the height of the nearest proper piece.
function mend(v, f, w) {
  const n = v.length / 3, up = Int32Array.from({ length: n }, (_, i) => i), root = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  const area = new Float64Array(n), mine = [];
  // corners in the same place count as one, however the mesh was cut up
  const seen = new Map(), key = (x, y, z) => `${Math.round(x * 50)},${Math.round(y * 50)},${Math.round(z * 50)}`;
  for (let i = 0; i < n; i++) { const k = key(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]); if (seen.has(k)) up[i] = root(seen.get(k)); else seen.set(k, i); }
  for (let q = 0; q < f.length; q += 3) {
    const a = f[q] * 3, b = f[q + 1] * 3, c = f[q + 2] * 3, ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2], wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const ny = Math.abs(uz * wx - ux * wz), l = Math.hypot(uy * wz - uz * wy, ny, ux * wy - uy * wx);
    if (l > 1e-6 && ny / l > 0.6) { const r = root(f[q]); up[root(f[q + 1])] = r; up[root(f[q + 2])] = r; mine.push(f[q], ny / 2); }
  }
  for (let q = 0; q < mine.length; q += 2) area[root(mine[q])] += mine[q + 1];
  let big = []; const old = Float64Array.from({ length: n }, (_, i) => v[i * 3 + 1]);
  for (let i = 0; i < n; i++) if (area[root(i)] >= CRUMB) big.push(i);
  if (!big.length || big.length === n) return false;
  if (big.length > 600) { const s = big.length / 600; big = Array.from({ length: 600 }, (_, q) => big[Math.floor(q * s)]); }        // near enough, and never slow
  const moved = new Map();
  for (let i = 0; i < n; i++) {
    if (area[root(i)] >= CRUMB || !area[root(i)]) continue;        // no roof at all: the foot of a wall, left where it is
    let best = Infinity, y = old[i];
    for (const j of big) { const d = Math.hypot(v[j * 3] - v[i * 3], v[j * 3 + 2] - v[i * 3 + 2]) + Math.abs(old[j] - old[i]) * 0.1; if (d < best) { best = d; y = old[j]; } }
    v[i * 3 + 1] = y; moved.set(key(v[i * 3], old[i], v[i * 3 + 2]), y);
  }
  if (!moved.size) return false;
  for (const r of w) for (let q = 0; q < r.length; q += 3) { const y = moved.get(key(r[q], r[q + 1], r[q + 2])); if (y !== undefined) r[q + 1] = y; }
  return true;
}
