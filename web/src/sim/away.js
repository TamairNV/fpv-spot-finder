// What stands past the country's squares (spotfinder/away.py): buildings as boxes with a ridge, trees as clumps, bridges, landmarks and pylons as
// coarse shapes, out to AWAY metres. Each block of
// four by four squares is two or three draws; the shader makes the boxes, takes their colour from the satellite picture of the hills under them,
// and leaves out whatever a proper square is standing on by now.
import * as THREE from 'three';
import { LIFT, uLift, uCast, uCastAt, uCastFar } from '../satmix.js';
import { BRIDGE_LOOK, uNight, uGlassLow, uGlassHigh } from '../scenemesh.js';
import { uAutumn } from './season.js';

export const AWAY = 3400;
const FINE = 1900, GROW = 500, TRIES = [3000, 15000, 60000];          // clumps of 10 m up to there, then of 22 m; they rise out of the ground over the last GROW metres

// the same order as LOOKS in spotfinder/away.py
const LOOKS = ['deck', 'side', 'stone', 'cover', 'pier', 'canopy', 'steel', 'green', 'blue', 'white', 'red', 'rust', 'ashlar', 'timber', 'granite', 'shell', 'tank', 'tin', 'vat', 'concrete'];

/** The file as it comes -> what the card gets. mine: 16 of them, is this square (counted from the south-west) this region's; ground(x, z, sea): the hills, from the block's middle; with sea, null where they are open sea */
export function readBlock(buf, mine, ground, side = 4, tile = 320) {
  const v = new DataView(buf), [nb, big, near, far, wet, np, nc, nl] = [0, 4, 8, 12, 16, 20, 24, 28].map((o) => v.getUint32(o, true)), half = side * tile / 2;
  if (32 + nb * 12 + (near + far + np) * 8 + (wet + nc + nl) * 4 !== buf.byteLength || big > nb) throw new Error('not a block');
  const ours = (x, z) => mine[Math.min(side - 1, Math.max(0, Math.floor((half - z) / tile))) * side + Math.min(side - 1, Math.max(0, Math.floor((x + half) / tile)))];
  const at = new Float32Array(nb * 4), box = new Float32Array(nb * 4), look = new Uint8Array(nb * 4);
  let n = 0, first = 0, top = -Infinity, low = Infinity;
  for (let k = 0, o = 32; k < nb; k++, o += 12) {
    const x = v.getInt16(o, true) / 10, z = v.getInt16(o + 2, true) / 10;
    if (!ours(x, z)) continue;
    const y = ground(x, z), eave = v.getUint16(o + 4, true) / 10, rise = v.getUint8(o + 9) / 10;
    at.set([x, y, z, v.getUint8(o + 8) / 255 * Math.PI], n * 4);
    box.set([v.getUint8(o + 6) / 2, v.getUint8(o + 7) / 2, eave, rise], n * 4);
    look.set([v.getUint8(o + 10), v.getUint8(o + 11), (x * 7919 + z * 104729 >>> 3) & 255, 0], n * 4);
    n++; if (k < big) first = n;
    top = Math.max(top, y + eave + rise); low = Math.min(low, y);
  }
  const trees = (from, count) => {
    const a = new Float32Array(count * 4), r = new Float32Array(count); let m = 0;
    for (let k = 0, o = from; k < count; k++, o += 8) {
      const x = v.getInt16(o, true) / 10, z = v.getInt16(o + 2, true) / 10;
      if (!ours(x, z)) continue;
      const y = ground(x, z), h = v.getUint8(o + 4) / 4;
      a.set([x, y, z, h], m * 4); r[m++] = v.getUint8(o + 5) / 10;
      top = Math.max(top, y + h); low = Math.min(low, y);
    }
    return { at: a.slice(0, m * 4), r: r.slice(0, m), n: m };
  };
  const from = 32 + nb * 12, fine = trees(from, near), coarse = trees(from + near * 8, far), strip = new Float32Array(wet * 4), ends = new Float32Array(wet); let ws = 0;
  for (let k = 0, o = from + (near + far) * 8; k < wet; k++, o += 4) {
    const z = v.getUint8(o) * 10 + 5 - half, x = v.getUint8(o + 1) * 10 - half, l = v.getUint8(o + 2) * 10;
    if (!ours(x + 1, z)) continue;
    const a = ground(x, z, true), b = ground(x + l, z, true);
    if (a === null || b === null) continue;          // the open sea has its own
    strip.set([x, a, z, l], ws * 4); ends[ws++] = b; top = Math.max(top, a); low = Math.min(low, a);
  }
  // heights above the sea in these: they stand where they do, whatever the hills are like there
  const pts = from + (near + far) * 8 + wet * 4, pos = new Float32Array(np * 3), mark = new Uint8Array(np * 4);
  for (let k = 0, o = pts; k < np; k++, o += 8) {
    const y = v.getInt16(o + 4, true) / 10, q = v.getUint8(o + 7);
    pos.set([v.getInt16(o, true) / 10, y, v.getInt16(o + 2, true) / 10], k * 3); mark[k * 4] = v.getUint8(o + 6); mark[k * 4 + 1] = q;
    if (mine[q]) { top = Math.max(top, y); low = Math.min(low, y); }
  }
  const corners = (o, count, per) => {
    const ix = new Uint32Array(count); let m = 0;
    for (let k = 0; k < count; k += per) { const a = v.getUint32(o + k * 4, true); for (let i = 0; i < per; i++) if (v.getUint32(o + (k + i) * 4, true) >= np) throw new Error('not a block'); if (mine[mark[a * 4 + 1]]) for (let i = 0; i < per; i++) ix[m++] = v.getUint32(o + (k + i) * 4, true); }
    return ix.slice(0, m);
  }, tris = corners(pts + np * 8, nc, 3), ends2 = corners(pts + np * 8 + nc * 4, nl, 2);
  return { solid: { pos, mark, tris, lines: ends2 }, at: at.slice(0, n * 4), box: box.slice(0, n * 4), look: look.slice(0, n * 4), n, big: first, fine, coarse, water: { at: strip.slice(0, ws * 4), ends: ends.slice(0, ws), n: ws }, top, low };
}

