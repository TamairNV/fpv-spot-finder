// What a train looks like from a few metres: a coach with a driver's cab at one end, and one without. No real operator's train.
// Metres, x along (the cab at +x), y up from the rails; the same colours and aKind as carbody.js (1 = the train's own colour, 2 = glass, 3 = lamps, 4 = windows with light behind them).
import * as THREE from 'three';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { COACH } from './trains.js';

export const LIVERY = [0x23508c, 0xc4c9cc, 0x2d6a55, 0x8c2f39];
const SKIN = [1, 1, 1, 1], DARK = [0.03, 0.031, 0.034, 0], GREY = [0.16, 0.165, 0.17, 0], PALE = [0.62, 0.63, 0.63, 0], ROOF = [0.2, 0.205, 0.21, 0], GLASS = [0.012, 0.016, 0.02, 2], PANE = [0.012, 0.016, 0.02, 4], YELLOW = [0.75, 0.42, 0.02, 0], LAMP = [0.9, 0.9, 0.86, 3], TAIL = [0.45, 0.012, 0.01, 3], STEEL = [0.3, 0.29, 0.28, 3];
// half of the cross-section from the sole bar up to the middle of the roof: [z, y]
const HALF = [[1.28, 0.92], [1.36, 1.2], [1.36, 2.72], [1.29, 3.12], [1.02, 3.48], [0.55, 3.7], [0, COACH.h]];
const made = new Map();

function build(cab) {
  const tris = [], tri = (p, q, r, c) => tris.push([p, q, r, c]), quad = (p, q, r, s, c) => { tri(p, q, r, c); tri(p, r, s, c); }, H = COACH.l / 2;
  const box = (x, y, z, dx, dy, dz, c) => {
    const P = [-1, 1].flatMap((i) => [-1, 1].flatMap((j) => [-1, 1].map((k) => [x + (i * dx) / 2, y + (j * dy) / 2, z + (k * dz) / 2])));
    for (const [p, q, r, s] of [[4, 6, 7, 5], [0, 1, 3, 2], [2, 3, 7, 6], [0, 4, 5, 1], [1, 5, 7, 3], [0, 2, 6, 4]]) quad(P[p], P[q], P[r], P[s], c);
  };
  // the shell: slices along it; a cab leans back and narrows
  const lean = (y) => (cab ? 0.1 + 0.95 * Math.max(0, (y - 1.75) / 2) ** 1.25 : 0), xs = cab ? [H, H - 0.5, H - 1.3, -H] : [H, -H];
  const at = (n, [z, y], side) => { const nose = cab && n < 2 ? [0.82, 0.96][n] : 1, x = n === 0 ? H - lean(y) : Math.min(xs[n], H - lean(y) - (n ? 0.02 * n : 0)); return [x, y, side * z * nose]; };
  const ring = (n) => [...HALF.map((p) => at(n, p, 1)), ...HALF.slice(0, -1).reverse().map((p) => at(n, p, -1))], R = xs.map((_, n) => ring(n)), m = R[0].length, colour = (i) => { const k = Math.min(i, m - 2 - i); return k < 1 ? DARK : k < 3 ? SKIN : ROOF; };
  for (let n = 0; n + 1 < xs.length; n++) for (let i = 0; i + 1 < m; i++) quad(R[n][i], R[n][i + 1], R[n + 1][i + 1], R[n + 1][i], colour(i));
  const cap = (r, front) => { for (let i = 1; i + 1 < m; i++) { const c = front && cab ? YELLOW : DARK; if (front) tri(r[0], r[i + 1], r[i], c); else tri(r[0], r[i], r[i + 1], c); } };
  cap(R[0], true); cap(R[xs.length - 1], false);
  box(0, 0.9, 0, COACH.l - 0.4, 0.12, 2.5, DARK);
  // windows, doors and a pale stripe, a finger's breadth proud of the side
  for (const s of [1, -1]) {
    const pane = (x0, x1, y0, y1, c, out = 0.012) => { const z = s * (1.36 + out), q = [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]]; if (s > 0) quad(...q, c); else quad(q[3], q[2], q[1], q[0], c); };
    const front = cab ? H - 1.5 : H - 0.25, doors = [-5.2, 4.6];
    pane(-H + 0.25, front, 1.22, 1.42, PALE);
    pane(-H + 0.6, front - 0.2, 1.72, 2.62, DARK);          // the dark band the windows sit in
    for (const d of doors) { pane(d - 0.75, d + 0.75, 1.0, 2.71, PALE, 0.02); for (const k of [-0.36, 0.36]) pane(d + k - 0.24, d + k + 0.24, 1.75, 2.5, PANE, 0.03); pane(d - 0.015, d + 0.015, 1.0, 2.71, DARK, 0.032); }
    for (let x = -H + 0.9; x + 1.5 < front - 0.2; x += 1.72) if (!doors.some((d) => x < d + 0.95 && x + 1.5 > d - 0.95)) pane(x, x + 1.5, 1.79, 2.55, PANE, 0.024);
    // under the floor
    for (const [x, l] of [[-1.9, 2.6], [1.4, 2.2]]) box(x, 0.62, s * 0.95, l, 0.5, 0.55, GREY);
    for (const b of [COACH.bogie, -COACH.bogie]) {
      box(b, 0.55, s * 1.02, 3.0, 0.24, 0.16, GREY);
      for (const a of [-1.15, 1.15]) {
        const n = 14, face = (k) => [b + a + Math.cos((k / n) * 6.2832) * 0.42, 0.42 + Math.sin((k / n) * 6.2832) * 0.42], z = s * 0.82, w = s * 0.69;
        for (let k = 0; k < n; k++) { const [x0, y0] = face(k), [x1, y1] = face(k + 1); if (s > 0) { tri([b + a, 0.42, z], [x0, y0, z], [x1, y1, z], STEEL); quad([x0, y0, z], [x0, y0, w], [x1, y1, w], [x1, y1, z], DARK); } else { tri([b + a, 0.42, z], [x1, y1, z], [x0, y0, z], STEEL); quad([x1, y1, z], [x1, y1, w], [x0, y0, w], [x0, y0, z], DARK); } }
        box(b + a, 0.45, s * 1.0, 0.34, 0.3, 0.26, DARK);
      }
    }
  }
  for (const x of [-6, -0.4, 5.4]) box(x, 3.74, 0, 2.6, 0.2, 1.5, ROOF);
  if (cab) {
    // the windscreen lies on the leaning front; lamps under it, a coupling below
    const F = (y, z, out = 0.02) => [H - lean(y) + out, y, z], pane = (z0, z1, y0, y1, c, out) => quad(F(y0, z0, out), F(y1, z0, out), F(y1, z1, out), F(y0, z1, out), c);
    for (const [y0, y1] of [[2.05, 2.4], [2.4, 2.75], [2.75, 3.05]]) { pane(-0.92, -0.05, y0, y1, GLASS); pane(0.05, 0.92, y0, y1, GLASS); }
    pane(-0.5, 0.5, 3.2, 3.4, DARK, 0.03);
    for (const s of [1, -1]) { box(H - 0.1, 1.55, s * 0.8, 0.1, 0.2, 0.3, LAMP); box(H - 0.1, 1.3, s * 0.8, 0.1, 0.14, 0.2, TAIL); }
    box(H + 0.05, 0.95, 0, 0.7, 0.24, 0.3, DARK); box(H - 0.25, 0.62, 0, 0.3, 0.5, 2.2, DARK);
  } else for (const s of [1, -1]) box(s * (H + 0.2), 2.2, 0, 0.4, 2.3, 1.1, DARK);          // the way through to the next one
  return tris;
}

