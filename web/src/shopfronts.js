// Shops at the foot of town buildings: which walls have them and the panels they are drawn on. Pure.
// The map says which buildings are shops, not what they look like: windows, doors, sign boards and awnings are typical ones, and the names
// are trades picked by chance. Painted by `wMode > 7.5` in patchWallMaterial (scenemesh.js). docs/world-contract.md "Shops"

import { isCut } from './scene3d.js';

const SHOPS = /^(retail|commercial|shop|supermarket|kiosk|mall|department_store)$/, BETWEEN = /^(|apartments|hotel|office|public|bank|pub)$/;
export const SHOP_H = 3.25, BOARD_H = 0.62;
const OUT = 0.18, BOARD_OUT = 0.32, CELL = 40;

/** Is a place (metres) in a shopping street: at least eight parts of shop buildings within some 60 m, or a dozen of buildings over 12 m: the middle of a
 *  city, where the map names few. height: of the wall it's asked for; over 9 m two shops are enough */
export function shopping(buildings) {
  const shops = new Map(), blocks = new Map(), key = (x, z) => Math.floor(x / CELL) * 65536 + Math.floor(z / CELL), add = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  for (const b of buildings) if (b.v.length) { const k = key(b.v[0], b.v[2]); if (SHOPS.test(b.k || '')) add(shops, k); if (b.eave - b.base > 12 && BETWEEN.test(b.k || '')) add(blocks, k); }
  if (!shops.size && [...blocks.values()].reduce((a, b) => a + b, 0) < 12) return () => false;
  return (x, z, height = 20) => {
    let n = 0, tall = 0; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const k = key(x + i * CELL, z + j * CELL); n += shops.get(k) || 0; tall += blocks.get(k) || 0; }
    return n >= 8 || (height > 9 && tall >= 12) || (height < 20 && height > 9 && n >= 2);
  };
}

/** Painted sign boards: Rec. 709, linear */
const PAINT = [[0.012, 0.030, 0.050], [0.020, 0.055, 0.035], [0.16, 0.014, 0.018], [0.018, 0.018, 0.020], [0.50, 0.49, 0.45], [0.055, 0.075, 0.095], [0.030, 0.085, 0.20], [0.42, 0.20, 0.020], [0.085, 0.018, 0.060], [0.24, 0.30, 0.27]];

/** The shops along a building's walls: [{ e, from, to, y, seed, paint, awning }], metres along edge e, y = its floor. top(e): how high the wall is, above sea level;
 *  street(x, z, true): a road, or a path people walk on */
export function shopsAlong(b, edges, { street, busy, ground, top, seed }) {
  const own = SHOPS.test(b.k || ''), out = [];
  if (!street || !(own || (busy && !b.piece && BETWEEN.test(b.k || '') && (seed * 0.337) % 1 < 0.88))) return out;
  for (const e of edges) {
    if (e.len < 3.6) continue;
    const nx = -e.dz, nz = e.dx, n = Math.max(1, Math.round(e.len / 6.4)), w = e.len / n;
    for (let q = 0; q < n; q++) {
      const at = (l, d) => [e.x0 + e.dx * l + nx * d, e.z0 + e.dz * l + nz * d], [ax, az] = at(q * w + 0.1, 0.4), [bx, bz] = at((q + 1) * w - 0.1, 0.4), y0 = ground(ax, az, ax, az), y1 = ground(bx, bz, bx, bz), y = Math.max(y0, y1);
      if (Math.abs(y0 - y1) > 0.9 || top(e) - y < SHOP_H + 0.35) continue;
      let near = false; for (let d = 2.5; d < 17 && !near; d += 1.5) near = street(...at((q + 0.5) * w, d), busy && d < 11);
      if (!near) continue;
      const luck = Math.floor((((seed * 0.6180 + q * 0.377 + e.u0 * 0.0137) % 1) + 1) % 1 * 97);
      out.push({ e, from: q * w, to: (q + 1) * w, y, low: Math.min(y0, y1) - 0.4, seed: luck, paint: PAINT[(luck * 7) % PAINT.length], awning: (luck * 0.283) % 1 < 0.22 });
    }
  }
  return out;
}

/** quad([four corners], normal, colour, [u of the first and second pair], y of the floor, shop or null) */
export function drawShop(s, quad) {
  const { e, from, to, y, low, paint } = s, nx = -e.dz, nz = e.dx, W = to - from, sign = y + SHOP_H - BOARD_H, top = y + SHOP_H;
  const P = (l, d, h) => [e.x0 + e.dx * l + nx * d, h, e.z0 + e.dz * l + nz * d], n = [nx, 0, nz], left = [-e.dx, 0, -e.dz], right = [e.dx, 0, e.dz], dark = paint.map((q) => q * 0.6);
  quad([P(from, OUT, low), P(to, OUT, low), P(to, OUT, sign), P(from, OUT, sign)], n, paint, [0, W], y, s);
  quad([P(from, BOARD_OUT, sign), P(to, BOARD_OUT, sign), P(to, BOARD_OUT, top), P(from, BOARD_OUT, top)], n, paint, [0, W], y, s);
  quad([P(from, OUT, sign), P(to, OUT, sign), P(to, BOARD_OUT, sign), P(from, BOARD_OUT, sign)], [0, -1, 0], dark, [0, 0], y, null);
  quad([P(from, BOARD_OUT, top), P(to, BOARD_OUT, top), P(to, 0, top), P(from, 0, top)], [0, 1, 0], dark, [0, 0], y, null);
  for (const [l, m] of [[from, left], [to, right]]) for (const [d, h0, h1] of [[OUT, low, sign], [BOARD_OUT, sign, top]]) {
    const F = [P(l, 0, h0), P(l, d, h0), P(l, d, h1), P(l, 0, h1)]; quad(m === left ? F : [F[1], F[0], F[3], F[2]], m, dark, [0, 0], y, null);
  }
  if (s.awning) {          // cloth on a frame, sloping down over the pavement
    const a = from + 0.25, z = to - 0.25, d = 1.35, hi = sign - 0.02, lo = hi - 0.5, k = (hi - lo) / (d - OUT), up = [nx * k, 1, nz * k], cloth = paint.map((q) => Math.min(0.6, q * 1.5 + 0.01));
    const F = [P(a, d, lo), P(z, d, lo), P(z, OUT, hi), P(a, OUT, hi)]; quad(F, up, cloth, [0, 0], y, null); quad([...F].reverse(), up.map((q) => -q), dark, [0, 0], y, null);
    const V = [P(a, d, lo - 0.2), P(z, d, lo - 0.2), P(z, d, lo), P(a, d, lo)]; quad(V, n, cloth, [0, 0], y, null); quad([...V].reverse(), n.map((q) => -q), dark, [0, 0], y, null);
  }
}