/** One building: x along it, z across it, y 0 the ground, 1 the eaves, 2 the ridge. aSide.xz: which way a face looks, y: 1 on the roof */
export function houseShape() {
  const p = [], s = [], face = (side, ...c) => { p.push(...c.flat()); for (const _ of c) s.push(...side); };
  const [a, b, c, d] = [[-1, -1], [1, -1], [1, 1], [-1, 1]], at = ([x, z], y) => [x, y, z];
  for (const [u, v, side] of [[a, b, [0, 0, -1]], [b, c, [1, 0, 0]], [c, d, [0, 0, 1]], [d, a, [-1, 0, 0]]]) face(side, at(u, 0), at(u, 1), at(v, 1), at(v, 1), at(v, 0), at(u, 0));
  const w = [-1, 2, 0], e = [1, 2, 0];
  face([1, 0, 0], at(b, 1), e, at(c, 1)); face([-1, 0, 0], at(d, 1), w, at(a, 1));
  face([0, 1, -1], at(a, 1), w, e, e, at(b, 1), at(a, 1)); face([0, 1, 1], at(c, 1), e, w, w, at(d, 1), at(c, 1));
  return { position: new Float32Array(p), side: new Float32Array(s) };
}

/** A clump: a top, two rings */
export function clumpShape(n = 5) {
  const p = [0, 1, 0], ix = [];
  for (const [y, r, off] of [[0.66, 0.86, 0], [0.18, 1, 0.5]]) for (let i = 0; i < n; i++) { const a = (i + off) / n * 2 * Math.PI; p.push(Math.cos(a) * r, y, Math.sin(a) * r); }
  for (let i = 0; i < n; i++) { const j = (i + 1) % n, a = 1 + i, b = 1 + j, c = 1 + n + i, d = 1 + n + j; ix.push(0, b, a, a, b, c, b, d, c); }
  return { position: new Float32Array(p), index: ix };
}

