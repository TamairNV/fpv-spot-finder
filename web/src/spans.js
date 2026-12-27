// What a drawn bridge fills, per preview cell: heights from and to (metres, as the 3D view counts them). Line clearance,
// the simulator's radio and the signal planner all ask here, so open air under a deck is open to all of them.
const HARD = 7;
export const DECK = 6, DECK_T = 2.5;       // old scene files: the preview's own deck, this thick

const BEAMS = new Set(['steel', 'green', 'blue', 'timber', 'gantry']);          // open work: stops a quad, not a radio
const AT = [-0.31, 0.02, 0.34];            // sample points in a cell (fraction of it), off the edges triangles share

function cross(parts, n, res, half) {
  const hits = new Map();                  // sample point -> [height, facing up] ...
  for (const { k: kind, v, f } of parts) {
    for (let t = 0; t < f.length; t += 3) {
      const [a, b, c] = [f[t] * 3, f[t + 1] * 3, f[t + 2] * 3];
      const ax = v[a], az = v[a + 2], bx = v[b] - ax, bz = v[b + 2] - az, cx = v[c] - ax, cz = v[c + 2] - az;
      const d = bx * cz - bz * cx;
      if (Math.abs(d) < 1e-6) continue;    // upright
      const lo = (p, q, r) => Math.max(0, Math.floor((Math.min(p, q, r) + half) / res)), hi = (p, q, r) => Math.min(n - 1, Math.floor((Math.max(p, q, r) + half) / res));
      for (let i = lo(az, v[b + 2], v[c + 2]); i <= hi(az, v[b + 2], v[c + 2]); i++) {
        for (let j = lo(ax, v[b], v[c]); j <= hi(ax, v[b], v[c]); j++) {
          for (let s = 0; s < 9; s++) {
            const x = (j + 0.5 + AT[s % 3]) * res - half - ax, z = (i + 0.5 + AT[(s / 3) | 0]) * res - half - az;
            const p = (x * cz - z * cx) / d, q = (bx * z - bz * x) / d;
            if (p < 0 || q < 0 || p + q > 1) continue;
            const key = (i * n + j) * 9 + s, y = v[a + 1] + p * (v[b + 1] - v[a + 1]) + q * (v[c + 1] - v[a + 1]);
            if (!hits.has(key)) hits.set(key, []);
            hits.get(key).push([y, d < 0, kind === 'deck']);
          }
        }
      }
    }
  }
  return hits;
}

/** Does a thing h metres high on ground at g reach into a deck over cell k? Then it's no tree or bush but the bridge itself, as the laser saw it, or grows through the road */
export const pokes = (spans, k, g, h) => Boolean(spans?.get(k)?.some(([from, to]) => to > g + 1 && g + h > from - 0.2));

/** Map: cell -> [[from, to, beam?], ...]; beams (arches, hangers) stop a quad, not a radio. Null without a bridge. */
export function bridgeSpans(scene, n, res, half) {
  const br = scene?.br?.filter((r) => !['quay', 'platform', 'edge'].includes(r.k));          // a quay is ground with an edge: nothing is under it
  if (!br?.length) return null;
  const out = new Map();
  for (const beam of [false, true]) {
    for (const [key, h] of cross(br.filter((r) => BEAMS.has(r.k) === beam), n, res, half)) {
      h.sort((a, b) => b[0] - a[0]);
      const k = Math.floor(key / 9);
      if (!out.has(k)) out.set(k, []);
      const list = out.get(k);
      const put = (lo, hi) => {
        const same = list.find((s) => s[2] === beam && lo <= s[1] + 0.3 && hi >= s[0] - 0.3);
        if (same) { same[0] = Math.min(same[0], lo); same[1] = Math.max(same[1], hi); } else list.push([lo, hi, beam]);
      };
      let deep = 0, top = 0, rail = false;
      for (const [y, up, deck] of h) {
        if (up) {
          if (deck && rail) { rail = false; continue; }        // a parapet stands on its deck: one thing, one way out
          if (!deep++) { top = y; rail = !deck; }
        } else if (deep && !--deep) put(y, top);
      }
      if (deep) put(top - 1, top);
    }
  }
  return out;
}

/** The top of the drawn bridge over cell k that's in the way at height y (-Infinity: none is). */
export function spanTop(grid, k, y = Infinity, beams = false) {
  let top = -Infinity;
  for (const [lo, hi, beam] of grid.spans?.get(k) || []) if ((beams || !beam) && lo < y && hi > top) top = hi;
  return top;
}

/** The top of everything else there. An old file's deck counts here, with open air under it. */
export function ownTop(grid, k, y = Infinity) {
  const ground = grid.g[k], own = grid.h[k] >= 0.75 ? ground + grid.h[k] : ground, spans = grid.spans?.get(k);
  if (!spans) return grid.cls[k] === DECK && y < own - DECK_T ? ground : own;
  // the preview has the bridge itself as one tall thing: that part is replaced by what was measured
  return grid.cls[k] === DECK || (grid.cls[k] === HARD && spans.some((s) => !s[2] && Math.abs(s[1] - own) < 2.5)) ? ground : own;
}

/** The top of what stands in cell k for something at height y: under a deck that's the ground. */
export const topFor = (grid, k, y = Infinity, beams = false) => Math.max(ownTop(grid, k, y), spanTop(grid, k, y, beams));
