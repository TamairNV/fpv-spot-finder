// How much of the sky the ground can't see: dark along the foot of walls and under trees, as one soft picture round you.
// Without it a house looks set down on the ground rather than standing in it. Pure; painted in tile.worker.js, used in terraindetail.js.
export const SHUT_SPAN = 512, SHUT_PX = 512;          // metres, dots

/** What shuts out the sky in a square, from its scene: { walls: [ax, az, bx, bz, height...], trees: [x, z, r...] } */
export function blockers(s) {
  const walls = [], trees = [];
  for (const b of s.b) {
    const h = b.eave - b.base;
    if (!(h > 1)) continue;
    for (const r of b.w) for (let q = 0; q + 2 < r.length; q += 3) { const o = (q + 3) % r.length; walls.push(r[q], r[q + 1], r[o], r[o + 1], h); }          // x, z, y a corner
  }
  for (const q of s.round || []) walls.push(q);          // tanks (tanks.js)
  for (const t of s.trees) if (t.r > 0.8) trees.push(t.x, t.z, t.r);
  return { walls: Float32Array.from(walls), trees: Float32Array.from(trees) };
}

const STEPS = [[1.15, 0.10], [0.8, 0.12], [0.5, 0.14], [0.26, 0.16], [0.1, 0.14]];       // share of the reach, how much darker

/** list: [{ x, z, walls, trees }] squares and where they are; paints white where the sky is shut out */
export function paintShut(g, list, x, z, px = SHUT_PX, span = SHUT_SPAN) {
  const k = px / span;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#000'; g.fillRect(0, 0, px, px);
  g.lineCap = 'round'; g.fillStyle = '#fff'; g.strokeStyle = '#fff';
  const low = [], high = [], half = span / 2 + 8;
  for (const t of list) {
    const w = t.walls, ox = t.x - x, oz = t.z - z;
    for (let q = 0; q + 4 < w.length; q += 5) {
      const ax = w[q] + ox, az = w[q + 1] + oz, bx = w[q + 2] + ox, bz = w[q + 3] + oz;
      if (Math.min(ax, bx) > half || Math.max(ax, bx) < -half || Math.min(az, bz) > half || Math.max(az, bz) < -half) continue;
      (w[q + 4] > 9 ? high : low).push(ax, az, bx, bz);
    }
  }
  g.setTransform(k, 0, 0, k, px / 2, px / 2);
  // one path for all: strokes that cross don't darken one another
  for (const [set, reach] of [[low, 4.5], [high, 10]]) for (const [f, a] of STEPS) {
    if (!set.length) break;
    g.globalAlpha = a; g.lineWidth = Math.max(1 / k, 2 * f * reach);
    g.beginPath(); for (let q = 0; q < set.length; q += 4) { g.moveTo(set[q], set[q + 1]); g.lineTo(set[q + 2], set[q + 3]); } g.stroke();
  }
  for (const [f, a] of [[1.05, 0.14], [0.75, 0.16], [0.4, 0.14]]) {
    g.globalAlpha = a; g.beginPath();
    for (const t of list) for (let q = 0; q + 2 < t.trees.length; q += 3) {
      const cx = t.trees[q] + t.x - x, cz = t.trees[q + 1] + t.z - z, r = t.trees[q + 2] * f;
      if (Math.abs(cx) < half + r && Math.abs(cz) < half + r) { g.moveTo(cx + r, cz); g.arc(cx, cz, r, 0, 6.2832); }
    }
    g.fill('nonzero');
  }
  g.globalAlpha = 1;
}

export const TURNS = 60;          // steps in a quarter turn
const YARD = [7, 26];          // metres of paving round a house, round a big building

/**
 * Where bare ground is a yard rather than earth: near walls, the more the higher they are. Two bytes a dot, laid out as paintShut's picture:
 * how much of a yard it is, and which way the nearest wall runs (a quarter turn in TURNS steps), for paving laid along it. Same list as paintShut.
 */
