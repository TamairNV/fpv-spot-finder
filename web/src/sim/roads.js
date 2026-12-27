// Roads on the ground close to you: tarmac, kerbs, pavements, paint, car parks and railways, drawn from the map's own lines
// (docs/world-contract.md, `rd`) into one picture that follows you. The satellite picture is a smear at that distance, parked
// cars and all. Lists and painting here are pure and run in tile.worker.js; the shader is in terraindetail.js.
import { paintPitches } from './pitches.js';

export const MAJOR = 0, MINOR = 1, SERVICE = 2, WALK = 3, PARK = 4, RAIL = 5, DRIVE = 6, FLOOR = 7;          // the last from the cars, not the map (drives.js), and what's under an open roof (`fl` in the square's file)
export const RAILS = 2;                     // hardCells: a railway
export const SPAN = 256;                    // metres the picture covers
export const WIDE = 900;                    // the coarse one for all that's further off
export const NEAR = 60;                     // the sharper one right under you
const PAVE = 1.9, KERB = 0.16;
const slip = (s) => s.one && s.kind === MAJOR && !s.pave && s.w <= 5, lined = (s) => s.fast || slip(s);
/** Metres of tarmac: a fast road that runs one way, and a slip road, have a metre-wide strip outside each edge line */
export const tarmac = (s) => ((s.one && s.fast) || slip(s) ? s.w + 2 : s.fast ? s.w + 0.5 : s.w);

/** A line moved sideways by `by` metres (left of the way it runs when positive): [x, z, ...] */
export function beside(p, by) {
  const out = [], n = p.length / 2;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1) * 2, b = Math.min(n - 1, i + 1) * 2, dx = p[b] - p[a], dz = p[b + 1] - p[a + 1], l = Math.hypot(dx, dz) || 1;
    out.push(p[i * 2] + (dz / l) * by, p[i * 2 + 1] - (dx / l) * by);
  }
  return out;
}

/** Part of a roundabout: one way, and always bending to the right. Its right-hand side is the island: no pavement, nobody walks there */
export function ring(p) {
  let turn = 0, long = 0, a = null;
  for (let q = 0; q + 3 < p.length; q += 2) {
    const dx = p[q + 2] - p[q], dz = p[q + 3] - p[q + 1], l = Math.hypot(dx, dz); if (l < 0.05) continue;
    const b = Math.atan2(dz, dx); if (a !== null) turn += Math.atan2(Math.sin(b - a), Math.cos(b - a)); a = b; long += l;
  }
  return turn > 0.25 && long / turn < 60;
}

/** A square's `rd` -> strokes in the simulator's metres: { kind, w, pave, p: [x, z, ...] } */
export function strokes(rd, x0 = 0, z0 = 0) {
  const out = [];
  for (const r of Array.isArray(rd) ? rd : []) {
    if (!Array.isArray(r) || r.length < 7 || r.length % 2 === 0 || !r.every(Number.isFinite)) continue;
    const p = new Float32Array(r.length - 3);
    for (let q = 0; q < p.length; q += 2) { p[q] = r[q + 3] / 10 + x0; p[q + 1] = r[q + 4] / 10 + z0; }
    const f = r[2] | 0; out.push({ kind: r[0], w: r[1] / 10, pave: !!(f & 1), ...(f & 2 ? { one: true, ...(ring(p) ? { ring: true } : null) } : null), ...(f & 4 ? { fast: true } : null), p });          // one: one way, as drawn; fast: 50 mph or more
  }
  return out;
}

