// The floor of a wood (simulator only): where crowns close overhead there is no lawn but dead leaves, moss, ferns, seedlings and
// fallen sticks. Where the canopy is closed comes from the measured trees; what grows under it is made up.
import * as THREE from 'three';
import { rng } from '../trees3d.js';
import { sway } from './sway.js';
import { seasoned } from './season.js';

const smooth = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const hash = (gx, gz) => { let h = (Math.imul(gx, 73856093) ^ Math.imul(gz, 19349663)) >>> 0; h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0; return (h ^ (h >>> 13)) >>> 0; };
const patch = (x, z) => 0.5 + 0.5 * Math.sin(x / 7.3 + 1.7 * Math.sin(z / 11)) * Math.cos(z / 8.1 - 1.3 * Math.sin(x / 13));
export const FERN = 0, SHOOT = 1, STICK = 2;
/** What stands in a cell of the floor, [kind, dx, dz, turn, size], or null. closed: 0..1 from canopy() in shadeground.js. Pure: the same place always has the same */
export function growth(gx, gz, x, z, closed) {
  const h = hash(gx, gz), a = (h % 997) / 997, b = ((h >>> 10) % 991) / 991, c = ((h >>> 20) % 983) / 983, d = (hash(gx + 7919, gz) % 997) / 997;
  if (closed < 0.3 + 0.4 * c) return null;
  if (d > 0.955) return [STICK, a, b, c * 6.283, 0.7 + a * 0.9];
  const p = patch(x, z);
  if (d < smooth(0.36, 0.72, p) * 0.8) return [FERN, a, b, c * 6.283, 0.62 + 0.75 * b * (0.4 + p * 0.6)];
  if (d < 0.16 + 0.40 * smooth(0.45, 0.15, p)) return [SHOOT, a, b, c * 6.283, 0.35 + 0.75 * a * a];
  return null;
}

/** Left half: a fern's frond, right half: a leafy shoot. Light grey-green, the plant's own colour goes on top */
function plants(size = 512) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const g = cv.getContext('2d'), R = rng(41), H = size / 2;
  const leaf = (x, y, l, w, a, sh) => { g.save(); g.translate(x, y); g.rotate(a); g.fillStyle = `rgb(${sh * 0.97 | 0},${sh | 0},${sh * 0.82 | 0})`; g.beginPath(); g.moveTo(0, 0); g.quadraticCurveTo(l * 0.4, -w, l, 0); g.quadraticCurveTo(l * 0.4, w, 0, 0); g.fill(); g.restore(); };
  g.fillStyle = 'rgba(200,205,165,0)'; g.fillRect(0, 0, size, size);
  g.strokeStyle = 'rgb(150,146,96)'; g.lineWidth = size / 150;
  g.beginPath(); g.moveTo(H / 2, size - 2); g.lineTo(H / 2, 6); g.stroke();
  for (let i = 0; i < 27; i++) {          // pairs of leaflets, longest a third of the way up, each with its own row of teeth
    const t = (i + 0.5) / 27, y = size * (0.90 - 0.87 * t), l = H * 0.47 * Math.min(1, 0.35 + t * 2.6) * Math.pow(1 - t, 0.62) + 3;
    for (const s of [-1, 1]) {
      const lift = -0.24 - 0.35 * t, dx = Math.cos(lift) * s, dy = Math.sin(lift);
      for (let k = 0; k < 11; k++) { const f = (k + 0.4) / 11, tooth = size * 0.030 * (1 - 0.72 * f) * (0.55 + 0.45 * Math.pow(1 - t, 0.5)); for (const e of [-1, 1]) leaf(H / 2 + dx * l * f, y + dy * l * f, tooth, tooth * 0.42, Math.atan2(dy, dx) + e * 1.05, 172 + R() * 58 - 20 * (1 - f)); }
      leaf(H / 2 + dx * l * 0.9, y + dy * l * 0.9, l * 0.13 + 3, 3, Math.atan2(dy, dx), 215);
    }
  }
  g.beginPath(); g.moveTo(H * 1.5, size - 2); g.quadraticCurveTo(H * 1.46, size * 0.5, H * 1.52, size * 0.12); g.stroke();
  for (let i = 0; i < 26; i++) {
    const t = 0.12 + 0.86 * (i / 25), s = i % 2 ? 1 : -1, l = H * (0.40 - 0.17 * t) * (0.8 + R() * 0.35), x = H * (1.49 + 0.02 * Math.sin(t * 3)), y = size * (0.97 - 0.85 * t), a = s > 0 ? -0.35 - R() * 0.55 : Math.PI + 0.35 + R() * 0.55, sh = 165 + R() * 70;
    leaf(x, y, l, l * 0.5, a, sh); leaf(x, y, l * 0.94, l * 0.10, a, sh * 0.84);
  }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  return tex;
}

