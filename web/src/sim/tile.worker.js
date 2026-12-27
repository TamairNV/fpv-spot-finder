// Fetches and builds squares of the world, and stitches their satellite pictures, away from the page's own thread.
import { slimTile } from './slim.js';
import { within, json } from './stream.js';
import { castOf } from './cast.js';
import { buildTile, buffersOf } from './tilebuild.js';
import { mapTiles } from './atlas.js';
import { paint } from './roads.js';
import { canopy, paintShut, yards, SHUT_PX, SHUT_SPAN } from './shadeground.js';

const SAT = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const stop = new Map();

async function tile({ url, uv, hole, box }, signal) {
  // the colour of the ground tells a parked car from a bush
  const [raw, sat] = await Promise.all([within(signal, 15000, (s) => json(url, s)), box ? stitch({ box, z: 17, px: 256, py: 256 }, signal).catch(() => null) : null]);
  if (signal.aborted) throw new Error('stopped');
  let rgb = null;
  if (sat) { const d = sat.g.getImageData(0, 0, 256, 256).data; rgb = (u, v) => { const k = (Math.min(255, Math.max(0, Math.floor((1 - v) * 256))) * 256 + Math.min(255, Math.max(0, Math.floor(u * 256)))) * 4; return [d[k] / 255, d[k + 1] / 255, d[k + 2] / 255]; }; }
  const t = buildTile(raw, { uv, hole, rgb });
  if (rgb) { const n = 160, l = (t.land = new Uint8Array(n * n * 3)); for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = (j + 0.5) * 2 - 160, z = (i + 0.5) * 2 - 160, c = rgb(uv[0] + uv[1] * x + uv[2] * z, uv[3] + uv[4] * x + uv[5] * z); for (let q = 0; q < 3; q++) l[(i * n + j) * 3 + q] = c[q] * 255; } }
  t.cast = rgb ? castOf(t.land, t.hard) : null;
  slimTile(t);
  return [t, [...buffersOf(t)]];
}

// A satellite picture over a box of the web map. A map tile that won't load leaves its place to the coarser picture before it.
async function stitch({ box, z, px, py, under }, signal) {
  // no willReadFrequently here: the picture then crosses to the graphics card in one lump and flying stalls 45-80 ms (measured 7 times out of 7)
  const c = new OffscreenCanvas(px, py), g = c.getContext('2d', { alpha: false });
  g.fillStyle = '#5b6650';
  g.fillRect(0, 0, px, py);
  if (under) { g.drawImage(under, 0, 0, px, py); under.close(); }
  let got = 0;
  const list = mapTiles(box, z, px, py);
  await within(signal, 8000, (signal) => Promise.all(list.map(async (t) => {
    try {
      const r = await fetch(SAT(z, t.x, t.y), { signal });
      if (!r.ok) return;
      const im = await createImageBitmap(await r.blob());
      try {
        if (signal.aborted) return;
        g.drawImage(im, t.dx, t.dy, t.w + 0.6, t.h + 0.6);
        got++;
      } finally { im.close(); }
    } catch { /* counted below */ }
  }))).catch(() => {});
  if (signal.aborted || !got) throw new Error('no picture');
  return { c, g, whole: got === list.length };
}

async function picture(job, signal) {
  const { c, whole } = await stitch(job, signal);
  // flipped here: three.js can't flip a bitmap on its way to the card
  const im = await createImageBitmap(c, { imageOrientation: 'flipY' });
  return [{ im, whole }, [im]];
}

// The roads round a place, as a picture
let road = null, dim = null, deck = null;
async function roads({ list, fields, decks, shut, x, z, px, span, deckPx }) {
  if (road?.canvas.width !== px) road = new OffscreenCanvas(px, px).getContext('2d', { alpha: false });
  paint(road, list, x, z, px, span, false, fields);
  const im = await createImageBitmap(road.canvas);
  dim ||= new OffscreenCanvas(SHUT_PX, SHUT_PX).getContext('2d', { alpha: false });
  paintShut(dim, shut, x, z);
  const sh = await createImageBitmap(dim.canvas);
  const lay = yards(shut, x, z), over = canopy(shut, x, z, SHUT_PX, SHUT_SPAN), yard = new Uint8Array(SHUT_PX * SHUT_PX * 4);          // yard, which way it's laid, closed canopy
  for (let k = 0; k < over.length; k++) { yard[k * 4] = lay[k * 2]; yard[k * 4 + 1] = lay[k * 2 + 1]; yard[k * 4 + 2] = over[k] * (1 - lay[k * 2] / 255); yard[k * 4 + 3] = 255; }
  if (!decks?.length) return [{ im, sh, yard }, [im, sh, yard.buffer]];
  deck ||= new OffscreenCanvas(deckPx, deckPx).getContext('2d', { alpha: false });          // the roads on bridges have a picture of their own: others run underneath
  paint(deck, decks, x, z, deckPx, span, true);
  const up = await createImageBitmap(deck.canvas);
  return [{ im, sh, up, yard }, [im, sh, up, yard.buffer]];
}

// The sharper one under you, or the wide one
const sheet = {};
async function near({ list, fields, x, z, px, span, up, wide = false }) {
  if (sheet[wide]?.canvas.width !== px) sheet[wide] = new OffscreenCanvas(px, px).getContext('2d', { alpha: false });
  paint(sheet[wide], list, x, z, px, span, up, fields);
  const im = await createImageBitmap(sheet[wide].canvas);
  return [{ im }, [im]];
}

const JOBS = { tile, picture, roads, near };
self.onmessage = async ({ data }) => {
  const { id, job } = data;
  if (job === 'stop') { stop.get(id)?.abort(); return; }
  const a = new AbortController();
  stop.set(id, a);
  try {
    const [out, move] = await JOBS[job](data, a.signal);
    self.postMessage({ id, out }, move);
  } catch (e) {
    a.abort();          // no need for the colours if the square failed
    self.postMessage({ id, status: e?.status, err: String(e?.message || e) });
  }
  stop.delete(id);
};
