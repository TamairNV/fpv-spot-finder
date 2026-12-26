import { eachCell } from './waterarrays.js';
import { buildFootprintMask, WALL_ECHO_M } from './scene3d.js';
import { bridgeSpans } from './spans.js';

// Class of a pixel in a 3D preview PNG (spotfinder/export.py write_preview): R = class * 40
// (0 ground, 1 water, 2 road, 3 path, 4 tree, 5 building, 6 bridge/viaduct deck), or R = 10 for a hard
// thing the EA Vegetation Object Model says isn't vegetation (wall, van, shed, mast). 7 * 40 won't fit in
// a byte, and older code reads R = 10 as round(0.25) = ground clutter, which is what it drew before.
export const HARD = 7;

export function decodeCls(r) {
  return r >= 5 && r <= 15 ? HARD : Math.round(r / 40);
}

export const SCENE_LUMP_WIDTH = 2;

// a bridge is drawn over this cell or one next to it
function besideSpan(spans, k, n) {
  const j = k % n;
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) if (j + b >= 0 && j + b < n && spans.has(k + a * n + b)) return true;
  return false;
}

/** The preview's deck cells that belong to a bridge the scene draws: a patch of them that touches one is that bridge, however far its ragged rim
 * reaches (trees beside a viaduct were deck there, and hung in the air as grey slabs) */
export function drawnDecks(cls, spans, n) {
  const out = new Uint8Array(n * n), todo = [];
  if (!spans?.size || !cls) return out;
  const add = (k) => { out[k] = 1; todo.push(k); };
  for (let k = 0; k < n * n; k++) if (cls[k] === 6 && !out[k] && besideSpan(spans, k, n)) add(k);
  while (todo.length) {
    const k = todo.pop(), j = k % n;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const q = k + a * n + b; if (j + b >= 0 && j + b < n && q >= 0 && q < n * n && cls[q] === 6 && !out[q]) add(q); }
  }
  return out;
}

/** all: the whole preview's classes, to know which deck cells belong together */
export function previewObjectFilter(scene, n, res, half, all = null) {
  const footprint = scene?.hasBuildings || scene?.hasBarriers ? buildFootprintMask(scene, n, res, half) : null;
  const walls = scene?.hasBuildings ? buildFootprintMask({ b: scene.b }, n, res, half, WALL_ECHO_M) : null;
  // the preview's deck blocks go where a bridge is drawn; its ragged rim, one cell out, too
  const spans = bridgeSpans(scene, n, res, half), decks = all && spans ? drawnDecks(all, spans, n) : null;
  const keep = (k, cls, h) => {
    if (h < 0.75 || cls === 1 || cls === 2) return false;
    if (cls === 4) return !scene?.hasTrees && h >= 1.6;
    if (cls === 5) return !scene?.hasBuildings;
    if (cls === 6) return !(spans && (decks?.[k] || besideSpan(spans, k, n)));
    return !footprint?.[k] && !(h >= 2.5 && (walls?.[k] || scene?.blk));
  };
  keep.noDeck = (k) => Boolean(decks?.[k]) && !besideSpan(spans, k, n);          // deck in the preview, but the real one doesn't reach here
  return keep;
}

/** What the map draws as sea and is beach at half tide becomes ground. Returns a new array, or cls. */
export function dryBeach(cls, scene, n) {
  if (!scene?.dry?.length) return cls;
  const out = cls.slice();
  eachCell(scene.dry, n, (k) => { if (out[k] === 1) out[k] = 0; });
  return out;
}

/** The map's whole water (`water`: runs [row, first column, columns]): a preview has one class per cell, and a deck, a crown or a
 * pier in the river made it dry there. Only where the scene draws that thing itself. Returns a new array, or cls. */
export function fillWater(cls, scene, n, spans) {
  if (!scene?.water?.length) return cls;
  const out = cls.slice(), decks = spans ? drawnDecks(cls, spans, n) : null;
  const drawn = (k, c) => (c === 4 ? scene.hasTrees : c === 5 ? scene.hasBuildings : c === 6 ? Boolean(decks?.[k]) : c === HARD ? Boolean(scene.blk) : c === 0);
  eachCell(scene.water, n, (k) => { if (out[k] !== 1 && drawn(k, out[k])) out[k] = 1; });
  return out;
}

/** Cell -> height of the scene's solid lumps; which = 'low': of those that aren't really blocks (scene3d.js) */
export function sceneLumpCells(scene, n, res, half, cls, which = 'blk') {
  const lumps = new Map(), list = scene?.[which];
  for (let q = 0; list && q < list.length; q += 3) {
    const j = Math.floor((list[q] + half) / res);
    const i = Math.floor((list[q + 1] + half) / res);
    const k = i * n + j;
    if (i >= 0 && j >= 0 && i < n && j < n && cls[k] !== 6 && (cls[k] !== 5 || scene.hasBuildings)) {
      lumps.set(k, Math.max(lumps.get(k) || 0, list[q + 2]));
    }
  }
  return lumps;
}
