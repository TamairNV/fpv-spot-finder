// Car parks: bays laid out in rows to fit the cars the laser saw there, and those cars stood in them. The map gives the car park's
// outline and the lanes through it; how the bays lie is worked out here, not known. Pure; runs in tile.worker.js and on the page.
export const WIDE = 2.5, DEEP = 5, AISLE = 6;
const ROUND = 2 * DEEP + AISLE, R = 0.5;

/** A picture has a cast: what the map says is tarmac should come out grey. rgb(x, z) -> [r, g, b]; at: [x, z][] on tarmac */
export function balance(rgb, at) {
  const seen = at.map(([x, z]) => rgb(x, z)).filter(Boolean);
  if (seen.length < 40) return rgb;
  const mid = [0, 1, 2].map((k) => seen.map((c) => c[k]).sort((a, b) => a - b)[seen.length >> 1]), all = (mid[0] + mid[1] + mid[2]) / 3;
  if (all < 0.06) return rgb;
  const gain = mid.map((v) => Math.max(0.78, Math.min(1.28, all / Math.max(0.02, v))));
  return (x, z) => { const c = rgb(x, z); return c && [c[0] * gain[0], c[1] * gain[1], c[2] * gain[2]]; };
}

const leafy = ([r, g, b]) => (2 * g - r - b) / (r + g + b + 0.01) > 0.075;

/** Lumps of the laser's that can be cars standing in this car park: not leaf green, not a wall. cells: [x, z, h][] -> their numbers */
export function carLumps(p, cells, res, rgb) {
  const at = new Map(), key = (x, z) => Math.floor(z / res + 1e-6) * 100003 + Math.floor(x / res + 1e-6), out = [], seen = new Set();
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let q = 0; q < p.length; q += 2) { x0 = Math.min(x0, p[q]); x1 = Math.max(x1, p[q]); z0 = Math.min(z0, p[q + 1]); z1 = Math.max(z1, p[q + 1]); }
  cells.forEach(([x, z], i) => { if (x > x0 && x < x1 && z > z0 && z < z1 && inside(p, x, z)) at.set(key(x, z), i); });
  for (const s of at.values()) {
    if (seen.has(s)) continue;
    const got = [s]; seen.add(s);
    for (let q = 0; q < got.length; q++) for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) { const k = at.get(key(cells[got[q]][0] + a * res, cells[got[q]][1] + b * res)); if (k != null && !seen.has(k)) { seen.add(k); got.push(k); } }
    const hs = got.map((k) => cells[k][2]).sort((a, b) => a - b), top = hs[Math.floor(hs.length * 0.8)];
    if (top < 0.95 || top > 2.9) continue;
    if (got.filter((k) => leafy(rgb(cells[k][0], cells[k][1]) || [0, 1, 0])).length > got.length * 0.5) continue;
    out.push(...got);
  }
  return out;
}

