import { parseScene } from './scene3d.js';

const SCENE_TIMEOUT_MS = 8000;
const SCENE_CACHE_MAX = 6;

export function createSceneLoader({ timeoutMs = SCENE_TIMEOUT_MS } = {}) {
  const cache = new Map();
  const inFlight = new Map();
  const failed = { scene: null, failed: true };
  const missing = { scene: null, failed: false };

  async function fetchScene(url, signal) {
    const response = await fetch(url, { signal });
    if (response.status === 404) return missing;
    if (!response.ok) return failed;
    const raw = await response.json();
    if (signal.aborted) return failed;
    const parsed = parseScene(raw);
    if (!parsed.ok) {
      console.warn('scene3d: ignored invalid scene', url, parsed.error);
      return failed;
    }
    return { scene: parsed.scene, failed: false };
  }

  return function loadScene(url) {
    if (cache.has(url)) {
      const result = cache.get(url);
      cache.delete(url);
      cache.set(url, result);
      return { promise: Promise.resolve(result), release() {} };
    }

    let entry = inFlight.get(url);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, users: 0 };
      inFlight.set(url, entry);
      const { signal } = controller;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const cancelled = new Promise((resolve) => signal.addEventListener('abort', () => resolve(failed), { once: true }));
      entry.promise = Promise.race([fetchScene(url, signal).catch(() => failed), cancelled]).then((result) => {
        if (signal.aborted || !result.scene) return signal.aborted ? failed : result;
        cache.set(url, result);
        if (cache.size > SCENE_CACHE_MAX) cache.delete(cache.keys().next().value);
        return result;
      }).finally(() => {
        clearTimeout(timer);
        if (inFlight.get(url) === entry) inFlight.delete(url);
      });
    }

    entry.users++;
    let released = false;
    return {
      promise: entry.promise,
      release() {
        if (released) return;
        released = true;
        if (--entry.users === 0 && inFlight.get(url) === entry) {
          inFlight.delete(url);
          entry.controller.abort();
        }
      },
    };
  };
}

export const loadScene = createSceneLoader();
