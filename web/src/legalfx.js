// "Not A3-clear" overlay as smooth zones instead of 20 m grey blocks.
// The region's legal_<profile>.png (palette: 0 clear, 1 A3 no-go, 2 prohibited) is turned into two soft
// masks once; each map tile is then drawn per pixel from a signed distance to the 0.5 contour:
// a crisp anti-aliased outline (dark line + light halo, readable on the street map and satellite),
// a soft inner glow along the edge and a fine screen-space diagonal hatch, all mostly see-through.
import { cornersToMercRect, emptyTileData, canvasToTileData } from './heat.js';

export const TILE = 512;              // @2x tiles, like the heat layer
const HATCH_PITCH = 14;               // tile px between hatch lines
const HATCH_W = 2.2;
const LINE_W = 1.6;                   // outline half-width, tile px
const GLOW_PX = 22;                   // inner glow depth, tile px

// [r, g, b] per code
export const ZONE_STYLE = {
  1: { rgb: [51, 65, 85], halo: [255, 255, 255], fill: 0.04, hatch: 0.2, glow: 0.22, line: 0.9 },
  2: { rgb: [194, 31, 78], halo: [255, 255, 255], fill: 0.12, hatch: 0.45, glow: 0.28, line: 1 },
};

const contexts = new Map();
let nextGen = 0;

export function setLegalContext({ url, corners }) {
  const gen = String(++nextGen);
  contexts.set(gen, { url, rect: url && corners ? cornersToMercRect(corners) : null });
  while (contexts.size > 4) contexts.delete(contexts.keys().next().value);
  return gen;
}

export const legalTileUrl = (gen) => `spotter-legal://${gen}/{z}/{x}/{y}`;

// ------------------------------------------------------------- masks

// codes: Uint8Array of 0/1/2 -> two Uint8 masks (0..255) blurred with two 3x3 box passes (soft, rounded edges)
export function buildMasks(codes, w, h) {
  const a = new Uint8Array(w * h), r = new Uint8Array(w * h);
  for (let i = 0; i < codes.length; i++) {
    if (codes[i]) a[i] = 255;
    if (codes[i] === 2) r[i] = 255;
  }
  let any2 = false;
  for (let i = 0; i < r.length; i++) if (r[i]) { any2 = true; break; }
  return { w, h, a: blur(blur(a, w, h), w, h), r: any2 ? blur(blur(r, w, h), w, h) : null };
}

function blur(src, w, h) {
  const tmp = new Uint16Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const l = x > 0 ? src[o + x - 1] : src[o + x];
      const rr = x < w - 1 ? src[o + x + 1] : src[o + x];
      tmp[o + x] = l + src[o + x] + rr;
    }
  }
  for (let y = 0; y < h; y++) {
    const up = (y > 0 ? y - 1 : y) * w, dn = (y < h - 1 ? y + 1 : y) * w, o = y * w;
    for (let x = 0; x < w; x++) out[o + x] = Math.round((tmp[up + x] + tmp[o + x] + tmp[dn + x]) / 9);
  }
  return out;
}

// bilinear sample of a mask at source-pixel coords (pixel centres at +0.5), 0..1; outside = 0
export function sample(m, w, h, fx, fy) {
  const x = fx - 0.5, y = fy - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const tx = x - x0, ty = y - y0;
  if (x0 >= 0 && y0 >= 0 && x0 < w - 1 && y0 < h - 1) {
    const i = y0 * w + x0;
    return ((m[i] * (1 - tx) + m[i + 1] * tx) * (1 - ty) + (m[i + w] * (1 - tx) + m[i + w + 1] * tx) * ty) / 255;
  }
  const at = (xx, yy) => (xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : m[yy * w + xx]);
  return ((at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty)
    + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty) / 255;
}

// ------------------------------------------------------------- tile drawing

