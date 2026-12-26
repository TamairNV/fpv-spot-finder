// What the ground is made of, close to: one small repeating picture with a layer each for grass (red), tarmac (green) and
// bare earth (blue), and grass seen from further off (alpha): tufts and clumps, no blades, which would be scratches a metre long. Each averages 0.5, so far away it disappears by itself. Drawn here, not downloaded.
import * as THREE from 'three';
import { rng } from '../trees3d.js';

export function grainPixels(S = 512) {
  const R = rng(9), layers = [0, 1, 2, 3].map(() => new Float32Array(S * S)), [grass, tar, soil, turf] = layers;
  const at = (x, y) => (((y % S) + S) % S) * S + (((x % S) + S) % S);
  const clouds = (out, cells, k) => { const g = Float32Array.from({ length: cells * cells }, () => R() - 0.5), f = cells / S, s = (t) => t * t * (3 - 2 * t);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const u = x * f, v = y * f, i = Math.floor(u), j = Math.floor(v), a = s(u - i), b = s(v - j), q = (p, r) => g[(r % cells) * cells + (p % cells)]; out[y * S + x] += k * ((q(i, j) * (1 - a) + q(i + 1, j) * a) * (1 - b) + (q(i, j + 1) * (1 - a) + q(i + 1, j + 1) * a) * b); } };
  clouds(grass, 7, 0.5); clouds(grass, 23, 0.35);
  for (let n = 0; n < S * S / 22; n++) {            // blades, later ones on top
    let x = R() * S, y = R() * S; const a = R() * 6.283, l = S * (0.012 + R() * 0.022), dx = Math.cos(a), dy = Math.sin(a), shade = (R() - 0.42) * 1.1;
    for (let q = 0; q < l; q++) { const k = at(Math.floor(x), Math.floor(y)); grass[k] = grass[k] * 0.25 + shade * (0.55 + 0.6 * q / l); x += dx; y += dy; }
  }
  clouds(tar, 5, 0.3);
  for (let k = 0; k < S * S; k++) tar[k] += (R() - 0.5) * 0.55;
  for (let n = 0; n < S * S / 60; n++) { const k = Math.floor(R() * S * S); tar[k] += R() < 0.5 ? 0.9 : -0.8; tar[at(k % S + 1, Math.floor(k / S))] += R() * 0.4; }
  clouds(soil, 6, 0.7); clouds(soil, 19, 0.5); clouds(soil, 61, 0.45);
  for (let k = 0; k < S * S; k++) soil[k] += (R() - 0.5) * 0.3;
  for (let n = 0; n < S * 2.2; n++) {               // stones: lit from one side
    const x = R() * S, y = R() * S, r = 1 + R() ** 3 * S * 0.012, b = R() * 0.5;
    for (let j = -Math.ceil(r); j <= r; j++) for (let i = -Math.ceil(r); i <= r; i++) if (i * i + j * j <= r * r) soil[at(Math.floor(x + i), Math.floor(y + j))] = b - 0.6 * (i + j) / (r * 1.4);
  }
  clouds(turf, 9, 0.10); clouds(turf, 31, 0.16); clouds(turf, 79, 0.28); clouds(turf, 171, 0.40);
  for (let n = 0; n < S * S / 45; n++) {            // tufts: a lighter top, a little shade on one side of the foot
    const x = R() * S, y = R() * S, r = S * (0.003 + 0.007 * R() ** 2), k = 0.10 + 0.30 * R(), c = Math.ceil(r * 1.5);
    for (let j = -c; j <= c; j++) for (let i = -c; i <= c; i++) { const d = (i * i + j * j) / (r * r); if (d < 2.2) turf[at(Math.floor(x + i), Math.floor(y + j))] += k * ((1 - d / 2.2) ** 2 - 0.45 * Math.max(0, (i + j) / (r * 2)) * (1 - d / 2.2)); }
  }
  const px = new Uint8Array(S * S * 4);
  layers.forEach((l, c) => {
    let m = 0, d = 0; for (const v of l) m += v; m /= l.length; for (const v of l) d += (v - m) ** 2; d = Math.sqrt(d / l.length) || 1;
    for (let k = 0; k < l.length; k++) px[k * 4 + c] = Math.max(0, Math.min(255, Math.round(127.5 + ((l[k] - m) / d) * 42)));
  });
  return px;
}

let shared = null;
/** One for the whole page, kept: 1.4 MB on the card */
export function grain() {
  if (shared) return shared;
  const S = 512, t = new THREE.DataTexture(grainPixels(S), S, S);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return (shared = t);
}
