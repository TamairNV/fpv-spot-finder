// Where to stand for a line: every few metres of the 3D tile that a person could stand on gets a score
// from the video link along the whole line (signal.js, the same model as the Signal planner), how much
// of the line they can see, and how far away the quad gets (the CAA wants it kept in sight).
// Pure: no DOM, no THREE, so it runs in stand.worker.js and in the tests.
// Grid = the 3D preview's decoded grid { w, res, cls, h, g }; x = east, z = -north, metres from the centre.
import { linkMargin, knifeEdgeDb, fresnelV, foliageDb, GREEN_DB } from './signal.js';
import { facingLine } from './linesignal.js';
import { HARD } from './previewcls.js';

const GROUND = 0, WATER = 1, ROAD = 2, PATH = 3, TREE = 4, BUILDING = 5, DECK = 6;
const OBJ_MIN = 0.75;        // object heights below this are ground clutter (pathSamples ignores them too)
const MAX_STEPS = 60;        // samples per ray, as pathSamples
export const EYE = 1.7;
export const CLEAR_OF_LINE_M = 5;
export const DEDUPE_M = 15;
export const VLOS_M = 300;
export const ROAD_EDGE_M = 2;
export const MAX_STATIONS = 48;
export const FLOOR = 0.3;    // below this nowhere is worth suggesting
// The mix, shown to the pilot as three plain numbers: strong signal %, line in sight %, distance.
export const WEIGHTS = { signal: 0.5, sight: 0.3, near: 0.2 };

export function cellIndex(grid, x, z) {
  const n = grid.w, half = (n * grid.res) / 2;
  const j = Math.floor((x + half) / grid.res), i = Math.floor((z + half) / grid.res);
  if (i < 0 || j < 0 || i >= n || j >= n) return -1;
  return i * n + j;
}

function nearRoadEdge(grid, k) {
  const n = grid.w, r = Math.max(1, Math.round(ROAD_EDGE_M / grid.res));
  const i0 = Math.floor(k / n), j0 = k % n;
  for (let di = -r; di <= r; di++) {
    for (let dj = -r; dj <= r; dj++) {
      const i = i0 + di, j = j0 + dj;
      if (i < 0 || j < 0 || i >= n || j >= n) continue;
      if (grid.cls[i * n + j] !== ROAD) return true;
    }
  }
  return false;
}

// Could a person stand here? Paths and open ground (not under a bush or a wall), bridge decks, and the
// edge of a road; never water, trees, buildings or hard things, nor a no-go legal zone.
export function standable(grid, x, z, legalAt = null) {
  const k = cellIndex(grid, x, z);
  if (k < 0) return false;
  const c = grid.cls[k] === HARD ? HARD : grid.cls[k];
  let ok;
  if (c === GROUND || c === PATH) ok = !(grid.h[k] >= OBJ_MIN);
  else if (c === DECK) ok = true;
  else if (c === ROAD) ok = !(grid.h[k] >= OBJ_MIN) && nearRoadEdge(grid, k);
  else ok = false;   // WATER, TREE, BUILDING, HARD
  if (ok && legalAt && legalAt(x, z)) ok = false;
  return ok;
}

// The pilot's eye at (x, z): on the deck for a bridge, else on the ground.
function eyeAt(grid, k) {
  return grid.g[k] + (grid.cls[k] === DECK && grid.h[k] >= OBJ_MIN ? grid.h[k] : 0) + EYE;
}

// Link margin from pilot to target, exactly as linkMargin(settings, pilot, target, pathSamples(...)),
// without building the sample array; also says whether something solid (not a tree) blocks the view.
export function marginTo(grid, settings, pilot, target) {
  const { g, h, cls, res, cb } = grid;
  const n = grid.w, half = (n * res) / 2;
  const dx = target.x - pilot.x, dz = target.z - pilot.z, dy = target.y - pilot.y;
  const dist = Math.hypot(Math.hypot(dx, dz), dy);
  const steps = Math.min(MAX_STEPS, Math.ceil(Math.hypot(dx, dz) / res));
  let worstV = -Infinity, treeHits = 0, count = 0, blocked = false;
  for (let s = 1; s < steps; s++) {
    const u = s / steps;
    const j = Math.floor((pilot.x + dx * u + half) / res), i = Math.floor((pilot.z + dz * u + half) / res);
    if (i < 0 || j < 0 || i >= n || j >= n) continue;
    const k = i * n + j;
    count++;
    const ground = g[k], hk = h[k] >= OBJ_MIN ? h[k] : 0, top = ground + hk;
    const tree = cls[k] === TREE && hk > 0;
    const rayY = pilot.y + dy * u;
    const v = fresnelV((tree ? ground : top) - rayY, u * dist, (1 - u) * dist);
    if (v > worstV) worstV = v;
    if (top > rayY) {
      if (tree) {
        if (!cb || rayY >= ground + cb[k]) treeHits++;
      } else {
        blocked = true;
      }
    }
  }
  const free = linkMargin(settings, pilot, target, []).margin;
  const margin = free - knifeEdgeDb(worstV) - foliageDb(treeHits * (dist / (count + 1)));
  return { margin, blocked, trees: treeHits };
}