/** The ground before the walls of a shopping street, out to the road: paved, whatever colour the picture has. [[x, z, x, z, ...], ...] in metres */
export function forecourts(buildings, street, busy = shopping(buildings)) {
  const out = []; if (!street) return out;
  for (const b of buildings) {
    if (!b.w.length || !b.v.length || b.m === 'ruin') continue;
    const town = busy(b.v[0], b.v[2], Math.min(19.9, b.eave - b.base)); if (!town && !SHOPS.test(b.k || '')) continue;
    for (const r of b.w) for (let q = 0, m = r.length / 3; q < m; q++) {
      const j = (q + 1) % m, [x0, z0, x1, z1] = [r[q * 3], r[q * 3 + 1], r[j * 3], r[j * 3 + 1]], len = Math.hypot(x1 - x0, z1 - z0); if (len < 1.5 || isCut(b.cut, x0, z0, x1, z1)) continue;
      const dx = (x1 - x0) / len, dz = (z1 - z0) / len, n = Math.max(1, Math.round(len / 7)), at = (l, d) => [x0 + dx * l - dz * d, z0 + dz * l + dx * d];
      for (let k = 0; k < n; k++) {
        let far = 0; for (let d = 2.5; d < 17 && !far; d += 1.5) if (street(...at((k + 0.5) * len / n, d), town && d < 11)) far = d;
        if (far) out.push([...at((k * len) / n - 0.8, -0.3), ...at(((k + 1) * len) / n + 0.8, -0.3), ...at(((k + 1) * len) / n + 0.8, far), ...at((k * len) / n - 0.8, far)]);
      }
    }
  }
  return out;
}

/** The middle of a town is paved but for what is leaf green in the picture: strips of 5 m, as forecourts(). colour(x, z) -> [r, g, b], its cast taken out */
export function squares(busy, colour, half) {
  const S = 5, out = [], grass = (x, z) => { let n = 0; for (const [a, b] of [[1.2, 1.2], [3.8, 1.2], [1.2, 3.8], [3.8, 3.8], [2.5, 2.5]]) { const c = colour(x + a, z + b); if (c && (2 * c[1] - c[0] - c[2]) / (c[0] + c[1] + c[2] + 0.01) > 0.075) n++; } return n >= 3; };
  for (let z = -half; z < half; z += S) for (let x = -half, from = null; x <= half; x += S) {
    const on = x < half && busy(x + S / 2, z + S / 2) && !grass(x, z);
    if (on && from === null) from = x;
    if (!on && from !== null) { out.push([from - 0.05, z - 0.05, x + 0.05, z - 0.05, x + 0.05, z + S + 0.05, from - 0.05, z + S + 0.05]); from = null; }
  }
  return out;
}

// Trades, never a real firm's name. Two columns of sixteen in one picture
export const NAMES = ['BAKERY', 'Corner Cafe', 'BOOKS', 'Hair & Beauty', 'Pharmacy', 'FISH & CHIPS', 'Florist', 'Opticians', 'NEWSAGENT', 'Dry Cleaners', 'Shoe Repairs', 'ESTATE AGENTS', 'Family Butcher', 'PIZZA', 'Charity Shop', 'Toys & Games',
  'PHONE REPAIRS', 'Barbers', 'Sandwich Bar', 'JEWELLERS', 'Travel Agents', 'Tea Rooms', 'HARDWARE', 'Vinyl Records', 'CYCLES', 'Nail Studio', 'Cards & Gifts', 'Tailoring', 'DRONES & RC', 'Food & Wine', 'FRUIT & VEG', 'Delicatessen'];
const FONTS = ['600 46px Georgia, "Times New Roman", serif', '700 44px Arial, Helvetica, sans-serif', 'italic 600 48px Georgia, "Times New Roman", serif', '700 42px "Trebuchet MS", Verdana, sans-serif'];

/** White names on black, 1024 x 1024: name k in column k / 16, row k % 16 from the top. null where there's no page */
export function signPicture() {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas'); c.width = c.height = 1024;
  const g = c.getContext('2d'); if (!g) return null;
  g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 1024); g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  NAMES.forEach((name, k) => { g.font = FONTS[(k * 5 + (k >> 2)) % FONTS.length]; g.fillText(name, 256 + 512 * (k >> 4), 32 + 64 * (k % 16) + 2, 470); });
  return c;
}
