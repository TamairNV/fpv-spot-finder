import { decodeCls, HARD } from './previewcls.js';
// Tactical LiDAR radar thumbnails for the list: 120x120 WebP rendered from the 2 m preview grid
// with 5 m contour lines, hill shading, and (when available) the spot's gaps, lone trees,
// suggested flying line, and take-off pad overlaid.
// Uses an IndexedDB persistent cache + concurrency-1 idle queue so list scroll stays 60 fps.

const GROUND = [[172, 196, 136], [80, 146, 206], [96, 102, 108], [214, 194, 148], [122, 158, 92], [180, 174, 164]];
const TREE = [68, 124, 58], TREE_TALL = [28, 76, 34], BUILDING = [232, 226, 214];
const OTHER = [143, 134, 120]; // walls, vans, sheds (preview3d.js OTHER)
const OUT_PX = 120;
const DB_NAME = 'fpvspots-thumbs';
const STORE_NAME = 't';
const MAX_IDB_ENTRIES = 450;
const MAX_MEM_THUMBS = 120;

const cache = new Map();
const done = new Map(); // key -> { src, isBlobUrl }
let observer = null;
let generation = 0;

// Concurrency-1 idle render queue
const queue = [];
const queuedKeys = new Set();
let running = false;

// Reusable offscreen canvases and ImageData buffer to avoid allocation churn
let scratchSrc, scratchSrcCtx, scratchTile, scratchTileCtx, scratchOut, scratchOutCtx;
let scratchOutImg = null, scratchOutImgSize = 0;

function memGet(key) {
  if (!done.has(key)) return null;
  const entry = done.get(key);
  done.delete(key);
  done.set(key, entry);
  return entry.src;
}

function memSet(key, src, isBlobUrl) {
  if (done.has(key)) {
    const prev = done.get(key);
    done.delete(key);
    if (prev?.isBlobUrl && prev.src !== src) URL.revokeObjectURL(prev.src);
  }
  done.set(key, { src, isBlobUrl });
  while (done.size > MAX_MEM_THUMBS) {
    const oldestKey = done.keys().next().value;
    const oldest = done.get(oldestKey);
    done.delete(oldestKey);
    if (oldest?.isBlobUrl) URL.revokeObjectURL(oldest.src);
  }
  return src;
}

const scheduleIdle = window.requestIdleCallback
  ? (fn) => window.requestIdleCallback(fn, { timeout: 120 })
  : (fn) => setTimeout(fn, 16);

let dbPromise = null;
let prunedOnce = false;
function openDB() {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const st = db.createObjectStore(STORE_NAME, { keyPath: 'k' });
          st.createIndex('t', 't');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function idbGet(key) {
  try {
    const db = await openDB();
    if (!db) return null;
    const raw = await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result?.src ?? null);
      req.onerror = () => resolve(null);
    });
    if (!raw) return null;
    if (typeof Blob !== 'undefined' && raw instanceof Blob) {
      return { src: URL.createObjectURL(raw), isBlobUrl: true };
    }
    if (typeof raw === 'string') {
      return { src: raw, isBlobUrl: false };
    }
    return null;
  } catch {
    return null;
  }
}

