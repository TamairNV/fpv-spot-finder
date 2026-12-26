import * as THREE from 'three';
import { boxes } from './crossingmesh.js';
import { BENCH, BIN, BOARD, BUS, LAMP, PHONE, PLANTER, POST, SHELTER, SIZE } from './stations.js';

// aKind as in carbody.js: 0 plastic, 2 glass, 4 lit at night
const DARK = [0.05, 0.06, 0.075], GREY = [0.4, 0.42, 0.44], PALE = [0.72, 0.73, 0.73], WOOD = [0.2, 0.12, 0.07], GLASS = [0.05, 0.07, 0.08], LIT = [0.75, 0.74, 0.68];
const RED = [0.42, 0.012, 0.015], BLACK = [0.02, 0.021, 0.024], GOLD = [0.5, 0.33, 0.06], CREAM = [0.7, 0.66, 0.52], STONE = [0.36, 0.35, 0.33], SOIL = [0.05, 0.035, 0.02], LEAF = [0.05, 0.13, 0.03], LEAF2 = [0.09, 0.19, 0.045], PINK = [0.55, 0.07, 0.2], YELLOW = [0.65, 0.42, 0.04];
const [W, H, D] = SIZE.shelter, [BW, BH, BY] = SIZE.board;
// a shelter's glass: you see through it, so it is drawn by itself; the pale strip that keeps people from walking into it is solid
const PANE = [0.62, 0.72, 0.7], SIDES = [...[-1.5, -0.5, 0.5, 1.5].map((k) => [k * (W / 4), -D / 2 + 0.05, W / 4 - 0.07, 0.02]), ...[-1, 1].map((e) => [e * (W / 2 - 0.04), -0.15, 0.02, D - 0.4])];
const PANES = SIDES.map(([x, z, w, d]) => [x, 1.32, z, w, 1.6, d, PANE]), STRIPS = SIDES.map(([x, z, w, d]) => [x, 1.42, z, w + 0.006, 0.07, d + 0.006, PALE]);
const SHAPES = {
  [SHELTER]: [
    ...STRIPS, ...[-2, -1, 0, 1, 2].map((k) => [k * (W / 4) * 0.985, H / 2, -D / 2 + 0.05, 0.07, H, 0.07, DARK]), [0, 0.3, -D / 2 + 0.05, W, 0.42, 0.05, GREY], [0, H - 0.16, -D / 2 + 0.05, W, 0.12, 0.07, DARK],
    ...[-1, 1].flatMap((e) => [[e * (W / 2 - 0.04), H / 2, D / 2 - 0.3, 0.07, H, 0.07, DARK], [e * (W / 2 - 0.04), 0.3, -0.15, 0.05, 0.42, D - 0.4, GREY]]),
    [0, H - 0.04, 0.02, W + 0.3, 0.1, D + 0.3, DARK], [0, H - 0.11, 0, W - 0.5, 0.04, 0.12, LIT, 4], [0, 0.48, -D / 2 + 0.36, W - 0.7, 0.05, 0.36, WOOD], ...[-1, 0, 1].map((k) => [k * 1.5, 0.23, -D / 2 + 0.36, 0.06, 0.46, 0.3, DARK]),
  ],
  [LAMP]: [[0, 0.35, 0, 0.17, 0.7, 0.17, DARK], [0, SIZE.lamp / 2, 0, 0.09, SIZE.lamp, 0.09, DARK], [0, SIZE.lamp - 0.05, 0.4, 0.07, 0.07, 0.8, DARK], [0, SIZE.lamp - 0.06, 0.85, 0.24, 0.09, 0.5, DARK], [0, SIZE.lamp - 0.115, 0.85, 0.18, 0.02, 0.42, LIT, 4]],
  [BENCH]: [...[-0.13, 0.02, 0.17].map((z) => [0, 0.46, z, 1.6, 0.04, 0.12, WOOD]), [0, 0.68, -0.23, 1.6, 0.1, 0.04, WOOD], [0, 0.85, -0.25, 1.6, 0.1, 0.04, WOOD], ...[-0.65, 0.65].flatMap((x) => [[x, 0.22, 0, 0.06, 0.44, 0.4, DARK], [x, 0.66, -0.27, 0.05, 0.5, 0.05, DARK]])],
  [BIN]: [[0, 0.44, 0, 0.44, 0.88, 0.5, BLACK, 0, 'round'], [0, 0.78, 0, 0.51, 0.05, 0.515, GOLD, 0, 'round'], [0, 0.99, 0, 0.36, 0.14, 0.36, BLACK, 0, 'round'], [0, 1.08, 0, 0.56, 0.1, 0.2, BLACK, 0, 'round']],
  [POST]: [[0, 0.09, 0, 0.5, 0.18, 0.48, BLACK, 0, 'round'], [0, 0.8, 0, 0.42, 1.26, 0.42, RED, 0, 'round'], [0, 1.45, 0, 0.5, 0.08, 0.5, RED, 0, 'round'], [0, 1.54, 0, 0.46, 0.12, 0.16, RED, 0, 'round'], [0, 1.22, 0.2, 0.26, 0.045, 0.05, BLACK], [0, 0.92, 0.2, 0.16, 0.22, 0.035, CREAM]],
  [PHONE]: [[0, 0.09, 0, 0.92, 0.18, 0.92, BLACK], [0, 1.2, 0, 0.74, 1.9, 0.74, GLASS, 2], [0, 0.36, 0, 0.86, 0.36, 0.86, RED], [0, 2.18, 0, 0.9, 0.34, 0.9, RED], [0, 2.2, 0, 0.6, 0.12, 0.915, CREAM], [0, 2.2, 0, 0.915, 0.12, 0.6, CREAM], [0, 2.4, 0, 1.0, 0.16, 0.42, RED, 0, 'round'],
    ...[-1, 1].flatMap((a) => [-1, 1].map((b) => [a * 0.39, 1.15, b * 0.39, 0.1, 1.95, 0.1, RED])), ...[0.78, 1.04, 1.3, 1.56, 1.82].map((y) => [0, y, 0, 0.8, 0.035, 0.8, RED]), ...[-1, 1].flatMap((e) => [[e * 0.17, 1.2, 0, 0.03, 1.6, 0.8, RED], [0, 1.2, e * 0.17, 0.8, 1.6, 0.03, RED]])],
  [PLANTER]: [[0, 0.27, 0, 1.6, 0.54, 0.7, STONE], [0, 0.56, 0, 1.48, 0.04, 0.58, SOIL], [-0.5, 0.72, 0.02, 0.6, 0.5, 0.56, LEAF, 0, 'leafy'], [0.02, 0.8, -0.03, 0.66, 0.66, 0.58, LEAF2, 0, 'leafy'], [0.52, 0.71, 0.03, 0.56, 0.46, 0.55, LEAF, 0, 'leafy'],
    ...[[-0.62, 0.93, 0.1], [-0.38, 0.9, 0.2], [0.42, 0.92, 0.14], [0.64, 0.86, 0.16], [0.5, 0.92, -0.12], [-0.5, 0.94, -0.12]].map(([x, y, z], k) => [x, y, z, 0.13, 0.1, 0.13, k % 2 ? YELLOW : PINK, 0, 'leafy'])],
  [BUS]: [[0, 1.37, 0, 0.09, 2.75, 0.09, GREY, 0, 'round'], [0, 2.48, 0.25, 0.04, 0.5, 0.44, RED], [0, 2.52, 0.25, 0.045, 0.2, 0.34, PALE], [0, 1.45, 0.06, 0.32, 0.5, 0.03, PALE]],
  [BOARD]: [...[-1, 1].map((e) => [e * (BW / 2 - 0.2), (BY + BH) / 2, 0, 0.08, BY + BH, 0.08, GREY]), [0, BY + BH / 2, 0, BW + 0.06, BH + 0.06, 0.05, DARK]],
};
const ROWS = 16, PX = [1024, 64];

