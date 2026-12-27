// Video-link estimate for the signal planner: how much signal is left over (margin, dB) when the quad
// is at a point, given where the pilot stands, which way they face and their kit. Simple standard models:
// free-space loss at 5.8 GHz, goggle antenna pattern, one knife-edge (ITU-R P.526) for the worst
// hill/building edge, and Weissberger loss through tree canopy. No reflections or interference.
// Coordinates: x = east, z = -north, y = up (metres). Heading = degrees clockwise from north.

import { DECK, ownTop, spanTop } from './spans.js';

const FREQ_MHZ = 5800;
const FREQ_GHZ = FREQ_MHZ / 1000;
const LAMBDA = 299.792458 / FREQ_MHZ; // metres
const QUAD_GAIN = 2; // dBi, VTX antenna on the quad, treated as omni
const PATCH_FLOOR = -25; // dB below peak behind a patch (front/back ratio, incl. the pilot's head)
const OMNI_FLOOR = 0.1; // linear, so a dipole's null straight up/down is -10 dB, not -inf
const FOLIAGE_CAP = 40;

export const ANTENNAS = {
  stubby: { label: 'Stubby omni', parts: [{ kind: 'omni', gain: 1.5 }] },
  pagoda: { label: 'Pagoda/lolli omni', parts: [{ kind: 'omni', gain: 2.5 }] },
  patch: { label: '90° patch', parts: [{ kind: 'patch', gain: 8 }] },
  combo: { label: 'Patch + omni', parts: [{ kind: 'patch', gain: 8 }, { kind: 'omni', gain: 2.5 }] },
};

// Receiver sensitivity: below this the picture breaks up (analog) or drops (digital).
export const SYSTEMS = {
  analog: { label: 'Analog', sens: -90 },
  hdzero: { label: 'HDZero', sens: -88 },
  digital: { label: 'Digital (DJI/Walksnail)', sens: -95 },
};

export const POWERS_MW = [25, 200, 400, 600, 1000];
export const DEFAULTS = { antenna: 'pagoda', powerMw: 25, system: 'analog', altM: 5 };
export const GREEN_DB = 10;

const rad = (d) => (d * Math.PI) / 180;

export function fsplDb(distM) {
  const km = Math.max(1, distM) / 1000;
  return 20 * Math.log10(km) + 20 * Math.log10(FREQ_MHZ) + 32.44;
}

function partGain({ kind, gain }, offAzDeg, elevDeg) {
  if (kind === 'patch') {
    const c = Math.cos(rad(offAzDeg)) * Math.cos(rad(elevDeg));
    const lin = c > 0 ? c * c : 0;
    return gain + Math.max(PATCH_FLOOR, lin > 0 ? 10 * Math.log10(lin) : PATCH_FLOOR);
  }
  const ce = Math.cos(rad(elevDeg));
  return gain + 10 * Math.log10(Math.max(ce * ce, OMNI_FLOOR));
}

// offAzDeg: angle between where the pilot faces and the target (either side); elevDeg: up from horizontal.
export function antennaGainDb(antennaKey, offAzDeg, elevDeg) {
  const a = ANTENNAS[antennaKey] || ANTENNAS[DEFAULTS.antenna];
  return Math.max(...a.parts.map((p) => partGain(p, offAzDeg, elevDeg)));
}

export const hasPatch = (antennaKey) => (ANTENNAS[antennaKey]?.parts || []).some((p) => p.kind === 'patch');

export function knifeEdgeDb(v) {
  if (!(v > -0.78)) return 0;
  return 6.9 + 20 * Math.log10(Math.sqrt((v - 0.1) ** 2 + 1) + v - 0.1);
}

export function fresnelV(h, d1, d2) {
  const a = Math.max(0.5, d1), b = Math.max(0.5, d2);
  return h * Math.sqrt((2 * (a + b)) / (LAMBDA * a * b));
}

