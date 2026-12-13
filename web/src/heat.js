import { slowNet } from './settle.js';
// Spotter heatmap tile renderer: decodes region heat PNGs (via their monotonic alpha channel)
// into crisp 512x512 @2x raster tiles of rounded squares with small gaps in the 3 lime bands.

export const HEAT_PALETTE = ['#eef6c4', '#dcf27f', '#c6f432'];
// A hint under the map, not a layer on top of it: flat tints with no rims, and the weakest band (half
// of all squares) left out. Street map: a darker lime, as it's drawn under the roads on near-white ground.
export const HEAT_INK = {
  streets: { rgb: ['#eef6c4', '#a9cf3a', '#8fbf1f'], alpha: [0, 0.2, 0.36] },
  satellite: { rgb: HEAT_PALETTE, alpha: [0, 0.16, 0.3] },
};
export const TILE_PX = 512;
export const CELLS_PER_TILE = 16;
export const CELL_PITCH = TILE_PX / CELLS_PER_TILE; // 32
export const CELL_INSET = 2;
export const CELL_SIZE = CELL_PITCH - CELL_INSET * 2; // 28
export const CELL_RADIUS = 5;
export const HI_MIN_TILE_Z = 13;

// Exact inverse of spotfinder/export.py's `alpha = np.round(30 + 190 * lv ** 1.2)`.
export const ALPHA_TO_VAL = (() => {
  const lut = new Uint8Array(256);
  for (let a = 0; a < 256; a++) {
    if (a === 0) lut[a] = 0;
    else if (a <= 30) lut[a] = 1;
    else if (a >= 220) lut[a] = 255;
    else lut[a] = Math.max(1, Math.min(255, Math.round(1 + 254 * Math.pow((a - 30) / 190, 1 / 1.2))));
  }
  return lut;
})();

export function decodeAlphaGrid(rgba, width, height) {
  const n = width * height;
  const data = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    data[i] = ALPHA_TO_VAL[rgba[i * 4 + 3]];
  }
  return { width, height, data };
}

export function lonToMercX(lon) {
  return (lon + 180) / 360;
}

export function latToMercY(lat) {
  const rad = (lat * Math.PI) / 180;
  return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
}

export function cornersToMercRect(corners) {
  const [[w, n], [e], [, s]] = corners;
  return {
    x0: lonToMercX(w),
    y0: latToMercY(n),
    x1: lonToMercX(e),
    y1: latToMercY(s),
  };
}

export function heatBounds(corners) {
  const [[w, n], [e], [, s]] = corners;
  return [w, s, e, n];
}

export function scoreToBand(score) {
  if (score < 32) return 0;
  if (score < 112) return 1;
  if (score < 188) return 2;
  return 3;
}

