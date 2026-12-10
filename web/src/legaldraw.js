// The drawing half of the "Not A3-clear" overlay: no DOM, so it runs in legal.worker.js (and in tests).
// The region's legal_<profile>.png (palette: 0 clear, 1 A3 no-go, 2 prohibited) is turned into two soft
// masks once; each map tile is then drawn per pixel from a signed distance to the 0.5 contour:
// a crisp anti-aliased outline (dark line + light halo, readable on the street map and satellite),
// a soft inner glow along the edge and a fine screen-space diagonal hatch, all mostly see-through.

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

// ------------------------------------------------------------- masks

// RGBA of the pipeline's PNG -> Uint8Array of codes. It stores zones at alpha 90 (A3) and 110 (prohibited).
export function codesFromRgba(px, n) {
  const codes = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (px[i * 4 + 3] < 24) continue;
    codes[i] = px[i * 4] > 150 && px[i * 4 + 1] < 110 ? 2 : 1;  // red = prohibited, slate = A3 no-go
  }
  return codes;
}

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

const HATCH = Float64Array.from({ length: HATCH_PITCH }, (_, gp) =>
  Math.max(0, Math.min(1, HATCH_W / 2 + 0.5 - Math.abs(gp - HATCH_PITCH / 2))));

// The mask sampled once per tile pixel, plus one pixel all round so the gradient can be read from the
// neighbours. Reused between tiles: drawing is synchronous.
const SIDE = TILE + 2;
const field = new Float32Array(SIDE * SIDE);
const colX = new Int32Array(SIDE), colT = new Float32Array(SIDE);

// Is the mask all 0 or all 255 over the source pixels a tile touches? Most tiles are, and need no sampling.
function uniform(m, w, h, fx0, fy0, fx1, fy1) {
  const x0 = Math.floor(fx0) - 1, y0 = Math.floor(fy0) - 1, x1 = Math.ceil(fx1) + 1, y1 = Math.ceil(fy1) + 1;
  const outside = x0 < 0 || y0 < 0 || x1 >= w || y1 >= h;
  let lo = outside ? 0 : 255, hi = 0;
  for (let y = Math.max(0, y0); y <= Math.min(h - 1, y1); y++) {
    for (let i = y * w + Math.max(0, x0), end = y * w + Math.min(w - 1, x1); i <= end; i++) {
      if (m[i] < lo) lo = m[i];
      if (m[i] > hi) hi = m[i];
      if (lo < hi) return -1;
    }
  }
  return hi === 0 ? 0 : lo === 255 ? 1 : -1;
}

function sampleField(m, w, h, fx0, fy0, dx, dy) {
  for (let c = 0; c < SIDE; c++) {
    const x = fx0 + (c - 1) * dx - 0.5;
    colX[c] = Math.floor(x);
    colT[c] = x - colX[c];
  }
  for (let r = 0; r < SIDE; r++) {
    const fy = fy0 + (r - 1) * dy, y = fy - 0.5, y0 = Math.floor(y), ty = y - y0;
    const o = r * SIDE, row = y0 * w, rowIn = y0 >= 0 && y0 < h - 1;
    for (let c = 0; c < SIDE; c++) {
      const x0 = colX[c];
      if (rowIn && x0 >= 0 && x0 < w - 1) {
        const i = row + x0, tx = colT[c];
        const top = m[i] + (m[i + 1] - m[i]) * tx, bot = m[i + w] + (m[i + w + 1] - m[i + w]) * tx;
        field[o + c] = (top + (bot - top) * ty) / 255;
      } else field[o + c] = sample(m, w, h, x0 + colT[c] + 0.5, fy);
    }
  }
}

