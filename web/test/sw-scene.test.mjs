import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const origin = 'https://spotter.example';
const base = `${origin}/data/region`;
const scene = (id) => `${base}/scene/${id}.json`;
const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

test('the service worker skips scene precache, caps on-demand scenes, and forgets deleted files', async () => {
  const handlers = new Map(), stores = new Map(), requested = [];
  const key = (req) => req.url ?? String(req);
  let status = 200;
  const fetch = async (req) => {
    const url = key(req);
    requested.push(url);
    if (url.endsWith('/offline.json')) return Response.json({ files: ['scene/a.json', './scene/b.json', 'meta.json'] });
    if (status === 'offline') throw new Error('offline');
    return new Response(null, { status });
  };
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return {
        async keys() { return [...store.keys()]; },
        async match(req) { return store.get(key(req))?.clone(); },
        async put(req, response) { store.set(key(req), response); },
        async delete(req) { store.delete(key(req)); },
        async add(req) { store.set(key(req), await fetch(req)); },
      };
    },
  };
  runInNewContext(source, {
    URL, Response, fetch, caches,
    self: { location: new URL(origin), addEventListener: (event, handler) => handlers.set(event, handler) },
  });
  await new Promise((resolve) => handlers.get('message')({
    data: { precache: `${base}/offline.json`, urls: [scene('direct')] }, waitUntil: resolve,
  }));
  assert.deepEqual(requested, [`${base}/offline.json`, `${base}/meta.json`]);
  assert.equal(stores.has('fpv-spots-v9'), true);

  const request = (url) => new Promise((resolve) => handlers.get('fetch')({
    request: { url, method: 'GET', mode: 'cors' }, respondWith: resolve,
  }));
  await Promise.all(Array.from({ length: 61 }, (_, i) => request(scene(i))));
  const stored = stores.get('fpv-scenes-v1');
  assert.equal(stored.size, 60);
  assert.equal(stored.has(scene(0)), false);
  assert.equal(stored.has(scene(1)), true);
  status = 'offline';
  assert.equal((await request(scene(1))).status, 200);
  status = 404;
  assert.equal((await request(scene(1))).status, 404);
  assert.equal(stored.has(scene(1)), false);
  status = 'offline';
  assert.equal((await request(scene(1))).status, 0);
});