export function sampleTileBands(grid, mercRect, tz, tx, ty, cellsPerTile = CELLS_PER_TILE) {
  const bands = new Uint8Array(cellsPerTile * cellsPerTile);
  let hasAny = false;
  if (!grid || !mercRect || !grid.width || !grid.height) return { bands, hasAny };

  const numTiles = Math.pow(2, tz);
  const tileX0 = tx / numTiles;
  const tileX1 = (tx + 1) / numTiles;
  const tileY0 = ty / numTiles;
  const tileY1 = (ty + 1) / numTiles;

  if (tileX1 <= mercRect.x0 || tileX0 >= mercRect.x1 || tileY1 <= mercRect.y0 || tileY0 >= mercRect.y1) {
    return { bands, hasAny };
  }

  const totalCells = cellsPerTile * numTiles;
  const spanX = mercRect.x1 - mercRect.x0;
  const spanY = mercRect.y1 - mercRect.y0;
  if (spanX <= 0 || spanY <= 0) return { bands, hasAny };

  const { width, height, data } = grid;
  const baseCellX = tx * cellsPerTile;
  const baseCellY = ty * cellsPerTile;

  for (let r = 0; r < cellsPerTile; r++) {
    const cy0 = (baseCellY + r) / totalCells;
    const cy1 = (baseCellY + r + 1) / totalCells;
    const fy0 = ((cy0 - mercRect.y0) / spanY) * height;
    const fy1 = ((cy1 - mercRect.y0) / spanY) * height;
    if (fy1 <= 0 || fy0 >= height) continue;

    const py0 = Math.max(0, Math.floor(fy0));
    const py1 = Math.min(height, Math.ceil(fy1));

    for (let c = 0; c < cellsPerTile; c++) {
      const cx0 = (baseCellX + c) / totalCells;
      const cx1 = (baseCellX + c + 1) / totalCells;
      const fx0 = ((cx0 - mercRect.x0) / spanX) * width;
      const fx1 = ((cx1 - mercRect.x0) / spanX) * width;
      if (fx1 <= 0 || fx0 >= width) continue;

      const px0 = Math.max(0, Math.floor(fx0));
      const px1 = Math.min(width, Math.ceil(fx1));

      let band = 0;
      if (px1 <= px0 || py1 <= py0) {
        const sx = Math.min(width - 1, Math.max(0, Math.floor((fx0 + fx1) / 2)));
        const sy = Math.min(height - 1, Math.max(0, Math.floor((fy0 + fy1) / 2)));
        band = scoreToBand(data[sy * width + sx]);
      } else {
        let maxVal = 0;
        let nzCount = 0;
        const totalCount = (py1 - py0) * (px1 - px0);
        for (let py = py0; py < py1; py++) {
          const rowOff = py * width;
          for (let px = px0; px < px1; px++) {
            const v = data[rowOff + px];
            if (v > 0) {
              nzCount++;
              if (v > maxVal) maxVal = v;
            }
          }
        }
        if (nzCount > 0) {
          const score = maxVal * Math.sqrt(nzCount / totalCount);
          band = scoreToBand(score);
        }
      }

      if (band > 0) {
        bands[r * cellsPerTile + c] = band;
        hasAny = true;
      }
    }
  }

  return { bands, hasAny };
}

// ---------------------------------------------------------------- browser / protocol

const contexts = new Map();
let nextGen = 0;

// `url` gives one image for every zoom (the country-wide layer, national_heat_<drone>.png).
export function setHeatContext({ base, profile, corners, loCorners, ink = 'streets', url = null }) {
  const gen = String(++nextGen);
  contexts.set(gen, {
    ink: HEAT_INK[ink],
    loUrl: url || `${base}/heatlo_${profile}.png`,
    hiUrl: url || `${base}/heat_${profile}.png`,
    loRect: cornersToMercRect(loCorners || corners),
    hiRect: cornersToMercRect(corners),
    keep: !!url,
  });
  // the country-wide layer keeps only its newest context, and region churn never evicts it
  for (const [g, c] of contexts) if (url && c.keep && g !== gen) contexts.delete(g);
  while (contexts.size > 5) {
    const oldest = [...contexts.entries()].find(([, c]) => !c.keep)?.[0];
    if (oldest == null) break;
    contexts.delete(oldest);
  }
  return gen;
}

const GRID_CACHE_MAX = 4;
const gridCache = new Map();
const inFlight = new Map();

function decodeBlobToRgba(blob) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob).then((bmp) => {
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(bmp, 0, 0);
      const img = ctx.getImageData(0, 0, bmp.width, bmp.height);
      bmp.close();
      c.width = 0;
      c.height = 0;
      return img;
    });
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const c = document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, c.width, c.height);
      c.width = 0;
      c.height = 0;
      resolve(data);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

export function loadHeatGrid(url) {
  if (gridCache.has(url)) {
    const hit = gridCache.get(url);
    gridCache.delete(url);
    gridCache.set(url, hit);
    return Promise.resolve(hit);
  }
  if (inFlight.has(url)) return inFlight.get(url);

  const p = fetch(url)
    .then((res) => (res.ok ? res.blob() : null))
    .then((blob) => (blob ? decodeBlobToRgba(blob) : null))
    .then((img) => {
      if (!img) return null;
      const grid = decodeAlphaGrid(img.data, img.width, img.height);
      gridCache.set(url, grid);
      while (gridCache.size > GRID_CACHE_MAX) {
        const oldest = gridCache.keys().next().value;
        gridCache.delete(oldest);
      }
      return grid;
    })
    .catch(() => null)
    .finally(() => {
      inFlight.delete(url);
    });

  inFlight.set(url, p);
  return p;
}

