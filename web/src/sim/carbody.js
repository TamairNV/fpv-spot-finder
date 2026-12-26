// Cars as you see them from a few metres: a hatchback, an estate, a 4x4 and a van, all from one recipe. Nothing downloaded, no
// real make. One metre long, wide and high like the plain one in cars.js, nose along +x, so the same matrices fit both.
// aKind: 1 = the car's own colour, 2 = glass, 3 = lamps and rims, 0 = rubber and plastic, 4 = a train's window, lit at night.
import * as THREE from 'three';
import { uNight } from '../scenemesh.js';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

const PLASTIC = [0.022, 0.023, 0.025, 0], TYRE = [0.014, 0.014, 0.015, 0], PAINT = [1, 1, 1, 1], GLASS = [0.012, 0.016, 0.02, 2], RIM = [0.42, 0.43, 0.45, 3], LAMP = [0.85, 0.87, 0.88, 3], TAIL = [0.42, 0.012, 0.015, 3], GAP = [0.16, 0.16, 0.17, 1.3];          // the gaps round doors: the car's own colour, in shade
const mix = (a, b, t) => a + (b - a) * t, step = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// l, w, h: metres. belt: where the windows start; nose: height of the bonnet's front edge; glass: [x at the belt, x at the roof] of the
// windscreen and of the rear window, from the middle; side: panes along the side as shares of its length
export const BODIES = {
  hatch: { l: 4.2, w: 1.78, h: 1.48, belt: 0.93, nose: 0.7, axle: [1.3, -1.27], wheel: 0.315, front: [0.98, 0.24], back: [-2.0, -1.62], side: [[0.05, 0.45], [0.49, 0.8]] },
  estate: { l: 4.65, w: 1.82, h: 1.47, belt: 0.93, nose: 0.69, axle: [1.45, -1.36], wheel: 0.325, front: [0.98, 0.2], back: [-2.24, -1.86], side: [[0.05, 0.36], [0.39, 0.66], [0.69, 0.93]] },
  suv: { l: 4.5, w: 1.88, h: 1.68, belt: 1.08, nose: 0.86, axle: [1.36, -1.33], wheel: 0.37, front: [0.96, 0.32], back: [-2.14, -1.78], side: [[0.05, 0.42], [0.45, 0.75], [0.78, 0.92]], trim: true },
  van: { l: 5.2, w: 1.98, h: 2.05, belt: 1.15, nose: 1.0, axle: [1.74, -1.5], wheel: 0.36, front: [1.78, 1.14], back: [-2.57, -2.5], side: [[0.035, 0.24]], blind: true },
};
export const KINDS = Object.keys(BODIES);

/** Which of KINDS stands in a space this long and high; dice: 0..1, the same for the same car every time */
export function kindFor(l, h, dice) {
  if (l > 4.8) return h > 1.9 ? 3 : 2;
  return h > 1.6 ? 2 : dice < 0.55 ? 0 : dice < 0.82 ? 1 : 2;
}

