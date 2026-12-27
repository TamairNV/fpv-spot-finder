// Crowns to fly right up to (simulator only): sprays of leaves at their true size, whatever the tree's proportions, with
// sky showing through and light coming through the leaves. The 3D view's own crowns (trees3d.js) are for looking at from
// further off: they stretch with the tree, which up close reads as spikes, and have a solid middle.
import { sway } from './sway.js';
import * as THREE from 'three';
import { rng, SHAPES } from '../trees3d.js';

const CONIFER = SHAPES.indexOf('conifer');
const OUTLINE = [
  (t) => Math.sqrt(Math.max(0, 1 - Math.pow(Math.abs(t - 0.46) / 0.54, 2.3))),
  (t) => (t < 0.3 ? 0.72 + 0.28 * Math.sin((t / 0.3) * 1.5708) : Math.pow(Math.max(0, 1 - Math.pow((t - 0.3) / 0.7, 2.2)), 0.55)),
  (t) => Math.pow(Math.max(0, 1 - Math.pow(Math.abs(t - 0.38) / (t < 0.38 ? 0.4 : 0.62), 2)), 0.62),
  (t) => (1 - t) * 0.94 + 0.04,
];

// Broad leaves: how far in the middles of the sprays are, so that their tips and not their twigs end where the crown was measured to
const IN = 0.86;

