// Leaves on the hedges round you (simulator only). A hedge itself is a plain strip (buildBarrierArrays in scene3d.js); within
// REACH its sides and top get sprays of leaves at their true size, from one pool whatever there is around, so the cost has a ceiling.
import * as THREE from 'three';
import { rng } from '../trees3d.js';

export const REACH = 58;
const MOST = 380, STEP = 4;

/** ~2 m of hedge: x -1..1 across, y 0..1 up, z -0.5..0.5 along. aLean as in boughs.js, whose material draws it */
export function hedgeGeometry({ sprays = 58, seed = 7 } = {}) {
  const R = rng(seed), pos = [], nor = [], uv = [], col = [], lean = [], idx = [];
  const n = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < sprays; i++) {
    const f = (i + 0.5) / sprays, side = f < 0.34 ? -1 : f < 0.68 ? 1 : 0, z = ((i * 0.61803) % 1) - 0.5;
    const y = side ? 0.06 + 0.9 * R() : 0.9 + R() * 0.12, x = side ? side * (0.9 + R() * 0.2) * (1 - 0.35 * Math.max(0, y - 0.72) / 0.28) : (R() * 2 - 1) * 0.75;
    const ox = side || x * 0.5, oy = side ? 0.25 + 0.5 * y : 1;
    if (side) n.set(ox + (R() - 0.5) * 1.1, oy + (R() - 0.5) * 0.9, (R() - 0.5) * 1.1); else n.set((R() - 0.5) * 2, 0.45, (R() - 0.5) * 2);          // on top they stand up: flat ones can't be seen from beside the hedge
    n.normalize();
    u.crossVectors(Math.abs(n.y) > 0.95 ? u.set(1, 0, 0) : up, n).normalize(); v.crossVectors(n, u);
    const a = R() * 6.283, c = Math.cos(a), s = Math.sin(a), size = 0.22 + R() * 0.1, shade = 0.5 + 0.5 * Math.min(1, y * 1.05), base = pos.length / 3, cu = R() < 0.5 ? 0 : 0.5, flip = R() < 0.5 ? -1 : 1;
    for (const [qx, qy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const ex = (qx * c - qy * s) * size, ey = (qx * s + qy * c) * size, lx = u.x * ex + v.x * ey, ly = u.y * ex + v.y * ey, lz = u.z * ex + v.z * ey;
      lean.push(lx, ly, lz); pos.push(x + lx, y + ly, z + lz);
      const nx = ox + n.x * 0.4 + lx, ny = oy + n.y * 0.4, nz = n.z * 0.4 + lz, l = Math.hypot(nx, ny, nz) || 1;
      nor.push(nx / l, ny / l, nz / l); uv.push(cu + 0.004 + (qx * flip * 0.5 + 0.5) * 0.492, 0.504 + (qy * 0.5 + 0.5) * 0.492); col.push(shade, shade, shade * 0.97);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry();
  for (const [k, a, m] of [['position', pos, 3], ['normal', nor, 3], ['uv', uv, 2], ['color', col, 3], ['aLean', lean, 3]]) g.setAttribute(k, new THREE.Float32BufferAttribute(a, m));
  g.setIndex(idx);
  return g;
}

/** rows: [Float32Array of x, y, z, yaw, length, half width, height; ox, oy, oz][]. The pieces nearest to x, z: [d, rows, at, ox, oy, oz][] */
export function nearestPieces(rows, x, z, reach = REACH, most = MOST) {
  const out = [];
  for (const [r, ox, oy, oz] of rows) for (let q = 0; q + 6 < r.length; q += 7) { const d = Math.hypot(r[q] + ox - x, r[q + 2] + oz - z); if (d < reach) out.push([d, r, q, ox, oy, oz]); }
  return out.sort((a, b) => a[0] - b[0]).slice(0, most);
}

const GREEN = [0x6d8a45, 0x5f7e3e, 0x7a944d, 0x58773b].map((c) => new THREE.Color(c));

export class NearHedges {
  constructor(mat) {
    this.at = null;
    const o = (this.mesh = new THREE.InstancedMesh(hedgeGeometry(), mat, MOST));
    o.setColorAt(0, new THREE.Color(1, 1, 1)); o.count = 0; o.frustumCulled = false; o.receiveShadow = true;          // the strip underneath throws the shadow
  }

  due(x, z, light) { return !this.at || this.at[2] !== light || Math.hypot(this.at[0] - x, this.at[1] - z) > STEP; }
  again() { this.at = null; }

  gather(rows, x, z, light) {
    this.at = [x, z, light];
    const o = this.mesh, near = light ? [] : nearestPieces(rows, x, z), end = near.length === MOST ? near[MOST - 1][0] : REACH;
    const M = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
    near.forEach(([d, r, k, ox, oy, oz], i) => {
      const grown = Math.min(1, Math.max(0, (end - d) / 14)), own = Math.abs(Math.sin(r[k] * 12.9898 + r[k + 2] * 78.233) * 43758.5453) % 1;          // they come out of the strip, they don't pop up
      p.set(r[k] + ox, r[k + 1] + oy, r[k + 2] + oz); q.setFromAxisAngle(up, r[k + 3] + (own < 0.5 ? Math.PI : 0));
      o.setMatrixAt(i, M.compose(p, q, s.set(r[k + 5] * (0.72 + 0.33 * grown), r[k + 6] * (0.86 + 0.16 * grown), Math.max(0.5, r[k + 4]) * 1.08)));
      o.setColorAt(i, c.copy(GREEN[Math.floor(own * 4)]).offsetHSL(0, 0, own * 0.05 - 0.025));
    });
    o.count = near.length; o.instanceMatrix.needsUpdate = o.instanceColor.needsUpdate = true;
  }

  dispose() { this.mesh.dispose(); this.mesh.geometry.dispose(); }
}