export function foliageDb(depthM) {
  if (!(depthM > 0)) return 0;
  const f = FREQ_GHZ ** 0.284;
  const loss = depthM < 14 ? 0.45 * f * depthM : 1.33 * f * depthM ** 0.588;
  return Math.min(FOLIAGE_CAP, loss);
}

const TREE_CLS = 4;

// Visit the portion of the ray in each grid cell, in order. Legacy 2 m tiles keep their
// original sampling for short rays, where the old cap did not increase the sample spacing.
// exact: true walks the cells whatever the tile.
export function walkPath(grid, from, tx, tz, visit, exact = false) {
  const { res } = grid;
  if (!(res > 0)) return;
  const n = grid.w ?? grid.n;
  const half = (n * res) / 2;
  const dx = tx - from.x, dz = tz - from.z;
  if ((!dx && !dz) || !Number.isFinite(dx) || !Number.isFinite(dz)) return;
  const steps = !n || (!exact && res === 2 && !grid.cb) ? Math.ceil(Math.hypot(dx, dz) / res) : Infinity;
  if (!n || steps <= 60) {
    for (let i = 1; i < steps; i++) {
      const u = i / steps;
      const x = from.x + dx * u, z = from.z + dz * u;
      let k;
      if (grid.idx) k = grid.idx(x, z);
      else {
        const j = Math.floor((x + half) / res), r = Math.floor((z + half) / res);
        k = j >= 0 && r >= 0 && j < n && r < n ? r * n + j : -1;
      }
      if (k >= 0) visit(k, u);
    }
    return;
  }

  const x = (from.x + half) / res, z = (from.z + half) / res;
  const vx = dx / res, vz = dz / res;
  const dirX = Math.sign(vx), dirZ = Math.sign(vz);
  if ((!vx && (x < 0 || x >= n)) || (!vz && (z < 0 || z >= n))) return;
  const dtX = vx ? 1 / Math.abs(vx) : Infinity;
  const dtZ = vz ? 1 / Math.abs(vz) : Infinity;
  let u = Math.max(0, vx ? ((dirX > 0 ? 0 : n) - x) / vx : 0, vz ? ((dirZ > 0 ? 0 : n) - z) / vz : 0);
  const end = Math.min(1, vx ? ((dirX > 0 ? n : 0) - x) / vx : 1, vz ? ((dirZ > 0 ? n : 0) - z) / vz : 1);
  if (end <= u) return;
  const j = Math.min(n - 1, Math.max(0, Math.floor(x + vx * u)));
  const r = Math.min(n - 1, Math.max(0, Math.floor(z + vz * u)));
  let nextX = vx ? (j + (dirX > 0 ? 1 : 0) - x) / vx : Infinity;
  let nextZ = vz ? (r + (dirZ > 0 ? 1 : 0) - z) / vz : Infinity;
  let k = r * n + j;
  const rowStride = dirZ * n;
  while (u < end) {
    const exit = Math.min(end, nextX, nextZ);
    if (exit - u > 1e-12) visit(k, (u + exit) * 0.5, exit - u);
    u = exit;
    if (nextX < nextZ) {
      k += dirX;
      nextX += dtX;
    } else {
      k += rowStride;
      nextZ += dtZ;
    }
  }
}

export function pathSamples(grid, from, tx, tz) {
  const out = [];
  if (!grid?.g) return out;
  const { g, h, cls, cb } = grid;
  walkPath(grid, from, tx, tz, (k, u, span) => {
    const ground = g[k], hk = h[k] >= 0.75 ? h[k] : 0;
    const tree = hk > 0 && cls[k] === TREE_CLS;
    const under = grid.spans?.has(k) || cls[k] === DECK;
    const sample = { u, ground, top: ground + hk, tree };
    if (span !== undefined) sample.span = span;
    if (under) { sample.topFor = (y) => ownTop(grid, k, y); sample.bridge = (y) => spanTop(grid, k, y); }       // depends on how high the ray is
    if (tree && cb) sample.base = ground + cb[k];
    out.push(sample);
  });
  return out;
}