export function inside(p, x, z) {
  let c = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if ((p[i + 1] > z) !== (p[j + 1] > z) && x < ((p[j] - p[i]) * (z - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) c = !c;
  return c;
}

// The ways it may lie, 0 to 90 degrees: along most of its outline, along the next most, and along the longest rows of lumps
function lies(p, lumps) {
  const e = [], out = [];
  for (let q = 0; q < p.length; q += 2) { const r = (q + 2) % p.length, dx = p[r] - p[q], dz = p[r + 1] - p[q + 1], l = Math.hypot(dx, dz); if (l > 1) e.push([Math.atan2(dz, dx), l]); }
  const put = (a) => { if (out.every((b) => Math.cos(4 * (a - b)) < 0.93)) out.push(a); };
  const sums = e.map(([a]) => {
    let s = 0, c = 0, w = 0;
    for (const [b, l] of e) if (Math.cos(4 * (b - a)) > 0.88) { s += Math.sin(4 * b) * l; c += Math.cos(4 * b) * l; w += l; }
    return [w, Math.atan2(s, c) / 4];
  }).sort((x, y) => y[0] - x[0]);
  for (const [, a] of sums) if (out.length < 2) put(a);
  // which way is a lump's next one, a few cars on? The commonest of 18 ways
  if (lumps.length > 7 && lumps.length < 900) {
    const n = new Float32Array(18), s = new Float32Array(18), c = new Float32Array(18);
    for (let i = 0; i < lumps.length; i++) for (let j = 0; j < i; j++) {
      const dx = lumps[i][0] - lumps[j][0], dz = lumps[i][1] - lumps[j][1], l = Math.hypot(dx, dz); if (l < 5 || l > 16) continue;
      const a = Math.atan2(dz, dx), k = Math.floor((((a / (Math.PI / 2)) % 1 + 1) % 1) * 18) % 18; n[k]++; s[k] += Math.sin(4 * a); c[k] += Math.cos(4 * a);
    }
    const k = n.indexOf(Math.max(...n)); if (n[k]) put(Math.atan2(s[k], c[k]) / 4);
  }
  return out;
}

/** p: the outline [x, z, ...]; lumps: [x, z, h][] to fit; roads: strokes { p, w, kind } -> bays [x, z, yaw, ...], yaw along a car's length */
export function layBays(p, lumps, roads) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let q = 0; q < p.length; q += 2) { x0 = Math.min(x0, p[q]); x1 = Math.max(x1, p[q]); z0 = Math.min(z0, p[q + 1]); z1 = Math.max(z1, p[q + 1]); }
  const nx = Math.ceil((x1 - x0) / R), nz = Math.ceil((z1 - z0) / R);
  if (!(nx > 8 && nz > 8) || nx * nz > 1.2e6) return new Float32Array(0);
  const mask = new Uint8Array(nx * nz);          // 1 a bay can be here, 2 a lane
  for (let i = 0; i < nz; i++) {
    const z = z0 + (i + 0.5) * R, cut = [];
    for (let q = 0; q < p.length; q += 2) { const r = (q + 2) % p.length; if ((p[q + 1] > z) !== (p[r + 1] > z)) cut.push(p[q] + ((z - p[q + 1]) / (p[r + 1] - p[q + 1])) * (p[r] - p[q])); }
    cut.sort((a, b) => a - b);
    for (let c = 0; c + 1 < cut.length; c += 2) for (let j = Math.max(0, Math.ceil((cut[c] - x0) / R - 0.5)); j < nx && x0 + (j + 0.5) * R < cut[c + 1]; j++) mask[i * nx + j] = 1;
  }
  for (const s of roads) if (s.kind < 3) for (let q = 0; q + 3 < s.p.length; q += 2) {
    const [ax, az, bx, bz] = [s.p[q], s.p[q + 1], s.p[q + 2], s.p[q + 3]], r = s.w / 2 + 0.2, dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
    for (let i = Math.max(0, Math.floor((Math.min(az, bz) - r - z0) / R)); i <= Math.min(nz - 1, (Math.max(az, bz) + r - z0) / R); i++) for (let j = Math.max(0, Math.floor((Math.min(ax, bx) - r - x0) / R)); j <= Math.min(nx - 1, (Math.max(ax, bx) + r - x0) / R); j++) {
      const x = x0 + (j + 0.5) * R, z = z0 + (i + 0.5) * R, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      if ((x - ax - t * dx) ** 2 + (z - az - t * dz) ** 2 < r * r) mask[i * nx + j] = 2;
    }
  }
  const look = (x, z) => { const i = Math.floor((z - z0) / R), j = Math.floor((x - x0) / R); return i >= 0 && j >= 0 && i < nz && j < nx ? mask[i * nx + j] : 0; };
  const take = (a, up, vp) => {
    const c = Math.cos(a), d = Math.sin(a);          // u along the rows, v across them
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (let q = 0; q < p.length; q += 2) { const u = p[q] * c + p[q + 1] * d, v = -p[q] * d + p[q + 1] * c; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const rows = new Map();
    for (let k = -1, b = v0 + vp - ROUND; b < v1; k++, b += ROUND) for (const [v, way] of [[b + DEEP / 2, 1], [b + DEEP + AISLE + DEEP / 2, -1]]) {
      if (v < v0 || v > v1) continue;
      let run = []; const row = [], end = () => { if (run.length > 2) row.push(...run); run = []; };
      for (let u = u0 + up + WIDE / 2, n = 0; u < u1; u += WIDE, n++) {
        const at = (e, f) => look((u + e) * c - (v + f * way) * d, (u + e) * d + (v + f * way) * c);
        // all of it in the car park and off its lanes, and a lane or room for one in front
        const ok = at(0, 0) === 1 && at(-1.1, -2.3) === 1 && at(1.1, -2.3) === 1 && at(-1.1, 2.3) === 1 && at(1.1, 2.3) === 1 && at(-1.1, 0) === 1 && at(1.1, 0) === 1 && at(0, 3.6) > 0 && at(0, 6) > 0;
        if (ok) run.push([u, n]); else end();
      }
      end();
      if (row.length) rows.set(`${k},${way}`, { v, way, us: row });
    }
    let bays = 0, held = 0;
    for (const r of rows.values()) bays += r.us.length;
    for (const [x, z] of lumps) {
      const u = x * c + z * d, v = -x * d + z * c;
      for (const r of rows.values()) if (Math.abs(v - r.v) < DEEP / 2 && r.us.some(([w]) => Math.abs(w - u) <= WIDE / 2)) { held++; break; }
    }
    return { score: bays + 5 * held, rows, a, c, d };
  };
  let best = { score: 0 }, how = null;
  for (const way of lies(p, lumps)) for (const a of [way, way + Math.PI / 2]) for (let vp = 0; vp < ROUND; vp++) { const t = take(a, 0, vp); if (t.score > best.score) { best = t; how = [a, vp]; } }
  if (!how) return new Float32Array(0);
  for (let up = 0.5; up < WIDE; up += 0.5) { const t = take(how[0], up, how[1]); if (t.score > best.score) best = t; }
  const out = [];
  for (const { v, way, us } of best.rows.values()) for (const [u] of us) out.push(u * best.c - v * best.d, u * best.d + v * best.c, best.a + way * Math.PI / 2);
  return Float32Array.from(out);
}

/**
 * Cars in those bays, one for each that has a lump in it, and along the lane for a small lump by itself between the rows.
 * -> { cars: [x, z, yaw, len, wide, h][], each with .from = the numbers of its lumps; used: the numbers of the lumps that are done with }
 */
export function fillBays(bays, cells, numbers, res) {
  const held = [], used = new Set(), cars = [], taken = new Set(), at = new Map(), key = (x, z) => Math.floor(z / res + 1e-6) * 100003 + Math.floor(x / res + 1e-6);
  for (const k of numbers) { const c = key(cells[k][0], cells[k][1]); at.has(c) ? at.get(c).push(k) : at.set(c, [k]); }
  const round = (x, z, m) => { const out = [], n = Math.ceil(m / res); for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) { const l = at.get(key(x + j * res, z + i * res)); if (l) out.push(...l); } return out; };
  const beside = (k, set) => round(cells[k][0], cells[k][1], res).filter((t) => t !== k && set(t) && Math.abs(cells[t][0] - cells[k][0]) < res * 1.1 && Math.abs(cells[t][1] - cells[k][1]) < res * 1.1);
  const put = (car, from) => { car.from = from; cars.push(car); };
  for (let q = 0; q < bays.length; q += 3) {
    const [x, z, a] = [bays[q], bays[q + 1], bays[q + 2]], c = Math.cos(a), d = Math.sin(a);
    const got = round(x, z, 4).filter((k) => { const dx = cells[k][0] - x, dz = cells[k][1] - z; return Math.abs(dx * c + dz * d) < DEEP / 2 + 0.2 && Math.abs(dz * c - dx * d) < WIDE / 2 + 0.1; });
    if (got.length) held.push({ x, z, a, got });
  }
  held.sort((p, q) => q.got.length - p.got.length);
  for (const { x, z, a, got } of held) {
    const free = got.filter((k) => !taken.has(k));
    if (!free.length || (free.length === 1 && beside(free[0], (t) => taken.has(t)).length)) continue;          // the edge of the car next to it
    const h = Math.max(...free.map((k) => cells[k][2])), r = Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453) % 1, s = (r * 7) % 1, c = Math.cos(a), d = Math.sin(a), on = (s - 0.5) * 0.5, off = (r - 0.5) * 0.24;
    for (const k of free) { taken.add(k); used.add(k); }
    put([x + c * on - d * off, z + d * on + c * off, a + (r - 0.5) * 0.05, h > 2.05 ? 5 : 4.3, h > 2.05 ? 1.95 : 1.78, Math.min(2.4, Math.max(1.42, h))], free);
  }
  for (const k of numbers) if (!used.has(k) && beside(k, (t) => taken.has(t)).length) used.add(k);          // the rest of those same cars
  const spots = new Map(), box = (x, z) => Math.floor(z / 4) * 100003 + Math.floor(x / 4), stand = (c) => { const b = box(c[0], c[1]); spots.has(b) ? spots.get(b).push(c) : spots.set(b, [c]); };
  cars.forEach(stand);
  const clear = (x, z) => { for (let i = -4; i < 5; i += 4) for (let j = -4; j < 5; j += 4) if (spots.get(box(x + j, z + i))?.some((c) => Math.hypot(c[0] - x, c[1] - z) <= 4)) return false; return true; };
  if (bays.length) for (const k of numbers) {
    if (used.has(k)) continue;
    const got = [k, ...beside(k, (t) => !used.has(t))];
    if (got.length > 2) continue;
    const x = got.reduce((s, l) => s + cells[l][0], 0) / got.length, z = got.reduce((s, l) => s + cells[l][1], 0) / got.length, h = Math.max(...got.map((l) => cells[l][2]));
    if (!clear(x, z)) continue;          // stays what it was
    for (const l of got) used.add(l);
    put([x, z, bays[2] + Math.PI / 2, 4.3, 1.78, Math.min(2.4, Math.max(1.42, h))], got); stand(cars[cars.length - 1]);
  }
  return { cars, used };
}
