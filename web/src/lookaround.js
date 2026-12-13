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

// MapKit allows ONE Look Around at a time (a preview counts): a second one never loads. Worse, destroying one
// while it is still loading can break Look Around for the rest of the page, silently (MapKit 5.81.72: at some
// moments of the load, not others; seen at 700 ms and 1100 ms). So every view takes its turn here: a new one
// waits until the current one has answered (load, error or our timeout), then that one is destroyed and the new
// one made. Nothing is ever destroyed mid-load. `settled` always resolves: true / false / null (unknown).
let turn = Promise.resolve();
let live = null; // { view, settled, lost }
let viewerOpen = 0; // previews don't take the one Look Around from an open viewer

function claim(make) {
  // make() runs in our turn and returns { view, settled, lost } or null (nothing wanted any more)
  const mine = turn.then(() => {
    if (live) {
      const old = live;
      live = null;
      try { old.view.destroy(); } catch { /* already gone */ }
      old.lost?.();
    }
    const r = make();
    if (r) live = r;
    return r;
  });
  turn = mine.then((r) => r?.settled).then(() => {}, () => {});
  return mine;
}

// The owner is done with a view: destroy it once it has answered, unless a newer view already replaced it.
function release(r) {
  if (!r) return;
  r.settled.then(() => {
    if (live !== r) return;
    live = null;
    try { r.view.destroy(); } catch { /* already gone */ }
  });
}

function answer(view, ms, isNo) {
  // true on load, false on a definite "no imagery", null on any other error or after ms
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms);
    view.addEventListener('load', () => { clearTimeout(t); resolve(true); });
    view.addEventListener('error', (e) => { clearTimeout(t); resolve(isNo(e?.detail?.type || e?.type || '') ? false : null); });
  });
}

const streetViewUrl = (lon, lat) => `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`;

export function openLookAround(lon, lat, title = 'This spot') {
  const stage = el('div', { class: 'la-stage' });
  const note = el('div', { class: 'la-note', role: 'status' }, 'Loading street imagery…');
  let mine = null;
  let done = false;
  viewerOpen++;
  const close = () => {
    if (!wrap.isConnected) return;
    viewerOpen--;
    done = true;
    release(mine);
    removeEventListener('keydown', onKey, true);
    wrap.dispatchEvent(new Event('la-closed'));
    wrap.remove();
    dispatchEvent(new Event('spotter:la-closed'));
  };
  // capture + stop: Escape closes the viewer only, not the spot sheet under it
  const onKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); close(); } };
  const fail = (msg) => {
    if (done) return;
    done = true;
    release(mine);
    stage.hidden = true;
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
  addEventListener('keydown', onKey, true);
  wrap.querySelector('.la-close').focus();

  const onMkError = () => fail('Street imagery isn’t available right now.');
  listeners.add(onMkError);
  wrap.addEventListener('la-closed', () => listeners.delete(onMkError));
  loadMapKit().then((mk) => {
    if (mkError) { onMkError(); return null; }
    if (!mk.LookAround) throw new Error('no Look Around in this MapKit');
    return claim(() => {
      if (done) return null;
      const view = new mk.LookAround(stage, new mk.Coordinate(lat, lon), {
        showsCloseControl: false, showsDialogControl: false, showsRoadLabels: true, showsPointsOfInterest: false,
      });
      const settled = answer(view, 15000, (type) => type !== 'browser-error');
      mine = { view, settled, lost: () => fail('Street imagery closed.') };
      return mine;
    });
  }).then((r) => r?.settled).then((ok) => {
    if (ok === undefined || done) return;
    if (ok) { note.hidden = true; return; }
    fail(ok === false
      ? 'Apple has no street imagery close to this spot (parks and fields often have none).'
      : 'Street imagery didn’t load this time.');
  }).catch(() => fail('Street imagery didn’t load.'));
  return close;
}

// Does Apple have street imagery near this point? A Look Around preview answers in well under a second:
// 'load' = yes, 'error' (availability-error) = no. MapKit has no lookup call of its own (LookAroundScene
// is not constructable), so we ask with a preview, the card's own one when there is a card.
const seen = new Map(); // "lat,lon" (about 10 m) -> Promise<boolean>
const keyOf = (lon, lat) => `${lat.toFixed(4)},${lon.toFixed(4)}`;
const PREVIEW_OPTS = { isNavigationEnabled: false, isZoomEnabled: false, isScrollEnabled: false, showsRoadLabels: false, showsPointsOfInterest: false };