/** Which 2 m cells of a square are hard ground, where no grass grows: 1, on a railway 2. n x n, row 0 north */
export function hardCells(list, n, size) {
  const out = new Uint8Array(n * n), res = size / n, half = size / 2;
  for (const road of list) {
    const { kind, pave, p } = road, w = tarmac(road);
    if (kind === PARK || kind === FLOOR) {
      let z0 = Infinity, z1 = -Infinity; for (let q = 1; q < p.length; q += 2) { z0 = Math.min(z0, p[q]); z1 = Math.max(z1, p[q]); }
      for (let i = Math.max(0, Math.floor((z0 + half) / res)); i < Math.min(n, (z1 + half) / res); i++) {
        const z = (i + 0.5) * res - half, cut = [];
        for (let q = 0; q < p.length; q += 2) { const r = (q + 2) % p.length; if ((p[q + 1] > z) !== (p[r + 1] > z)) cut.push(p[q] + ((z - p[q + 1]) / (p[r + 1] - p[q + 1])) * (p[r] - p[q])); }
        cut.sort((a, b) => a - b);
        for (let c = 0; c + 1 < cut.length; c += 2) for (let j = Math.max(0, Math.ceil((cut[c] + half) / res - 0.5)); j < n && (j + 0.5) * res - half < cut[c + 1]; j++) out[i * n + j] = 1;
      }
      continue;
    }
    const r = w / 2 + (pave ? PAVE : 0) + (kind === RAIL ? 0.8 : 0.2), v = kind === RAIL ? RAILS : 1;
    for (let q = 0; q + 3 < p.length; q += 2) {
      const [ax, az, bx, bz] = [p[q], p[q + 1], p[q + 2], p[q + 3]], dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
      for (let i = Math.max(0, Math.floor((Math.min(az, bz) - r + half) / res)); i <= Math.min(n - 1, Math.floor((Math.max(az, bz) + r + half) / res)); i++) for (let j = Math.max(0, Math.floor((Math.min(ax, bx) - r + half) / res)); j <= Math.min(n - 1, Math.floor((Math.max(ax, bx) + r + half) / res)); j++) {
        const x = (j + 0.5) * res - half, z = (i + 0.5) * res - half, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        if ((x - ax - t * dx) ** 2 + (z - az - t * dz) ** 2 < r * r && out[i * n + j] < v) out[i * n + j] = v;
      }
    }
  }
  // the rounded corners of junctions
  const nodes = junctions(list, 0, 0, half), mark = (x, z) => { const i = Math.floor((z + half) / res), j = Math.floor((x + half) / res); if (i >= 0 && j >= 0 && i < n && j < n) out[i * n + j] ||= 1; };
  for (const [a, c, b] of [...corners(nodes), ...corners(nodes, PAVE)]) { mark(...c); mark((a[0] + 2 * c[0] + b[0]) / 4, (a[1] + 2 * c[1] + b[1]) / 4); }
  return out;
}

/** Roads without the stretches that lie in water by the map: rivers have no fords here. wet(x, z) -> boolean */
export function dryRoads(list, wet) {
  const out = [];
  for (const r of list) {
    let p = [];
    const end = () => { if (p.length > 3) out.push({ ...r, p }); p = []; };
    for (let q = 0; q + 3 < r.p.length; q += 2) {
      const [ax, az, bx, bz] = [r.p[q], r.p[q + 1], r.p[q + 2], r.p[q + 3]], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));           // finer than the 2 m water cells
      const at = (i) => [ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n];
      let last = -1;                                  // the dry stretch so far ends here
      for (let i = 0; i <= n; i++) {
        if (!wet(...at(i))) { if (!p.length) p.push(...at(i)); last = i; continue; }
        if (last > 0) p.push(...at(last));
        end(); last = -1;
      }
      if (last > 0) p.push(bx, bz);
    }
    end();
  }
  return out;
}

/** (x, z) -> could a car be parked here, by the map? On a road, along its kerb (`by` metres out) or in a car park of a size-metre square round 0, 0 */
export function carRoom(list, size, by = 2.5) {
  if (!list.some((r) => r.kind !== DRIVE)) return () => true;             // no roads known here: the laser and the picture decide
  const n = Math.ceil(size / 2), grid = hardCells(list.filter((r) => r.kind < WALK || r.kind === PARK).map((r) => ({ ...r, pave: false, w: r.w + 2 * by })), n, size);
  return (x, z) => { const i = Math.floor((z / size + 0.5) * n), j = Math.floor((x / size + 0.5) * n); return i >= 0 && j >= 0 && i < n && j < n && grid[i * n + j] === 1; };
}

/** Bushes stay behind the pavement and off paths. That one stands there is measured, how wide the pavement is isn't: one that would hang over the road
 * steps back, up to 3 m, and goes where there's no room for it. all: [x, z][]; walls: x0, z0, x1, z1, ... (stride 5)
 * -> for each its place, or null */
