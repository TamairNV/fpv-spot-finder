// Stitches Esri World Imagery satellite tiles onto a square CanvasTexture for 3D terrain draping.
// Uses LRU caches for individual Esri tiles (150) and stitched terrain canvases (12).
import * as THREE from 'three';

const TILE_URL = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const MAX_TILES = 48;
const MAX_SATS = 4;
const tileCache = new Map();
const satCache = new Map();

const lon2tx = (lon, z) => ((lon + 180) / 360) * (1 << z);
const lat2ty = (lat, z) => {
  const rad = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * (1 << z);
};

function lruGet(map, key) {
  if (!map.has(key)) return null;
  const val = map.get(key);
  map.delete(key);
  map.set(key, val);
  return val;
}

function lruSet(map, key, val, max) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  if (map.size > max) {
    const oldest = map.keys().next().value;
    const oldVal = map.get(oldest);
    map.delete(oldest);
    if (oldVal?.canvas) {
      oldVal.canvas.width = 0;
      oldVal.canvas.height = 0;
    }
  }
}

function loadTile(url) {
  const cached = lruGet(tileCache, url);
  if (cached) return cached;
  const p = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => {
      tileCache.delete(url);
      resolve(null);
    };
    img.src = url;
  });
  lruSet(tileCache, url, p, MAX_TILES);
  return p;
}

function defaultSizePx() {
  const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  return coarse || window.innerWidth < 768 ? 512 : 768;
}

function makeSatResult({ canvas, px, sSize }) {
  // Always create a fresh CanvasTexture per Preview3D instance because dispose() calls texture.dispose().
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 2;
  texture.needsUpdate = true;
  return {
    texture,
    canvas,
    sampleRGB(u, v) {
      const sx = Math.max(0, Math.min(sSize - 1, Math.floor(u * (sSize - 1))));
      const sy = Math.max(0, Math.min(sSize - 1, Math.floor((1 - v) * (sSize - 1))));
      const k = (sy * sSize + sx) * 4;
      return [px[k] / 255, px[k + 1] / 255, px[k + 2] / 255];
    },
  };
}

export async function loadSatelliteTexture(center, halfM, sizePx = defaultSizePx()) {
  if (!center || !halfM) return null;
  const [lon, lat] = center;
  const satKey = `${lon.toFixed(5)},${lat.toFixed(5)},${Math.round(halfM)},${sizePx}`;
  const hit = lruGet(satCache, satKey);
  if (hit) return makeSatResult(hit);

  const dLat = halfM / 111320;
  const dLon = halfM / (111320 * Math.cos((lat * Math.PI) / 180));
  const west = lon - dLon, east = lon + dLon;
  const south = lat - dLat, north = lat + dLat;
  const z = halfM <= 100 ? 18 : 17;

  const fx0 = lon2tx(west, z), fx1 = lon2tx(east, z);
  const fy0 = lat2ty(north, z), fy1 = lat2ty(south, z);
  const x0 = Math.floor(fx0), x1 = Math.floor(fx1);
  const y0 = Math.floor(fy0), y1 = Math.floor(fy1);
  const spanX = fx1 - fx0, spanY = fy1 - fy0;
  if (spanX <= 0 || spanY <= 0 || (x1 - x0 + 1) * (y1 - y0 + 1) > 25) return null;

  const jobs = [];
  for (let tx = x0; tx <= x1; tx++) {
    for (let ty = y0; ty <= y1; ty++) {
      jobs.push(loadTile(TILE_URL(z, tx, ty)).then((img) => ({ tx, ty, img })));
    }
  }
  const tiles = await Promise.all(jobs);
  if (!tiles.some((t) => t.img)) return null;

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = sizePx;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#3c4a35';
  ctx.fillRect(0, 0, sizePx, sizePx);

  for (const { tx, ty, img } of tiles) {
    if (!img) continue;
    const dx = ((tx - fx0) / spanX) * sizePx;
    const dy = ((ty - fy0) / spanY) * sizePx;
    const dw = (1 / spanX) * sizePx;
    const dh = (1 / spanY) * sizePx;
    ctx.drawImage(img, dx, dy, dw, dh);
  }

  // Downsampled 128x128 buffer for O(1) aerial color sampling of trees & roofs
  const sSize = 128;
  const sCan = document.createElement('canvas');
  sCan.width = sCan.height = sSize;
  const sCtx = sCan.getContext('2d', { willReadFrequently: true });
  sCtx.drawImage(canvas, 0, 0, sSize, sSize);
  const px = sCtx.getImageData(0, 0, sSize, sSize).data;

  const entry = { canvas, px, sSize };
  lruSet(satCache, satKey, entry, MAX_SATS);
  return makeSatResult(entry);
}
