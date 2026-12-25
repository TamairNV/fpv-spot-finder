import * as THREE from 'three';

// The trees round you, leaf by leaf and with round trunks, out of one pool; all the others are the light kind. A square's own list is put in
// another order for it, the ones you're near last, and drawn without those: nothing for the graphics card to throw away again.
export const TRUNK = 4;                        // among the lots: trunks; below it the shape of a crown (SHAPES)
const STEP = 8;                                // metres you move before it's looked at again

/** The distance below which at most `most` of the list lie, no further than reach; between two trees, never on one */
export function within(list, reach, most) {
  if (list.length <= most) return reach;
  const d = Float32Array.from(list).sort(); let k = most; while (k > 0 && d[k] - d[k - 1] < 0.02) k--;
  return k ? (d[k] + d[k - 1]) / 2 : 0;
}

export class NearTrees {
  /** shapes: a geometry for each crown; most: trees in it at a time */
  constructor(shapes, leaf, trunk, bark, most = 420) {
    this.most = most; this.at = null; this.group = new THREE.Group(); this.group.name = 'near trees'; this.was = new Map();
    this.meshes = [...shapes, trunk].map((g, k) => {
      const o = new THREE.InstancedMesh(g, k === TRUNK ? bark : leaf, most);
      o.setColorAt(0, new THREE.Color(1, 1, 1)); o.count = 0; o.frustumCulled = false; o.castShadow = o.receiveShadow = true; this.group.add(o); return o;
    });
  }

  due(x, z, reach) { return !this.at || this.at[2] !== reach || Math.hypot(this.at[0] - x, this.at[1] - z) > STEP; }
  again() { this.at = null; }

  // As it was made: { m: its matrices, c: colours, n, box: [x0, z0, x1, z1] in the mesh's own metres, cut: how many are drawn in here }
  know(o) {
    let w = this.was.get(o);
    if (!w) {
      const n = o.count, m = o.instanceMatrix.array.slice(0, n * 16), c = o.instanceColor?.array.slice(0, n * 3), box = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < n; i++) { const x = m[i * 16 + 12], z = m[i * 16 + 14]; box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], z); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], z); }
      this.was.set(o, (w = { m, c, n, box, cut: 0 }));
    }
    return w;
  }

  /** All of it drawn by itself again. gone: and forgotten */
  whole(o, gone = false) {
    const w = this.was.get(o); if (!w) return;
    if (w.cut) { o.instanceMatrix.array.set(w.m); o.instanceMatrix.needsUpdate = true; if (w.c) { o.instanceColor.array.set(w.c); o.instanceColor.needsUpdate = true; } o.count = w.n; w.cut = 0; }
    if (gone) this.was.delete(o);
  }

  /** lots: [mesh, crown's shape or TRUNK, where its square stands: x, y, z][] */
  gather(lots, x, z, reach) {
    this.at = [x, z, reach];
    const far = (w, a, b, r) => Math.hypot(Math.max(0, w.box[0] - a, a - w.box[2]), Math.max(0, w.box[1] - b, b - w.box[3])) >= r;
    const here = [], all = [], seen = new Set();
    for (const [o, kind, ox, oy, oz] of reach > 0 ? lots : []) {
      const w = this.know(o); if (!w.n || far(w, x - ox, z - oz, reach)) continue;
      seen.add(o); here.push([o, kind, ox, oy, oz, w]);
      if (kind !== TRUNK) for (let i = 0; i < w.n; i++) { const d = Math.hypot(w.m[i * 16 + 12] + ox - x, w.m[i * 16 + 14] + oz - z); if (d < reach) all.push(d); }
    }
    for (const o of this.was.keys()) if (!seen.has(o)) this.whole(o);
    const r = within(all, reach, this.most), count = this.meshes.map(() => 0);
    for (const [o, kind, ox, oy, oz, w] of here) {
      const M = o.instanceMatrix.array, C = o.instanceColor?.array, to = this.meshes[kind], tm = to.instanceMatrix.array, tc = to.instanceColor.array; let k = 0;
      for (let i = 0; i < w.n; i++) {
        const q = i * 16;
        if (Math.hypot(w.m[q + 12] + ox - x, w.m[q + 14] + oz - z) < r && count[kind] < this.most) {
          const n = count[kind]++; for (let j = 0; j < 16; j++) tm[n * 16 + j] = w.m[q + j]; tm[n * 16 + 12] += ox; tm[n * 16 + 13] += oy; tm[n * 16 + 14] += oz;
          for (let j = 0; j < 3; j++) tc[n * 3 + j] = w.c ? w.c[i * 3 + j] : 1;
        } else { if (k !== i || w.cut) { for (let j = 0; j < 16; j++) M[k * 16 + j] = w.m[q + j]; if (C) for (let j = 0; j < 3; j++) C[k * 3 + j] = w.c[i * 3 + j]; } k++; }
      }
      if (k !== w.n || w.cut) { o.instanceMatrix.needsUpdate = true; if (C) o.instanceColor.needsUpdate = true; }
      o.count = k; w.cut = w.n - k;
    }
    this.meshes.forEach((o, k) => { if (count[k] || o.count) o.instanceMatrix.needsUpdate = o.instanceColor.needsUpdate = true; o.count = count[k]; });
  }

  /** The geometries belong to whoever made them */
  dispose() { for (const o of [...this.was.keys()]) this.whole(o, true); for (const o of this.meshes) o.dispose(); this.group.removeFromParent(); }
}