export function behindKerb(list, all, walls = []) {
  const ways = list.filter((r) => r.kind <= WALK && !r.shut).map(({ p, w, pave, kind, ...r }) => { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (let q = 0; q < p.length; q += 2) { x0 = Math.min(x0, p[q]); x1 = Math.max(x1, p[q]); z0 = Math.min(z0, p[q + 1]); z1 = Math.max(z1, p[q + 1]); } const out = kind === WALK ? w / 2 + 0.7 : tarmac({ w, pave, kind, ...r }) / 2 + (pave ? PAVE + 0.95 : 1.3); return { p, out, x0: x0 - out, x1: x1 + out, z0: z0 - out, z1: z1 + out }; });
  const to = (x, z, p) => { let d = Infinity, u = 0, v = 0; for (let q = 0; q + 3 < p.length; q += 2) { const dx = p[q + 2] - p[q], dz = p[q + 3] - p[q + 1], t = Math.max(0, Math.min(1, ((x - p[q]) * dx + (z - p[q + 1]) * dz) / (dx * dx + dz * dz || 1))), a = x - p[q] - dx * t, b = z - p[q + 1] - dz * t, e = Math.hypot(a, b); if (e < d) { d = e; u = a; v = b; } } return [d, u, v]; };
  const worst = (x, z) => { let got = null, most = 0.05; for (const w of ways) if (x > w.x0 && x < w.x1 && z > w.z0 && z < w.z1) { const [d, u, v] = to(x, z, w.p); if (w.out - d > most) { most = w.out - d; got = [d, u, v, w.out]; } } return got; };
  const taken = new Set(), key = (x, z) => Math.floor(x / 1.3) * 100003 + Math.floor(z / 1.3), moved = [];
  const at = all.map(([x, z], i) => { if (worst(x, z)) { moved.push(i); return null; } taken.add(key(x, z)); return [x, z]; });
  for (const i of moved) {
    let [x, z] = all[i], on = worst(x, z);
    for (let k = 0; k < 3 && on; k++) { const [d, u, v, out] = on; if (d < 0.2) break; x += (u / d) * (out - d); z += (v / d) * (out - d); on = worst(x, z); }
    if (on || Math.hypot(x - all[i][0], z - all[i][1]) > 3 || taken.has(key(x, z))) continue;
    let shut = false; for (let q = 0; q + 4 < walls.length && !shut; q += 5) if (Math.abs(walls[q] - x) < 40 && Math.abs(walls[q + 1] - z) < 40) shut = to(x, z, walls.slice(q, q + 4))[0] < 0.7;
    if (!shut) { taken.add(key(x, z)); at[i] = [x, z]; }
  }
  return at;
}

/** The map doesn't say which car parks are fields: those that are mostly green in the picture, its cast taken out (balance() in bays.js: without that
 * more than a third of the tarmac ones were lawn). One cut at the square's border must be greener: the next square judges the rest of it. rgb(x, z) -> [r, g, b] */
export function greenPark({ p }, size, rgb) {
  let n = 0, green = 0;
  hardCells([{ kind: PARK, p }], 160, size).forEach((v, k) => { if (!v) return; const [r, g, b] = rgb((k % 160 + 0.5) * size / 160 - size / 2, (Math.floor(k / 160) + 0.5) * size / 160 - size / 2); n++; if (g > r * 1.04 && g > b * 1.08) green++; });
  return n > 0 && green > (p.some((v) => Math.abs(v) >= size / 2) ? 0.9 : 0.6) * n;
}