/** Bent strips round one root. half: which half of the picture; unit height */
function strips({ many, len, wide, rise, half, bits = 4, seed }) {
  const R = rng(seed), pos = [], nor = [], uv = [], col = [], idx = [];
  for (let f = 0; f < many; f++) {
    const a = f * 2.39996 + R() * 0.5, up = rise + (R() - 0.5) * 0.35, l = len * (0.75 + R() * 0.4), c = Math.cos(a), s = Math.sin(a), k = pos.length / 3; let r = 0.02, y = 0;
    for (let i = 0; i <= bits; i++) {
      const t = i / bits, e = up - t * t * 1.55, w = wide * 0.5;          // up at first, over and down at the tip
      if (i) { r += Math.cos(e) * l / bits; y += Math.sin(e) * l / bits; }
      for (const q of [-1, 1]) { pos.push(c * r - s * q * w, y - Math.abs(q) * 0.02, s * r + c * q * w); nor.push(c * 0.35 - s * q * 0.3, 0.85, s * 0.35 + c * q * 0.3); uv.push(half * 0.5 + (q * 0.49 + 0.5) * 0.5, 0.005 + t * 0.99); const v = 0.42 + 0.58 * Math.min(1, t * 1.7); col.push(v, v, v); }
      if (i) idx.push(k + i * 2 - 2, k + i * 2 - 1, k + i * 2, k + i * 2 - 1, k + i * 2 + 1, k + i * 2);
    }
  }
  return pack({ position: [pos, 3], normal: [nor, 3], uv: [uv, 2], color: [col, 3] }, idx);
}
function pack(parts, idx) { const g = new THREE.BufferGeometry(); for (const [k, [a, n]] of Object.entries(parts)) g.setAttribute(k, new THREE.Float32BufferAttribute(a, n)); g.setIndex(idx); return g; }

/** A fallen branch with two side twigs, lying along x */
function stick() {
  const pos = [], nor = [], col = [], idx = [], R = rng(19);
  const rod = (pts, r0, r1) => {
    const base = pos.length / 3, S = 5;
    pts.forEach(([x, y, z], i) => { const r = r0 + (r1 - r0) * (i / (pts.length - 1)); for (let j = 0; j < S; j++) { const a = (j / S) * 6.283, v = 0.75 + R() * 0.4; pos.push(x, y + Math.sin(a) * r, z + Math.cos(a) * r); nor.push(0, Math.sin(a), Math.cos(a)); col.push(v, v, v); } });
    for (let i = 0; i + 1 < pts.length; i++) for (let j = 0; j < S; j++) { const a = base + i * S + j, b = base + i * S + (j + 1) % S; idx.push(a, a + S, b, b, a + S, b + S); }
  };
  rod([[-0.9, 0.03, 0.02], [-0.35, 0.05, -0.05], [0.25, 0.045, 0.04], [0.8, 0.07, 0.0], [1.2, 0.04, 0.12]], 0.042, 0.012);
  rod([[-0.3, 0.05, -0.05], [0.05, 0.13, -0.30], [0.22, 0.10, -0.55]], 0.022, 0.006);
  rod([[0.3, 0.05, 0.04], [0.6, 0.10, 0.28], [0.95, 0.05, 0.40]], 0.018, 0.005);
  return pack({ position: [pos, 3], normal: [nor, 3], color: [col, 3] }, idx);
}

const GAP = 0.95, N = 64, REACH = (GAP * N) / 2, STEP = 2;          // metres; moved on by whole steps
const TINT = [new THREE.Color('#7e9a45'), new THREE.Color('#86a24a'), new THREE.Color('#8a7a66')], C = new THREE.Color();