/** Shelters, lamps, benches and name boards round you: a draw for each sort, one for the shelters' glass */
export class StationMeshes {
  constructor(mat, sign, max = 320) {
    this.group = new THREE.Group(); this.group.name = 'stations'; this.max = max; this.sign = sign;
    this.of = Object.entries(SHAPES).map(([k, list]) => {
      const o = new THREE.InstancedMesh(boxes(list), mat, max); o.count = 0; o.frustumCulled = false; o.castShadow = o.receiveShadow = true; o.setColorAt(0, new THREE.Color(1, 1, 1)); this.group.add(o); return [Number(k), o];
    });
    this.clear = new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, opacity: 0.2, depthWrite: false, roughness: 0.12, metalness: 0 });
    this.glass = new THREE.InstancedMesh(boxes(PANES), this.clear, max); this.glass.count = 0; this.glass.frustumCulled = false; this.glass.receiveShadow = true; this.group.add(this.glass);
    this.names = new THREE.Mesh(new THREE.BufferGeometry(), sign); this.names.receiveShadow = true; this.names.frustumCulled = false; this.names.visible = false; this.group.add(this.names);
  }

  /** things as from stationThings(), in the group's own metres, the nearest first */
  put(things) {
    const M = new THREE.Matrix4(), v = new THREE.Vector3(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
    for (const [k, o] of this.of) {
      let n = 0;
      for (const t of things) if (t.what === k && n < this.max) o.setMatrixAt(n++, M.compose(v.set(t.x, t.y, t.z), q.setFromAxisAngle(up, Math.PI / 2 - t.a), one));
      o.count = n; o.instanceMatrix.needsUpdate = true;
      if (k === SHELTER) { this.glass.instanceMatrix.array.set(o.instanceMatrix.array); this.glass.count = n; this.glass.instanceMatrix.needsUpdate = true; }
    }
    const rows = new Map(), pos = [], nor = [], uv = [], index = [];
    let boards = 0;
    for (const t of things) {
      if (t.what !== BOARD || ++boards > this.max || !t.name) continue;          // no lettering without its board
      if (!rows.has(t.name)) { if (rows.size >= ROWS) continue; rows.set(t.name, rows.size); }
      const r = rows.get(t.name), f = [Math.cos(t.a), Math.sin(t.a)];
      for (const e of [1, -1]) {                                                 // both sides
        const n = pos.length / 3, fx = f[0] * e, fz = f[1] * e, rx = fz, rz = -fx;          // to the right of someone who reads it
        for (const [a, b] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
          pos.push(t.x + rx * a * BW / 2 + fx * 0.032, t.y + BY + b * BH, t.z + rz * a * BW / 2 + fz * 0.032); nor.push(fx, 0, fz); uv.push((a + 1) / 2, 1 - (r + 1 - b) / ROWS);
        }
        index.push(n, n + 1, n + 2, n, n + 2, n + 3);
      }
    }
    this.names.geometry.dispose(); const g = (this.names.geometry = new THREE.BufferGeometry());
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(index);
    this.names.visible = pos.length > 0;
    const all = [...rows.keys()].join('|');
    if (all && all !== this.painted) { this.painted = all; paint(this.sign.map, [...rows.keys()]); }
  }

  dispose() { this.glass.geometry.dispose(); this.glass.dispose(); this.clear.dispose(); for (const [, o] of this.of) { o.geometry.dispose(); o.dispose(); } this.names.geometry.dispose(); }
}

/** The boards' own material: one picture with a line for each name */
export function signMaterial() {
  const c = document.createElement('canvas'); c.width = PX[0]; c.height = PX[1] * ROWS;
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8;
  paint(map, []);
  return new THREE.MeshStandardMaterial({ map, roughness: 0.55, metalness: 0 });
}

function paint(map, names) {
  const c = map.image, g = c.getContext('2d'), [w, h] = PX;
  g.fillStyle = '#eceae2'; g.fillRect(0, 0, w, c.height); g.fillStyle = '#17233f'; g.textAlign = 'center'; g.textBaseline = 'middle';
  names.forEach((n, i) => {
    g.save(); g.translate(w / 2, i * h + h / 2 + 2);
    g.scale(w / h / (BW / BH), 1);                                               // the picture is wider than the board
    g.font = '600 42px Helvetica, Arial, sans-serif'; g.fillText(n, 0, 0, (h * BW * 0.92) / BH); g.restore();
  });
  map.needsUpdate = true;
}