// Fills the same unit space as crownGeometry (y 0..1, radius 1). aLean: a corner's offset from the middle of its spray,
// which boughMaterial() un-stretches.
export function boughGeometry(shape, { sprays = 150, seed = 3 } = {}) {
  const R = rng(seed * 613 + shape * 97), cone = shape === CONIFER, line = OUTLINE[shape];
  if (cone) sprays = Math.round(sprays * 1.5);
  const pos = [], nor = [], uv = [], col = [], lean = [], idx = [];
  const lumps = Array.from({ length: 11 }, () => { const a = R() * 6.283; return [Math.cos(a), Math.sin(a), 0.1 + R() * 0.8, 0.12 + R() * 0.16]; });
  const radius = (a, t) => { let b = 0.76; for (const [x, z, at, k] of lumps) b += k * Math.exp(-((1 - Math.cos(a) * x - Math.sin(a) * z) * 3.4 + ((t - at) * 3) ** 2)); return line(t) * Math.min(1, b); };
  // slim: its sprays are small against its height, so their middles go nearly to the top and the bottom.
  // The underside isn't cut off level: lower boughs hang on one side and are missing on another, and it arches up towards the trunk
  const w1 = shape * 1.9 + 0.4, w2 = shape * 2.7 + 1.3, slim = SHAPES[shape] === 'tall', hang = (a, r) => (slim ? 0.45 : 1) * (0.085 * Math.sin(2 * a + w1) + 0.06 * Math.sin(3 * a + w2) - 0.02 + 0.2 * (1 - Math.min(1, r / 0.6)));
  const n = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < sprays; i++) {
    const f = (i + 0.5) / sprays, inside = !cone && i % 4 === 3;                      // one in four fills the middle
    const t = cone ? 1 - Math.pow(1 - f, 0.6) : 0.05 + 0.9 * f, a = i * 2.39996 + R() * 0.6, r = radius(a, t) * (inside ? 0.25 + R() * 0.35 : cone ? 0.6 : 0.8 + R() * 0.12);
    const x = Math.cos(a) * r * (cone ? 1 : IN), z = Math.sin(a) * r * (cone ? 1 : IN), y = cone ? 0.03 + t * 0.93 : (slim ? 0.01 + t : 0.11 + t * 0.8) + hang(a, r) * (1 - t) ** 2;
    n.set(Math.cos(a) * (0.3 + r), cone ? 0.9 : (t - 0.4) * 1.6, Math.sin(a) * (0.3 + r)).normalize();
    const ox = n.x, oy = n.y, oz = n.z, w = cone ? 0.35 : 1.5;
    n.x += (R() - 0.5) * w; n.y += (R() - 0.5) * w; n.z += (R() - 0.5) * w; n.normalize();
    u.crossVectors(Math.abs(n.y) > 0.95 ? u.set(1, 0, 0) : up, n).normalize(); v.crossVectors(n, u);
    const spin = cone ? 0 : R() * 6.283, c = Math.cos(spin), s = Math.sin(spin), size = (cone ? 0.16 + 0.3 * (1 - t) : 0.2 + R() * 0.09) * (inside ? 1.25 : 1);
    const shade = inside ? 0.34 + 0.2 * t : 0.62 + 0.38 * Math.min(1, 0.15 + t), flip = R() < 0.5 ? -1 : 1, base = pos.length / 3, [cu, cv] = cone ? [0, 0] : R() < 0.5 ? [0, 0.5] : [0.5, 0.5];
    for (const [qx, qy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const ex = (qx * c * (cone ? 0.72 : 1) - qy * s) * size, ey = (qx * s + qy * c) * size, lx = u.x * ex + v.x * ey, ly = u.y * ex + v.y * ey, lz = u.z * ex + v.z * ey;
      lean.push(lx, ly, lz); pos.push(x + lx, y + ly, z + lz);
      const l = Math.hypot(ox + n.x * 0.35 + lx, oy + n.y * 0.35 + 0.2, oz + n.z * 0.35 + lz) || 1;
      nor.push((ox + n.x * 0.35 + lx) / l, (oy + n.y * 0.35 + 0.2) / l, (oz + n.z * 0.35 + lz) / l);
      uv.push(cu + 0.004 + (qx * flip * 0.5 + 0.5) * 0.492, cv + 0.004 + (qy * 0.5 + 0.5) * 0.492); col.push(shade, shade, shade * 0.97);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry();
  for (const [k, a, m] of [['position', pos, 3], ['normal', nor, 3], ['uv', uv, 2], ['color', col, 3], ['aLean', lean, 3]]) g.setAttribute(k, new THREE.Float32BufferAttribute(a, m));
  g.setIndex(idx);
  return g;
}

/** The same crown from fewer sprays, each as much larger: for further off, with the outline it has close to.
 *  pull: how far in the sprays' middles go, so that the larger ones end where the small ones did */
export function thinned(g, share, pull = 1) {
  const every = Math.max(1, Math.round(1 / share)), k = Math.sqrt(every), n = g.attributes.position.count / 4, keep = Array.from({ length: n }, (_, i) => i).filter((i) => i % every === 0), out = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) { const w = a.itemSize * 4, to = new Float32Array(keep.length * w); keep.forEach((i, j) => to.set(a.array.subarray(i * w, i * w + w), j * w)); out.setAttribute(name, new THREE.BufferAttribute(to, a.itemSize)); }
  const p = out.attributes.position.array, l = out.attributes.aLean.array; for (let q = 0; q < p.length; q++) { const mid = p[q] - l[q], up = q % 3 === 1; l[q] *= k; p[q] = (up ? 0.5 + (mid - 0.5) * (1 + pull) / 2 : mid * pull) + l[q]; }
  out.setIndex(keep.flatMap((_, j) => Array.from(g.index.array.slice(0, 6), (v) => v + j * 4))); out.computeBoundingSphere();
  return out;
}

// Two sprays of broad leaves on their twigs, a fir bough and a bush's sprig. Near-white: the tree's own colour multiplies it.
export function sprayTexture(size = 1024) {
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const g = cv.getContext('2d'), H = size / 2, R = rng(77);
  g.lineCap = 'round';
  const leaf = (x, y, l, a, sh) => {
    g.save(); g.translate(x, y); g.rotate(a);
    g.fillStyle = `rgb(${sh * 0.98 | 0},${sh | 0},${sh * 0.8 | 0})`;
    g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(l * 0.3, -l * 0.42, l * 0.75, -l * 0.3, l, 0); g.bezierCurveTo(l * 0.75, l * 0.3, l * 0.3, l * 0.42, 0, 0); g.fill();
    g.strokeStyle = `rgba(${sh * 0.72 | 0},${sh * 0.78 | 0},${sh * 0.55 | 0},.7)`; g.lineWidth = size / 1100; g.beginPath(); g.moveTo(0, 0); g.lineTo(l * 0.9, 0); g.stroke();
    g.restore();
  };
  for (const [cx, cy, l0, many] of [[0, 0, 0.052, 1], [H, 0, 0.038, 1.5]]) {
    g.save(); g.beginPath(); g.rect(cx + 2, cy + 2, H - 4, H - 4); g.clip();
    // a branch: one bent stem, twigs left and right of it that reach furthest halfway up, each with a fork
    const stem = [cx + H * 0.45, cy + H * 0.95, -1.5708, H * 0.86, 0.24], twigs = [stem], n = Math.round(15 * many);
    const along = ([x, y, a, len, b], f) => [x + Math.cos(a + b * f * 0.5) * len * f, y + Math.sin(a + b * f * 0.5) * len * f, a + b * f];
    for (let k = 0; k < n; k++) {
      const f = 0.04 + (0.92 * (k + R() * 0.6)) / n, side = k % 2 ? 1 : -1, [x0, y0, a0] = along(stem, f);
      const t = [x0, y0, a0 + side * (1.05 - 0.45 * f + (R() - 0.5) * 0.3), H * (0.13 + 0.33 * Math.sin(3.1416 * Math.min(1, 0.12 + f * 0.86))) * (0.85 + R() * 0.3), -side * (0.15 + R() * 0.4)], m = 0.3 + R() * 0.3, [x1, y1, a1] = along(t, m);
      twigs.push(t, [x1, y1, a1 + (R() < 0.5 ? 0.7 : -0.7), t[3] * 0.55, t[4]]);
    }
    for (const [x0, y0, a, len, b] of twigs) { g.strokeStyle = 'rgb(126,110,84)'; g.lineWidth = len > H * 0.8 ? size / 330 : size / 560; g.beginPath(); g.moveTo(x0, y0); for (let q = 1; q <= 6; q++) { const f = q / 6; g.lineTo(x0 + Math.cos(a + b * f * 0.5) * len * f, y0 + Math.sin(a + b * f * 0.5) * len * f); } g.stroke(); }
    const all = [];
    for (const [x0, y0, a, len, b] of twigs) for (let q = 1; q <= 15; q++) { const f = q / 15, side = q % 2 ? 1 : -1; all.push([x0 + Math.cos(a + b * f * 0.5) * len * f, y0 + Math.sin(a + b * f * 0.5) * len * f, H * l0 * (1.25 - f * 0.4) * (0.8 + R() * 0.45), a + b * f + side * (0.5 + R() * 0.7)]); }
    all.sort(() => R() - 0.5).forEach(([x, y, l, a], q) => leaf(x, y, l, a, 140 + (q / all.length) * 80 + R() * 35));
    g.restore();
  }
  g.save(); g.beginPath(); g.rect(2, H + 2, H - 4, H - 4); g.clip();
  // a spruce bough seen flat: a stem, side twigs that shorten towards the tip, every one a brush of needles with air between them
  const twig = (x, y, a, l, w) => {
    g.strokeStyle = 'rgb(104,84,62)'; g.lineWidth = w; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l * 0.94, y + Math.sin(a) * l * 0.94); g.stroke();
    for (let q = 0, m = Math.ceil(l / (size / 520)); q < m; q++) {
      const f = q / m, px = x + Math.cos(a) * l * f, py = y + Math.sin(a) * l * f, tip = 0.55 + 0.45 * f;
      for (const side of [-1, 1]) {
        const b = a + side * (0.95 - 0.55 * f + (R() - 0.5) * 0.4), n = H * 0.032 * (0.75 + R() * 0.5) * (f > 0.9 ? 0.8 : 1), sh = (118 + R() * 82) * tip + 38 | 0;
        g.strokeStyle = `rgb(${sh * 0.93 | 0},${sh},${sh * 0.9 | 0})`; g.lineWidth = size / 560; g.beginPath(); g.moveTo(px, py); g.lineTo(px + Math.cos(b) * n, py + Math.sin(b) * n); g.stroke();
      }
    }
  };
  for (let k = 0; k < 15; k++) for (const side of [-1, 1]) {
    const f = (k + (side > 0 ? 0.5 : 0) + R() * 0.3) / 15.5, y = H * (1.94 - 0.84 * f), l = H * 0.45 * Math.pow(1 - f, 0.72) * (0.8 + R() * 0.25), a = -Math.PI / 2 + side * (1.12 - 0.35 * f);
    if (l < H * 0.03) continue;
    twig(H / 2, y, a, l, size / 420);
    for (const m of l > H * 0.2 ? [0.4, 0.66] : l > H * 0.1 ? [0.5] : []) for (const s2 of [-1, 1]) twig(H / 2 + Math.cos(a) * l * m, y + Math.sin(a) * l * m, a + s2 * 0.75, l * 0.36 * (1.1 - m * 0.5), size / 620);
  }
  twig(H / 2, H * 1.95, -Math.PI / 2, H * 0.89, size / 170);
  g.restore();
  // a bush's sprig (bushes.js): few leaves, big in the picture, so they're still leaves from a way off; solid in the middle
  g.save(); g.beginPath(); g.rect(H + 2, H + 2, H - 4, H - 4); g.clip();
  g.fillStyle = 'rgb(112,122,86)'; g.beginPath(); g.arc(H * 1.5, H * 1.5, H * 0.24, 0, 6.3); g.fill();
  const sprig = [];
  for (let k = 0; k < 9; k++) {
    const a = k * 0.698 + (R() - 0.5) * 0.5, len = H * (0.3 + R() * 0.1);
    g.strokeStyle = 'rgb(104,88,62)'; g.lineWidth = size / 260; g.beginPath(); g.moveTo(H * 1.5, H * 1.5); g.lineTo(H * 1.5 + Math.cos(a) * len, H * 1.5 + Math.sin(a) * len); g.stroke();
    for (let q = 1; q <= 8; q++) { const f = q / 8; sprig.push([f + R() * 0.3, H * 1.5 + Math.cos(a) * len * f, H * 1.5 + Math.sin(a) * len * f, H * 0.125 * (1.1 - 0.35 * f) * (0.8 + R() * 0.4), a + (q === 8 ? 0 : (q % 2 ? 1 : -1) * (0.55 + R() * 0.6))]); }
  }
  for (let k = 0; k < 46; k++) { const a = R() * 6.283, d = Math.sqrt(R()) * H * 0.2; sprig.push([1.5 + R(), H * 1.5 + Math.cos(a) * d, H * 1.5 + Math.sin(a) * d, H * 0.1, R() * 6.283]); }          // nothing bare in the middle
  sprig.sort((a, b) => b[0] - a[0]).forEach(([, x, y, l, a], q) => leaf(x, y, l, a, 122 + (q / sprig.length) * 82 + R() * 40));
  g.restore();
  const im = g.getImageData(0, 0, size, size), d = im.data;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 8) { d[i] = 176; d[i + 1] = 184; d[i + 2] = 142; }          // or the edges darken with distance
  const flipped = new Uint8Array(d.length), row = size * 4;
  for (let y = 0; y < size; y++) flipped.set(d.subarray(y * row, (y + 1) * row), (size - 1 - y) * row);
  const t = new THREE.DataTexture(flipped, size, size, THREE.RGBAFormat);
  t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
  return t;
}

