// Where roads run over bridges, for the cars on the move: how high the deck is under them and where they meet the roads on the
// ground (docs/world-contract.md, `bd`). Pure; heights come out of the worker with the square, the joining is done as squares arrive.
const STEP = 6, STEEP = 0.3, CRACK = 13, BARE = 18;          // metres between heights; no road is steeper; a gap in a deck this short is only in the model;
                                                  // this far from a deck and from its ends the road has no bridge to run over
const JOIN = 1.5, ALONG = 0.9;                    // how close the two lines run where they meet, and how much alike (cosine)

/** (x, z, near) -> height of the deck there, NaN without one: the highest, or the one closest to the height `near`. br: a scene's bridge parts, metres */
export function deckTops(br) {
  const t = [];
  for (const { k, v, f } of br || []) if (k === 'deck') for (let q = 0; q < f.length; q += 3) {
    const [a, b, c] = [f[q] * 3, f[q + 1] * 3, f[q + 2] * 3], bx = v[b] - v[a], bz = v[b + 2] - v[a + 2], cx = v[c] - v[a], cz = v[c + 2] - v[a + 2], d = bx * cz - bz * cx;
    if (d < -1e-6) t.push([v[a], v[a + 1], v[a + 2], bx, v[b + 1] - v[a + 1], bz, cx, v[c + 1] - v[a + 1], cz, d]);          // facing up
  }
  return (x, z, near = Infinity) => {
    let top = NaN;
    for (const [ax, ay, az, bx, by, bz, cx, cy, cz, d] of t) {
      const px = x - ax, pz = z - az, p = (px * cz - pz * cx) / d, q = (bx * pz - bz * px) / d;
      if (p < -1e-3 || q < -1e-3 || p + q > 1.001) continue;
      const y = ay + p * by + q * cy;
      if (!(top === top) || (near === Infinity ? y > top : Math.abs(y - near) < Math.abs(top - near))) top = y;
    }
    return top;
  };
}

/** Strokes with a height at every point, y; broken where the bridge isn't there to carry a car. ground: NaN over water */
export function overDecks(list, top, ground) {
  const out = [];
  for (const r of list) {
    const s = [];                                  // x, z, height, along, on a deck?
    let at = 0;
    for (let q = 0; q + 1 < r.p.length; q += 2) {
      const x = r.p[q], z = r.p[q + 1], l = q ? Math.hypot(x - r.p[q - 2], z - r.p[q - 1]) : 0, n = Math.max(1, Math.ceil(l / STEP));
      for (let i = q ? 1 : n; i <= n; i++) {
        const was = s[s.length - 1]?.[2], u = q ? r.p[q - 2] + ((x - r.p[q - 2]) * i) / n : x, w = q ? r.p[q - 1] + ((z - r.p[q - 1]) * i) / n : z, y = top(u, w, Number.isFinite(was) ? was : undefined);          // a road stays on its own deck where another crosses over it
        s.push([u, w, Number.isFinite(y) ? y : ground(u, w), at + (l * i) / n, Number.isFinite(y)]);
      }
      at += l;
    }
    for (let a = 0; a < s.length; a++) if (s[a][4] && a + 1 < s.length && !s[a + 1][4]) {
      let b = a + 1; while (b < s.length && !s[b][4]) b++;
      if (b < s.length && s[b][3] - s[a][3] <= CRACK) for (let k = a + 1; k < b; k++) s[k][2] = s[a][2] + ((s[b][2] - s[a][2]) * (s[k][3] - s[a][3])) / (s[b][3] - s[a][3]);
    }
    let last = 0;
    for (let k = 0; k < s.length; k++) { if (s[k][4]) last = s[k][3]; s[k][5] = s[k][3] - last; }
    last = at;
    for (let k = s.length - 1; k >= 0; k--) { if (s[k][4]) last = s[k][3]; if (Math.min(s[k][5], last - s[k][3]) > BARE) s[k][2] = NaN; }
    let run = [];
    const end = () => { if (run.length > 1) out.push({ ...r, p: Float32Array.from(run.flatMap((k) => [k[0], k[1]])), y: Float32Array.from(run, (k) => k[2]) }); run = []; };
    for (const k of s) {
      const was = run[run.length - 1];
      if (!Number.isFinite(k[2])) { end(); continue; }
      if (was && Math.abs(k[2] - was[2]) > STEEP * Math.max(1, k[3] - was[3])) end();
      run.push(k);
    }
    end();
  }
  return out;
}

