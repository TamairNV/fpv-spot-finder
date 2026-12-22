import test from 'node:test';
import assert from 'node:assert/strict';
import { createSceneLoader } from '../src/sceneload.js';
import { resolveScene3d } from '../src/scenemeta.js';

const url = '/data/region/scene/spot.json';
const sceneResponse = (size) => Response.json({ v: 1, size });

test('scene views share an in-flight request and only the last release aborts it', async (t) => {
  let signal, complete;
  const fetchMock = t.mock.method(globalThis, 'fetch', (_, options) => {
    signal = options.signal;
    return new Promise((resolve) => { complete = resolve; });
  });
  const loadScene = createSceneLoader();
  const a = loadScene(url), b = loadScene(url);
  assert.equal(fetchMock.mock.callCount(), 1);
  a.release();
  assert.equal(signal.aborted, false);
  complete(sceneResponse(32000));
  assert.equal((await b.promise).scene.sizeM, 320);
  b.release();
  await loadScene(url).promise;
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('disposing the last view aborts, and a late answer cannot replace a newer result', async (t) => {
  const pending = [];
  t.mock.method(globalThis, 'fetch', (_, { signal }) => new Promise((resolve) => pending.push({ signal, resolve })));
  const loadScene = createSceneLoader();
  const old = loadScene(url);
  old.release();
  assert.equal(pending[0].signal.aborted, true);
  const next = loadScene(url);
  assert.equal(pending.length, 2);
  pending[0].resolve(sceneResponse(16000));
  pending[1].resolve(sceneResponse(32000));
  assert.equal((await old.promise).failed, true);
  assert.equal((await next.promise).scene.sizeM, 320);
  assert.equal((await loadScene(url).promise).scene.sizeM, 320);
});

test('scene timeouts and fetch failures are reported separately from a missing scene', async (t) => {
  const loadScene = createSceneLoader({ timeoutMs: 25 });
  const statuses = [404, 500, 0];
  const fetchMock = t.mock.method(globalThis, 'fetch', () => {
    const status = statuses.shift();
    if (status) return Promise.resolve(new Response(null, { status }));
    if (status === 0) return Promise.reject(new Error('fetch failed'));
    return new Promise(() => {});
  });
  assert.deepEqual(await loadScene(url).promise, { scene: null, failed: false });
  for (let i = 0; i < 3; i++) assert.deepEqual(await loadScene(url).promise, { scene: null, failed: true });
  assert.equal(fetchMock.mock.calls.at(-1).arguments[1].signal.aborted, true);
});

test('failed metadata can be retried, and metadata passed by the caller avoids a fetch', async (t) => {
  let attempts = 0;
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    switch (++attempts) {
      case 1: return new Response(null, { status: 502 });
      case 2: return new Response('bad json');
      default: return Response.json({ sources: { scene3d: true } });
    }
  });
  assert.equal(await resolveScene3d('/data/retry-meta'), false);
  assert.equal(await resolveScene3d('/data/retry-meta'), false);
  assert.equal(await resolveScene3d('/data/retry-meta'), true);
  assert.equal(await resolveScene3d('/data/retry-meta'), true);
  assert.equal(await resolveScene3d('/data/provided-meta', { sources: {} }), false);
  assert.equal(await resolveScene3d('/data/provided-meta'), false);
  assert.equal(fetchMock.mock.callCount(), 3);
});
