// Drives: a car that stands by a building stands on something hard, whatever the picture shows between the hedges. Where the car stands
// is measured; its drive is a guess: a strip as wide as a car door needs, on to the pavement or road ahead of it or behind. Pure.
import { DRIVE, hardCells } from './roads.js';

const BY = 9, WIDE = 2.9, REACH = 9;          // metres: from a wall, a drive's width, how far the road may be

function cut(ax, az, bx, bz, w, q) {          // does a-b cross that wall?
  const s = (px, pz, qx, qz, rx, rz) => (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  return s(ax, az, bx, bz, w[q], w[q + 1]) * s(ax, az, bx, bz, w[q + 2], w[q + 3]) <= 0 && s(w[q], w[q + 1], w[q + 2], w[q + 3], ax, az) * s(w[q], w[q + 1], w[q + 2], w[q + 3], bx, bz) <= 0;          // a corner counts too
}

/** cars: [x, z, yaw, length, ...][]; walls: [ax, az, bx, bz, height, ...]; hard(x, z): a road, pavement or car park there. -> strokes for roads.js */
export function drives(cars, walls, hard) {
  const out = [];
  for (const [x, z, yaw, l] of cars) {
    if (hard(x, z)) continue;
    const near = []; let by = Infinity;
    const far = BY + REACH + 6;
    for (let q = 0; q + 4 < walls.length; q += 5) {
      const ax = walls[q], az = walls[q + 1], bx = walls[q + 2], bz = walls[q + 3];
      if (Math.min(ax, bx) > x + far || Math.max(ax, bx) < x - far || Math.min(az, bz) > z + far || Math.max(az, bz) < z - far) continue;
      near.push(q);
      const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      by = Math.min(by, Math.hypot(x - ax - t * dx, z - az - t * dz));
    }
    if (by > BY) continue;
    const c = Math.cos(yaw), d = Math.sin(yaw), ends = [l / 2 + 0.5, l / 2 + 0.5]; let best = Infinity, way = 0;
    for (const s of [1, -1]) for (let r = l / 2; r <= l / 2 + REACH; r += 0.5) {
      if (hard(x + c * r * s, z + d * r * s) !== 1) continue;          // 2 is a railway
      if (r < best && !near.some((q) => cut(x, z, x + c * r * s, z + d * r * s, walls, q))) { best = r; way = s; }
      break;
    }
    if (way) ends[way > 0 ? 0 : 1] = best + 1;
    out.push({ kind: DRIVE, w: WIDE, pave: false, p: new Float32Array([x - c * ends[1], z - d * ends[1], x + c * ends[0], z + d * ends[0]]) });
  }
  return out;
}

/** No grass on them: marks them in a square's hard cells. x0, z0: the square's middle, where the drives aren't from there already */
export function markDrives(hard, list, size, x0 = 0, z0 = 0) {
  if (!list.length) return;
  const mine = hardCells(list.map((r) => ({ ...r, p: r.p.map((v, q) => v - (q % 2 ? z0 : x0)) })), Math.round(Math.sqrt(hard.length)), size);
  for (let k = 0; k < hard.length; k++) hard[k] ||= mine[k];
}
