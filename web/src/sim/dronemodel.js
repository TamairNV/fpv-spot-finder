// The quads, built to scale in metres from the same numbers the physics uses. Body axes: +x right, +y up, -z forward.
// No real product and no downloaded parts: ordinary layouts, put together from dronekit.js.
import * as THREE from 'three';
import { Kit, SHEET, box, cyl, crisp, hoop, loaf, materials, plate, rbox, rounded, sheet, tube, turned } from './dronekit.js';

const PI = Math.PI;

// ---------- props

// One blade along +x: thick at the root, thin at the tip, twisted to a real pitch, trailing edge behind. `dir` mirrors it for
// props that spin the other way
export function blade(R, hub, chord, dir) {
  const N = 14, M = 5, pos = [], idx = [], ring = M * 2;
  for (let i = 0; i <= N; i++) {
    const u = i / N, r = hub * 0.7 + (R - hub * 0.7) * u, tipped = u > 0.93 ? Math.sqrt(Math.max(0.12, 1 - ((u - 0.93) / 0.072) ** 2)) : 1;
    const c = chord * (0.52 + 1.75 * u - 2.35 * u * u + 0.74 * u * u * u) * tipped, pitch = Math.atan2(R * 0.225, r), sweep = chord * (0.22 * u * u - 0.05), thick = R * (0.03 - 0.021 * u) * (0.35 + 0.65 * tipped);
    for (let j = 0; j < ring; j++) {
      const top = j <= M, w = top ? j / M : (ring - j) / M, camber = c * 0.1 * (1 - (2 * w - 1) ** 2), half = thick * 0.5 * Math.sqrt(Math.max(0, w * (1 - w))) * 2 * (1.25 - 0.5 * w);
      const zz = (w - 0.4) * c + sweep, h = camber + (top ? half : -half);
      pos.push(r, -zz * Math.sin(pitch) + h * Math.cos(pitch), (zz * Math.cos(pitch) + h * Math.sin(pitch)) * dir);
    }
  }
  for (let i = 0; i < N; i++) for (let j = 0; j < ring; j++) {
    const a = i * ring + j, b = i * ring + (j + 1) % ring, c = a + ring, d = b + ring;
    if (dir > 0) idx.push(a, b, c, c, b, d); else idx.push(a, c, b, c, d, b);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function propGeometry(spec, dir) {
  const R = spec.propR, hub = R * (spec.duct ? 0.13 : 0.098), k = new Kit({ prop: { c: 0xffffff, r: 0.22, m: 0 }, core: { c: 0xd0d0d0, r: 0.3, m: 0 } });
  const b = blade(R * 0.99, hub, R * (spec.duct ? 0.36 : 0.31), dir);
  for (let i = 0; i < spec.blades; i++) k.add('prop', b, 0, R * 0.012, 0, 0, (i / spec.blades) * PI * 2, 0);
  k.add('core', turned([[hub * 0.55, -R * 0.055], [hub * 0.96, -R * 0.055], [hub, -R * 0.045], [hub, R * 0.04], [hub * 0.9, R * 0.055], [hub * 0.5, R * 0.055]], 22));
  return k.parts().solid;
}

let blurTex = null;
// What spinning blades look like: a faint disc, denser towards the hub and the tips, with the ghosts of a few blades in it
function blurTexture() {
  if (blurTex) return blurTex;
  const c = document.createElement('canvas'), n = 256;
  c.width = c.height = n;
  const g = c.getContext('2d'), im = g.createImageData(n, n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const dx = (x + 0.5) / n * 2 - 1, dy = (y + 0.5) / n * 2 - 1, r = Math.hypot(dx, dy), a = Math.atan2(dy, dx);
    const edge = Math.max(0, Math.min(1, (0.99 - r) / 0.02)), tip = Math.exp(-(((r - 0.955) / 0.022) ** 2)) * 0.22, hub = Math.max(0, 0.3 - r) * 0.9;
    const ghost = 0.09 * Math.max(0, Math.cos(3 * (a + r * 0.5))) ** 6 + 0.05 * Math.max(0, Math.cos(3 * (a + r * 0.5) + 2)) ** 4, rings = 0.025 * Math.sin(r * 70);
    im.data.set([255, 255, 255, 255 * edge * Math.max(0, 0.25 + hub + tip + ghost + rings * (1 - r))], (y * n + x) * 4);
  }
  g.putImageData(im, 0, 0);
  blurTex = new THREE.CanvasTexture(c);
  blurTex.anisotropy = 4;
  return blurTex;
}

// ---------- parts

const screw = (k, x, y, z, r, up = 1, mat = 'steel') => {
  k.add(mat, turned([[r, 0], [r, r * 0.55], [r * 0.8, r * 0.95], [r * 0.55, r]], 12), x, y, z, up > 0 ? 0 : PI).add(mat, cyl(r * 0.6, r * 0.2, 12), x, y + up * r * 0.88, z);
  k.add('hole', cyl(r * 0.5, r * 0.1, 6), x, y + up * r * 1.0, z);
};

// Brushless motor standing on y = 0 of its mount. r: bell radius, h: height of the bell's top
function motor(k, x, y, z, r, h, trim) {
  k.add('gunmetal', turned([[r * 0.3, 0], [r * 0.9, 0], [r * 0.96, h * 0.03], [r * 0.96, h * 0.09], [r * 0.8, h * 0.15], [r * 0.3, h * 0.17]], 26), x, y, z);
  const coil = turned([[0, -r * 0.17], [r * 0.13, -r * 0.17], [r * 0.165, 0], [r * 0.13, r * 0.17], [0, r * 0.17]], 7);
  for (let i = 0; i < 12; i++) { const a = (i / 12) * PI * 2; k.add('copper', coil, x + Math.cos(a) * r * 0.74, y + h * 0.29, z + Math.sin(a) * r * 0.74, 0, -a, PI / 2, [1.35, 1, 1]); }
  k.add('hole', cyl(r * 0.62, h * 0.3, 12), x, y + h * 0.3, z);
  // the bell: magnets show under its rim, holes through the top
  k.add('steel', turned([[r * 0.87, h * 0.36], [r * 0.94, h * 0.36], [r * 0.94, h * 0.42]], 26), x, y, z);
  k.add('bell', turned([[r * 0.93, h * 0.4], [r, h * 0.4], [r, h * 0.46], [r * 0.975, h * 0.48], [r * 0.975, h * 0.54], [r, h * 0.56], [r, h * 0.76], [r * 0.95, h * 0.83]], 24), x, y, z);
  const holes = [];
  for (let i = 0; i < 5; i++) { const a = (i / 5) * PI * 2, w = 0.46, p = []; for (let j = -1.5; j <= 1.5; j++) p.push([Math.cos(a + w * j / 1.5) * 0.82, Math.sin(a + w * j / 1.5) * 0.82]); for (let j = 1; j >= -1; j--) p.push([Math.cos(a + 0.24 + w * 0.8 * j) * 0.42, Math.sin(a + 0.24 + w * 0.8 * j) * 0.42]); holes.push(p.map(([u, v]) => [u * r, v * r]).reverse()); }
  const rim = []; for (let i = 0; i < 24; i++) rim.push([Math.cos(i / 12 * PI) * r * 0.96, Math.sin(i / 12 * PI) * r * 0.96]);
  k.add(trim, plate(rim, h * 0.075, holes, r * 0.025, 6), x, y + h * 0.785, z);
  k.add(trim, turned([[r * 0.36, h * 0.85], [r * 0.33, h * 0.92], [r * 0.2, h * 0.92]], 16), x, y, z);
  // shaft and lock nut over the prop
  k.add('steel', cyl(r * 0.17, h * 0.5, 10), x, y + h * 1.1, z);
}
const nut = (k, x, y, z, r, mat = 'gunmetal') => {
  k.add(mat, crisp(cyl(r, r * 0.95, 6)), x, y + r * 0.48, z).add(mat, turned([[r * 0.86, r * 0.95], [r * 0.8, r * 1.25], [r * 0.5, r * 1.32]], 14), x, y, z);
  k.add('steel', cyl(r * 0.44, r * 0.5, 10), x, y + r * 1.35, z);
};

// FPV camera looking forward: housing, bezel, ribbed barrel, coated lens
function fpvCam(k, x, y, z, s, tilt) {
  const c = Math.cos(tilt), q = Math.sin(tilt), at = (f) => [x, y + q * f * s, z - c * f * s];
  k.add('black', rbox(0.019 * s, 0.019 * s, 0.013 * s, 0.0018 * s, 2), ...at(0), tilt);
  k.add('gunmetal', rbox(0.0194 * s, 0.0194 * s, 0.003 * s, 0.0012 * s), ...at(0.0045), tilt);
  k.add('black', turned([[0.0078, 0], [0.0078, 0.003], [0.0071, 0.0034], [0.0071, 0.0042], [0.0078, 0.0046], [0.0078, 0.0056], [0.0071, 0.006], [0.0071, 0.0068], [0.0078, 0.0072], [0.0076, 0.0092], [0.0066, 0.0092], [0.0058, 0.0078], [0, 0.0078]].map(([a, b]) => [a * s, b * s]), 26), ...at(0.005), tilt - PI / 2);
  k.add('lens', new THREE.SphereGeometry(0.0057 * s, 20, 8, 0, PI * 2, 0, PI / 2), ...at(0.0124), tilt - PI / 2, 0, 0, [1, 0.42, 1]);
  for (const e of [-1, 1]) k.add('steel', cyl(0.0014 * s, 0.0006 * s, 8), x + e * 0.0097 * s, y, z, 0, 0, PI / 2);
}

// Circular-polarised antenna on a stalk, screwed onto its connector
function pagoda(k, x, y, z, len, lean, s = 1) {
  const dy = Math.cos(lean), dz = Math.sin(lean), at = (d) => [x, y + dy * d, z + dz * d];
  k.add('gold', crisp(cyl(0.0031 * s, 0.0055 * s, 6)), ...at(0.001 * s), lean).add('gold', cyl(0.0026 * s, 0.006 * s, 12), ...at(0.006 * s), lean);
  k.add('black', cyl(0.0015 * s, len, 8), ...at(len / 2), lean).add('rubber', cyl(0.0023 * s, 0.009 * s, 10), ...at(0.013 * s), lean);
  k.add('cap', turned([[0.002, 0], [0.0082, 0], [0.0088, 0.0008], [0.0083, 0.0105], [0.0072, 0.0132], [0.0045, 0.0146], [0, 0.015]].map(([a, b]) => [a * s, b * s]), 24), ...at(len), lean);
}

// The pack: shrink-wrapped cells, printed on the sides and the top, a hoop of webbing or two, leads out of the back
function lipo(k, x, y, z, w, h, l, straps, wide = 0.015) {
  const e = 0.00035, line = rounded(w, h, h * 0.14, 3);
  k.add('wrap', loaf(line, l, h * 0.07, 3), x, y + h / 2, z);
  const free = straps.length > 1 ? straps[1] - straps[0] - wide - 0.001 : l * 0.9;
  for (const s of [-1, 1]) k.add(straps.length ? SHEET.side : SHEET.long, new THREE.PlaneGeometry(free, h * 0.74), x + s * (w / 2 + e), y + h / 2, z, 0, s * PI / 2);
  k.add(SHEET.top, new THREE.PlaneGeometry(l * 0.9, w * 0.74).rotateX(-PI / 2).rotateY(PI / 2), x, y + h + e, z);
  for (const o of straps) {
    k.add('strap', hoop(line.map(([a, b]) => [a * 1.012, b * 1.012]), 0.0011, wide), x, y + h / 2, z + o);
    k.add(SHEET.strap, new THREE.PlaneGeometry(w * 0.72, wide * 0.94).rotateX(-PI / 2), x, y + h + 0.0014 + h * 0.006, z + o);
    k.add('strap', rbox(w * 0.42, 0.0014, wide * 0.96, 0.0006), x + w * 0.16, y + h + 0.0022 + h * 0.006, z + o, 0, 0, -0.03);          // its loose end
  }
}

// Power leads from the pack's back to a connector, and the thin balance lead
function leads(k, r, from, over, down, plug, tilt, s = 1) {
  for (const [e, m] of [[1, 'red'], [-1, 'wire']]) k.add(m, tube([[e * 0.0045 * s, ...from], [e * 0.0062 * s, ...over], [e * 0.0055 * s, ...down], [e * 0.0038 * s, plug[0], plug[1]]], r, 7, 18));
  k.add('xt', rbox(0.0158 * s, 0.0082 * s, 0.016 * s, 0.0015 * s), 0, plug[0] - 0.001, plug[1] + 0.004 * s, tilt).add('black', rbox(0.0162 * s, 0.0086 * s, 0.004 * s, 0.001 * s), 0, plug[0] - 0.0005, plug[1] - 0.005 * s, tilt);
}
function balance(k, y, z, n, s = 1) {
  for (let i = 0; i < n; i++) { const e = (i - (n - 1) / 2) * 0.0011 * s; k.add(i === 0 ? 'wire' : i === n - 1 ? 'red' : 'white', tube([[-0.009 * s + e, y, z - 0.002], [-0.012 * s + e, y + 0.003 * s, z + 0.012 * s], [-0.0165 * s + e, y - 0.008 * s, z + 0.013 * s], [-0.0185 * s, y - 0.018 * s + e, z + 0.004 * s]], 0.00045 * s, 4, 9)); }
  k.add('white', rbox(0.004 * s, 0.0095 * s + n * 0.0004, 0.006 * s, 0.0005), -0.0193 * s, y - 0.021 * s, z);
}

// Flight controller over speed controller, on rubber grommets
function stack(k, y, z, s, turn = 0) {
  const put = (u, h, what, m) => { k.add('board', rbox(s, 0.0016, s, 0.0005), 0, y + h, z, 0, turn); k.add(what, new THREE.PlaneGeometry(s * 0.985, s * 0.985).rotateX(-PI / 2), 0, y + h + 0.00087, z, 0, turn); for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) { const q = a * s * 0.41, w = b * s * 0.41, X = q * Math.cos(turn) + w * Math.sin(turn), Z = -q * Math.sin(turn) + w * Math.cos(turn); k.add('rubber', cyl(0.0021, 0.0034, 8), X, y + h, z + Z); if (m) { k.add('steel', cyl(0.0014, 0.0125, 8), X, y + h - 0.004, z + Z); nut(k, X, y + h + 0.0016, z + Z, 0.0024, 'black'); } } };
  put(0, 0.003, SHEET.esc, false); put(0, 0.0115, SHEET.fc, true);
  const c = Math.cos(turn), q = Math.sin(turn), at = (a, b) => [a * c + b * q, z - a * q + b * c];
  let [X, Z] = at(s * 0.5, 0); k.add('steel', rbox(0.007, 0.0032, 0.0085, 0.0011), X * 0.93, y + 0.0137, z + (Z - z) * 0.93, 0, turn);          // usb socket
  for (const o of [-0.24, 0.22]) { [X, Z] = at(o * s, s * 0.36); k.add('white', rbox(s * 0.24, 0.003, s * 0.1, 0.0004), X, y + 0.0138, Z, 0, turn); for (let i = 0; i < 4; i++) { const [a, b] = at(o * s + (i - 1.5) * s * 0.05, s * 0.4), [d, e] = at(o * s + (i - 1.5) * s * 0.06, s * 0.58); k.add(['red', 'wire', 'white', 'xt'][i], tube([[a, y + 0.014, b], [(a + d) / 2, y + 0.017, (b + e) / 2], [d, y + 0.009, e], [d * 0.9, y + 0.004, e]], 0.00045, 4, 7)); } }
  // chips you can see from the side
  for (let i = 0; i < 8; i++) { [X, Z] = at((i % 4 - 1.5) * s * 0.21, (i < 4 ? -1 : 1) * s * 0.33); k.add('chip', rbox(s * 0.14, 0.0016, s * 0.17, 0.0002), X, y + 0.0046, Z, 0, turn); }
}

const standoff = (k, x, y, z, h, mat, r = 0.0026) => k.add(mat, turned([[r * 0.7, 0], [r, h * 0.03], [r, h * 0.24], [r * 0.72, h * 0.3], [r * 0.72, h * 0.7], [r, h * 0.76], [r, h * 0.97], [r * 0.7, h]], 12), x, y, z);

// ---------- the quads

const slot = (w, l, f, r = 0.003, x = 0) => rounded(w, l, r, 3).map(([a, b]) => [a + x, b + f]).reverse();
const mirror = (half) => [...half, ...half.map(([x, f]) => [-x, f]).reverse()];

function fiveInch(spec, gopro) {
  const accent = gopro ? 0x1fb6ff : 0xb9f227;
  const k = new Kit({ trim: { c: gopro ? 0x1583c4 : 0x86b80f, r: 0.3, m: 0.9 }, tpu: { c: gopro ? 0x0e6f9e : 0xff5a1f, r: 0.72, m: 0 }, cap: { c: accent, r: 0.45, m: 0 } }), [lx, lz] = spec.arm, T = 0.005;
  // four arms: broad at the body, a waist, round motor pads with a slot milled behind them
  const len = Math.hypot(lx, lz), a0 = Math.atan2(lx, lz), pad = [];
  for (let i = 0; i <= 12; i++) { const a = PI - (i / 12) * PI; pad.push([Math.cos(a) * 0.0138, len + Math.sin(a) * 0.0138]); }
  const arm = plate([[-0.0125, 0.004], [-0.0118, 0.026], [-0.0082, 0.042], [-0.0068, 0.056], [-0.0066, len - 0.03], [-0.0086, len - 0.016], ...pad, [0.0086, len - 0.016], [0.0066, len - 0.03], [0.0068, 0.056], [0.0082, 0.042], [0.0118, 0.026], [0.0125, 0.004]], T, [[0, len, 0.0034], ...[[0, 1], [1, 0], [0, -1], [-1, 0]].map(([a, b]) => [a * 0.008, len + b * 0.008, 0.0015]), slot(0.0046, 0.02, len - 0.034, 0.0022)], undefined, 5);
  for (const [sx, a] of [[1, -a0], [-1, a0]]) { k.add('carbon', arm, 0, 0, 0, 0, a); k.add('carbon', arm, 0, 0, 0, 0, sx > 0 ? PI + a0 : PI - a0); }
  const low = mirror([[0.0125, 0.084], [0.0178, 0.075], [0.0178, 0.036], [0.0245, 0.022], [0.0245, -0.022], [0.0178, -0.036], [0.0178, -0.079], [0.0125, -0.087]]);
  const bottom = plate(low, 0.0025, [slot(0.017, 0.022, 0.054), slot(0.017, 0.026, -0.056)]);
  k.add('carbon', bottom, 0, T + 0.0003, 0).add('carbon', bottom, 0, -0.0028, 0);
  const deck = T + 0.0028, gap = 0.0245, topY = deck + gap;
  k.add('carbon', plate(mirror([[0.0145, 0.068], [0.0188, 0.058], [0.0172, 0.03], [0.0172, -0.028], [0.0188, -0.056], [0.0188, -0.078], [0.0125, -0.087]]), 0.0022, [slot(0.019, 0.011, 0.048), slot(0.007, 0.026, 0.017, 0.003, -0.0068), slot(0.007, 0.026, 0.017, 0.003, 0.0068), slot(0.02, 0.014, -0.016), slot(0.007, 0.024, -0.044, 0.003, -0.0068), slot(0.007, 0.024, -0.044, 0.003, 0.0068), slot(0.015, 0.01, -0.069)]), 0, topY, 0);
  for (const [x, z] of [[0.0146, -0.056], [0.0136, -0.022], [0.0136, 0.026], [0.0136, 0.077]]) for (const s of [-1, 1]) {
    standoff(k, s * x, deck, z, gap, 'trim');
    screw(k, s * x, topY + 0.0022, z, 0.0025, 1, 'gunmetal'); screw(k, s * x, -0.0028, z, 0.0025, -1, 'gunmetal');
  }
  for (const s of [-1, 1]) for (const f of [-1, 1]) screw(k, s * 0.0195, T + 0.0028, f * 0.0165, 0.0025);
  stack(k, deck + 0.001, 0.002, 0.034);
  // camera between carbon cheeks
  const cheek = plate([[-0.012, 0], [0.012, 0], [0.0135, 0.011], [0.0075, 0.0243], [-0.0075, 0.0243], [-0.0135, 0.011]], 0.0018, [[0, 0.013, 0.0036], [0.0085, 0.006, 0.0016], [-0.0085, 0.006, 0.0016]]);
  for (const x of [-0.0127, 0.0109]) k.add('carbon', cheek, x, deck, -0.069, PI / 2, 0, PI / 2);
  for (const s of [-1, 1]) { screw(k, s * 0.0128, deck + 0.013, -0.069, 0.0001); k.add('gunmetal', turned([[0.0023, 0], [0.0023, 0.0012], [0.0016, 0.002], [0, 0.002]], 12), s * 0.0126, deck + 0.013, -0.069, 0, 0, -s * PI / 2); }
  fpvCam(k, 0, deck + 0.013, -0.071, 1, spec.cam.tilt * PI / 180);
  for (let i = 0; i < 3; i++) k.add(['red', 'wire', 'xt'][i], tube([[(i - 1) * 0.0016, deck + 0.011, -0.064], [(i - 1) * 0.0018, deck + 0.007, -0.05], [(i - 1) * 0.002 + 0.004, deck + 0.012, -0.032], [(i - 1) * 0.0018 + 0.006, deck + 0.014, -0.012]], 0.00055, 4, 10));
  // big capacitor, video transmitter under its heat sink, receiver
  for (const x of [-0.0095, 0.0095]) { k.add('wire', turned([[0, 0], [0.0044, 0], [0.0047, 0.0004], [0.0047, 0.0125], [0.0043, 0.0131], [0.0045, 0.0136], [0.0045, 0.0152], [0, 0.0152]], 16), x, deck + 0.006, 0.034, PI / 2); k.add('steel', cyl(0.0041, 0.0002, 16), x, deck + 0.006, 0.0493, PI / 2); }
  k.add('board', rbox(0.026, 0.0016, 0.03, 0.0004), 0, deck + 0.004, 0.0665).add('gunmetal', rbox(0.022, 0.003, 0.024, 0.0005), 0, deck + 0.0066, 0.0665);
  for (let i = 0; i < 7; i++) k.add('gunmetal', box(0.021, 0.0034, 0.0011), 0, deck + 0.0095, 0.057 + i * 0.0032);
  // printed holder at the back: main antenna, receiver whiskers in their tubes
  k.add('tpu', rbox(0.031, 0.02, 0.0085, 0.0026, 2), 0, deck + 0.0118, 0.0862).add('tpu', turned([[0.0062, 0], [0.0062, 0.0085], [0.0048, 0.0105], [0.003, 0.0105]], 16), 0, deck + 0.0115, 0.0865, 0.55);
  for (const s of [-1, 1]) { k.add('tpu', turned([[0.0024, 0], [0.0024, 0.009], [0.0015, 0.0095]], 10), s * 0.0145, deck + 0.0125, 0.0862, 0.7, 0, -s * 0.75); k.add('white', cyl(0.0008, 0.05, 6), s * 0.0268, deck + 0.0265, 0.0987, 0.7, 0, -s * 0.75); k.add('black', cyl(0.0012, 0.01, 6), s * 0.04, deck + 0.0383, 0.1093, 0.7, 0, -s * 0.75); }
  pagoda(k, 0, deck + 0.0195, 0.0905, 0.03, 0.55);
  // the pack on top, on a grippy pad
  const by = topY + 0.0043, bz = gopro ? 0.03 : 0.003;
  k.add('rubber', rbox(0.034, 0.002, 0.08, 0.0006), 0, by - 0.001, bz);
  lipo(k, 0, by, bz, 0.037, 0.04, 0.078, [-0.0265, 0.0265]);
  leads(k, 0.0019, [by + 0.029, bz + 0.036], [by + 0.031, bz + 0.05], [by + 0.012, Math.max(bz + 0.056, 0.074)], [by - 0.0005, Math.max(bz + 0.05, 0.078)], 0.25);
  k.add('red', tube([[0.004, by - 0.002, 0.082], [0.006, by - 0.008, 0.079], [0.012, deck + 0.008, 0.05], [0.0125, deck + 0.004, 0.02]], 0.0017, 6, 12)).add('wire', tube([[-0.004, by - 0.002, 0.082], [-0.006, by - 0.008, 0.079], [-0.012, deck + 0.008, 0.05], [-0.0125, deck + 0.004, 0.02]], 0.0017, 6, 12));
  balance(k, by + 0.033, bz + 0.038, 7);
  if (gopro) actionCam(k, by, -0.046);
  // motors, their wires along the arms under a wrap, a light under each arm
  const mr = 0.0142, mh = 0.0195;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    motor(k, sx * lx, T, sz * lz, mr, mh, 'trim');
    nut(k, sx * lx, T + mh * 1.02 + spec.propR * 0.055, sz * lz, 0.0044);
    for (const [a, b] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) { const c = Math.cos(a0), q = Math.sin(a0) * sx * -sz; screw(k, sx * lx + (a * c + b * q) * 0.008, 0, sz * lz + (b * c - a * q) * 0.008, 0.0021, -1); }
    const n = [sz * lz / len, -sx * lx / len], along = (d, o, y) => [sx * lx / len * d + n[0] * o, y, sz * lz / len * d + n[1] * o];
    for (const o of [-1, 0, 1]) k.add('wire', tube([along(len - 0.0125, o * 0.002, T + 0.0022), along(len - 0.022, o * 0.0021, T + 0.0009), along(0.06, o * 0.0021, T + 0.0009), along(0.034, o * 0.0024, T + 0.0036), along(0.019, o * 0.0034, T + 0.0055)], 0.00095, 5, 14));
    const turn = Math.atan2(sx * lx, sz * lz);
    k.add('strap', hoop(rounded(0.0142, 0.0078, 0.0016, 2), 0.0004, 0.014), ...along(0.066, 0, T / 2 + 0.0006), 0, turn);
    k.add('board', rbox(0.0085, 0.001, 0.02, 0.0003), ...along(0.077, 0, -0.0006), 0, turn);
    for (const d of [-0.006, 0, 0.006]) k.add(sz > 0 ? 'ledR' : 'ledG', rbox(0.004, 0.0012, 0.004, 0.0004), ...along(0.077 + d, 0, -0.0014), 0, turn);
  }
  return { k, cell: 0.0022, propY: T + mh * 1.02, prop: gopro ? 0x58c8ff : 0xb6ec1c, pack: { cap: '1300', cells: '6S 22.2V 150C', colour: '#15171c', accent: gopro ? '#1fb6ff' : '#b9f227' } };
}

