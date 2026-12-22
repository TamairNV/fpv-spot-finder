// The quads, built to scale in metres from the same numbers the physics uses. Body axes: +x right, +y up, -z forward.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const PI = Math.PI;

function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat); }
  return t;
}

// 2x2 twill, as on a carbon plate
const carbonTex = () => canvasTex(64, 64, (g) => {
  g.fillStyle = '#15171a'; g.fillRect(0, 0, 64, 64);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const over = (x + y) % 4 < 2, gr = over ? g.createLinearGradient(x * 8, 0, x * 8 + 8, 0) : g.createLinearGradient(0, y * 8, 0, y * 8 + 8);
    const a = over ? 58 : 34;
    gr.addColorStop(0, `rgb(${a - 14},${a - 12},${a - 8})`); gr.addColorStop(0.5, `rgb(${a + 12},${a + 14},${a + 19})`); gr.addColorStop(1, `rgb(${a - 14},${a - 12},${a - 8})`);
    g.fillStyle = gr; g.fillRect(x * 8, y * 8, 7.4, 7.4);
  }
}, 60);      // ExtrudeGeometry uv is in metres: about 2 mm per tow

const label = (w, h, bg, lines) => canvasTex(w, h, (g) => {
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  for (const [txt, x, y, size, col] of lines) { g.fillStyle = col; g.font = `800 ${size}px "Bricolage Grotesque", system-ui, sans-serif`; g.fillText(txt, x, y); }
});

function materials(envMap) {
  const std = (color, roughness, metalness, extra) => new THREE.MeshStandardMaterial({ color, roughness, metalness, envMap, envMapIntensity: 0.9, ...extra });
  return {
    carbon: std(0xffffff, 0.55, 0.15, { map: carbonTex() }),
    alloy: std(0x6a717b, 0.32, 0.85),
    bell: std(0x3b4048, 0.28, 0.9),
    trim: std(0xc6f432, 0.35, 0.55),
    pink: std(0xff5fa8, 0.4, 0.4),
    steel: std(0xc9ced4, 0.25, 1),
    copper: std(0xb8692e, 0.4, 0.8),
    black: std(0x101215, 0.62, 0.05),
    tpu: std(0xff7a2f, 0.75, 0),
    tpuLime: std(0xb7e02c, 0.7, 0),
    pcb: std(0x17324a, 0.5, 0.2),
    chip: std(0x0b0c0e, 0.35, 0.1),
    glass: std(0x0a1020, 0.05, 0.6),
    wireRed: std(0xc02020, 0.5, 0), wireBlack: std(0x0d0d0d, 0.5, 0),
    xt: std(0xe8b90a, 0.5, 0),
    wrap: std(0x1a1c21, 0.38, 0.1),
    strap: std(0x1b1d22, 0.95, 0),
    white: std(0xe9ecef, 0.5, 0.02),
    duct: std(0x1c1f24, 0.55, 0.05),
    frost: std(0xe2f7a8, 0.3, 0, { transparent: true, opacity: 0.9 }),
    prop: std(0xd2ff3c, 0.28, 0, { transparent: true, opacity: 0.86, side: THREE.DoubleSide }),
    propDark: std(0x2a2e36, 0.35, 0, { transparent: true, opacity: 0.93, side: THREE.DoubleSide }),
    led: new THREE.MeshBasicMaterial({ color: 0xff3b7f }),
    ledG: new THREE.MeshBasicMaterial({ color: 0x5dff7a }),
  };
}

// Collects parts by material, so a quad is ~15 draw calls however many screws it has
class Kit {
  constructor() { this.parts = new Map(); this.m = new THREE.Matrix4(); this.q = new THREE.Quaternion(); this.e = new THREE.Euler(); }

  add(mat, geo, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    const sc = Array.isArray(s) ? new THREE.Vector3(...s) : new THREE.Vector3(s, s, s);
    this.m.compose(new THREE.Vector3(x, y, z), this.q.setFromEuler(this.e.set(rx, ry, rz)), sc);
    g.applyMatrix4(this.m);
    if (!this.parts.has(mat)) this.parts.set(mat, []);
    this.parts.get(mat).push(g);
    return this;
  }

