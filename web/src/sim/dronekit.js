// What the quads are put together with (dronemodel.js). However many screws one has, all of it that isn't see-through is a
// single mesh: colour, roughness, metal and glow sit on the points, carbon weave is worked out in the shader, and the dirt and
// shade between the parts is baked in once.
import * as THREE from 'three';
import { mergeVertices, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const PI = Math.PI;

// c: colour, r: roughness, m: metal, g: glow, w: carbon weave
export const PAINT = {
  carbon: { c: 0x1d1f23, r: 0.42, m: 0.1, w: 1 },
  alloy: { c: 0x8a9099, r: 0.34, m: 1 },
  bell: { c: 0x343941, r: 0.3, m: 1 },
  steel: { c: 0xc4c9cf, r: 0.24, m: 1 },
  gunmetal: { c: 0x5b6068, r: 0.36, m: 1 },
  copper: { c: 0xc4682c, r: 0.34, m: 1 },
  gold: { c: 0xd9a441, r: 0.3, m: 1 },
  black: { c: 0x121316, r: 0.55, m: 0 },
  rubber: { c: 0x17181a, r: 0.92, m: 0 },
  hole: { c: 0x030303, r: 1, m: 0 },
  board: { c: 0x101418, r: 0.45, m: 0.05 },
  chip: { c: 0x0b0c0e, r: 0.38, m: 0 },
  lens: { c: 0x120a26, r: 0.03, m: 0.55 },
  red: { c: 0xb01717, r: 0.45, m: 0 },
  wire: { c: 0x0e0e10, r: 0.48, m: 0 },
  xt: { c: 0xe0a800, r: 0.42, m: 0 },
  white: { c: 0xdfe2e5, r: 0.5, m: 0 },
  wrap: { c: 0x17191e, r: 0.3, m: 0 },
  strap: { c: 0x16171b, r: 0.95, m: 0 },
  duct: { c: 0x17191d, r: 0.5, m: 0 },
  ledR: { c: 0xff1450, r: 0.4, m: 0, g: 0.9 },
  ledG: { c: 0x16d840, r: 0.4, m: 0, g: 0.7 },
  face: { c: 0x26292e, r: 0.6, m: 0.1 },
};

// ---------- shapes

export const cyl = (r, h, n = 16, r2 = r) => new THREE.CylinderGeometry(r2, r, h, n);
export const box = (x, y, z) => new THREE.BoxGeometry(x, y, z);
// The same screw forty times over is worked out once: never change what these two hand back
const made = new Map();
const once = (key, make) => { if (!made.has(key)) made.set(key, make()); return made.get(key); };
export const rbox = (x, y, z, r = Math.min(x, y, z) * 0.2, n = 1) => once(`b${[x, y, z, r, n]}`, () => mergeVertices(new RoundedBoxGeometry(x, y, z, n, r)));
export const tube = (pts, r, n = 6, steps = 16) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), steps, r, n);
// turned on a lathe: [radius, height] from the bottom up. Corners sharper than ~35 degrees stay crisp
export const turned = (profile, n = 24, from = 0, sweep = PI * 2) => once(`t${[profile.flat(), n, from, sweep]}`, () => crisp(new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), n, from, sweep)));
// (toCreasedNormals takes points closer than 1 cm for the same one: hence the detour through a bigger size)
export const crisp = (g, a = 0.6) => { g.deleteAttribute('uv'); return mergeVertices(toCreasedNormals(g.scale(1000, 1000, 1000), a), 1e-3).scale(0.001, 0.001, 0.001); };

export const rounded = (w, l, r, n = 4) => {
  const out = [];
  for (const [cx, cy, a] of [[w / 2 - r, l / 2 - r, 0], [-w / 2 + r, l / 2 - r, PI / 2], [-w / 2 + r, -l / 2 + r, PI], [w / 2 - r, -l / 2 + r, PI * 1.5]]) {
    for (let i = 0; i <= n; i++) out.push([cx + r * Math.cos(a + (i / n) * PI / 2), cy + r * Math.sin(a + (i / n) * PI / 2)]);
  }
  return out;
};

function shape(points, holes = []) {
  const s = new THREE.Shape(points.map(([x, f]) => new THREE.Vector2(x, f)));
  for (const h of holes) {
    if (h.length === 3 && typeof h[0] === 'number') { const p = new THREE.Path(); p.absarc(h[0], h[1], h[2], 0, PI * 2, true); s.holes.push(p); } else s.holes.push(new THREE.Path(h.map(([x, f]) => new THREE.Vector2(x, f))));
  }
  return s;
}

