// Short grass like a carpet under you, on patches of ground that move with the camera: a thick one within 2 m, a thinner one round it.
// Each little square knows the height, the colour and whether there is grass at its four corners; the graphics card works out every
// blade from that.
import * as THREE from 'three';
import { uWind } from './sway.js';

/** sq: metres of a square, n: squares a side, each: blades in one, wide: half a blade (m), tall: against the thin one, full: where it starts to thin out */
export const RINGS = [{ sq: 0.5, n: 32, each: 100, wide: 0.0021, tall: 1, full: 0.4 }, { sq: 0.14, n: 36, each: 46, wide: 0.0015, tall: 0.68, full: 0.5 }];
/** Round the quad itself while you look at it from close by; never in flight */
export const LAWN = { sq: 0.07, n: 38, each: 64, wide: 0.0012, tall: 0.8, full: 0.55 };

const rnd = (n) => { const s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s); };

function blades(EACH) {
  const pos = [], blade = [], idx = [];
  for (let b = 0; b < EACH; b++) {
    const at = [rnd(b), rnd(b + 0.37), rnd(b + 0.71), (b + 0.5) / EACH], k = pos.length / 3;
    for (const [x, t] of [[-1, 0], [1, 0], [-0.72, 0.55], [0.72, 0.55], [0, 1]]) { pos.push(x, t, 0); blade.push(...at); }
    idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2, k + 2, k + 3, k + 4);
  }
  return { pos, blade, idx };
}