// A small action camera in a printed cradle
function actionCam(k, by, gz) {
  const t = 0.38, q = Math.sin(t), c = Math.cos(t), gy = by + 0.034, at = (x, u, f) => [x, gy + c * u + q * f, gz + q * u - c * f];
  k.add('tpu', rbox(0.036, 0.014, 0.034, 0.003, 2), 0, by + 0.004, gz + 0.002, 0.2);
  k.add('tpu', hoop(rounded(0.0665, 0.0475, 0.0075), 0.0016, 0.012), ...at(0, 0, -0.004), t);
  k.add('black', loaf(rounded(0.066, 0.047, 0.007, 5), 0.029, 0.0022), 0, gy, gz, t);
  k.add('face', loaf(rounded(0.0625, 0.0435, 0.006, 4), 0.0008, 0.0002, 1), ...at(0, 0, 0.0146), t);
  k.add('black', loaf(rounded(0.03, 0.03, 0.006, 5), 0.0075, 0.0012, 2), ...at(0.0145, 0.0055, 0.0175), t);
  k.add('lens', turned([[0.0112, 0], [0.0112, 0.0008], [0, 0.0012]], 24), ...at(0.0145, 0.0055, 0.0211), t - PI / 2).add('hole', turned([[0.006, 0], [0.006, 0.0003], [0, 0.0003]], 20), ...at(0.0145, 0.0055, 0.0218), t - PI / 2);
  k.add('chip', loaf(rounded(0.021, 0.019, 0.0015, 2), 0.0008, 0.0002, 1), ...at(-0.0165, 0.004, 0.0149), t).add('ledR', cyl(0.0009, 0.0006, 8), ...at(-0.0275, 0.018, 0.0151), t + PI / 2);
  k.add([...SHEET.back], new THREE.PlaneGeometry(0.054, 0.036), ...at(0, 0.001, -0.0147), t);
  k.add('red', rbox(0.01, 0.0014, 0.006, 0.0005), ...at(-0.02, 0.0238, 0), t);
}