function probe(lon, lat, { wanted = () => true, lost = null } = {}) {
  // resolves { ok, mine, host }: ok true / false / null (unknown: skipped, timeout, other error).
  // The preview is built in an off-screen holder that IS on the page (one in an element that isn't on the page
  // never loads, and still holds the one Look Around). When ok, the caller gets the live preview (`mine`) and its
  // holder: move the holder where it should show, and release(mine) when done with it.
  return lookAroundAvailable().then((set) => (set ? loadMapKit() : null)).then((mk) => {
    if (!mk?.LookAroundPreview || mkError) return { ok: false };
    let host = null;
    return claim(() => {
      if (!wanted() || viewerOpen) return null;
      host = el('div', { class: 'la-probe', 'aria-hidden': 'true' });
      document.body.append(host);
      const view = new mk.LookAroundPreview(host, new mk.Coordinate(lat, lon), PREVIEW_OPTS);
      return { view, settled: answer(view, 10000, (type) => type === 'availability-error'), lost };
    }).then((mine) => (mine ? mine.settled.then((ok) => {
      if (!ok) { release(mine); host.remove(); return { ok }; }
      return { ok, mine, host };
    }) : { ok: null }));
  }).catch(() => ({ ok: null }));
}

export function hasLookAround(lon, lat) {
  const k = keyOf(lon, lat);
  if (!seen.has(k)) {
    seen.set(k, probe(lon, lat).then(({ ok, mine, host }) => {
      release(mine);
      host?.remove();
      if (ok === null) seen.delete(k);
      return !!ok;
    }));
  }
  return seen.get(k);
}

// The card near the top of a spot sheet: Apple's live street picture of the spot, only when Apple has one.
// Collapsed while we ask; opens when the preview loads; never shows otherwise. destroy() when the sheet goes.
export function lookAroundCard(lon, lat, title) {
  const shot = el('div', { class: 'la-card-shot' });
  const card = el('div', { class: 'la-card wait' },
    el('div', { class: 'la-card-in' },
      shot,
      el('button', { type: 'button', class: 'la-card-open', 'aria-label': `Look around ${title} at street level (Apple Look Around)`, onclick: () => openLookAround(lon, lat, title) },
        el('span', { class: 'la-card-bar' },
          el('span', { class: 'la-card-label' }, el('b', {}, 'Look around'), el('span', {}, 'Street view near this spot, from Apple')),
          el('span', { class: 'la-card-go', 'aria-hidden': 'true' }, '→')))));
  let mine = null;
  let gone = false;
  let lostPic = false;
  const k = keyOf(lon, lat);
  const known = seen.get(k);
  // still wanted: not destroyed, and on the page (or about to be: a fresh sheet is put in right after it's built)
  const wanted = () => !gone;
  const lost = () => { mine = null; lostPic = true; };
  const run = (first) => {
    const p = probe(lon, lat, { wanted, lost }).then(({ ok, mine: m, host }) => {
      if (ok === null) { lostPic = true; if (seen.get(k) === p) seen.delete(k); return false; }
      if (gone) { release(m); host?.remove(); return ok; }
      if (host) { host.className = 'la-card-pic'; shot.replaceChildren(host); }
      mine = m;
      lostPic = false;
      if (ok) card.classList.remove('wait'); else if (first) card.remove();
      return ok;
    });
    if (first && !known) seen.set(k, p);
  };
  const revive = () => { if (!gone && lostPic && card.isConnected) run(false); };
  addEventListener('spotter:la-closed', revive);
  if (known) known.then((ok) => { if (gone) return; if (ok) run(true); else card.remove(); });
  else run(true);
  card.destroy = () => {
    gone = true;
    removeEventListener('spotter:la-closed', revive);
    release(mine);
    mine = null;
  };
  return card;
}

// A button for the spot sheet; hidden unless Look Around is set up AND Apple has imagery here.
export function lookAroundButton(lon, lat, title, cls = 'sp-btn sp-btn-sm') {
  const btn = el('button', { class: cls, type: 'button', hidden: true, onclick: () => openLookAround(lon, lat, title) },
    el('span', {}, 'Look around'));
  hasLookAround(lon, lat).then((ok) => { btn.hidden = !ok; });
  return btn;
}