async function idbPut(key, val) {
  try {
    const db = await openDB();
    if (!db) return;
    await new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put({ k: key, src: val, t: Date.now() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    if (!prunedOnce) {
      prunedOnce = true;
      idbPrune(db);
    }
  } catch {
    /* ignore quota/private-mode errors */
  }
}

function idbPrune(db) {
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const countReq = store.count();
    countReq.onsuccess = () => {
      let extra = countReq.result - MAX_IDB_ENTRIES;
      if (extra <= 0) return;
      const idx = store.index('t');
      idx.openCursor().onsuccess = (e) => {
        const cur = e.target.result;
        if (cur && extra > 0) {
          cur.delete();
          extra--;
          cur.continue();
        }
      };
    };
  } catch { /* ignore */ }
}

function hasOverlay(ov) {
  return !!(ov && ((ov.gaps && ov.gaps.length) || (ov.lone && ov.lone.length) || (ov.moves && ov.moves.length) || ov.takeoff));
}

function ensureCanvases(n, size) {
  if (!scratchSrc) {
    scratchSrc = document.createElement('canvas');
    scratchSrcCtx = scratchSrc.getContext('2d', { willReadFrequently: true });
    scratchTile = document.createElement('canvas');
    scratchTileCtx = scratchTile.getContext('2d');
    scratchOut = document.createElement('canvas');
    scratchOut.width = scratchOut.height = OUT_PX;
    scratchOutCtx = scratchOut.getContext('2d');
    scratchOutCtx.imageSmoothingQuality = 'high';
  }
  if (scratchSrc.width !== n) scratchSrc.width = scratchSrc.height = n;
  if (scratchTile.width !== size) scratchTile.width = scratchTile.height = size;
}

async function draw(url, ov) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await img.decode();
  const n = img.width, res = 2, half = (n * res) / 2;
  const size = Math.round(n * 0.75), o = Math.round((n - size) / 2);
  ensureCanvases(n, size);

  scratchSrcCtx.drawImage(img, 0, 0);
  const src = scratchSrcCtx.getImageData(0, 0, n, n).data;
  if (!scratchOutImg || scratchOutImgSize !== size) {
    scratchOutImg = scratchSrcCtx.createImageData(size, size);
    scratchOutImgSize = size;
  }
  const out = scratchOutImg;
  const outData = out.data;

  // Middle 240 m crop with inlined neighbour height lookups
  const twoRes = 2 * res;
  for (let i = 0; i < size; i++) {
    const I = i + o;
    const Im = I > 0 ? I - 1 : 0;
    const Ip = I + 1 < n ? I + 1 : n - 1;
    const rowOff = I * n;
    const rowM = Im * n;
    const rowP = Ip * n;
    for (let j = 0; j < size; j++) {
      const J = j + o;
      const Jm = J > 0 ? J - 1 : 0;
      const Jp = J + 1 < n ? J + 1 : n - 1;
      const k = (rowOff + J) * 4;
      const cls = decodeCls(src[k]), h = src[k + 1] * 0.25;
      let r, g, b;
      if (h >= 0.75 && cls !== 1 && cls !== 2) {
        if (cls === 5) {
          r = BUILDING[0]; g = BUILDING[1]; b = BUILDING[2];
        } else if (cls === HARD) {
          r = OTHER[0]; g = OTHER[1]; b = OTHER[2];
        } else {
          const t = h > 25 ? 1 : h / 25;
          r = TREE[0] + (TREE_TALL[0] - TREE[0]) * t;
          g = TREE[1] + (TREE_TALL[1] - TREE[1]) * t;
          b = TREE[2] + (TREE_TALL[2] - TREE[2]) * t;
        }
      } else {
        const base = GROUND[cls] || GROUND[0];
        r = base[0]; g = base[1]; b = base[2];
      }
      const kL = (rowOff + Jm) * 4, kR = (rowOff + Jp) * 4;
      const kU = (rowM + J) * 4, kD = (rowP + J) * 4;
      const zL = src[kL + 2] * 0.5 + src[kL + 1] * 0.25;
      const zR = src[kR + 2] * 0.5 + src[kR + 1] * 0.25;
      const zU = src[kU + 2] * 0.5 + src[kU + 1] * 0.25;
      const zD = src[kD + 2] * 0.5 + src[kD + 1] * 0.25;
      const dx = (zR - zL) / twoRes, dy = (zD - zU) / twoRes;
      let shade = (1 + 1.15 * dx + 1.15 * dy) / Math.sqrt(dx * dx + dy * dy + 1);
      if (shade < 0.42) shade = 0.42;
      else if (shade > 1.38) shade = 1.38;
      // Subtle 5 m elevation contour bands on ground
      if (h < 0.75 && cls !== 1) {
        const b0 = (src[k + 2] / 10) | 0;
        if (((src[kU + 2] / 10) | 0) !== b0 || ((src[kL + 2] / 10) | 0) !== b0) shade *= 0.84;
      }
      const p = (i * size + j) * 4;
      const rS = r * shade, gS = g * shade, bS = b * shade;
      outData[p] = rS > 255 ? 255 : rS;
      outData[p + 1] = gS > 255 ? 255 : gS;
      outData[p + 2] = bS > 255 ? 255 : bS;
      outData[p + 3] = 255;
    }
  }
  scratchTileCtx.putImageData(out, 0, 0);

  const sctx = scratchOutCtx;
  sctx.clearRect(0, 0, OUT_PX, OUT_PX);
  sctx.drawImage(scratchTile, 0, 0, OUT_PX, OUT_PX);

  // Subtle radar vignette + tactical grid cross
  sctx.strokeStyle = 'rgba(255,255,255,0.12)';
  sctx.lineWidth = 1;
  sctx.beginPath();
  sctx.arc(OUT_PX / 2, OUT_PX / 2, OUT_PX * 0.42, 0, Math.PI * 2);
  sctx.stroke();

  if (ov) {
    const toPx = (mx, my) => [((mx + half) / res - o) * (OUT_PX / size), ((-my + half) / res - o) * (OUT_PX / size)];

    // Lone trees (amber rings)
    if (ov.lone?.length) {
      sctx.strokeStyle = 'rgba(255, 184, 0, 0.9)';
      sctx.lineWidth = 1.6;
      for (const t of ov.lone.slice(0, 24)) {
        const [px, py] = toPx(t[3], t[4]);
        if (px < -4 || px > OUT_PX + 4 || py < -4 || py > OUT_PX + 4) continue;
        sctx.beginPath();
        sctx.arc(px, py, 3, 0, Math.PI * 2);
        sctx.stroke();
      }
    }

    // Gaps (glowing magenta dots)
    if (ov.gaps?.length) {
      for (const g of ov.gaps.slice(0, 32)) {
        const [px, py] = toPx(g[4], g[5]);
        if (px < -4 || px > OUT_PX + 4 || py < -4 || py > OUT_PX + 4) continue;
        sctx.fillStyle = 'rgba(255, 59, 127, 0.35)';
        sctx.beginPath();
        sctx.arc(px, py, 4.2, 0, Math.PI * 2);
        sctx.fill();
        sctx.fillStyle = '#ff3b7f';
        sctx.beginPath();
        sctx.arc(px, py, 2.2, 0, Math.PI * 2);
        sctx.fill();
      }
    }

    // Suggested line (cyan path)
    if (ov.moves?.length) {
      sctx.strokeStyle = '#38bdf8';
      sctx.lineWidth = 2.2;
      sctx.lineJoin = 'round';
      sctx.lineCap = 'round';
      sctx.beginPath();
      let started = false;
      if (ov.takeoff) {
        const [tx, ty] = toPx(ov.takeoff.dx, ov.takeoff.dy);
        sctx.moveTo(tx, ty);
        started = true;
      }
      for (const m of ov.moves) {
        if (m[5]) {
          const [bx, by] = toPx(m[5][2], m[5][3]);
          if (started) sctx.lineTo(bx, by); else { sctx.moveTo(bx, by); started = true; }
        }
        const [px, py] = toPx(m[3], m[4]);
        if (started) sctx.lineTo(px, py); else { sctx.moveTo(px, py); started = true; }
      }
      sctx.stroke();
    }

    // Take-off pad (volt lime dot with dark rim)
    if (ov.takeoff) {
      const [tx, ty] = toPx(ov.takeoff.dx, ov.takeoff.dy);
      if (tx >= 0 && tx <= OUT_PX && ty >= 0 && ty <= OUT_PX) {
        sctx.fillStyle = '#090c10';
        sctx.beginPath();
        sctx.arc(tx, ty, 4.2, 0, Math.PI * 2);
        sctx.fill();
        sctx.fillStyle = '#c6ff33';
        sctx.beginPath();
        sctx.arc(tx, ty, 2.8, 0, Math.PI * 2);
        sctx.fill();
      }
    }
  }

  const blob = await new Promise((resolve) => {
    if (scratchOut.toBlob) scratchOut.toBlob((b) => resolve(b), 'image/webp', 0.84);
    else resolve(null);
  });
  if (blob) {
    return { src: URL.createObjectURL(blob), isBlobUrl: true, storeVal: blob };
  }
  const dataUrl = scratchOut.toDataURL('image/webp', 0.84);
  return { src: dataUrl, isBlobUrl: false, storeVal: dataUrl };
}

