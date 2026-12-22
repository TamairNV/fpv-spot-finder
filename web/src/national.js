import { mapSettled } from './settle.js';
// The whole country on one map. The pipeline still works region by region (40 km boxes), so the app
// keeps one region "active" (its list, ratings, heatmap and legal overlay) and follows the map from box
// to box, while every other region's spots show as dots: the best of each from national_<drone>.json
// when zoomed out, and the full set of the boxes in view once zoomed in.

const GRID_KEY = /^g[a-z]{2}\d{2}$/;
const isHand = (r) => (typeof r.hand === 'boolean' ? r.hand : !GRID_KEY.test(r.key || ''));

// WGS84 (lon, lat) -> British National Grid (EPSG:27700) easting/northing in metres, via the standard
// OS 7-parameter Helmert shift (WGS84 -> OSGB36 Airy 1830) and OSGB Transverse Mercator. Matches pyproj's
// EPSG:4326 -> EPSG:27700 to ~1 mm on UK land (and within ~2-5 m of OSTN15, well under half a 50 m cell).
export function lonlatToBng(lonDeg, latDeg) {
  const rad = Math.PI / 180;
  const phi = latDeg * rad, lam = lonDeg * rad;
  const sphi = Math.sin(phi), cphi = Math.cos(phi);
  const slam = Math.sin(lam), clam = Math.cos(lam);

  // WGS84 geodetic -> geocentric Cartesian
  const a1 = 6378137, b1 = 6356752.314245179;
  const e2_1 = 1 - (b1 * b1) / (a1 * a1);
  const v1 = a1 / Math.sqrt(1 - e2_1 * sphi * sphi);
  const x1 = v1 * cphi * clam;
  const y1 = v1 * cphi * slam;
  const z1 = (1 - e2_1) * v1 * sphi;

  // Helmert WGS84 -> OSGB36
  const sec = rad / 3600;
  const s = 1 + 20.4894e-6;
  const rx = -0.1502 * sec, ry = -0.2470 * sec, rz = -0.8421 * sec;
  const x2 = -446.448 + s * x1 - rz * y1 + ry * z1;
  const y2 = 125.157 + rz * x1 + s * y1 - rx * z1;
  const z2 = -542.060 - ry * x1 + rx * y1 + s * z1;

  // Cartesian -> Airy 1830 geodetic
  const a = 6377563.396, b = 6356256.909;
  const e2 = 1 - (b * b) / (a * a);
  const p = Math.hypot(x2, y2);
  let phi2 = Math.atan2(z2, p * (1 - e2));
  for (let i = 0; i < 10; i++) {
    const sp = Math.sin(phi2);
    const v = a / Math.sqrt(1 - e2 * sp * sp);
    const next = Math.atan2(z2 + e2 * v * sp, p);
    if (Math.abs(next - phi2) < 1e-12) { phi2 = next; break; }
    phi2 = next;
  }
  const lam2 = Math.atan2(y2, x2);

  // Airy 1830 Transverse Mercator (OSGB)
  const F0 = 0.9996012717, phi0 = 49 * rad, lam0 = -2 * rad, N0 = -100000, E0 = 400000;
  const n = (a - b) / (a + b), n2 = n * n, n3 = n2 * n;
  const sp = Math.sin(phi2), cp = Math.cos(phi2), tp = Math.tan(phi2);
  const tp2 = tp * tp, cp3 = cp * cp * cp, cp5 = cp3 * cp * cp;
  const denom = 1 - e2 * sp * sp;
  const v = (a * F0) / Math.sqrt(denom);
  const rho = (a * F0 * (1 - e2)) / (denom * Math.sqrt(denom));
  const eta2 = v / rho - 1;
  const dp = phi2 - phi0, spSum = phi2 + phi0;
  const M = b * F0 * (
    (1 + n + 1.25 * n2 + 1.25 * n3) * dp
    - (3 * n + 3 * n2 + 2.625 * n3) * Math.sin(dp) * Math.cos(spSum)
    + (1.875 * n2 + 1.875 * n3) * Math.sin(2 * dp) * Math.cos(2 * spSum)
    - (35 / 24) * n3 * Math.sin(3 * dp) * Math.cos(3 * spSum)
  );
  const I = M + N0;
  const II = (v / 2) * sp * cp;
  const III = (v / 24) * sp * cp3 * (5 - tp2 + 9 * eta2);
  const IIIA = (v / 720) * sp * cp5 * (61 - 58 * tp2 + tp2 * tp2);
  const IV = v * cp;
  const V = (v / 6) * cp3 * (v / rho - tp2);
  const VI = (v / 120) * cp5 * (5 - 18 * tp2 + tp2 * tp2 + 14 * eta2 - 58 * tp2 * eta2);
  const dl = lam2 - lam0, dl2 = dl * dl;
  return [
    E0 + IV * dl + V * dl * dl2 + VI * dl * dl2 * dl2,
    I + II * dl2 + III * dl2 * dl2 + IIIA * dl2 * dl2 * dl2,
  ];
}

