// Roads on the ground close to you: tarmac, kerbs, pavements, paint, car parks and railways, drawn from the map's own lines
// (docs/world-contract.md, `rd`) into one picture that follows you. The satellite picture is a smear at that distance, parked
// cars and all. Lists and painting here are pure and run in tile.worker.js; the shader is in terraindetail.js.
export const MAJOR = 0, MINOR = 1, SERVICE = 2, WALK = 3, PARK = 4, RAIL = 5;
export const RAILS = 2;                     // hardCells: a railway
export const SPAN = 256;                    // metres the picture covers
const PAVE = 1.9, KERB = 0.16;

/** A square's `rd` -> strokes in the simulator's metres: { kind, w, pave, p: [x, z, ...] } */
export function strokes(rd, x0 = 0, z0 = 0) {
  const out = [];
  for (const r of Array.isArray(rd) ? rd : []) {
    if (!Array.isArray(r) || r.length < 7 || r.length % 2 === 0 || !r.every(Number.isFinite)) continue;
    const p = new Float32Array(r.length - 3);
    for (let q = 0; q < p.length; q += 2) { p[q] = r[q + 3] / 10 + x0; p[q + 1] = r[q + 4] / 10 + z0; }
    out.push({ kind: r[0], w: r[1] / 10, pave: !!r[2], p });
  }
  return out;
}

/** Which 2 m cells of a square are hard ground, where no grass grows: 1, on a railway 2. n x n, row 0 north */
export function hardCells(list, n, size) {
  const out = new Uint8Array(n * n), res = size / n, half = size / 2;
  for (const { kind, w, pave, p } of list) {
    if (kind === PARK) {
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

/** (x, z) -> could a car be parked here, by the map? On a road, along its kerb or in a car park of a size-metre square round 0, 0 */
export function carRoom(list, size) {
  if (!list.length) return () => true;             // no roads known here: the laser and the picture decide
  const n = Math.ceil(size / 2), grid = hardCells(list.filter((r) => r.kind < WALK || r.kind === PARK).map((r) => ({ ...r, pave: false, w: r.w + 5 })), n, size);
  return (x, z) => { const i = Math.floor((z / size + 0.5) * n), j = Math.floor((x / size + 0.5) * n); return i >= 0 && j >= 0 && i < n && j < n && grid[i * n + j] === 1; };
}

/** The map doesn't say which car parks are fields: those that are mostly green in the picture. rgb(x, z) -> [r, g, b] */
export function greenPark({ p }, size, rgb) {
  let n = 0, green = 0;
  hardCells([{ kind: PARK, p }], 160, size).forEach((v, k) => { if (!v) return; const [r, g, b] = rgb((k % 160 + 0.5) * size / 160 - size / 2, (Math.floor(k / 160) + 0.5) * size / 160 - size / 2); n++; if (g > r * 1.04 && g > b * 1.08) green++; });
  return n > 0 && green > 0.6 * n;
}

/** Paints strokes round (x, z) on a 2D canvas px wide. Red: tarmac, green: paving, both: ballast; blue: paint, kerbs, rails */
export function paint(g, list, x, z, px, span = SPAN) {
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
  // the lowest first; every road over every pavement, so that junctions join up
  run([WALK], SLAB, (s) => s.w);
  run(ROAD, SLAB, (s) => s.pave && s.w + PAVE * 2);
  g.fillStyle = TAR; g.setLineDash([]);
  for (const s of list) if (s.kind === PARK) { g.beginPath(); for (let q = 0; q < s.p.length; q += 2) g.lineTo(s.p[q], s.p[q + 1]); g.closePath(); g.fill(); }
  run(ROAD, EDGE, (s) => s.pave && s.w + KERB * 2);
  run([SERVICE], TAR, (s) => s.w);
  run(ROAD, TAR, (s) => s.w);
  run([MAJOR], '#f0f', () => 0.13, { cap: 'butt', dash: [4, 2] });
  run([RAIL], '#ff0', (s) => s.w, { cap: 'butt' });
  // sleepers, then two rails: a wide light line with the bed put back between them
  run([RAIL], '#ffff68', () => 2.4, { cap: 'butt', dash: [0.28, 0.42] });
  run([RAIL], '#ffffb0', () => 1.72, { cap: 'butt' });
  run([RAIL], '#ff0', () => 1.34, { cap: 'butt' });
  run([RAIL], '#ffff68', () => 1.34, { cap: 'butt', dash: [0.28, 0.42] });
  g.setLineDash([]);
}
