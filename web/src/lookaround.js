// Apple Look Around (street-level imagery) for a spot, through MapKit JS (loaded only on tap).
// The API hands out the MapKit token (/api/mapkit-token, {token: null} when not set up: button stays hidden).
import { el, SANDBOXED } from './util.js';

const SRC = 'https://cdn.apple-mapkit.com/mk/5.x.x/mapkit.core.js';
const TOKEN = '/api/mapkit-token';
let available = null;
let mapkitP = null;
let mkError = null;
const listeners = new Set();

export function lookAroundAvailable() {
  if (SANDBOXED) return Promise.resolve(false);
  if (!available) available = fetch(TOKEN).then((r) => (r.ok ? r.json() : null)).then((j) => !!j?.token).catch(() => false);
  return available;
}

function loadMapKit() {
  if (mapkitP) return mapkitP;
  mapkitP = new Promise((resolve, reject) => {
    if (window.mapkit?.loadedLibraries?.includes?.('look-around')) { resolve(window.mapkit); return; }
    const cb = `spotterMapKit${Date.now()}`;
    window[cb] = () => { delete window[cb]; resolve(window.mapkit); };
    const s = document.createElement('script');
    s.src = SRC;
    s.crossOrigin = 'anonymous';
    s.async = true;
    s.dataset.callback = cb;
    s.dataset.libraries = 'look-around';
    s.onerror = () => { delete window[cb]; reject(new Error('MapKit JS did not load')); };
    document.head.append(s);
    setTimeout(() => reject(new Error('MapKit JS timed out')), 20000);
  }).then((mk) => {
    // MapKit reports a bad or expired token here, not on the Look Around view
    mk.addEventListener?.('error', (e) => { mkError = e?.status || 'error'; listeners.forEach((f) => f(mkError)); });
    mk.init({
      language: 'en-GB',
      authorizationCallback: (done) => {
        fetch(TOKEN).then((r) => r.json()).then((j) => done(j.token)).catch(() => done(''));
      },
    });
    return mk;
  });
  mapkitP.catch(() => { mapkitP = null; });
  return mapkitP;
}

const streetViewUrl = (lon, lat) => `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`;

export function openLookAround(lon, lat, title = 'This spot') {
  const stage = el('div', { class: 'la-stage' });
  const note = el('div', { class: 'la-note', role: 'status' }, 'Loading street imagery…');
  let view = null;
  const close = () => {
    try { view?.destroy(); } catch { /* already gone */ }
    document.removeEventListener('keydown', onKey);
    wrap.dispatchEvent(new Event('la-closed'));
    wrap.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const fail = (msg) => {
    try { view?.destroy(); } catch { /* fine */ }
    view = null;
    stage.replaceChildren();
    note.hidden = false;
    note.replaceChildren(
      el('p', {}, msg),
      el('a', { class: 'sp-btn sp-btn-sm', href: streetViewUrl(lon, lat), target: '_blank', rel: 'noopener' }, 'Try Google Street View'));
  };
  const wrap = el('div', { class: 'la-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': `Street view near ${title}` },
    el('div', { class: 'la-head' },
      el('span', { class: 'la-title' }, el('b', {}, 'Look Around'), ` near ${title}`),
      el('button', { class: 'sp-btn sp-btn-sm la-close', onclick: close, 'aria-label': 'Close street view' }, 'Close')),
    stage, note);
  document.body.append(wrap);
  document.addEventListener('keydown', onKey);
  wrap.querySelector('.la-close').focus();

  let loaded = false;
  const onMkError = () => { if (!loaded) fail('Street imagery isn’t available right now.'); };
  listeners.add(onMkError);
  const timer = setTimeout(() => { if (!loaded && wrap.isConnected) fail('Street imagery is taking too long to load.'); }, 15000);
  wrap.addEventListener('la-closed', () => { listeners.delete(onMkError); clearTimeout(timer); });
  loadMapKit().then((mk) => {
    if (!wrap.isConnected) return;
    if (mkError) { onMkError(); return; }
    if (!mk.LookAround) throw new Error('no Look Around in this MapKit');
    view = new mk.LookAround(stage, new mk.Coordinate(lat, lon), {
      showsCloseControl: false, showsDialogControl: false, showsRoadLabels: true, showsPointsOfInterest: false,
    });
    view.addEventListener('load', () => { loaded = true; note.hidden = true; });
    view.addEventListener('error', (e) => {
      const type = e?.detail?.type || e?.type;
      fail(type === 'browser-error'
        ? 'This browser can’t show Apple Look Around.'
        : 'Apple has no street imagery close to this spot (parks and fields often have none).');
    });
  }).catch(() => fail('Street imagery didn’t load.'));
  return close;
}

// A button for the spot sheet; hidden until we know Look Around is set up.
export function lookAroundButton(lon, lat, title, cls = 'sp-btn sp-btn-sm') {
  const btn = el('button', { class: cls, type: 'button', hidden: true, onclick: () => openLookAround(lon, lat, title) },
    el('span', {}, 'Look around'));
  lookAroundAvailable().then((ok) => { btn.hidden = !ok; });
  return btn;
}