/** Where roads meet, up to `reach` from (x, z): { x, z, arms: [{ dx, dz (outwards), w, kind, pave, run (one stroke right through) }] } */
export function junctions(list, x, z, reach) {
  const out = [], roads = list.filter((s) => s.kind <= SERVICE), seen = new Map();
  for (const s of roads) for (const e of [0, s.p.length - 2]) {
    const px = s.p[e], pz = s.p[e + 1], kx = Math.round(px / 1.2), kz = Math.round(pz / 1.2);
    if (Math.abs(px - x) > reach || Math.abs(pz - z) > reach) continue;
    let known = false;
    for (let i = -1; i < 2 && !known; i++) for (let j = -1; j < 2 && !known; j++) known = (seen.get(`${kx + i},${kz + j}`) || []).some((n) => Math.hypot(n.x - px, n.z - pz) < 0.6);
    if (known) continue;
    const node = { x: px, z: pz, arms: [] }, key = `${kx},${kz}`;
    seen.has(key) ? seen.get(key).push(node) : seen.set(key, [node]);
    // outwards along o from its point t of segment q: 4 m on, so that a tiny first piece doesn't set the direction
    const arm = (o, q, step, run) => {
      let dx = 0, dz = 0, l = 0;
      for (let i = q; i >= 0 && i < o.p.length && l < 4; i += step) { dx = o.p[i] - px; dz = o.p[i + 1] - pz; l = Math.hypot(dx, dz); }
      if (l < 2) return;
      dx /= l; dz /= l;
      const flow = o.one ? step / 2 : 0;          // 1: traffic leaves this way, -1: it arrives, 0: both
      const same = node.arms.find((a) => a.dx * dx + a.dz * dz > 0.99);          // the same road from the next square, or drawn twice
      if (same) { same.w = Math.max(same.w, o.w); same.kind = Math.min(same.kind, o.kind); same.run ||= run; same.pave ||= o.pave; if (same.flow !== flow) same.flow = 0; } else node.arms.push({ dx, dz, flow, w: o.w, kind: o.kind, pave: o.pave, run });
    };
    for (const o of roads) for (let q = 0; q + 3 < o.p.length; q += 2) {
      const ax = o.p[q], az = o.p[q + 1], ux = o.p[q + 2] - ax, uz = o.p[q + 3] - az, u2 = ux * ux + uz * uz;
      if (!u2 || Math.min(ax, ax + ux) > px + 1 || Math.max(ax, ax + ux) < px - 1 || Math.min(az, az + uz) > pz + 1 || Math.max(az, az + uz) < pz - 1) continue;
      const t = Math.max(0, Math.min(1, ((px - ax) * ux + (pz - az) * uz) / u2)), u = Math.sqrt(u2);
      if (Math.hypot(px - ax - t * ux, pz - az - t * uz) > 0.6) continue;
      const first = q === 0 && t * u < 0.6, last = q + 4 === o.p.length && (1 - t) * u < 0.6;
      if (!first) arm(o, q, -2, !last);
      if (!last) arm(o, q + 2, 2, !first);
      break;
    }
    if (node.arms.length > 2) out.push(node);
  }
  return out;
}

/** Where side roads give way at them: lines across the left half of the road, [ax, az, bx, bz, and the way you'd be driving] */
export function giveWays(nodes) {
  const out = [];
  for (const { x, z, arms } of nodes) for (const s of arms) {
    if (s.flow === 1 || s.w < 3.5) continue;
    // onto a roundabout or another one-way road that runs straight on, whatever sort of road this is
    const ring = s.kind <= MINOR && arms.some((a) => a !== s && a.flow === -1 && arms.some((b) => b !== s && b.flow === 1 && a.dx * b.dx + a.dz * b.dz < -0.85));
    if (s.kind !== MINOR && !ring) continue;
    const on = arms.some((o) => o !== s && o.kind === MINOR && o.dx * s.dx + o.dz * s.dz < -0.85);          // it runs on itself
    let wide = 0, u = null;
    for (const a of arms) for (const b of arms) {
      if (a === b || a === s || b === s || a.kind > MINOR || b.kind > MINOR || (a.kind === MINOR && a.w < 3.5)) continue;
      if ([a, b].some((o) => Math.abs(o.dx * s.dx + o.dz * s.dz) > 0.8)) continue;
      const main = a.kind === MAJOR && b.kind === MAJOR, line = a.kind === b.kind && a.dx * b.dx + a.dz * b.dz < -0.85;
      if (main || (a.run && b.run) || (line && !on) || (ring && a.flow * b.flow === -1 && a.dx * b.dx + a.dz * b.dz < -0.85)) if (Math.max(a.w, b.w) > wide) { wide = Math.max(a.w, b.w); u = a; }
    }
    if (!wide) continue;
    // along the edge of the main road, whatever the angle: how far back from it at the middle of the road, and at its left kerb
    const dx = -s.dx, dz = -s.dz, sin = u.dx * s.dz - u.dz * s.dx, h = s.w / 2 - 0.1, off = (wide / 2 + 0.15) * Math.sign(sin), at = (k) => { const b = (off - k * (u.dx * -dx - u.dz * dz)) / sin; return [x + dz * k - dx * b, z - dx * k - dz * b]; };
    out.push([...at(s.flow ? -h : 0), ...at(h), dx, dz]);
  }
  return out;
}