// Duct: a wing-shaped ring with a rounded lip, and the arms that carry the motor
function duct(k, x, y, z, r, h, what, arms, turn, armMat, n = 40) {
  const w = r * 0.045, lip = [];
  for (let i = 0; i <= 5; i++) { const a = PI * (i / 5); lip.push([r + w * 1.5 - Math.cos(a) * w * 1.5, h / 2 + Math.sin(a) * w * 1.6]); }
  k.add(what, turned([[r + w * 0.5, -h / 2], [r + w * 0.1, -h * 0.2], ...lip, [r + w * 2.4, h * 0.3], [r + w * 1.5, -h * 0.05], [r + w * 1.5, -h / 2], [r + w * 0.5, -h / 2]].reverse(), n), x, y, z);
  const spar = plate([[-r * 0.07, r * 0.18], [-r * 0.034, r * 0.55], [-r * 0.055, r * 1.04], [r * 0.055, r * 1.04], [r * 0.034, r * 0.55], [r * 0.07, r * 0.18]], h * 0.2, [], h * 0.03);
  for (let i = 0; i < arms; i++) k.add(armMat, spar, x, y - h * 0.5, z, 0, turn + (i / arms) * PI * 2);
  k.add(armMat, turned([[0, 0], [r * 0.27, 0], [r * 0.29, h * 0.03], [r * 0.29, h * 0.17], [r * 0.26, h * 0.2], [0, h * 0.2]], 22), x, y - h * 0.5, z);
}