const HEAD = /* glsl */`
uniform float uLift; uniform sampler2D uHills, uMid, uMask; uniform vec3 uHillsU, uHillsV, uMidU, uMidV, uMaskAt; uniform vec2 uHillsAt, uFrom; uniform vec4 uMidAt; uniform float uHole, uAutumn;
varying vec3 vAway; varying float vGlow;
${LIFT}
float awHash(vec2 p) { return fract(sin(dot(floor(p * 2.0), vec2(12.9898, 78.233))) * 43758.5453); }
vec3 awPhoto(vec2 p, float lod) {
  vec3 q = vec3(1.0, p - uHillsAt), c = textureLod(uHills, vec2(dot(uHillsU, q), dot(uHillsV, q)), 0.0).rgb;
  q = vec3(1.0, p - uMidAt.xy); float e = max(abs(q.y), abs(q.z)) / uMidAt.z;
  if (uMidAt.w > 0.0 && e < 0.98) c = mix(textureLod(uMid, vec2(dot(uMidU, q), dot(uMidV, q)), lod).rgb, c, smoothstep(0.8, 0.98, e));
  c = satTeal(satCast(c, uCastFar)); return satLift(c, dot(c, vec3(0.3, 0.55, 0.15)));
}
bool awFree(vec2 p) { return max(abs(p.x), abs(p.y)) >= uHole && texture2D(uMask, (uMaskAt.xy + vec2(p.x, -p.y) / uMaskAt.z) / 64.0).r <= 0.5; }
float awRisen(vec2 p) { return 1.0 - smoothstep(${(AWAY - GROW).toFixed(1)}, ${AWAY.toFixed(1)}, distance(p, uFrom)); }
// 0: a proper square is there, or the spot itself; else how far it has risen
float awShown(vec2 p) { return awFree(p) ? awRisen(p) : 0.0; }`;

