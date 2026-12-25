import * as THREE from 'three';

// Metres, x forward. aKind as in carbody.js: 1 = the bird's own colour, 0 = as painted here
function mesh(tris) {
  const pos = [], col = [], kind = [];
  for (const [a, b, c, k, dark] of tris) { pos.push(...a, ...b, ...c); for (let i = 0; i < 3; i++) { col.push(...(dark || [1, 1, 1])); kind.push(k); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1)); g.computeVertexNormals(); return g;
}
const TIP = [0.02, 0.02, 0.022], BILL = [0.55, 0.36, 0.06];
function body() {
  const rings = [[0.25, 0.012, 0.015], [0.2, 0.034, 0.03], [0.13, 0.04, 0.022], [0.03, 0.068, 0], [-0.1, 0.05, 0], [-0.17, 0.028, 0.004]], t = [], N = 6;
  const at = ([x, r, y], i) => [x, y + Math.cos((i / N) * 2 * Math.PI) * r, Math.sin((i / N) * 2 * Math.PI) * r];
  for (let k = 0; k + 1 < rings.length; k++) for (let i = 0; i < N; i++) { const a = at(rings[k], i), b = at(rings[k], i + 1), c = at(rings[k + 1], i), d = at(rings[k + 1], i + 1), dark = k === 0 ? [0, BILL] : [1]; t.push([a, c, b, ...dark], [b, c, d, ...dark]); }
  for (const s of [1, -1]) { const q = [[-0.15, 0.01, 0.02 * s], [-0.29, 0.012, 0.06 * s], [-0.27, 0.012, 0]]; t.push([q[0], q[1], q[2], 1], [q[0], q[2], q[1], 1]); }
  return mesh(t);
}
// One wing, along +z, hinged at the shoulder; seen from both sides
function wing() {
  const p = [[[0.09, 0, 0], [-0.07, 0, 0]], [[0.13, 0.012, 0.24], [-0.06, 0.006, 0.24]], [[0.05, 0, 0.44], [-0.05, 0, 0.42]], [[-0.07, -0.01, 0.6], [-0.08, -0.01, 0.59]]], t = [];
  for (let k = 0; k < 3; k++) { const [a, b] = p[k], [c, d] = p[k + 1], c2 = k === 2 ? [0, TIP] : [1]; t.push([a, b, c, ...c2], [b, d, c, ...c2], [a, c, b, ...c2], [b, c, d, ...c2]); }
  return mesh(t);
}

/** All the birds in two draws */
export class BirdMeshes {
  constructor(mat, max) {
    this.bodies = new THREE.InstancedMesh(body(), mat, max); this.wings = new THREE.InstancedMesh(wing(), mat, max * 2); this.max = max;
    this.group = new THREE.Group(); this.group.name = 'birds'; this.group.add(this.bodies, this.wings);
    for (const o of [this.bodies, this.wings]) { o.frustumCulled = false; o.count = 0; o.setColorAt(0, new THREE.Color(1, 1, 1)); }
    this.M = new THREE.Matrix4(); this.B = new THREE.Matrix4(); this.W = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.e = new THREE.Euler(0, 0, 0, 'YZX'); this.v = new THREE.Vector3(); this.s = new THREE.Vector3();
    this.over = new THREE.Quaternion(1, 0, 0, 0);
    this.gull = [new THREE.Color(0.72, 0.73, 0.74), new THREE.Color(0.42, 0.45, 0.49)]; this.crow = [new THREE.Color(0.016, 0.016, 0.02), new THREE.Color(0.02, 0.02, 0.025)];
  }

  put(flocks) {
    let n = 0; const { M, B, W, q, e, v, s } = this;
    for (const f of flocks) for (const b of f.birds) {
      if (n >= this.max) break;
      const c = f.gull ? this.gull : this.crow, big = f.gull ? 1 : 0.86;
      B.compose(v.set(b.p[0], b.p[1] + (b.sit ? 0.11 : 0), b.p[2]), q.setFromEuler(e.set(b.bank, -b.yaw, b.pitch + (b.sit ? 0.18 : 0))), s.set(big, big, big));
      this.bodies.setMatrixAt(n, B); this.bodies.setColorAt(n, c[0]);
      for (const k of [1, -1]) {
        // folded: swept back along the body
        q.setFromEuler(e.set(-b.wing * k * (1 - b.fold), -1.38 * k * b.fold, 0)); if (k < 0) q.multiply(this.over);          // turned over, not mirrored: that would light it from inside
        W.compose(v.set(0.03, 0.035, 0.03 * k), q, s.set(1, 1, 1 - 0.55 * b.fold));
        const i = n * 2 + (k > 0 ? 0 : 1); this.wings.setMatrixAt(i, M.multiplyMatrices(B, W)); this.wings.setColorAt(i, c[1]);
      }
      n++;
    }
    for (const [o, k] of [[this.bodies, n], [this.wings, n * 2]]) { if (k || o.count) o.instanceMatrix.needsUpdate = o.instanceColor.needsUpdate = true; o.count = k; }
  }

  dispose() { for (const o of [this.bodies, this.wings]) { o.geometry.dispose(); o.dispose(); } }
}