/** The corners between neighbouring arms: [a, c, b] = [x, z] each, where the round part starts, the sharp corner, where it ends. out: metres outside the kerb */
export function corners(nodes, out = 0) {
  const list = [];
  for (const { x, z, arms } of nodes) {
    const by = [...arms].sort((a, b) => Math.atan2(a.dz, a.dx) - Math.atan2(b.dz, b.dx));
    by.forEach((a, i) => {
      const b = by[(i + 1) % by.length], cos = a.dx * b.dx + a.dz * b.dz, sin = a.dx * b.dz - a.dz * b.dx;
      if (sin < 0.42 || (out && !(a.pave && b.pave))) return;          // under 25 or over 155 degrees: no corner to speak of
      const half = Math.sqrt((1 - cos) / (1 + cos)), r = Math.max(0.4, (a.kind <= MINOR && b.kind <= MINOR ? 5 : 2.2) - out), t = Math.min(7, r / half);
      const p = (b.w / 2 + out) / sin, q = (a.w / 2 + out) / sin, cx = x + a.dx * p + b.dx * q, cz = z + a.dz * p + b.dz * q;
      list.push(Object.assign([[cx + a.dx * t, cz + a.dz * t], [cx, cz], [cx + b.dx * t, cz + b.dz * t]], { kerb: Boolean(a.pave && b.pave) }));
    });
  }
  return list;
}

/** onDeck: on a bridge, where the paving runs from the kerb to the parapet.
 *  Paints strokes round (x, z) on a 2D canvas px wide. Red: tarmac, green: paving, both: ballast; blue: paint, kerbs, rails */