export function nearScore(distM) {
  if (distM <= 120) return 1;
  if (distM <= VLOS_M) return 1 - (0.5 * (distM - 120)) / (VLOS_M - 120);
  return 0.5 * Math.exp(-(distM - VLOS_M) / 80);
}

export function standScore({ signal, sight, distM }) {
  return WEIGHTS.signal * signal + WEIGHTS.sight * sight + WEIGHTS.near * nearScore(distM);
}

// at most `max` stations, evenly picked, ends kept
function thin(stations, max) {
  if (stations.length <= max) return stations;
  const out = [];
  for (let i = 0; i < max; i++) out.push(stations[Math.round((i * (stations.length - 1)) / (max - 1))]);
  return out;
}

// horizontal distance from (x, z) to the polyline through the stations
function distToLine(st, x, z) {
  let best = Infinity;
  for (let i = 0; i < st.length; i++) {
    const a = st[i], b = st[i + 1] || a;
    const ex = b.x - a.x, ez = b.z - a.z, L2 = ex * ex + ez * ez;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / L2)) : 0;
    const d = Math.hypot(a.x + ex * t - x, a.z + ez * t - z);
    if (d < best) best = d;
  }
  return best;
}

// Metres from every grid cell to the nearest cell of one of `classes` (chamfer distance), or null if none.
export function distanceTo(grid, classes) {
  const n = grid.w, N = n * n, D = new Float32Array(N).fill(Infinity);
  let any = false;
  for (let k = 0; k < N; k++) if (classes.includes(grid.cls[k]) && !(grid.h[k] >= OBJ_MIN && grid.cls[k] !== DECK)) { D[k] = 0; any = true; }
  if (!any) return null;
  const a = grid.res, b = grid.res * Math.SQRT2;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const k = i * n + j;
      let v = D[k];
      if (j > 0) v = Math.min(v, D[k - 1] + a);
      if (i > 0) {
        v = Math.min(v, D[k - n] + a);
        if (j > 0) v = Math.min(v, D[k - n - 1] + b);
        if (j < n - 1) v = Math.min(v, D[k - n + 1] + b);
      }
      D[k] = v;
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      const k = i * n + j;
      let v = D[k];
      if (j < n - 1) v = Math.min(v, D[k + 1] + a);
      if (i < n - 1) {
        v = Math.min(v, D[k + n] + a);
        if (j < n - 1) v = Math.min(v, D[k + n + 1] + b);
        if (j > 0) v = Math.min(v, D[k + n - 1] + b);
      }
      D[k] = v;
    }
  }
  return D;
}

const defaultNow = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