function cinewhoop(spec) {
  const k = new Kit({ trim: { c: 0xc2336f, r: 0.3, m: 0.9 }, tpu: { c: 0xe0447f, r: 0.72, m: 0 }, cap: { c: 0xff5fa2, r: 0.45, m: 0 } }), [lx, lz] = spec.arm, R = spec.duct - 0.004, H = 0.026;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    duct(k, sx * lx, 0.004, sz * lz, R, H, 'duct', 4, PI / 4, 'duct', 44);
    motor(k, sx * lx, -0.0042, sz * lz, 0.0105, 0.0128, 'trim');
    nut(k, sx * lx, -0.005 + 0.0135 * 1.05 + spec.propR * 0.055, sz * lz, 0.0034);
    // ribs outside, a strip of lights round the back or the front, the tabs that bolt it to the plates
    for (let i = 0; i < 16; i++) { const a = (i + 0.5) / 16 * PI * 2; k.add('duct', box(0.0022, H * 0.72, 0.0024), sx * lx + Math.cos(a) * R * 1.075, 0.0025, sz * lz + Math.sin(a) * R * 1.075, 0, -a); }
    const a1 = sz > 0 ? PI * 0.12 : -PI * 0.88;
    k.add('board', new THREE.TorusGeometry(R * 1.083, 0.0016, 5, 34, PI * 0.76), sx * lx, -0.0055, sz * lz, PI / 2, 0, a1, [1, 1, 1.5]);
    for (let i = 0; i < 9; i++) { const a = a1 + PI * 0.76 * (i + 0.5) / 9; k.add(sz > 0 ? 'ledR' : 'ledG', box(0.0014, 0.0026, 0.005), sx * lx + Math.cos(a) * (R * 1.083 + 0.0017), -0.0055, sz * lz + Math.sin(a) * (R * 1.083 + 0.0017), 0, -a); }
    k.add('duct', rbox(0.013, 0.005, 0.013, 0.0012), sx * 0.0165, -0.0065, sz * 0.05); screw(k, sx * 0.0155, 0.0204, sz * 0.055, 0.0023, 1, 'gunmetal'); screw(k, sx * 0.0155, 0.0204, sz * 0.022, 0.0023, 1, 'gunmetal');
  }
  const line = mirror([[0.0125, 0.075], [0.0205, 0.062], [0.0205, 0.018], [0.0145, 0.004], [0.0145, -0.004], [0.0205, -0.018], [0.0205, -0.064], [0.0125, -0.075]]);
  const p = plate(line, 0.002, [slot(0.02, 0.024, 0.036, 0.004), slot(0.02, 0.024, -0.036, 0.004)]);
  k.add('carbon', p, 0, -0.012, 0).add('carbon', p, 0, 0.0184, 0);
  k.add('carbon', plate(rounded(0.022, 0.118, 0.008), 0.0025), 0, -0.0095, 0, 0, PI / 2);
  for (const z of [-0.055, -0.022, 0.022, 0.055]) for (const s of [-1, 1]) standoff(k, s * 0.0155, -0.01, z, 0.0284, 'trim', 0.0024);
  stack(k, -0.0072, 0, 0.0285);
  k.add('board', rbox(0.024, 0.0014, 0.026, 0.0004), 0, -0.006, 0.042).add('gunmetal', rbox(0.02, 0.003, 0.02, 0.0004), 0, -0.0036, 0.042); for (let i = 0; i < 6; i++) k.add('gunmetal', box(0.019, 0.003, 0.001), 0, -0.001, 0.0335 + i * 0.0034);
  for (const s of [-1, 1]) k.add('tpu', rbox(0.0035, 0.025, 0.017, 0.0013), s * 0.0115, 0.0045, -0.066);          // the camera's cradle
  k.add('tpu', rbox(0.026, 0.004, 0.015, 0.0013), 0, -0.0075, -0.065);
  fpvCam(k, 0, 0.0085, -0.07, 1, spec.cam.tilt * PI / 180);
  k.add('tpu', rbox(0.029, 0.021, 0.008, 0.0025, 2), 0, 0.0055, 0.0725).add('tpu', turned([[0.0058, 0], [0.0058, 0.008], [0.0045, 0.01], [0.003, 0.01]], 16), 0, 0.006, 0.0735, 0.4);
  pagoda(k, 0, 0.0145, 0.077, 0.028, 0.4);
  for (const s of [-1, 1]) k.add('white', cyl(0.0008, 0.042, 6), s * 0.0245, 0.018, 0.083, 0.9, 0, -s * 0.9);
  const by = 0.0222;
  k.add('rubber', rbox(0.031, 0.0018, 0.072, 0.0006), 0, by - 0.0009, 0.006);
  lipo(k, 0, by, 0.006, 0.034, 0.03, 0.072, [-0.022, 0.022], 0.0145);
  leads(k, 0.0016, [by + 0.021, 0.04], [by + 0.023, 0.052], [by + 0.01, 0.06], [by + 0.001, 0.056], 0.2, 0.86);
  balance(k, by + 0.024, 0.041, 5, 0.9);
  return { k, cell: 0.0024, propY: -0.005 + 0.0135 * 1.05, prop: 0x3a3f49, pack: { cap: '850', cells: '4S 14.8V 100C', colour: '#1a1c21', accent: '#ff5fa2' } };
}

