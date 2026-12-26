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

/** Roads and paths that share their line with a railway are left out: such a bridge has two floors (Newcastle's High Level Bridge), trains above and
 *  cars below, and only the upper one is drawn on. What crosses the rails or runs beside them stays. rail: that kind's number */
export function offRails(list, rail) {
  const lines = [], N = 4, LONG = 25;
  for (const r of list) if (r.kind === rail) for (let q = 2; q + 1 < r.p.length; q += 2) { const [a, b, c, d] = r.p.slice(q - 2, q + 2), l = Math.hypot(c - a, d - b); if (l > 0.1) lines.push([a, b, (c - a) / l, (d - b) / l, l, r.w / 2 + 0.8]); }
  if (!lines.length) return list;
  const on = (x, z, ux, uz) => lines.some(([a, b, dx, dz, l, near]) => { const t = (x - a) * dx + (z - b) * dz; return t > -1 && t < l + 1 && Math.abs(ux * dx + uz * dz) > 0.96 && Math.abs((x - a) * dz - (z - b) * dx) < near; });
  return list.flatMap((r) => {
    if (r.kind === rail || r.p.length < 4) return [r];
    const s = [];                                  // x, z, along, among the rails?
    for (let q = 2, at = 0; q + 1 < r.p.length; q += 2) {
      const [a, b, c, d] = r.p.slice(q - 2, q + 2), l = Math.hypot(c - a, d - b), n = Math.max(1, Math.ceil(l / N)); if (!(l > 0)) continue;
      const ux = (c - a) / l, uz = (d - b) / l;
      if (!s.length) s.push([a, b, 0, on(a, b, ux, uz)]);
      for (let i = 1; i <= n; i++) { const x = a + ((c - a) * i) / n, z = b + ((d - b) * i) / n; s.push([x, z, at + (l * i) / n, on(x, z, ux, uz)]); }
      at += l;
    }
    const all = s.length ? s[s.length - 1][2] : 0, out = []; let cut = false;
    for (let i = 0; i < s.length;) { let j = i; while (j + 1 < s.length && s[j + 1][3] === s[i][3]) j++; const l = s[j][2] - s[i][2], gone = s[i][3] && l >= Math.min(LONG, all * 0.7); if (gone) cut = true; else out.push([i, j]); i = j + 1; }
    if (!cut) return [r];
    const runs = out.reduce((m, [i, j]) => { const k = m[m.length - 1]; if (k && i === k[1] + 1) k[1] = j; else m.push([i, j]); return m; }, []);
    return runs.filter(([i, j]) => j > i).map(([i, j]) => ({ ...r, p: s.slice(i, j + 1).flatMap(([x, z]) => [x, z]) }));
  });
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
        const g = ground(u, w);
        s.push([u, w, Number.isFinite(y) ? (y > g - 1 && y < g ? g : y) : g, at + (l * i) / n, Number.isFinite(y)]);          // a ramp's foot runs into the ground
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

const LEVEL = 2, ROOM = 3.4, RAMP = 6;          // metres: a road this close to a deck's height where it begins goes over it; under less than this no car fits; a deck road starts this far before the deck

/** The map doesn't know every bridge: a road that is level with a deck where that begins and ends runs over it, not along the ground below.
 * list: ground strokes of a square `size` metres wide; top: deckTops(); ground(x, z) -> height. -> { low, over }: the strokes cut up, those that
 * belong on a deck in `over`; `shut` on the ones left with too little room for a car under a deck; feet: the ends of `over`, to be painted on the
 * ground too, as far as the ground still shows beside a low deck */
export function liftRoads(list, top, ground, size) {
  const low = [], over = [], feet = [], rim = size / 2 - 1.5;
  for (const r of list) {
    const s = [];                                  // x, z, along, how high the deck is above the ground (NaN without one), a corner of the stroke's own?
    let at = 0;
    for (let q = 0; q + 1 < r.p.length; q += 2) {
      const x = r.p[q], z = r.p[q + 1], l = q ? Math.hypot(x - r.p[q - 2], z - r.p[q - 1]) : 0, n = Math.max(1, Math.ceil(l / 2));
      for (let i = q ? 1 : n; i <= n; i++) { const u = q ? r.p[q - 2] + ((x - r.p[q - 2]) * i) / n : x, w = q ? r.p[q - 1] + ((z - r.p[q - 1]) * i) / n : z; s.push([u, w, at + (l * i) / n, top(u, w) - ground(u, w), i === n]); }
      at += l;
    }
    const mark = new Uint8Array(s.length);          // 1 onto the deck, 2 no room under it
    for (let a = 0; a < s.length; a++) {
      if (Number.isNaN(s[a][3])) continue;
      let b = a; while (b + 1 < s.length && !Number.isNaN(s[b + 1][3])) b++;
      const gaps = s.slice(a, b + 1).map((k) => k[3]), edge = (k) => (k === 0 || k === s.length - 1) && Math.max(Math.abs(s[k][0]), Math.abs(s[k][1])) > rim;
      const on = [a, b].map((k) => Math.abs(s[k][3]) < LEVEL), fine = [a, b].every((k, i) => on[i] || edge(k));
      const middle = a === 0 && b === s.length - 1 && fine && at > size * 0.7;          // under the deck from one side of the square to the other: it's the bridge's own road, and its ends are next door
      if (Math.max(...gaps) > 0.1) {          // any higher and the road's paint on the ground is under the deck
        if (fine && (on[0] || on[1] || middle)) for (let k = 0; k < s.length; k++) { if (s[k][2] > s[a][2] - RAMP && s[k][2] < s[b][2] + RAMP) mark[k] = 1; }
        else for (let k = a; k <= b; k++) if (s[k][3] > 0.6 && s[k][3] < ROOM && !mark[k]) mark[k] = 2;
      }
      a = b;
    }
    if (!mark.some(Boolean)) { low.push(r); continue; }
    for (let a = 0; a < s.length - 1;) {
      const kind = Math.max(mark[a], mark[a + 1]) === 2 && mark[a] !== 1 && mark[a + 1] !== 1 ? 2 : mark[a] === 1 && mark[a + 1] === 1 ? 1 : 0;
      let b = a + 1;
      while (b < s.length - 1 && (Math.max(mark[b], mark[b + 1]) === 2 && mark[b] !== 1 && mark[b + 1] !== 1 ? 2 : mark[b] === 1 && mark[b + 1] === 1 ? 1 : 0) === kind) b++;
      const p = Float32Array.from(s.slice(a, b + 1).filter((k, i) => i === 0 || i === b - a || k[4]).flatMap((k) => [k[0], k[1]]));
      if (kind === 1) {
        const flat = (k) => !(s[k][3] > 0.6);
        let c = a, d = b; while (c < b && flat(c + 1)) c++; while (d > a && flat(d - 1)) d--;
        for (const [i, j] of c >= b ? [[a, b]] : [[a, c], [d, b]]) if (j > i) feet.push({ ...r, p: Float32Array.from(s.slice(i, j + 1).flatMap((k) => [k[0], k[1]])) });
        over.push({ ...r, p });
      } else low.push(kind ? { ...r, p, shut: true } : { ...r, p });
      a = b;
    }
  }
  return { low, over, feet };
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
  const out = [], boxes = low.map(({ p }) => { let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity; for (let q = 0; q < p.length; q += 2) { a = Math.min(a, p[q]); b = Math.max(b, p[q]); c = Math.min(c, p[q + 1]); d = Math.max(d, p[q + 1]); } return [a - 1, b + 1, c - 1, d + 1]; });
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
      if (m.length && low.some((g, i) => { const w = boxes[i]; if (m[0] < w[0] || m[0] > w[1] || m[1] < w[2] || m[1] > w[3]) return false; const e = nearest(g, m[0], m[1]), c = nearest(r, m[0], m[1]); return e.d < 0.8 && Math.abs(e.dx * c.dx + e.dz * c.dz) > ALONG; })) return;          // so short a bridge that the road never left the ground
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
