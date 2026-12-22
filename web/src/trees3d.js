// Trees that look like trees, at the size the LiDAR measured. A crown is a dark leafy core with cards of
// leaves round it, lit as one soft volume (every card's normal points out of the crown, not off the card).
// One unit crown is 1 in radius and runs from y = 0 (underside) to 1 (top), so scaling an instance by
// (radius, height - underside, radius) keeps the measured outline exactly.
//
// Full crowns are instanced by shape. Budgeted crowns share one mesh with a profile per instance.
import * as THREE from 'three';
import { allocateFullTrees } from './detailbudget.js';

export const SHAPES = ['round', 'domed', 'tall', 'conifer'];
const CONIFER = 3;

// small repeatable random numbers: the same tree looks the same every time
export function rng(seed) {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Which crown shape a tree gets. `kind` is what the data says (0 broadleaf, 1 conifer); without it we
// don't pretend to know, so nothing is drawn as a conifer.
export function shapeOf({ h, r, c = 0 }, kind, rnd) {
  if (kind === 1) return CONIFER;
  const slender = (h - c) / Math.max(0.5, 2 * r);
  if (slender > 1.5) return 2;
  return rnd < 0.5 ? 0 : 1;
}

// Crown outline: radius (0..1) at height t (0 underside .. 1 top)
const PROFILE = [
  (t) => Math.pow(Math.max(0, 1 - Math.pow(Math.abs(t - 0.46) / 0.54, 2.3)), 0.5),
  (t) => (t < 0.3 ? 0.72 + 0.28 * Math.sin((t / 0.3) * Math.PI / 2) : Math.pow(Math.max(0, 1 - Math.pow((t - 0.3) / 0.7, 2.2)), 0.55)),
  (t) => Math.pow(Math.max(0, 1 - Math.pow(Math.abs(t - 0.38) / (t < 0.38 ? 0.4 : 0.62), 2)), 0.62),
  (t) => (1 - t) * 0.94 + 0.04,
];

// Atlas cells (u, v of the corner, size 0.5): broad leaves, fine leaves, needles, solid leaf mass for cores
const CELL = { broad: [0, 0.5], fine: [0.5, 0.5], needle: [0, 0], solid: [0.5, 0] };
const LEAF = ['broad', 'broad', 'fine', 'needle'];

export function crownGeometry(shape, { cards = 46, seed = 1 } = {}) {
  const R = rng(seed * 977 + shape * 131), prof = PROFILE[shape], cone = shape === CONIFER;
  const pos = [], nor = [], uv = [], col = [], idx = [], solid = [];
  // boughs: the lumps that give a crown its outline
  const lumps = Array.from({ length: cone ? 0 : 9 }, () => {
    const a = R() * 6.283, t = 0.12 + R() * 0.75;
    return { x: Math.cos(a), z: Math.sin(a), t, k: 0.1 + R() * 0.12 };
  });
  const radius = (a, t) => {
    let r = prof(t);
    if (cone) return r * (0.82 + 0.18 * Math.abs(Math.sin(t * 19 + Math.sin(a * 3) * 0.6)));
    let b = 0;
    for (const l of lumps) {
      const d = (Math.cos(a) * l.x + Math.sin(a) * l.z), dt = (t - l.t) * 2.6;
      b += l.k * Math.exp(-((1 - d) * 3.2 + dt * dt * 2));
    }
    return r * (0.8 + b);
  };
  const push = (x, y, z, nx, ny, nz, u, v, ao) => {
    const l = Math.hypot(nx, ny, nz) || 1;
    pos.push(x, y, z); nor.push(nx / l, ny / l, nz / l); uv.push(u, v); col.push(ao, ao, ao);
    return pos.length / 3 - 1;
  };

  // the core: closed, so a crown is never see-through from afar when small leaves blur away
  const ringN = cone ? 8 : 9, segN = cone ? 9 : 10, inset = cone ? 0.7 : 0.8;
  const su = CELL.solid[0] + 0.02, sv = CELL.solid[1] + 0.02, sw = 0.46;
  for (let i = 0; i <= ringN; i++) {
    const t = 0.05 + (i / ringN) * 0.89;
    for (let j = 0; j <= segN; j++) {
      const a = (j % segN) / segN * 6.283, r = i === 0 || i === ringN ? 0 : radius(a, t) * inset;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      solid.push([x, t, z, 0, 0]);
      push(x, t, z, x, (t - 0.42) * 1.3 + (i === ringN ? 1 : i === 0 ? -1 : 0), z,
        su + (j / segN) * sw, sv + (i / ringN) * sw, 0.5 + 0.35 * t);
    }
  }
  for (let i = 0; i < ringN; i++) {
    for (let j = 0; j < segN; j++) {
      const p = i * (segN + 1) + j, q = p + segN + 1;
      if (i > 0) idx.push(p, q, p + 1);
      if (i < ringN - 1) idx.push(p + 1, q, q + 1);
    }
  }

  // leaf cards, spread evenly over the crown (golden angle), leaning at random
  const [cu, cv] = CELL[LEAF[shape]];
  const n = new THREE.Vector3(), a1 = new THREE.Vector3(), a2 = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < cards; i++) {
    const f = (i + 0.5) / cards;
    // more cards where the crown is wide
    const t = cone ? 1 - Math.pow(1 - f, 0.62) : 0.08 + 0.86 * f;
    const a = i * 2.39996 + R() * 0.5, r = radius(a, t) * (cone ? 0.62 : 0.84);
    p.set(Math.cos(a) * r, t, Math.sin(a) * r);
    if (cone) n.set(Math.cos(a), 0.9, Math.sin(a));   // boughs lie nearly flat and droop outwards
    else n.set(Math.cos(a) * r, (t - 0.42) * 1.5, Math.sin(a) * r);
    n.normalize();
    const out = n.clone();
    n.x += (R() - 0.5) * (cone ? 0.35 : 1.1); n.y += (R() - 0.5) * (cone ? 0.2 : 1.1); n.z += (R() - 0.5) * (cone ? 0.35 : 1.1);
    n.normalize();
    a1.crossVectors(Math.abs(n.y) > 0.95 ? a1.set(1, 0, 0) : up, n).normalize();
    a2.crossVectors(n, a1);
    const spin = cone ? 0 : R() * 6.283, c = Math.cos(spin), s = Math.sin(spin);
    const size = cone ? 0.2 + 0.34 * (1 - t) : 0.32 + R() * 0.12;
    const sy = cone ? 1.25 : 1;
    const ao = 0.72 + 0.28 * Math.min(1, 0.25 + t);
    solid.push([p.x, p.y, p.z, 0.8 * size * Math.hypot(a1.x, a1.z), 0.8 * size * 0.62 * Math.abs(a2.y)]);
    const base = pos.length / 3, flip = R() < 0.5;
    for (const [qx, qy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const ex = (qx * c - qy * s) * size, ey = (qx * s + qy * c) * size * sy;
      const x = p.x + a1.x * ex + a2.x * ey, y = p.y + (a1.y * ex + a2.y * ey) * 0.62, z = p.z + a1.z * ex + a2.z * ey;
      // the light sees one round crown, slightly broken up by the card's own lean
      push(x, y, z, out.x + n.x * 0.25 + x * 0.3, out.y + n.y * 0.25 + 0.15, out.z + n.z * 0.25 + z * 0.3,
        cu + 0.01 + ((flip ? -qx : qx) * 0.5 + 0.5) * 0.48, cv + 0.01 + (qy * 0.5 + 0.5) * 0.48, ao);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  // Fit to the unit crown: what the LiDAR measured is what gets drawn. Measured on the leaves, not on the
  // clear corners of their cards, which may stick out a little.
  let rr = 0, ymin = Infinity, ymax = -Infinity;
  for (const [x, y, z, lx, ly] of solid) {
    rr = Math.max(rr, Math.hypot(x, z) + lx); ymin = Math.min(ymin, y - ly); ymax = Math.max(ymax, y + ly);
  }
  for (let i = 0; i < pos.length; i += 3) {
    pos[i] /= rr; pos[i + 2] /= rr;
    pos[i + 1] = (pos[i + 1] - ymin) / (ymax - ymin);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}

// Trunk: y 0 (ground) to 1 (well inside the crown), radius 1 at breast height, flared foot, five boughs
// that start at 0.62 and reach into the crown.
export function trunkGeometry({ cheap = false } = {}) {
  if (cheap) {
    const g = new THREE.BufferGeometry();
    // Two crossed tapered panels reach from the flared foot into the crown.
    g.setAttribute('position', new THREE.Float32BufferAttribute([
      -1.7, 0, 0, 1.7, 0, 0, 0.2, 1, 0, -0.2, 1, 0,
      0, 0, 1.7, 0, 0, -1.7, 0, 1, -0.2, 0, 1, 0.2,
    ], 3));
    g.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    g.computeVertexNormals();
    return g;
  }
  const pos = [], nor = [], idx = [], R = rng(7);
  const tube = (pts, rad, seg) => {
    const base = pos.length / 3, d = new THREE.Vector3(), s = new THREE.Vector3(), t = new THREE.Vector3();
    pts.forEach((p, i) => {
      d.subVectors(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(0, i - 1)]);
      d.y *= 12; d.normalize();   // the trunk is stretched about this much, so the ring stays square to it
      s.set(1, 0, 0).addScaledVector(d, -d.x).normalize(); t.crossVectors(d, s);
      for (let j = 0; j < seg; j++) {
        const a = j / seg * 6.283, c = Math.cos(a), q = Math.sin(a);
        const nx = s.x * c + t.x * q, ny = s.y * c + t.y * q, nz = s.z * c + t.z * q;
        pos.push(p.x + nx * rad[i], p.y + ny * rad[i] / 12, p.z + nz * rad[i]); nor.push(nx, ny, nz);
      }
    });
    for (let i = 0; i < pts.length - 1; i++) {
      for (let j = 0; j < seg; j++) {
        const a = base + i * seg + j, b = base + i * seg + (j + 1) % seg;
        idx.push(a, a + seg, b, b, a + seg, b + seg);
      }
    }
  };
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  tube([V(0, 0, 0), V(0, 0.07, 0), V(0.12, 0.4, 0.05), V(0.05, 0.72, 0.15), V(0, 1, 0)], [1.7, 1.05, 0.86, 0.62, 0.2], 6);
  for (let i = 0; i < 5; i++) {
    const a = i * 1.2566 + R() * 0.7, y = 0.6 + i * 0.055, l = 4.5 + R() * 3;
    tube([V(0.05, y, 0.1), V(Math.cos(a) * l * 0.5, y + 0.1, Math.sin(a) * l * 0.5), V(Math.cos(a) * l, y + 0.24, Math.sin(a) * l)], [0.42, 0.28, 0.08], 4);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

// Two staggered rings and two poles give the four silhouettes the same topology.
// Each profile gives the height and radius of each ring within the measured crown.
export const CROWN_RINGS = [
  [0.34, 1, 0.70, 0.88], // round
  [0.10, 0.88, 0.47, 1], // domed
  [0.26, 0.92, 0.57, 1], // tall
  [0, 1, 0.43, 0.56],    // conifer
];

export function cheapCrownGeometry() {
  const pos = [0, 0, 0], norm = [0, -1, 0], uv = [0.75, 0.03], color = [0.83, 0.83, 0.83], idx = [];
  for (let ring = 0; ring < 2; ring++) {
    const y = (ring + 1) / 3, shade = 0.88 + y * 0.12;
    for (let j = 0; j < 4; j++) {
      const a = (j + ring * 0.5) * Math.PI / 2, x = Math.cos(a), z = Math.sin(a);
      pos.push(x, y, z);
      norm.push(x, ring ? 0.4 : -0.3, z);
      uv.push(0.75 + x * 0.19, 0.04 + (1 + z) * (ring ? 0.19 : 0.1));
      color.push(shade, shade, shade);
    }
  }
  pos.push(0, 1, 0); norm.push(0, 1, 0); uv.push(0.75, 0.47); color.push(1, 1, 1);
  for (let j = 0; j < 4; j++) {
    const a = 1 + j, b = 1 + (j + 1) % 4, c = a + 4, d = b + 4;
    idx.push(0, a, b, a, c, b, b, c, d, c, 9, d);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  g.setIndex(idx);
  // Both rings can move along the height in the shader.
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.5, 0), Math.hypot(1, 0.5));
  return g;
}

export function applyCrownProfile(mat) {
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey();
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aCrownProfile;')
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        if (position.y > 0.0 && position.y < 1.0) {
          vec2 ring = position.y < 0.5 ? aCrownProfile.xy : aCrownProfile.zw;
          transformed.y = ring.x;
          transformed.xz *= ring.y;
        }`);
  };
  mat.customProgramCacheKey = () => `${key}|crown-profile`;
  mat.needsUpdate = true;
}

// The leaves, drawn once: four cells of near-white leaves (the tree's own colour multiplies them)
export function leafAtlas(size = 512) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d'), half = size / 2, R = rng(42);
  const cell = ([u, v]) => [u * size, (0.5 - v) * size];   // canvas y runs down
  const leaf = (x, y, l, w, a, shade) => {
    g.save(); g.translate(x, y); g.rotate(a);
    g.fillStyle = `rgb(${shade * 0.97 | 0},${shade | 0},${shade * 0.86 | 0})`;
    g.beginPath(); g.moveTo(-l, 0); g.quadraticCurveTo(0, -w, l, 0); g.quadraticCurveTo(0, w, -l, 0); g.fill(); g.restore();
  };
  const spray = (at, n, l, w, reach) => {
    const [x0, y0] = cell(at);
    g.save(); g.beginPath(); g.rect(x0, y0, half, half); g.clip();
    for (let i = 0; i < n; i++) {
      const f = i / n, a = R() * 6.283;
      const lump = 0.72 + 0.28 * Math.sin(a * 5 + 1) * Math.cos(a * 2);   // a ragged edge, not a disc
      const d = Math.sqrt(R()) * reach * half * lump * (1 - f * 0.15);
      leaf(x0 + half / 2 + Math.cos(a) * d, y0 + half / 2 + Math.sin(a) * d, l * half * (0.7 + R() * 0.6), w * half, R() * 6.283, 165 + f * 62 + R() * 28);
    }
    g.restore();
  };
  spray(CELL.broad, 330, 0.05, 0.05, 0.45);
  spray(CELL.fine, 480, 0.034, 0.026, 0.46);
  {  // a fir bough: a stem with needles sweeping forward
    const [x0, y0] = cell(CELL.needle);
    g.save(); g.beginPath(); g.rect(x0, y0, half, half); g.clip(); g.lineCap = 'round';
    for (let k = 0; k < 1500; k++) {
      const s = R(), side = R() < 0.5 ? -1 : 1, y = y0 + half * (0.95 - s * 0.86), wide = half * 0.42 * Math.pow(1 - s, 0.55) * R();
      const sh = 150 + R() * 105 | 0;
      g.strokeStyle = `rgb(${sh * 0.92 | 0},${sh},${sh * 0.95 | 0})`; g.lineWidth = size / 190;
      g.beginPath(); g.moveTo(x0 + half / 2 + side * wide, y - wide * 0.35); g.lineTo(x0 + half / 2 + side * (wide + half * 0.06), y - wide * 0.35 - half * 0.05); g.stroke();
    }
    g.restore();
  }
  {  // opaque: the inside of a crown
    const [x0, y0] = cell(CELL.solid);
    g.save(); g.beginPath(); g.rect(x0, y0, half, half); g.clip();
    g.fillStyle = 'rgb(168,174,146)'; g.fillRect(x0, y0, half, half);
    for (let i = 0; i < 900; i++) leaf(x0 + R() * half, y0 + R() * half, half * 0.04, half * 0.035, R() * 6.283, 130 + R() * 110);
    g.restore();
  }
  // Colour the clear pixels like leaves, or smaller mipmaps get dark rims
  const im = g.getImageData(0, 0, size, size), d = im.data;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] === 0) { d[i] = 196; d[i + 1] = 202; d[i + 2] = 172; }
  const tex = new THREE.DataTexture(new Uint8Array(d.buffer.slice(0)), size, size, THREE.RGBAFormat);
  flipRows(tex.image.data, size);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 2;
  tex.needsUpdate = true;
  return tex;
}

function flipRows(d, n) {
  const w = n * 4, tmp = new Uint8Array(w);
  for (let a = 0, b = n - 1; a < b; a++, b--) {
    tmp.set(d.subarray(a * w, a * w + w)); d.copyWithin(a * w, b * w, b * w + w); d.set(tmp, b * w);
  }
}

// Leaves are lit by the crown's shape from both sides (three.js would flip the back of each card), and let
// some sun through. Call it AFTER anything else that sets onBeforeCompile: it keeps what was there.
export function leafLight(mat) {
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey?.() ?? '';
  const { width, height } = mat.map.image;
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);')
      // smaller mipmaps average the gaps away: lower the bar with distance so far trees keep their size
      .replace('#include <alphatest_fragment>', `
        { vec2 px = fwidth(vMapUv) * vec2(${width.toFixed(1)}, ${height.toFixed(1)});
          float far = clamp(log2(max(1.0, max(px.x, px.y))) * 0.16, 0.0, 0.3);
          if (diffuseColor.a < 0.45 - far) discard; diffuseColor.a = opacity; }`);
  };
  mat.customProgramCacheKey = () => `${key}|leaves|${width}x${height}`;
  mat.needsUpdate = true;
  return mat;
}

const BARK = new THREE.Color('#5a4a3c'), PALE = new THREE.Color('#8d8576'), PINE = new THREE.Color('#5d4030');
const GREENS = ['#7fae4e', '#6da047', '#8fb557', '#9ab85e'].map((c) => new THREE.Color(c));
const DEEP = new THREE.Color('#4f8340'), FIR = new THREE.Color('#4b8055');

let sharedAtlas = null;   // drawn once per visit; a disposed texture goes back to the GPU when it's next used

// Keep the same CPU line-of-sight surfaces when simplifying the render geometry.
// The invisible children inherit the render mesh's world transform and use a
// separate bounding sphere per original crown shape.
function useOriginalRaycast(mesh, groups) {
  const matrix = new THREE.Matrix4(), hits = [];
  const proxies = groups.map(({ geometry, slots, material = mesh.material }) => {
    geometry.computeBoundingBox();
    const proxy = new THREE.InstancedMesh(geometry, material, slots.length);
    slots.forEach((slot, i) => {
      mesh.getMatrixAt(slot, matrix);
      proxy.setMatrixAt(i, matrix);
    });
    proxy.computeBoundingSphere();
    proxy.visible = false;
    mesh.add(proxy);
    return { proxy, slots };
  });
  mesh.raycast = (ray, out) => {
    for (const { proxy, slots } of proxies) {
      proxy.raycast(ray, hits);
      for (const hit of hits) {
        hit.object = mesh;
        hit.instanceId = slots[hit.instanceId];
        out.push(hit);
      }
      hits.length = 0;
    }
  };
}

/**
 * trees: [{ x, z, g (ground y), h, r, c (crown underside above ground), kind?, id? }], metres.
 * Returns crown and trunk meshes, plus one crown ref per input tree in input order.
 */
export function buildTrees(trees, { coarse = false, triangleBudget = Infinity, ghostSlots = 32 } = {}) {
  const atlas = sharedAtlas ||= leafAtlas(coarse ? 256 : 512);
  const spec = trees.map((t, i) => {
    const R = rng(Math.round(t.x * 10) * 73856093 ^ Math.round(t.z * 10) * 19349663 ^ i * 0);
    return { ...t, R, shape: shapeOf(t, t.kind, R()), index: i };
  });
  const byShape = SHAPES.map(() => []);
  for (const t of spec) byShape[t.shape].push(t);
  const fullGeos = byShape.map((group, shape) => group.length ? crownGeometry(shape, { cards: coarse ? 26 : 46 }) : null);
  const fullTrunkGeo = trunkGeometry();
  const budgeted = Number.isFinite(triangleBudget);
  const cheapCrownGeo = budgeted ? cheapCrownGeometry() : null;
  const cheapTrunkGeo = budgeted ? trunkGeometry({ cheap: true }) : null;
  const triangles = (g) => g ? g.index.count / 3 : 0;
  const useFull = budgeted ? allocateFullTrees(spec, triangleBudget, {
    fullCrowns: fullGeos.map(triangles),
    fullTrunk: triangles(fullTrunkGeo),
    cheapCrown: triangles(cheapCrownGeo),
    cheapTrunk: triangles(cheapTrunkGeo),
    ghostSlots,
  }) : null;
  const cheaper = useFull ? spec.filter(({ index }) => !useFull[index]) : [];
  const fullCount = spec.length - cheaper.length;

  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const ref = new Array(trees.length), crowns = [], trunks = [];
  const fullTrunkMat = new THREE.MeshStandardMaterial({ roughness: 0.95 });
  const fullTrunks = fullCount ? new THREE.InstancedMesh(fullTrunkGeo, fullTrunkMat, fullCount) : null;
  const cheapTrunks = cheaper.length ? new THREE.InstancedMesh(cheapTrunkGeo,
    new THREE.MeshStandardMaterial({ roughness: 0.95, side: THREE.DoubleSide }), cheaper.length) : null;
  const fullTrunkSlots = [];
  if (cheaper.length && fullCount) {
    let slot = 0;
    for (const { index } of spec) if (useFull[index]) fullTrunkSlots[index] = slot++;
  }
  const fillCrown = (mesh, members, trunk, trunkSlot) => {
    members.forEach((t, k) => {
      const { R, shape, index } = t, yaw = R() * 6.283, squash = 0.93 + R() * 0.07;
      const under = Math.min(t.c, t.h - 1);
      q.setFromEuler(e.set(0, yaw, 0));
      s.set(t.r, t.h - under, t.r * squash);
      m.compose(p.set(t.x, t.g + under, t.z), q, s);
      mesh.setMatrixAt(k, m);
      const col = shape === CONIFER ? FIR.clone() : GREENS[Math.floor(R() * GREENS.length)].clone().lerp(DEEP, Math.min(0.75, t.h / 34));
      col.offsetHSL((R() - 0.5) * 0.025, (R() - 0.5) * 0.08, (R() - 0.5) * 0.05);
      mesh.setColorAt(k, col);
      ref[index] = { mesh, i: k, col };
      // trunk: from just under the ground (slopes) to 60% up the crown; about 1/28 of the height thick
      const thick = Math.max(0.07, t.h / 56) * (shape === 2 ? 0.8 : 1), top = shape === CONIFER ? 0.8 : 0.55;
      const tall = under + (t.h - under) * top + 0.4;
      s.set(thick, tall, thick);
      m.compose(p.set(t.x, t.g - 0.4, t.z), q, s);
      const slot = trunkSlot(index, k);
      trunk.setMatrixAt(slot, m);
      trunk.setColorAt(slot, (shape === CONIFER ? PINE : shape === 2 ? PALE : BARK).clone().offsetHSL(0, 0, (R() - 0.5) * 0.06));
    });
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    crowns.push(mesh);
  };
  const crownMaterial = () => new THREE.MeshStandardMaterial({
    map: atlas, vertexColors: true, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.85, metalness: 0,
  });
  byShape.forEach((group, shape) => {
    const members = cheaper.length ? group.filter(({ index }) => useFull[index]) : group;
    if (!members.length) return;
    const mesh = new THREE.InstancedMesh(fullGeos[shape], crownMaterial(), members.length);
    mesh.name = `crowns-${SHAPES[shape]}`;
    fillCrown(mesh, members, fullTrunks, (i) => cheaper.length ? fullTrunkSlots[i] : i);
  });
  if (cheaper.length) {
    const mesh = new THREE.InstancedMesh(cheapCrownGeo, crownMaterial(), cheaper.length);
    mesh.name = 'crowns-cheap';
    const profiles = new THREE.InstancedBufferAttribute(new Float32Array(4 * cheaper.length), 4);
    const slotsByShape = SHAPES.map(() => []);
    cheaper.forEach(({ shape }, i) => {
      profiles.set(CROWN_RINGS[shape], i * 4);
      slotsByShape[shape].push(i);
    });
    cheapCrownGeo.setAttribute('aCrownProfile', profiles);
    applyCrownProfile(mesh.material);
    mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: atlas, alphaTest: 0.4 });
    applyCrownProfile(mesh.customDepthMaterial);
    fillCrown(mesh, cheaper, cheapTrunks, (_, k) => k);
    useOriginalRaycast(mesh, slotsByShape.flatMap((slots, shape) => slots.length ? [{ geometry: fullGeos[shape], slots }] : []));
    useOriginalRaycast(cheapTrunks, [{ geometry: fullTrunkGeo, material: fullTrunkMat, slots: cheaper.map((_, i) => i) }]);
  }
  for (const trunk of [fullTrunks, cheapTrunks]) {
    if (!trunk) continue;
    trunk.castShadow = !coarse;
    trunk.receiveShadow = true;
    trunk.computeBoundingSphere();
    trunks.push(trunk);
  }
  return { crowns, trunks, ref };
}
