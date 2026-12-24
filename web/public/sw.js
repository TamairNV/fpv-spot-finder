// Offline support & multi-layer tile/data caching:
// - Hashed /assets/ and static /data/ PNGs/PBFs serve cache-first.
// - Static /data/*.json and /data/*.geojson use instant stale-while-revalidate.
// - External map/terrain/satellite tiles (Esri, AWS Terrarium, OpenFreeMap) cache in a bounded store.
// - HTML navigation & /mine/ copies use network-first with a short timeout fallback.
const CACHE = 'fpv-spots-v9';
const SCENE_CACHE = 'fpv-scenes-v1';
const MAX_SCENES = 60;
const TILE_CACHE = 'fpv-tiles-v1';
const MAX_TILES = 300;
const SLOW_MS = 2500;
let tileWrites = 0;
let sceneWrites = Promise.resolve();

const isScene = (url) => url.pathname.split('/').includes('scene');

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', './index.html'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== TILE_CACHE && k !== SCENE_CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('message', (e) => {
  const list = e.data?.precache;
  if (typeof list !== 'string') return;
  const urls = (e.data.urls || []).filter((u) => {
    const url = new URL(u, self.location.href);
    return url.origin === self.location.origin && !isScene(url);
  });
  e.waitUntil(Promise.all([
    caches.open(CACHE).then((c) => Promise.all(urls.map((u) => c.match(u).then((hit) => hit || c.add(u).catch(() => {}))))),
    precache(new URL(list, self.location.href)),
  ]));
});

async function precache(listUrl) {
  if (isScene(listUrl)) return;
  const cache = await caches.open(CACHE);
  const res = await fetch(listUrl).catch(() => null);
  if (!res?.ok) return;
  cache.put(listUrl, res.clone());
  const { files = [], generated_at: version } = await res.json();
  const core = files.filter((f) => !f.startsWith('buildings/') && !f.startsWith('tiles/') && !f.startsWith('previews/') && !f.endsWith('.gpx'));
  const urls = core.map((f) => new URL(f, listUrl)).filter((url) => !isScene(url));
  const stamp = `${listUrl.href.split('?')[0]}?stamp`;  // refetch everything once per pipeline run
  const fresh = (await cache.match(stamp).then((r) => r?.text()).catch(() => null)) === version;
  for (let i = 0; i < urls.length; i += 6) {
    await Promise.all(urls.slice(i, i + 6).map(async (u) => {
      if (fresh && await cache.match(u)) return;
      const r = await fetch(u).catch(() => null);
      if (r?.ok) await cache.put(u, r);
    }));
  }
  await cache.put(stamp, new Response(version || ''));
}

function isExternalTile(url) {
  if (url.hostname === 'server.arcgisonline.com') return true;
  if (url.hostname === 'tiles.openfreemap.org') return true;
  if (url.hostname === 's3.amazonaws.com' && url.pathname.startsWith('/elevation-tiles-prod/terrarium/')) return true;
  return false;
}

async function cacheTile(req) {
  const cache = await caches.open(TILE_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok || res.type === 'opaque') {
      await cache.put(req, res.clone());
      if (++tileWrites % 25 === 0) {
        const keys = await cache.keys();
        if (keys.length > MAX_TILES) {
          const drop = keys.length - MAX_TILES;
          for (let i = 0; i < drop; i++) cache.delete(keys[i]);
        }
      }
    }
    return res;
  } catch {
    return hit || Response.error();
  }
}

// Check upstream first so a removed scene cannot be served indefinitely. Keep a bounded offline fallback.
async function cacheScene(req) {
  const cache = await caches.open(SCENE_CACHE).catch(() => null);
  const res = await fetch(req, { cache: 'no-cache' }).catch(() => null);
  if (cache && (res?.ok || res?.status === 404)) {
    const copy = res.ok ? res.clone() : null;
    sceneWrites = sceneWrites.then(async () => {
      if (!copy) {
        await cache.delete(req);
        return;
      }
      await cache.put(req, copy);
      const keys = await cache.keys();
      for (const old of keys.slice(0, Math.max(0, keys.length - MAX_SCENES))) await cache.delete(old);
    }).catch(() => {});
    await sceneWrites;
    return res;
  }
  if (res?.ok || res?.status === 404) return res;
  return await cache?.match(req).catch(() => null) || res || Response.error();
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin !== self.location.origin) {
    if (isExternalTile(url)) e.respondWith(cacheTile(req));
    return;
  }

  // the server's API is always live, except flight photos, which never change and should work offline
  if (url.pathname.includes('/api/') && !url.pathname.includes('/api/photos/')) return;
  // the simulator's map squares: thousands of them, so the browser's own cache (a week) looks after them
  if (/^\/data\/([^/]+\/world\/|worlds\.json$)/.test(url.pathname)) return;
  if (isScene(url)) {
    e.respondWith(cacheScene(req));
    return;
  }
  const immutable = /\/assets\/[^/]+-[\w-]{8,}\.\w+$/.test(url.pathname);

  if (req.mode === 'navigate' || url.pathname.startsWith('/mine/')) {
    e.respondWith(caches.open(CACHE).then((cache) => networkFirst(cache, req)));
    return;
  }

  // Static JSON/GeoJSON under /data/: instant stale-while-revalidate; hashed assets & PNGs/PBFs: cache-first
  const isDataJson = url.pathname.startsWith('/data/') && /\.(geo)?json$/.test(url.pathname);
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
    if (hit && (immutable || !isDataJson)) return hit;
    const fresh = fetch(req).then((res) => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    }).catch(() => hit || Response.error());
    return hit || fresh;
  }));
});

async function networkFirst(cache, req) {
  const net = fetch(req).then((res) => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  net.catch(() => {});
  const res = await Promise.race([net, new Promise((r) => setTimeout(r, SLOW_MS))]).catch(() => null);
  if (res) return res;
  const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
  return hit || net.catch(() => Response.error());
}

// "Good flying tomorrow" from the server (see server/spotter_api/main.py).
self.addEventListener('push', (e) => {
  let msg = {};
  try {
    msg = e.data?.json() || {};
  } catch { /* plain text */ }
  e.waitUntil(self.registration.showNotification(msg.title || 'FPV Spot Finder', {
    body: msg.body || '', icon: './icon-192.png', badge: './icon-192.png', tag: 'forecast', data: { url: msg.url || './' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
    const win = wins.find((w) => w.url.startsWith(self.registration.scope));
    if (win) return win.navigate(url).then((w) => (w || win).focus());
    return self.clients.openWindow(url);
  }));
});