// Writes RGBA for one tile into `out` (Uint8ClampedArray TILE*TILE*4). Returns true if anything was drawn.
export function drawLegalTile(masks, rect, tz, tx, ty, out) {
  const n = 2 ** tz;
  const X0 = tx / n, Y0 = ty / n, X1 = (tx + 1) / n, Y1 = (ty + 1) / n;
  if (!masks || !rect || X1 <= rect.x0 || X0 >= rect.x1 || Y1 <= rect.y0 || Y0 >= rect.y1) return false;
  const { w, h } = masks;
  const sx = w / (rect.x1 - rect.x0), sy = h / (rect.y1 - rect.y0);
  const step = 1 / (n * TILE);                    // merc units per tile px
  const dxs = step * sx, dys = step * sy;         // source px per tile px
  const gx0 = tx * TILE, gy0 = ty * TILE;
  let drawn = false;
  out.fill(0);
  const layers = masks.r ? [[masks.a, ZONE_STYLE[1]], [masks.r, ZONE_STYLE[2]]] : [[masks.a, ZONE_STYLE[1]]];
  for (let py = 0; py < TILE; py++) {
    const fy = (Y0 + (py + 0.5) * step - rect.y0) * sy;
    if (fy < -2 || fy > h + 2) continue;
    for (let px = 0; px < TILE; px++) {
      const fx = (X0 + (px + 0.5) * step - rect.x0) * sx;
      if (fx < -2 || fx > w + 2) continue;
      for (const [m, st] of layers) {
        const v = sample(m, w, h, fx, fy);
        if (v <= 0.002) continue;
        // signed distance (tile px) to the 0.5 contour from the local gradient
        let d;
        if (v >= 0.998) d = 1e3;
        else {
          const gx = (sample(m, w, h, fx + dxs, fy) - sample(m, w, h, fx - dxs, fy)) / 2;
          const gy = (sample(m, w, h, fx, fy + dys) - sample(m, w, h, fx, fy - dys)) / 2;
          const g = Math.hypot(gx, gy);
          d = g > 1e-6 ? (v - 0.5) / g : (v >= 0.5 ? 1e3 : -1e3);
        }
        if (d < -LINE_W - 1.5) continue;
        const gp = (gx0 + px + gy0 + py) % HATCH_PITCH;
        const hatch = Math.max(0, Math.min(1, HATCH_W / 2 + 0.5 - Math.abs(gp - HATCH_PITCH / 2)));
        const inside = Math.max(0, Math.min(1, d + 0.5));
        const glow = d > 0 ? Math.max(0, 1 - d / GLOW_PX) ** 2 : 0;
        let a = inside * Math.min(1, st.fill + st.hatch * hatch + st.glow * glow);
        let rgb = st.rgb;
        const line = Math.max(0, Math.min(1, LINE_W + 0.5 - Math.abs(d)));
        const halo = Math.max(0, Math.min(1, LINE_W + 0.5 - Math.abs(d + LINE_W * 1.6)));
        if (halo > 0 && d < 0) { a = Math.max(a, 0.55 * halo); rgb = st.halo; }
        if (line > 0) { a = Math.max(a, st.line * line); rgb = st.rgb; }
        if (a <= 0) continue;
        const i = (py * TILE + px) * 4;
        // "over" composite onto what an earlier layer wrote
        const da = out[i + 3] / 255, oa = a + da * (1 - a);
        for (let k = 0; k < 3; k++) out[i + k] = (rgb[k] * a + out[i + k] * da * (1 - a)) / (oa || 1);
        out[i + 3] = oa * 255;
        drawn = true;
      }
    }
  }
  return drawn;
}

// ------------------------------------------------------------- browser / protocol

const maskCache = new Map();
function loadMasks(url) {
  if (maskCache.has(url)) return maskCache.get(url);
  const p = fetch(url)
    .then((res) => (res.ok ? res.blob() : null))
    .then((blob) => (blob ? createImageBitmap(blob) : null))
    .then((bmp) => {
      if (!bmp) return null;
      const c = document.createElement('canvas');
      c.width = bmp.width; c.height = bmp.height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      const px = ctx.getImageData(0, 0, c.width, c.height).data;
      bmp.close?.();
      const codes = new Uint8Array(c.width * c.height);
      for (let i = 0; i < codes.length; i++) {
        if (px[i * 4 + 3] < 24) continue;  // the PNG stores zones at alpha 90 (A3) and 110 (prohibited)
        codes[i] = px[i * 4] > 150 && px[i * 4 + 1] < 110 ? 2 : 1;  // red = prohibited, slate = A3 no-go
      }
      const m = buildMasks(codes, c.width, c.height);
      c.width = c.height = 0;
      return m;
    })
    .catch(() => { maskCache.delete(url); return null; });
  maskCache.set(url, p);
  while (maskCache.size > 3) maskCache.delete(maskCache.keys().next().value);
  return p;
}

let registered = false;
let tileCanvas = null, tileCtx = null, tileImg = null;

export function registerLegalProtocol(maplibregl) {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol('spotter-legal', async (params, abort) => {
    try {
      const m = /^spotter-legal:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
      const ctx = m && contexts.get(m[1]);
      if (!ctx?.url || abort?.signal?.aborted) return { data: await emptyTileData() };
      const masks = await loadMasks(ctx.url);
      if (!masks || abort?.signal?.aborted) return { data: await emptyTileData() };
      if (!tileCanvas) {
        tileCanvas = document.createElement('canvas');
        tileCanvas.width = tileCanvas.height = TILE;
        tileCtx = tileCanvas.getContext('2d');
        tileImg = tileCtx.createImageData(TILE, TILE);
      }
      if (!drawLegalTile(masks, ctx.rect, +m[2], +m[3], +m[4], tileImg.data)) return { data: await emptyTileData() };
      tileCtx.putImageData(tileImg, 0, 0);
      return { data: await canvasToTileData(tileCanvas) };
    } catch {
      return { data: await emptyTileData() };
    }
  });
}
