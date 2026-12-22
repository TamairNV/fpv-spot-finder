// Turns the 3D view's own meshes into something to fly into (world.js), and finds a clear place to take off.
import * as THREE from 'three';
import { SimWorld } from './world.js';

// A triangle with no area has no surface to hit, and no safe closest point
export function flat(t, i) {
  const ax = t[i + 3] - t[i], ay = t[i + 4] - t[i + 1], az = t[i + 5] - t[i + 2];
  const bx = t[i + 6] - t[i], by = t[i + 7] - t[i + 1], bz = t[i + 8] - t[i + 2];
  return !(Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) > 1e-6);
}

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
    x: t.x, z: t.z, g: t.g, r: t.r, y0: t.g + Math.min(t.c, t.h - 1), y1: t.g + t.h, thick: Math.max(0.07, t.h / 56),
  }));
  const wires = [];
  for (const c of p.sceneData?.power?.cables || []) for (let i = 0; i + 5 < c.p.length; i += 3) wires.push(c.p[i], c.p[i + 1], c.p[i + 2], c.p[i + 3], c.p[i + 4], c.p[i + 5]);
  return new SimWorld({
    half: p.half,
    groundAt: (x, z) => p.drawnGroundAt(x, z),
    waterAt: (x, z) => { const k = p.waterLevel ? p.idx(x, z) : -1; return k < 0 ? NaN : p.waterLevel[k]; },
    tris: Float32Array.from(tris), boxes: Float32Array.from(boxes), trees, bushes: Float32Array.from(bushes), wires: Float32Array.from(wires),
  });
}

// The take-off pad, or the nearest spot to it with room to lift off
export function clearPad(world, x, z) {
  const ok = (a, b) => {
    if (Math.abs(a) > world.half - 12 || Math.abs(b) > world.half - 12) return false;
    const g = world.groundAt(a, b);
    if (world.waterAt(a, b) > g) return false;
    for (const h of [0.45, 1.2, 2.2, 3.5]) if (world.touch(a, g + h, b, 0.4)) return false;
    for (let h = 0.45; h < 30; h += 1.2) if (world.foliage(a, g + h, b)) return false;     // straight up is how most people start
    return Math.abs(world.groundAt(a + 0.5, b) - world.groundAt(a - 0.5, b)) < 0.35 && Math.abs(world.groundAt(a, b + 0.5) - world.groundAt(a, b - 0.5)) < 0.35;
  };
  for (let r = 0; r < 70; r += 1.5) {
    const n = r ? Math.ceil((r * 6.283) / 2) : 1;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * 6.283, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
      if (ok(px, pz)) return [px, pz];
    }
  }
  return [x, z];
}
