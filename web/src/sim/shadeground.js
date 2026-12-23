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
