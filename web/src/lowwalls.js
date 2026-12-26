// Walls, fences and hedges stand on the ground, and some are taller than the bridge over them is high: a retaining wall came up through the
// road. Under a deck they stop below it; where there's no room under it they're gone. Pure.
import { deckTops } from './sim/deckroads.js';

const CLEAR = 1.2, LEAST = 0.6, STEP = 1, DIPS = 2.5;          // metres: from a deck's top down to what may stand under it; lower than this isn't worth drawing; between looks

/** tight in what comes back: its top must follow the ground, there's a deck close above (overDips in scene3d.js lifts it up to DIPS).
 * bars: [{k, h, p: [x, z, ...]}] in metres; br: the scene's bridge parts; ground(x, z) -> height. The same list if nothing is too tall */
export function lowWalls(bars, br, ground) {
  const decks = (br || []).filter((b) => b.k === 'deck');
  if (!bars?.length || !decks.length) return bars;
  const box = decks.map(({ v }) => { let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity; for (let q = 0; q < v.length; q += 3) { a = Math.min(a, v[q]); c = Math.max(c, v[q]); b = Math.min(b, v[q + 2]); d = Math.max(d, v[q + 2]); } return [a, b, c, d]; });
  const near = (x0, z0, x1, z1) => decks.filter((_, i) => box[i][0] < x1 && box[i][2] > x0 && box[i][1] < z1 && box[i][3] > z0);
  const out = []; let changed = false;
  for (const bar of bars) {
    const xs = bar.p.filter((_, q) => q % 2 === 0), zs = bar.p.filter((_, q) => q % 2), over = near(Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs));
    if (!over.length) { out.push(bar); continue; }
    const top = deckTops(over), pts = []; let tight = false;
    for (let q = 0; q < bar.p.length; q += 2) {
      const x = bar.p[q], z = bar.p[q + 1], n = q ? Math.max(1, Math.ceil(Math.hypot(x - bar.p[q - 2], z - bar.p[q - 1]) / STEP)) : 1;
      for (let i = q ? 1 : n; i <= n; i++) {
        const u = q ? bar.p[q - 2] + ((x - bar.p[q - 2]) * i) / n : x, w = q ? bar.p[q - 1] + ((z - bar.p[q - 1]) * i) / n : z, g = ground(u, w), room = top(u, w, g) - g;          // the lowest deck over it
        pts.push([u, w, i === n, room > 0.1 && room < bar.h + CLEAR ? Math.max(0, room - CLEAR) : bar.h, room > -0.5 && room <= 0.1]);          // NaN, no deck: as high as it is
        if (room > 0.1 && room < bar.h + CLEAR + DIPS) tight = true;
      }
    }
    // where the deck comes down to the ground there's no room either; one that is level with it all along takes nothing away
    for (const step of [1, -1]) for (let k = step > 0 ? 1 : pts.length - 2; k >= 0 && k < pts.length; k += step) if (pts[k][4] && pts[k - step][3] < LEAST) pts[k][3] = 0;
    if (pts.every((s) => s[3] === bar.h)) { out.push(tight ? { ...bar, tight } : bar); changed ||= tight; continue; }
    changed = true;
    // a stretch between two looks is as low as the lower of them
    for (let a = 0; a + 1 < pts.length;) {
      const full = (k) => pts[k][3] === bar.h && pts[k + 1][3] === bar.h;
      let b = a, h = bar.h; const f = full(a);
      do { h = Math.min(h, pts[b][3], pts[b + 1][3]); b++; } while (b + 1 < pts.length && full(b) === f && (f || Math.abs(Math.min(pts[b][3], pts[b + 1][3]) - h) < 0.5));
      if (h >= LEAST) out.push({ ...bar, tight, h, p: pts.slice(a, b + 1).filter((s, i) => i === 0 || i === b - a || s[2]).flatMap((s) => [s[0], s[1]]) });
      a = b;
    }
  }
  return changed ? out : bars;
}