// Regions overlap (the hand-made ones overlap the grid and each other), so each point belongs to one:
// hand-made before grid, then nearest BNG box centre, then listing order — matching spotfinder/seams.owner
// and export.owner_of. Falls back to lon/lat boxes when older regions.json lacks bbox_bng.
export function ownerOf(regions, lon, lat) {
  if (!regions?.length || !Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  if (regions.every((r) => Array.isArray(r.bbox_bng) && r.bbox_bng.length === 4)) {
    const [x, y] = lonlatToBng(lon, lat);
    let best = null, bestTier = Infinity, bestD = Infinity;
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i], [xmin, ymin, xmax, ymax] = r.bbox_bng;
      if (!(x >= xmin && x < xmax && y >= ymin && y < ymax)) continue;
      const tier = isHand(r) ? 0 : 1;
      const cx = (xmin + xmax) / 2, cy = (ymin + ymax) / 2;
      const d = (x - cx) ** 2 + (y - cy) ** 2;
      if (tier < bestTier || (tier === bestTier && d < bestD)) {
        best = i;
        bestTier = tier;
        bestD = d;
      }
    }
    return best;
  }
  let best = null, bestTier = Infinity, bestD = Infinity;
  const k = Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    const [w, s, e, n] = r.bbox;
    if (!(lon >= w && lon <= e && lat >= s && lat <= n)) continue;
    const tier = isHand(r) ? 0 : 1;
    const d = ((lon - r.center[0]) * k) ** 2 + (lat - r.center[1]) ** 2;
    if (tier < bestTier || (tier === bestTier && d < bestD)) {
      best = i;
      bestTier = tier;
      bestD = d;
    }
  }
  return best;
}

const EMPTY = { type: 'FeatureCollection', features: [] };
const MAX_FULL = 6;  // regions fetched in full at once when zoomed in
export const FULL_ZOOM = 10;
const KEEP_FULL = 14;  // regions' dots kept in memory while you roam about

function inBounds(lon, lat, [w, s, e, n], pad = 0.25) {
  return lon >= w - pad && lon <= e + pad && lat >= s - pad && lat <= n + pad;
}

export class National {
  constructor(dataUrl, regions) {
    this.data = dataUrl;
    this.regions = regions;
    this.index = new Map(regions.map((r, i) => [r.key, i]));
    this.overview = {};  // drone -> [{lon, lat, score, region, id, title}]
    this.full = new Map();  // "<region>/<drone>" -> promise of that region's own spots
  }

  regionAt(lon, lat) {
    const i = ownerOf(this.regions, lon, lat);
    return i == null ? null : this.regions[i];
  }

