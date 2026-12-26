// Parked cars. The laser sees them as lumps a metre or two high, just like bushes; the satellite picture tells them apart:
// what stands on tarmac in car-sized pieces is a car. Pure, but for carGeometry().
import * as THREE from 'three';
import { rng } from '../trees3d.js';

/** cells: [x, z, h][] on a `res` grid; rgb(x, z) -> [r, g, b] 0..1. Returns { cars: [x, z, yaw, len, wide, h][], rest: index[], walls: { p, h }[] }
 * where: what the map knows (carPlace() below). Away from roads and car parks hardly a lump is a car (of 60 looked at on satellite pictures 5
 * were): there it takes one car's shape on a house's drive, or a yard full of them side by side. Long, thin and even in the open is a wall. */
export function findCars(cells, res, rgb, where = null) {
  const at = new Map(), key = (i, j) => i * 100003 + j, ij = cells.map(([x, z]) => [Math.floor(z / res + 1e-6), Math.floor(x / res + 1e-6)]);
  ij.forEach(([i, j], q) => at.set(key(i, j), q));
  const seen = new Uint8Array(cells.length), cars = [], rest = [], walls = [];
  const green = (list) => { let t = 0; for (const [x, z] of list) { const [r, g, b] = rgb(x, z); t += (2 * g - r - b) / (r + g + b + 0.01); } return t / Math.max(1, list.length); };
  const paved = (x, z) => { const [r, g, b] = rgb(x, z), hi = Math.max(r, g, b), lo = Math.min(r, g, b); return (2 * g - r - b) / (r + g + b + 0.01) < 0.05 && (hi - lo) / (hi + 0.02) < 0.3; };
  for (let s = 0; s < cells.length; s++) {
    if (seen[s]) continue;
    const got = [s]; seen[s] = 1;
    for (let q = 0; q < got.length; q++) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const k = at.get(key(ij[got[q]][0] + a, ij[got[q]][1] + b)); if (k != null && !seen[k]) { seen[k] = 1; got.push(k); } }
    const n = got.length, hs = got.map((k) => cells[k][2]).sort((a, b) => a - b), top = hs[Math.floor(n * 0.8)];
    let grey = 0, all = 0;
    if (n >= 2 && top > 1 && top < 2.7) {
      const ring = new Set();
      for (const k of got) for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) { const v = key(ij[k][0] + a, ij[k][1] + b); if (!at.has(v) && !ring.has(v)) { ring.add(v); all++; if (paved((ij[k][1] + b + 0.5) * res, (ij[k][0] + a + 0.5) * res)) grey++; } }
    }
    if (!all || grey < all * 0.6) { rest.push(...got); continue; }
    let mx = 0, mz = 0; for (const k of got) { mx += cells[k][0] / n; mz += cells[k][1] / n; }
    let xx = 0, zz = 0, xz = 0; for (const k of got) { const dx = cells[k][0] - mx, dz = cells[k][1] - mz; xx += dx * dx; zz += dz * dz; xz += dx * dz; }
    const yaw = 0.5 * Math.atan2(2 * xz, xx - zz), c = Math.cos(yaw), d = Math.sin(yaw);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    const uv = got.map((k) => { const u = (cells[k][0] - mx) * c + (cells[k][1] - mz) * d, v = -(cells[k][0] - mx) * d + (cells[k][1] - mz) * c; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); return [u, v]; });
    const L = u1 - u0 + res * 0.7, W = v1 - v0 + res * 0.7;
    if (W > 13 || n > 260) { rest.push(...got); continue; }
    if (where) {
      const roomy = got.filter((k) => where.room(cells[k][0], cells[k][1])).length > n * 0.5;
      const yard = W > 3.9 && L > 9 && grey > all * 0.8 && where.reach(mx, mz) && !where.house(mx, mz) && green(got.map((k) => cells[k])) < 0.02, drive = L < 6.6 && W < 3.7 && n > 1 && grey > all * 0.75 && top > 1.25 && where.drive(mx, mz);
      if (roomy ? top < 1.2 : !yard && !drive) {
        const mean = got.reduce((t, k) => t + cells[k][2], 0) / n, even = Math.sqrt(got.reduce((t, k) => t + (cells[k][2] - mean) ** 2, 0) / n);
        if (roomy || (n * res * res) / L > 3.9 || L < 8 || even > 0.35 || where.house(mx, mz) || green(got.map((k) => cells[k])) > 0.03) { rest.push(...got); continue; }
        if (where.known(mx, mz)) continue;          // the map's own wall, fence or hedge stands there
        const bins = Math.max(1, Math.round(L / 6)), at6 = Array.from({ length: bins }, () => [0, 0, 0]);          // it follows them where they bend
        for (const [u, v] of uv) { const e = at6[Math.min(bins - 1, Math.floor(((u - u0) / (u1 - u0)) * bins))]; e[0] += u; e[1] += v; e[2]++; }
        const mid = at6.filter((e) => e[2]).map((e) => [e[0] / e[2], e[1] / e[2]]), end = (u) => uv.reduce((m, e) => (Math.abs(e[0] - u) < Math.abs(m[0] - u) ? e : m));
        walls.push({ p: [end(u0), ...(mid.length > 2 ? mid.slice(1, -1) : []), end(u1)].flatMap(([u, v]) => [mx + u * c - v * d, mz + u * d + v * c]), h: Math.round(Math.min(1.8, mean) * 100) / 100 });
        continue;
      }
    }
    const across = W > 3.9 && L > 5.5, rows = across ? Math.max(1, Math.round(W / 5.2)) : 1, gap = across ? 2.55 : 5.6, many = Math.max(1, Math.round(L / gap));
    for (let r = 0; r < rows; r++) for (let q = 0; q < many; q++) {
      const u = u0 - res * 0.35 + (L * (q + 0.5)) / many, v = v0 - res * 0.35 + (W * (r + 0.5)) / rows;
      let near = 1e9, h = 1.5; uv.forEach(([a, b], k) => { const e = Math.hypot(a - u, b - v); if (e < near) { near = e; h = cells[got[k]][2]; } });
      if (near > res * 1.1) continue;            // an empty bay
      cars.push([mx + u * c - v * d, mz + u * d + v * c, across ? yaw + Math.PI / 2 : yaw, top > 2.05 ? 5 : 4.3, top > 2.05 ? 1.95 : 1.78, Math.min(2.4, Math.max(1.42, Math.min(h, top)))]);
    }
  }
  if (!where) return { cars, rest, walls, clutter: [] };
  const bush = [], clutter = []; for (const k of rest) (isClutter(cells[k][0], cells[k][1], rgb, where) ? clutter : bush).push(k);
  return { cars, rest: bush, walls, clutter };
}