  build(mats, group = new THREE.Group()) {
    for (const [mat, geos] of this.parts) {
      const mesh = new THREE.Mesh(mergeGeometries(geos), mats[mat]);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      group.add(mesh);
      geos.forEach((g) => g.dispose());
    }
    return group;
  }
}

const cyl = (r, h, n = 20, r2 = r) => new THREE.CylinderGeometry(r2, r, h, n);
const box = (x, y, z) => new THREE.BoxGeometry(x, y, z);
const tube = (pts, r, n = 5) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))), 14, r, n);

// A flat plate drawn in (x, forward), lying in the xz plane with its underside at y = 0
function plate(points, t, holes = [], bevel = 0.0004) {
  const s = new THREE.Shape(points.map(([x, f]) => new THREE.Vector2(x, f)));
  for (const h of holes) {
    if (h.length === 3) { const p = new THREE.Path(); p.absarc(h[0], h[1], h[2], 0, PI * 2, true); s.holes.push(p); } else s.holes.push(new THREE.Path(h.map(([x, f]) => new THREE.Vector2(x, f))));
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, curveSegments: 14 });
  g.rotateX(-PI / 2);          // shape +y becomes -z: forward
  return g;
}

const rounded = (w, l, r, n = 5) => {
  const out = [];
  for (const [cx, cy, a] of [[w / 2 - r, l / 2 - r, 0], [-w / 2 + r, l / 2 - r, PI / 2], [-w / 2 + r, -l / 2 + r, PI], [w / 2 - r, -l / 2 + r, PI * 1.5]]) {
    for (let i = 0; i <= n; i++) out.push([cx + r * Math.cos(a + (i / n) * PI / 2), cy + r * Math.sin(a + (i / n) * PI / 2)]);
  }
  return out;
};

// One twisted, cambered blade along +x, trailing edge behind; `dir` mirrors it for props that spin the other way
function blade(R, hub, chord, dir) {
  const N = 12, M = 6, pos = [], uv = [], idx = [];
  for (let i = 0; i <= N; i++) {
    const u = i / N, r = hub * 0.6 + (R - hub * 0.6) * u;
    const c = chord * (0.62 + 1.1 * u - 1.05 * u * u) * (u > 0.9 ? Math.sqrt(Math.max(0.06, 1 - ((u - 0.9) / 0.1) ** 2)) : 1);
    const pitch = Math.atan2(R * 0.27, r) * 0.9, sweep = 0.12 * chord * Math.sin(u * PI);
    for (let j = 0; j <= M; j++) {
      const w = j / M - 0.42, camber = c * 0.09 * (1 - (2 * (j / M) - 1) ** 2);
      const zz = w * c + sweep, y = -zz * Math.sin(pitch) + camber * Math.cos(pitch), z = zz * Math.cos(pitch) + camber * Math.sin(pitch);
      pos.push(r, y, z * dir); uv.push(u, j / M);
    }
  }
  for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) {
    const a = i * (M + 1) + j, b = a + M + 1;
    idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function propGroup(spec, dir, mats, dark) {
  const R = spec.propR, hub = R * 0.1, k = new Kit(), g = new THREE.Group();
  const b = blade(R * 0.985, hub, R * 0.3, dir);
  for (let i = 0; i < spec.blades; i++) k.add(dark ? 'propDark' : 'prop', b, 0, 0, 0, 0, (i / spec.blades) * PI * 2, 0);
  k.add(dark ? 'propDark' : 'prop', cyl(hub, R * 0.1, 18), 0, 0, 0);
  k.add('steel', cyl(hub * 0.62, R * 0.07, 6), 0, R * 0.08, 0);
  b.dispose();
  return k.build(mats, g);
}

let blurTex = null;
// What spinning blades look like: a faint disc, denser towards the hub, with a ghost of the tips
function blurDisc(R, tint) {
  blurTex ||= canvasTex(256, 256, (g) => {
    const d = g.createRadialGradient(128, 128, 10, 128, 128, 126);
    d.addColorStop(0, 'rgba(255,255,255,.55)'); d.addColorStop(0.3, 'rgba(255,255,255,.3)'); d.addColorStop(0.86, 'rgba(255,255,255,.17)');
    d.addColorStop(0.95, 'rgba(255,255,255,.34)'); d.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = d; g.beginPath(); g.arc(128, 128, 126, 0, 7); g.fill();
    g.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < 40; i++) { g.strokeStyle = `rgba(0,0,0,${0.03 + (i % 5) * 0.025})`; g.lineWidth = 2; g.beginPath(); g.arc(128, 128, 14 + i * 2.8, 0, 7); g.stroke(); }
  });
  const m = new THREE.Mesh(new THREE.CircleGeometry(R, 40).rotateX(-PI / 2), new THREE.MeshBasicMaterial({ map: blurTex, color: tint, transparent: true, depthWrite: false, side: THREE.DoubleSide, opacity: 0 }));
  m.renderOrder = 3;
  return m;
}

