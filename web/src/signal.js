// Video-link estimate for the signal planner: how much signal is left over (margin, dB) when the quad
// is at a point, given where the pilot stands, which way they face and their kit. Simple standard models:
// free-space loss at 5.8 GHz, goggle antenna pattern, one knife-edge (ITU-R P.526) for the worst
// hill/building edge, and Weissberger loss through tree canopy. No reflections or interference.
// Coordinates: x = east, z = -north, y = up (metres). Heading = degrees clockwise from north.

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

// Terrain/obstacle samples on the straight line from `from` to (tx, tz), as linkMargin wants them.
// grid = the 3D preview's height grid: { res, idx(x, z) -> cell or -1, g (ground), h (object height), cls }.
// Shared by the Signal planner (ground overlay) and the Watch line signal colouring.
const TREE_CLS = 4;
const MAX_STEPS = 60;
export function pathSamples(grid, from, tx, tz) {
  if (!grid || typeof grid.idx !== 'function' || !grid.g) return [];
  const dist = Math.hypot(tx - from.x, tz - from.z);
  const steps = Math.min(MAX_STEPS, Math.ceil(dist / grid.res));
  const out = [];
  const cb = grid.cb;
  for (let s = 1; s < steps; s++) {
    const u = s / steps;
    const k = grid.idx(from.x + (tx - from.x) * u, from.z + (tz - from.z) * u);
    if (k < 0) continue;
    const ground = grid.g[k], h = grid.h[k] >= 0.75 ? grid.h[k] : 0;
    const tree = grid.cls[k] === TREE_CLS && h > 0;
    const sample = { u, ground, top: ground + h, tree };
    if (tree && cb) sample.base = ground + cb[k];
    out.push(sample);
  }
  return out;
}

export const zoneOf = (marginDb) => (marginDb >= GREEN_DB ? 0 : marginDb >= 0 ? 1 : 2);

// samples: evenly spaced points strictly between pilot and target, [{ u, ground, top, tree }]
// (u = 0..1 along the path; top = ground + object height; tree = canopy, which weakens rather than blocks).
export function linkMargin(settings, pilot, target, samples) {
  const s = { ...DEFAULTS, ...settings };
  const dx = target.x - pilot.x, dz = target.z - pilot.z, dy = target.y - pilot.y;
  const flat = Math.hypot(dx, dz), dist = Math.hypot(flat, dy);

  const bearing = (Math.atan2(dx, -dz) * 180) / Math.PI;
  let off = ((bearing - (pilot.heading || 0)) % 360 + 540) % 360 - 180;
  if (flat < 0.5) off = 0;
  const elev = (Math.atan2(dy, Math.max(flat, 1e-6)) * 180) / Math.PI;

  let worstV = -Infinity, treeHits = 0;
  for (const p of samples) {
    const rayY = pilot.y + dy * p.u;
    const edge = p.tree ? p.ground ?? 0 : p.top;
    const v = fresnelV(edge - rayY, p.u * dist, (1 - p.u) * dist);
    if (v > worstV) worstV = v;
    if (p.tree && p.top > rayY && (p.base == null || rayY >= p.base)) treeHits++;
  }
  const step = dist / (samples.length + 1);
  const margin = 10 * Math.log10(s.powerMw) + QUAD_GAIN + antennaGainDb(s.antenna, off, elev)
    - fsplDb(dist) - knifeEdgeDb(worstV) - foliageDb(treeHits * step)
    - (SYSTEMS[s.system] || SYSTEMS.analog).sens;
  return { margin, zone: zoneOf(margin) };
}
