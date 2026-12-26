import * as THREE from 'three';
import { ARM_Y, MOST } from './crossings.js';

// aKind as in carbody.js: 0 plastic, 1 = the colour given to the instance
// A shape other than a box: 'round' (upright, w across at the foot, d at the top) or 'leafy' (a faceted ball)
const SHAPED = { round: (w, h, d) => new THREE.CylinderGeometry(d / 2, w / 2, h, w > 0.2 ? 12 : 6), leafy: (w, h, d) => new THREE.IcosahedronGeometry(0.5, w > 0.3 ? 1 : 0).scale(w, h, d) };
export function boxes(list) {
  const pos = [], nor = [], col = [], kind = [], index = [];
  for (const [x, y, z, w, h, d, c, k = 0, shape = null] of list) {
    const b = shape ? SHAPED[shape](w, h, d) : new THREE.BoxGeometry(w, h, d), n = pos.length / 3, m = b.attributes.position.count; pos.push(...b.translate(x, y, z).attributes.position.array); nor.push(...b.attributes.normal.array);
    for (let i = 0; i < m; i++) { col.push(...c); kind.push(k); } index.push(...Array.from(b.index ? b.index.array : Array(m).keys(), (i) => i + n)); b.dispose();
  }
  const g = new THREE.BufferGeometry();
  for (const [name, v, s] of [['position', pos, 3], ['normal', nor, 3], ['color', col, 3], ['aKind', kind, 1]]) g.setAttribute(name, new THREE.Float32BufferAttribute(v, s));
  g.setIndex(index); g.computeBoundingSphere(); return g;
}
const GREY = [0.32, 0.33, 0.34], WHITE = [0.78, 0.78, 0.76], RED = [0.55, 0.02, 0.02], BLACK = [0.012, 0.012, 0.014];
const POST = [[0, 0.55, 0, 0.42, 1.1, 0.42, GREY], [0, 1.9, 0, 0.09, 1.7, 0.09, WHITE], [0, 2.3, 0.06, 0.78, 0.46, 0.05, BLACK], [0, 2.62, 0.05, 0.86, 0.14, 0.04, WHITE], [0, 1.99, 0.05, 0.26, 0.26, 0.05, BLACK]];
const PARTS = 8, ARM = [...Array(PARTS).keys()].map((i) => [(i + 0.5) / PARTS, 0, 0, 1 / PARTS, 0.13, 0.05, i % 2 ? WHITE : RED]);
const LIT = new THREE.Color(9, 0.35, 0.2), OFF = new THREE.Color(0.06, 0.008, 0.008);

/** Posts, arms and lamps of the level crossings round you, in three draws */
export class CrossingMeshes {
  constructor(mat, max = MOST) {
    this.group = new THREE.Group(); this.group.name = 'crossings'; this.max = max * 2;
    [this.posts, this.arms, this.lamps] = [[POST, 1], [ARM, 1], [[[0, 0, 0, 0.2, 0.2, 0.05, WHITE, 1]], 2]].map(([b, n]) => {
      const o = new THREE.InstancedMesh(boxes(b), mat, this.max * n); o.frustumCulled = false; o.count = 0; o.receiveShadow = true; o.setColorAt(0, OFF); this.group.add(o); return o;
    });
    this.M = new THREE.Matrix4(); this.v = new THREE.Vector3(); this.q = new THREE.Quaternion(); this.r = new THREE.Quaternion(); this.one = new THREE.Vector3(1, 1, 1); this.s = new THREE.Vector3(); this.up = new THREE.Vector3(0, 1, 0); this.fwd = new THREE.Vector3(0, 0, 1); this.o = new THREE.Vector3();
  }

  put(crossings, ground) {
    let n = 0; const { M, v, q, r, s, o } = this;
    crossings.each((x, z, fx, fz, long, a, c) => {
      const y = ground(x, z); if (n >= this.max || !Number.isFinite(y)) return;
      v.set(x, y, z); q.setFromAxisAngle(this.up, Math.atan2(-fx, -fz));
      this.posts.setMatrixAt(n, M.compose(v, q, this.one));
      o.set(0, ARM_Y, 0.2).applyQuaternion(q).add(v); r.setFromAxisAngle(this.fwd, a).premultiply(q);
      this.arms.setMatrixAt(n, M.compose(o, r, s.set(long, 1, 1)));
      for (const k of [0, 1]) {
        o.set(k ? 0.22 : -0.22, 2.3, 0.1).applyQuaternion(q).add(v); this.lamps.setMatrixAt(n * 2 + k, M.compose(o, q, this.one));
        this.lamps.setColorAt(n * 2 + k, c.shut && Math.floor(c.on * 2.6) % 2 === k ? LIT : OFF);
      }
      n++;
    });
    if (n || this.posts.count) for (const m of [this.posts, this.arms, this.lamps]) { m.count = m === this.lamps ? n * 2 : n; m.instanceMatrix.needsUpdate = m.instanceColor.needsUpdate = true; }
  }

  dispose() { for (const m of [this.posts, this.arms, this.lamps]) { m.geometry.dispose(); m.dispose(); } }
}