// A cut plate drawn in (x, forward), lying flat with its underside at y = 0, its edges broken as a frame's are
export function plate(points, t, holes = [], bevel = 0.00045, curve = 10) {
  const g = new THREE.ExtrudeGeometry(shape(points, holes), { depth: t - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelOffset: -bevel, bevelSegments: 1, curveSegments: curve });
  g.rotateX(-PI / 2).translate(0, bevel, 0);
  return crisp(g, 0.5);
}

// A block with this outline in (x, y), l long, rounded at the ends: packs, cameras
export function loaf(points, l, bevel, segments = 3) {
  const g = new THREE.ExtrudeGeometry(shape(points), { depth: l - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelOffset: -bevel, bevelSegments: segments });
  return crisp(g.translate(0, 0, -l / 2 + bevel), 0.7);
}

// A band of width `wide` round an outline in (x, y)
export function hoop(points, t, wide) {
  const pos = [], idx = [], n = points.length;
  points.forEach(([x, y], i) => {
    const [ax, ay] = points[(i + n - 1) % n], [bx, by] = points[(i + 1) % n], l = Math.hypot(bx - ax, by - ay) || 1, nx = (by - ay) / l, ny = -(bx - ax) / l;
    for (const [d, z] of [[t, -wide / 2], [t, wide / 2], [0, wide / 2], [0, -wide / 2]]) pos.push(x + nx * d, y + ny * d, z);
  });
  for (let i = 0; i < n; i++) for (let j = 0; j < 3; j++) { const a = i * 4 + j, b = ((i + 1) % n) * 4 + j; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
  return crisp(g.toNonIndexed(), 0.6);
}

// ---------- putting it together

const M = new THREE.Matrix4(), N3 = new THREE.Matrix3(), Q = new THREE.Quaternion(), E = new THREE.Euler(), P = new THREE.Vector3(), S = new THREE.Vector3(), V = new THREE.Vector3(), C = new THREE.Color();

class Part {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.rmg = []; this.uv = []; this.idx = []; }
}

export class Kit {
  constructor(paint = {}) { this.paint = { ...PAINT, ...paint }; this.solid = new Part(); this.print = new Part(); this.clear = new Part(); }

  // what: a name from the paint list; `clear` for see-through plastic; [u0, v0, u1, v1] to put a piece of the printed sheet on it
  add(what, geo, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1) {
    const sheet = Array.isArray(what), paint = sheet ? { c: 0xffffff, r: what[4] ?? 0.4, m: 0 } : this.paint[what], to = sheet ? this.print : paint.see ? this.clear : this.solid;
    M.compose(P.set(x, y, z), Q.setFromEuler(E.set(rx, ry, rz)), Array.isArray(s) ? S.set(...s) : S.set(s, s, s));
    N3.getNormalMatrix(M);
    C.set(paint.c);
    const p = geo.attributes.position, n = geo.attributes.normal, u = geo.attributes.uv, k = to.pos.length / 3;
    for (let i = 0; i < p.count; i++) {
      V.fromBufferAttribute(p, i).applyMatrix4(M); to.pos.push(V.x, V.y, V.z);
      V.fromBufferAttribute(n, i).applyMatrix3(N3).normalize(); to.nor.push(V.x, V.y, V.z);
      to.col.push(C.r, C.g, C.b); to.rmg.push(paint.r, paint.m, paint.w ? -1 : paint.g || 0);
      if (sheet) to.uv.push(what[0] + (what[2] - what[0]) * u.getX(i), what[1] + (what[3] - what[1]) * u.getY(i));
    }
    const flip = M.determinant() < 0;
    if (geo.index) { const a = geo.index.array; for (let i = 0; i < a.length; i += 3) to.idx.push(k + a[i], k + a[i + (flip ? 2 : 1)], k + a[i + (flip ? 1 : 2)]); } else for (let i = 0; i < p.count; i += 3) to.idx.push(k + i, k + i + (flip ? 2 : 1), k + i + (flip ? 1 : 2));
    return this;
  }

  // -> { solid, print, clear }: a shape for each sort of material there is any of. cell: grid for the shade between parts, 0 for none
  parts(cell = 0) {
    made.clear();
    if (cell) shade([this.solid, this.print], cell);
    const out = {};
    for (const kind of ['solid', 'print', 'clear']) {
      const part = this[kind];
      if (!part.idx.length) continue;
      const g = new THREE.BufferGeometry(), set = (n, a, w) => g.setAttribute(n, new THREE.Float32BufferAttribute(a, w));
      set('position', part.pos, 3); set('normal', part.nor, 3); set('color', part.col, 3);
      if (part.uv.length) set('uv', part.uv, 2); else set('rmg', part.rmg, 3);
      g.setIndex(part.idx);
      out[kind] = g;
    }
    return out;
  }
}

