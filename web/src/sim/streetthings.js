// What stands on the pavements: bins, benches, planters, post boxes and phone boxes in town, bus shelters along main roads. The map has none of
// them, so where they stand is a guess that keeps clear of roads, walls, trees, lamps and drives. Drawn and hit as stations.js' things are. Pure.
import { MAJOR, MINOR } from './roads.js';
import { BENCH, BIN, BUS, PHONE, PLANTER, POST, SHELTER } from './stations.js';

const STEP = 9, APART = 5, STOPS = 260;               // metres: from one place to the next, least between two things, least between two bus shelters
const MIX = [[BIN, 0.2], [BENCH, 0.18], [PLANTER, 0.13], [POST, 0.025], [PHONE, 0.012]];          // the rest of the places stay empty
const ROOM = { [BIN]: 0.7, [BENCH]: 1.3, [PLANTER]: 1.1, [POST]: 0.7, [PHONE]: 1, [SHELTER]: 2.5, [BUS]: 0.6 };
const luck = (x, z, k) => { const v = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453; return v - Math.floor(v); };

const toSegment = (x, z, ax, az, bx, bz) => { const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1))); return Math.hypot(x - ax - dx * t, z - az - dz * t); };
const toLine = (x, z, p) => { let d = Infinity; for (let q = 0; q + 3 < p.length; q += 2) d = Math.min(d, toSegment(x, z, p[q], p[q + 1], p[q + 2], p[q + 3])); return d; };

/**
 * roads: a square's strokes (roads.js); town(x, z): is this a shopping street; walls: [x0, z0, x1, z1, height, ...]; trees: [{ x, z }]; round: parked
 * cars and bushes, [{ x, z, r }]; lines: fences and the like, [{ p }]; bad(x, z): water, railway, drive; ground(x, z). Returns { things: as stationThings() with street: true, slabs: [polygon] }
 */
export function streetThings(roads, size, { town, walls = [], trees = [], lamps = [], round = [], lines = [], bad = () => false, ground }) {
  const things = [], slabs = [], lit = roads.filter((r) => (r.kind === MAJOR || r.kind === MINOR) && r.pave && !r.shut), tar = roads.filter((r) => r.kind < 3), edge = size / 2 - 3;
  const free = (x, z, r, on, own = null) => {          // own: the shelter a pole belongs to
    if (Math.abs(x) > edge || Math.abs(z) > edge || bad(x, z)) return false;
    if (things.some((o) => o !== own && Math.hypot(o.x - x, o.z - z) < Math.max(APART, r + ROOM[o.what])) || lamps.some((o) => Math.hypot(o.x - x, o.z - z) < r + 0.5) || trees.some((o) => Math.hypot(o.x - x, o.z - z) < r + 0.5) || round.some((o) => Math.hypot(o.x - x, o.z - z) < r + o.r)) return false;
    for (let q = 0; q + 4 < walls.length; q += 5) if (toSegment(x, z, walls[q], walls[q + 1], walls[q + 2], walls[q + 3]) < r) return false;
    return !lines.some((l) => toLine(x, z, l.p) < r) && !tar.some((o) => toLine(x, z, o.p) < o.w / 2 + (o === on ? 0.15 : r));
  };
  const along = (r, step, from, each) => {
    let gone = 0, next = from;
    for (let q = 0; q + 3 < r.p.length; q += 2) {
      const dx = r.p[q + 2] - r.p[q], dz = r.p[q + 3] - r.p[q + 1], l = Math.hypot(dx, dz); if (l < 0.01) continue;
      for (; next < gone + l; next += step) { const t = (next - gone) / l; each(r.p[q] + dx * t, r.p[q + 1] + dz * t, dx / l, dz / l); }
      gone += l;
    }
  };
  // bus shelters first: they need the most room. At the back of the pavement, open to the road
  for (const r of lit) if (r.kind === MAJOR) along(r, 40, 20, (x, z, ux, uz) => {
    const s = r.ring || luck(x, z, 1) >= 0.5 ? -1 : 1, nx = -uz * s, nz = ux * s, off = r.w / 2 + 2.7, X = x + nx * off, Z = z + nz * off;
    if (luck(x, z, 2) > 0.3 || things.some((o) => o.what === SHELTER && Math.hypot(o.x - X, o.z - Z) < STOPS) || !free(X, Z, ROOM[SHELTER], r)) return;
    const y = ground(X, Z), corner = (a, b) => [X + ux * a - nx * b, Z + uz * a - nz * b];
    if ([[-2.3, -0.8], [2.3, -0.8], [2.3, 1.9], [-2.3, 1.9]].some(([a, b]) => Math.abs(ground(...corner(a, b)) - y) > 0.22)) return;
    const stop = { what: SHELTER, x: X, z: Z, y, a: Math.atan2(-nz, -nx), name: '', long: 0, street: true }; things.push(stop);
    slabs.push([[-2.5, -0.95], [2.5, -0.95], [2.5, 1.2], [-2.5, 1.2]].flatMap(([p, q]) => corner(p, q)));
    // the pole at one end of it, by the kerb; its sign sticks out across the pavement, to be read from the road
    for (const e of [3.4, -3.4]) {
      const bx = x + nx * (r.w / 2 + 0.45) + ux * e, bz = z + nz * (r.w / 2 + 0.45) + uz * e;
      if (free(bx, bz, 0.4, r, stop)) { things.push({ what: BUS, x: bx, z: bz, y: ground(bx, bz), a: Math.atan2(nz, nx), name: '', long: 0, street: true }); break; }
    }
  });
  for (const r of lit) for (const s of r.ring ? [-1] : [1, -1]) along(r, STEP, s > 0 ? 4 : 8, (x, z, ux, uz) => {
    if (!town(x, z)) return;
    let k = luck(x, z, 3 + s), what = -1; for (const [w, share] of MIX) { if (k < share) { what = w; break; } k -= share; }
    if (what < 0) return;
    const nx = -uz * s, nz = ux * s, off = r.w / 2 + (what === BENCH || what === PLANTER || what === PHONE ? 0.62 : 0.42), X = x + nx * off, Z = z + nz * off;
    if (!free(X, Z, ROOM[what], r)) return;
    things.push({ what, x: X, z: Z, y: ground(X, Z), a: Math.atan2(nz, nx), name: '', long: 0, street: true });          // they look at the shops
  });
  return { things, slabs };
}
