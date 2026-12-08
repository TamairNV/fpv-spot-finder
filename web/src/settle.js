// "The map has drawn once": background downloads (spot details, the national overview, every
// region's bandos) wait for it, so on a slow phone connection they don't fight the first screen
// (spot list, map tiles) for bandwidth. Resolves on the map's first 'idle', or after 8 s at most.
let done;
export const mapSettled = new Promise((r) => { done = r; });
export function markMapSettled() { done(); }
setTimeout(markMapSettled, 8000)?.unref?.();  // (unref: lets node tests that import this exit)

// index.html's head starts the first data fetches (regions.json, the region's meta and spots)
// before this bundle has even downloaded; use those responses instead of asking again.
export function pfetch(url) {
  const abs = new URL(url, location.href).href;
  const pre = window.__pf?.[abs];
  if (pre) {
    delete window.__pf[abs];
    return pre.then((r) => r || fetch(url));
  }
  return fetch(url);
}

// Is this a slow link (weak 4G/5G, 3G, data saver)? Uses the browser's hints where there are any
// (Chrome/Android), and everywhere else our own measurement: the biggest same-origin download so far
// (the spot list, ~90 KB) and how long it took. Slow -> skip the big optional downloads (whole-region
// spot details, hi-res heat) and let the 3D view go first.
let measured = null;
export function slowNet() {
  try {
    const c = navigator.connection;
    if (c && (c.saveData || /(^|-)(2g|3g)$/.test(c.effectiveType || '') || (c.rtt && c.rtt >= 400) || (c.downlink && c.downlink < 1.5))) return true;
    if (measured == null) {
      const big = performance.getEntriesByType('resource')
        .filter((e) => e.transferSize > 40000 && e.name.startsWith(location.origin) && e.responseEnd > e.requestStart)
        .sort((a, b) => b.transferSize - a.transferSize)[0];
      if (big) measured = (big.transferSize * 8) / ((big.responseEnd - big.requestStart) / 1000) / 1e6;  // Mbit/s
    }
    return measured != null && measured < 2;
  } catch {
    return false;
  }
}

// The 3D view counts as "busy" while it loads; slow-link extras (the rules overlay) wait for it.
let busy = 0, idleWaiters = [];
export function foreground(promise) {
  busy++;
  const end = () => { if (--busy === 0) { idleWaiters.forEach((r) => r()); idleWaiters = []; } };
  Promise.resolve(promise).then(end, end);
  return promise;
}
export const whenForegroundIdle = () => (busy ? new Promise((r) => idleWaiters.push(r)) : Promise.resolve());
