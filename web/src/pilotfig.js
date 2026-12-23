// The pilot: a real-looking person with goggles and a radio (public/models/pilot-1.glb, made by scripts/pilot/build.py).
// The file is fetched the first time a view needs it. Until then, or if it never comes, the plain figure stays.
import * as THREE from 'three';
import { readGlb } from './glb.js';

const URL_ = `${import.meta.env?.BASE_URL || '/'}models/pilot-1.glb`;          // cached for a month: a new version needs a new name
const FAR = 16;                       // metres, at life size: from here on the light version will do
export const PILOT_M = 1.75;

let file = null, users = 0, got = null;

function fetchPilot() {
  file ||= fetch(URL_)
    .then((r) => { if (!r.ok) throw new Error(`pilot: ${r.status}`); return r.arrayBuffer(); })
    .then(unpack)
    .then((x) => (got = x))
    .catch((e) => { file = null; throw e; });       // the next view may have more luck
  return file;
}

async function unpack(buffer) {
  const { meshes, images } = readGlb(buffer), near = meshes.pilot, far = meshes['pilot-far'];
  const [map, normalMap, shine] = await Promise.all(images.map(async ({ type, bytes }, i) => {
    const t = new THREE.Texture(await createImageBitmap(new Blob([bytes], { type }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }));
    t.flipY = false; t.anisotropy = 4; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    if (i === 0) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }));
  // the light version is another set of triangles on the same points
  const attr = (a, n) => new THREE.BufferAttribute(a, n), pos = attr(near.position, 3), nor = attr(near.normal, 3), uv = attr(near.uv, 2);
  const make = (index) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', pos); g.setAttribute('normal', nor); g.setAttribute('uv', uv);
    g.setIndex(attr(index, 1)); g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  };
  // hair is cut out of its picture; clothes are seen from the inside at the hems
  const mat = new THREE.MeshStandardMaterial({ map, normalMap, roughnessMap: shine, metalnessMap: shine, metalness: 1, roughness: 1, alphaTest: 0.5, side: THREE.DoubleSide });
  mat.normalScale.set(0.8, -0.8);          // the picture's y runs down
  return { near: make(near.index), far: make(far.index), mat };
}

// What the graphics card holds goes when nobody is left; the file itself stays for next time
function letGo() {
  if (--users > 0 || !got) return;
  got.near.dispose(); got.far.dispose(); got.mat.dispose();
  for (const t of new Set([got.mat.map, got.mat.normalMap, got.mat.roughnessMap, got.mat.metalnessMap])) t?.dispose();
}

// Breathing, weight going from foot to foot, a slow look about. All of it in the vertex shader: nothing to send each frame
const IDLE = /* glsl */`
  float ph = uIdle, h = position.y;
  float up = (h - 1.28) / 0.17, chest = exp(-up * up);
  transformed += normal * chest * step(position.z, 0.1) * 0.0032 * sin(ph * 1.45);
  float look = smoothstep(1.47, 1.56, h) * (0.075 * sin(ph * 0.23) + 0.03 * sin(ph * 0.61 + 1.0));
  transformed.xz = mat2(cos(look), -sin(look), sin(look), cos(look)) * (transformed.xz - vec2(0.0, 0.02)) + vec2(0.0, 0.02);
  float lift = max(h - 0.08, 0.0) / 1.7;
  transformed.x += lift * lift * (0.011 * sin(ph * 0.37) + 0.003 * sin(ph * 1.1));
  transformed.z += lift * lift * 0.006 * sin(ph * 0.29 + 2.0);
`;

function material(env, idle) {
  const m = got.mat.clone();
  m.envMap = env || null; m.envMapIntensity = 0.28;
  if (!env) m.metalness = 0;                       // metal with nothing to mirror is black
  if (idle) {
    m.onBeforeCompile = (s) => {
      s.uniforms.uIdle = idle;
      s.vertexShader = `uniform float uIdle;\n${s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>${IDLE}`)}`;
    };
    m.customProgramCacheKey = () => 'pilot-idle';
  }
  return m;
}

// On the planning views the pilot is a marker seen from far up: lit from within and with an outline that keeps its width
function outline(colour) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, uniforms: { c: { value: new THREE.Color(colour) }, res: { value: new THREE.Vector2(1000, 700) } },
    vertexShader: 'uniform vec2 res; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); vec2 n = (projectionMatrix * modelViewMatrix * vec4(normal, 0.0)).xy; gl_Position.xy += n / max(length(n), 1e-5) * 5.0 / res * gl_Position.w; }',
    fragmentShader: 'uniform vec3 c; void main() { gl_FragColor = vec4(c, 1.0); }',
  });
}

/**
 * Puts the person into `group` in place of `stand_ins` (the plain figure's meshes) once the file is here.
 * marker: outline colour, for the planning views; env: something for the goggles to reflect; still: no idle movement.
 * prepare(person): called before it's shown, may return a promise (to have its shaders built first).
 * Returns { ready, tick(seconds), dispose() }. `ready` never fails: it says whether the person came.
 */
export function dressPilot(group, standIns, { marker = null, env = null, still = false, prepare = null, onReady } = {}) {
  let gone = false, held = false, idle = null;
  const own = [];
  const drop = () => { standIns.forEach((o) => { o.geometry?.dispose(); o.material?.dispose(); o.removeFromParent(); }); standIns.length = 0; };
  const ready = fetchPilot().then(() => {
    if (gone) return false;
    users++; held = true;
    if (!still && !marker) idle = { value: Math.random() * 20 };
    const mat = material(env, idle), lod = new THREE.LOD();
    own.push(mat);
    if (marker != null) { mat.emissive.set(0xffffff); mat.emissiveMap = mat.map; mat.emissiveIntensity = 0.75; mat.fog = false; }
    for (const [geo, from] of [[got.near, 0], [got.far, FAR * group.scale.x]]) {
      const m = new THREE.Mesh(geo, mat);
      m.receiveShadow = marker == null;          // its own shadow is castshadow.js' business
      const level = new THREE.Group().add(m);
      if (marker != null) {
        const line = new THREE.Mesh(got.far, own[1] || outline(marker));
        own[1] = line.material;
        line.onBeforeRender = (r) => r.getDrawingBufferSize(line.material.uniforms.res.value);
        level.add(line);
      }
      lod.addLevel(level, from);
    }
    group.add(lod);
    own.lod = lod;
    lod.visible = !prepare;
    return Promise.resolve(prepare?.(lod, () => !gone)).catch(() => {}).then(() => {
      if (gone) return false;
      drop();
      lod.visible = true;
      onReady?.(got.far);
      return true;
    });
  }).catch((e) => { console.warn('pilot', e); return false; });
  return {
    ready,
    tick(t) { if (idle) idle.value = t % 3600; },
    dispose() { if (gone) return; gone = true; drop(); own.lod?.removeFromParent(); own.forEach((m) => m.dispose()); if (held) letGo(); },
  };
}
