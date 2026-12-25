// Rails and sleepers round the camera, laid along the map's railways. Placing them is pure (layTracks); further off the painted ones
// (roads.js) do. Gauge, sleepers and spacing are British standard ones.
import * as THREE from 'three';
import { boxes } from './crossingmesh.js';

export const GAUGE = 1.505, TOP = 0.12, SPACING = 0.65, PIECE = 2.6, MOST = { sleepers: 900, rails: 1100 };          // metres between the middles of the rails; height of the rail
const NEAR = 58, FAR = 85;          // further off a rail is thinner than a dot of the picture and breaks up into dashes: the painted ones do

/** rails: a Rails (trains.js); (x, z): the camera; y: how high it is, if that counts; ground(x, z) -> height or NaN; roads: level crossings, where the track lies level with the road.
 * -> { sleepers: [x, y, z, yaw, pitch, ...], rails: [x, y, z, yaw, pitch, length, ...] } (the middle of both rails) */
export function layTracks(rails, x, z, ground, roads = [], most = MOST, y = null) {
  const flush = (u, v) => roads.some((c) => Math.abs((u - c.x) * c.dz - (v - c.z) * c.dx) < c.w / 2 + 0.6 && Math.abs((u - c.x) * c.dx + (v - c.z) * c.dz) < c.reach);
  // Pieces and sleepers have their places on the line, whoever looks: they don't move when the camera does
  const near = [], P = PIECE;
  rails.lines.forEach(({ p, s, len }, k) => {
    let last = -1;
    for (let i = 0; i + 1 < s.length; i++) {
      const l = s[i + 1] - s[i]; if (!l) continue;
      const ax = p[i * 2] - x, az = p[i * 2 + 1] - z, dx = (p[i * 2 + 2] - p[i * 2]) / l, dz = (p[i * 2 + 3] - p[i * 2 + 1]) / l, t = -(ax * dx + az * dz), d2 = FAR * FAR - (ax * dz - az * dx) ** 2; if (d2 <= 0) continue;
      const h = Math.sqrt(d2), a = Math.max(0, t - h), b = Math.min(l, t + h); if (a >= b) continue;
      for (let j = Math.max(last + 1, Math.floor((s[i] + a) / P)); j * P < s[i] + b && len - j * P > 0.05; j++) { const m = s[i] + t, d = Math.hypot((j + 0.5) * P - m, ax * dz - az * dx); near.push([d, k, j]); last = j; }
    }
  });
  if (near.length > most.rails) { near.sort((a, b) => a[0] - b[0]); near.length = most.rails; }
  const S = [], R = [];
  for (const [d, k, j] of near) {
    const from = j * P, to = Math.min(rails.lines[k].len, from + P), a = rails.spot(k, from), b = rails.spot(k, to), ya = rails.height(k, from, ground), yb = rails.height(k, to, ground);
    const ex = b[0] - a[0], ez = b[1] - a[1], l = Math.hypot(ex, ez); if (!Number.isFinite(ya) || !Number.isFinite(yb) || l < 0.05) continue;
    const up = y === null ? 0 : y - ya; if (Math.hypot(d, up) > FAR + P) continue;
    const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2, yaw = Math.atan2(ez, ex), pitch = Math.atan2(yb - ya, l), low = flush(mx, mz) ? -0.1 : 0;
    R.push(mx, (ya + yb) / 2 + low, mz, yaw, pitch, Math.hypot(l, yb - ya) + 0.02);
    if (Math.hypot(d, up) > NEAR + P) continue;
    for (let q = 0.5; q * SPACING < to - from; q++) { const t = (q * SPACING) / (to - from), u = a[0] + ex * t, v = a[1] + ez * t, e = Math.hypot(u - x, v - z, up); if (e < NEAR && !flush(u, v)) S.push([e, u, ya + (yb - ya) * t, v, yaw, pitch]); }
  }
  if (S.length > most.sleepers) { S.sort((a, b) => a[0] - b[0]); S.length = most.sleepers; }
  return { sleepers: S.flatMap((r) => r.slice(1)), rails: R };
}

const WOOD = [0.215, 0.205, 0.19], RUST = [0.115, 0.062, 0.038], STEEL = [0.5, 0.5, 0.52], CLIP = [0.09, 0.075, 0.065], g = GAUGE / 2;
export class Tracks {
  constructor(mat, small = false) {
    this.most = small ? { sleepers: 400, rails: 500 } : MOST; this.at = null;
    this.sleepers = new THREE.InstancedMesh(boxes([[0, -0.03, 0, 0.27, 0.13, 2.5, WOOD], ...[g, -g].map((z) => [0, 0.045, z, 0.16, 0.03, 0.34, CLIP])]), mat, this.most.sleepers);
    this.rails = new THREE.InstancedMesh(boxes([g, -g].flatMap((z) => [[0, 0.045, z, 1, 0.12, 0.05, RUST], [0, TOP - 0.01, z, 1, 0.022, 0.07, STEEL, 3]])), mat, this.most.rails);
    this.group = new THREE.Group(); this.group.name = 'tracks'; this.group.add(this.sleepers, this.rails);
    for (const o of [this.sleepers, this.rails]) { o.frustumCulled = false; o.count = 0; o.receiveShadow = true; o.setColorAt(0, new THREE.Color(1, 1, 1)); }
  }

  /** Lay them again when the camera has moved on, or when the map has changed: then rails or roads is another object */
  step(rails, x, y, z, ground, roads) {
    if (this.at && this.on === rails && this.over === roads && Math.hypot(x - this.at[0], y - this.at[1], z - this.at[2]) < 14) return;
    this.at = [x, y, z]; this.on = rails; this.over = roads;
    const { sleepers: s, rails: r } = layTracks(rails, x, z, ground, roads, this.most, y), M = this.M ||= new THREE.Matrix4(), q = this.q ||= new THREE.Quaternion(), e = this.e ||= new THREE.Euler(0, 0, 0, 'YZX'), v = this.v ||= new THREE.Vector3(), k = this.k ||= new THREE.Vector3();
    for (let i = 0; i * 5 < s.length; i++) this.sleepers.setMatrixAt(i, M.compose(v.set(s[i * 5], s[i * 5 + 1], s[i * 5 + 2]), q.setFromEuler(e.set(0, -s[i * 5 + 3], s[i * 5 + 4])), k.set(1, 1, 1)));
    for (let i = 0; i * 6 < r.length; i++) this.rails.setMatrixAt(i, M.compose(v.set(r[i * 6], r[i * 6 + 1], r[i * 6 + 2]), q.setFromEuler(e.set(0, -r[i * 6 + 3], r[i * 6 + 4])), k.set(r[i * 6 + 5], 1, 1)));
    this.sleepers.count = s.length / 5; this.rails.count = r.length / 6;
    this.sleepers.instanceMatrix.needsUpdate = this.rails.instanceMatrix.needsUpdate = true;
  }

  dispose() { for (const o of [this.sleepers, this.rails]) { o.geometry.dispose(); o.dispose(); } }
}