export class WoodFloor {
  /** ground(x, z) -> height; closed(x, z) -> 0..1, undefined where not known yet (nothing grows there until again() is called); free(x, z): nothing else lies there */
  constructor(ground, closed, free) {
    this.ground = ground; this.closed = closed; this.free = free;
    this.eye = { value: new THREE.Vector3() }; this.map = plants();
    const near = (sh) => {
      sh.uniforms.uEye = this.eye;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform vec3 uEye;')
        .replace('#include <begin_vertex>', `vec3 transformed = position * (1.0 - smoothstep(${(REACH * 0.62).toFixed(1)}, ${(REACH * 0.94).toFixed(1)}, distance(instanceMatrix[3].xyz, uEye)));`);
    };
    const leafy = new THREE.MeshStandardMaterial({ map: this.map, vertexColors: true, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.9 });
    leafy.customProgramCacheKey = () => 'spotter-woodfloor';
    leafy.onBeforeCompile = (sh) => {
      near(sh); sway(sh, '0.10 * gust * position.y * position.y * length(instanceMatrix[1].xyz)');
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');          // both sides lit as the top is
    };
    const wood = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
    wood.customProgramCacheKey = () => 'spotter-woodfloor-stick'; wood.onBeforeCompile = near;
    this.mats = [seasoned(leafy, 0.8), wood];
    this.geos = [strips({ many: 10, len: 1.05, wide: 0.34, rise: 1.22, half: 0, seed: 23 }), strips({ many: 5, len: 0.9, wide: 0.42, rise: 1.45, half: 1, seed: 31 }), stick()];
    this.group = new THREE.Group();
    this.meshes = this.geos.map((g, k) => {
      const o = new THREE.InstancedMesh(g, this.mats[k === STICK ? 1 : 0], N * N);
      o.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(N * N * 3), 3);
      o.instanceMatrix.setUsage(THREE.DynamicDrawUsage); o.instanceColor.setUsage(THREE.DynamicDrawUsage);
      o.count = 0; o.visible = false; o.frustumCulled = false; o.receiveShadow = true; this.group.add(o); return o;
    });
    this.cell = new Int32Array(N * N * 2); this.what = new Float32Array(N * N * 9); this.again();
  }

  again() { this.cell.fill(1 << 30); this.anew = true; }

  update(eye) {
    this.eye.value.copy(eye);
    this.group.visible = eye.y - this.ground(eye.x, eye.z) < REACH;
    if (!this.group.visible) return;
    const ci = Math.floor(eye.x / GAP / STEP) * STEP, cj = Math.floor(eye.z / GAP / STEP) * STEP;
    if (ci === this.ci && cj === this.cj && !this.anew) return;
    this.ci = ci; this.cj = cj; this.anew = false;
    const { cell, what } = this; let changed = false;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const gx = ci - ((((ci - i) % N) + N) % N) + (N >> 1), gz = cj - ((((cj - j) % N) + N) % N) + (N >> 1), k = j * N + i;
      if (cell[k * 2] === gx && cell[k * 2 + 1] === gz) continue;
      cell[k * 2] = gx; cell[k * 2 + 1] = gz; changed = true;
      const o = k * 9; what[o] = -1;
      const x0 = gx * GAP, z0 = gz * GAP, closed = this.closed(x0, z0);
      const it = closed > 0.3 ? growth(gx, gz, x0, z0, closed) : null;
      if (!it) continue;
      const [kind, a, b, turn, size] = it, x = x0 + a * GAP, z = z0 + b * GAP;
      if (!this.free(x, z)) continue;
      const y = this.ground(x, z), sx = this.ground(x + 0.6, z) - y, sz = this.ground(x, z + 0.6) - y;
      if (!(Math.hypot(sx, sz) < 0.62)) continue;          // too steep, or not known
      what.set([kind, x, y, z, turn, size, sx / 0.6, sz / 0.6, (hash(gz, gx) % 997) / 997], o);
    }
    if (changed) this.lay();
  }

  lay() {
    const { what, meshes } = this, n = [0, 0, 0];
    for (let o = 0; o < what.length; o += 9) {
      const kind = what[o]; if (kind < 0) continue;
      const q = n[kind]++, M = meshes[kind].instanceMatrix.array, s = what[o + 5], c = Math.cos(what[o + 4]) * s, d = Math.sin(what[o + 4]) * s, sx = what[o + 6], sz = what[o + 7], own = what[o + 8], e = q * 16;
      // leans with the slope: what lies level goes up and down with the ground, up stays up
      M[e] = c; M[e + 1] = c * sx - d * sz; M[e + 2] = -d; M[e + 3] = 0;
      M[e + 4] = 0; M[e + 5] = s; M[e + 6] = 0; M[e + 7] = 0;
      M[e + 8] = d; M[e + 9] = d * sx + c * sz; M[e + 10] = c; M[e + 11] = 0;
      M[e + 12] = what[o + 1]; M[e + 13] = what[o + 2]; M[e + 14] = what[o + 3]; M[e + 15] = 1;
      C.copy(TINT[kind]).offsetHSL((own - 0.5) * 0.035, 0, (own * 7 % 1 - 0.5) * 0.10).toArray(meshes[kind].instanceColor.array, q * 3);
    }
    meshes.forEach((o, k) => {
      o.count = n[k]; o.visible = n[k] > 0;
      for (const [a, w] of [[o.instanceMatrix, 16], [o.instanceColor, 3]]) { a.clearUpdateRanges(); if (n[k]) { a.addUpdateRange(0, n[k] * w); a.needsUpdate = true; } }
    });
  }

  dispose() { this.group.removeFromParent(); this.meshes.forEach((o) => o.dispose()); this.geos.forEach((g) => g.dispose()); this.mats.forEach((m) => m.dispose()); this.map.dispose(); }
}
