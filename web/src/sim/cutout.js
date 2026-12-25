// A building that reaches into the spot's square: the spot draws what's inside, this gives the country what's left of it
// outside. Pure. Parts as parseScene makes them: v (x, y, z), f, w (rings of x, z, top).
// keep what has (p[axis] - at) * sign >= 0
function clipFace(poly, axis, at, sign) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], p = (a[axis] - at) * sign, q = (b[axis] - at) * sign;
    if (p >= 0) out.push(a);
    if ((p > 0 && q < 0) || (p < 0 && q > 0)) { const t = p / (p - q), c = a.map((v, k) => v + (b[k] - v) * t); c[axis] = at; out.push(c); }
  }
  return out;
}

// The same for whole outlines, which may be hollow or fall apart: the chains left over are joined up along the cut, pair by pair
function clipRings(rings, axis, at, sign) {
  const out = [], chains = [], ends = [];
  for (const r of rings) {
    const side = r.map((p) => (p[axis] - at) * sign >= 0), n = r.length;
    if (side.every(Boolean)) { out.push(r); continue; }
    const cross = (a, b) => { const t = (a[axis] - at) / (a[axis] - b[axis]), c = a.map((v, k) => v + (b[k] - v) * t); c[axis] = at; return c; };
    for (let i = 0; i < n; i++) {
      const prev = (i + n - 1) % n;
      if (!side[i] || side[prev]) continue;
      const chain = [cross(r[prev], r[i])];
      let j = i;
      while (side[j]) { chain.push(r[j]); j = (j + 1) % n; }
      chain.push(cross(r[(j + n - 1) % n], r[j]));
      chains.push(chain);
    }
  }
  chains.forEach((c, k) => ends.push({ k, at: c[0][1 - axis], end: 0 }, { k, at: c[c.length - 1][1 - axis], end: 1 }));
  ends.sort((a, b) => a.at - b.at);
  const mate = new Map();
  for (let i = 0; i + 1 < ends.length; i += 2) { mate.set(ends[i].k * 2 + ends[i].end, ends[i + 1]); mate.set(ends[i + 1].k * 2 + ends[i + 1].end, ends[i]); }
  const used = new Set();
  for (let k = 0; k < chains.length; k++) {
    if (used.has(k)) continue;
    const ring = [];
    let c = k;
    while (c !== undefined && !used.has(c)) { used.add(c); ring.push(...chains[c]); const m = mate.get(c * 2 + 1); c = m && m.end === 0 ? m.k : undefined; }
    if (ring.length > 2) out.push(ring);
  }
  return out;
}

const areas = ([x0, z0, x1, z1]) => [[[0, x0, -1]], [[0, x1, 1]], [[0, x0, 1], [0, x1, -1], [1, z0, -1]], [[0, x0, 1], [0, x1, -1], [1, z1, 1]]];

/** The same for a loose mesh (a stadium's roof or seats): { v, f } outside the hole. */
export function facesOutside({ v, f }, hole) {
  const out = { v: [], f: [] };
  for (let q = 0; q < f.length; q += 3) {
    const t0 = [0, 1, 2].map((k) => { const o = f[q + k] * 3; return [v[o], v[o + 2], v[o + 1]]; });
    for (const cuts of areas(hole)) {
      let t = t0;
      for (const [axis, at, sign] of cuts) t = clipFace(t, axis, at, sign);
      if (t.length < 3) continue;
      const n = out.v.length / 3;
      for (const [x, z, y] of t) out.v.push(x, y, z);
      for (let k = 1; k + 1 < t.length; k++) out.f.push(n, n + k, n + k + 1);
    }
  }
  return out;
}

/** b: one part; hole: [x0, z0, x1, z1]. -> parts outside it (none if it stands inside), their cut sides marked for buildWallArrays. */
export function outside(b, hole, sliver = 1) {
  const [x0, z0, x1, z1] = hole, out = [];
  const rings = b.w.map((r) => { const p = []; for (let q = 0; q < r.length; q += 3) p.push([r[q], r[q + 1], r[q + 2]]); return p; });
  for (const cuts of areas(hole)) {
    const v = [], f = [];
    let area = 0;
    for (let q = 0; q < b.f.length; q += 3) {
      let t = [0, 1, 2].map((k) => { const o = b.f[q + k] * 3; return [b.v[o], b.v[o + 2], b.v[o + 1]]; });
      for (const [axis, at, sign] of cuts) t = clipFace(t, axis, at, sign);
      if (t.length < 3) continue;
      const n = v.length / 3;
      for (const [x, z, y] of t) v.push(x, y, z);
      for (let k = 1; k + 1 < t.length; k++) { f.push(n, n + k, n + k + 1); area += Math.abs((t[k][0] - t[0][0]) * (t[k + 1][1] - t[0][1]) - (t[k][1] - t[0][1]) * (t[k + 1][0] - t[0][0])) / 2; }
    }
    if (area < sliver) continue;
    let w = rings;
    for (const [axis, at, sign] of cuts) w = clipRings(w, axis, at, sign);
    const here = (t) => cuts.every(([axis, at, sign]) => ((axis ? t.z : t.x) - at) * sign >= 0);
    out.push({ ...b, v, f, w: w.map((r) => r.flat()), tops: b.tops?.filter(here), cut: { x: [...(b.cut?.x || []), x0, x1], z: [...(b.cut?.z || []), z0, z1] } });
  }
  return out;
}

// Keep the crossing point on the edge where the spot takes over the wire.
export function cablesOutside(cables, hole) {
  if (!hole) return cables;
  const out = [];
  for (const cable of cables) {
    const p = cable.p;
    let chain = [];
    const finish = () => {
      if (chain.length >= 6) out.push({ ...cable, p: chain });
      chain = [];
    };
    for (let i = 0; i + 5 < p.length; i += 3) {
      const a = p.slice(i, i + 3), b = p.slice(i + 3, i + 6);
      const at = (t) => a.map((x, j) => x + (b[j] - x) * t);
      let enter = 0, exit = 1;
      for (const [axis, lo, hi] of [[0, hole[0], hole[2]], [2, hole[1], hole[3]]]) {
        const d = b[axis] - a[axis];
        if (d === 0) {
          if (a[axis] <= lo || a[axis] >= hi) exit = 0;
          continue;
        }
        const u = (lo - a[axis]) / d, v = (hi - a[axis]) / d;
        enter = Math.max(enter, Math.min(u, v));
        exit = Math.min(exit, Math.max(u, v));
      }
      if (!chain.length) chain.push(...a);
      if (enter >= exit) chain.push(...b);
      else {
        if (enter > 0) chain.push(...at(enter));
        finish();
        if (exit < 1) chain.push(...at(exit), ...b);
      }
    }
    finish();
  }
  return out;
}
