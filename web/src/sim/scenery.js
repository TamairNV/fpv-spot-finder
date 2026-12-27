// Things worth drawing only when you're a hand's width off the ground: leafy bushes and grass around the camera.
import { sway } from './sway.js';
import { LAWN, RINGS, Turf } from './turf.js';
import { WoodFloor } from './woodfloor.js';
import * as THREE from 'three';
import { boughMaterial, sprayTexture } from './boughs.js';
import { bushColour, bushGeometry, lightBush } from './bushes.js';
import { CLASS_COLOUR } from '../preview3d.js';
import { grassColour, uSat, uSatNear } from '../satmix.js';

// Same places and sizes as the block-shaped bushes of the 3D view
export function leafyBushes(p, light = false) {
  const src = p.bushInst;
  if (!src?.count) return null;
  const mat = boughMaterial(sprayTexture(512), { bush: true });
  const makes = [bushGeometry(), lightBush()], mesh = new THREE.InstancedMesh(makes[light ? 1 : 0], mat, src.count);
  mesh.userData.makes = makes;          // where there is a country round the spot its thicket draws them (bushes.js)
  const m = new THREE.Matrix4(), at = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  for (let i = 0; i < src.count; i++) {
    src.getMatrixAt(i, m); m.decompose(at, q, s);
    const v = ((i * 2654435761) >>> 0) / 4294967296;
    m.compose(at.setY(at.y - s.y * 0.12), q, s.set(s.x * (1.12 + v * 0.2), s.y * 1.45, s.z * (1.32 - v * 0.2)));
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, bushColour(at.x, at.z, v, (v * 97) % 1));
  }
  mesh.castShadow = src.castShadow;
  mesh.receiveShadow = true;
  mesh.computeBoundingSphere();
  return mesh;
}

const N = 80, GAP = 0.35, REACH = (N * GAP) / 2;

// Tufts on a grid that moves with the camera: the ones left behind come back in front
export class Grass {
  // clear: [x, z] of the take-off spot, trodden flat
  constructor(p, clear, sim = null) {
    this.p = p;
    this.sim = sim;           // its .country, once there: grass beyond the spot
    this.clear = clear;
    const pos = [], idx = [];
    for (let b = 0; b < 11; b++) {
      const a = b * 2.4, x = Math.cos(a) * 0.05 * (b % 5), z = Math.sin(a) * 0.05 * (b % 5), wx = Math.cos(a * 1.7) * 0.0021, wz = Math.sin(a * 1.7) * 0.0021;
      const k = pos.length / 3, h = 0.6 + ((b * 37) % 10) / 24;
      pos.push(x - wx, 0, z - wz, x + wx, 0, z + wz, x + Math.cos(a) * 0.045, h, z + Math.sin(a) * 0.045);
      idx.push(k, k + 1, k + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    g.setIndex(idx);
    this.eye = { value: new THREE.Vector3() };
    const mat = new THREE.MeshStandardMaterial({ roughness: 1, side: THREE.DoubleSide });
    mat.customProgramCacheKey = () => 'spotter-grass';
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uEye = this.eye;
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform vec3 uEye;\nvarying float vTip;')
        .replace('#include <begin_vertex>', `vec3 transformed = position;
          vTip = clamp(position.y, 0.0, 1.0);
          transformed *= 1.0 - smoothstep(${(REACH * 0.55).toFixed(1)}, ${(REACH * 0.96).toFixed(1)}, distance(instanceMatrix[3].xyz, uEye));`);
      sway(sh, '0.32 * gust * position.y * position.y * length(instanceMatrix[1].xyz)');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vTip;')
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);')     // lit like the ground it grows on, both sides
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= 0.72 + 0.62 * vTip;');
    };
    this.tufts = new THREE.InstancedMesh(g, mat, N * N);
    this.tufts.setColorAt(0, new THREE.Color(1, 1, 1));       // makes the colour list, which open water would never do
    this.tufts.frustumCulled = false;
    this.tufts.receiveShadow = true;
    this.cell = new Int32Array(N * N * 2).fill(1 << 30);
    this.tufts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tufts.instanceColor.onUpload(() => { this.whole = false; });          // the second of the two
    this.m = new THREE.Matrix4();
    this.c = new THREE.Color();
    this.ground = (x, z) => { const w = this.sim?.country?.world; return w ? w.groundAt(x, z) : p.drawnGroundAt(x, z); };
    this.turf = RINGS.map((r) => new Turf(this.ground, (x, z) => this.tint(x, z), r, clear));
    this.mesh = new THREE.Group();
    this.lawn = null;          // made when it's first looked at
    this.floor = new WoodFloor(this.ground, (x, z) => (this.sim?.country ? this.sim.country.wood(x, z) : 0), (x, z) => {
      const far = this.sim.country;
      return Math.hypot(x - clear[0], z - clear[1]) > 2 && !far.hard(x, z) && !far.fieldAt(x, z) && Number.isNaN(far.world.water(x, z));
    });
    this.mesh.add(this.tufts, ...this.turf.map((t) => t.mesh), this.floor.group);
  }

  /** What's known of the ground has changed: look at every blade's place again */
  trodden(x, z) { return Math.hypot(x - this.clear[0], z - this.clear[1]) < 1; }