function material(u, attrs, normal, place, key) {
  const m = new THREE.MeshLambertMaterial();
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${attrs}\n${HEAD}`)
      .replace('#include <beginnormal_vertex>', normal).replace('#include <begin_vertex>', place);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vAway; varying float vGlow; uniform float uNight;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb = vAway;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += vec3(1.0, 0.70, 0.38) * vGlow * uNight;');
  };
  m.customProgramCacheKey = () => key;
  return m;
}

// brick, stone, render, concrete, metal, glass, ruin: as WALL_PALETTE in scene3d.js on average, darker for the windows in them
const WALLS = [0x8c5a47, 0xaea28c, 0xcdc6ba, 0x9a8b7c, 0xa2aab0, 0x6b757c, 0x948673].map((c) => new THREE.Color(c));

export class Away {
  /** country: whose hills, mask and pictures these are */
  constructor(country) {
    this.c = country; this.blocks = new Map(); this.group = new THREE.Group(); this.group.name = 'away'; this.order = []; this.busy = 0;
    this.u = { uLift, uCast, uCastAt, uCastFar, uNight, uAutumn, uGlassLow, uGlassHigh, ...country.mid, uHole: country.uHole, uHills: { value: country.plain }, uHillsU: { value: new THREE.Vector3() }, uHillsV: { value: new THREE.Vector3() }, uHillsAt: { value: new THREE.Vector2() }, uMask: { value: country.plain }, uMaskAt: { value: new THREE.Vector3(0, 0, 320) }, uFrom: { value: new THREE.Vector2() }, uWalls: { value: WALLS }, uLooks: { value: [...LOOKS.map((k) => new THREE.Color(BRIDGE_LOOK[k].color)), new THREE.Color(0x59636b), new THREE.Color(0x23282c)] } };
    this.house = material(this.u, 'attribute vec3 aSide; attribute vec4 aAt, aBox, aLook; uniform vec3 uWalls[7];', `
      vec2 awAt = (modelMatrix * vec4(aAt.xyz, 1.0)).xz; float awUp = awShown(awAt), awC = cos(aAt.w), awS = sin(aAt.w);
      vec3 objectNormal = aSide.y > 0.5 ? normalize(vec3(0.0, aBox.y, aSide.z * aBox.w)) : aSide;
      objectNormal = vec3(objectNormal.x * awC - objectNormal.z * awS, objectNormal.y, objectNormal.x * awS + objectNormal.z * awC);`, `
      vec3 transformed = vec3(0.0, -50.0, 0.0); vAway = vec3(0.0); vGlow = 0.0;
      if (awUp > 0.0) {
        vec2 q = position.xz * aBox.xy; float up = position.y < 0.5 ? -4.0 : (position.y < 1.5 ? aBox.z : aBox.z + aBox.w);
        transformed = vec3(aAt.x + q.x * awC - q.y * awS, aAt.y + (up > 0.0 ? up * awUp : up), aAt.z + q.x * awS + q.y * awC);
        vec3 photo = awPhoto(awAt, 1.0); float own = aLook.z / 255.0, l = dot(photo, vec3(0.3, 0.55, 0.15));
        // green on a roof has leaked in from the trees next door
        vec3 roof = mix(photo, vec3(l * 1.04, l, l * 0.94), smoothstep(0.02, 0.2, (photo.g - max(photo.r, photo.b)) / (l + 0.01)));
        vec3 wall = uWalls[int(aLook.x + 0.5)] * (0.82 + 0.36 * own);
        vAway = aSide.y > 0.5 ? roof : mix(wall, wall * clamp(l * 5.0, 0.6, 1.3), 0.4);
        vGlow = aSide.y > 0.5 ? 0.0 : 0.05 + 0.16 * own * own;
      }`, 'spotter-away-house');
    this.wood = material(this.u, 'attribute vec4 aAt; attribute float aRound;', `
      vec2 awAt = (modelMatrix * vec4(aAt.xyz, 1.0)).xz; float awUp = awShown(awAt), awOwn = awHash(awAt), awC = cos(awOwn * 6.28), awS = sin(awOwn * 6.28);
      vec3 objectNormal = normalize(vec3(position.x * awC - position.z * awS, 0.55 + position.y * 0.6, position.x * awS + position.z * awC));`, `
      vec3 transformed = vec3(0.0, -50.0, 0.0); vAway = vec3(0.0); vGlow = 0.0;
      if (awUp > 0.0) {
        float r = aRound * (0.92 + 0.3 * fract(awOwn * 7.3 + position.y));
        transformed = vec3(aAt.x + (position.x * awC - position.z * awS) * r, aAt.y + aAt.w * position.y * awUp * (0.9 + 0.2 * fract(awOwn * 31.7)), aAt.z + (position.x * awS + position.z * awC) * r);
        vec3 photo = awPhoto(awAt, 1.0); float l = dot(photo, vec3(0.3, 0.55, 0.15));
        vec3 leaf = mix(vec3(0.036, 0.072, 0.016), vec3(0.078, 0.124, 0.028), fract(awOwn * 13.1)) * clamp(0.6 + l * 5.0, 0.7, 1.4);
        if (uAutumn > 0.0) leaf = mix(leaf, mix(vec3(0.42, 0.30, 0.06), vec3(0.36, 0.14, 0.04), fract(awOwn * 57.3)) * 0.62, uAutumn * smoothstep(0.15, 0.6, fract(awOwn * 91.7)) * 0.8);
        vAway = mix(photo, leaf, 0.8) * (0.30 + 0.70 * position.y);
      }`, 'spotter-away-wood');
    // rivers, lakes and harbours: flat, as bright as the sky they mirror. A little over the hills, whose heights 80 m apart cut through them
    this.wet = new THREE.MeshBasicMaterial({ polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });
    this.wet.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.u);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\nattribute vec4 aAt; attribute float aEnd; uniform vec3 uGlassLow, uGlassHigh; varying vec3 vWet;\n${HEAD}`)
        .replace('#include <begin_vertex>', `
          vec2 awAt = (modelMatrix * vec4(aAt.x + aAt.w * 0.5, 0.0, aAt.z, 1.0)).xz;
          vec3 transformed = awShown(awAt) > 0.0 ? vec3(aAt.x + position.x * aAt.w, mix(aAt.y, aEnd, position.x) + 0.8, aAt.z + position.z * 5.4) : vec3(0.0, -50.0, 0.0);
          vec3 awSee = normalize(cameraPosition - (modelMatrix * vec4(transformed, 1.0)).xyz); float awRim = pow(1.0 - clamp(awSee.y, 0.0, 1.0), 4.0);
          vWet = mix(vec3(0.030, 0.040, 0.044) * (0.25 + 2.0 * dot(uGlassLow, vec3(0.33))), mix(uGlassLow, uGlassHigh, 0.45), 0.04 + 0.28 * awRim);`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vWet;').replace('#include <color_fragment>', 'diffuseColor.rgb = vWet;');
    };
    // bridges, landmarks, tanks; and the lines of pylons and cables
    const own = 'attribute vec4 aMark; uniform vec3 uLooks[' + (LOOKS.length + 2) + '];', where = `
      vec2 awAt = vec2(modelMatrix[3].x - 480.0 + 320.0 * mod(aMark.y, 4.0), modelMatrix[3].z + 480.0 - 320.0 * floor(aMark.y / 4.0 + 0.01)); float awUp = awFree(awAt) ? awRisen((modelMatrix * vec4(position, 1.0)).xz) : 0.0;`, set = `
      vec3 transformed = awUp > 0.0 ? vec3(position.x, position.y - (1.0 - awUp) * 60.0, position.z) : vec3(0.0, -50.0, 0.0); vGlow = 0.0; vAway = uLooks[int(aMark.x + 0.5)];`;
    this.stuff = material(this.u, own, `${where}\nvec3 objectNormal = vec3(0.0, 1.0, 0.0);`, set, 'spotter-away-stuff');
    this.stuff.flatShading = true; this.stuff.side = THREE.DoubleSide;
    this.line = new THREE.LineBasicMaterial({ transparent: true, depthWrite: false });
    this.line.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, this.u);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${own}\n${HEAD}`)
        .replace('#include <begin_vertex>', `${where}${set}\n// one dot wide however far off: thinner than that is paler; wires are the thinnest\nvGlow = (aMark.x > ${(LOOKS.length + 0.5).toFixed(1)} ? 0.34 : 0.85) * clamp(1300.0 / distance(awAt, uFrom), 0.0, 1.0);`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vAway; varying float vGlow;').replace('#include <color_fragment>', 'diffuseColor = vec4(vAway, vGlow);');
    };
    this.line.customProgramCacheKey = () => 'spotter-away-line';
    this.wet.customProgramCacheKey = () => 'spotter-away-water';
    this.shapes = [houseShape(), clumpShape(), { position: new Float32Array([0, 0, -1, 0, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, -1, 0, 0, -1]), side: new Float32Array(18).map((_, i) => +(i % 3 === 1)) }];
  }

  geometry(k, n, attrs, box) {
    const s = this.shapes[k], g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(s.position, 3)); g.setAttribute('normal', new THREE.BufferAttribute(s.side || s.position, 3));
    if (s.side) g.setAttribute('aSide', new THREE.BufferAttribute(s.side, 3)); else g.setIndex(s.index);
    for (const [name, a, size] of attrs) g.setAttribute(name, new THREE.InstancedBufferAttribute(a, size));
    g.instanceCount = n; g.boundingSphere = box;
    return g;
  }

  /** The hills lie round another place */
  hills(uv, x, z, mask, maskAt) { this.uv = uv; this.u.uHillsAt.value.set(x, z); this.u.uMask.value = mask; this.u.uMaskAt.value.copy(maskAt); }

  /** and have this picture on them: the last one is moved along until the new one is there */
  picture(tex) {
    const { uv } = this, { uHillsU: { value: u }, uHillsV: { value: v } } = this.u;
    if (!tex || !uv) return;
    this.u.uHills.value = tex; u.set(uv[0], uv[1], uv[2]).multiplyScalar(tex.repeat.x); u.x += tex.offset.x; v.set(uv[3], uv[4], uv[5]).multiplyScalar(tex.repeat.y); v.x += tex.offset.y;
  }

  /** on: is there time for this, and everything nearer there already */
  update(eye, on) {
    this.group.visible = on;
    if (!on) return;
    this.u.uFrom.value.set(eye.x, eye.z);
    if (!this.at || Math.hypot(eye.x - this.at[0], eye.z - this.at[1]) > 60) this.look(eye.x, eye.z);
    const now = performance.now();
    for (const b of this.order) if (b.state === 'wait' && this.busy < 3 && now > b.due) this.fetch(b);
    const b = this.order.find((q) => q.raise);          // one a frame
    if (b) this.stand(b);
  }

  /** Another region has come in, or its hills: whose square is whose, and how high everything stands, may have changed */
  again() { this.at = null; for (const b of this.blocks.values()) if (b.buf) b.raise = true; }

  look(x, z) {
    this.at = [x, z];
    const { atlas: a } = this.c, span = 4 * a.size, [hx, hy] = a.home, bx = hx + x, by = hy - z, r = Math.ceil(AWAY / span), cx = Math.floor(bx / span), cy = Math.floor(by / span), here = new Set();
    for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) {
      const d = Math.hypot(Math.max(i * span - bx, 0, bx - (i + 1) * span), Math.max(j * span - by, 0, by - (j + 1) * span));
      if (d > AWAY) continue;
      const own = new Map();          // whose squares are in it
      for (let q = 0; q < 16; q++) { const key = `${i * 4 + q % 4}_${j * 4 + (q >> 2)}`; if (!a.tiles.has(key)) continue; const s = a.source(key); if (!s.atlas?.away) continue; if (!own.has(s)) own.set(s, new Uint8Array(16)); own.get(s)[q] = 1; }
      for (const [s, mine] of own) {
        const key = `${s.url}${i}_${j}:${mine.join('')}`; here.add(key);
        if (!this.blocks.has(key)) this.blocks.set(key, { key, i, j, url: `${s.url}d${i}_${j}.bin${s.rev}`, mine, x: (i + 0.5) * span - hx, z: hy - (j + 0.5) * span, state: 'wait', due: 0, tries: 0 });
        const b = this.blocks.get(key); b.d = d; this.detail(b);
      }
    }
    for (const [key, b] of this.blocks) if (!here.has(key)) { this.drop(b); this.blocks.delete(key); }
    this.order = [...this.blocks.values()].sort((p, q) => p.d - q.d);
  }

  async fetch(b) {
    b.state = 'coming'; this.busy++; b.stop = new AbortController();
    const late = setTimeout(() => b.stop.abort(), 20000);
    try {
      const res = await fetch(b.url, { signal: b.stop.signal });
      if (!res.ok) throw new Error(res.status);
      const buf = await res.arrayBuffer();
      if (this.blocks.get(b.key) === b) { b.buf = buf; b.raise = true; }
    } catch { b.state = b.tries < TRIES.length ? 'wait' : 'bad'; b.due = performance.now() + TRIES[b.tries++]; } finally { clearTimeout(late); this.busy--; }
  }

  stand(b) {
    const { c } = this; b.raise = false; b.state = 'up'; this.clear(b);
    let q;
    try { q = readBlock(b.buf, b.mine, (x, z, sea) => c.hillHeight(b.x + x, b.z + z, sea)); } catch { b.state = 'bad'; return; }
    if (!(q.top >= q.low)) return;
    const half = 2 * c.atlas.size, mid = (q.top + q.low) / 2, box = new THREE.Sphere(new THREE.Vector3(0, mid, 0), Math.hypot(half * Math.SQRT2, (q.top - q.low) / 2) + 40);
    const put = (k, n, attrs, mat) => { if (!n) return null; const o = new THREE.Mesh(this.geometry(k, n, attrs, box), mat); o.position.set(b.x, c.drop, b.z); o.updateMatrix(); o.matrixAutoUpdate = false; this.group.add(o); return o; };
    b.houses = put(0, q.n, [['aAt', q.at, 4], ['aBox', q.box, 4], ['aLook', q.look, 4]], this.house); b.n = q.n; b.big = q.big;
    b.woods = [q.fine, q.coarse].map((t) => put(1, t.n, [['aAt', t.at, 4], ['aRound', t.r, 1]], this.wood));
    b.river = put(2, q.water.n, [['aAt', q.water.at, 4], ['aEnd', q.water.ends, 1]], this.wet);
    const { pos, mark, tris, lines } = q.solid;
    if (tris.length || lines.length) {
      const a = new THREE.BufferAttribute(pos, 3), m = new THREE.BufferAttribute(mark, 4);
      b.more = [[tris, this.stuff, THREE.Mesh], [lines, this.line, THREE.LineSegments]].filter(([ix]) => ix.length).map(([ix, mat, Kind]) => {
        const g = new THREE.BufferGeometry(); g.setAttribute('position', a); g.setAttribute('aMark', m); g.setIndex(new THREE.BufferAttribute(ix, 1)); g.boundingSphere = box;
        const o = new Kind(g, mat); o.position.set(b.x, c.drop, b.z); o.updateMatrix(); o.matrixAutoUpdate = false; this.group.add(o); return o;
      });
    }
    this.detail(b);
  }

  detail(b) {
    if (b.houses) { b.houses.geometry.instanceCount = b.d < FINE ? b.n : b.big; b.houses.visible = b.houses.geometry.instanceCount > 0; }
    b.woods?.forEach((o, k) => { if (o) o.visible = (b.d < FINE) === (k === 0); });
  }

  drop(b) { b.stop?.abort(); b.buf = null; b.raise = false; this.clear(b); }

  clear(b) { for (const o of [b.houses, b.river, ...(b.woods || []), ...(b.more || [])]) if (o) { o.removeFromParent(); o.geometry.dispose(); } b.houses = b.river = b.woods = b.more = null; }

  /** Bits for the shaders to be made with before take-off */
  samples() {
    const s = new THREE.Sphere(new THREE.Vector3(), 1);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3)); g.setAttribute('aMark', new THREE.BufferAttribute(new Uint8Array(12), 4)); g.boundingSphere = s;
    return [new THREE.Mesh(g, this.stuff), new THREE.LineSegments(g, this.line), new THREE.Mesh(this.geometry(0, 1, [['aAt', new Float32Array(4), 4], ['aBox', new Float32Array(4), 4], ['aLook', new Uint8Array(4), 4]], s), this.house), new THREE.Mesh(this.geometry(1, 1, [['aAt', new Float32Array(4), 4], ['aRound', new Float32Array(1), 1]], s), this.wood), new THREE.Mesh(this.geometry(2, 1, [['aAt', new Float32Array(4), 4], ['aEnd', new Float32Array(1), 1]], s), this.wet)];
  }

  dispose() { for (const b of this.blocks.values()) this.drop(b); this.blocks.clear(); this.order = []; this.group.removeFromParent(); this.house.dispose(); this.wood.dispose(); this.wet.dispose(); this.stuff.dispose(); this.line.dispose(); }
}
