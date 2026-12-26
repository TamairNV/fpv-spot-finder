// Rasterise a decoded scene3d (roof triangles, wall perimeters, barriers, tree crowns with crown underside)
// into a 1 m (or 2 m) signal grid with the same interface signal.js, linesignal.js and standfind.js use:
// { w, n, res, half, idx(x, z), groundAt(x, z), g, h, cls, cb }. Pure, no THREE.js import.
import { sceneTreeDimensions } from './scene3d.js';
import { bridgeSpans } from './spans.js';
import { HARD, previewObjectFilter, sceneLumpCells, SCENE_LUMP_WIDTH } from './previewcls.js';

const GROUND = 0, TREE = 4, BUILDING = 5, DECK = 6;

export function buildSignalGrid(pngGrid, scene, { res = 1 } = {}) {
  const pngN = pngGrid.w ?? pngGrid.n;
  const pngRes = pngGrid.res;
  const sizeM = pngN * pngRes;
  const half = sizeM / 2;
  const w = Math.max(1, Math.round(sizeM / res));
  const N = w * w;

  const g = new Float32Array(N);
  const h = new Float32Array(N);
  const cls = new Uint8Array(N);
  const cb = new Float32Array(N);

  const keepObject = scene && previewObjectFilter(scene, pngN, pngRes, half, pngGrid.cls);

  for (let i = 0; i < w; i++) {
    const z = (i + 0.5) * res - half;
    const pi = Math.min(pngN - 1, Math.max(0, Math.floor((z + half) / pngRes)));
    const piOff = pi * pngN;
    const iOff = i * w;
    for (let j = 0; j < w; j++) {
      const x = (j + 0.5) * res - half;
      const pj = Math.min(pngN - 1, Math.max(0, Math.floor((x + half) / pngRes)));
      const pk = piOff + pj;
      const k = iOff + j;
      g[k] = pngGrid.g[pk];
      let c = pngGrid.cls[pk];
      let hk = pngGrid.h[pk];
      if (keepObject && c !== DECK && !keepObject(pk, c, hk)) {      // decks stay: they block from above
        if (c === BUILDING || c === TREE || c === HARD) c = GROUND;
        hk = 0;
      }
      if (c === DECK && keepObject?.noDeck(pk)) { c = GROUND; hk = 0; }
      cls[k] = c;
      h[k] = hk;
    }
  }

  const stampSolid = (k, cellCls, heightAboveGround) => {
    if (heightAboveGround <= 0.05) return;
    if (cls[k] === DECK && h[k] >= heightAboveGround) return;
    if (cls[k] === BUILDING || cls[k] === HARD) {
      if (cellCls === BUILDING) cls[k] = BUILDING;
      h[k] = Math.max(h[k], heightAboveGround);
      return;
    }
    cls[k] = cellCls;
    h[k] = heightAboveGround;
    cb[k] = 0;
  };

  // Match the preview's 2 m columns, including when rasterising onto a finer grid.
  for (const [k, height] of ['blk', 'low'].flatMap((which) => [...sceneLumpCells(scene, pngN, pngRes, half, pngGrid.cls, which)])) {
    const x = (k % pngN + 0.5) * pngRes, z = (Math.floor(k / pngN) + 0.5) * pngRes;
    const r = SCENE_LUMP_WIDTH / 2;
    const j0 = Math.max(0, Math.floor((x - r) / res)), j1 = Math.min(w, Math.ceil((x + r) / res));
    const i0 = Math.max(0, Math.floor((z - r) / res)), i1 = Math.min(w, Math.ceil((z + r) / res));
    for (let i = i0; i < i1; i++) {
      for (let j = j0; j < j1; j++) {
        const cell = i * w + j;
        if (cls[cell] !== DECK) stampSolid(cell, HARD, height);
      }
    }
  }

  // 1. Buildings: rasterise exact roof triangles + wall ring perimeters
  if (scene?.b?.length) {
    for (const b of scene.b) {
      const v = b.v, f = b.f;
      for (let fi = 0; fi < f.length; fi += 3) {
        const i0 = f[fi] * 3, i1 = f[fi + 1] * 3, i2 = f[fi + 2] * 3;
        const x0 = v[i0], y0 = v[i0 + 1], z0 = v[i0 + 2];
        const x1 = v[i1], y1 = v[i1 + 1], z1 = v[i1 + 2];
        const x2 = v[i2], y2 = v[i2 + 1], z2 = v[i2 + 2];
        const denom = (z1 - z2) * (x0 - x2) + (x2 - x1) * (z0 - z2);
        if (Math.abs(denom) < 1e-8) continue;
        const invDenom = 1 / denom;

        const minX = Math.min(x0, x1, x2), maxX = Math.max(x0, x1, x2);
        const minZ = Math.min(z0, z1, z2), maxZ = Math.max(z0, z1, z2);
        const j0 = Math.max(0, Math.floor((minX + half) / res));
        const j1 = Math.min(w - 1, Math.floor((maxX + half) / res));
        const r0 = Math.max(0, Math.floor((minZ + half) / res));
        const r1 = Math.min(w - 1, Math.floor((maxZ + half) / res));

        for (let r = r0; r <= r1; r++) {
          const cz = (r + 0.5) * res - half;
          const rOff = r * w;
          for (let j = j0; j <= j1; j++) {
            const cx = (j + 0.5) * res - half;
            const w0 = ((z1 - z2) * (cx - x2) + (x2 - x1) * (cz - z2)) * invDenom;
            if (w0 < -1e-5) continue;
            const w1 = ((z2 - z0) * (cx - x2) + (x0 - x2) * (cz - z2)) * invDenom;
            if (w1 < -1e-5) continue;
            const w2 = 1 - w0 - w1;
            if (w2 < -1e-5) continue;
            const yRoof = w0 * y0 + w1 * y1 + w2 * y2;
            const k = rOff + j;
            stampSolid(k, BUILDING, yRoof - g[k]);
          }
        }
      }
      // Stamp wall ring perimeter so thin edges/gables stay solid
      const step = res * 0.5;
      for (const ring of b.w) {
        const m = ring.length / 3;
        for (let q = 0; q < m; q++) {
          const nq = (q + 1) % m;
          const ax = ring[q * 3], az = ring[q * 3 + 1], ay = ring[q * 3 + 2];
          const bx = ring[nq * 3], bz = ring[nq * 3 + 1], by = ring[nq * 3 + 2];
          const segs = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
          for (let s = 0; s <= segs; s++) {
            const t = s / segs;
            const px = ax + (bx - ax) * t, pz = az + (bz - az) * t, py = ay + (by - ay) * t;
            const j = Math.floor((px + half) / res), r = Math.floor((pz + half) / res);
            if (r < 0 || j < 0 || r >= w || j >= w) continue;
            const k = r * w + j;
            stampSolid(k, BUILDING, py - g[k]);
          }
        }
      }
    }
  }

  // 2. Barriers: walls & fences as HARD, hedges as TREE (foliage from ground up)
  if (scene?.bar?.length) {
    const step = res * 0.5;
    for (const br of scene.bar) {
      const p = br.p;
      const isHedge = br.k === 'hedge';
      for (let q = 0; q + 3 < p.length; q += 2) {
        const ax = p[q], az = p[q + 1], bx = p[q + 2], bz = p[q + 3];
        const segs = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
        for (let s = 0; s <= segs; s++) {
          const t = s / segs;
          const px = ax + (bx - ax) * t, pz = az + (bz - az) * t;
          const j = Math.floor((px + half) / res), r = Math.floor((pz + half) / res);
          if (r < 0 || j < 0 || r >= w || j >= w) continue;
          const k = r * w + j;
          if (isHedge) {
            if (cls[k] === BUILDING || cls[k] === DECK || cls[k] === HARD) continue;
            if (cls[k] !== TREE) {
              cls[k] = TREE;
              h[k] = br.h;
              cb[k] = 0;
            } else {
              if (br.h > h[k]) h[k] = br.h;
              cb[k] = 0;
            }
          } else {
            stampSolid(k, HARD, br.h);
          }
        }
      }
    }
  }

  // 3. Trees: ellipsoid crowns with crown underside `cb`
  if (scene?.trees?.length) {
    for (const tr of scene.trees) {
      const tx = tr.x, tz = tr.z;
      const { h: th, r: rad, c: tc } = sceneTreeDimensions(tr);
      const mid = (th + tc) * 0.5;
      const hh = Math.max(0.4, (th - tc) * 0.5);
      const r2 = rad * rad;
      const j0 = Math.max(0, Math.floor((tx - rad + half) / res));
      const j1 = Math.min(w - 1, Math.floor((tx + rad + half) / res));
      const r0 = Math.max(0, Math.floor((tz - rad + half) / res));
      const r1 = Math.min(w - 1, Math.floor((tz + rad + half) / res));
      let stamped = false;

      const stampTreeCell = (k, rf) => {
        if (cls[k] === BUILDING || cls[k] === DECK || cls[k] === HARD) return;
        const topH = mid + hh * rf;
        const botH = Math.max(0, mid - hh * rf);
        if (cls[k] !== TREE) {
          cls[k] = TREE;
          h[k] = topH;
          cb[k] = botH;
        } else {
          if (topH > h[k]) h[k] = topH;
          if (botH < cb[k]) cb[k] = botH;
        }
      };

      for (let r = r0; r <= r1; r++) {
        const cz = (r + 0.5) * res - half;
        const dz2 = (cz - tz) ** 2;
        const rOff = r * w;
        for (let j = j0; j <= j1; j++) {
          const cx = (j + 0.5) * res - half;
          const d2 = (cx - tx) ** 2 + dz2;
          if (d2 > r2) continue;
          const rf = Math.sqrt(Math.max(0, 1 - d2 / r2));
          stampTreeCell(rOff + j, rf);
          stamped = true;
        }
      }
      if (!stamped) {
        const cj = Math.floor((tx + half) / res), cr = Math.floor((tz + half) / res);
        if (cr >= 0 && cj >= 0 && cr < w && cj < w) stampTreeCell(cr * w + cj, 1);
      }
    }
  }

  const idx = (x, z) => {
    const j = Math.floor((x + half) / res);
    const i = Math.floor((z + half) / res);
    if (i < 0 || j < 0 || i >= w || j >= w) return -1;
    return i * w + j;
  };
  const groundAt = (x, z) => {
    const k = idx(x, z);
    return k < 0 ? 0 : g[k];
  };

  return { w, n: w, res, half, g, h, cls, cb, idx, groundAt, spans: bridgeSpans(scene, w, res, half) };
}
