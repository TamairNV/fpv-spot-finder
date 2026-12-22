import { bridgeCells, buildFootprintMask, WALL_ECHO_M } from './scene3d.js';

// Class of a pixel in a 3D preview PNG (spotfinder/export.py write_preview): R = class * 40
// (0 ground, 1 water, 2 road, 3 path, 4 tree, 5 building, 6 bridge/viaduct deck), or R = 10 for a hard
// thing the EA Vegetation Object Model says isn't vegetation (wall, van, shed, mast). 7 * 40 won't fit in
// a byte, and older code reads R = 10 as round(0.25) = ground clutter, which is what it drew before.
export const HARD = 7;

export function decodeCls(r) {
  return r >= 5 && r <= 15 ? HARD : Math.round(r / 40);
}

export const SCENE_LUMP_WIDTH = 2;

export function previewObjectFilter(scene, n, res, half) {
  const footprint = scene?.hasBuildings || scene?.hasBarriers ? buildFootprintMask(scene, n, res, half) : null;
  const walls = scene?.hasBuildings ? buildFootprintMask({ b: scene.b }, n, res, half, WALL_ECHO_M) : null;
  const bridge = scene?.hasBridges ? bridgeCells(scene, n, res, half) : null;
  return (k, cls, h) => {
    if (h < 0.75 || cls === 1 || cls === 2) return false;
    if (cls === 4) return !scene?.hasTrees && h >= 1.6;
    if (cls === 5) return !scene?.hasBuildings;
    if (cls === 6) return !bridge?.[k];
    return !footprint?.[k] && !(h >= 2.5 && (walls?.[k] || scene?.blk));
  };
}

export function sceneLumpCells(scene, n, res, half, cls) {
  const lumps = new Map();
  for (let q = 0; scene?.blk && q < scene.blk.length; q += 3) {
    const j = Math.floor((scene.blk[q] + half) / res);
    const i = Math.floor((scene.blk[q + 1] + half) / res);
    const k = i * n + j;
    if (i >= 0 && j >= 0 && i < n && j < n && cls[k] !== 6 && (cls[k] !== 5 || scene.hasBuildings)) {
      lumps.set(k, Math.max(lumps.get(k) || 0, scene.blk[q + 2]));
    }
  }
  return lumps;
}