// Three numbers a dot, nothing to do with each other: ragged edges and light and shade for leaves too small to see. One for the whole page, kept
let dots = null;
function tufts() {
  if (dots) return dots;
  const R = rng(31), px = new Uint8Array(64 * 64 * 4); for (let k = 0; k < px.length; k++) px[k] = R() * 256;
  dots = new THREE.DataTexture(px, 64, 64); dots.wrapS = dots.wrapT = THREE.RepeatWrapping; dots.magFilter = dots.minFilter = THREE.LinearFilter; dots.needsUpdate = true;
  return dots;
}

/** Crowns too far off for single leaves, on top of leafLight(): clumps lit and gaps dark by where they are, or their big cards read
 *  as folded paper, and the near trees' depth of green. tint: how light the picture itself is against a spray's.
 *  blurred: only where the leaves in the picture have run together. through: sun coming through the leaves, as it does close up
 *  (boughMaterial), or a tree in the light turns black when you get further off: [always, against the sun] */
export function tufted(mat, tint = 0.8, blurred = false, through = null) {
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey?.() ?? '';
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r); if (blurred) sh.uniforms.uTufts = { value: tufts() };
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vTuft;')
      .replace('#include <fog_vertex>', `#include <fog_vertex>
        vTuft = transformed;
        #ifdef USE_INSTANCING
          vTuft = (instanceMatrix * vec4(vTuft, 1.0)).xyz;
        #endif`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
        varying vec3 vTuft;
        float tfHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
        float tfNoise(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); vec2 e = vec2(0.0, 1.0);
          return mix(mix(mix(tfHash(i), tfHash(i + e.yxx), f.x), mix(tfHash(i + e.xyx), tfHash(i + e.yyx), f.x), f.y),
            mix(mix(tfHash(i + e.xxy), tfHash(i + e.yxy), f.x), mix(tfHash(i + e.xyy), tfHash(i + e.yyy), f.x), f.y), f.z); }${blurred ? `
        uniform sampler2D uTufts;
        vec3 tfOwn = vec3(0.5); float tfPuff = 0.0;` : ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        { float fw = length(fwidth(vTuft)), big = tfNoise(vTuft * 0.75), mid = tfNoise(vTuft * 2.4 + 17.0), fine = 1.0 - smoothstep(0.3, 0.9, fw);
          if (fine > 0.0) mid = mix(mid, mid * 0.45 + 0.55 * tfNoise(vTuft * 6.5 + 40.0), fine);
          float clumps = (0.6 + 0.8 * big) * mix(0.3 + 1.35 * mid, 1.0, smoothstep(0.7, 2.2, fw));
          diffuseColor.rgb *= ${tint.toFixed(2)} * ${blurred ? 'mix(1.0, clumps, smoothstep(0.05, 0.2, fw))' : 'clumps'};
          ${blurred ? `// leaves smaller than a dot: what's left of a spray is a flat branch with a clean edge, torn paper. A round tuft with a ragged one instead
          tfPuff = smoothstep(0.018, 0.075, fw) * step(0.5, vMapUv.y);          // not a fir's boughs
          if (tfPuff > 0.0) {
            float at = clamp(log2(length(fwidth(vMapUv)) * 260.0), 0.0, 5.0), lv = floor(at), w = at - lv; vec2 q = vMapUv * 170.0 * exp2(-lv);          // three sizes at once, the smallest about two dots wide
            tfOwn = textureLod(uTufts, q / 64.0, 0.0).rgb * 0.5 * (1.0 - w) * (1.0 - w) + textureLod(uTufts, q / 128.0 + 0.11, 0.0).rgb * (0.5 + w - w * w) + textureLod(uTufts, q / 256.0 + 0.23, 0.0).rgb * 0.5 * w * w;
            diffuseColor.a = mix(diffuseColor.a, 0.98 - 2.1 * length(fract(vMapUv * 2.0) - 0.5) + (tfOwn.x - 0.5) * 2.2, tfPuff);
          }` : ''} }`);
    if (blurred) sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (tfPuff > 0.0) normal = normalize(normal + (tfOwn - 0.5) * 2.0 * tfPuff);`);
    if (through) sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `#if NUM_DIR_LIGHTS > 0
          outgoingLight += diffuseColor.rgb * vec3(1.0, 1.0, 0.15) * directionalLights[0].color * (${through[0].toFixed(3)} + ${through[1].toFixed(3)} * (0.5 - 0.5 * dot(normalize(vViewPosition), directionalLights[0].direction)));
        #endif
        #include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => `${key}|tufted${tint}${blurred}${through || ''}`;
  mat.needsUpdate = true;
  return mat;
}

export function boughMaterial(map, { bush = false } = {}) {
  const mat = new THREE.MeshStandardMaterial({ map, vertexColors: true, alphaTest: 0.5, alphaToCoverage: true, side: THREE.DoubleSide, roughness: 0.78 });
  mat.customProgramCacheKey = () => (bush ? 'spotter-bushes' : 'spotter-boughs');
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\nattribute vec3 aLean;${bush ? '\nattribute float aRank;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 bs = max(vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)), 1e-4);          // some are hidden by a scale of nothing
          ${bush ? `// further off: a quarter of the sprigs, each wider
          float keep = 1.0 - 0.72 * smoothstep(16.0, 60.0, distance(cameraPosition, (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz));
          transformed += aLean * (clamp(mix(bs.x, bs.y, 0.3), 0.8, 2.0) * clamp((keep - aRank) * 12.0, 0.0, 1.0) / sqrt(keep) / bs - 1.0);`
    : 'transformed += aLean * (clamp(mix(bs.x, bs.y * 0.5, 0.3), 0.8, 5.5) / bs - 1.0);'}
        #endif`);
    // the crown leans, each spray nods on its own twig
    sway(sh, '(0.05 + 0.6 * position.y * position.y) * gust * min(1.0, bs.y / 9.0)', `
          float own = dot(position - aLean, vec3(17.0, 9.0, 23.0)) + at.x;
          mvPosition.xyz += vec3(sin(t * 5.1 + own), sin(t * 6.3 + own * 1.7), cos(t * 4.4 + own)) * uWind.z * (0.35 + 0.65 * gust) * 0.055 * min(1.0, length(aLean) * 5.0);`);
    sh.fragmentShader = sh.fragmentShader
      // Close up no two leaves are alike: the ones underneath darker and bluer, the ones on top yellower, every sprig caught by the light its own way
      .replace('#include <color_fragment>', `#include <color_fragment>
        float lfNear = 1.0 - smoothstep(4.0, 18.0, length(vViewPosition));
        #ifdef USE_MAP
        if (lfNear > 0.0) {
          float lfTop = clamp((sampledDiffuseColor.g - 0.2) / 0.62, 0.0, 1.0);
          vec3 lf = diffuseColor.rgb * mix(vec3(0.40, 0.48, 0.46), vec3(0.94, 0.95, 0.90), lfTop);
          diffuseColor.rgb = mix(diffuseColor.rgb, max(vec3(0.0), mix(vec3(dot(lf, vec3(0.3, 0.6, 0.1))), lf, 1.04)), lfNear);
        }
        #endif`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        normal = normalize(vNormal);
        vec3 lfFace = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)) + vec3(0.0, 0.0, 1e-9));
        if (lfNear > 0.0) { normal = normalize(normal + lfFace * sign(dot(lfFace, normal)) * 0.75 * lfNear); }`)
      .replace('#include <alphatest_fragment>', `{ vec2 px = fwidth(vMapUv) * 1024.0; float far = clamp(log2(max(1.0, max(px.x, px.y))) * 0.085, 0.0, 0.34);
          float al = (diffuseColor.a - 0.5 + far) / max(fwidth(diffuseColor.a), 0.001) + 0.5;
          // a spray seen edge-on is a streak: leave it out, there are others behind it
          al = min(al, 1.0) * smoothstep(0.1, 0.32, abs(dot(normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition))), normalize(vViewPosition))));
          if (al < 0.1) discard; diffuseColor.a = min(al, 1.0); }`)
      .replace('#include <opaque_fragment>', `#if NUM_DIR_LIGHTS > 0
          { float through = pow(max(dot(-normalize(vViewPosition), directionalLights[0].direction), 0.0), 3.0);      // sun behind the leaf
            outgoingLight += diffuseColor.rgb * vec3(1.0, 1.05, 0.55) * directionalLights[0].color * (0.05 + 0.22 * through); }
        #endif
        #include <opaque_fragment>`);
  };
  return mat;
}