export class Turf {
  /** mown: [x, z] of the take-off spot; ground(x, z) -> height; tint(x, z) -> THREE.Color, null (no grass) or undefined (not known yet) */
  constructor(ground, tint, ring = RINGS[0], mown = [1e6, 1e6]) {
    const { sq: SQ, n: N } = ring, REACH = (SQ * N) / 2;
    this.ground = ground; this.tint = tint; this.ring = ring; this.reach = REACH;
    const g = new THREE.InstancedBufferGeometry(), { pos, blade, idx } = blades(ring.each), n = N * N;
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    g.setAttribute('aBlade', new THREE.Float32BufferAttribute(blade, 4));
    g.setIndex(idx);
    const own = (name, size) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(n * size), size); a.setUsage(THREE.DynamicDrawUsage); g.setAttribute(name, a); return a; };
    this.at = own('iAt', 2); this.high = own('iHigh', 4); this.col = [0, 1, 2, 3].map((i) => own(`iCol${i}`, 4));
    this.all = [this.at, this.high, ...this.col];
    this.col[3].onUpload(() => { this.whole = false; });          // the last of them to go
    g.instanceCount = n;
    this.eye = { value: new THREE.Vector3() };
    const mat = new THREE.MeshStandardMaterial({ roughness: 1, side: THREE.DoubleSide });
    mat.customProgramCacheKey = () => `spotter-turf-${SQ}`;
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uEye = this.eye; sh.uniforms.uWind = uWind; sh.uniforms.uMown = { value: new THREE.Vector2(...mown) };
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
          uniform vec3 uEye; uniform vec4 uWind; uniform vec2 uMown;
          attribute vec4 aBlade, iHigh, iCol0, iCol1, iCol2, iCol3; attribute vec2 iAt;
          varying vec3 vGrass;
          float tHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
          float tNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(tHash(i), tHash(i + vec2(1.0, 0.0)), f.x), mix(tHash(i + vec2(0.0, 1.0)), tHash(i + 1.0), f.x), f.y); }
          vec4 four(vec4 a, vec4 b, vec4 c, vec4 d, vec2 u) { return mix(mix(a, b, u.x), mix(c, d, u.x), u.y); }`)
        .replace('#include <beginnormal_vertex>', `
          // every square has its own order of blades
          float own = tHash(iAt * 9.7 + 0.31);
          vec2 u = fract(aBlade.xy + vec2(own, fract(own * 7.13)));
          vec2 root = iAt + u * ${SQ.toFixed(2)};
          float r1 = fract(aBlade.z + own * 3.71), r2 = aBlade.w, turn = 6.2832 * fract(r1 * 5.3 + own);
          vec4 c = four(iCol0, iCol1, iCol2, iCol3, u);
          float ground = mix(mix(iHigh.x, iHigh.y, u.x), mix(iHigh.z, iHigh.w, u.x), u.y);
          float away = distance(vec3(root.x, ground, root.y), uEye);
          float some = smoothstep(0.35, 0.8, c.a) * (1.0 - smoothstep(${(REACH * ring.full).toFixed(2)}, ${(REACH * 0.93).toFixed(2)}, away)) * (1.0 - smoothstep(0.7, 0.95, length(max(abs(iHigh.yz - iHigh.xx), abs(iHigh.ww - iHigh.zy))) / ${SQ.toFixed(2)}));      // none on rock faces
          float lush = tNoise(root * 0.9) * 0.6 + tNoise(root * 3.1 + 7.0) * 0.4;
          float tall = step(r2, some) * (0.028 + 0.075 * lush * (0.45 + r1 * r1)) * (0.7 + 0.3 * some) * ${ring.tall.toFixed(2)} * step(0.82, distance(root, uMown)) * mix(0.5, 1.0, smoothstep(0.8, 1.7, distance(root, uMown)));          // none under the platform, kept short round it
          vec2 lean = vec2(cos(turn), sin(turn)) * (0.35 + 0.75 * r1);
          vec3 objectNormal = normalize(vec3(lean.x * 0.35, 1.0, lean.y * 0.35));`)
        .replace('#include <begin_vertex>', `
          float t = position.y;
          vec3 transformed = vec3(root.x, ground - 0.006 + tall * t * (1.0 - 0.18 * t), root.y);
          transformed.xz += lean * tall * t * t + vec2(-lean.y, lean.x) / max(length(lean), 0.01) * position.x * (tall > 0.0 ? ${ring.wide} * (1.0 + away * 0.55) : 0.0);
          float along = dot(root, uWind.xy), gust = 0.5 + 0.28 * sin(uWind.w * 0.9 - along * 0.07) + 0.22 * sin(uWind.w * 3.1 - along * 1.1 + root.x * 0.7);
          transformed.xz += uWind.xy * uWind.z * gust * t * t * tall * 0.8;
          vGrass = c.rgb / max(c.a, 0.05) * (0.72 + 0.72 * t) * (0.84 + 0.34 * r1);
          vGrass = mix(vGrass, vGrass * vec3(1.45, 1.2, 0.75), step(0.86, fract(r1 * 9.7)) * 0.7);`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vGrass;')
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);')     // lit like the ground, both sides
        .replace('#include <color_fragment>', 'diffuseColor.rgb = vGrass;');
    };
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.receiveShadow = true;
    this.cell = new Int32Array(n * 2).fill(1 << 30);
    this.grown = new Uint8Array(n); this.some = 0;          // which squares have any grass
  }

  again() { this.cell.fill(1 << 30); this.waiting = true; }

  update(eye) {
    const { sq: SQ, n: N } = this.ring;
    this.eye.value.copy(eye);
    const low = eye.y - this.ground(eye.x, eye.z) < this.reach;
    this.mesh.visible = low && this.any !== false;          // over tarmac or water: nothing to draw
    if (!low) return;
    const ci = Math.floor(eye.x / SQ), cj = Math.floor(eye.z / SQ);
    if (ci === this.ci && cj === this.cj && !this.waiting) return;
    this.ci = ci; this.cj = cj;
    const { cell, at, high, col } = this; let changed = 0, waiting = false;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const gx = ci - ((((ci - i) % N) + N) % N) + (N >> 1), gz = cj - ((((cj - j) % N) + N) % N) + (N >> 1), k = j * N + i;
      if (cell[k * 2] === gx && cell[k * 2 + 1] === gz) continue;
      cell[k * 2] = gx; cell[k * 2 + 1] = gz;
      const x = gx * SQ, z = gz * SQ;
      at.array[k * 2] = x; at.array[k * 2 + 1] = z;
      this.some -= this.grown[k]; this.grown[k] = 0;
      for (let q = 0; q < 4; q++) {
        const cx = x + (q & 1) * SQ, cz = z + (q >> 1) * SQ, c = this.tint(cx, cz), a = col[q].array, o = k * 4;
        high.array[o + q] = this.ground(cx, cz);
        if (c === undefined) { waiting = true; cell[k * 2] = 1 << 30; }          // ask again when the ground is there
        if (c) this.grown[k] = 1;
        if (c) { a[o] = c.r; a[o + 1] = c.g; a[o + 2] = c.b; a[o + 3] = 1; } else a[o] = a[o + 1] = a[o + 2] = a[o + 3] = 0;
      }
      this.some += this.grown[k];
      if (++changed < 130 && !this.whole) for (const v of this.all) v.addUpdateRange(k * v.itemSize, v.itemSize);
    }
    this.waiting = waiting;
    if (changed >= 130) this.whole = true;
    if (this.whole) for (const v of this.all) v.clearUpdateRanges();
    if (changed) for (const v of this.all) v.needsUpdate = true;
    this.any = this.some > 0;
    this.mesh.visible = this.any;
  }

  dispose() { this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.mesh.removeFromParent(); }
}
