// Bushes to fly right up to (simulator only): a dark, dense middle you can't see through and sprigs of leaves at their true
// size round it. Trees' sprays (boughs.js) are too wide for them: 0.6 m of tiny leaves melts into one big leaf a few metres off.
import * as THREE from 'three';
import { rng } from '../trees3d.js';

const CORE_UV = [0.75, 0.25];           // the middle of the sprig in sprayTexture(), solid leaves

/** For machines to go easy on: 230 triangles instead of 610 */
export const lightBush = () => bushGeometry({ sprigs: 46, wide: 1.7, middle: [7, 2] });

/** Unit space as boughGeometry's (y 0..1, radius ~1), wide and sitting on the ground. aLean: a corner's offset from the middle
 *  of its sprig; aRank: 0..1, the last ones go first further off (boughMaterial(map, { bush: true })). upTo: leave out the
 *  sprigs past that rank; the ones that stay are the very same ones (so the middle has dice of its own, Q) */
export function bushGeometry({ sprigs = 170, seed = 5, wide = 1, middle: [N, M] = [9, 3], upTo = 1 } = {}) {
  const R = rng(seed * 409), Q = rng(seed * 613), pos = [], nor = [], uv = [], col = [], lean = [], rank = [], idx = [];
  // a few mounds, one of them the tallest
  const mounds = [[0, 0, 0.74, 0.97]];
  for (let k = 0; k < 4; k++) { const a = k * 1.5708 + R() * 0.9, d = 0.38 + R() * 0.16; mounds.push([Math.cos(a) * d, Math.sin(a) * d, 0.42 + R() * 0.14, 0.52 + R() * 0.3]); }
  const shade = (y) => 0.36 + 0.64 * Math.pow(Math.min(1, Math.max(0, y)), 0.75);
  for (const [mx, mz, r, h] of mounds) {          // the middle: every facet has the solid bit of the picture to itself, turned its own way
    const at = [];
    for (let j = 0; j <= M; j++) for (let i = 0; i < N; i++) { const e = (j / M) * 1.5708, a = (i / N) * 6.2832 + j * 0.35, c = Math.cos(e) * (0.76 + Q() * 0.14); at.push([a, e, mx + Math.cos(a) * r * c, Math.sin(e) * h * 0.82, mz + Math.sin(a) * r * c]); }
    for (let j = 0; j < M; j++) for (let i = 0; i < N; i++) {
      const base = pos.length / 3, turn = Q() * 6.283, i2 = (i + 1) % N;
      [j * N + i, (j + 1) * N + i, (j + 1) * N + i2, j * N + i2].forEach((k, q) => {
        const [a, e, x, y, z] = at[k], w = shade(y) * 0.5;
        pos.push(x, y, z); nor.push(Math.cos(a) * Math.cos(e) * 0.8, 0.35 + Math.sin(e), Math.sin(a) * Math.cos(e) * 0.8); lean.push(0, 0, 0); rank.push(0);
        uv.push(CORE_UV[0] + Math.cos(turn + q * 1.5708) * 0.1, CORE_UV[1] + Math.sin(turn + q * 1.5708) * 0.1); col.push(w, w, w * 0.95);
      });
      idx.push(base, base + 1, base + 3, base + 3, base + 1, base + 2);
    }
  }
  const n = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), area = mounds.map(([, , r, h]) => r * h), all = area.reduce((s, a) => s + a, 0);
  for (let i = 0; i < sprigs && (i + 0.5) / sprigs <= upTo; i++) {
    let k = 0, x, y, z, ox, oy, oz, tries = 0;
    do {
      let w = R() * all; k = 0; while (k < mounds.length - 1 && (w -= area[k]) > 0) k++;
      const [mx, mz, r, h] = mounds[k], a = i * 2.39996 + R(), e = Math.asin(Math.min(1, 0.04 + R() * 0.97)), out = (R() < 0.14 ? 1.12 + R() * 0.22 : 0.84 + R() * 0.24) * (1.23 - 0.23 * wide);          // one in seven is a shoot that sticks out
      ox = Math.cos(a) * Math.cos(e); oy = Math.sin(e); oz = Math.sin(a) * Math.cos(e); x = mx + ox * r * out; z = mz + oz * r * out; y = oy * h * out;
    } while (mounds.some(([mx, mz, r, h], q) => q !== k && ((x - mx) / r) ** 2 + ((z - mz) / r) ** 2 + (y / h) ** 2 < 0.72) && tries++ < 12);          // not inside another mound
    n.set(ox + (R() - 0.5) * 1.3, oy + (R() - 0.5) * 1.3, oz + (R() - 0.5) * 1.3).normalize();
    u.crossVectors(Math.abs(n.y) > 0.95 ? u.set(1, 0, 0) : up, n).normalize(); v.crossVectors(n, u);
    const spin = R() * 6.283, c = Math.cos(spin), s = Math.sin(spin), size = (0.15 + R() * 0.09) * wide, flip = R() < 0.5 ? -1 : 1, own = 0.9 + R() * 0.2, base = pos.length / 3;
    for (const [qx, qy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const ex = (qx * c - qy * s) * size, ey = (qx * s + qy * c) * size, lx = u.x * ex + v.x * ey, ly = u.y * ex + v.y * ey, lz = u.z * ex + v.z * ey;
      lean.push(lx, ly, lz); pos.push(x + lx, y + ly, z + lz); rank.push((i + 0.5) / sprigs);
      const nx = ox + n.x * 0.45 + lx * 1.5, ny = oy + n.y * 0.45 + 0.25, nz = oz + n.z * 0.45 + lz * 1.5, l = Math.hypot(nx, ny, nz) || 1; nor.push(nx / l, ny / l, nz / l);
      uv.push(0.504 + (qx * flip * 0.5 + 0.5) * 0.492, 0.004 + (qy * 0.5 + 0.5) * 0.492); const q = shade(y + ly) * own; col.push(q, q, q * 0.96);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry();
  for (const [k, a, m] of [['position', pos, 3], ['normal', nor, 3], ['uv', uv, 2], ['color', col, 3], ['aLean', lean, 3], ['aRank', rank, 1]]) g.setAttribute(k, new THREE.Float32BufferAttribute(a, m));
  g.setIndex(idx);
  return g;
}

const KINDS = ['#5f7d3a', '#6d8a42', '#52713a', '#7f8f4e', '#748c3c', '#5a7848'].map((c) => new THREE.Color(c));          // bramble, elder, holly, willow scrub, broom, blackthorn
const DRY = new THREE.Color('#8a7f52');
/** A bush's colour: a thicket is mostly one kind, the next one another. x, z: where, metres; r, s: two throws of its own dice */
export function bushColour(x, z, r, s) {
  const patch = 0.5 + 0.5 * Math.sin(x / 13 + 1.9 * Math.sin(z / 19)) * Math.cos(z / 15 - 1.4 * Math.sin(x / 23));
  return KINDS[Math.min(5, Math.floor((patch * 0.75 + r * 0.25) * 6))].clone().lerp(DRY, s > 0.94 ? 0.6 : s * 0.12).offsetHSL((r - 0.5) * 0.02, 0, (s - 0.5) * 0.07);
}

const NEAR = 68, STEP = 7;          // the shader has thinned a bush to its first 28% of sprigs by 60 m; you may move STEP before they're sorted again
/** The bushes round you out of one pool: whole ones near you, further off the same ones without the sprigs that don't show
 *  there anyway, a mesh for each quarter of the compass so that what's behind you isn't drawn */
export class Thicket {
  constructor(mat) {
    this.geos = [bushGeometry(), bushGeometry({ upTo: 0.3, middle: [6, 2] }), lightBush()];
    this.group = new THREE.Group(); this.at = null; this.light = null;
    this.meshes = [0, 1, 2, 3, 4].map((k) => { const o = new THREE.InstancedMesh(this.geos[k ? 1 : 0], mat, 0); o.castShadow = o.receiveShadow = true; o.boundingSphere = new THREE.Sphere(); o.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(0), 3); o.visible = false; this.group.add(o); return o; });
  }

  again() { this.at = null; }

  due(x, z, light) { return !this.at || light !== this.light || Math.hypot(x - this.at[0], z - this.at[1]) > STEP; }

  /** rows: [InstancedMesh, dx, dy, dz]; the meshes themselves are only read. light: a slow machine */
  gather(rows, x, z, light) {
    this.at = [x, z]; this.light = light;
    const pick = [[], [], [], [], []];
    rows.forEach(([o, dx, , dz], r) => {
      const m = o.instanceMatrix.array;
      for (let i = 0; i < o.count; i++) {
        if (!m[i * 16 + 5]) continue;          // taken out: it was a car, or surf
        const u = m[i * 16 + 12] + dx - x, v = m[i * 16 + 14] + dz - z;
        pick[u * u + v * v < NEAR * NEAR ? 0 : 1 + (u > 0) + 2 * (v > 0)].push(r, i);
      }
    });
    pick.forEach((list, k) => {
      const o = this.meshes[k], n = list.length / 2;
      o.geometry = this.geos[light ? 2 : k ? 1 : 0]; o.count = n; o.visible = n > 0;
      if (!n) return;
      if (o.instanceMatrix.count < n) {
        o.dispose();
        const room = Math.ceil(n * 1.4) + 32;
        o.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(room * 16), 16); o.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3);
      }
      const M = o.instanceMatrix.array, C = o.instanceColor.array, lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; let big = 0;
      for (let q = 0; q < n; q++) {
        const [src, ...by] = rows[list[q * 2]], i = list[q * 2 + 1], m = src.instanceMatrix.array, c = src.instanceColor.array;
        for (let e = 0; e < 16; e++) M[q * 16 + e] = m[i * 16 + e];
        for (let a = 0; a < 3; a++) { const v = (M[q * 16 + 12 + a] += by[a]); if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; C[q * 3 + a] = c[i * 3 + a]; }
        big = Math.max(big, Math.hypot(m[i * 16], m[i * 16 + 2]), Math.abs(m[i * 16 + 5]), Math.hypot(m[i * 16 + 8], m[i * 16 + 10]));
      }
      for (const [a, w] of [[o.instanceMatrix, 16], [o.instanceColor, 3]]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * w); a.needsUpdate = true; }
      o.boundingSphere.center.set((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2);
      o.boundingSphere.radius = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 + big * 1.8 + 3;
    });
  }

  dispose() { this.group.removeFromParent(); for (const o of this.meshes) o.dispose(); for (const g of this.geos) g.dispose(); }
}