function whoop(spec) {
  const k = new Kit({ trim: { c: 0x3f7fd6, r: 0.3, m: 0.9 }, frost: { c: 0xe8f0f4, r: 0.28, m: 0, see: true }, frame: { c: 0xdfe6ea, r: 0.42, m: 0 }, canopy: { c: 0xf0357f, r: 0.26, m: 0 }, cap: { c: 0xb9f227, r: 0.45, m: 0 } }), [lx, lz] = spec.arm, R = spec.duct - 0.0022, H = 0.0105;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    duct(k, sx * lx, 0.002, sz * lz, R, H, 'frost', 3, sx > 0 ? (sz > 0 ? PI * 0.75 : PI * 0.25) + PI : (sz > 0 ? PI * 0.25 : PI * 0.75), 'frame');
    k.add('frame', new THREE.TorusGeometry(R * 1.035, 0.00055, 5, 40), sx * lx, 0.002 + H * 0.5 + R * 0.05, sz * lz, PI / 2);          // the thicker lip catches the light
    k.add('frame', new THREE.TorusGeometry(R * 1.05, 0.0005, 4, 40), sx * lx, 0.002 - H * 0.47, sz * lz, PI / 2);
    motor(k, sx * lx, -0.0024, sz * lz, 0.0056, 0.0072, 'trim');
    k.add('steel', cyl(0.0008, 0.0016, 8), sx * lx, -0.0028 + 0.0078 * 1.08 + spec.propR * 0.07, sz * lz);
    k.add('frame', rbox(0.017, 0.0024, 0.0036, 0.0007), sx * 0.0125, -0.0033, sz * 0.0125, 0, sx * sz > 0 ? -PI / 4 : PI / 4);
    for (const o of [-1, 0, 1]) k.add(['red', 'wire', 'white'][o + 1], tube([[sx * (lx - 0.0055), -0.0012, sz * (lz - 0.0055) + o * 0.0006], [sx * 0.018 + o * 0.0005, -0.0015, sz * 0.018], [sx * 0.0125 + o * 0.0005, 0.0015, sz * 0.0125], [sx * 0.0095, 0.0045, sz * 0.0095 + o * 0.0008]], 0.0003, 4, 8));
  }
  for (const [w, l] of [[0.0034, 0.034], [0.034, 0.0034]]) k.add('frame', rbox(w, 0.0052, l, 0.0008), 0, 0.0003, 0);
  for (const s of [-1, 1]) { k.add('frame', rbox(0.0016, 0.0115, 0.034, 0.0006), s * 0.0078, -0.0098, 0.002); }          // the cage the pack slides into
  for (const z of [-0.012, 0.0155]) k.add('frame', rbox(0.0172, 0.0016, 0.0036, 0.0006), 0, -0.0162, z);
  k.add('board', rbox(0.0262, 0.0012, 0.0262, 0.0004), 0, 0.0048, 0, 0, PI / 4).add(SHEET.fc, new THREE.PlaneGeometry(0.0258, 0.0258).rotateX(-PI / 2), 0, 0.0055, 0, 0, PI / 4);
  k.add('steel', rbox(0.0062, 0.0026, 0.0052, 0.0009), -0.0085, 0.0034, 0.0085, 0, PI / 4);
  for (const [x, z] of [[0.0148, 0], [-0.0148, 0], [0, 0.0148], [0, -0.0148]]) { k.add('rubber', cyl(0.0014, 0.0032, 8), x, 0.0048, z); screw(k, x, 0.0064, z, 0.0012); }
  // canopy: a shell pulled up round the camera, with a vent each side
  const shell = new THREE.SphereGeometry(1, 28, 14, 0, PI * 2, 0, PI * 0.5), a = shell.attributes.position;
  for (let i = 0; i < a.count; i++) {
    const x = a.getX(i), y = a.getY(i), z = a.getZ(i), front = Math.max(0, -z), back = Math.max(0, z);
    a.setXYZ(i, x * (0.0108 - 0.0022 * back - 0.0008 * front) * (1 - 0.18 * y), y * (0.0152 + 0.0022 * front - 0.0052 * back * back) + 0.0002, z * (z < 0 ? 0.0165 : 0.0185));
  }
  shell.computeVertexNormals();
  k.add('canopy', shell, 0, 0.0052, 0.0005);
  k.add('canopy', turned([[0.0058, -0.0045], [0.0068, 0.0005], [0.0066, 0.0058], [0.0058, 0.0062], [0.0053, 0.0056], [0.0053, -0.004]], 28), 0, 0.0128, -0.0128, spec.cam.tilt * PI / 180 - PI / 2);
  fpvCam(k, 0, 0.0134, -0.0148, 0.46, spec.cam.tilt * PI / 180);
  for (const s of [-1, 1]) for (let i = 0; i < 3; i++) k.add('hole', rbox(0.0008, 0.0036, 0.0012, 0.0004), s * (0.0098 - i * 0.0004), 0.0108, 0.0012 + i * 0.0027, 0.35, 0, s * 0.32);
  for (const [x, z] of [[0.0113, 0.0005], [-0.0113, 0.0005]]) k.add('canopy', rbox(0.006, 0.0011, 0.0042, 0.0005), x, 0.0062, z);
  // video antenna, receiver whisker, pack underneath
  k.add('wire', cyl(0.00055, 0.024, 6), 0.0026, 0.0245, 0.0152, 0.42).add('cap', turned([[0, 0], [0.0027, 0], [0.0029, 0.0004], [0.0027, 0.0044], [0.002, 0.0052], [0, 0.0054]], 18), 0.0026, 0.0352, 0.02, 0.42);
  k.add('wire', tube([[-0.004, 0.006, 0.014], [-0.006, 0.01, 0.022], [-0.009, 0.013, 0.03]], 0.0003, 4, 8));
  lipo(k, 0, -0.0156, 0.002, 0.0125, 0.0108, 0.052, []);
  for (const [e, m] of [[1, 'red'], [-1, 'wire']]) k.add(m, tube([[e * 0.0022, -0.0095, 0.027], [e * 0.003, -0.0065, 0.034], [e * 0.0026, -0.001, 0.031], [e * 0.002, 0.0035, 0.0165]], 0.00065, 5, 12));
  k.add('white', rbox(0.0062, 0.0036, 0.0055, 0.0005), 0, -0.0035, 0.0335, 0.9);
  return { k, cell: 0.0011, propY: -0.0028 + 0.0078 * 1.08, prop: 0x5aa9ff, clear: 0.2, pack: { cap: '550', cells: '2S 7.6V HV', colour: '#eef1f3', accent: '#f0357f', ink: '#15171c' } };
}