export function paint(g, list, x, z, px, span = SPAN, onDeck = false, fields = []) {
  const k = px / span;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#000'; g.fillRect(0, 0, px, px);
  g.setTransform(k, 0, 0, k, px / 2 - x * k, px / 2 - z * k);
  const run = (kinds, colour, wide, { cap = 'round', dash = [], from = 0 } = {}) => {
    g.strokeStyle = colour; g.lineCap = cap; g.lineJoin = 'round'; g.setLineDash(dash); g.lineDashOffset = from;
    for (const s of list) {
      if (!kinds.includes(s.kind)) continue;
      const w = wide(s); if (!(w > 0)) continue;
      g.lineWidth = w; g.beginPath(); g.moveTo(s.p[0], s.p[1]);
      for (let q = 2; q < s.p.length; q += 2) g.lineTo(s.p[q], s.p[q + 1]);
      g.stroke();
    }
  };
  const ROAD = [MAJOR, MINOR], TAR = '#f00', SLAB = '#0f0', EDGE = '#00ff60';
  paintPitches(g, fields, span / px);          // under everything: a path may cross one
  // the lowest first; every road over every pavement, so that junctions join up
  if (onDeck) { run([WALK], SLAB, (s) => s.w + 5, { cap: 'butt' }); run(ROAD, SLAB, (s) => s.pave && s.w + 7, { cap: 'butt' }); }
  g.fillStyle = SLAB; for (const s of list) if (s.kind === FLOOR) { g.beginPath(); for (let q = 0; q < s.p.length; q += 2) g.lineTo(s.p[q], s.p[q + 1]); g.closePath(); g.fill(); }
  run([DRIVE], SLAB, (s) => s.w, { cap: 'butt' });
  run([WALK], SLAB, (s) => s.w);
  run(ROAD, SLAB, (s) => s.pave && !s.ring && s.w + PAVE * 2);
  for (const s of list) if (s.ring && s.pave && ROAD.includes(s.kind)) { g.lineWidth = s.w + PAVE; g.beginPath(); beside(s.p, PAVE / 2).forEach((v, q, p) => { if (q % 2) (q > 1 ? g.lineTo(p[q - 1], v) : g.moveTo(p[0], v)); }); g.stroke(); }
  const nodes = k < 4 ? [] : junctions(list, x, z, span / 2 + 10), kerb = corners(nodes), round = ([a, c, b]) => { g.beginPath(); g.moveTo(...a); g.lineTo(...c); g.lineTo(...b); g.quadraticCurveTo(...c, ...a); g.closePath(); };
  g.fillStyle = SLAB; for (const c of corners(nodes, PAVE)) { round(c); g.fill(); }
  g.fillStyle = TAR; g.setLineDash([]);
  for (const s of list) if (s.kind === PARK) { g.beginPath(); for (let q = 0; q < s.p.length; q += 2) g.lineTo(s.p[q], s.p[q + 1]); g.closePath(); g.fill(); }
  run([RAIL], '#ff0', (s) => s.w, { cap: 'butt' });
  // sleepers, then two rails: a wide light line with the bed put back between them
  // (under 12 dots a metre one sleeper is a dot or two, and they'd make white dashes of their own: an even shade instead)
  const tie = k < 12 ? ['#ffff2a', {}] : ['#ffff68', { dash: [0.28, 0.42] }];
  run([RAIL], tie[0], () => 2.4, { cap: 'butt', ...tie[1] });
  run([RAIL], '#ffffb0', () => 1.72, { cap: 'butt' });
  run([RAIL], '#ff0', () => 1.34, { cap: 'butt' });
  run([RAIL], tie[0], () => 1.34, { cap: 'butt', ...tie[1] });
  g.setLineDash([]);          // and the roads over them: a level crossing is tarmac
  run(ROAD, EDGE, (s) => s.pave && s.w + KERB * 2);
  g.strokeStyle = EDGE; g.lineWidth = KERB * 2; for (const { kerb: k, 0: a, 1: c, 2: b } of kerb) if (k) { g.beginPath(); g.moveTo(...a); g.quadraticCurveTo(...c, ...b); g.stroke(); }
  g.fillStyle = TAR; for (const c of kerb) { round(c); g.fill(); }
  run([SERVICE], TAR, (s) => s.w);
  run(ROAD, TAR, tarmac);
  // edge lines, then the lanes again over all of them, so that where roads run into each other only the outer ones stay
  if (list.some(lined)) { run([MAJOR], '#f0f', (s) => lined(s) && s.w + 0.15, { cap: 'butt' }); run(ROAD, TAR, (s) => s.w - 0.15); }
  run([MAJOR], '#f0f', (s) => s.one && s.w > 10 && s.w / 3 + 0.13, { cap: 'butt', dash: [2, 7] });          // three lanes: two rows
  run([MAJOR], TAR, (s) => s.one && s.w > 10 && s.w / 3 - 0.13, { cap: 'butt' });
  run([MAJOR], '#f0f', (s) => (s.one ? s.w > 6.5 && s.w <= 10 : true) && 0.13, { cap: 'butt', dash: [4, 2] });
  g.strokeStyle = '#f0f'; g.lineCap = 'butt'; g.lineWidth = 0.2; g.setLineDash([0.6, 0.3]); g.lineDashOffset = 0;
  for (const [ax, az, bx, bz, dx, dz] of giveWays(nodes)) for (const o of [0, 0.4]) { g.beginPath(); g.moveTo(ax - dx * o, az - dz * o); g.lineTo(bx - dx * o, bz - dz * o); g.stroke(); }
  // parking bays: a line down each side
  g.strokeStyle = '#f0f'; g.lineWidth = 0.1; g.setLineDash([]); g.beginPath();
  for (const { bays } of list) for (let q = 0; q < (bays?.length || 0); q += 3) {
    const c = Math.cos(bays[q + 2]) * 2.4, d = Math.sin(bays[q + 2]) * 2.4, bx = bays[q], bz = bays[q + 1];
    if (Math.abs(bx - x) > span / 2 + 4 || Math.abs(bz - z) > span / 2 + 4) continue;
    for (const e of [-1.25 / 2.4, 1.25 / 2.4]) { g.moveTo(bx - c - d * e, bz - d + c * e); g.lineTo(bx + c - d * e, bz + d + c * e); }
  }
  g.stroke();
  g.setLineDash([]);
}
