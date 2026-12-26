// Where street lamps stand. The map has next to none, so they're put where British streets have them: beside every road with pavements,
// some thirty metres apart, from side to side. A guess, then; none stands in a building, a tree or water, or in the way of the spot's line. Pure.
export const APART = 31, CLOSE = 17;          // metres from lamp to lamp along a street, and the least there is between any two

/** Where a square's lamps stand, by its roads (roads.js strokes()), metres from its middle: [{ x, z, dx, dz: towards the road, h }] */
export function lampsAlong(roads, size) {
  const lit = roads.filter((r) => r.kind <= 1 && r.pave), out = [];
  if (!lit.length) return out;
  const tar = roads.filter((r) => r.kind < 3), grid = new Map();
  const onRoad = (x, z) => tar.some(({ w, p }) => {
    for (let q = 0; q + 3 < p.length; q += 2) {
      const dx = p[q + 2] - p[q], dz = p[q + 3] - p[q + 1], t = Math.max(0, Math.min(1, ((x - p[q]) * dx + (z - p[q + 1]) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - p[q] - t * dx, z - p[q + 1] - t * dz) < w / 2 + 0.3) return true;
    }
    return false;
  });
  const cell = (x, z) => [Math.floor(x / CLOSE), Math.floor(z / CLOSE)];
  const crowded = (x, z) => { const [a, b] = cell(x, z); for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (const o of grid.get(`${a + i},${b + j}`) || []) if (Math.hypot(o.x - x, o.z - z) < CLOSE) return true; return false; };
  for (const { w, p, ring } of lit) {
    let next = APART / 2, side = 1, gone = 0;
    for (let q = 0; q + 3 < p.length; q += 2) {
      const dx = p[q + 2] - p[q], dz = p[q + 3] - p[q + 1], l = Math.hypot(dx, dz);
      if (l < 0.01) continue;
      for (; next < gone + l; next += APART) {
        const t = (next - gone) / l, nx = (-dz / l) * side, nz = (dx / l) * side, x = p[q] + dx * t + nx * (w / 2 + 0.75), z = p[q + 1] + dz * t + nz * (w / 2 + 0.75);
        side = -side;
        if (ring && side < 0) continue;          // that one was on the island
        if (Math.abs(x) > size / 2 || Math.abs(z) > size / 2 || crowded(x, z) || onRoad(x, z)) continue;
        const o = { x, z, dx: -nx, dz: -nz, h: w > 6.5 ? 8 : 6 }, k = cell(x, z).join();
        out.push(o); grid.has(k) ? grid.get(k).push(o) : grid.set(k, [o]);
      }
      gone += l;
    }
  }
  return out;
}


/** Of those the ones with room to stand. walls: [x0, z0, x1, z1, height, ...]; trees: [{ x, z }]; bad(x, z): water, railway */
export function withRoom(lamps, { walls = [], trees = [], bad = null }) {
  const at = new Map(), key = (x, z) => Math.floor(x / 8) * 4099 + Math.floor(z / 8), put = (x, z, o) => { for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) { const k = key(x + i * 8, z + j * 8); at.has(k) ? at.get(k).add(o) : at.set(k, new Set([o])); } };
  lamps.forEach((l) => { l.no = Boolean(bad?.(l.x, l.z)); put(l.x, l.z, l); });
  for (const { x, z } of trees) for (const l of at.get(key(x, z)) || []) if (Math.hypot(l.x - x, l.z - z) < 1) l.no = true;
  for (let q = 0; q + 4 < walls.length; q += 5) {
    const [a, b, c, d] = [walls[q], walls[q + 1], walls[q + 2], walls[q + 3]], dx = c - a, dz = d - b, L = dx * dx + dz * dz || 1, n = Math.ceil(Math.sqrt(L) / 8);
    for (let k = 0; k <= n; k++) for (const l of at.get(key(a + (dx * k) / Math.max(1, n), b + (dz * k) / Math.max(1, n))) || []) {
      const t = Math.max(0, Math.min(1, ((l.x - a) * dx + (l.z - b) * dz) / L)); if (Math.hypot(l.x - a - t * dx, l.z - b - t * dz) < 0.7) l.no = true;
    }
  }
  return lamps.filter((l) => !l.no);
}

/** What there is to hit of a lamp post: its pole, the arm over the road and the head at its end (lampPost() in nightfall.js). y: its foot */
export function lampBoxes(l, y) {
  const k = l.h / 8, out = [l.x - 0.12, y, l.z - 0.12, l.x + 0.12, y + l.h, l.z + 0.12];
  for (const [at, r, y0, y1] of [[0.24, 0.12, 7.92, 8.04], [0.46, 0.12, 7.94, 8.06], [0.68, 0.12, 7.96, 8.08], [0.99, 0.13, 7.99, 8.1], [1.18, 0.13, 7.99, 8.1], [1.37, 0.13, 7.99, 8.1]]) {
    const x = l.x + l.dx * at * k, z = l.z + l.dz * at * k; out.push(x - r * k, y + y0 * k, z - r * k, x + r * k, y + y1 * k, z + r * k);
  }
  return out;
}

/** Is there a stretch of this path within `reach` of a lamp? path: [{ x, z }] */
export const inTheWay = (l, path, reach = 2.2) => path.some(({ x, z }) => Math.hypot(x - l.x, z - l.z) < reach);