/** Porches, low walls, bins and benches are lumps like a bush. By a house, on a road, a path or the railway one stands on something green in the
 * picture (its cast taken out, balance()), or it's no bush: of 67 with less green than this 4 could have been. Not judged in deep shade */
export function isClutter(x, z, rgb, where) {
  const most = where.house(x, z) || where.room(x, z) || where.path(x, z) ? 0.045 : where.reach(x, z) ? 0.02 : -1; if (most < 0) return false;
  const green = (step) => { let r = 0, g = 0, b = 0, n = 0; for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const c = rgb(x + i * step, z + j * step); if (c) { r += c[0]; g += c[1]; b += c[2]; n++; } } return r + g + b > 0.2 * n ? (2 * g - r - b) / (r + g + b) : 1; };
  return green(2) < most && green(0.75) < most + 0.03;
}

/** What the map says about where cars stand, for findCars. room: see carRoom() in roads.js; near(x, z): a road's edge within a drive's length,
 * reach(x, z): within a yard's; * walls: x0, z0, x1, z1, ... (stride 5) of the buildings; bars: { p: [x, z, ...] }[] of its walls, fences and hedges; paths: { p, w }[], where people walk and trains run */
export function carPlace({ room, near, reach = near, walls = [], bars = [], paths = [] }) {
  const cells = (put) => { const at = new Set(); put((x0, z0, x1, z1, r) => { const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 2)), k = Math.ceil(r / 2); for (let q = 0; q <= n; q++) { const i = Math.floor((x0 + ((x1 - x0) * q) / n) / 2), j = Math.floor((z0 + ((z1 - z0) * q) / n) / 2); for (let a = -k; a <= k; a++) for (let b = -k; b <= k; b++) if (Math.hypot(a, b) * 2 <= r) at.add((i + a) * 100003 + j + b); } }); return (x, z) => at.has(Math.floor(x / 2) * 100003 + Math.floor(z / 2)); };
  const house = cells((line) => { for (let q = 0; q + 3 < walls.length; q += 5) line(walls[q], walls[q + 1], walls[q + 2], walls[q + 3], 8); });
  const known = cells((line) => { for (const { p } of bars) for (let q = 0; q + 3 < p.length; q += 2) line(p[q], p[q + 1], p[q + 2], p[q + 3], 3); });
  const path = cells((line) => { for (const { p, w } of paths) for (let q = 0; q + 3 < p.length; q += 2) line(p[q], p[q + 1], p[q + 2], p[q + 3], w / 2 + 3); });
  return { room, reach, house, known, path, drive: (x, z) => near(x, z) && house(x, z) };
}