export function coachGeometry(cab) {
  if (made.has(cab)) return made.get(cab);
  const pos = [], col = [], kind = [];
  for (const [p, q, r, c] of build(cab)) for (const v of [p, q, r]) { pos.push(...v); col.push(c[0], c[1], c[2]); kind.push(c[3]); }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g = toCreasedNormals(g, 0.6);
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1));
  g = mergeVertices(g, 1e-4); g.computeBoundingSphere();
  made.set(cab, g);
  return g;
}

/** Two pools of coaches, with a cab and without; put(trains) places them */
export class TrainMeshes {
  constructor(mat, shade, max) {
    this.group = new THREE.Group(); this.group.name = 'trains';
    this.pools = [false, true].map((cab) => { const o = new THREE.InstancedMesh(coachGeometry(cab), mat, max); o.receiveShadow = true; o.frustumCulled = false; o.count = 0; o.setColorAt(0, new THREE.Color(1, 1, 1)); this.group.add(o); return o; });
    this.under = new THREE.InstancedMesh(new THREE.PlaneGeometry(COACH.l + 1.6, 4.4).rotateX(-Math.PI / 2), shade, max); this.under.frustumCulled = false; this.under.count = 0; this.under.renderOrder = 1; this.group.add(this.under);
    this.M = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.v = new THREE.Vector3(); this.c = new THREE.Color(); this.one = new THREE.Vector3(1, 1, 1);
  }

  put({ n, pos, dir, cab, tint }) {
    const at = [0, 0];
    for (let i = 0; i < n; i++) {
      this.q.fromArray(dir, i * 4); this.v.fromArray(pos, i * 3); this.v.y += COACH.up; this.M.compose(this.v, this.q, this.one);
      const c = cab[i] ? 1 : 0, o = this.pools[c], k = at[c]++; o.setMatrixAt(k, this.M); o.setColorAt(k, this.c.set(LIVERY[tint[i]]));
      this.v.y -= 0.05; this.under.setMatrixAt(i, this.M.compose(this.v, this.q, this.one));
    }
    this.pools.forEach((o, k) => { o.count = at[k]; if (at[k]) o.instanceMatrix.needsUpdate = o.instanceColor.needsUpdate = true; });
    this.under.count = n; if (n) this.under.instanceMatrix.needsUpdate = true;
  }

  dispose() { for (const o of [...this.pools, this.under]) o.dispose(); this.under.geometry.dispose(); }
}