// ---------- shade between parts

const LOOK = [];
for (let i = 0; i < 18; i++) { const y = 1 - (i + 0.5) / 9, r = Math.sqrt(1 - y * y), a = i * 2.39996; LOOK.push([Math.cos(a) * r, y, Math.sin(a) * r]); }

// Fills a grid with the parts, looks out from every point in 18 directions and darkens it by how much is in the way
export function shade(parts, cell) {
  const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (const { pos } of parts) for (let i = 0; i < pos.length; i++) { const v = pos[i], a = i % 3; if (v < lo[a]) lo[a] = v; if (v > hi[a]) hi[a] = v; }
  const pad = 2, nx = Math.ceil((hi[0] - lo[0]) / cell) + pad * 2, ny = Math.ceil((hi[1] - lo[1]) / cell) + pad * 2, nz = Math.ceil((hi[2] - lo[2]) / cell) + pad * 2;
  if (!(nx * ny * nz > 0 && nx * ny * nz < 6e6)) return 0;
  const full = new Uint8Array(nx * ny * nz), at = (x, y, z) => { const i = Math.floor((x - lo[0]) / cell) + pad, j = Math.floor((y - lo[1]) / cell) + pad, k = Math.floor((z - lo[2]) / cell) + pad; return i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? -1 : (k * ny + j) * nx + i; };
  for (const { pos, idx } of parts) {
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
      const e = (p, q) => Math.hypot(pos[p] - pos[q], pos[p + 1] - pos[q + 1], pos[p + 2] - pos[q + 2]);
      const n = Math.min(80, Math.ceil(Math.max(e(a, b), e(b, c), e(a, c)) / cell * 1.3) || 1);
      for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
        const u = i / n, v = j / n, w = 1 - u - v, k = at(pos[a] * w + pos[b] * u + pos[c] * v, pos[a + 1] * w + pos[b + 1] * u + pos[c + 1] * v, pos[a + 2] * w + pos[b + 2] * u + pos[c + 2] * v);
        if (k >= 0) full[k] = 1;
      }
    }
  }
  let dark = 0;
  for (const { pos, nor, col } of parts) {
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i] + nor[i] * cell * 1.6, y = pos[i + 1] + nor[i + 1] * cell * 1.6, z = pos[i + 2] + nor[i + 2] * cell * 1.6;
      let sum = 0, all = 0;
      for (const [dx, dy, dz] of LOOK) {
        const f = dx * nor[i] + dy * nor[i + 1] + dz * nor[i + 2];
        if (f < 0.15) continue;
        const w = f * (dy > -0.2 ? 1 : 0.5);         // most of the light comes from above
        all += w;
        for (const d of [0.4, 1.7, 3.2, 5.5, 9]) { const k = at(x + dx * d * cell, y + dy * d * cell, z + dz * d * cell); if (k >= 0 && full[k]) { sum += w * (1 - d * 0.06); break; } }
      }
      const s = 1 - 0.8 * Math.pow(all ? sum / all : 0, 1.15);
      col[i] *= s; col[i + 1] *= s; col[i + 2] *= s; if (s < 0.6) dark++;
    }
  }
  return dark;
}

// ---------- materials

// 2x2 twill of 1.6 mm tows. The two directions catch the light at different angles, which is what makes carbon look like carbon
const WEAVE = /* glsl */`
  if (vRmg.z < -0.5) {
    vec3 an = abs(vBodyN);
    vec2 q = an.y > 0.6 ? vBody.xz : an.x > an.z ? vBody.zy : vBody.xy;
    q = mat2(0.7071, -0.7071, 0.7071, 0.7071) * q / 0.0016;
    float soft = 1.0 - smoothstep(0.25, 0.8, max(fwidth(q.x), fwidth(q.y)));
    vec2 c = floor(q), f = fract(q) - 0.5;
    float over = step(mod(c.x + c.y, 4.0), 1.5);
    if (an.y > 0.6) {
      vec3 along = over > 0.5 ? vec3(0.7071, 0.0, 0.7071) : vec3(-0.7071, 0.0, 0.7071);
      float bow = over > 0.5 ? f.x : f.y, dip = over > 0.5 ? f.y : f.x;
      vec3 across = vec3(-along.z, 0.0, along.x);
      normal = normalize(normal + uTurn * (across * bow * 0.42 + along * dip * 0.16) * soft);
      diffuseColor.rgb *= mix(1.0, (over > 0.5 ? 1.35 : 0.72) * (1.0 - 0.45 * pow(abs(bow) * 2.0, 6.0)), soft);
    } else diffuseColor.rgb *= mix(0.8, 0.55 + 0.6 * step(0.5, fract(vBody.y / 0.0005)), 1.0 - smoothstep(0.25, 0.8, fwidth(vBody.y) / 0.0005));
  }
`;