// Brushless motor standing on y = 0. r: bell radius, h: height
function motor(k, x, y, z, r, h, trim = 'trim') {
  k.add('alloy', cyl(r * 0.92, h * 0.16, 24), x, y + h * 0.08, z);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * PI * 2;
    k.add('copper', box(r * 0.36, h * 0.34, r * 0.24), x + Math.cos(a) * r * 0.66, y + h * 0.36, z + Math.sin(a) * r * 0.66, 0, -a, 0);
  }
  k.add('bell', new THREE.CylinderGeometry(r, r, h * 0.42, 28, 1, true), x, y + h * 0.62, z);
  k.add(trim, new THREE.TorusGeometry(r * 1.005, r * 0.035, 6, 30), x, y + h * 0.42, z, PI / 2);
  k.add('bell', new THREE.RingGeometry(r * 0.72, r, 28), x, y + h * 0.83, z, -PI / 2);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * PI * 2;
    k.add('bell', box(r * 0.7, h * 0.07, r * 0.24), x + Math.cos(a) * r * 0.5, y + h * 0.83, z + Math.sin(a) * r * 0.5, 0, -a, 0);
  }
  k.add(trim, cyl(r * 0.3, h * 0.14, 16), x, y + h * 0.87, z);
  k.add('steel', cyl(r * 0.16, h * 0.42, 10), x, y + h * 1.0, z);
}

// FPV camera looking forward: housing, bezel, stepped lens
function fpvCam(k, x, y, z, s, tilt) {
  const c = Math.cos(tilt), q = Math.sin(tilt), at = (f) => [x, y + q * f * s, z - c * f * s];
  k.add('black', box(0.019 * s, 0.019 * s, 0.012 * s), ...at(0), tilt);
  k.add('alloy', box(0.0194 * s, 0.0194 * s, 0.002 * s), ...at(0.0055), tilt);
  k.add('black', cyl(0.0072 * s, 0.007 * s, 24), ...at(0.0095), tilt + PI / 2);
  k.add('alloy', new THREE.TorusGeometry(0.0072 * s, 0.0007 * s, 8, 28), ...at(0.013), tilt);
  k.add('glass', new THREE.SphereGeometry(0.0062 * s, 20, 10, 0, PI * 2, 0, PI / 2), ...at(0.0112), tilt - PI / 2, 0, 0, [1, 0.55, 1]);
}

// Circular-polarised antenna on a stalk
function pagoda(k, x, y, z, len, lean, s = 1) {
  const dy = Math.cos(lean), dz = Math.sin(lean), at = (d) => [x, y + dy * d, z + dz * d];
  k.add('black', cyl(0.0014 * s, len, 8), ...at(len / 2), lean);
  k.add('tpuLime', cyl(0.0085 * s, 0.013 * s, 22, 0.0072 * s), ...at(len + 0.006 * s), lean);
  k.add('tpuLime', new THREE.SphereGeometry(0.0072 * s, 18, 8, 0, PI * 2, 0, PI / 2), ...at(len + 0.0124 * s), lean, 0, 0, [1, 0.45, 1]);
}

