// Turns the 3D view's own meshes into something to fly into (world.js), and finds a clear place to take off.
import * as THREE from 'three';
import { SimWorld } from './world.js';
import { flat } from './flat.js';

export { flat };

export function worldFrom(p) {
  const tris = [], v = new THREE.Vector3(), m = new THREE.Matrix4();
  const addMesh = (mesh, matrix) => {
    const pos = mesh.geometry.attributes.position, ix = mesh.geometry.index;
    if (!pos) return;
    for (let i = 0, n = ix ? ix.count : pos.count; i < n; i++) {
      v.fromBufferAttribute(pos, ix ? ix.getX(i) : i).applyMatrix4(matrix);
      tris.push(v.x, v.y, v.z);
      if (tris.length % 9 === 0 && flat(tris, tris.length - 9)) tris.length -= 9;
    }
  };
  const S = p.sceneMeshes;
  if (S) {
    S.group.updateMatrixWorld(true);
    S.group.traverse((o) => {
      if (!o.isMesh || o.isLineSegments2 || o === S.roofGhostMesh || o === S.wallGhostMesh) return;
      if (o.isInstancedMesh) for (let i = 0; i < o.count; i++) { o.getMatrixAt(i, m); addMesh(o, m.premultiply(o.matrixWorld)); }
      else addMesh(o, o.matrixWorld);
    });
  }
  const boxes = [], bushes = [], q = new THREE.Quaternion(), s = new THREE.Vector3(), at = new THREE.Vector3();
  for (let i = 0; i < (p.boxInst?.count || 0); i++) {
    p.boxInst.getMatrixAt(i, m); m.decompose(at, q, s);
    boxes.push(at.x - s.x / 2, at.y, at.z - s.z / 2, at.x + s.x / 2, at.y + s.y, at.z + s.z / 2);
  }
  for (let i = 0; i < (p.bushInst?.count || 0); i++) {
    p.bushInst.getMatrixAt(i, m); m.decompose(at, q, s);
    bushes.push(at.x, at.y + s.y * 0.6, at.z, s.x * 0.9, s.y * 0.7);
  }
  const trees = (p.treeSpecs || []).map((t) => ({
    x: t.x, z: t.z, g: t.g, r: t.r, y0: t.g + Math.min(t.c, t.h - 1), y1: t.g + t.h, thick: Math.max(0.07, t.h / 56), fir: t.kind === 1,
  }));
  const wires = [];
  for (const c of p.sceneData?.power?.cables || []) for (let i = 0; i + 5 < c.p.length; i += 3) wires.push(c.p[i], c.p[i + 1], c.p[i + 2], c.p[i + 3], c.p[i + 4], c.p[i + 5]);
  return new SimWorld({
    half: p.half,
    groundAt: (x, z) => p.drawnGroundAt(x, z),
    earthAt: (x, z) => p.earthAt(x, z), quay: p.paved,
    waterAt: (x, z) => { const k = p.waterLevel ? p.idx(x, z) : -1; return k < 0 ? NaN : p.waterLevel[k]; },
    tris: Float32Array.from(tris), boxes: Float32Array.from(boxes), trees, bushes: Float32Array.from(bushes), wires: Float32Array.from(wires),
  });
}

// sweep() looks in one cell of the index, which takes in 0.3 m round it: longer ways go in steps of that
const REACH = 0.3;
function blocked(world, x, y, z, dx, dz, from, to) {
  for (let d = from; d < to - 1e-6; d += REACH) { const e = Math.min(to, d + REACH); if (world.sweep(x + dx * d, y, z + dz * d, x + dx * e, y, z + dz * e)) return true; }
  return false;
}

/** Metres of open air at eye height from (x, z) along a heading (radians, 0 = north, clockwise), at most `most` */
export function ahead(world, x, z, heading, most = 30) {
  const y = world.groundAt(x, z) + 1.5, dx = Math.sin(heading), dz = -Math.cos(heading);
  for (let d = 0; d < most; d += 1) if (blocked(world, x, y, z, dx, dz, d, d + 1) || world.foliage(x + dx * d, y, z + dz * d)) return d;
  return most;
}

/** Which way to look from an address's take-off (degrees): at the address if there's air between, else where it's most open */
export function outlook(world, x, z, to) {
  const at = Math.atan2(to[0] - x, z - to[1]);
  if (Math.hypot(to[0] - x, to[1] - z) > 6 && ahead(world, x, z, at) >= 8) return (at * 180) / Math.PI;
  let best = 0, most = -1;
  for (let i = 0; i < 16; i++) { const d = ahead(world, x, z, (i * Math.PI) / 8); if (d > most) { most = d; best = i * 22.5; } }
  return best;
}