  loadOverview(profile) {
    this.overview[profile] ||= mapSettled.then(() => fetch(`${this.data}/national_${profile}.json`))
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d) => (d?.spots || []).map(([lon, lat, score, ri, id, title]) => ({ lon, lat, score, region: d.regions[ri], id, title })));
    return this.overview[profile];
  }

  // Every region's bandos (national_bandos.json), for the map at any zoom: there are only a few per region.
  loadBandos() {
    this.bandos ||= mapSettled.then(() => fetch(`${this.data}/national_bandos.json`))
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d) => (d?.bandos || []).map(([lon, lat, ri, s, h, a, n, k, id], rank) => ({ lon, lat, region: d.regions[ri], s, h, a, n, k, id, rank })));
    return this.bandos;
  }

  // A region's own spots as dots: dots_<drone>.json (just what a dot needs, already only the spots
  // the region owns), or, for data made before that file existed, its full spots file, filtered here.
  loadFull(key, profile) {
    const k = `${key}/${profile}`;
    if (this.full.has(k)) {
      const p = this.full.get(k);
      this.full.delete(k);  // most recently used last, so the oldest go first
      this.full.set(k, p);
      return p;
    }
    const i = this.index.get(key);
    const slim = () => fetch(`${this.data}/${key}/dots_${profile}.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((rows) => rows.map(([lon, lat, score, id, title]) => ({ lon, lat, score, region: key, id, title })));
    const full = () => fetch(`${this.data}/${key}/spots_${profile}.geojson`)
      .then((r) => (r.ok ? r.json() : EMPTY))
      .then((d) => d.features
        .filter((f) => ownerOf(this.regions, ...f.geometry.coordinates) === i)
        .map((f) => ({ lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], score: f.properties.score, region: key, id: f.properties.id, title: f.properties.title })));
    const p = slim().catch(full).catch(() => []);
    this.full.set(k, p);
    while (this.full.size > KEEP_FULL) this.full.delete(this.full.keys().next().value);
    return p;
  }

  // Which regions others() would fill in full for this view: when that and the zoom band are the same
  // as last time, the dots haven't changed and the map needn't be given them again.
  viewKey(active, profile, bounds, zoom) {
    if (zoom < 7) return `${active}|${profile}|over`;
    if (zoom < FULL_ZOOM) return `${active}|${profile}|mid|${bounds.map((v) => Math.round(v * 2)).join(',')}`;
    return `${active}|${profile}|${this.inView(active, bounds).map((r) => r.key).sort().join(',')}|${bounds.map((v) => Math.round(v * 4)).join(',')}`;
  }

  inView(active, [w, s, e, n]) {
    return this.regions
      .filter((r) => r.key !== active && r.bbox[0] < e && r.bbox[2] > w && r.bbox[1] < n && r.bbox[3] > s)
      .sort((a, b) => dist2(a.center, [w, s, e, n]) - dist2(b.center, [w, s, e, n]))
      .slice(0, MAX_FULL);
  }

  // The dots for every region but the active one, for the map's view.
  async others(active, profile, bounds, zoom) {
    const over = (await this.loadOverview(profile)).filter((s) => s.region !== active);
    if (zoom < 7) return over;
    if (zoom < FULL_ZOOM) return over.filter((x) => inBounds(x.lon, x.lat, bounds, 0.8));
    const inView = this.inView(active, bounds);
    const full = new Set(inView.map((r) => r.key));
    const lists = await Promise.all(inView.map((r) => this.loadFull(r.key, profile)));
    return [...over.filter((x) => !full.has(x.region) && inBounds(x.lon, x.lat, bounds, 0.35)), ...lists.flat()];
  }
}

function dist2([lon, lat], [w, s, e, n]) {
  return (lon - (w + e) / 2) ** 2 + (lat - (s + n) / 2) ** 2;
}

export const bandosGeojson = (rows) => ({
  type: 'FeatureCollection',
  features: rows.map((b) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [b.lon, b.lat] },
    properties: { id: b.id, region: b.region, s: b.s, h: b.h ?? 0, a: b.a, n: b.n, k: b.k, rank: b.rank },
  })),
});

export const asGeojson = (rows) => ({
  type: 'FeatureCollection',
  features: rows.map((r) => ({
    type: 'Feature', geometry: { type: 'Point', coordinates: [r.lon, r.lat] },
    properties: { id: r.id, score: r.score, title: r.title, region: r.region },
  })),
});
