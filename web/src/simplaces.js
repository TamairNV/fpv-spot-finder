// Where else to fly: the page's spots for the simulator's Places tab. main.js fills in `host`; the rest is pure.
export const host = { list: null, go: null };          // and find, land, from: taking off at an address

const c = (p, k) => p.components?.[k] || 0, s = (p, k, no = 1e9) => p.stats?.[k] ?? no;
export const KINDS = [
  ['all', 'All', () => true],
  ['bridge', 'Bridges', (p) => c(p, 'bridge') > 0.6 && s(p, 'bridge_m') < 120],
  ['ruin', 'Abandoned', (p) => s(p, 'bando_m') < 120],
  ['hero', 'Landmarks', (p) => s(p, 'hero_m') < 150 || s(p, 'landmark_m') < 80],
  ['water', 'Water', (p) => s(p, 'water_m') < 60 || s(p, 'beach_m') < 150],
  ['wood', 'Woods', (p) => s(p, 'tree_pct', 0) >= 45],
  ['line', 'Has a line', (p) => s(p, 'line_moves', 0) >= 2],
];

/** features: a region's spots; returns cards, best first */
export function cards(features, { kind = 'all', find = '', not = null } = {}) {
  const ok = (KINDS.find((k) => k[0] === kind) || KINDS[0])[2], want = find.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return features.filter((f) => {
    const p = f.properties, hay = `${p.title || ''} ${p.locality || ''}`.toLowerCase();
    return p.preview?.file && p.id !== not && ok(p) && want.every((w) => hay.includes(w));
  }).map(({ properties: p, geometry: g }) => ({ at: g?.coordinates || null, id: p.id, title: p.title || 'Unnamed place', where: p.locality || '', score: p.score, file: p.preview.file, note: p.drivers?.find((d) => !/permission|public|open space to|owner|quiet|sunset/i.test(d)) || '' }))
    .sort((a, b) => b.score - a.score || String(a.id).localeCompare(String(b.id)));
}

/** The spot nearest a point on the national grid: { p: its properties, d: metres }, or null. A flight from an address starts from its model */
export function nearestTo(features, [e, n]) {
  let best = null;
  for (const { properties: p } of features) { const b = p.preview?.file && p.preview.bng, d = b ? Math.hypot(b[0] - e, b[1] - n) : Infinity; if (d < (best?.d ?? Infinity)) best = { p, d }; }
  return best;
}

/** The regions the simulator has that a point lies in: [key], from worlds.json */
export const worldsAt = (data, [e, n]) => (data?.regions || []).filter(({ bbox: b }) => b && e >= b[0] && e < b[2] && n >= b[1] && n < b[3]).map((r) => r.key);

/** Everywhere else, as rings of [lon, lat]: what the map greys out. toLonLat(e, n) */
export function notBuilt(regions, toLonLat, margin = 250000) {
  const at = (regions || []).map((r) => r.bbox).filter(Boolean); if (!at.length) return [];
  const cuts = (a, b) => { const v = [...new Set(at.flatMap((q) => [q[a], q[b]]))].sort((p, q) => p - q); return [v[0] - margin, ...v, v[v.length - 1] + margin]; };
  const xs = cuts(0, 2), ys = cuts(1, 3), out = [];
  for (let i = 0; i + 1 < xs.length; i++) for (let j = 0; j + 1 < ys.length; j++) {
    const [x0, x1, y0, y1] = [xs[i], xs[i + 1], ys[j], ys[j + 1]];
    if (at.some((b) => x0 >= b[0] && x1 <= b[2] && y0 >= b[1] && y1 <= b[3])) continue;
    out.push([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].map((q) => toLonLat(...q)));
  }
  return out;
}

/** A place to take off in a link, at=<easting>,<northing>: [e, n], or null */
export function readAt(s) {
  const m = /^(\d{5,6}),(\d{5,6})$/.exec(s || '');
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** A view in a link: easting, northing, metres above the ground, compass direction, degrees up (minus: down) */
export function readLook(s) {
  const m = /^(\d{5,6}),(\d{5,6}),(\d{1,3}),(\d{1,3}),(-?\d{1,2})$/.exec(s || '');
  return m && m[4] <= 360 ? { bng: [Number(m[1]), Number(m[2])], up: Number(m[3]), way: Number(m[4]) % 360, tilt: Number(m[5]) } : null;
}
export function writeLook({ bng, up, way, tilt }) {
  return [Math.round(bng[0]), Math.round(bng[1]), Math.min(450, Math.max(1, Math.round(up))), ((Math.round(way) % 360) + 360) % 360, Math.round(tilt)].join(',');
}

const NEAR_M = 450;
/** The region's famous things ({ n: name, e, y: metres on the national grid, at: [lon, lat] }) as cards that lead to the nearest spot, if there is one near enough.
    others: [[drone, its spots]], looked at only for a thing with no spot of this drone's near it (the card then has `drone`) */
export function famousCards(famous, features, { find = '', not = null, others = [] } = {}) {
  const want = find.trim().toLowerCase().split(/\s+/).filter(Boolean), out = [];
  for (const a of famous || []) {
    if (!want.every((w) => a.n.toLowerCase().includes(w))) continue;
    let best = null, drone = null, d = NEAR_M;
    const near = (list, whose) => { for (const { properties: p } of list) { const b = p.preview?.bng, q = b && p.preview.file ? Math.hypot(b[0] - a.e, b[1] - a.y) : Infinity; if (q < d) { d = q; best = p; drone = whose; } } };
    near(features, null);
    if (!best) for (const [k, list] of others) near(list, k);
    const here = Boolean(best) && !drone && best.id === not;
    if (best) out.push({ at: a.at, id: best.id, title: a.n, where: '', note: here ? 'right here' : '', look: [a.e, a.y], here, ...(drone && { drone }) });
  }
  return out;
}

const SAT = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
/** Satellite tiles that fill w x h pixels round a point: [{ url, x, y }], x and y where each goes. Streamed, never kept. */
export function satTiles([lon, lat], w, h, z = 16) {
  const n = 2 ** z * 256, X = ((lon + 180) / 360) * n - w / 2, r = (lat * Math.PI) / 180, Y = ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n - h / 2, out = [];
  for (let y = Math.floor(Y / 256); y * 256 < Y + h; y++) for (let x = Math.floor(X / 256); x * 256 < X + w; x++) out.push({ url: SAT(z, x, y), x: Math.round(x * 256 - X), y: Math.round(y * 256 - Y) });
  return out;
}

/** A challenge in a link, beat=<points>.<quad>: { beat, quad }, or nothing if it's not one */
export function readDare(s) {
  const m = /^([1-9]\d{0,5})\.([a-z0-9]{3,12})$/.exec(s || '');
  return m ? { beat: Number(m[1]), quad: m[2] } : null;
}