// The whole tile: a score 0..1 per candidate (NaN = can't stand there or not reached), plus up to three
// picks: 'signal' (Best signal), 'sight' (Sees the whole line), 'path' (Nearest the path). Candidates are
// visited coarse to fine (16 m, 8 m, then `step`), so a time-boxed run still covers the whole tile.
// stations: [{x, y, z}] along the flight; settings: the pilot's kit (signal.js).
export function findStands(grid, stations, settings, { step = 4, maxMs = Infinity, legalAt = null, now = defaultNow, onProgress = null } = {}) {
  const t0 = now();
  const size = grid.w * grid.res, half = size / 2;
  const cols = Math.max(1, Math.floor(size / step));
  const cells = new Float32Array(cols * cols).fill(NaN);
  const info = new Map();
  const st = thin(stations || [], MAX_STATIONS);
  const empty = { cells, step, cols, picks: [], evaluated: 0, timedOut: false, details: () => null, ms: 0 };
  if (st.length < 2) return empty;
  const pathD = distanceTo(grid, [PATH]) || distanceTo(grid, [ROAD]);
  const edge = Math.min(4, half / 4);

  const order = [];
  const levels = [4, 2, 1];
  for (const L of levels) {
    for (let ci = 0; ci < cols; ci += L) {
      for (let cj = 0; cj < cols; cj += L) {
        if (L !== levels[0] && ci % (2 * L) === 0 && cj % (2 * L) === 0) continue;
        order.push(ci * cols + cj);
      }
    }
  }

  const margins = new Float64Array(st.length);
  let evaluated = 0, timedOut = false, lastReport = 0;
  for (let o = 0; o < order.length; o++) {
    if ((o & 15) === 0 && o > 0) {
      if (now() - t0 > maxMs) { timedOut = true; break; }
      if (onProgress && o - lastReport >= 400) { lastReport = o; onProgress(cells, o / order.length); }
    }
    const c = order[o], ci = Math.floor(c / cols), cj = c % cols;
    const x = -half + (cj + 0.5) * step, z = -half + (ci + 0.5) * step;
    if (Math.abs(x) > half - edge || Math.abs(z) > half - edge) continue;
    if (!standable(grid, x, z, legalAt)) continue;
    if (distToLine(st, x, z) < CLEAR_OF_LINE_M) continue;
    const k = cellIndex(grid, x, z);
    const pilot = { x, z, y: eyeAt(grid, k) };
    pilot.heading = facingLine(pilot, st);
    let strong = 0, seen = 0, far = 0;
    for (let s = 0; s < st.length; s++) {
      const r = marginTo(grid, settings, pilot, st[s]);
      margins[s] = r.margin;
      if (r.margin >= GREEN_DB) strong++;
      seen += r.blocked ? 0 : r.trees ? 0.5 : 1;
      const d = Math.hypot(st[s].x - x, st[s].z - z);
      if (d > far) far = d;
    }
    const sorted = Array.from(margins).sort((a, b) => a - b);
    const worst = sorted[Math.floor(sorted.length * 0.1)];
    const strongShare = strong / st.length;
    const signal = 0.6 * strongShare + 0.4 * Math.max(0, Math.min(1, (worst + 5) / 20));
    const sight = seen / st.length;
    const score = Math.max(0, Math.min(1, standScore({ signal, sight, distM: far }) + (grid.cls[k] === PATH ? 0.02 : 0)));
    cells[c] = score;
    info.set(c, {
      x, z, score, signal, worstDb: worst,
      signalPct: Math.round(strongShare * 100), sightPct: Math.round(sight * 100),
      distM: Math.round(far), walkM: pathD ? Math.round(pathD[k]) : null,
    });
    evaluated++;
  }
  if (onProgress) onProgress(cells, timedOut ? evaluated / Math.max(1, order.length) : 1);

  const all = [...info.values()];
  const best = all.reduce((m, v) => (v.score > m ? v.score : m), 0);
  const picks = [];
  if (all.length && best >= FLOOR) {
    const good = all.filter((v) => v.score >= FLOOR);
    const fair = good.filter((v) => v.score >= Math.max(FLOOR, best * 0.75) && v.walkM != null);
    // each kind: the best place for it, or a nearly-as-good one that isn't on top of an earlier pin;
    // if there's none, the earlier pin carries both labels
    const kinds = [
      ['signal', good, (v) => v.signal, 0.04],
      ['sight', good, (v) => v.sightPct, 4],
      ['path', fair, (v) => -v.walkM, 4],
    ];
    for (const [kind, list, key, slack] of kinds) {
      if (!list.length) continue;
      const ranked = [...list].sort((a, b) => key(b) - key(a) || b.score - a.score);
      const bestKey = key(ranked[0]);
      const clash = (v) => picks.find((p) => Math.hypot(p.x - v.x, p.z - v.z) < DEDUPE_M);
      const v = ranked.find((c) => key(c) >= bestKey - slack && !clash(c));
      if (v) picks.push({ kind, also: [], ...v });
      else clash(ranked[0]).also.push(kind);
    }
  }
  const details = (x, z) => {
    const cj = Math.floor((x + half) / step), ci = Math.floor((z + half) / step);
    if (ci < 0 || cj < 0 || ci >= cols || cj >= cols) return null;
    return info.get(ci * cols + cj) || null;
  };
  return { cells, step, cols, picks, evaluated, timedOut, details, ms: now() - t0 };
}

// The worker's job, from plain data (what postMessage can carry).
export function runStandJob({ grid, stations, settings, legal, legalW, legalRes, step = 4, maxMs = 1400 }, post) {
  const lg = legalW && legalRes ? { w: legalW, res: legalRes } : grid;
  const legalAt = legal ? (x, z) => legal[cellIndex(lg, x, z)] === 1 : null;
  const res = findStands(grid, stations, settings, {
    step, maxMs, legalAt,
    onProgress: (cells, frac) => post({ progress: frac, cells: cells.slice() }),
  });
  const picks = res.picks.map(({ kind, also, x, z, score, signalPct, sightPct, walkM, distM, worstDb }) => ({ kind, also, x, z, score, signalPct, sightPct, walkM, distM, worstDb }));
  post({ done: true, cells: res.cells, step: res.step, cols: res.cols, picks, ms: res.ms, timedOut: res.timedOut });
}

export { WATER, ROAD, PATH, TREE, BUILDING, DECK, GROUND };

// What a pick is called, on its pin and tab. "Sees the whole line" only when it does (95 %+ in sight);
// otherwise the sight pick is the best view there is, said as such.
export const WHOLE_LINE = 95;
export function pickLabel(p) {
  const kinds = [p.kind, ...(p.also || [])];
  const whole = p.sightPct >= WHOLE_LINE;
  return kinds.map((k) => (k === 'signal' ? 'Best signal'
    : k === 'path' ? 'Nearest the path'
      : whole ? 'Sees the whole line' : kinds.length > 1 ? 'Best view' : 'Best view of the line')).join(' · ');
}