function drain() {
  if (running || !queue.length) return;
  running = true;
  scheduleIdle(async () => {
    try {
      while (queue.length) {
        const item = queue.shift();
        queuedKeys.delete(item.key);
        if (item.gen !== generation && !item.alwaysRun) {
          cache.delete(item.key);
          item.reject(new Error('stale'));
          continue;
        }
        try {
          const cachedIdb = await idbGet(item.key);
          if (cachedIdb) {
            const src = memSet(item.key, cachedIdb.src, cachedIdb.isBlobUrl);
            item.resolve(src);
          } else {
            const rendered = await draw(item.url, item.ov);
            const src = memSet(item.key, rendered.src, rendered.isBlobUrl);
            idbPut(item.key, rendered.storeVal);
            item.resolve(src);
          }
        } catch (err) {
          cache.delete(item.key);
          item.reject(err);
        }
        // Yield a frame between renders so scroll/pan never stutters
        break;
      }
    } finally {
      running = false;
      if (queue.length) drain();
    }
  });
}

function enqueue(key, url, ov, alwaysRun = false) {
  const mem = memGet(key);
  if (mem) return Promise.resolve(mem);
  if (cache.has(key)) {
    // still queued for a row that has since been redrawn: it's wanted again, so it isn't stale
    const waiting = queue.find((q) => q.key === key);
    if (waiting) waiting.gen = generation;
    return cache.get(key);
  }
  const p = idbGet(key).then((hit) => {
    if (hit) {
      return memSet(key, hit.src, hit.isBlobUrl);
    }
    return new Promise((resolve, reject) => {
      if (queuedKeys.has(key)) return;
      queuedKeys.add(key);
      queue.push({ key, url, ov, resolve, reject, gen: generation, alwaysRun });
      drain();
    });
  });
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  return p;
}