function painted(m, { rim = 0 } = {}) {
  m.onBeforeCompile = (s) => {
    s.vertexShader = `attribute vec3 rmg; varying vec3 vRmg, vBody, vBodyN;\n${s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vRmg = rmg; vBody = position; vBodyN = normal;')}`;
    s.fragmentShader = `varying vec3 vRmg, vBody, vBodyN; uniform mat3 normalMatrix;\n#define uTurn normalMatrix\n${s.fragmentShader
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vRmg.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vRmg.y;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${rim ? `diffuseColor.a = mix(${rim.toFixed(2)}, 0.92, pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 1.6));` : WEAVE}`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += vColor * max(vRmg.z, 0.0);')}`;
  };
  m.customProgramCacheKey = () => `quad${rim}`;
  return m;
}

export function materials(envMap, sheet, { clear = 0.3 } = {}) {
  const base = { envMap, envMapIntensity: 0.95, vertexColors: true };
  return {
    solid: painted(new THREE.MeshStandardMaterial(base)),
    print: new THREE.MeshStandardMaterial({ ...base, map: sheet, roughness: 0.42, metalness: 0.05 }),
    clear: painted(new THREE.MeshStandardMaterial({ ...base, transparent: true, depthWrite: false, side: THREE.DoubleSide }), { rim: clear }),
  };
}

// ---------- the printed sheet: labels and circuit boards, 1024 x 512, laid out in SHEET

export const SHEET = {          // u0, v0, u1, v1, roughness
  side: [0, 0.57, 0.275, 1, 0.3], long: [0, 0.77, 0.5, 0.98, 0.3], top: [0, 0.2, 0.5, 0.56, 0.3], strap: [0, 0, 0.5, 0.19, 0.95],
  fc: [0.5, 0.5, 0.75, 1, 0.45], esc: [0.75, 0.5, 1, 1, 0.45], vtx: [0.5, 0, 0.75, 0.5, 0.5], back: [0.75, 0, 1, 0.5, 0.2],
};

let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function board(g, x0, y0, s, title, big) {
  g.save(); g.translate(x0, y0); g.scale(s / 256, s / 256);
  g.fillStyle = '#0d1512'; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(70,110,90,.35)'; g.lineWidth = 1.6;
  for (let i = 0; i < 46; i++) { let x = rnd() * 256, y = rnd() * 256; g.beginPath(); g.moveTo(x, y); for (let k = 0; k < 3; k++) { if (rnd() > 0.5) x += (rnd() - 0.5) * 90; else y += (rnd() - 0.5) * 90; g.lineTo(x, y); } g.stroke(); }
  const pad = (x, y, w, h) => { g.fillStyle = '#c99b3f'; g.fillRect(x, y, w, h); g.fillStyle = 'rgba(255,240,190,.5)'; g.fillRect(x, y, w, h * 0.35); };
  for (let i = 0; i < 9; i++) { pad(40 + i * 20, 4, 13, 14); pad(40 + i * 20, 238, 13, 14); if (i > 1 && i < 7) { pad(4, 20 + i * 24, 14, 14); pad(238, 20 + i * 24, 14, 14); } }
  for (const [x, y] of [[22, 22], [234, 22], [22, 234], [234, 234]]) { g.fillStyle = '#c99b3f'; g.beginPath(); g.arc(x, y, 15, 0, 7); g.fill(); g.fillStyle = '#050505'; g.beginPath(); g.arc(x, y, 9, 0, 7); g.fill(); }
  const chip = (x, y, w, h, t) => { g.fillStyle = '#b9bfc5'; for (let i = 3; i < w - 3; i += 6) { g.fillRect(x + i, y - 3, 3, h + 6); } for (let i = 3; i < h - 3; i += 6) g.fillRect(x - 3, y + i, w + 6, 3); g.fillStyle = '#0a0b0c'; g.fillRect(x, y, w, h); g.fillStyle = 'rgba(255,255,255,.5)'; g.font = '600 10px system-ui, sans-serif'; if (t) g.fillText(t, x + 6, y + h / 2 + 3); g.beginPath(); g.arc(x + 7, y + 7, 2, 0, 7); g.fill(); };
  if (big) { for (let i = 0; i < 4; i++) { chip(38 + (i % 2) * 118, 46 + (i >> 1) * 112, 26, 34); chip(74 + (i % 2) * 118 - (i % 2) * 74, 46 + (i >> 1) * 112, 26, 34); } } else { chip(92, 92, 66, 66, 'F7'); chip(176, 60, 30, 30); chip(48, 150, 26, 40); chip(178, 150, 34, 22); }
  for (let i = 0; i < 60; i++) { const x = 40 + rnd() * 176, y = 34 + rnd() * 186; g.fillStyle = rnd() > 0.5 ? '#8c7355' : '#15171a'; g.fillRect(x, y, 6, 3); g.fillStyle = '#d5d8da'; g.fillRect(x - 1, y, 2, 3); g.fillRect(x + 5, y, 2, 3); }
  g.fillStyle = 'rgba(235,240,240,.8)'; g.font = '700 12px system-ui, sans-serif'; g.fillText(title, 96, 214);
  g.restore();
}

