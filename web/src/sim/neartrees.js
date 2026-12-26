import * as THREE from 'three';

// The trees round you, leaf by leaf and with round trunks, out of one pool; all the others are the light kind. A square's own list is put in
// another order for it, the ones you're near last, and drawn without those: nothing for the graphics card to throw away again.
export const TRUNK = 4;                        // among the lots: trunks; below it the shape of a crown (SHAPES)
const STEP = 8;                                // metres you move before it's looked at again
const MELT = 12, MELT_SLOW = 3;                // metres over which one kind turns into the other (dissolve()); a slow machine hasn't the time to draw both

/** Where trees change over, for dissolve(): x and z of where you are, up to how far off they're all leaf by leaf, and from where on none is */
export const uMelt = { value: new THREE.Vector4(0, 0, -2, -1) };

/** Dot by dot from the light kind to the one with every leaf as you come closer, never both or neither in one dot. near: this is the one with every leaf */
export function dissolve(mat, near) {
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey?.() ?? '';
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    sh.uniforms.uMelt = uMelt;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform vec4 uMelt; varying float vMelt;')
      .replace('#include <fog_vertex>', `#include <fog_vertex>
        vMelt = 0.0;
        #ifdef USE_INSTANCING
          vMelt = 1.0 - smoothstep(uMelt.z, uMelt.w, distance((modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz, uMelt.xy));
        #endif`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vMelt;')
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
        { float dot1 = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) * 0.998 + 0.001;
          if (${near ? 'dot1 >= vMelt' : 'dot1 < vMelt'}) discard; }`);
  };
  mat.customProgramCacheKey = () => `${key}|melt${near ? 'near' : 'far'}`;
  return mat;
}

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

  /** Every frame: where you are, or trees would change by the step */
  melt(x, z) { const r = this.r ?? 0, wide = this.wide ?? 0; if (r > STEP + wide) uMelt.value.set(x, z, r - STEP - wide, r - STEP); else uMelt.value.set(x, z, -2, -1); }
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
    // too thick a wood to swap them within what's allowed: they all stay the light ones (melt() shows no others then)
    const wide = this.wide = reach > 50 ? MELT : MELT_SLOW, got = within(all, reach, this.most), r = this.r = got > STEP + wide ? got : 0, both = r > STEP + wide ? r - 2 * STEP - wide : r, count = this.meshes.map(() => 0);
    for (const [o, kind, ox, oy, oz, w] of here) {
      const M = o.instanceMatrix.array, C = o.instanceColor?.array, to = this.meshes[kind], tm = to.instanceMatrix.array, tc = to.instanceColor.array; let k = 0;
      for (let i = 0; i < w.n; i++) {
        const q = i * 16;
        const d = Math.hypot(w.m[q + 12] + ox - x, w.m[q + 14] + oz - z), mine = d < r && count[kind] < this.most;
        if (mine) {
          const n = count[kind]++; for (let j = 0; j < 16; j++) tm[n * 16 + j] = w.m[q + j]; tm[n * 16 + 12] += ox; tm[n * 16 + 13] += oy; tm[n * 16 + 14] += oz;
          for (let j = 0; j < 3; j++) tc[n * 3 + j] = w.c ? w.c[i * 3 + j] : 1;
        }
        if (!mine || (kind !== TRUNK && d >= both)) { if (k !== i || w.cut) { for (let j = 0; j < 16; j++) M[k * 16 + j] = w.m[q + j]; if (C) for (let j = 0; j < 3; j++) C[k * 3 + j] = w.c[i * 3 + j]; } k++; }          // its own square goes on drawing it while it's changing over
      }
      if (k !== w.n || w.cut) { o.instanceMatrix.needsUpdate = true; if (C) o.instanceColor.needsUpdate = true; }
      o.count = k; w.cut = w.n - k;
    }
    this.meshes.forEach((o, k) => { if (count[k] || o.count) o.instanceMatrix.needsUpdate = o.instanceColor.needsUpdate = true; o.count = count[k]; });
  }

  /** The geometries belong to whoever made them */
  dispose() { for (const o of [...this.was.keys()]) this.whole(o, true); for (const o of this.meshes) o.dispose(); this.group.removeFromParent(); }
}