export function yards(list, x, z, px = SHUT_PX, span = SHUT_SPAN) {
  const out = new Uint8Array(px * px * 2), k = px / span, half = span / 2, last = new Float32Array(px * px).fill(1e9);
  // low walls and high ones apart: a high one further off can still count where a low one is nearer
  for (const high of [0, 1]) {
    const near = new Int32Array(px * px).fill(-1), W = [], reach = YARD[high] * k, most = reach + 2, best = new Float32Array(px * px).fill(most);          // and a bit past it: a dot's direction is read where its neighbour still shows
    for (const t of list) for (let q = 0; q + 4 < t.walls.length; q += 5) {
      const w = t.walls; if ((w[q + 4] > 9 ? 1 : 0) !== high) continue;
      const ax = (w[q] + t.x - x + half) * k, az = (w[q + 1] + t.z - z + half) * k, bx = (w[q + 2] + t.x - x + half) * k, bz = (w[q + 3] + t.z - z + half) * k;
      if (Math.min(ax, bx) > px + most || Math.max(ax, bx) < -most || Math.min(az, bz) > px + most || Math.max(az, bz) < -most) continue;
      W.push(ax, az, bx - ax, bz - az, 1 / Math.max(1e-6, (bx - ax) ** 2 + (bz - az) ** 2));
    }
    if (!W.length) continue;
    const tell = (n, i, j) => {
      if (n < 0 || i < 0 || j < 0 || i >= px || j >= px) return;
      const c = i * px + j; if (near[c] === n) return;
      const dx = j + 0.5 - W[n], dz = i + 0.5 - W[n + 1], t = Math.max(0, Math.min(1, (dx * W[n + 2] + dz * W[n + 3]) * W[n + 4])), d = Math.sqrt((dx - t * W[n + 2]) ** 2 + (dz - t * W[n + 3]) ** 2);
      if (d < best[c]) { best[c] = d; near[c] = n; }
    };
    for (let n = 0; n < W.length; n += 5) {
      const s = Math.max(1, Math.ceil(Math.hypot(W[n + 2], W[n + 3])));
      for (let q = 0; q <= s; q++) tell(n, Math.min(px - 1, Math.max(0, Math.floor(W[n + 1] + (W[n + 3] * q) / s))), Math.min(px - 1, Math.max(0, Math.floor(W[n] + (W[n + 2] * q) / s))));
    }
    // each dot hands the wall it knows on to its neighbours: down, then up again
    for (let i = 0; i < px; i++) { for (let j = 0; j < px; j++) { const n = near[i * px + j]; if (n >= 0) { tell(n, i, j + 1); tell(n, i + 1, j - 1); tell(n, i + 1, j); tell(n, i + 1, j + 1); } } for (let j = px - 1; j > 0; j--) tell(near[i * px + j], i, j - 1); }
    for (let i = px - 1; i >= 0; i--) { for (let j = px - 1; j >= 0; j--) { const n = near[i * px + j]; if (n >= 0) { tell(n, i, j - 1); tell(n, i - 1, j - 1); tell(n, i - 1, j); tell(n, i - 1, j + 1); } } for (let j = 0; j < px - 1; j++) tell(near[i * px + j], i, j + 1); }
    for (let c = 0; c < near.length; c++) if (near[c] >= 0) {
      const n = near[c];
      out[2 * c] = Math.max(out[2 * c], Math.round(255 * Math.min(1, Math.max(0, (1 - best[c] / reach) / 0.3))));
      if (best[c] < last[c]) { const turn = Math.atan2(W[n + 3], W[n + 2]) / (Math.PI / 2); last[c] = best[c]; out[2 * c + 1] = Math.round((turn - Math.floor(turn)) * TURNS) % TURNS; }
    }
  }
  return out;
}

const CELL = 2, BLUR = 4;          // metres a cell, cells to either side that count
const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };

/** How closed the canopy is over each dot of the shade picture (paintShut's, same list), 0..255. Pure. A row of street trees or a
 *  few in a park don't make a wood: it goes by how much of the 18 m round a place lies under crowns */
export function canopy(list, x, z, px, span) {
  // the cells lie on the ground, not on the picture: a place keeps its value when the picture moves on
  const n = Math.round(span / CELL) + 2, x0 = Math.floor((x - span / 2) / CELL) * CELL, z0 = Math.floor((z - span / 2) / CELL) * CELL, under = new Uint8Array(n * n);
  for (const t of list) for (let q = 0; q + 2 < t.trees.length; q += 3) {
    const cx = (t.trees[q] + t.x - x0) / CELL, cz = (t.trees[q + 1] + t.z - z0) / CELL, r = t.trees[q + 2] / CELL;
    for (let i = Math.max(0, Math.ceil(cz - r - 0.5)); i < n && i + 0.5 <= cz + r; i++) for (let j = Math.max(0, Math.ceil(cx - r - 0.5)); j < n && j + 0.5 <= cx + r; j++)
      if ((j + 0.5 - cx) ** 2 + (i + 0.5 - cz) ** 2 <= r * r) under[i * n + j] = 1;
  }
  // two passes of a running sum: rows, then columns. Past the edge counts as what's at the edge
  const run = (src, step, line) => {
    const out = new Float32Array(n * n), w = 2 * BLUR + 1, at = (l, k) => src[l * line + Math.min(n - 1, Math.max(0, k)) * step];
    for (let l = 0; l < n; l++) { let s = 0; for (let k = -BLUR; k <= BLUR; k++) s += at(l, k); for (let k = 0; k < n; k++) { out[l * line + k * step] = s / w; s += at(l, k + BLUR + 1) - at(l, k - BLUR); } }
    return out;
  };
  const share = run(run(under, 1, n), n, 1), out = new Uint8Array(px * px), k = span / px / CELL, dx = (x - span / 2 - x0) / CELL, dz = (z - span / 2 - z0) / CELL, C = (v) => Math.min(n - 1, Math.max(0, v));
  for (let i = 0; i < px; i++) for (let j = 0; j < px; j++) {
    const u = (j + 0.5) * k + dx - 0.5, v = (i + 0.5) * k + dz - 0.5, a = Math.floor(u), b = Math.floor(v), f = u - a, g = v - b;
    const s = (share[C(b) * n + C(a)] * (1 - f) + share[C(b) * n + C(a + 1)] * f) * (1 - g) + (share[C(b + 1) * n + C(a)] * (1 - f) + share[C(b + 1) * n + C(a + 1)] * f) * g;
    out[i * px + j] = Math.round(255 * smooth(0.4, 0.62, s));
  }
  return out;
}