/** Cleared since the laser flew: the picture shows nothing but even, bare ground, ten metres across, where a bush or a car would be. Not
 * for grass (a bush can look just like it), shade or cloud. rgb: as it comes; it covers -lim..lim, what's looked at stays inside. On 24 places looked at 22 were empty, the rest hard to tell */
export function cleared(x, z, rgb, lim = Infinity) {
  x = Math.max(5 - lim, Math.min(lim - 5, x)); z = Math.max(5 - lim, Math.min(lim - 5, z));
  let r = 0, g = 0, b = 0, l = 0, ll = 0;
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) { const c = rgb(x + j * 2, z + i * 2), v = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]; r += c[0] / 25; g += c[1] / 25; b += c[2] / 25; l += v / 25; ll += v * v / 25; }
  const mean = (r + g + b) / 3;
  return ll - l * l < 0.032 * 0.032 && mean > 0.2 && mean < 0.8 && r - b > 0.08 * r && 2 * g - r - b < 0.05 * (r + g + b);
}

const STEEPEST = 0.3;        // nobody parks on a slope like this: 17 degrees

/** Quay walls, rocks and mud are as high and as grey as cars, and so is what lies under a bridge (the picture shows its deck). Beside
 * water and under a deck only what stands where the map has room for a car is one. wet(x, z), under(x, z), room(x, z) -> boolean; ground(x, z) -> height */
export function realCar([x, z, yaw = 0, len = 4.3, wide = 1.8], { wet, under, room, ground, low }) {
  if (ground) {                                      // under its own wheels: a bank beside the bay doesn't count
    const c = Math.cos(yaw), d = Math.sin(yaw), l = len / 2, w = wide / 2;
    if (Math.hypot((ground(x + c * l, z + d * l) - ground(x - c * l, z - d * l)) / len, (ground(x - d * w, z + c * w) - ground(x + d * w, z - c * w)) / wide) > STEEPEST) return false;
  }
  if (low?.(x, z)) return false;          // no room for one below this deck: it's the bridge's own abutment
  if (room(x, z)) return !wet(x, z);
  if (under(x, z) || wet(x, z)) return false;
  for (const d of [4, 8, 12]) for (let a = 0; a < 16; a++) if (wet(x + Math.cos(a * 0.3927) * d, z + Math.sin(a * 0.3927) * d)) return false;
  return true;
}

export const PAINT = [0xc4c6c7, 0xcccdcc, 0x868b90, 0x595e64, 0x25282c, 0x141518, 0x1b3357, 0x28527f, 0x851b1e, 0x4f1618, 0x2a3e33, 0xa39c8d];

// One metre long, wide and high, nose along +x; paint is white for the instance's own colour
/** far: 0 with wheels and lamps, 1 without (a car is ~20 dots long on screen), 2 a body and a cabin */
export function carGeometry(far = 0) {
  const pos = [], col = [], idx = [];
  const loop = (pts, w0, w1, tint) => {          // a shape seen from the side, pulled out to both sides
    const b = pos.length / 3, n = pts.length;
    for (const s of [-1, 1]) for (const [x, y, k = 0] of pts) { pos.push(x, y, s * (k ? w1 : w0)); col.push(...tint); }
    for (let i = 0; i < n; i++) { const j = (i + 1) % n; idx.push(b + i, b + j, b + n + i, b + j, b + n + j, b + n + i); }
    for (let i = 1; i < n - 1; i++) idx.push(b, b + i + 1, b + i, b + n, b + n + i, b + n + i + 1);
  };
  const paint = [1, 1, 1], glass = [0.035, 0.045, 0.055], tyre = [0.02, 0.02, 0.02], light = [0.9, 0.9, 0.85], tail = [0.5, 0.02, 0.02];
  if (far > 1) {
    loop([[-0.49, 0.1], [0.49, 0.1], [0.48, 0.56], [-0.48, 0.62]], 0.48, 0.48, paint);
    loop([[-0.4, 0.61], [0.23, 0.6], [0.07, 0.96, 1], [-0.3, 0.97, 1]], 0.455, 0.37, [0.3, 0.3, 0.31]);          // glass and roof in one
  } else {
  loop([[-0.49, 0.16], [0.48, 0.14], [0.5, 0.34], [0.46, 0.5], [0.24, 0.6], [-0.44, 0.62], [-0.5, 0.52]], 0.48, 0.48, paint);
  loop([[-0.4, 0.61], [0.23, 0.6], [0.07, 0.95, 1], [-0.3, 0.96, 1]], 0.455, 0.37, glass);
  loop([[-0.31, 0.95, 1], [0.08, 0.945, 1], [0.05, 1, 1], [-0.27, 1, 1]], 0.38, 0.38, paint);
  if (far) loop([[-0.42, 0.02], [0.42, 0.02], [0.42, 0.24], [-0.42, 0.24]], 0.482, 0.482, tyre);
  else {
  for (const x of [-0.31, 0.31]) loop(Array.from({ length: 10 }, (_, i) => [x + Math.cos(i * 0.6283) * 0.075, 0.2 + Math.sin(i * 0.6283) * 0.21]), 0.5, 0.5, tyre);
  loop([[0.47, 0.36], [0.503, 0.36], [0.485, 0.46], [0.46, 0.46]], 0.44, 0.44, light);
  loop([[-0.503, 0.42], [-0.48, 0.42], [-0.48, 0.54], [-0.505, 0.52]], 0.46, 0.46, tail);
  }
  }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx);
  const f = g.toNonIndexed(); g.dispose(); f.computeVertexNormals();
  return f;
}