function shell(b) {
  const half = b.l / 2, W = b.w / 2, R = b.wheel, arch = R + 0.055, tris = [];
  let turned = true;          // the slices below run clockwise
  const tri = (p, q, r, c) => tris.push(turned ? [p, r, q, c] : [p, q, r, c]), quad = (p, q, r, s, c) => { tri(p, q, r, c); tri(p, r, s, c); };
  const box = (x, y, z, dx, dy, dz, c, yaw = 0) => {
    const a = Math.cos(yaw), d = Math.sin(yaw), P = [-1, 1].flatMap((i) => [-1, 1].flatMap((j) => [-1, 1].map((k) => { const u = i * dx / 2, v = k * dz / 2; return [x + u * a + v * d, y + j * dy / 2, z - u * d + v * a]; })));
    for (const [p, q, r, s] of [[4, 6, 7, 5], [0, 1, 3, 2], [2, 3, 7, 6], [0, 4, 5, 1], [1, 5, 7, 3], [0, 2, 6, 4]]) quad(P[p], P[q], P[r], P[s], c);
  };
  // the body below the windows: slices across, from nose to tail
  const xs = new Set([half, half - 0.05, half - 0.16, half - 0.34, b.front[0] + 0.02, (b.front[0] + half) / 2, 0, -half + 0.3, -half + 0.12, -half + 0.03, -half]);
  for (const a of b.axle) for (let k = 0; k <= 6; k++) xs.add(+(a + Math.cos((k / 6) * Math.PI) * arch).toFixed(4));
  const sorted = [...xs].filter((x) => Math.abs(x) <= half).sort((p, q) => q - p);
  const low = (x) => Math.max(0.2, ...b.axle.map((a) => (Math.abs(x - a) < arch ? R + Math.sqrt(Math.max(0, arch * arch - (x - a) ** 2)) : 0)));
  const top = (x) => (x > b.front[0] ? mix(b.nose, b.belt - 0.02, 1 - ((x - b.front[0]) / (half - b.front[0])) ** 1.7) : b.belt) - 0.16 * step(half - 0.16, half, x) - 0.1 * step(half - 0.14, half, -x);
  const wide = (x) => W * (1 - 0.17 * step(half - 0.5, half + 0.05, x) ** 1.5 - 0.1 * step(half - 0.4, half + 0.05, -x) ** 1.5) - 0.012;
  const slice = (x) => {
    const w = wide(x), t = top(x), y = low(x), ends = Math.max(step(half - 0.1, half, x), step(half - 0.1, half, -x)), floor = y + 0.12 * ends;
    const flank = [[0.86, floor], [0.965, Math.min(t - 0.12, floor + 0.05)], [1, mix(Math.max(y + 0.05, 0.42), t, 0.35)], [0.985, t - 0.13], [0.93, t - 0.03], [0.8, t + 0.012], [0.4, t + 0.03]];
    return [[0, floor], ...flank.map(([k, v]) => [k * w, v]), [0, t + 0.035]].map(([z, v]) => [x, v, z]);
  };
  const S = sorted.map(slice), other = ([x, y, z]) => [x, y, -z];
  // unpainted plastic: the sill, a 4x4's trim all round, a van's bumpers
  const bare = (k, x) => k < 2 || (k === 2 && (b.trim || (b.blind && Math.abs(x) > half - 0.36)));
  for (let i = 0; i + 1 < S.length; i++) for (let k = 0; k + 1 < S[i].length; k++) {
    const c = bare(k, (S[i][0][0] + S[i + 1][0][0]) / 2) ? PLASTIC : PAINT, [p, q, r, s] = [S[i][k], S[i][k + 1], S[i + 1][k + 1], S[i + 1][k]];
    quad(p, s, r, q, c); quad(other(p), other(q), other(r), other(s), c);
  }
  for (const [s, front] of [[S[0], true], [S.at(-1), false]]) for (let k = 0; k + 1 < s.length; k++) {
    const mid = [s[0][0], (s[0][1] + s.at(-1)[1]) / 2, 0], c = bare(k, s[0][0]) ? PLASTIC : PAINT;
    if (front) { tri(mid, s[k], s[k + 1], c); tri(mid, other(s[k + 1]), other(s[k]), c); } else { tri(mid, s[k + 1], s[k], c); tri(mid, other(s[k]), other(s[k + 1]), c); }
  }
  // windows and roof: a rounded box that leans in, going up
  const ring = (t, inset, y) => {          // the points round it at one height, and what lies between one and the next
    const fx = mix(b.front[0], b.front[1], t), bx = mix(b.back[0], b.back[1], t), w = (b.blind ? W * mix(0.95, 0.9, t) : W * mix(0.9, 0.7, Math.max(0, t) ** 1.2)) - inset, r = 0.16, p = [], kind = [];
    const x0 = fx - inset, x1 = bx + inset, bow = 0.13 * (1 - 0.4 * t), add = (x, z, k) => { p.push([x, y, z]); kind.push(k); };
    for (const z of [-0.74, 0, 0.74]) add(x0 + bow * (1 - z * z) - 0.02, z * (w - r) * 1.3, 1);          // across the windscreen
    kind[2] = 0;
    add(x0 - r * 0.35, w - r * 0.3, 0); add(x0 - r, w, 0);
    const from = x0 - r, len = from - (x1 + r * 0.8), rear = (v) => (b.blind ? b.front[0] - 1.02 : from - len * v);          // a van's door ends upright
    for (const [u, v] of b.side) { add(from - len * u, w, 1); add(rear(v), w, 0); }
    add(x1 + r * 0.8, w, 0); add(x1 + r * 0.25, w - r * 0.35, 0);
    for (const z of [0.72, -0.72]) add(x1 - 0.02, z * w, b.blind ? 0 : 1);
    kind[kind.length - 1] = 0;
    add(x1 + r * 0.25, -(w - r * 0.35), 0); add(x1 + r * 0.8, -w, 0);
    for (const [u, v] of [...b.side].reverse()) { add(rear(v), -w, 1); add(from - len * u, -w, 0); }
    add(from, -w, 0); add(x0 - r * 0.35, -(w - r * 0.3), 0);
    return { p, kind };
  };
  const H = b.h, rise = H - b.belt, bands = [ring(-0.06, 0, b.belt - 0.05), ring(0.05, 0, b.belt + 0.035), ring(0.86, 0, H - rise * 0.15), ring(0.96, 0.035, H - 0.035), ring(1, 0.16, H - 0.008)];
  bands.forEach((lo, q) => {
    const hi = bands[q + 1], n = lo.p.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      if (hi) quad(lo.p[i], lo.p[j], hi.p[j], hi.p[i], q === 1 && lo.kind[i] ? GLASS : PAINT);
      else tri(lo.p[i], lo.p[j], [(b.front[1] + b.back[1]) / 2, H, 0], PAINT);
    }
  });
  // wheels
  turned = false;
  for (const a of b.axle) for (const s of [-1, 1]) {
    const n = 12, o = s * (W - 0.015), inn = s * (W - 0.24), at = (k, r, z) => [a + Math.cos((k / n) * 6.2832) * r, R + Math.sin((k / n) * 6.2832) * r, z], face = (p, q, r, c) => (s > 0 ? tri(p, q, r, c) : tri(p, r, q, c));
    for (let k = 0; k < n; k++) {
      face(at(k, R, inn), at(k + 1, R, inn), at(k + 1, R, o), TYRE); face(at(k, R, inn), at(k + 1, R, o), at(k, R, o), TYRE);
      face(at(k, R, o), at(k + 1, R, o), at(k + 1, R * 0.7, o), TYRE); face(at(k, R, o), at(k + 1, R * 0.7, o), at(k, R * 0.7, o), TYRE);
      face([a, R, o - s * 0.02], at(k, R * 0.7, o - s * 0.004), at(k + 1, R * 0.7, o - s * 0.004), k % 3 === 2 ? PLASTIC : RIM);
    }
  }
  // what's fixed to it
  const y1 = top(half - 0.2) - 0.09, y2 = b.belt - 0.13;
  for (const s of [-1, 1]) {
    if (b.blind) { box(half - 0.17, y1 - 0.06, s * W * 0.735, 0.26, 0.27, 0.27, PLASTIC, s * 0.34); box(half - 0.155, y1 - 0.05, s * W * 0.74, 0.255, 0.2, 0.23, LAMP, s * 0.34); } else box(half - 0.2, y1 - 0.01, s * W * 0.7, 0.24, 0.09, 0.28, LAMP, s * 0.34);
    box(-half + (b.blind ? 0.05 : 0.1), y2, s * W * 0.83, 0.17, b.blind ? 0.36 : 0.2, 0.15, TAIL, -s * 0.2);
    box(b.front[0] - 0.2, b.belt + 0.07, s * (W + 0.045), 0.09, b.blind ? 0.22 : 0.13, 0.17, b.blind ? PLASTIC : PAINT, s * 0.15);
  }
  box(half - 0.015, 0.43, 0, 0.05, 0.13, W * 1.15, PLASTIC); box(half - 0.025, y1 - 0.01, 0, 0.05, 0.05, W * 0.8, PLASTIC);
  // doors: the gaps round them down the side, a handle each
  turned = true;
  const from = b.front[0] - 0.16, len = from - (b.back[0] + 0.128), doors = b.blind ? [from + 0.02, b.front[0] - 1.1, from - len * 0.62] : [from - len * 0.03, ...b.side.slice(1, 2).map(([u]) => from - len * (u - 0.02)), from - len * (b.side[1][1] + 0.01)];
  for (const x of doors) {
    const a = slice(x + 0.007), c = slice(x - 0.007), out = ([u, v, w]) => [u, v, w + 0.004];
    for (let k = 2; k < 5; k++) { const q = [a[k], a[k + 1], c[k + 1], c[k]].map(out); quad(q[0], q[3], q[2], q[1], GAP); quad(...q.map(other), GAP); }
  }
  turned = false;
  for (const s of [-1, 1]) {
    for (const x of doors.slice(1)) box(x + 0.17, b.belt - 0.15, s * (W - 0.02), 0.17, 0.028, 0.035, b.blind ? PLASTIC : GAP);
    if (b.blind) box(from - len * 0.66, b.belt + 0.16, s * W * 0.945, len * 0.6, 0.03, 0.03, GAP);          // the rail of the sliding door
  }
  if (b.blind) {
    box(half - 0.012, 0.72, 0, 0.05, 0.12, W * 1.02, PLASTIC); box(-half - 0.002, 0.78, 0, 0.012, 0.6, 0.016, GAP); box(b.back[0] + 0.024, (b.belt + b.h) / 2, 0, 0.06, b.h - b.belt - 0.28, 0.016, GAP);
  }
  box(half + 0.006, 0.42, 0, 0.03, 0.11, 0.52, [0.72, 0.73, 0.72, 0]); box(-half - 0.004, b.belt - 0.25, 0, 0.03, 0.11, 0.52, [0.75, 0.55, 0.04, 0]);
  return tris;
}