export function drawRoundedRect(ctx, x, y, w, h, r) {
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

let tileCanvas = null;
let tileCtx = null;

export function renderTileToCanvas(bands, ink = HEAT_INK.streets) {
  if (!tileCanvas) {
    tileCanvas = document.createElement('canvas');
    tileCanvas.width = TILE_PX;
    tileCanvas.height = TILE_PX;
    tileCtx = tileCanvas.getContext('2d');
  }
  tileCtx.clearRect(0, 0, TILE_PX, TILE_PX);

  for (let b = 1; b <= 3; b++) {
    if (!ink.alpha[b - 1]) continue;
    let any = false;
    tileCtx.beginPath();
    for (let r = 0; r < CELLS_PER_TILE; r++) {
      for (let c = 0; c < CELLS_PER_TILE; c++) {
        if (bands[r * CELLS_PER_TILE + c] !== b) continue;
        drawRoundedRect(
          tileCtx,
          c * CELL_PITCH + CELL_INSET,
          r * CELL_PITCH + CELL_INSET,
          CELL_SIZE,
          CELL_SIZE,
          CELL_RADIUS,
        );
        any = true;
      }
    }
    if (any) {
      tileCtx.fillStyle = ink.rgb[b - 1];
      tileCtx.globalAlpha = ink.alpha[b - 1];
      tileCtx.fill();
      tileCtx.globalAlpha = 1;
    }
  }
  return tileCanvas;
}

export function canvasToTileData(canvas) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(canvas);
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error('canvas.toBlob returned null'));
      blob.arrayBuffer().then(resolve, reject);
    }, 'image/png');
  });
}

let emptyCanvas = null;
const EMPTY_PNG_BYTES = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
  (ch) => ch.charCodeAt(0),
).buffer;

export function emptyTileData() {
  if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
    if (!emptyCanvas) {
      emptyCanvas = document.createElement('canvas');
      emptyCanvas.width = 1;
      emptyCanvas.height = 1;
    }
    return createImageBitmap(emptyCanvas);
  }
  return Promise.resolve(EMPTY_PNG_BYTES.slice(0));
}

let registered = false;

export function registerHeatProtocol(maplibregl) {
  if (registered) return;
  registered = true;

  maplibregl.addProtocol('spotter-heat', async (params, abortController) => {
    try {
      const m = /^spotter-heat:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
      if (!m) return { data: await emptyTileData() };
      const [, gen, zStr, xStr, yStr] = m;
      const ctx = contexts.get(gen);
      if (!ctx || abortController?.signal?.aborted) return { data: await emptyTileData() };

      const tz = Number(zStr);
      const tx = Number(xStr);
      const ty = Number(yStr);
      const wantHi = tz >= HI_MIN_TILE_Z && !slowNet();  // slow link: the 14 KB lo-res grid is plenty for squares

      let grid = wantHi ? await loadHeatGrid(ctx.hiUrl) : await loadHeatGrid(ctx.loUrl);
      let rect = wantHi ? ctx.hiRect : ctx.loRect;
      if (!grid && wantHi) {
        grid = await loadHeatGrid(ctx.loUrl);
        rect = ctx.loRect;
      }
      if (!grid || abortController?.signal?.aborted) return { data: await emptyTileData() };

      const { bands, hasAny } = sampleTileBands(grid, rect, tz, tx, ty);
      if (!hasAny) return { data: await emptyTileData() };

      const canvas = renderTileToCanvas(bands, ctx.ink);
      return { data: await canvasToTileData(canvas) };
    } catch {
      return { data: await emptyTileData() };
    }
  });
}
