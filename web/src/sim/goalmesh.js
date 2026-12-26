import * as THREE from 'three';
import { frame, goalBoxes, paintPitches } from './pitches.js';

const HEX = [0, 1, 2, 3, 4, 5].map((k) => [Math.cos((k * Math.PI) / 3), Math.sin((k * Math.PI) / 3)]);

/** A stadium's grass from afar, from the shades sim/pitches.js paints */
function lawn(map) {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 1, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  m.customProgramCacheKey = () => 'spotter-lawn';
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos;').replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos;').replace('#include <map_fragment>', `
      { float b = texture2D(map, vMapUv).b; vec3 q = vWPos - cameraPosition;
        diffuseColor.rgb = mix(vec3(0.105, 0.190, 0.045) * mix(0.84, 1.16, smoothstep(0.38, 0.52, b)), vec3(0.54, 0.565, 0.525), clamp((b - 0.53) / 0.45, 0.0, 1.0));
        diffuseColor.a = smoothstep(45.0, 85.0, length(q)); }`);
  };
  return m;
}

/** Goals round you: white tubes in one draw, nets in another */
export class GoalMeshes {
  constructor() {
    this.group = new THREE.Group(); this.group.name = 'goals';
    this.white = new THREE.MeshStandardMaterial({ color: 0xe9ebea, roughness: 0.45, metalness: 0.05 });
    // strings 12 cm apart; further off, where they're thinner than a dot, an even veil
    this.string = new THREE.MeshStandardMaterial({ color: 0xe4e8ea, roughness: 0.9, side: THREE.DoubleSide, transparent: true, depthWrite: false, defines: { USE_UV: '' } });
    this.string.customProgramCacheKey = () => 'spotter-net';
    this.string.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        { vec2 q = vUv / 0.12, w = max(fwidth(q), vec2(0.001)), e = abs(fract(q) - 0.5), t = clamp((e - 0.5 + 0.035) / w + 0.5, 0.0, 1.0);
          float thin = smoothstep(0.35, 1.0, max(w.x, w.y)); diffuseColor.a *= mix(max(t.x, t.y), 0.14, thin); }`);
    };
    [this.tubes, this.nets] = [this.white, this.string].map((m) => { const o = new THREE.Mesh(new THREE.BufferGeometry(), m); o.receiveShadow = true; o.visible = false; this.group.add(o); return o; });
    this.tubes.castShadow = true; this.lawns = [];
    // never seen: there so that its shader is made while loading, not when the first stadium comes in
    const plane = new THREE.PlaneGeometry(0.01, 0.01); this.first = new THREE.Mesh(plane, lawn(new THREE.DataTexture(new Uint8Array([0, 0, 110, 255]), 1, 1))); this.first.material.map.needsUpdate = true; this.first.receiveShadow = true; this.first.visible = false; this.group.add(this.first);
  }

  /** A stadium's pitch from far off, where the ground is only the photo and the photo has covers and lamps on it. Close to, the ground
   *  itself is painted (terraindetail.js, whose colours these are). ground(x, z) -> height */
  lay(p, ground) {
    const W = 1024, H = 640, c = Object.assign(document.createElement('canvas'), { width: W, height: H }), g = c.getContext('2d', { alpha: false });
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.setTransform(W / p.l, 0, 0, H / p.w, W / 2, H / 2);
    paintPitches(g, [{ ...p, x: 0, z: 0, c: 1, s: 0 }], p.l / W);
    const t = new THREE.CanvasTexture(c); t.anisotropy = 8;
    const m = lawn(t);
    const X = 40, Y = 26, pos = [], uv = [], ix = [];
    for (let j = 0; j <= Y; j++) for (let i = 0; i <= X; i++) {
      const a = (i / X - 0.5) * p.l, b = (j / Y - 0.5) * p.w, x = p.x + p.c * a - p.s * b, z = p.z + p.s * a + p.c * b;
      pos.push(x, ground(x, z) + 0.04, z); uv.push(i / X, 1 - j / Y);
      if (i < X && j < Y) { const n = j * (X + 1) + i; ix.push(n, n + X + 1, n + 1, n + 1, n + X + 1, n + X + 2); }
    }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(ix); geo.computeVertexNormals();
    const o = new THREE.Mesh(geo, m); o.receiveShadow = true; this.group.add(o); this.lawns.push(o);
  }

  clear() { for (const o of this.lawns) { o.removeFromParent(); o.geometry.dispose(); o.material.map.dispose(); o.material.dispose(); } this.lawns = []; }

  /** list: goals (pitches.js goals()) with y, the height of the ground there */
  put(list) {
    const P = [[], []], N = [[], []], uv = [], ix = [[], []], a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3();
    for (const o of list) {
      const { bars, net } = frame(o);
      for (const [x0, y0, z0, x1, y1, z1, r] of bars) {
        a.set(x0, y0 + o.y, z0); b.set(x1, y1 + o.y, z1); d.subVectors(b, a).normalize(); u.set(Math.abs(d.y) > 0.9 ? 1 : 0, Math.abs(d.y) > 0.9 ? 0 : 1, 0).cross(d).normalize(); v.crossVectors(d, u);
        const n = P[0].length / 3;
        for (const end of [a, b]) for (const [c, s] of HEX) { const nx = u.x * c + v.x * s, ny = u.y * c + v.y * s, nz = u.z * c + v.z * s; P[0].push(end.x + nx * r, end.y + ny * r, end.z + nz * r); N[0].push(nx, ny, nz); }
        for (let k = 0; k < 6; k++) { const m = (k + 1) % 6; ix[0].push(n + k, n + m, n + 6 + m, n + k, n + 6 + m, n + 6 + k); }
      }
      for (const q of net) {
        const n = P[1].length / 3, [A, B, , D] = q, e1 = B.map((w, k) => w - A[k]), e2 = D.map((w, k) => w - A[k]), l1 = Math.hypot(...e1), up = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(...up) || 1;
        const f1 = e1.map((w) => w / l1), f2 = [up[1] * f1[2] - up[2] * f1[1], up[2] * f1[0] - up[0] * f1[2], up[0] * f1[1] - up[1] * f1[0]].map((w) => w / l);
        for (const c of q) { const r = c.map((w, k) => w - A[k]); P[1].push(c[0], c[1] + o.y, c[2]); N[1].push(...up.map((w) => w / l)); uv.push(r[0] * f1[0] + r[1] * f1[1] + r[2] * f1[2], r[0] * f2[0] + r[1] * f2[1] + r[2] * f2[2]); }
        ix[1].push(n, n + 1, n + 2, n, n + 2, n + 3);
      }
    }
    [this.tubes, this.nets].forEach((o, k) => {
      o.geometry.dispose(); const g = (o.geometry = new THREE.BufferGeometry());
      g.setAttribute('position', new THREE.Float32BufferAttribute(P[k], 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(N[k], 3)); if (k) g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix[k]);
      o.visible = P[k].length > 0; if (o.visible) g.computeBoundingSphere();
    });
  }

  dispose() { this.clear(); this.first.geometry.dispose(); this.first.material.map.dispose(); this.first.material.dispose(); this.tubes.geometry.dispose(); this.nets.geometry.dispose(); this.white.dispose(); this.string.dispose(); }
}

/** What there is to hit of them. drop: how far the squares' heights lie under the simulator's */
export function hits(list, drop) {
  const out = [];
  for (const o of list) { const b = goalBoxes(frame(o)); for (let q = 0; q < b.length; q += 6) out.push(b[q], b[q + 1] + o.y - drop, b[q + 2], b[q + 3], b[q + 4] + o.y - drop, b[q + 5]); }
  return out;
}