const made = new Map();
/** Some 1,300 triangles each. One of each for the page: after a dispose() it goes to the card again by itself */
export function bodyGeometry(name) {
  if (made.has(name)) return made.get(name);
  const b = BODIES[name], pos = [], col = [], kind = [];
  for (const [p, q, r, c] of shell(b)) for (const v of [p, q, r]) { pos.push(...v); col.push(c[0], c[1], c[2]); kind.push(c[3]); }
  let g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g = toCreasedNormals(g, 0.62);          // in metres, before it's squeezed into a cube
  const n = g.getAttribute('normal');
  for (let i = 0; i < n.count; i++) {
    const v = new THREE.Vector3(n.getX(i) * b.l, n.getY(i) * b.h, n.getZ(i) * b.w).normalize(); n.setXYZ(i, v.x, v.y, v.z);
  }
  g.getAttribute('position').applyMatrix4(new THREE.Matrix4().makeScale(1 / b.l, 1 / b.h, 1 / b.w));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setAttribute('aKind', new THREE.Float32BufferAttribute(kind, 1));
  g = mergeVertices(g, 1e-5); g.computeBoundingSphere();
  made.set(name, g);
  return g;
}

/** Paint that shines, glass that mirrors the sky; only the paint takes the instance's colour. env: see skyReflections() or null */
export function bodyMaterial(env) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.1, envMap: env, envMapIntensity: 0.62 });
  m.customProgramCacheKey = () => 'spotter-car';
  m.onBeforeCompile = (s) => {
    s.uniforms.uNight = uNight;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aKind; varying float vKind;')
      .replace('#include <color_vertex>', '#include <color_vertex>\nvKind = aKind; if (abs(aKind - 1.0) > 0.5) vColor.rgb = color.rgb;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vKind; uniform float uNight;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\nif (vKind > 3.5) totalEmissiveRadiance += vec3(1.0, 0.86, 0.62) * 0.55 * uNight;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vKind < 0.5 || (vKind > 1.2 && vKind < 1.5) ? 0.85 : vKind < 1.5 ? 0.3 : vKind < 2.5 || vKind > 3.5 ? 0.04 : 0.2;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vKind > 2.5 && vKind < 3.5 ? 0.35 : 0.0;')
      // the sky and the sun light it already: from the reflections only what shines
      .replace('#include <lights_fragment_maps>', '#include <lights_fragment_maps>\n#if defined(USE_ENVMAP) && defined(RE_IndirectSpecular)\niblIrradiance = vec3(0.0);\n#endif');
  };
  return m;
}