// Shrink-wrapped pack: softened edges, printed label down both sides
function lipo(k, x, y, z, w, h, l, mat) {
  const b = new THREE.ExtrudeGeometry(new THREE.Shape(rounded(w * 0.94, h * 0.94, h * 0.12).map(([a, c]) => new THREE.Vector2(a, c))), { depth: l * 0.94, bevelEnabled: true, bevelSize: h * 0.03, bevelThickness: l * 0.03, bevelSegments: 2 });
  b.translate(0, 0, -l * 0.47);
  k.add('wrap', b, x, y + h / 2, z);
  for (const s of [-1, 1]) k.add(mat, new THREE.PlaneGeometry(l * 0.88, h * 0.72), x + s * (w * 0.5 + 0.0002), y + h / 2, z, 0, s * PI / 2);
}

// Something for metal and lenses to reflect: sky above, ground below, a bright patch for the sun
let env = null, envFor = null;
export function skyReflections(renderer) {
  if (env && envFor === renderer) return env;
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 24, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 d; void main(){ vec3 n = normalize(d);
      vec3 c = n.y > 0.0 ? mix(vec3(1.5, 1.6, 1.7), vec3(0.35, 0.6, 1.0), pow(n.y, 0.6)) : mix(vec3(0.42, 0.42, 0.34), vec3(0.12, 0.13, 0.1), pow(-n.y, 0.5));
      c += vec3(4.5, 4.0, 3.3) * smoothstep(0.93, 0.985, dot(n, normalize(vec3(-0.5, 0.75, -0.4)))); gl_FragColor = vec4(c, 1.0); }`,
  })));
  const gen = new THREE.PMREMGenerator(renderer);
  env = gen.fromScene(scene, 0.01).texture;
  envFor = renderer;
  gen.dispose();
  return env;
}

function fiveInch(spec, mats, gopro) {
  const k = new Kit(), [lx, lz] = spec.arm, T = 0.005;
  // four arms: broad at the body, narrow in the middle, round motor pads
  const len = Math.hypot(lx, lz), a0 = Math.atan2(lx, lz);
  const pad = [];
  for (let i = 0; i <= 12; i++) { const a = PI - (i / 12) * PI; pad.push([Math.cos(a) * 0.0125, len + Math.sin(a) * 0.0125]); }
  const arm = plate([[-0.011, 0.004], [-0.0095, 0.03], [-0.0066, 0.052], [-0.0068, len - 0.02], ...pad, [0.0068, len - 0.02], [0.0066, 0.052], [0.0095, 0.03], [0.011, 0.004]], T, [[0, len, 0.0032], [0, len - 0.0085, 0.0014], [0, len + 0.0085, 0.0014], [0.0085, len, 0.0014], [-0.0085, len, 0.0014]]);
  for (const [sx, a] of [[1, -a0], [-1, a0]]) { k.add('carbon', arm, 0, 0, 0, 0, a); k.add('carbon', arm, 0, 0, 0, 0, sx > 0 ? PI + a0 : PI - a0); }
  const slot = (w, l, f, r = 0.003) => rounded(w, l, r).map(([x, y]) => [x, y + f]).reverse();
  const bottom = plate([[-0.0125, 0.083], [0.0125, 0.083], [0.018, 0.074], [0.018, 0.034], [0.024, 0.022], [0.024, -0.022], [0.018, -0.034], [0.018, -0.078], [0.012, -0.086], [-0.012, -0.086], [-0.018, -0.078], [-0.018, -0.034], [-0.024, -0.022], [-0.024, 0.022], [-0.018, 0.034], [-0.018, 0.074]], 0.0025, [slot(0.018, 0.022, 0.053), slot(0.018, 0.026, -0.056)]);
  k.add('carbon', bottom, 0, T + 0.0006, 0).add('carbon', bottom, 0, -0.003, 0);
  const top = plate([[-0.0145, 0.066], [0.0145, 0.066], [0.0185, 0.056], [0.0185, -0.076], [0.0125, -0.086], [-0.0125, -0.086], [-0.0185, -0.076], [-0.0185, 0.056]], 0.002, [slot(0.02, 0.012, 0.046), slot(0.022, 0.034, 0.012), slot(0.022, 0.03, -0.034), slot(0.016, 0.012, -0.066)]);
  const deck = T + 0.0031, topY = deck + 0.024;
  k.add('carbon', top, 0, topY, 0);
  for (const [x, z] of [[0.0145, -0.056], [-0.0145, -0.056], [0.0145, -0.024], [-0.0145, -0.024], [0.0145, 0.028], [-0.0145, 0.028], [0.0135, 0.076], [-0.0135, 0.076]]) {
    k.add('trim', cyl(0.0026, 0.024, 6), x, deck + 0.012, z);
    k.add('steel', cyl(0.0024, 0.0016, 10), x, topY + 0.003, z);
  }
  // flight controller over ESC, camera cage, video transmitter at the back
  k.add('pcb', box(0.034, 0.0016, 0.036), 0, deck + 0.005, 0.002).add('pcb', box(0.031, 0.0016, 0.031), 0, deck + 0.0125, 0.002);
  for (let i = 0; i < 8; i++) k.add('chip', box(0.0045, 0.0016, 0.0055), (i % 4) * 0.0076 - 0.0114, deck + 0.0065, i < 4 ? -0.0115 : 0.0155);
  k.add('chip', box(0.008, 0.0014, 0.008), 0, deck + 0.014, 0.002, 0, 0.6);
  for (const x of [-0.009, 0.009]) k.add('alloy', cyl(0.0045, 0.012, 14), x, deck + 0.011, 0.028);
  const cage = plate([[-0.012, 0], [0.012, 0], [0.013, 0.012], [0.008, 0.0235], [-0.008, 0.0235], [-0.013, 0.012]], 0.0016, [[0, 0.013, 0.0045]]);
  for (const x of [-0.0125, 0.0109]) k.add('carbon', cage, x, deck, -0.069, PI / 2, 0, PI / 2);
  fpvCam(k, 0, deck + 0.013, -0.071, 1, spec.cam.tilt * PI / 180);
  k.add('pcb', box(0.026, 0.0016, 0.03), 0, deck + 0.005, 0.056).add('alloy', box(0.02, 0.005, 0.022), 0, deck + 0.009, 0.056);
  k.add('tpu', box(0.032, 0.019, 0.008), 0, deck + 0.0115, 0.085);
  pagoda(k, 0, deck + 0.013, 0.086, 0.034, 0.55);
  for (const s of [-1, 1]) k.add('white', cyl(0.0011, 0.052, 6), s * 0.026, deck + 0.017, 0.094, 0.7, 0, -s * 0.75);
  // battery on top, strapped down, lead to the back
  const by = topY + 0.0045;
  k.add('black', box(0.034, 0.002, 0.075), 0, by - 0.001, gopro ? 0.03 : 0.006);
  const bz = gopro ? 0.034 : 0.004;
  lipo(k, 0, by, bz, 0.037, 0.042, 0.078, 'battery');
  for (const z of [-0.018, 0.018]) {
    k.add('strap', box(0.0395, 0.0014, 0.015), 0, by + 0.0425, bz + z);
    for (const x of [-0.0194, 0.0194]) k.add('strap', box(0.0014, 0.047, 0.015), x, by + 0.0195, bz + z);
  }
  k.add('wireRed', tube([[0.006, by + 0.03, bz + 0.039], [0.008, by + 0.034, bz + 0.058], [0.007, by + 0.01, bz + 0.066], [0.006, by - 0.008, 0.09]], 0.0021));
  k.add('wireBlack', tube([[-0.004, by + 0.03, bz + 0.039], [-0.006, by + 0.035, bz + 0.057], [-0.005, by + 0.01, bz + 0.065], [-0.004, by - 0.008, 0.09]], 0.0021));
  k.add('xt', box(0.016, 0.0085, 0.017), 0.001, by - 0.004, 0.098, 0.5);
  if (gopro) {
    k.add('tpu', box(0.034, 0.012, 0.03), 0, by + 0.004, -0.044, 0.3);
    const t = 0.38, q = Math.sin(t), c = Math.cos(t), gy = by + 0.034, gz = -0.046;
    k.add('black', box(0.062, 0.044, 0.03), 0, gy, gz, t);
    k.add('alloy', box(0.058, 0.04, 0.0312), 0, gy, gz, t);
    k.add('black', cyl(0.0125, 0.006, 26), 0.016, gy + c * 0.007 + q * 0.018, gz - c * 0.018 + q * 0.007, t + PI / 2);
    k.add('glass', cyl(0.0102, 0.0064, 26), 0.016, gy + c * 0.007 + q * 0.0182, gz - c * 0.0182 + q * 0.007, t + PI / 2);
  }
  // motors, their wires along the arms, LEDs under the arms
  const mr = 0.0142, mh = 0.0195;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    motor(k, sx * lx, T, sz * lz, mr, mh);
    const n = [sz * lz / len, -sx * lx / len];
    [-1, 0, 1].forEach((o) => k.add('wireBlack', tube([[sx * lx * 0.84 + n[0] * o * 0.003, T + 0.002, sz * lz * 0.84 + n[1] * o * 0.003], [sx * lx * 0.5 + n[0] * o * 0.0026, T + 0.0016, sz * lz * 0.5 + n[1] * o * 0.0026], [sx * 0.016, T + 0.006, sz * 0.016]], 0.0011, 4)));
    k.add('strap', box(0.0165, 0.0075, 0.009), sx * lx * 0.6, T - 0.002, sz * lz * 0.6, 0, sx * sz > 0 ? PI / 2 - a0 + PI / 2 : a0);
    k.add(sz > 0 ? 'led' : 'ledG', box(0.009, 0.0012, 0.004), sx * lx * 0.78, -0.001, sz * lz * 0.78, 0, sx * sz > 0 ? a0 : -a0);
  }
  mats.battery = new THREE.MeshStandardMaterial({ roughness: 0.45, map: label(256, 96, '#1a1c21', [['1300', 12, 52, 50, '#c6f432'], ['6S 22.2V 150C', 12, 84, 25, '#ffffff'], ['SPOTTER', 140, 36, 22, '#ff8ac4']]) });
  return { k, propY: T + mh * 1.02 };
}

// Duct: an open ring with a rounded lip, plus the struts that carry the motor
function duct(k, x, y, z, r, h, mat, strutMat, struts = 3, turn = 0) {
  const w = r * 0.045, prof = [];
  for (let i = 0; i <= 8; i++) { const a = PI * (i / 8); prof.push(new THREE.Vector2(r + w * 1.2 - Math.cos(a) * w * 1.7, h / 2 + Math.sin(a) * w * 1.7)); }
  prof.push(new THREE.Vector2(r + w * 2.2, -h / 2), new THREE.Vector2(r + w * 0.4, -h / 2), prof[0].clone());
  k.add(mat, new THREE.LatheGeometry(prof, 44), x, y, z);
  for (let i = 0; i < struts; i++) {
    const a = turn + (i / struts) * PI * 2;
    k.add(strutMat, box(r * 1.02, h * 0.16, r * 0.07), x + Math.cos(a) * r * 0.53, y - h * 0.42, z - Math.sin(a) * r * 0.53, 0, a, 0);
  }
  k.add(strutMat, cyl(r * 0.24, h * 0.14, 20), x, y - h * 0.42, z);
}

function cinewhoop(spec, mats) {
  const k = new Kit(), [lx, lz] = spec.arm, R = spec.duct - 0.004, H = 0.026;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    duct(k, sx * lx, 0.004, sz * lz, R, H, 'duct', 'carbon', 4, PI / 4);
    motor(k, sx * lx, -0.005, sz * lz, 0.0105, 0.0135, 'pink');
    k.add(sz > 0 ? 'led' : 'ledG', new THREE.TorusGeometry(R * 1.07, 0.0011, 5, 40, PI * 0.8), sx * lx, -0.004, sz * lz, PI / 2, 0, sz > 0 ? PI * 0.1 : -PI * 0.9);
  }
  const p = plate([[-0.012, 0.074], [0.012, 0.074], [0.02, 0.06], [0.02, 0.02], [0.013, 0], [0.02, -0.02], [0.02, -0.064], [0.013, -0.074], [-0.013, -0.074], [-0.02, -0.064], [-0.02, -0.02], [-0.013, 0], [-0.02, 0.02], [-0.02, 0.06]], 0.002, [rounded(0.02, 0.026, 0.004).map(([x, y]) => [x, y + 0.036]).reverse(), rounded(0.02, 0.026, 0.004).map(([x, y]) => [x, y - 0.036]).reverse()]);
  k.add('carbon', p, 0, -0.012, 0).add('carbon', p, 0, 0.018, 0);
  const cross = plate(rounded(0.022, 0.14, 0.008), 0.0025);
  k.add('carbon', cross, 0, -0.0095, 0, 0, PI / 2);
  for (const [x, z] of [[0.0155, -0.055], [-0.0155, -0.055], [0.0155, 0.055], [-0.0155, 0.055], [0.0155, -0.022], [-0.0155, -0.022], [0.0155, 0.022], [-0.0155, 0.022]]) k.add('pink', cyl(0.0024, 0.028, 6), x, 0.004, z);
  k.add('pcb', box(0.03, 0.0016, 0.03), 0, -0.004, 0).add('pcb', box(0.03, 0.0016, 0.03), 0, 0.004, 0).add('chip', box(0.007, 0.0015, 0.007), 0, 0.0055, 0);
  k.add('tpu', box(0.03, 0.022, 0.012), 0, 0.006, -0.062);
  fpvCam(k, 0, 0.01, -0.07, 1, spec.cam.tilt * PI / 180);
  k.add('tpu', box(0.028, 0.02, 0.008), 0, 0.007, 0.072);
  pagoda(k, 0, 0.014, 0.074, 0.03, 0.4);
  lipo(k, 0, 0.0215, 0.012, 0.034, 0.03, 0.072, 'battery');
  k.add('strap', box(0.0365, 0.0014, 0.015), 0, 0.0525, 0.012);
  for (const x of [-0.018, 0.018]) k.add('strap', box(0.0014, 0.034, 0.015), x, 0.0355, 0.012);
  k.add('wireRed', tube([[0.005, 0.04, 0.048], [0.007, 0.044, 0.064], [0.006, 0.026, 0.074], [0.005, 0.01, 0.066]], 0.0017)).add('wireBlack', tube([[-0.005, 0.04, 0.048], [-0.007, 0.044, 0.064], [-0.006, 0.026, 0.074], [-0.005, 0.01, 0.066]], 0.0017));
  mats.battery = new THREE.MeshStandardMaterial({ roughness: 0.55, map: label(256, 88, '#1a1c21', [['850', 12, 50, 50, '#ff8ac4'], ['4S 14.8V 100C', 12, 78, 24, '#ffffff']]) });
  return { k, propY: -0.005 + 0.0135 * 1.05 };
}

function whoop(spec, mats) {
  const k = new Kit(), [lx, lz] = spec.arm, R = spec.duct - 0.0022, H = 0.0105;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    duct(k, sx * lx, 0.002, sz * lz, R, H, 'frost', 'frost', 3, sx > 0 ? (sz > 0 ? PI * 0.75 : -PI * 0.75) : (sz > 0 ? PI * 0.25 : -PI * 0.25));
    motor(k, sx * lx, -0.0028, sz * lz, 0.0056, 0.0078, 'pink');
    k.add('frost', box(0.018, 0.0022, 0.0034), sx * 0.0125, -0.0035, sz * 0.0125, 0, sx * sz > 0 ? -PI / 4 : PI / 4);
  }
  k.add('frost', box(0.0036, 0.0055, 0.03), 0, 0.0005, 0).add('frost', box(0.03, 0.0055, 0.0036), 0, 0.0005, 0);
  k.add('pcb', box(0.026, 0.0012, 0.026), 0, 0.0048, 0, 0, PI / 4).add('chip', box(0.005, 0.0012, 0.005), 0.003, 0.0058, 0.003).add('chip', box(0.004, 0.0012, 0.006), -0.005, 0.0058, 0);
  // canopy: half an egg, open at the front for the camera
  k.add('canopy', new THREE.SphereGeometry(0.0125, 26, 14, 0, PI * 2, 0, PI * 0.5), 0, 0.0052, 0.0005, 0, 0, 0, [0.82, 1.12, 1.5]);
  fpvCam(k, 0, 0.0135, -0.0165, 0.5, spec.cam.tilt * PI / 180);
  k.add('white', cyl(0.0005, 0.026, 5), 0.004, 0.024, 0.014, 0.45).add('tpuLime', cyl(0.0028, 0.0045, 14), 0.004, 0.0365, 0.0202, 0.45);
  k.add('black', box(0.0145, 0.012, 0.034), 0, -0.0105, 0.002);
  lipo(k, 0, -0.0162, 0.002, 0.0125, 0.0105, 0.052, 'battery');
  k.add('wireRed', tube([[0.002, -0.01, 0.028], [0.003, -0.008, 0.036], [0.002, 0, 0.03], [0.002, 0.004, 0.014]], 0.0007)).add('wireBlack', tube([[-0.002, -0.01, 0.028], [-0.003, -0.008, 0.036], [-0.002, 0, 0.03], [-0.002, 0.004, 0.014]], 0.0007));
  mats.canopy = new THREE.MeshStandardMaterial({ color: 0xff5fa8, roughness: 0.32, metalness: 0 });
  mats.battery = new THREE.MeshStandardMaterial({ roughness: 0.5, map: label(256, 50, '#1a1c21', [['550', 8, 37, 36, '#ffffff'], ['2S 7.6V', 100, 35, 26, '#c6f432']]) });
  return { k, propY: -0.0028 + 0.0078 * 1.08 };
}

export class DroneModel {
  constructor(key, spec, renderer) {
    this.spec = spec;
    this.mats = materials(renderer ? skyReflections(renderer) : null);
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);
    const { k, propY } = key === 'cinewhoop35' ? cinewhoop(spec, this.mats) : key === 'whoop85' ? whoop(spec, this.mats) : fiveInch(spec, this.mats, key === 'cine5');
    k.build(this.mats, this.body);
    // sit on the ground where the physics says the quad rests
    this.body.updateMatrixWorld(true);
    const low = new THREE.Box3().setFromObject(this.body).min.y;
    const [lx, lz] = spec.arm;
    const rest = Math.min(spec.body.y - spec.body.r, spec.duct ? -spec.duct * 0.8 : spec.motorY * 0.7 - spec.propR * 0.92);
    this.body.position.y = rest - low;
    const dark = key === 'cinewhoop35';
    this.props = [[-lx, -lz, 1], [lx, -lz, -1], [-lx, lz, -1], [lx, lz, 1]].map(([x, z, dir]) => {
      const g = propGroup(spec, -dir, this.mats, dark), disc = blurDisc(spec.propR, dark ? 0x9aa3ae : 0xd9ff66);
      g.position.set(x, propY, z); disc.position.set(x, propY, z);
      this.body.add(g, disc);
      return { g, disc, dir, a: Math.random() * 6 };
    });
  }

  // n: motor speeds 0..1
  spin(n, dt) {
    this.props.forEach((p, i) => {
      const rps = (n[i] * this.spec.maxRpm) / 60;
      p.a = (p.a - p.dir * rps * dt * PI * 2) % (PI * 2);
      p.g.rotation.y = p.a;
      const blur = Math.min(1, rps / 45);
      p.g.visible = blur < 0.98;
      p.disc.material.opacity = blur * 0.75;
      p.disc.visible = blur > 0.02;
    });
  }

  dispose() {
    const mats = new Set(Object.values(this.mats));
    this.group.traverse((o) => { o.geometry?.dispose(); if (o.material) mats.add(o.material); });
    for (const m of mats) { if (m.map !== blurTex) m.map?.dispose(); m.dispose(); }
    this.group.removeFromParent();
  }
}