function nearest({ p }, x, z) {
  let best = { d: Infinity }, at = 0;
  for (let q = 0; q + 3 < p.length; q += 2) {
    const dx = p[q + 2] - p[q], dz = p[q + 3] - p[q + 1], l = Math.hypot(dx, dz) || 1e-6, t = Math.max(0, Math.min(1, ((x - p[q]) * dx + (z - p[q + 1]) * dz) / (l * l)));
    const d = Math.hypot(x - p[q] - t * dx, z - p[q + 1] - t * dz);
    if (d < best.d) best = { d, s: at + t * l, dx: dx / l, dz: dz / l };
    at += l;
  }
  return best;
}

function part(r, a, b) {                          // from a to b metres along it
  const p = [], y = [], n = r.y.length;
  let at = 0;
  for (let i = 0; i + 1 < n; i++) {
    const [x, z, u, w] = r.p.slice(i * 2, i * 2 + 4), l = Math.hypot(u - x, w - z), put = (t) => { p.push(x + (u - x) * t, z + (w - z) * t); y.push(r.y[i] + (r.y[i + 1] - r.y[i]) * t); };
    if (l > 0 && at + l > a && at < b) { if (!p.length) put(Math.max(0, (a - at) / l)); put(Math.min(1, (b - at) / l)); }
    at += l;
  }
  return { p, y, length: at };
}

/** The deck strokes cut back to where no road on the ground runs along them, each end that meets one put exactly on its end.
 * The map's bridge and ours don't end in the same place, so the two overlap (roads.py). -> [{ ..., up: true, p, y, on: [bool, bool] }] */
export function joinDecks(low, high) {
  const ends = [];
  for (const { p } of low) for (const [i, k] of [[0, 2], [p.length - 2, p.length - 4]]) {
    const l = Math.hypot(p[k] - p[i], p[k + 1] - p[i + 1]); if (l > 0) ends.push([p[i], p[i + 1], (p[k] - p[i]) / l, (p[k + 1] - p[i + 1]) / l]);
  }
  const out = [];
  for (const r of high) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let q = 0; q < r.p.length; q += 2) { x0 = Math.min(x0, r.p[q]); x1 = Math.max(x1, r.p[q]); z0 = Math.min(z0, r.p[q + 1]); z1 = Math.max(z1, r.p[q + 1]); }
    const at = [];                                 // the ground road begins (+1) or stops (-1) here, going along the deck
    for (const [x, z, dx, dz] of ends) {
      if (x < x0 - JOIN || x > x1 + JOIN || z < z0 - JOIN || z > z1 + JOIN) continue;
      const m = nearest(r, x, z); if (m.d > JOIN) continue;
      const c = dx * m.dx + dz * m.dz; if (Math.abs(c) > ALONG) at.push({ s: m.s, by: Math.sign(c), x, z });
    }
    at.sort((a, b) => (Math.abs(a.s - b.s) < 0.5 ? b.by - a.by : a.s - b.s));
    let depth = 0, least = 0;
    for (const e of at) least = Math.min(least, (depth += e.by));
    depth = -least;
    const whole = part(r, 0, Infinity).length;
    let from = depth ? null : { s: 0 };
    const add = (a, b) => {
      if (b.s - a.s < (a.x !== undefined && b.x !== undefined ? 0.3 : 4)) return;
      const { p, y } = part(r, a.s, b.s), n = p.length;
      const m = part(r, (a.s + b.s) / 2, b.s + 0.01).p;
      if (m.length && low.some((g) => { const e = nearest(g, m[0], m[1]), c = nearest(r, m[0], m[1]); return e.d < 0.8 && Math.abs(e.dx * c.dx + e.dz * c.dz) > ALONG; })) return;          // so short a bridge that the road never left the ground
      if (a.x !== undefined) { p[0] = a.x; p[1] = a.z; }
      if (b.x !== undefined) { p[n - 2] = b.x; p[n - 1] = b.z; }
      out.push({ ...r, up: true, p, y, on: [a.x !== undefined, b.x !== undefined] });
    };
    for (const e of at) {
      const was = depth; depth += e.by;
      if (was === 0 && depth > 0 && from) { add(from, e); from = null; } else if (was > 0 && depth === 0) from = e;
    }
    if (from) add(from, { s: whole });
  }
  return out;
}