export const REACH = 90;
const MOST = 160;
/** The cars round you, drawn properly. The plain ones (one mesh per square) leave out what stands inside `uClose`. */
export class NearCars {
  constructor(mat, uClose, shade = null) {
    this.u = uClose; this.at = null; this.group = new THREE.Group();
    this.meshes = KINDS.map((k) => {
      const o = new THREE.InstancedMesh(bodyGeometry(k), mat, MOST);
      o.setColorAt(0, new THREE.Color(1, 1, 1)); o.count = 0; o.frustumCulled = false; o.castShadow = o.receiveShadow = true; this.group.add(o);
      return o;
    });
    // the ground is dark under a car whatever the sun does
    this.under = shade && new THREE.InstancedMesh(new THREE.PlaneGeometry(1.36, 1.85).rotateX(-Math.PI / 2).translate(0, 0.035, 0), shade, MOST);
    if (this.under) { this.under.count = 0; this.under.frustumCulled = false; this.under.renderOrder = 1; this.group.add(this.under); }
  }

  /** Time to look round again? (again(): in any case) */
  due(x, z, light) { return !this.at || this.at[2] !== light || Math.hypot(this.at[0] - x, this.at[1] - z) > 8; }
  again() { this.at = null; }

  /** lots: [plain mesh, x, y, z][], with where its square stands; the last: which way shadows fall, metres per metre of height */
  gather(lots, x, z, light, [sx, sz] = [0, 0]) {
    this.at = [x, z, light];
    const near = [], reach = light ? 35 : REACH, most = light ? 50 : MOST;
    for (const [o, ox, oy, oz] of lots) { const m = o.instanceMatrix.array; for (let i = 0; i < o.count; i++) { const k = i * 16; if (!m[k + 5]) continue; const d = Math.hypot(m[k + 12] + ox - x, m[k + 14] + oz - z); if (d < reach) near.push([d, o, i, ox, oy, oz]); } }
    near.sort((a, b) => a[0] - b[0]);
    // the plain ones stop at the same line: between two cars, never on one
    let cut = Math.min(near.length, most);
    if (near.length > most) while (cut > 0 && near[cut][0] - near[cut - 1][0] < 0.02) cut--;
    this.u.value.set(x, z, near.length <= most ? reach : cut ? (near[cut][0] + near[cut - 1][0]) / 2 : 0);
    let n = 0;
    const count = KINDS.map(() => 0), M = new THREE.Matrix4(), c = new THREE.Color();
    for (const [, o, i, ox, oy, oz] of near.slice(0, cut)) {
      o.getMatrixAt(i, M); const e = M.elements, kind = kindFor(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.abs(Math.sin(e[12] * 12.9898 + e[14] * 78.233) * 43758.5453) % 1), to = this.meshes[kind];
      e[12] += ox; e[13] += oy; e[14] += oz; to.setMatrixAt(count[kind], M);
      if (this.under) { e[12] += sx; e[14] += sz; this.under.setMatrixAt(n++, M); } o.getColorAt(i, c); to.setColorAt(count[kind]++, c);
    }
    this.meshes.forEach((o, k) => { o.count = count[k]; o.instanceMatrix.needsUpdate = o.instanceColor.needsUpdate = true; });
    if (this.under) { this.under.count = n; this.under.instanceMatrix.needsUpdate = true; }
  }

  dispose() { for (const o of [...this.meshes, this.under]) { o?.dispose(); o?.geometry.dispose(); } }
}

/** The plain cars' material (and their shadows') without the ones drawn above */
export function leaveOut(mat, uClose, key) {
  mat.customProgramCacheKey = () => key;
  mat.onBeforeCompile = (s) => {
    s.uniforms.uClose = uClose;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform vec3 uClose;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          if (distance((modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz, uClose.xy) < uClose.z) transformed = vec3(0.0);
        #endif`);
  };
  return mat;
}
