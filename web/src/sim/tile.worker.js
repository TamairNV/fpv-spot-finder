// Fetches and builds squares of the world, and stitches their satellite pictures, away from the page's own thread.
import { buildTile, buffersOf } from './tilebuild.js';
import { mapTiles } from './atlas.js';

const SAT = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const stop = new Map();

async function tile({ url, uv, hole }, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  const t = buildTile(await r.json(), { uv, hole });
  return [t, [...buffersOf(t)]];
}

// A satellite picture over a box of the web map. A map tile that won't load leaves its place to the coarser picture before it.
async function picture({ box, z, px, py, under }, signal) {
  const c = new OffscreenCanvas(px, py), g = c.getContext('2d', { alpha: false });
  g.fillStyle = '#5b6650';
  g.fillRect(0, 0, px, py);
  if (under) { g.drawImage(under, 0, 0, px, py); under.close(); }
  let got = 0;
  const list = mapTiles(box, z, px, py);
  await Promise.all(list.map(async (t) => {
    try {
      const r = await fetch(SAT(z, t.x, t.y), { signal });
      if (!r.ok) return;
      const im = await createImageBitmap(await r.blob());
      g.drawImage(im, t.dx, t.dy, t.w + 0.6, t.h + 0.6);
      im.close();
      got++;
    } catch { /* counted below */ }
  }));
  if (signal.aborted || !got) throw new Error('no picture');
  // flipped here: three.js can't flip a bitmap on its way to the card
  const im = await createImageBitmap(c, { imageOrientation: 'flipY' });
  return [{ im, whole: got === list.length }, [im]];
}

self.onmessage = async ({ data }) => {
  const { id, job } = data;
  if (job === 'stop') { stop.get(id)?.abort(); return; }
  const a = new AbortController();
  stop.set(id, a);
  try {
    const [out, move] = await (job === 'tile' ? tile : picture)(data, a.signal);
    self.postMessage({ id, out }, move);
  } catch (e) {
    self.postMessage({ id, err: String(e?.message || e) });
  }
  stop.delete(id);
};
