// Rails and sleepers round the camera, laid along the map's railways. Placing them is pure (layTracks); further off the painted ones
// (roads.js) do. Gauge, sleepers and spacing are British standard ones.
import * as THREE from 'three';
import { boxes } from './crossingmesh.js';

export const GAUGE = 1.505, TOP = 0.12, SPACING = 0.65, PIECE = 2.6, MOST = { sleepers: 900, rails: 1100 };          // metres between the middles of the rails; height of the rail
const NEAR = 58, FAR = 120;

/** rails: a Rails (trains.js); (x, z): the camera; ground(x, z) -> height or NaN; roads: level crossings, where the track lies level with the road.
 * -> { sleepers: [x, y, z, yaw, pitch, ...], rails: [x, y, z, yaw, pitch, length, ...] } (the middle of both rails) */
export function layTracks(rails, x, z, ground, roads = [], most = MOST) {
  const S = [], R = [];
  const flush = (u, v) => roads.some((c) => Math.abs((u - c.x) * c.dz - (v - c.z) * c.dx) < c.w / 2 + 0.6 && Math.abs((u - c.x) * c.dx + (v - c.z) * c.dz) < c.reach);
  for (const { p, y, s, len } of rails.lines) {
    // the stretch of it that comes close enough
    let from = Infinity, to = -Infinity;
    for (let i = 0; i + 1 < s.length; i++) {
      const ax = p[i * 2] - x, az = p[i * 2 + 1] - z, l = s[i + 1] - s[i]; if (!l) continue;
      const dx = (p[i * 2 + 2] - p[i * 2]) / l, dz = (p[i * 2 + 3] - p[i * 2 + 1]) / l, t = -(ax * dx + az * dz), d2 = FAR * FAR - (ax * dz - az * dx) ** 2; if (d2 <= 0) continue;
      const h = Math.sqrt(d2), a = Math.max(0, t - h), b = Math.min(l, t + h); if (a < b) { from = Math.min(from, s[i] + a); to = Math.max(to, s[i] + b); }
    }
    if (!(to - from > 0.5)) continue;
    const place = [0, 0, 0, 0], at = (d) => { let i = 0; while (i + 2 < s.length && s[i + 1] < d) i++; const l = s[i + 1] - s[i] || 1, t = (d - s[i]) / l; place[0] = p[i * 2] + (p[i * 2 + 2] - p[i * 2]) * t; place[1] = p[i * 2 + 1] + (p[i * 2 + 3] - p[i * 2 + 1]) * t; place[2] = y ? y[i] + (y[i + 1] - y[i]) * t : NaN; return place; };
    // heights every 2.6 m, evened out: the ground has steps in it, a track has none
    const n = Math.max(1, Math.ceil((to - from) / PIECE)), step = (to - from) / n, X = [], Z = [], H = [];
    for (let i = 0; i <= n; i++) { at(from + i * step); X.push(place[0]); Z.push(place[1]); H.push(Number.isFinite(place[2]) ? place[2] : ground(place[0], place[1])); }
    const Y = H.map((h, i) => { let a = 0, w = 0; for (let k = -2; k <= 2; k++) { const v = H[i + k]; if (Number.isFinite(v)) { a += v * (3 - Math.abs(k)); w += 3 - Math.abs(k); } } return Number.isFinite(h) ? Math.max(a / w, h - 0.03) : NaN; });
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(Y[i]) || !Number.isFinite(Y[i + 1])) continue;
      const ex = X[i + 1] - X[i], ez = Z[i + 1] - Z[i], l = Math.hypot(ex, ez); if (l < 0.05) continue;
      const mx = (X[i] + X[i + 1]) / 2, mz = (Z[i] + Z[i + 1]) / 2, d = Math.hypot(mx - x, mz - z), yaw = Math.atan2(ez, ex), pitch = Math.atan2(Y[i + 1] - Y[i], l), low = flush(mx, mz) ? -0.1 : 0;
      R.push([d, mx, (Y[i] + Y[i + 1]) / 2 + low, mz, yaw, pitch, Math.hypot(l, Y[i + 1] - Y[i]) + 0.02]);
      if (d > NEAR + PIECE) continue;
      const m = Math.max(1, Math.round(l / SPACING));
      for (let k = 0; k < m; k++) { const t = (k + 0.5) / m, u = X[i] + ex * t, v = Z[i] + ez * t, e = Math.hypot(u - x, v - z); if (e < NEAR && !flush(u, v)) S.push([e, u, Y[i] + (Y[i + 1] - Y[i]) * t, v, yaw, pitch]); }
    }
  }
  const cut = (list, max) => { if (list.length > max) { list.sort((a, b) => a[0] - b[0]); list.length = max; } return list.flatMap((r) => r.slice(1)); };
  return { sleepers: cut(S, most.sleepers), rails: cut(R, most.rails) };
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

  /** Lay them again when the camera has moved on, or when the map has changed (what: anything that tells) */
  step(rails, x, z, ground, roads, what) {
    if (this.at && this.what === what && Math.hypot(x - this.at[0], z - this.at[1]) < 14) return;
    this.at = [x, z]; this.what = what;
    const { sleepers: s, rails: r } = layTracks(rails, x, z, ground, roads, this.most), M = this.M ||= new THREE.Matrix4(), q = this.q ||= new THREE.Quaternion(), e = this.e ||= new THREE.Euler(0, 0, 0, 'YZX'), v = this.v ||= new THREE.Vector3(), k = this.k ||= new THREE.Vector3();
    for (let i = 0; i * 5 < s.length; i++) this.sleepers.setMatrixAt(i, M.compose(v.set(s[i * 5], s[i * 5 + 1], s[i * 5 + 2]), q.setFromEuler(e.set(0, -s[i * 5 + 3], s[i * 5 + 4])), k.set(1, 1, 1)));
    for (let i = 0; i * 6 < r.length; i++) this.rails.setMatrixAt(i, M.compose(v.set(r[i * 6], r[i * 6 + 1], r[i * 6 + 2]), q.setFromEuler(e.set(0, -r[i * 6 + 3], r[i * 6 + 4])), k.set(r[i * 6 + 5], 1, 1)));
    this.sleepers.count = s.length / 5; this.rails.count = r.length / 6;
    this.sleepers.instanceMatrix.needsUpdate = this.rails.instanceMatrix.needsUpdate = true;
  }

  dispose() { for (const o of [this.sleepers, this.rails]) { o.geometry.dispose(); o.dispose(); } }
}
