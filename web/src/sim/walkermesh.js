import * as THREE from 'three';
import { gait } from './walkers.js';

// Metres for somebody 1.75 m tall, x forward, y up. aKind as in carbody.js: 1.35 = the colour given to the instance, as cloth and not as car paint; 0 = as painted here
const HALF = 0.43, SOLE = 0.07, SHOE = [0.02, 0.018, 0.017], HIPS = 0.095, SHOULDER = [0, 0.49, 0.2], NECK = 0.56, ARM = 0.29;

/** rings: [y, radius along x, radius along z, x of its middle, painted?] from the top down, closed at both ends */
function loft(rings, n = 8) {
  const pos = [], col = [], kind = [], index = [];
  rings.forEach(([y, a, b, x = 0, paint]) => { for (let i = 0; i < n; i++) { const t = (i / n) * Math.PI * 2; pos.push(x + Math.cos(t) * a, y, Math.sin(t) * b); col.push(...(paint || [1, 1, 1])); kind.push(paint ? 0 : 1.35); } });
  for (let k = 0; k + 1 < rings.length; k++) for (let i = 0; i < n; i++) { const a = k * n + i, b = k * n + ((i + 1) % n); index.push(a, b, a + n, b, b + n, a + n); }
  for (const [k, turn] of [[0, 1], [rings.length - 1, 0]]) for (let i = 1; i + 1 < n; i++) { const a = k * n; index.push(a, ...(turn ? [a + i + 1, a + i] : [a + i, a + i + 1])); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1)); g.setIndex(index); g.computeVertexNormals(); return g;
}
function joined(list) {
  const g = new THREE.BufferGeometry(), index = []; let at = 0;
  for (const o of list) { for (const i of o.index.array) index.push(i + at); at += o.attributes.position.count; }
  for (const k of ['position', 'normal', 'color', 'aKind']) { const n = list[0].attributes[k].itemSize; g.setAttribute(k, new THREE.Float32BufferAttribute(list.flatMap((o) => Array.from(o.attributes[k].array)), n)); }
  g.setIndex(index); return g;
}
const SHAPES = {
  // from the hips up: a jacket
  torso: () => loft([[0.575, 0.045, 0.05], [0.545, 0.075, 0.1], [0.5, 0.1, 0.185], [0.42, 0.125, 0.205], [0.28, 0.12, 0.175], [0.12, 0.115, 0.16], [0, 0.13, 0.185], [-0.1, 0.13, 0.193], [-0.125, 0.12, 0.18], [-0.1, 0.09, 0.13]], 10),
  head: () => loft([[0.27, 0.03, 0.025, 0], [0.25, 0.075, 0.062, 0], [0.19, 0.1, 0.078, 0.004], [0.13, 0.1, 0.076, 0.01], [0.07, 0.085, 0.064, 0.018], [0.035, 0.05, 0.045, 0.02], [0.02, 0.048, 0.05, -0.012], [-0.05, 0.05, 0.055, -0.015]]),
  hair: () => loft([[0.295, 0.03, 0.03, -0.012], [0.28, 0.082, 0.07, -0.012], [0.235, 0.112, 0.092, -0.012], [0.185, 0.102, 0.094, -0.024], [0.12, 0.066, 0.082, -0.06], [0.06, 0.03, 0.055, -0.075]]),
  thigh: () => loft([[0.05, 0.06, 0.055], [0, 0.076, 0.072], [-0.2, 0.072, 0.067], [-HALF, 0.055, 0.052], [-HALF - 0.03, 0.03, 0.03]], 7),
  shin: () => loft([[0.03, 0.05, 0.048], [-0.12, 0.058, 0.053], [-HALF + 0.05, 0.05, 0.047], [-HALF + 0.045, 0.05, 0.045, 0.005, SHOE], [-HALF, 0.085, 0.045, 0.045, SHOE], [-HALF - SOLE + 0.01, 0.13, 0.05, 0.05, SHOE], [-HALF - SOLE, 0.125, 0.048, 0.05, SHOE]], 7),
  arm: () => loft([[0.045, 0.03, 0.03], [0.01, 0.056, 0.052], [-0.14, 0.048, 0.045], [-ARM, 0.042, 0.04], [-ARM - 0.03, 0.02, 0.02]], 6),
  fore: () => loft([[0.03, 0.036, 0.034], [-0.1, 0.042, 0.039], [-0.235, 0.034, 0.032], [-0.24, 0.02, 0.02]], 6),
  hand: () => loft([[0.02, 0.016, 0.014], [-0.03, 0.035, 0.018], [-0.09, 0.034, 0.016], [-0.13, 0.014, 0.01]], 5),
  // lying along x: a dog a metre long from chest to tail, its legs, its head
  dog: () => loft([[0.5, 0.03, 0.03], [0.44, 0.13, 0.095], [0.2, 0.155, 0.115], [-0.15, 0.125, 0.095], [-0.4, 0.12, 0.095], [-0.5, 0.05, 0.04]], 8).rotateZ(-Math.PI / 2),
  snout: () => joined([loft([[0.4, 0.03, 0.03, 0, SHOE], [0.375, 0.05, 0.042], [0.24, 0.065, 0.055], [0.17, 0.115, 0.09, 0.02], [0.02, 0.115, 0.095, 0.015], [-0.06, 0.05, 0.05]], 7).rotateZ(-Math.PI / 2),
    ...[1, -1].map((s) => loft([[0.03, 0.03, 0.012], [-0.02, 0.055, 0.018], [-0.15, 0.04, 0.012], [-0.17, 0.01, 0.006]], 5).rotateX(s * -0.35).translate(0.03, 0.09, s * 0.095)),
    loft([[0.06, 0.07, 0.06], [-0.22, 0.1, 0.085]], 7).rotateZ(-0.75).translate(-0.06, -0.05, 0)]),
  paw: () => loft([[0.06, 0.055, 0.045], [-0.15, 0.045, 0.036], [-0.42, 0.026, 0.026], [-0.5, 0.04, 0.032]], 5),
  tail: () => loft([[0.02, 0.03, 0.03], [-0.2, 0.026, 0.026], [-0.42, 0.012, 0.012]], 5),
  bag: () => loft([[0.5, 0.03, 0.09, -0.17], [0.47, 0.075, 0.125, -0.18], [0.3, 0.09, 0.135, -0.19], [0.14, 0.09, 0.13, -0.19], [0.1, 0.05, 0.1, -0.17]], 8),
};