// Evaluate a grid ray directly for drag updates and standing suggestions, without allocating samples.
export function gridLink(grid, settings, pilot, target) {
  const { g, h, cls, cb } = grid;
  const dy = target.y - pilot.y;
  const dist = Math.hypot(Math.hypot(target.x - pilot.x, target.z - pilot.z), dy);
  // The Fresnel zone is widest at the midpoint, so lower edges cannot add diffraction loss.
  const clearHeight = -0.78 * Math.sqrt(LAMBDA * Math.max(1, dist) / 8);
  let worstV = -0.78, treeHits = 0, treeSpan = 0, legacyHits = 0, count = 0, blocked = false;
  walkPath(grid, pilot, target.x, target.z, (k, u, span) => {
    const rayY = pilot.y + dy * u, ground = g[k];
    const top = ownTop(grid, k, rayY), tree = top > ground && cls[k] === TREE_CLS, bridge = spanTop(grid, k, rayY);
    const edge = Math.max(tree ? ground : top, bridge) - rayY;
    if (edge > 0 || (worstV < 0 && edge > clearHeight)) {
      const v = fresnelV(edge, u * dist, (1 - u) * dist);
      if (v > worstV) worstV = v;
    }
    if (ground > rayY || bridge > rayY || (!tree && top > rayY)) blocked = true;
    if (tree && top > rayY && (!cb || rayY >= ground + cb[k])) {
      treeHits++;
      if (span === undefined) legacyHits++;
      else treeSpan += span;
    }
    count++;
  });
  const free = linkMargin(settings, pilot, target, []).margin;
  const margin = free - knifeEdgeDb(worstV) - foliageDb(treeSpan * dist + legacyHits * (dist / (count + 1)));
  return { margin, blocked, trees: treeHits };
}

export const zoneOf = (marginDb) => (marginDb >= GREEN_DB ? 0 : marginDb >= 0 ? 1 : 2);

// Samples lie between pilot and target. span is the optional fraction of the ray inside that cell.
export function linkMargin(settings, pilot, target, samples) {
  const s = { ...DEFAULTS, ...settings };
  const dx = target.x - pilot.x, dz = target.z - pilot.z, dy = target.y - pilot.y;
  const flat = Math.hypot(dx, dz), dist = Math.hypot(flat, dy);

  const bearing = (Math.atan2(dx, -dz) * 180) / Math.PI;
  let off = ((bearing - (pilot.heading || 0)) % 360 + 540) % 360 - 180;
  if (flat < 0.5) off = 0;
  const elev = (Math.atan2(dy, Math.max(flat, 1e-6)) * 180) / Math.PI;

  let worstV = -Infinity, treeHits = 0, treeSpan = 0;
  for (const p of samples) {
    const rayY = pilot.y + dy * p.u;
    const top = p.topFor ? p.topFor(rayY) : p.top;
    const edge = Math.max(p.tree ? p.ground ?? 0 : top, p.bridge ? p.bridge(rayY) : -Infinity);
    const v = fresnelV(edge - rayY, p.u * dist, (1 - p.u) * dist);
    if (v > worstV) worstV = v;
    if (p.tree && top > rayY && (p.base == null || rayY >= p.base)) {
      if (p.span === undefined) treeHits++;
      else treeSpan += p.span;
    }
  }
  const step = dist / (samples.length + 1);
  const margin = 10 * Math.log10(s.powerMw) + QUAD_GAIN + antennaGainDb(s.antenna, off, elev)
    - fsplDb(dist) - knifeEdgeDb(worstV) - foliageDb(treeHits * step + treeSpan * dist)
    - (SYSTEMS[s.system] || SYSTEMS.analog).sens;
  return { margin, zone: zoneOf(margin) };
}