/** The dice of the car at (x, z). Its first throw says whether it stands the other way round (under a half) */
export const carDice = (x, z) => rng(Math.round(Math.fround(x) * 10) * 73856093 ^ Math.round(Math.fround(z) * 10) * 19349663);

let shell = null;
/** What there is to hit of a parked car: its body and cabin as they are drawn from afar, nine numbers a triangle, pushed onto `out`.
 *  car: [x, z, yaw, length, width, height]; y: the ground there; slope: how it is tilted */
export function carShell([x, z, yaw, l, w, h], y, slope = 0, out = []) {
  if (!shell) { const g = carGeometry(2); shell = Array.from(g.attributes.position.array); g.dispose(); }
  const t = carDice(x, z)() < 0.5 ? -1 : 1, c = Math.cos(yaw) * t, d = Math.sin(yaw) * t, a = Math.cos(slope), b = Math.sin(slope) * t;
  for (let q = 0; q < shell.length; q += 3) { const u = shell[q] * l, v = shell[q + 1] * h, s = shell[q + 2] * w, f = u * a - v * b; out.push(x + c * f - d * s, y + u * b + v * a, z + d * f + c * s); }
  return out;
}

/** Breaking waves come back from the laser as a line of low lumps: at tide level, not leaf green, open water close by.
 * y: metres above the sea; rgb: the picture there, 0..1; wet(x, z): see byWater */
export function isSurf(x, z, y, [r, g, b], wet) {
  if (y > 2 || (g > r * 0.98 && g > b * 1.35)) return false;
  return wet(x, z);
}

/** Is there water within 160 m (the map's water stops at low tide)? water(x, z) -> boolean. Worked out once per 16 m block. */
export function byWater(water) {
  const known = new Map();
  return (x, z) => {
    const i = Math.floor(x / 16), j = Math.floor(z / 16), k = `${i},${j}`;
    if (known.has(k)) return known.get(k);
    let hit = false;
    for (let d = 0; d <= 160 && !hit; d += 10) for (let a = 0; a < 16 && !hit; a++) hit = water(i * 16 + 8 + Math.cos(a * 0.3927) * d, j * 16 + 8 + Math.sin(a * 0.3927) * d);
    known.set(k, hit);
    return hit;
  };
}

/** Does a fence, a wall or a hedge run through a car? car: [x, z, yaw, length, width], bars: [{ p: [x, z, ...] }] */
export function astride([x, z, yaw, l, w], bars) {
  const c = Math.cos(yaw), s = Math.sin(yaw), a = l / 2 - 0.1, b = w / 2 - 0.1;
  for (const { p } of bars) for (let q = 0; q + 3 < p.length; q += 2) {
    const u0 = (p[q] - x) * c + (p[q + 1] - z) * s, v0 = (p[q + 1] - z) * c - (p[q] - x) * s, du = (p[q + 2] - x) * c + (p[q + 3] - z) * s - u0, dv = (p[q + 3] - z) * c - (p[q + 2] - x) * s - v0;
    let from = 0, to = 1;          // the part of it that lies in the car
    for (const [o, d, e] of [[u0, du, a], [v0, dv, b]]) {
      if (Math.abs(d) < 1e-9) { if (Math.abs(o) > e) to = -1; continue; }
      const m = (-e - o) / d, n = (e - o) / d; from = Math.max(from, Math.min(m, n)); to = Math.min(to, Math.max(m, n));
    }
    if (to > from) return true;
  }
  return false;
}