// Something for metal and lenses to reflect: sky, a treeline, grass below, a bright patch for the sun
let env = null, envFor = null;
export function skyReflections(renderer) {
  if (env && envFor === renderer) return env;
  if (!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float')) return null;          // can't be drawn: lamps only
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), new THREE.ShaderMaterial({
    side: THREE.BackSide, vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec3 d; void main(){ vec3 n = normalize(d); float a = atan(n.z, n.x);
      float trees = 0.09 + 0.045 * sin(a * 5.0) + 0.03 * sin(a * 13.0 + 1.0) + 0.016 * sin(a * 31.0);
      vec3 c = n.y > 0.0 ? mix(vec3(1.6, 1.7, 1.8), vec3(0.32, 0.58, 1.0), pow(n.y, 0.55)) : mix(vec3(0.3, 0.34, 0.2), vec3(0.1, 0.12, 0.07), pow(-n.y, 0.5));
      c = mix(c, vec3(0.05, 0.075, 0.035), (1.0 - smoothstep(trees - 0.015, trees + 0.015, n.y)) * smoothstep(-0.03, 0.0, n.y));
      c += vec3(0.7) * smoothstep(0.45, 0.8, sin(a * 2.0 + n.y * 5.0) * 0.5 + 0.5) * smoothstep(0.2, 0.45, n.y) * (1.0 - smoothstep(0.6, 0.95, n.y));
      c += vec3(7.0, 6.2, 5.0) * smoothstep(0.95, 0.99, dot(n, normalize(vec3(-0.5, 0.75, -0.4)))); gl_FragColor = vec4(c, 1.0); }`,
  })));
  const gen = new THREE.PMREMGenerator(renderer);
  env = gen.fromScene(scene, 0.008).texture;
  envFor = renderer;
  gen.dispose();
  scene.children[0].geometry.dispose(); scene.children[0].material.dispose();
  return env;
}

const BUILD = { freestyle5: (s) => fiveInch(s, false), cine5: (s) => fiveInch(s, true), cinewhoop35: cinewhoop, whoop85: whoop };

// Shapes are worked out once per quad and kept (about 2 MB each): the card's copy goes with dispose() and comes back when the
// same quad is drawn again
const SHAPES = new Map();
function shapesOf(key, spec, plain) {
  const id = `${key}${plain ? ' plain' : ''}`;
  if (SHAPES.has(id)) return SHAPES.get(id);
  const { k, cell, ...rest } = (BUILD[key] || BUILD.freestyle5)(spec), parts = k.parts(plain ? 0 : cell);
  const it = { ...rest, parts, props: { 1: propGeometry(spec, -1), [-1]: propGeometry(spec, 1) }, flat: new THREE.CircleGeometry(spec.propR, 40).rotateX(-PI / 2) };
  SHAPES.set(id, it);
  return it;
}

export class DroneModel {
  // plain: for the ghost, which is painted over in one colour
  constructor(key, spec, renderer, plain = false) {
    this.spec = spec;
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);
    const { parts, propY, prop, clear, pack, props: shapes, flat } = shapesOf(key, spec, plain);
    this.mats = materials(renderer ? skyReflections(renderer) : null, sheet(pack), { clear });
    for (const [kind, geo] of Object.entries(parts)) {
      const o = new THREE.Mesh(geo, this.mats[kind]);
      o.receiveShadow = true;
      if (kind === 'clear') o.renderOrder = 2;
      this.body.add(o);
    }
    // sit on the ground where the physics says the quad rests
    this.body.updateMatrixWorld(true);
    const low = new THREE.Box3().setFromObject(this.body).min.y;
    const [lx, lz] = spec.arm;
    const rest = Math.min(spec.body.y - spec.body.r, spec.duct ? -spec.duct * 0.8 : spec.motorY * 0.7 - spec.propR * 0.92);
    this.body.position.y = rest - low;
    const e = this.mats.solid;
    this.mats.prop = new THREE.MeshStandardMaterial({ color: prop, roughness: 0.2, metalness: 0, envMap: e.envMap, envMapIntensity: 0.9, vertexColors: true, transparent: true, opacity: 0.93 });
    this.mats.disc = new THREE.MeshBasicMaterial({ map: blurTexture(), color: new THREE.Color(prop).lerp(new THREE.Color(0xffffff), 0.35), transparent: true, depthWrite: false, side: THREE.DoubleSide, opacity: 0 });
    // the four props share two shapes and one disc
    this.props = [[-lx, -lz, 1], [lx, -lz, -1], [-lx, lz, -1], [lx, lz, 1]].map(([x, z, dir]) => {
      const g = new THREE.Mesh(shapes[dir], this.mats.prop), disc = new THREE.Mesh(flat, this.mats.disc.clone());
      g.receiveShadow = true;
      g.renderOrder = 3; disc.renderOrder = 4;
      g.position.set(x, propY, z); disc.position.set(x, propY + spec.propR * 0.02, z);
      this.body.add(g, disc);
      return { g, disc, dir, a: Math.random() * 6 };
    });
    this.mats.disc.dispose();
  }

  // n: motor speeds 0..1
  spin(n, dt) {
    this.blurred = n.some((v) => v * this.spec.maxRpm > 1500);
    this.props.forEach((p, i) => {
      const rps = (n[i] * this.spec.maxRpm) / 60;
      p.a = (p.a - p.dir * rps * dt * PI * 2) % (PI * 2);
      p.g.rotation.y = p.a;
      const blur = Math.min(1, rps / 45);
      p.g.visible = blur < 0.98;
      p.disc.material.opacity = blur * 0.95;
      p.disc.visible = blur > 0.02;
      p.disc.rotation.y = (p.disc.rotation.y - p.dir * dt * 5) % (PI * 2);          // the ghosts creep round, as they do on film
    });
  }

  dispose() {
    const mats = new Set(Object.values(this.mats));
    this.group.traverse((o) => { o.geometry?.dispose(); if (o.material) mats.add(o.material); });
    for (const m of mats) { if (m.map !== blurTex) m.map?.dispose(); m.dispose(); }
    this.group.removeFromParent();
  }
}