/** Everybody and their dogs in fourteen draws at most, and the shade under them in one */
export class WalkerMeshes {
  constructor(mat, shade, max) {
    this.max = max; this.group = new THREE.Group(); this.group.name = 'people';
    this.of = Object.fromEntries(Object.entries(SHAPES).map(([k, make]) => { const o = new THREE.InstancedMesh(make(), mat, max * (k === 'paw' ? 4 : ['thigh', 'shin', 'arm', 'fore', 'hand'].includes(k) ? 2 : 1)); o.name = k; o.count = 0; o.frustumCulled = false; o.setColorAt(0, new THREE.Color(1, 1, 1)); this.group.add(o); return [k, o]; }));
    this.under = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.95, 0.8).rotateX(-Math.PI / 2), shade, max * 2); this.under.count = 0; this.under.frustumCulled = false; this.under.renderOrder = 1; this.group.add(this.under);
    this.M = Array.from({ length: 5 }, () => new THREE.Matrix4()); this.q = new THREE.Quaternion(); this.e = new THREE.Euler(0, 0, 0, 'YZX'); this.v = new THREE.Vector3(); this.s = new THREE.Vector3(); this.c = new THREE.Color();
  }

  // out = parent, then moved to (x, y, z), turned by yaw and tipped forward by lean
  set(out, parent, x, y, z, lean = 0, yaw = 0, roll = 0) { out.compose(this.v.set(x, y, z), this.q.setFromEuler(this.e.set(roll, yaw, lean)), this.s.set(1, 1, 1)); return parent ? out.premultiply(parent) : out; }

  put(all) {
    const { of, M: [B, T, A, C, D] } = this, n = Object.fromEntries(Object.keys(of).map((k) => [k, 0])), add = (k, m, colour) => { const i = n[k]++; of[k].setMatrixAt(i, m); of[k].setColorAt(i, this.c.setHex(colour)); };
    let u = 0;
    for (const a of all) {
      if (u >= this.max) break;
      const { legs, hip } = gait(a, HALF), k = a.tall, up = hip + SOLE, swing = Math.sin(a.phase) * a.go;
      B.compose(this.v.set(a.x, a.y, a.z), this.q.setFromEuler(this.e.set(0, -a.yaw, 0)), this.s.set(k * a.wide, k, k * a.wide));
      this.under.setMatrixAt(u++, D.compose(this.v.set(a.x, a.y + 0.04, a.z), this.q, this.s.set(k, 1, k)));
      legs.forEach(([t, bend], i) => { const z = i ? -HIPS : HIPS; this.set(A, B, 0, up, z, t); add('thigh', A, a.legs); this.set(C, A, 0, -HALF, 0, -bend); add('shin', C, a.legs); });
      this.set(T, B, 0, up + 0.06, 0, -0.05 * a.go - a.duck * 0.75, 0); add('torso', T, a.coat); if (a.bag) add('bag', T, a.hat || a.legs);
      this.set(A, T, 0.01, NECK, 0, a.tip * 0.8 + a.duck * 0.2, -a.look); add('head', A, a.skin); add('hair', A, a.hat || a.hair);
      for (const s of [1, -1]) {
        const raised = s > 0 ? a.arm : 0, over = a.duck, t = -swing * s * 0.5 * (1 - raised) + raised * (1.35 + a.tip * 0.6) + over * 2.5;
        this.set(C, T, SHOULDER[0], SHOULDER[1], SHOULDER[2] * s, t, raised * -a.look * 0.6, s * -0.1 * (1 - raised)); add('arm', C, a.coat);
        this.set(D, C, 0, -ARM, 0, 0.22 + 0.25 * a.go * (1 - raised) - raised * 0.15 + over * 2.1); add('fore', D, a.coat); this.set(A, D, 0, -0.245, 0); add('hand', A, a.skin);
      }
    }
    for (const { dog: g } of all) {
      if (!g || n.dog >= this.max) continue;
      const k = g.size, go = Math.min(1, g.v / 1.2);
      this.under.setMatrixAt(u++, D.compose(this.v.set(g.x, g.y + 0.035, g.z), this.q.setFromEuler(this.e.set(0, -g.yaw, 0)), this.s.set(k * 1.15, 1, k * 0.6)));
      B.compose(this.v.set(g.x, g.y + (0.5 + 0.015 * go * Math.sin(g.phase * 2)) * k, g.z), this.q.setFromEuler(this.e.set(0, -g.yaw, 0)), this.s.set(k, k, k)); add('dog', B, g.colour);
      [[0.36, 0.07, 0], [-0.38, 0.07, 1], [0.36, -0.07, 1], [-0.38, -0.07, 0]].forEach(([x, z, o]) => { this.set(A, B, x, 0, z, 0.55 * go * Math.sin(g.phase + o * Math.PI)); add('paw', A, g.colour); });
      this.set(A, B, 0.5, 0.17, 0, -0.1 + 0.06 * Math.sin(g.phase), 0.35 * Math.sin(g.roam * 2.3)); add('snout', A, g.colour);
      this.set(A, B, -0.46, 0.06, 0, -2.2, 0.35 * Math.sin(this.wag = (this.wag || 0) + 0.02)); add('tail', A, g.colour);
    }
    for (const [k, o] of Object.entries(of)) { o.visible = n[k] > 0; if (n[k] || o.count) o.instanceMatrix.needsUpdate = o.instanceColor.needsUpdate = true; o.count = n[k]; }
    if (u || this.under.count) this.under.instanceMatrix.needsUpdate = true; this.under.count = u;
  }

  dispose() { for (const o of [...Object.values(this.of), this.under]) { o.geometry.dispose(); o.dispose(); } }
}
