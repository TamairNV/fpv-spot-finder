// "Not A3-clear" overlay as smooth zones instead of 20 m grey blocks: the MapLibre side.
// Tiles are drawn in a worker (legal.worker.js, legaldraw.js), so panning never waits for them.
import { cornersToMercRect, emptyTileData } from './heat.js';
import { canUseWorker, paintTile } from './legaldraw.js';
import { jobQueue } from './jobqueue.js';

const contexts = new Map();
let nextGen = 0;

export function setLegalContext({ url, corners }) {
  const gen = String(++nextGen);
  contexts.set(gen, {
    url: url && new URL(url, document.baseURI).href,  // a worker resolves relative URLs against its own script
    rect: url && corners ? cornersToMercRect(corners) : null,
  });
  while (contexts.size > 4) contexts.delete(contexts.keys().next().value);
  return gen;
}

export const legalTileUrl = (gen) => `spotter-legal://${gen}/{z}/{x}/{y}`;

// One worker, two tiles handed over at a time; the rest wait here, where a tile that has scrolled away
// can still be dropped. If the worker can't start (old browser, sandboxed page), draw on the page.
function startPainter() {
  let worker = null, nextId = 0;
  const waiting = new Map();
  const onPage = () => {
    worker?.terminate();
    worker = null;
    for (const { job, resolve } of waiting.values()) resolve(paintTile(job).catch(() => null));
    waiting.clear();
  };
  if (canUseWorker()) try {
    worker = new Worker(new URL('./legal.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, bmp } }) => { waiting.get(id)?.resolve(bmp); waiting.delete(id); };
    worker.onerror = onPage;
  } catch { worker = null; }
  return jobQueue(2, (job) => (worker
    ? new Promise((resolve) => { waiting.set(++nextId, { job, resolve }); worker.postMessage({ id: nextId, job }); })
    : paintTile(job)));
}

let registered = false;
let paint = null;

export function registerLegalProtocol(maplibregl) {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol('spotter-legal', async (params, abort) => {
    try {
      const m = /^spotter-legal:\/\/([^/]+)\/(\d+)\/(\d+)\/(\d+)/.exec(params.url);
      const ctx = m && contexts.get(m[1]);
      if (!ctx?.url || abort?.signal?.aborted) return { data: await emptyTileData() };
      paint ||= startPainter();
      const bmp = await paint({ url: ctx.url, rect: ctx.rect, z: +m[2], x: +m[3], y: +m[4] }, abort?.signal);
      return { data: bmp || await emptyTileData() };
    } catch {
      return { data: await emptyTileData() };
    }
  });
}