// Writes RGBA for one tile into `out` (Uint8ClampedArray TILE*TILE*4). Returns true if anything was drawn.
export function drawLegalTile(masks, rect, tz, tx, ty, out) {
  const n = 2 ** tz;
  const X0 = tx / n, Y0 = ty / n, X1 = (tx + 1) / n, Y1 = (ty + 1) / n;
  if (!masks || !rect || X1 <= rect.x0 || X0 >= rect.x1 || Y1 <= rect.y0 || Y0 >= rect.y1) return false;
  const { w, h } = masks;
  const sx = w / (rect.x1 - rect.x0), sy = h / (rect.y1 - rect.y0);
  const step = 1 / (n * TILE);                    // merc units per tile px
  const dx = step * sx, dy = step * sy;           // source px per tile px
  const fx0 = (X0 + 0.5 * step - rect.x0) * sx, fy0 = (Y0 + 0.5 * step - rect.y0) * sy;
  const phase = (tx * TILE + ty * TILE) % HATCH_PITCH;
  let drawn = false;
  out.fill(0);
  for (const [m, st] of [[masks.a, ZONE_STYLE[1]], [masks.r, ZONE_STYLE[2]]]) {
    if (!m) continue;
    const flat = uniform(m, w, h, fx0 - dx, fy0 - dy, fx0 + TILE * dx, fy0 + TILE * dy);
    if (flat === 0) continue;
    if (flat < 0) sampleField(m, w, h, fx0, fy0, dx, dy);
    for (let py = 0; py < TILE; py++) {
      let f = (py + 1) * SIDE + 1, i = py * TILE * 4, gp = (phase + py) % HATCH_PITCH;
      for (let px = 0; px < TILE; px++, f++, i += 4, gp = gp === HATCH_PITCH - 1 ? 0 : gp + 1) {
        const v = flat === 1 ? 1 : field[f];
        if (v <= 0.002) continue;
        let a, rgb = st.rgb;
        if (v >= 0.998) a = Math.min(1, st.fill + st.hatch * HATCH[gp]);  // deep inside: only the hatch
        else {
          // signed distance (tile px) to the 0.5 contour from the local gradient
          const gx = (field[f + 1] - field[f - 1]) / 2, gy = (field[f + SIDE] - field[f - SIDE]) / 2;
          const g = Math.sqrt(gx * gx + gy * gy);
          const d = g > 1e-6 ? (v - 0.5) / g : (v >= 0.5 ? 1e3 : -1e3);
          if (d < -LINE_W - 1.5) continue;
          const inside = Math.max(0, Math.min(1, d + 0.5));
          const glow = d > 0 ? Math.max(0, 1 - d / GLOW_PX) ** 2 : 0;
          a = inside * Math.min(1, st.fill + st.hatch * HATCH[gp] + st.glow * glow);
          const line = Math.max(0, Math.min(1, LINE_W + 0.5 - Math.abs(d)));
          const halo = Math.max(0, Math.min(1, LINE_W + 0.5 - Math.abs(d + LINE_W * 1.6)));
          if (halo > 0 && d < 0) { a = Math.max(a, 0.55 * halo); rgb = st.halo; }
          if (line > 0) { a = Math.max(a, st.line * line); rgb = st.rgb; }
        }
        if (a <= 0) continue;
        // "over" composite onto what an earlier layer wrote
        const da = out[i + 3] / 255, oa = a + da * (1 - a);
        out[i] = (rgb[0] * a + out[i] * da * (1 - a)) / oa;
        out[i + 1] = (rgb[1] * a + out[i + 1] * da * (1 - a)) / oa;
        out[i + 2] = (rgb[2] * a + out[i + 2] * da * (1 - a)) / oa;
        out[i + 3] = oa * 255;
        drawn = true;
      }
    }
  }
  return drawn;
}

// ------------------------------------------------------------- loading and painting (page or worker)

// Safari before 16.4 has no OffscreenCanvas: there the page draws the tiles itself.
export const canUseWorker = () => typeof OffscreenCanvas === 'function';
function canvasOf(width, height) {
  return canUseWorker() ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height });
}

const maskCache = new Map();
function loadMasks(url) {
  if (maskCache.has(url)) return maskCache.get(url);
  const p = fetch(url)
    .then((res) => (res.ok ? res.blob() : null))
    .then((blob) => (blob ? createImageBitmap(blob) : null))
    .then((bmp) => {
      if (!bmp) return null;
      const { width, height } = bmp;
      const ctx = canvasOf(width, height).getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      return buildMasks(codesFromRgba(ctx.getImageData(0, 0, width, height).data, width * height), width, height);
    })
    .catch(() => { maskCache.delete(url); return null; });
  maskCache.set(url, p);
  while (maskCache.size > 3) maskCache.delete(maskCache.keys().next().value);
  return p;
}

let img = null;
// -> ImageBitmap, or null when there is nothing to draw in this tile
export async function paintTile({ url, rect, z, x, y }) {
  const masks = await loadMasks(url);
  if (!masks) return null;
  img ||= new ImageData(TILE, TILE);
  return drawLegalTile(masks, rect, z, x, y, img.data) ? createImageBitmap(img) : null;
}