/** Is there something overhead at (x, z), from h0 metres above the ground on? */
export function roofed(world, x, z, h0 = 1, g = world.groundAt(x, z)) {
  for (let h = h0; h < 60; h += 1.5) if (world.sweep(x, g + h, z, x, g + h + 1.5, z)) return true;
  return false;
}

/** Inside a building? A roof overhead and walls whichever way you look */
export function shutIn(world, x, y, z, most = 60) {
  if (!roofed(world, x, z, 0, y)) return false;
  for (let q = 0; q < 12; q++) {
    const dx = Math.sin((q * Math.PI) / 6), dz = -Math.cos((q * Math.PI) / 6);
    if (!blocked(world, x, y, z, dx, dz, 0, most)) return false;
  }
  return true;
}

export const PAD_R = 0.75;

/** The platform you take off from: level and solid, just clear of the highest ground under it, its foot in the lowest */
export function platform(world, x, z, r = PAD_R) {
  let top = world.groundAt(x, z), low = top;
  for (let q = 0; q < 16; q++) for (const d of [0.5, 1]) { const g = world.groundAt(x + Math.cos(q * 0.3927) * r * d, z + Math.sin(q * 0.3927) * r * d); if (g > top) top = g; if (g < low) low = g; }
  return { x, z, r, y: top + 0.03, low: low - 0.15 };
}

// The take-off pad, or the nearest spot to it with room to lift off, under the open sky. far: an address, out in the country, with room all round if there is any
export function clearPad(world, x, z, far = false) {
  const was = world.pad;
  world.pad = null;          // the platform that's there now isn't in the way of the next
  try { return findClear(world, x, z, far); } finally { world.pad = was; }
}

function findClear(world, x, z, far) {
  const ok = (a, b, room, steep) => {
    if (far ? !world.known(a, b) : Math.abs(a) > world.half - 12 || Math.abs(b) > world.half - 12) return false;
    const g = world.groundAt(a, b), slope = Math.max(Math.abs(world.groundAt(a + 0.5, b) - world.groundAt(a - 0.5, b)), Math.abs(world.groundAt(a, b + 0.5) - world.groundAt(a, b - 0.5)));
    if (!(slope < steep) || world.waterAt(a, b) > g) return false;
    if (roofed(world, a, b, 0.2, g)) return false;          // an address is the middle of a house, and a hall has room inside
    for (const h of [0.45, 1.2, 2.2, 3.5]) if (world.touch(a, g + h, b, 0.4)) return false;
    for (let q = 0; q < 8; q++) if (world.touch(a + Math.cos(q * 0.7854), g + 0.9, b + Math.sin(q * 0.7854), 0.3)) return false;          // the platform isn't half in a wall
    const y = platform(world, a, b).y + 0.2;          // nothing low stands up through it: a kerb, a little wall
    for (const [r, n] of [[0, 1], [0.3, 7], [0.58, 13]]) for (let q = 0; q < n; q++) if (world.touch(a + r * Math.cos((q * 6.2832) / n), y, b + r * Math.sin((q * 6.2832) / n), 0.17)) return false;
    for (let h = 0.45; h < 30; h += 1.2) if (world.foliage(a, g + h, b)) return false;     // straight up is how most people start
    for (let q = 0; q < 8; q++) for (const h of [0.3, 1.1]) if (world.foliage(a + 1.3 * Math.cos(q * 0.7854), g + h, b + 1.3 * Math.sin(q * 0.7854))) return false;      // leaves reach further than the bush they're on
    for (let q = 0; q < 8 && room; q++) if (ahead(world, a, b, (q * Math.PI) / 4, room) < room) return false;
    return true;
  };
  // level ground close by, then any slope the platform can stand on, then further and further off
  for (const [from, to, room, steep] of [...(far ? [[0, 70, 5, 0.35]] : []), [0, 6, 0, 0.12], [0, 70, 0, 0.35], [70, 200, 0, 0.35], [0, 200, 0, 0.8]]) {
    for (let r = from; r < to; r += r < 70 ? 1.5 : 4) {
      const n = r ? Math.ceil((r * 6.283) / (r < 70 ? 2 : 5)) : 1;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * 6.283, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
        if (ok(px, pz, room, steep)) return [px, pz];
      }
    }
  }
  return [x, z];
}