  /** A thick patch round the quad at `at` (null: none) */
  around(at) {
    if (!at) return;
    if (!this.lawn) { this.lawn = new Turf(this.ground, (x, z) => this.tint(x, z), LAWN, this.clear); this.mesh.add(this.lawn.mesh); }
    this.lawn.update(at);
  }

  again() { this.floor.again(); this.turf.forEach((t) => t.again()); this.lawn?.again(); this.cell.fill(1 << 30); this.waiting = 1; }

  // Bright green ground on the picture (or grass by class, without one)
  tint(x, z) {
    const { p } = this, k = p.idx(x, z), far = this.sim?.country;
    if (far?.hard(x, z) || far?.fieldAt(x, z)) return null;          // a road, a pavement, a car park, a pitch: mown too short to see blades
    const over = far?.wood(x, z);          // under trees: woodfloor.js, and the blades thin out towards it
    if (over > 0.15 && over > 0.2 + 0.5 * Math.abs(Math.sin(x * 12.9898 + z * 78.233) * 43758.5453 % 1)) return null;
    const tide = far?.tidal(x, z), sea = (v) => tide && v && v[2] > 0.82 * v[1];          // the picture has the sea over the beach
    if (far && Math.max(Math.abs(x), Math.abs(z)) > far.edge) {
      const v = far.colour(x, z);
      if (v === undefined) return undefined;
      return v && !sea(v) ? grassColour(far.casts.mend(v, x, z), this.c) : null;
    }
    if (k < 0 || (p.waterLevel && p.waterLevel[k] === p.waterLevel[k])) return null;
    const cl = (p.wet || p.cls)[k];
    if (cl !== 0 && cl !== 4) return null;
    if (p.sat && p.satMode !== false) {
      const v = p.sat.sampleRGB((x + p.half) / (2 * p.half), 1 - (z + p.half) / (2 * p.half));
      return sea(v) ? null : grassColour(far ? far.casts.mend(v, x, z) : v, this.c);
    }
    return this.c.copy(CLASS_COLOUR[cl] || CLASS_COLOUR[0]);
  }

  update(eye) {
    const { p, tufts: mesh, cell, m } = this;
    this.eye.value.copy(eye);
    const { ground } = this, dial = `${uSat.value * uSatNear.value} ${Boolean(p.sat)} ${p.satMode}`;
    if (dial !== this.dial) { this.dial = dial; this.again(); }
    this.turf.forEach((t) => t.update(eye)); this.floor.update(eye);
    if (this.lawn) this.lawn.mesh.visible = false;          // around() asks for it every time
    mesh.visible = eye.y - ground(eye.x, eye.z) < REACH;
    if (!mesh.visible) return;
    const ci = Math.floor(eye.x / GAP), cj = Math.floor(eye.z / GAP);
    if (ci === this.ci && cj === this.cj && !this.waiting) return;
    this.ci = ci; this.cj = cj;
    let changed = 0, waiting = 0;
    const { instanceMatrix: im, instanceColor: ic } = mesh;
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const gx = ci - ((((ci - i) % N) + N) % N) + (N >> 1), gz = cj - ((((cj - j) % N) + N) % N) + (N >> 1), k = j * N + i;
      if (cell[k * 2] === gx && cell[k * 2 + 1] === gz) continue;
      cell[k * 2] = gx; cell[k * 2 + 1] = gz;
      const h1 = (Math.imul(gx, 73856093) ^ Math.imul(gz, 19349663)) >>> 0, a = (h1 % 997) / 997, b = ((h1 >>> 10) % 991) / 991, c = ((h1 >>> 20) % 983) / 983;
      const x = (gx + a) * GAP, z = (gz + b) * GAP, h = ground(x, z), steep = Math.hypot(ground(x + 0.5, z) - h, ground(x, z + 0.5) - h) > 0.42, col = steep || this.trodden(x, z) ? null : this.tint(x, z);
      if (col === undefined) { waiting++; cell[k * 2] = 1 << 30; }       // ask again when the ground is there
      if (col) {
        const s = 0.8 + c * 0.9, hgt = 0.09 + c * c * 0.17;
        m.makeRotationY(a * 6.283).scale(V.set(s, hgt, s)).setPosition(x, h - 0.01, z);
        mesh.setColorAt(k, col.offsetHSL(0, 0, (b - 0.5) * 0.07));
      } else m.makeScale(0, 0, 0);
      mesh.setMatrixAt(k, m);
      // a row or a column at a time, not the whole meadow
      if (++changed < 400 && !this.whole) { im.addUpdateRange(k * 16, 16); ic.addUpdateRange(k * 3, 3); }
    }
    this.waiting = waiting > 0;
    if (changed >= 400) this.whole = true;          // until it has gone to the card
    if (this.whole) { im.clearUpdateRanges(); ic.clearUpdateRanges(); }
    if (changed) { mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true; }
  }

  dispose() { this.tufts.geometry.dispose(); this.tufts.material.dispose(); this.tufts.dispose(); this.turf.forEach((t) => t.dispose()); this.floor.dispose(); this.lawn?.dispose(); this.mesh.removeFromParent(); }
}
const V = new THREE.Vector3();