// pack: { cap, cells, colour, accent, name }
export function sheet(pack) {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 512;
  const g = c.getContext('2d'), font = (w, s) => `${w} ${s}px "Bricolage Grotesque", system-ui, sans-serif`;
  seed = 7;
  // down the side of the pack: `side` is the left 280 px (between the straps), `long` the top strip
  g.fillStyle = pack.colour; g.fillRect(0, 0, 512, 220);
  g.fillStyle = pack.accent; g.fillRect(0, 140, 512, 80);
  g.fillStyle = 'rgba(0,0,0,.25)'; for (let i = 0; i < 7; i++) { g.beginPath(); g.moveTo(196 + i * 22, 140); g.lineTo(206 + i * 22, 140); g.lineTo(166 + i * 22, 220); g.lineTo(156 + i * 22, 220); g.fill(); }
  g.fillStyle = pack.ink || '#fff'; g.font = font(800, 96); g.fillText(pack.cap, 14, 88); g.font = font(700, 26); g.fillText(pack.cells, 18, 124); g.font = font(800, 54); g.fillText('SPOTTER', 292, 80);
  g.fillStyle = '#0c0d10'; g.font = font(800, 40); g.fillText('SPOTTER', 14, 194);
  // on top of it
  g.fillStyle = pack.colour; g.fillRect(0, 226, 512, 184); g.fillStyle = pack.accent; g.fillRect(0, 226, 512, 20); g.fillRect(0, 390, 512, 20);
  g.fillStyle = pack.ink || '#fff'; g.font = font(800, 76); g.fillText(pack.cap, 170, 346); g.font = font(600, 20); g.fillText(pack.cells, 172, 374);
  // woven strap
  g.fillStyle = '#17181c'; g.fillRect(0, 415, 512, 97);
  for (let x = 0; x < 512; x += 5) for (let y = 415; y < 512; y += 5) { g.fillStyle = (x / 5 + (y - 415) / 5) % 2 ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.35)'; g.fillRect(x, y, 4, 4); }
  g.fillStyle = pack.accent; g.globalAlpha = 0.85; g.fillRect(0, 458, 512, 10); g.globalAlpha = 1;
  board(g, 512, 0, 256, 'FLIGHT CTRL', false);
  board(g, 768, 0, 256, '4IN1 60A', true);
  // video transmitter: a finned heat sink with a label
  g.fillStyle = '#23272c'; g.fillRect(512, 256, 256, 256); for (let i = 0; i < 16; i++) { g.fillStyle = i % 2 ? '#3d434a' : '#14171a'; g.fillRect(512, 256 + i * 16, 256, 16); }
  g.fillStyle = '#e9edf0'; g.fillRect(556, 340, 168, 84); g.fillStyle = '#111'; g.font = font(800, 34); g.fillText('5.8G', 572, 382); g.font = font(700, 20); g.fillText('VTX 1.6W', 572, 410);
  // the action camera's screen
  g.fillStyle = '#050608'; g.fillRect(768, 256, 256, 256); const s = g.createLinearGradient(0, 290, 0, 470); s.addColorStop(0, '#5d86a8'); s.addColorStop(0.55, '#a9bcc0'); s.addColorStop(0.56, '#4b5d35'); s.addColorStop(1, '#2c3a20'); g.fillStyle = s; g.fillRect(786, 290, 220, 178);
  g.fillStyle = '#fff'; g.font = font(700, 20); g.fillText('4K 60', 796, 316); g.fillStyle = '#ff3b30'; g.beginPath(); g.arc(990, 309, 6, 0, 7); g.fill(); g.fillStyle = '#fff'; g.fillText('00:00', 868, 458);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