export function thumb(url, ov = null) {
  const key = `${url}|${hasOverlay(ov) ? 'ov' : 'raw'}`;
  return enqueue(key, url, ov, true);
}

// Fill in <img data-thumb="url"> elements under root as they come into view.
// The server paints thumbnails too (server/spotter_api/thumbs.py), gaps and line included: 5 KB each, where
// painting one here needs the spot's whole 27 KB preview grid. No server, or offline: paint it here.
let served = true;
export const servedThumb = (img) => served && !!img.dataset.ready;

function showServed(img) {
  return new Promise((resolve, reject) => {
    img.onload = () => { img.onload = img.onerror = null; img.classList.add('ready'); resolve(); };
    img.onerror = () => {
      img.onload = img.onerror = null;
      delete img.dataset.ready;
      img.removeAttribute('src');
      reject(new Error('no served thumbnail'));
    };
    img.src = img.dataset.ready;
  });
}

let hold = null;
// No thumbnail downloads until `ready` settles.
export function holdThumbs(ready) {
  hold = ready.catch(() => {}).then(() => { hold = null; });
}

let misses = 0;
function paint(img) {
  const ov = img._overlay || null;
  const url = img.dataset.thumb;
  if (!url) return;
  const key = `${url}|${hasOverlay(ov) ? 'ov' : 'raw'}`;
  enqueue(key, url, ov, false).then((src) => {
    if (!img.isConnected) return;
    img.src = src;
    img.classList.add('ready');
  }, (err) => {
    if (err?.message !== 'stale') img.remove();
  });
}

export function watchThumbs(root, scroller, resetGen = true) {
  if (hold) { hold.then(() => watchThumbs(root, scroller, resetGen)); return; }
  if (resetGen) generation++;
  if (resetGen) observer?.disconnect();
  observer ||= 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (!e.isIntersecting) return;
      observer.unobserve(e.target);
      if (servedThumb(e.target)) showServed(e.target).then(() => { misses = 0; }, () => { if (++misses >= 3) served = false; paint(e.target); });
      else paint(e.target);
    });
  }, { root: scroller, rootMargin: '300px 0px' }) : null;

  root.querySelectorAll('img[data-thumb]').forEach((img) => {
    const ov = img._overlay || null;
    const key = `${img.dataset.thumb}|${hasOverlay(ov) ? 'ov' : 'raw'}`;
    const src = memGet(key);
    if (src) {
      img.src = src;
      img.classList.add('ready');
    } else if (!img.classList.contains('ready')) {
      observer?.observe(img);
    }
  });
}
