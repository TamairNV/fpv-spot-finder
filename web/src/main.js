import { nudge } from './nudge.js';
import { host as simHost, nearestTo, readAt, readDare, readLook, worldsAt } from './simplaces.js';
import { mapSettled, markMapSettled, pfetch, slowNet, whenForegroundIdle } from './settle.js';
// MapLibre (~215 KB gzipped) loads alongside, not ahead of, the first screen: on a slow phone link the
// spot list renders from the head-prefetched data seconds before the map engine has arrived.
let maplibregl = null;
const maplibreReady = import('maplibre-gl').then((m) => { maplibregl = m.default; return maplibregl; });
let mapIsReady;
const mapReady = new Promise((r) => { mapIsReady = r; });
// A tap on the list before the map exists waits for it, then replays (rows fly the map to the spot).
document.addEventListener('click', (e) => {
  if (map) return;
  const t = e.target.closest?.('#list li, #seeds-box li, .row-item');
  if (!t) return;
  // a spot row opens its sheet (and 3D) right away; only the map's camera move waits (select())
  if (t.dataset.id && !t.classList.contains('seed-row')) {
    if (e.target.closest('button')) return;  // the row's own 3D button handles itself
    e.stopPropagation();
    select(t.dataset.id, true);
    return;
  }
  e.stopPropagation();
  e.preventDefault();
  t.classList.add('row-waiting');
  // the list is re-rendered once the map is up, so find the same row again (by data-id, else position)
  const id = t.dataset.id;
  const all = [...document.querySelectorAll('#list li, #seeds-box li, .row-item')];
  const idx = all.indexOf(t);
  mapReady.then(() => {
    t.classList.remove('row-waiting');
    const again = (id && document.querySelector(`.row-item[data-id="${CSS.escape(id)}"]`))
      || (t.isConnected ? t : [...document.querySelectorAll('#list li, #seeds-box li, .row-item')][idx]);
    again?.click();
  });
}, true);
import 'maplibre-gl/dist/maplibre-gl.css';
import './tokens.css';
import './style.css';
import { $, $$, el, esc, circlePolygon, scoreColour, haversine, metres, store, save, SANDBOXED } from './util.js';
import { LegalLookup, verdicts } from './legal.js';
import { Ratings, learnTaste, likeThis, savedList } from './ratings.js';
import { decodeLine } from './lineedit.js';
import { fitLine, forgetSharedLink } from './mylines.js';
import { renderSpot, renderBando, bandoId, nice, BANDO_STATE, starsText, savedIcon } from './detail.js';
import { nowConditions, sunTimes, weatherCredit } from './conditions.js';
import { holdThumbs, watchThumbs } from './thumbs.js';
import { guardRenderQueue } from './mapguard.js';
import { attachServer, reviewSummary, canAccount, signedInAs, openAccount, openFlights, openForecast, hasServer, openFeedbackModal, hasFeature, toast } from './server.js';
import { toggleTheme, themePref, setTheme } from './theme.js';
import { National, asGeojson, bandosGeojson, FULL_ZOOM, lonlatToBng } from './national.js';
import { svgIcon, svgMarkup } from './icons.js';
import { legalStatusOf, legalShapeSvg, LEGAL_LABEL } from './shapes.js';
import { registerHeatProtocol, setHeatContext, heatBounds } from './heat.js';
import { registerLegalProtocol, setLegalContext, legalTileUrl } from './legalfx.js';

const params = new URLSearchParams(location.search);

// ---------------------------------------------------------------- errors
// MapLibre runs camera animation frames from a task queue; if anything thrown inside one escapes,
// the queue stays marked "running" and every later frame fails with "Attempting to run(), but is
// already running", so the map freezes for good. So: our map event handlers never let errors out
// (safe), the first few errors on a page are sent to /api/feedback as kind "error" (with the stack)
// so we can see the real cause, and if the map does lock up the page says so and offers a reload.
let errorsSent = 0, mapStuck = false;
function reportError(err, where = 'window') {
  const msg = String(err?.message || err || 'unknown');
  if (/already running/.test(msg)) return showMapStuck();
  if (SANDBOXED || errorsSent >= 3) return;
  errorsSent++;
  const stack = String(err?.stack || '').split('\n').slice(0, 8).join('\n');
  const message = `[${where}] ${msg}\n${stack}\nUA: ${navigator.userAgent}`.slice(0, 1990);
  fetch('/api/feedback', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'error', message, page: (location.pathname + location.search + location.hash).slice(0, 200) }),
  }).catch(() => {});
}
function showMapStuck() {
  if (mapStuck) return;
  mapStuck = true;
  const note = $('#taste-note');
  if (!note) return;
  note.hidden = false;
  note.replaceChildren('The map got stuck. ', el('button', { class: 'linklike', onclick: () => location.reload() }, 'Tap to reload'));
}
window.addEventListener('error', (e) => reportError(e.error || e.message, 'error'));
window.addEventListener('unhandledrejection', (e) => reportError(e.reason, 'promise'));
const safe = (fn, where) => (...args) => {
  try {
    return fn(...args);
  } catch (err) {
    console.error(err);
    reportError(err, where || fn.name || 'map handler');
    return undefined;
  }
};
const DATA = `${import.meta.env.BASE_URL}data`;
// The region the list, ratings and overlays are for. The map follows you from one to the next
// (national.js), so this changes without a reload; ?region= in the address says where to start.
const LAST_REGION = 'fpvspots:region';
let REGION, MINE_KEY, MINE, BASE;
function setRegionVars(key) {
  REGION = key;
  // your own ranking of the region, made on the server from your ratings ("Re-rank with my ratings")
  MINE_KEY = `fpvspots:${key}:mine`;
  MINE = SANDBOXED ? null : store(MINE_KEY, null);
  BASE = MINE ? `${import.meta.env.BASE_URL}${MINE}` : `${DATA}/${key}`;
}
setRegionVars(params.get('region') || (SANDBOXED ? null : store(LAST_REGION, null)) || 'newcastle');
let national = null;  // every region, once regions.json is in
let nationalHeat = null;  // national_heat.json: the country-wide heat image's corners
const PREFS_KEY = 'fpvspots:prefs';
let lastSavedN = null;  // saved count last seen by updateSavedCount (account nudge)
const PHONE = matchMedia('(max-width: 820px)');
const WIDE = matchMedia('(min-width: 1180px)');
const TOUCH = matchMedia('(hover: none)');

const abs = (path) => new URL(path, location.href).href;

// The basemap stays light in both themes: the dark one paints buildings near-black, which hides them
// and reads as clutter (Tamair, 8 Nov). Only the panels and pages follow the theme.
const basemapUrl = () => 'https://tiles.openfreemap.org/styles/positron';
// The basemap's own icon sheet is 121 KB and no label shows until it's in; the style uses 8 of its icons
// (road shields, airport, the town dot). Ours has just those: 4 KB.
function lightBasemap(style) {
  style.sprite = new URL('./sprites/basemap-1', document.baseURI).href;
  return oneLabelFont(style);
}
function oneLabelFont(style) {
  for (const l of style.layers || []) {
    const f = l.layout?.['text-font'];
    if (Array.isArray(f) && f.some((x) => typeof x === 'string' && x !== 'Noto Sans Regular')) l.layout['text-font'] = ['Noto Sans Regular'];
  }
  return style;
}
// The bundled basemap: water, woods, built-up land, main roads and place names from the pipeline.
// Used offline, when the tile server can't be reached, and in sandboxed hosts.
const LITE = {
  light: { bg: '#e6edd2', built: '#ece3d2', green: '#e6edd2', wood: '#dce6c3', water: '#b7dcef', rail: '#b9ad9d', roadCase: '#e3d6bf', road1: '#ffffff', road2: '#ffffff', road: '#ffffff' },
};
function liteStyle() {
  const c = LITE.light;
  const k = (kind) => ['==', ['get', 'k'], kind];
  const w = (lo, hi) => ['interpolate', ['linear'], ['zoom'], 9, lo, 16, hi];
  return {
    version: 8,
    sources: {
      lite: {
        type: 'vector', tiles: [liteTiles()], minzoom: 8, maxzoom: 12, bounds: regionBounds(),
        attribution: '© OpenStreetMap contributors, Overture Maps',
      },
    },
    layers: [
      { id: 'bg', type: 'background', paint: { 'background-color': c.bg } },
      { id: 'lite-built', type: 'fill', source: 'lite', 'source-layer': 'base', filter: k('built'), paint: { 'fill-color': c.built } },
      { id: 'lite-green', type: 'fill', source: 'lite', 'source-layer': 'base', filter: k('green'), paint: { 'fill-color': c.green } },
      { id: 'lite-wood', type: 'fill', source: 'lite', 'source-layer': 'base', filter: k('wood'), paint: { 'fill-color': c.wood } },
      { id: 'lite-water', type: 'fill', source: 'lite', 'source-layer': 'base', filter: k('water'), paint: { 'fill-color': c.water } },
      { id: 'lite-waterline', type: 'line', source: 'lite', 'source-layer': 'base', filter: k('waterline'), paint: { 'line-color': c.water, 'line-width': w(1, 5) } },
      { id: 'lite-rail', type: 'line', source: 'lite', 'source-layer': 'base', filter: k('rail'), paint: { 'line-color': c.rail, 'line-width': w(0.8, 2), 'line-dasharray': [3, 2] } },
      {
        id: 'lite-road-case', type: 'line', source: 'lite', 'source-layer': 'base', filter: k('road'), layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': c.roadCase, 'line-width': w(['match', ['get', 'r'], 1, 2.6, 2, 1.8, 1.2], ['match', ['get', 'r'], 1, 10, 2, 8, 6]) },
      },
      {
        id: 'lite-road', type: 'line', source: 'lite', 'source-layer': 'base', filter: k('road'), layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['match', ['get', 'r'], 1, c.road1, 2, c.road2, c.road],
          'line-width': w(['match', ['get', 'r'], 1, 1.6, 2, 1, 0.6], ['match', ['get', 'r'], 1, 8, 2, 6, 4.5]),
        },
      },
    ],
  };
}
// A sandboxed host serves no .pbf, so there the tiles come in one file (base64 by z/x/y, from scripts/artifact.mjs).
let liteTileSet = null;
function liteTiles() {
  if (!SANDBOXED) return `${abs(`${BASE}/tiles/`)}{z}/{x}/{y}.pbf`;
  maplibregl.addProtocol('lite', async ({ url }) => {
    liteTileSet ||= fetch(`${BASE}/tiles.json`).then((r) => r.json());
    const b64 = (await liteTileSet)[url.slice('lite://'.length)];
    return { data: b64 ? Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer : new ArrayBuffer(0) };
  });
  return 'lite://{z}/{x}/{y}';
}

const SATELLITE = {
  type: 'raster', tileSize: 256, maxzoom: 19,
  tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
  attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
};

const state = {
  meta: null,
  profile: 'freestyle5',
  spots: {},
  sort: 'score',
  like: null,
  query: '',
  a3only: false,
  kind: null,
  bandoList: false, // the list shows bandos instead of spots
  saved: false,
  starred: false, // only the spots you've saved (★)
  more: {},
  moreOpen: false,
  bandos: false,
  b3d: true, // 3D buildings when zoomed in
  terrain: false, // 3D terrain elevation on main map
  deckOpen: true,
  selected: null,
  detail: null,
  pins: [],
  seedMarkers: [],
  placeMarkers: [],
  me: null,
  base: 'map',
  sheet: 'half',
  checking: false,
  listScroll: 0,
  ...store(PREFS_KEY, {}),
};
// Bandos are a big part of the app, so they start on the map. Settings saved before 2026-11-29 had them off
// by default, not by choice, so turn them on once; switching them off after that sticks.
if (state.prefsV !== 2) state.bandos = true;
let map, lookup, ratings, checkPopup;
const lookupReady = (l = lookup) => (l.ready ||= l.load(l.url).catch(() => {
  l.failed = true;
}));
let server = null;  // sync, flight log and forecast, when the app runs with its server
let liteActive = false;
let placeLabels = [];
let legalLoaded = false;
let terrainActive = false;
let lastSpotsSig = null;
const legalWanted = () => isA3() && !!($('#lyr-legal')?.checked) && map.getZoom() >= 11.2;

const REGION_CACHE = new Map();
const REGION_CACHE_MAX = 4;
let activeEntry = null;
const scheduleIdle = window.requestIdleCallback
  ? (fn) => window.requestIdleCallback(fn, { timeout: 1500 })
  : (fn) => setTimeout(fn, 250);

// The basemap tiles stop at the region's edge; asking for ones outside would only 404.
function regionBounds() {
  const lons = state.meta.region.corners.map((c) => c[0]), lats = state.meta.region.corners.map((c) => c[1]);
  return [Math.min(...lons) - 0.01, Math.min(...lats) - 0.01, Math.max(...lons) + 0.01, Math.max(...lats) + 0.01];
}

const profiles = () => Object.keys(state.meta.profiles);
const isA3 = (key = state.profile) => /A3/.test(state.meta.profiles[key]?.category || '');

// Spot types to filter the list by: the reasons worth 2+ points of a spot's score (kinds, from the
// pipeline). A type nearly every spot has, or only one or two do, isn't worth a chip.
const KINDS = {
  park: 'Parks', water: 'Water', bridge: 'Bridges', landmark: 'Landmarks', hero: 'Big landmarks', relief: 'Hills and banks', sunset: 'Golden hour', coast: 'Coast', beach: 'Beaches',
  plaza: 'Plazas', under: 'Under the trees', public: 'Public space', edges: 'Tree lines', space: 'Wide open', flow: 'Good lines',
};
const hasKind = (f, k) => f.properties.kinds?.includes(k) ?? (f.properties.why || []).some((w) => w.key === k && w.pts >= 2);
const kindCache = {};
function kindsFor(profile) {
  if (!kindCache[profile]) {
    const feats = state.spots[profile].features;
    kindCache[profile] = Object.keys(KINDS)
      .map((k) => [k, feats.filter((f) => hasKind(f, k)).length])
      .filter(([, n]) => n >= 3 && n <= feats.length * 0.85);
  }
  return kindCache[profile];
}
const liked = (f) => ratings.get(state.profile, f.properties.id) > 0;
const starred = (f) => ratings.isSaved(state.profile, f.properties.id);

// Filters on the numbers behind each spot. Distances are fixed steps; counts follow the drone's own
// spread (25 gaps is a lot for a whoop spot and few for a 5" one), from the middle up to the top quarter.
const gapsOf = (s) => (isA3() ? s.gaps : s.gaps_whoop);
const near = [100, 300, 1000];
const dist = (v) => (v >= 1000 ? `${v / 1000} km` : `${v} m`);
function upper(get, step) {
  const xs = state.spots[state.profile].features.map((f) => get(f.properties.stats || {})).filter(Number.isFinite).sort((a, b) => a - b);
  const at = (q) => xs[Math.floor(q * (xs.length - 1))] ?? 0;
  const round = (v) => (step ? Math.round(v / step) * step : v >= 50 ? Math.round(v / 10) * 10 : Math.max(1, Math.round(v / 5) * 5));
  return [...new Set([round(at(0.5)), round(at(0.75))])].filter((v) => v > 0);
}
// chip: how the step reads on the Filters chip once the panel is shut
const MORE = [
  { key: 'bando', label: 'Bando within', title: 'A derelict building that LiDAR says is still standing', opts: () => near, fmt: dist, chip: (v) => `Bando ≤ ${dist(v)}`, test: (s, v) => s.bando_m <= v },
  { key: 'gaps', label: 'Gaps', title: 'Openings between trees or buildings to fly through', opts: () => upper(gapsOf), fmt: (v) => `${v}+`, chip: (v) => `${v}+ gaps`, test: (s, v) => gapsOf(s) >= v },
  { key: 'lone', label: 'Lone trees', title: 'Single trees with room all round, to orbit and power loop', opts: () => upper((s) => s.lone_trees), fmt: (v) => `${v}+`, chip: (v) => `${v}+ lone trees`, test: (s, v) => s.lone_trees >= v },
  { key: 'tall', label: 'Tallest thing', title: 'The tallest tree or building in the spot, to dive', opts: () => upper((s) => s.max_height_m, 1), fmt: (v) => `${v} m+`, chip: (v) => `${v} m+ tall`, test: (s, v) => s.max_height_m >= v },
  { key: 'water', label: 'Water within', title: 'A river, lake or the sea', opts: () => near, fmt: dist, chip: (v) => `Water ≤ ${dist(v)}`, test: (s, v) => s.water_m <= v },
  { key: 'parking', label: 'Parking within', title: 'A car park, from the take-off', opts: () => near, fmt: dist, chip: (v) => `Parking ≤ ${dist(v)}`, test: (s, v) => s.parking_m <= v },
  { key: 'quiet', label: 'People about', title: 'Few shops, cafés and busy paths nearby', opts: () => [0.15], fmt: () => 'Quiet only', chip: () => 'Quiet', test: (s, v, p) => (p.components?.busy ?? 1) < v },
];
const moreOn = () => MORE.filter((m) => state.more[m.key] != null);
const moreActive = () => moreOn().length;

// ---------------------------------------------------------------- boot

// One region's meta and active drone spots (LRU cached), without touching app state.
function getRegionCacheKey(key = REGION, mine = MINE) {
  return `${key}|${mine || ''}`;
}

function indexProfileFeatures(entry, key, geo) {
  const byId = new Map();
  geo.features.forEach((f) => {
    const p = f.properties;
    p.a3 = p.legal?.a3_clear_pct ?? 0;
    f._baseHay = `${p.title} ${p.locality} ${p.gridref} ${p.park || ''}`.toLowerCase();
    byId.set(p.id, f);
  });
  entry.byId[key] = byId;
}

function ensureProfile(key, entry = activeEntry) {
  if (!entry || !entry.meta.profiles?.[key]) return Promise.resolve(false);
  if (entry.spots[key]) return Promise.resolve(true);
  entry.profilePromises[key] ||= pfetch(`${entry.base}/spots_${key}.geojson`)
    .then((r) => (r.ok ? r.json() : null))
    .then((geo) => {
      if (!geo) return false;
      indexProfileFeatures(entry, key, geo);
      entry.spots[key] = geo;
      return true;
    })
    .catch(() => {
      delete entry.profilePromises[key];
      return false;
    });
  return entry.profilePromises[key];
}

async function fetchRegion(targetKey = REGION, targetBase = BASE, targetMine = MINE) {
  const ck = getRegionCacheKey(targetKey, targetMine);
  if (REGION_CACHE.has(ck)) {
    const hit = REGION_CACHE.get(ck);
    REGION_CACHE.delete(ck);
    REGION_CACHE.set(ck, hit);
    return hit;
  }
  const wantProfile = state.profile;
  const earlySpot = pfetch(`${targetBase}/spots_${wantProfile}.geojson`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const metaRes = await pfetch(`${targetBase}/meta.json`).catch(() => null);
  if (!metaRes?.ok && targetMine) { // your ranking's gone (switched back on another device): use the standard one
    save(MINE_KEY, null);
    setRegionVars(targetKey);
    return fetchRegion(REGION, BASE, MINE);
  }
  if (!metaRes?.ok) return null;
  const meta = await metaRes.json();
  const keys = Object.keys(meta.profiles);
  const activeKey = meta.profiles[wantProfile] ? wantProfile : keys[0];
  const geo = (activeKey === wantProfile ? await earlySpot : null)
    || await fetch(`${targetBase}/spots_${activeKey}.geojson`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!geo) return null;
  const entry = {
    key: targetKey, base: targetBase, meta,
    spots: { [activeKey]: geo },
    byId: {},
    profilePromises: {},
    detailsLoad: {},
    detailsDone: new Set(),
    bandosData: null,
    bandosLoad: null,
    lookup: null,
  };
  indexProfileFeatures(entry, activeKey, geo);
  REGION_CACHE.set(ck, entry);
  if (REGION_CACHE.size > REGION_CACHE_MAX) {
    const oldestKey = REGION_CACHE.keys().next().value;
    const oldEntry = REGION_CACHE.get(oldestKey);
    REGION_CACHE.delete(oldestKey);
    oldEntry?.lookup?.clear?.();
  }
  return entry;
}

function useRegion(entry) {
  if (activeEntry?.lookup && activeEntry !== entry) activeEntry.lookup.clear();
  activeEntry = entry;
  state.meta = entry.meta;
  state.spots = entry.spots;
  detailsLoad = entry.detailsLoad;
  detailsDone = entry.detailsDone;
  bandosData = entry.bandosData;
  bandosLoad = entry.bandosLoad;
  ratings = new Ratings(REGION);
  const name = national?.regions[national.index.get(REGION)]?.name || entry.meta.region.name;
  $('#region-name').textContent = name;
  save('fpvspots:region-name', [REGION, name]);  // index.html shows it straight away next time
  if (!state.spots[state.profile]) {
    state.profile = state.meta.profiles[state.profile] ? state.profile : profiles()[0];
  }
  buildProfileSwitch();
  entry.lookup ||= Object.assign(new LegalLookup(state.meta), { url: `${BASE}/legal_lookup.png` });
  lookup = entry.lookup;
  if (!SANDBOXED) {
    save(LAST_REGION, REGION);
    try {
      const u = new URL(location.href);
      u.searchParams.set('region', REGION);
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    } catch {
      /* some embeds refuse history changes */
    }
  }
}

async function boot() {
  if (!SANDBOXED) await loadRegions();
  let got = await fetchRegion();
  if (!got && national && REGION !== 'newcastle' && !params.get('region')) {
    setRegionVars('newcastle');  // the last region you were in has gone
    got = await fetchRegion();
  }
  if (!got) {
    document.body.innerHTML = `<div style="padding:40px;color:#eee;font:16px system-ui">No data for “${esc(REGION)}” yet.
      Run <code>python -m spotfinder run --region ${esc(REGION)}</code> first.</div>`;
    return;
  }
  useRegion(got);
  await ensureProfile(state.profile);
  { const k = state.profile, e = activeEntry; mapSettled.then(() => { if (!slowNet()) loadDetails(k, e); }); }

  applySheet();
  holdThumbs(maplibreReady);  // on a slow link the list's small pictures wait for the map engine
  renderList();  // the list first; the map follows when its engine has downloaded
  // and the map's letters (42 KB), which MapLibre would only ask for after its first tiles
  if (!SANDBOXED && navigator.onLine !== false) fetch('https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf').catch(() => {});
  updateSavedCount();
  const qParam = params.get('q')?.trim();
  if (!SANDBOXED && qParam && !params.get('region')) {
    geocodeUK(qParam);
  } else if (!SANDBOXED && !store('fpvspots:onboarded', false) && !params.get('region') && !params.get('b') && location.hash.length <= 1) {
    showOnboard();
  } else {  // index.html may have put the card up already
    $('#onboard').hidden = true;
    $('#onboard').replaceChildren();
  }
  await maplibreReady;
  initMap();
  wireUI();
  wireSheet();
  renderList();
  mapIsReady();
  renderNow();
  syncControls();
  requestAnimationFrame(() => applySheet());
  attachServer({
    ratings, region: REGION, meta: state.meta,
    coords: (profile, id) => state.spots[profile]?.features.find((f) => f.properties.id === id)?.geometry.coordinates || null,
    getProfile: () => state.profile,
    onChange: () => { renderList(); drawPlaces(); },
    openSpot: async (profile, id) => {
      if (profile && profile !== state.profile) await setProfile(profile);
      select(id, true);
    },
    pageHost,
  }).then((s) => {
    $('#tab-account').classList.remove('boot-wait');
    $('#tab-account').hidden = !s;
    if (!s) { $('#btn-account').hidden = true; $('#srv-bar')?.remove(); }
    // a link straight to #/account or #/flights waits for the server
    if (s && /^#\/(account|flights)/.test(location.hash)) route();
    server = s;
    if (s) renderList();
    serverUp();
    if (s) loadMyBuilds();
    if (s) addMySpotsButton();
  });
}

// The spot card's extras (gap and tree positions, the why breakdown, links) come in a second file
// per drone, fetched in parallel with first paint and merged in place into rendered Mission Cards.
let detailsLoad = {}, detailsDone = new Set();
function loadDetails(key, entry = activeEntry) {
  if (!entry) return Promise.resolve({});
  const loadMap = entry.detailsLoad;
  const doneSet = entry.detailsDone;
  loadMap[key] ||= fetch(`${entry.base}/spot_details_${key}.json`)
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}))
    .then(async (byId) => {
      await ensureProfile(key, entry);
      entry.spots[key]?.features.forEach((f) => Object.assign(f.properties, byId[f.properties.id]));
      doneSet.add(key);
      if (entry === activeEntry && key === state.profile && $('#view-spot').hidden && !state.bandoList) {
        upgradeRenderedRows();
      }
    });
  return loadMap[key];
}

const spotDetailLoads = new Map();
function loadSpotDetails(key, f) {
  const id = f.properties.id;
  if (MINE || SANDBOXED || f.properties.gaps_list) return loadDetails(key);  // your own ranking: no API copy
  const k = `${REGION}/${key}/${id}`;
  if (!spotDetailLoads.has(k)) {
    spotDetailLoads.set(k, fetch(`/api/spotdetail?region=${encodeURIComponent(REGION)}&drone=${key}&spot=${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d) Object.assign(f.properties, d); else return loadDetails(key); })
      .catch(() => loadDetails(key)));
  }
  return spotDetailLoads.get(k);
}

// Topbar Flight Window Pill: live wind/flyability + golden hour (click for forecast).
async function renderNow() {
  const box = $('#now-box');
  const pill = $('#wx-pill');
  const [lon, lat] = state.meta.region.center;
  const hm = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const t = sunTimes(lon, lat);
  const lightShort = Date.now() < t.sunset.getTime()
    ? `Golden ${hm(t.goldenEveningStart)}`
    : `Dawn ${hm(new Date(t.sunrise.getTime() + 86400e3))}`;
  const lightFull = Date.now() < t.sunset.getTime()
    ? `Golden hour from ${hm(t.goldenEveningStart)} · sunset ${hm(t.sunset)}`
    : `Sunrise tomorrow about ${hm(new Date(t.sunrise.getTime() + 86400e3))}`;

  if (pill) {
    pill.hidden = false;
    pill.className = 'wx-pill';
    pill.replaceChildren(el('span', { class: 'wx-dot' }), el('span', {}, lightShort));
  }
  box.replaceChildren(el('span', {}, lightFull));
  box.hidden = true;
  if (SANDBOXED) return;
  const profile = state.profile;
  try {
    const w = await nowConditions(lon, lat, profile);
    if (profile !== state.profile) return;
    const who = state.meta.profiles[profile].short || state.meta.profiles[profile].label;
    const verdict = { go: `good for the ${who}`, meh: `marginal for the ${who}`, no: `not great for the ${who}` }[w.cls];
    if (pill) {
      pill.className = `wx-pill ${w.cls}`;
      pill.replaceChildren(
        el('span', { class: 'wx-dot' }),
        el('span', { class: 'wx-main' }, `${Math.round(w.wind)} mph · ${w.cls.toUpperCase()}`),
        el('span', { class: 'wx-sep' }, '·'),
        el('span', { class: 'wx-sun' }, lightShort));
    }
    box.replaceChildren(
      el('span', { class: w.cls }, el('b', {}, 'Now: '), `wind ${Math.round(w.wind)} mph, gusts ${Math.round(w.gust)} mph, rain ${w.rain}% · `, el('b', { class: 'v' }, verdict)),
      el('span', {}, lightFull),
      weatherCredit(w.source));
  } catch {
    /* no forecast: light still shows */
  }
}

function buildProfileSwitch() {
  const box = $('#profile-switch');
  box.replaceChildren(...profiles().map((k) => {
    const p = state.meta.profiles[k];
    // "cinematic" -> "cine" so all three tabs and the Bandos button fit one row at any font size
    const label = String(p.label).replace(/\bcinematic\b/i, 'cine');
    return el('button', { 'data-profile': k, role: 'tab', title: [p.label, p.drone].filter(Boolean).join(' · ') },
      el('span', { class: 'long' }, label), el('span', { class: 'short' }, p.short || label));
  }));
  $$('#profile-switch button').forEach((b) => b.addEventListener('click', () => setProfile(b.dataset.profile)));
}

// Other regions, when the pipeline has made more than one: they all go on the one map.
async function loadRegions() {
  try {
    const res = await pfetch(`${DATA}/regions.json`);
    if (!res.ok) return;
    const regions = await res.json();
    if (!Array.isArray(regions) || regions.length < 2) return;
    national = new National(DATA, regions);
    if (!national.index.has(REGION) && !params.get('region')) setRegionVars(regions[0].key);
    pfetch(`${DATA}/national_heat.json`).then((r) => (r.ok ? r.json() : null)).then((h) => {
      if (!h?.corners) return;
      nationalHeat = h;
      if (map?.isStyleLoaded?.()) addNationalHeat();
    }).catch(() => { /* no country-wide heat: the region's own still shows */ });
  } catch {
    /* one region only */
  }
}

// ---------------------------------------------------------------- one map, many regions

// The map's middle picks the active region once you're zoomed in enough to be looking at a place.
const FOLLOW_ZOOM = 9;
let switching = null;

function followRegion() {
  if (!national || switching || state.checking || map.getZoom() < FOLLOW_ZOOM) return;
  if (!$('#view-spot').hidden) return;  // don't swap the list out from under an open spot
  const c = map.getCenter();
  const r = national.regionAt(c.lng, c.lat);
  if (r && r.key !== REGION) switchRegion(r.key);
}

// Swap the active region in place: the map keeps its view, and LRU cache avoids re-fetching revisited regions.
function switchRegion(key) {
  if (key === REGION) return Promise.resolve(true);
  if (switching) return switching.then(() => switchRegion(key));
  const was = REGION;
  switching = (async () => {
    setRegionVars(key);
    const got = await fetchRegion();
    if (!got) {
      setRegionVars(was);
      return false;
    }
    closeCheck();
    if (!$('#view-spot').hidden) showList();
    state.selected = null;
    state.bandoSel = null;
    state.like = null;
    for (const k of Object.keys(kindCache)) delete kindCache[k];
    liteTileSet = null;
    legalLoaded = false;
    lastSpotsSig = null;
    useRegion(got);
    await ensureProfile(state.profile);
    { const k = state.profile, e = activeEntry; mapSettled.then(() => { if (!slowNet()) loadDetails(k, e); }); }
    for (const m of MORE) if (state.more[m.key] != null && !m.opts().includes(state.more[m.key])) delete state.more[m.key];
    // the bundled basemap is the region's own tiles; diff: false so style.load fires and the overlays go back
    if (liteActive) map.setStyle(liteStyle(), { diff: false });
    else {
      removeOverlays();
      addOverlays();
    }
    placeLabels.forEach((p) => p.marker.remove());
    placeLabels = [];
    if (liteActive) loadPlaceLabels();
    renderList();
    updateSavedCount();
    renderNow();
    syncControls();
    await server?.retarget({ ratings, region: REGION, meta: state.meta });
    if (server) renderList();
    updateOthers();
    syncOtherBandos();
    return true;
  })().finally(() => { switching = null; });
  return switching;
}

const REGION_LAYERS = ['sat', 'heat', 'legal', 'zones-fill', 'zones-line', 'b3d', 'bandos-site', 'bandos-dots',
  'sel-area', 'sel-halo', 'sel-line', 'sel-path', 'sel-pts', 'spots-dots'];
const REGION_SOURCES = ['heat', 'legal', 'zones', 'b3d', 'bandos', 'sel', 'spots'];
function removeOverlays() {
  for (const id of REGION_LAYERS) if (map.getLayer(id)) map.removeLayer(id);
  for (const id of REGION_SOURCES) if (map.getSource(id)) map.removeSource(id);
}

// Every other region's spots, as dots: tap one to go there.
let othersSeq = 0, othersKey = null, othersSrc = null;
async function updateOthers() {
  if (!national || !map?.getSource('others') || !$('#lyr-spots')?.checked) return;
  const b = map.getBounds();
  const bounds = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
  // most pans keep the same regions in view: then the dots are the same and the map keeps what it has
  const key = national.viewKey(REGION, state.profile, bounds, map.getZoom());
  const src = map.getSource('others');
  if (key === othersKey && src === othersSrc) return;
  const seq = ++othersSeq;
  const rows = await national.others(REGION, state.profile, bounds, map.getZoom());
  if (seq !== othersSeq || !map.getSource('others')) return;
  map.getSource('others').setData(asGeojson(rows));
  othersKey = key;
  othersSrc = map.getSource('others');
}

async function openOther(p) {
  if (!(await switchRegion(p.region))) return;
  if (feature(p.id)) select(p.id, false);
}

// ---------------------------------------------------------------- bottom sheet (phones)

function sheetHeights() {
  const vh = window.innerHeight;
  const tab = PHONE.matches ? 56 : 0;  // the phone's tab bar sits under the sheet
  const hudBot = PHONE.matches ? Math.ceil($('#hud-tl')?.getBoundingClientRect().bottom || 140) : 58;
  return {
    peek: Math.round(Math.min(164, vh * 0.28)),
    half: Math.round(vh * 0.46) - tab,
    full: Math.max(240, vh - hudBot - 8 - tab),
  };
}

function applySheet(px) {
  if (!PHONE.matches) {
    document.documentElement.style.removeProperty('--sheet-h');
    return;
  }
  const h = px ?? sheetHeights()[state.sheet];
  document.documentElement.style.setProperty('--sheet-h', `${Math.round(h)}px`);
}

function setSheet(name) {
  state.sheet = name;
  applySheet();
}

// Drag the handle or either header to resize; a flick moves one step; a tap on the handle toggles.
function wireSheet() {
  const panel = $('#panel');
  let drag = null;
  const zones = [$('#sheet-handle'), ...$$('.drag-zone')];
  zones.forEach((z) => z.addEventListener('pointerdown', (e) => {
    if (!PHONE.matches || e.button > 0) return;
    if (e.target.closest('input')) return;
    const now = performance.now();
    drag = { id: e.pointerId, zone: z, y0: e.clientY, h0: panel.getBoundingClientRect().height, moved: false, lastY: e.clientY, lastT: now, v: 0 };
  }));
  window.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const dy = e.clientY - drag.y0;
    if (!drag.moved) {
      if (Math.abs(dy) < 8) return;
      drag.moved = true;
      panel.classList.add('dragging');
      document.documentElement.classList.add('sheet-dragging');
      try { drag.zone.setPointerCapture(e.pointerId); } catch { /* fine without */ }
    }
    const now = performance.now();
    drag.v = 0.7 * drag.v + 0.3 * ((e.clientY - drag.lastY) / Math.max(1, now - drag.lastT));
    drag.lastY = e.clientY;
    drag.lastT = now;
    const H = sheetHeights();
    applySheet(Math.max(H.peek - 50, Math.min(H.full, drag.h0 - dy)));
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.moved) return; // a tap: let the click through
    panel.classList.remove('dragging');
    document.documentElement.classList.remove('sheet-dragging');
    const swallow = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 60);
    const H = sheetHeights();
    const h = panel.getBoundingClientRect().height;
    let name;
    if (d.v < -0.45) name = h > H.half ? 'full' : 'half';
    else if (d.v > 0.45) name = h < H.half ? 'peek' : 'half';
    else name = Object.entries(H).sort((a, b) => Math.abs(a[1] - h) - Math.abs(b[1] - h))[0][0];
    setSheet(name);
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  $('#sheet-handle').addEventListener('click', () => setSheet(state.sheet === 'half' ? 'full' : 'half'));
  $('#sheet-handle').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSheet(state.sheet === 'half' ? 'full' : 'half');
    }
  });
  window.addEventListener('resize', () => applySheet());
  PHONE.addEventListener('change', () => {
    applySheet();
    map?.resize();
  });
  WIDE.addEventListener('change', () => {
    if (!$('#view-spot').hidden) $('#view-list').hidden = !WIDE.matches;
    requestAnimationFrame(() => map?.resize());
  });
}

// ---------------------------------------------------------------- map

function initMap() {
  registerHeatProtocol(maplibregl);
  registerLegalProtocol(maplibregl);
  const [lon, lat] = state.meta.region.center;
  const offline = SANDBOXED || navigator.onLine === false;
  liteActive = offline;
  map = new maplibregl.Map({
    container: 'map',
    style: offline ? liteStyle() : undefined,  // the basemap goes in just below, with one label font
    center: [lon, lat],
    zoom: PHONE.matches ? 9.4 : 10.2,
    pitch: 0,
    maxZoom: 18.5,
    maxTileCacheSize: PHONE.matches ? 20 : 50,
    fadeDuration: 120,
    pixelRatio: Math.min(window.devicePixelRatio || 1, PHONE.matches ? 1.5 : 2),
    attributionControl: false,
    hash: false,
    dragRotate: !TOUCH.matches,
  });
  // Positron labels use Noto Sans Regular and Italic (water names): one font = one 42 KB glyph file
  // fewer before the first labels show on a slow link.
  if (!offline) map.setStyle(basemapUrl(), { transformStyle: (_prev, next) => lightBasemap(next) });
  map.once('idle', () => setTimeout(markMapSettled, 400));  // first screen drawn: background data may start (settle.js)
  mapSettled.then(() => setTimeout(() => import('./preview3d.js').catch(() => {}), 1500));  // the 3D view, ready before the first tap
  guardRenderQueue(map, reportError);
  map.getCanvas().addEventListener('webglcontextlost', () => {
    console.warn('MapLibre WebGL context lost');
    reportError(new Error(`MapLibre WebGL context lost ${mapDiag()}`), 'contextlost');
    let restored = false;
    map.getCanvas().addEventListener('webglcontextrestored', () => { restored = true; }, { once: true });
    setTimeout(() => {
      if (restored) return;
      const note = $('#taste-note');
      if (note) {
        note.hidden = false;
        note.replaceChildren('Map graphics paused. ', el('button', { class: 'linklike', onclick: () => location.reload() }, 'Tap to reload'));
      }
    }, 3000);
  });
  // On a phone the list sheet covers the bottom half, so centre the region in the part you can see.
  if (PHONE.matches) map.setPadding({ top: 0, right: 0, bottom: sheetHeights().half, left: 0 });
  if (params.has('bench')) window.__map = map;  // for scripts/bench.mjs
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Heights © Environment Agency (OGL)' }), 'bottom-right');
  if (!PHONE.matches) map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
  if (!SANDBOXED) {
    const geo = new maplibregl.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: false });
    map.addControl(geo, 'top-right');
    geo.on('geolocate', (e) => {
      state.me = [e.coords.longitude, e.coords.latitude]; state.where = null;
      if (state.sort === 'near') renderList();
    });
  }
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 90 }), 'bottom-left');

  // If the online basemap can't be reached, switch to the bundled one; overlays work either way.
  let loaded = offline, fellBack = offline;
  const fallback = () => {
    if (loaded || fellBack) return;
    fellBack = true;
    liteActive = true;
    map.setStyle(liteStyle());
    loadPlaceLabels();
  };
  const timer = offline ? null : setTimeout(fallback, 6000);
  map.on('error', () => fallback());
  map.on('style.load', safe(() => {
    loaded = true;
    terrainActive = false;
    clearTimeout(timer);
    addOverlays();
    updatePlaceLabels();
    syncTerrain();
  }, 'style.load'));
  map.on('zoom', safe(updatePlaceLabels));
  map.on('zoomend', safe(syncTerrain));
  map.on('pitchend', safe(syncTerrain));
  map.on('zoomend', safe(syncHiRasters));
  map.on('click', safe(onMapClick));
  // Wait for the map to settle before swapping regions or dots, so a drag across the country (lots
  // of short moves) doesn't rebuild the overlays for every box it passes through.
  let settle = null;
  map.on('movestart', () => clearTimeout(settle));
  map.on('moveend', () => {
    clearTimeout(settle);
    settle = setTimeout(safe(() => {
      followRegion();
      updateOthers();
    }, 'moveend settle'), 350);
  });
  map.on('contextmenu', safe((e) => {
    e.preventDefault();
    showCheck(e.lngLat, e.point);
  }, 'contextmenu'));
  wireLongPress();
  wireFreezeProbe();
  if (liteActive) loadPlaceLabels();
}

// What the map is doing, for error reports (reads a few MapLibre internals; all optional).
function mapDiag() {
  try {
    return JSON.stringify({
      queueStuck: !!map._renderTaskQueue?._currentlyRunning, lost: !!map.painter?.context?.gl?.isContextLost?.(),
      moving: map.isMoving(), loaded: map.loaded(), terrain: !!map.getTerrain(), zoom: +map.getZoom().toFixed(2),
      pitch: Math.round(map.getPitch()), dragPan: map.dragPan.isEnabled(), spotOpen: !$('#view-spot').hidden,
      p3d: document.body.classList.contains('p3d-full'),
    });
  } catch (e) {
    return `diag failed: ${e.message}`;
  }
}

// If you drag the map and it doesn't move, say what state it's in (once per page), so a freeze we
// can't reproduce reports itself. If MapLibre's frame queue was left stuck by an earlier error,
// clear it so the map comes back to life instead of staying frozen until a reload.
function wireFreezeProbe() {
  const box = map.getCanvasContainer();
  let down = null, moved = false, sent = false;
  map.on('move', () => { moved = true; });
  box.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, checked: false }; moved = false; });
  box.addEventListener('pointermove', (e) => {
    if (!down || down.checked || !e.buttons || Math.hypot(e.clientX - down.x, e.clientY - down.y) < 40) return;
    down.checked = true;
    setTimeout(() => {
      if (moved || sent) return;
      sent = true;
      const diag = mapDiag();
      reportError(new Error(`map did not move on drag ${diag}`), 'freeze-probe');
      if (map._renderTaskQueue?._currentlyRunning) {
        map._renderTaskQueue._currentlyRunning = false;
        map.triggerRepaint();
      }
    }, 900);
  });
  window.addEventListener('pointerup', () => { down = null; });
}

// Long-press on a touch screen = "can I fly here?" at that point.
function wireLongPress() {
  let timer = null, start = null;
  const cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  map.on('touchstart', (e) => {
    cancel();
    if (e.originalEvent.touches.length !== 1) return;
    start = e.point;
    timer = setTimeout(() => {
      timer = null;
      showCheck(e.lngLat, e.point);
    }, 550);
  });
  map.on('touchmove', (e) => {
    if (timer && start && Math.hypot(e.point.x - start.x, e.point.y - start.y) > 10) cancel();
  });
  map.on('touchend', cancel);
  map.on('touchcancel', cancel);
}

// Place names for the bundled basemap, as plain HTML labels (no font files needed).
async function loadPlaceLabels() {
  if (!liteActive) return;
  try {
    const rows = await fetch(`${BASE}/places.json`).then((r) => r.json());
    placeLabels = rows.map(([name, lon, lat, rank]) => {
      const node = el('div', { class: `place r${rank}` }, name);
      return { rank, on: false, marker: new maplibregl.Marker({ element: node }).setLngLat([lon, lat]) };
    });
    updatePlaceLabels();
  } catch {
    /* no labels, the map still works */
  }
}

function updatePlaceLabels() {
  const z = map.getZoom();
  const minZoom = [0, 8.5, 11.5, 13.5];
  // Only the labels that show are on the map: every marker on it is moved by hand on every frame,
  // hidden or not, and a region has hundreds.
  placeLabels.forEach((p) => {
    const on = liteActive && z >= minZoom[p.rank];
    if (on === p.on) return;
    p.on = on;
    if (on) p.marker.addTo(map);
    else p.marker.remove();
  });
}

function firstSymbolId() {
  return map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
}

function addNoFlyHatchPattern() {
  if (map.hasImage('nofly-hatch')) return;
  const s = 8;
  const c = document.createElement('canvas');
  c.width = s;
  c.height = s;
  const ctx = c.getContext('2d');
  ctx.strokeStyle = '#c21f4e';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(-2, s);
  ctx.lineTo(s, -2);
  ctx.moveTo(0, s + 2);
  ctx.lineTo(s + 2, 0);
  ctx.stroke();
  const img = ctx.getImageData(0, 0, s, s);
  map.addImage('nofly-hatch', { width: s, height: s, data: new Uint8Array(img.data.buffer) });
}

function legalTiles(profile) {
  const m = state.meta.region;
  return legalTileUrl(setLegalContext({ url: profile ? `${BASE}/legal_${profile}.png` : null, corners: m.legal_corners }));
}

// The heat map says which areas to look at. Zoomed in, the spots themselves do that, so it fades away.
const HEAT_OPACITY = ['interpolate', ['linear'], ['zoom'], 9.5, 0, 10.5, 1, 12, 1, 13.5, 0.6, 15, 0];
// Zoomed out, the whole country's heat from one image (web/scripts/build_national_heat.py, ~1 km squares);
// from zoom 10 the region's own finer heat takes over.
const HEAT_NAT_OPACITY = ['interpolate', ['linear'], ['zoom'], 9.5, 1, 10.5, 0];
const HEAT_NAT_MAX_ZOOM = 10.5;
const HEAT_MAX_ZOOM = 15;

function heatTiles() {
  const m = state.meta.region;
  const gen = setHeatContext({
    base: BASE,
    profile: state.profile,
    corners: m.heat_corners,
    loCorners: m.heat_lo_corners || m.heat_corners,
    ink: state.base === 'satellite' ? 'satellite' : 'streets',
  });
  return [`spotter-heat://${gen}/{z}/{x}/{y}`];
}

function nationalHeatTiles() {
  const gen = setHeatContext({
    url: `${DATA}/national_heat_${state.profile}.png`,
    corners: nationalHeat.corners,
    ink: state.base === 'satellite' ? 'satellite' : 'streets',
  });
  return [`spotter-heat://${gen}/{z}/{x}/{y}`];
}

function addNationalHeat() {
  if (!nationalHeat || !map || map.getSource('heat-nat')) return;
  map.addSource('heat-nat', {
    type: 'raster', tiles: nationalHeatTiles(), tileSize: 256, minzoom: 3, maxzoom: 11,
    bounds: heatBounds(nationalHeat.corners),
  });
  map.addLayer({
    id: 'heat-nat', type: 'raster', source: 'heat-nat', maxzoom: HEAT_NAT_MAX_ZOOM,
    layout: { visibility: $('#lyr-heat')?.checked ? 'visible' : 'none' },
    paint: { 'raster-opacity': HEAT_NAT_OPACITY, 'raster-fade-duration': 0 },
  }, map.getLayer('others-dots') ? 'others-dots' : undefined);
  placeHeat();
}

function refreshNationalHeat() {
  if (map?.getSource('heat-nat')) map.getSource('heat-nat').setTiles(nationalHeatTiles());
}

// On the street map the heat goes under water, buildings and roads, so all of them stay crisp on top.
// On satellite it has to sit above the photo.
function placeHeat() {
  const under = state.base !== 'satellite' && ['waterway', 'building'].find((id) => map.getLayer(id));
  for (const id of ['heat-nat', 'heat']) {
    if (!map.getLayer(id)) continue;
    if (!under) {
      if (map.getLayer('legal')) map.moveLayer(id, 'legal');
      else if (map.getLayer('others-dots')) map.moveLayer(id, 'others-dots');
      continue;
    }
    if (map.getLayer('water')) map.moveLayer('water', under);
    map.moveLayer(id, map.getLayer('water') ? 'water' : under);
  }
}

function addOverlays() {
  lastSpotsSig = null;
  const m = state.meta.region;
  const before = firstSymbolId();
  addNoFlyHatchPattern();
  if (!SANDBOXED && !liteActive && !map.getSource('terrain-dem')) {
    map.addSource('terrain-dem', {
      type: 'raster-dem',
      tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 12,
    });
  }
  if (!SANDBOXED) {
    if (!map.getSource('sat')) map.addSource('sat', SATELLITE);
    map.addLayer({ id: 'sat', type: 'raster', source: 'sat', layout: { visibility: state.base === 'satellite' ? 'visible' : 'none' } }, before);
  }
  // Rounded lime-square heatmap tiles decoded from the region's heat raster.
  map.addSource('heat', {
    type: 'raster',
    tiles: heatTiles(),
    tileSize: 256,
    minzoom: 8,
    maxzoom: 16,
    bounds: heatBounds(m.heat_corners),
  });
  map.addLayer({
    id: 'heat',
    type: 'raster',
    source: 'heat',
    maxzoom: HEAT_MAX_ZOOM,
    layout: { visibility: $('#lyr-heat')?.checked ? 'visible' : 'none' },
    paint: { 'raster-opacity': HEAT_OPACITY, 'raster-fade-duration': 0 },
  }, before);
  legalLoaded = legalWanted();
  // smooth outlined + hatched zones drawn per tile from legal_<profile>.png (legalfx.js), not the raw 20 m grid
  map.addSource('legal', {
    type: 'raster', tileSize: 256, minzoom: 8, maxzoom: 17, bounds: heatBounds(m.legal_corners),
    tiles: [legalTiles(legalLoaded ? state.profile : null)],
  });
  map.addLayer({ id: 'legal', type: 'raster', source: 'legal', minzoom: 11.5, paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 11.5, 0, 12.5, 1], 'raster-fade-duration': 0 } }, before);
  placeHeat();
  map.addSource('zones', { type: 'geojson', data: `${BASE}/zones.geojson` });
  map.addLayer({
    id: 'zones-fill', type: 'fill', source: 'zones',
    paint: map.hasImage('nofly-hatch')
      ? { 'fill-pattern': 'nofly-hatch', 'fill-opacity': 0.35 }
      : { 'fill-color': ['match', ['get', 'kind'], 'Danger area', '#9a5b00', '#c21f4e'], 'fill-opacity': 0.08 },
  });
  map.addLayer({
    id: 'zones-line', type: 'line', source: 'zones',
    paint: { 'line-color': ['match', ['get', 'kind'], 'Danger area', '#9a5b00', '#c21f4e'], 'line-width': 2 },
  });
  // Every building raised to its LiDAR height, from street level up (spotfinder/buildings3d.py).
  if (has3D()) {
    map.addSource('b3d', {
      type: 'vector', tiles: [`${abs(`${BASE}/buildings/`)}{z}/{x}/{y}.pbf`], minzoom: B3D_ZOOM, maxzoom: B3D_ZOOM,
      bounds: regionBounds(), attribution: 'Buildings © Overture Maps, heights © Environment Agency',
    });
    map.addLayer({
      id: 'b3d', type: 'fill-extrusion', source: 'b3d', 'source-layer': 'b', minzoom: B3D_FROM,
      layout: { visibility: state.b3d ? 'visible' : 'none' },
      paint: {
        'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'h'], 0], 3, '#ece3d2', 12, '#e3d6bf', 30, '#d2c2a8'],
        // grow out of the ground as you zoom in, rather than popping up
        'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], B3D_FROM, 0, B3D_FROM + 0.6, ['coalesce', ['get', 'h'], 0]],
        'fill-extrusion-base': 0,
        'fill-extrusion-opacity': 0.88,
      },
    }, before);
  }
  // Mapped bandos: a solid dot where LiDAR still sees something standing, a ring where little is left.
  if (hasBandos()) {
    map.addSource('bandos', { type: 'geojson', data: bandosData || { type: 'FeatureCollection', features: [] } });
    map.addLayer({
      id: 'bandos-site', type: 'circle', source: 'bandos', minzoom: 10.5, filter: ['!=', ['get', 's'], 1],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 2.5, 15, 5], 'circle-opacity': 0,
        'circle-stroke-color': BANDO_COLOUR, 'circle-stroke-width': 1.5, 'circle-stroke-opacity': 0.8,
      },
    });
    map.addLayer({
      id: 'bandos-dots', type: 'circle', source: 'bandos', filter: ['==', ['get', 's'], 1],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 2.5, 12, 4.5, 15, 7], 'circle-color': BANDO_COLOUR,
        'circle-stroke-color': '#ffffff', 'circle-stroke-width': 1.2,
      },
    });
    for (const id of ['bandos-site', 'bandos-dots']) pointerOn(id);
  }
  map.addSource('sel', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addLayer({ id: 'sel-area', type: 'fill', source: 'sel', filter: ['==', ['get', 'k'], 'area'], paint: { 'fill-color': '#c6f432', 'fill-opacity': 0.12 } });
  map.addLayer({ id: 'sel-halo', type: 'line', source: 'sel', filter: ['==', ['get', 'k'], 'area'], paint: { 'line-color': '#ffffff', 'line-width': 3.5, 'line-opacity': 0.85 } });
  map.addLayer({ id: 'sel-line', type: 'line', source: 'sel', filter: ['==', ['get', 'k'], 'area'], paint: { 'line-color': '#241f1a', 'line-width': 2, 'line-dasharray': [2, 6] } });
  map.addLayer({
    id: 'sel-path', type: 'line', source: 'sel', filter: ['==', ['get', 'k'], 'path'], minzoom: 12.5,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#241f1a', 'line-width': ['interpolate', ['linear'], ['zoom'], 13, 2, 17, 4], 'line-dasharray': [6, 5], 'line-opacity': 0.9 },
  });
  map.addLayer({
    id: 'sel-pts', type: 'circle', source: 'sel', filter: ['==', ['geometry-type'], 'Point'], minzoom: 12.5,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, ['match', ['get', 'k'], 'takeoff', 5.5, 'move', 4, 2.5], 17, ['match', ['get', 'k'], 'takeoff', 9, 'move', 8, 5.5]],
      'circle-color': ['match', ['get', 'k'], 'gap', '#ff8ac4', 'lone', '#9a5b00', 'takeoff', '#c6f432',
        'move', ['match', ['get', 'kind'], 'gap', '#ff8ac4', 'orbit', '#c6f432', 'dive', '#6d3fc0', 'arch', '#9a5b00', '#0b6e99'], '#ffffff'],
      'circle-stroke-color': '#241f1a',
      'circle-stroke-width': ['match', ['get', 'k'], 'takeoff', 2.5, 1.5],
    },
  });
  // The other regions' spots sit under this region's, a little smaller (national.js).
  if (national && !map.getSource('others')) {
    map.addSource('others', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({
      id: 'others-dots', type: 'circle', source: 'others',
      paint: {
        // big enough at country scale to read as "lots here / nothing there"; the best spots a bit bigger
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, ['case', ['>=', ['get', 'score'], 85], 2.8, 1.9], 8, ['case', ['>=', ['get', 'score'], 85], 3.4, 2.4], 12, 3.5, 15, 6],
        'circle-color': ['interpolate', ['linear'], ['get', 'score'], 65, '#eef6c4', 80, '#dcf27f', 95, '#c6f432'],
        // zoomed right out the country-wide heat squares tell the story; the dots fade in from zoom 7 to 8
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], 7, 0, 8, 0.85, 12, 0.92],
        'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 7, 0, 8, 1],
        'circle-stroke-color': '#241f1a', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 6, 0.6, 12, 1.2],
      },
    });
    pointerOn('others-dots');
    hoverTip('others-dots', (p) => (map.getZoom() >= 7.4 ? `<b>${esc(p.title)}</b> · ${p.score}` : null));
    updateOthers();
  }
  addNationalHeat();
  // Every other region's bandos, so they show across the country, not only once you're in a region.
  // The biggest still-standing ones are drawn larger, so the zoomed-out map says where the good ones are.
  if (national && !map.getSource('others-bandos')) {
    map.addSource('others-bandos', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({
      id: 'others-bandos-dots', type: 'circle', source: 'others-bandos', layout: { visibility: 'none', 'circle-sort-key': ['-', 0, ['get', 'rank']] },
      filter: ['==', ['get', 's'], 1],  // the ones LiDAR still sees standing; the rest show once you're in their region
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'],
          5, ['case', ['<', ['get', 'rank'], 150], 3.2, 1.8], 9, ['case', ['<', ['get', 'rank'], 150], 4.5, 3], 12, 4.5, 15, 7],
        'circle-color': BANDO_COLOUR, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 5, 0.8, 12, 1.2],
      },
    });
    pointerOn('others-bandos-dots');
    hoverTip('others-bandos-dots', (p) => `<b>${esc(p.n || p.k)}</b><br>${p.n ? `${esc(p.k)} · ` : ''}${BANDO_STATE[p.s]?.(p.h) || ''}`);
  }
  map.addSource('spots', { type: 'geojson', data: { type: 'FeatureCollection', features: state.visible || [] } });
  map.addLayer({
    id: 'spots-dots', type: 'circle', source: 'spots',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 2.5, 12, 4.2, 15, 6.5],
      'circle-color': ['interpolate', ['linear'], ['get', 'score'], 65, '#eef6c4', 80, '#dcf27f', 95, '#c6f432'],
      'circle-opacity': ['interpolate', ['linear'], ['zoom'], 8, 0.82, 12, 1],
      'circle-stroke-color': '#241f1a', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 1, 12, 1.4],
    },
  });
  pointerOn('spots-dots');
  hoverTip('spots-dots', (p) => `<b>${esc(p.title)}</b> · ${p.score}`);
  for (const id of ['bandos-site', 'bandos-dots']) {
    hoverTip(id, (p) => `<b>${esc(p.n || p.k)}</b><br>${p.n ? `${esc(p.k)} · ` : ''}${BANDO_STATE[p.s](p.h)}${p.m ? ' · protected site' : ''}`);
  }
  applyLayerToggles();
  drawPins();
  drawSeeds();
  drawPlaces();
  if (state.selected) {
    const f = feature(state.selected);
    if (f) showSelection(f);
  } else if (state.bandoSel) showBandoSelection(state.bandoSel);
  if (!state.booted) {
    state.booted = true;
    if (params.get('b')) openSharedParam();
    else if (location.hash.length > 1) route();
  }
  // Start with the attribution folded away; the (i) button opens it.
  $('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
}

// Layer handlers outlive the layer (they're keyed by its id), so each is added once, however often
// the overlays are rebuilt for a new basemap or region.
const wired = new Set();
function pointerOn(id) {
  if (wired.has(`ptr:${id}`)) return;
  wired.add(`ptr:${id}`);
  map.on('mouseenter', id, () => { if (!state.checking) map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
}

// With a mouse, hovering a dot names it.
let hoverPop = null;
function hoverTip(layer, html) {
  if (TOUCH.matches || !map.getLayer(layer) || wired.has(`tip:${layer}`)) return;
  wired.add(`tip:${layer}`);
  let lastKey = null;
  map.on('mousemove', layer, (e) => {
    const f = e.features?.[0];
    if (!f || state.checking) return;
    const p = f.properties;
    const k = `${p.region || ''}:${p.id || p.i || ''}`;
    if (k === lastKey) return;
    lastKey = k;
    const body = html(p);
    if (body == null) { hoverPop?.remove(); return; }  // e.g. a dot faded out at this zoom
    hoverPop ||= new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 9, className: 'hover-tip', maxWidth: '260px' });
    hoverPop.setLngLat(f.geometry.coordinates).setHTML(body).addTo(map);
  });
  map.on('mouseleave', layer, () => {
    lastKey = null;
    hoverPop?.remove();
  });
}

function syncHiRasters() {
  if (!map || !state.meta?.region) return;
  if (!legalLoaded && legalWanted() && map.getSource('legal')) {
    legalLoaded = true;
    const key = state.profile;
    const put = () => { if (legalLoaded && map.getSource('legal')) map.getSource('legal').setTiles([legalTiles(key)]); };
    // on a slow link the spot's 3D view goes first; the hatching follows
    if (slowNet()) whenForegroundIdle().then(put); else put();
  }
}

// Never add/remove terrain inside a MapLibre event or while the camera moves. MapLibre 4.7.1 fires
// zoomend/pitchend from inside its gesture handler and then, in the same call, finishes the terrain
// gesture with transform.recalculateZoom(map.terrain). If a zoomend handler removed the terrain, that is
// recalculateZoom(null) -> "Cannot read properties of null (reading 'getElevationForLngLatZoom')"
// (the "[map frame]" reports; before mapguard.js it froze the map). So wait for the stack to unwind
// and the map to be still, then apply.
let terrainSyncQueued = false;
let terrainWaitMove = false;
function syncTerrain() {
  if (terrainSyncQueued || !map) return;
  terrainSyncQueued = true;
  setTimeout(() => {
    terrainSyncQueued = false;
    if (!map) return;
    if (!map.isMoving()) { applyTerrain(); return; }
    if (terrainWaitMove) return;
    terrainWaitMove = true;
    map.once('moveend', () => { terrainWaitMove = false; setTimeout(syncTerrain, 0); });
  }, 0);
}

function applyTerrain() {
  if (!map || SANDBOXED || liteActive || !map.getSource('terrain-dem')) return;
  const want = !!(state.terrain && map.getZoom() >= 13 && map.getPitch() >= 8);
  if (want === terrainActive) return;
  terrainActive = want;
  try {
    map.setTerrain(want ? { source: 'terrain-dem', exaggeration: 1.3 } : null);
  } catch { /* ignore */ }
}

function applyLayerToggles() {
  const vis = (id, on) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  vis('heat', $('#lyr-heat').checked);
  vis('heat-nat', $('#lyr-heat').checked);
  vis('legal', $('#lyr-legal').checked);
  vis('zones-fill', $('#lyr-zones').checked);
  vis('zones-line', $('#lyr-zones').checked);
  vis('spots-dots', $('#lyr-spots').checked);
  vis('others-dots', $('#lyr-spots').checked);
  vis('sat', state.base === 'satellite');
  syncHiRasters();
  if ($('#lyr-spots').checked) updateOthers();
  if (has3D()) {
    state.b3d = $('#lyr-3d').checked;
    vis('b3d', state.b3d);
    // the basemap's flat buildings hand over to the 3D ones, so they don't show through the walls
    for (const l of map.getStyle()?.layers || []) {
      if (l['source-layer'] === 'building' && l.source !== 'b3d') map.setLayerZoomRange(l.id, l.minzoom ?? 0, state.b3d ? B3D_FROM : 24);
    }
    savePrefs();
  }
  $('#lyr-3d-row').hidden = !has3D();
  const terrRow = $('#lyr-terrain-row');
  if (terrRow) terrRow.hidden = SANDBOXED || liteActive;
  if (!SANDBOXED && !liteActive && map.getSource('terrain-dem')) {
    state.terrain = $('#lyr-terrain') ? $('#lyr-terrain').checked : false;
    syncTerrain();
    savePrefs();
  }
  state.pins.forEach((p) => (p.getElement().style.display = $('#lyr-spots').checked ? '' : 'none'));
  $('#lyr-legal-row').hidden = !isA3();
  $('#lyr-bandos-row').hidden = !hasBandos() && !national;
  syncBandos();
  renderMapLegend();
}

function renderMapLegend() {
  const box = $('#map-legend');
  if (!box) return;
  const items = [];
  if ($('#lyr-heat')?.checked) {
    items.push(el('li', {},
      el('span', { class: 'sp-key' },
        el('span', { class: 'sp-key-heat' }, el('i', { class: 'h2' }), el('i', { class: 'h3' }))),
      el('span', {}, 'Better ground')));
  }
  if ($('#lyr-spots')?.checked) {
    items.push(el('li', {},
      el('span', { class: 'sp-key' }, el('span', { class: 'sp-key-pin' }, '1')),
      el('span', {}, 'Best spots')));
  }
  if ((hasBandos() || national) && (state.bandos || state.bandoList || state.more.bando != null)) {
    items.push(el('li', {},
      el('span', { class: 'sp-key', html: legalShapeSvg('bando', 12) }),
      el('span', {}, 'Bando')));
  }
  if (isA3() && $('#lyr-legal')?.checked) {
    items.push(el('li', {},
      el('span', { class: 'sp-key' }, el('span', { class: 'sp-key-notclear' })),
      el('span', {}, 'Not A3-clear')));
  }
  if ($('#lyr-zones')?.checked) {
    items.push(el('li', {},
      el('span', { class: 'sp-key' }, el('span', { class: 'sp-key-zone' })),
      el('span', {}, 'Flight restriction zone')));
  }
  if (!items.length) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.hidden = false;
  box.replaceChildren(
    el('div', { class: 'sp-legend-title' }, 'Map key'),
    el('ul', {}, ...items));
}

async function setProfile(key) {
  if (!map) await mapReady;  // first screen (onboarding) can be used before the map engine has loaded
  if (key === state.profile || !state.meta?.profiles?.[key]) return;
  if (!state.spots[key]) {
    const ok = await ensureProfile(key);
    if (!ok) return;
  }
  state.profile = key;
  state.like = null;
  for (const m of MORE) if (state.more[m.key] != null && !m.opts().includes(state.more[m.key])) delete state.more[m.key];
  savePrefs();
  loadDetails(key);
  showList();
  map.getSource('heat')?.setTiles(heatTiles());
  refreshNationalHeat();
  if (map.getSource('legal')) {
    if (legalLoaded && isA3(key) && $('#lyr-legal')?.checked) {
      map.getSource('legal').setTiles([legalTiles(key)]);
    } else {
      legalLoaded = false;
      map.getSource('legal').setTiles([legalTiles(null)]);
    }
  }
  applyLayerToggles();
  syncControls();
  renderList();
  renderNow();
  drawSeeds();
  updateOthers();
  server?.profileChanged();
}

function savePrefs() {
  save(PREFS_KEY, { profile: state.profile, sort: state.sort === 'near' ? 'score' : state.sort, base: state.base, a3only: state.a3only, bandos: state.bandos, b3d: state.b3d, terrain: state.terrain, prefsV: 2 });
}

// ---------------------------------------------------------------- list

function orderedSpots() {
  const feats = [...state.spots[state.profile].features];
  let note = '';
  let key = (f) => f.properties.rank;
  let desc = false;
  let label = 'Best spots';
  if (state.like) {
    const target = feats.find((f) => f.properties.id === state.like);
    if (target) {
      const sim = likeThis(feats, target);
      key = (f) => sim(f);
      desc = true;
      label = 'Most like it';
      note = `Spots most like “${esc(target.properties.title)}”. <button class="linklike" data-clear-like>Back to best</button>`;
    }
  } else if (state.sort === 'taste') {
    const model = learnTaste(feats, ratings, state.profile);
    label = 'By your taste';
    if (model.ready) {
      key = (f) => model.predict(f) * 0.7 + (f.properties.score / 100) * 0.3;
      desc = true;
      const top = Object.entries(model.weights).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => k);
      note = `Learned from your ${model.pos} 👍 and ${model.neg} 👎. You seem to like: ${top.map(nice).join(', ').toLowerCase()}. `
        + (SANDBOXED
          ? 'To teach the whole-region ranking, copy your ratings (bottom of the list) and paste them back to Claude.'
          : server ? 'To re-rank the whole region with them, use “Re-rank with my ratings” above the list.'
            : 'To teach the whole-region ranking, download your ratings (bottom of the list) into config/ratings/ and re-run the scorer.');
    } else {
      note = `Rate a few spots 👍 / 👎 (at least 2 good, 1 not) and this list sorts itself by your taste. So far: ${model.pos} 👍, ${model.neg} 👎.`;
    }
  } else if (state.sort === 'near') {
    label = 'Closest first';
    if (state.me) {
      key = (f) => haversine(state.me, f.geometry.coordinates);
    } else {
      note = 'Finding you… (allow location access)';
      if (!state.locating && navigator.geolocation) {
        state.locating = true;
        navigator.geolocation.getCurrentPosition((pos) => {
          state.locating = false;
          state.me = [pos.coords.longitude, pos.coords.latitude]; state.where = null;
          renderList();
        }, () => {
          state.locating = false;
          state.sort = 'score';
          syncControls();
          renderList();
        });
      }
    }
  }
  const q = state.query.trim().toLowerCase();
  const hayMatches = (f) => {
    const p = f.properties;
    if (f._baseHay.includes(q)) return true;
    const note = ratings.note(p.id);
    if (note && note.toLowerCase().includes(q)) return true;
    const rev = ratings.review(state.profile, p.id)?.text;
    return !!(rev && rev.toLowerCase().includes(q));
  };
  let list = q ? feats.filter(hayMatches) : feats;
  if (state.a3only && isA3()) list = list.filter((f) => f.properties.a3 >= 50);
  if (state.kind && !kindsFor(state.profile).some(([k]) => k === state.kind)) state.kind = null;
  if (state.kind) list = list.filter((f) => hasKind(f, state.kind));
  if (state.saved && !feats.some(liked)) state.saved = false;
  if (state.saved) list = list.filter(liked);
  if (state.starred && !feats.some(starred) && !ratings.placeList().length) state.starred = false;
  if (state.starred) list = list.filter(starred);
  for (const m of MORE) {
    const v = state.more[m.key];
    if (v != null) list = list.filter((f) => f.properties.stats && m.test(f.properties.stats, v, f.properties));
  }
  list.sort((a, b) => (desc ? key(b) - key(a) : key(a) - key(b)));
  // spots you've binned sink to the bottom
  list = [...list.filter((f) => ratings.get(state.profile, f.properties.id) >= 0), ...list.filter((f) => ratings.get(state.profile, f.properties.id) < 0)];
  return { list, note, label };
}

function subline(p) {
  const s = p.stats;
  if (!s) return '';
  if (!isA3()) return `${s.gaps_whoop} whoop gaps · ${s.bld_pct}% buildings`;
  return `${s.gaps} gaps · ${s.lone_trees} lone trees`;
}

function spotRow(f, i) {
  const p = f.properties;
  const r = ratings.get(state.profile, p.id);
  const a3 = isA3();
  const status = legalStatusOf(p, a3);
  const place = p.park && !p.title.includes(p.park) ? `in ${p.park}` : p.locality;
  const dist = state.me ? metres(haversine(state.me, f.geometry.coordinates)) : null;
  const ov = (p.gaps_list?.length || p.lone_list?.length || p.line?.moves?.length || p.takeoff)
    ? { gaps: p.gaps_list, lone: p.lone_list, moves: p.line?.moves, takeoff: p.takeoff }
    : null;
  const mine = ratings.review(state.profile, p.id);
  const crowd = reviewSummary(state.profile)?.[p.id];
  const playBtn = p.preview
    ? el('button', {
      type: 'button',
      class: 'spot-play3d',
      title: 'Launch 3D flythrough',
      html: `${svgMarkup('play')}<span>3D</span>`,
      onclick: (e) => {
        e.stopPropagation();
        select(p.id, true, true, { autoPlay: true });
      },
    })
    : null;
  const on = state.selected === p.id;
  const metaTxt = [place, dist, subline(p)].filter(Boolean).join(' · ');

  const isTop = p.rank != null ? p.rank === 1 : i === 0;
  return el('li', {
    class: `row-item${on ? ' on' : ''}${isTop ? ' is-top' : ''}${r < 0 ? ' rated-down' : ''}`,
    'data-id': p.id,
  },
  el('span', { class: 'sp-row-rank' }, String(i + 1)),
  thumbBox(p.preview, null, ov),
  el('div', { class: 'sp-row-main' },
    el('span', { class: 'sp-row-name' }, p.title,
      ...savedMarks(ratings.savedItem(state.profile, p.id)),
      r > 0 ? el('span', { class: 'rated-up', title: 'You rated it good' }, '▲') : null,
      ratings.note(p.id) ? svgIcon('note', 'has-note') : null),
    el('span', { class: 'sp-row-meta' },
      el('span', { html: legalShapeSvg(status, 12) }),
      el('span', { class: 'sp-row-meta-txt' }, metaTxt)),
    mine || crowd ? el('div', { class: 'spot-stars' },
      mine ? el('span', { title: 'Your rating' }, el('span', { class: 'stars' }, starsText(mine.stars)), ' you') : null,
      crowd ? el('span', { title: `${crowd[1]} pilot${crowd[1] > 1 ? 's' : ''} rated it` }, el('span', { class: 'stars crowd' }, '★'), ` ${crowd[0]} (${crowd[1]})`) : null) : null),
  el('div', { class: 'row-side' },
    el('span', { class: 'sp-row-score' }, p.score),
    playBtn));
}

// The spot's tactical radar thumbnail.
function thumbBox(preview, tag, overlay = null) {
  let img = null;
  if (preview) {
    img = el('img', { alt: '', 'data-thumb': `${BASE}/${preview.file}`, decoding: 'async' });
    if (overlay) img._overlay = overlay;
  }
  return el('span', { class: `thumb${preview ? '' : ' none'}` }, img, tag);
}

function renderFilters() {
  const box = $('#filters');
  const x = box.scrollLeft;
  const tickSvg = '<svg class="sp-chip-tick" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5 L5 9 L9.5 3.5"/></svg>';
  const chip = (key, on, title, label, n) => el('button', { class: 'fchip', 'data-filter': key, 'aria-pressed': String(on), title },
    on ? el('span', { html: tickSvg }) : null,
    label, n != null ? el('span', { class: 'n sp-chip-count' }, n) : null);
  const saved = state.spots[state.profile].features.filter(liked).length;
  const nStarred = state.spots[state.profile].features.filter(starred).length + ratings.placeList().length;
  // shut, the chip says which filters are on; open, the panel does
  const on = moreOn();
  const more = chip('more', on.length > 0, 'Filter by bandos nearby, gaps, lone trees, height, water, parking, people about',
    [el('span', { class: 'ico', html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h11v2H3zm14 0h4v2h-4zm-3-2h2v6h-2zM3 16h5v2H3zm9 0h9v2h-9zm-3-2h2v6H9z"/></svg>' }),
      on.length && !state.moreOpen ? on.map((m) => m.chip(state.more[m.key])).join(' · ') : 'Filters'],
    on.length && state.moreOpen ? on.length : null);
  more.setAttribute('aria-expanded', String(state.moreOpen));
  more.classList.add('more');
  box.replaceChildren(...[
    more,
    isA3() ? chip('a3', state.a3only, 'Only spots that are mostly 150 m clear of houses and parks', 'A3 clear') : null,
    nStarred ? chip('starred', state.starred, 'Only your saved spots and places (all of them are on the Saved page)', 'Saved', nStarred) : null,
    saved ? chip('saved', state.saved, 'Spots you rated Good', 'Good spots', saved) : null,
    ...kindsFor(state.profile).map(([k, n]) => chip(`kind:${k}`, state.kind === k, `Spots with ${KINDS[k].toLowerCase()}`, KINDS[k], n)),
  ].filter(Boolean));
  box.hidden = !box.children.length;
  box.scrollLeft = x;
  renderMore();
}

// On a phone the panel needs the whole sheet; closing it puts the sheet back so the map shows the result.
let sheetBeforeMore = null;
function toggleMore(open) {
  state.moreOpen = open;
  if (PHONE.matches && open && state.sheet !== 'full') {
    sheetBeforeMore = state.sheet;
    setSheet('full');
  } else if (!open && sheetBeforeMore) {
    if (PHONE.matches && state.sheet === 'full') setSheet(sheetBeforeMore);  // unless moved by hand since
    sheetBeforeMore = null;
  }
  renderFilters();
}

function renderMore() {
  const box = $('#more-filters');
  box.hidden = !state.moreOpen;
  if (!state.moreOpen) return;
  const row = (m) => {
    const opts = m.opts();
    const cur = state.more[m.key];
    return el('div', { class: 'mf-row', title: m.title },
      el('span', { class: 'mf-label' }, m.label),
      el('div', { class: 'seg small' },
        el('button', { 'data-more': m.key, 'data-v': '', class: cur == null ? 'on' : '', 'aria-pressed': String(cur == null) }, 'Any'),
        ...opts.map((v) => el('button', { 'data-more': m.key, 'data-v': String(v), class: cur === v ? 'on' : '', 'aria-pressed': String(cur === v) }, m.fmt(v)))));
  };
  box.replaceChildren(...MORE.map(row),
    el('div', { class: 'mf-foot' },
      moreActive() ? el('button', { class: 'linklike', 'data-more-clear': '' }, 'Clear these') : el('span'),
      el('button', { class: 'linklike', 'data-more-done': '' }, 'Done')));
}

const LIST_BATCH = 30;
const listState = { list: [], rendered: 0, sentinel: null, observer: null };
const pinById = new Map();
let prevSelectedPinEl = null;
let prevHoverPinEl = null;

function ensureRenderedIndex(targetCount) {
  const ul = $('#spot-list');
  const nextEnd = Math.min(targetCount, listState.list.length);
  if (nextEnd <= listState.rendered) return;
  const frag = document.createDocumentFragment();
  for (let i = listState.rendered; i < nextEnd; i++) {
    frag.append(spotRow(listState.list[i], i));
  }
  listState.rendered = nextEnd;
  if (listState.sentinel && listState.sentinel.parentNode === ul) {
    ul.insertBefore(frag, listState.sentinel);
    if (listState.rendered >= listState.list.length) {
      listState.observer?.disconnect();
      listState.sentinel.remove();
      listState.sentinel = null;
    }
  } else {
    ul.append(frag);
  }
  watchThumbs(ul, $('#list-scroll'), false);
}

// Upgrade already-rendered rows when background spot_details_<profile>.json lands
function upgradeRenderedRows() {
  const ul = $('#spot-list');
  if (!ul) return;
  let needsThumbWatch = false;
  ul.querySelectorAll('.row-item[data-id]').forEach((li) => {
    const f = feature(li.dataset.id);
    if (!f) return;
    const p = f.properties;
    const img = li.querySelector('img[data-thumb]');
    if (img && !img._overlay && (p.gaps_list?.length || p.lone_list?.length || p.line?.moves?.length || p.takeoff)) {
      img._overlay = { gaps: p.gaps_list, lone: p.lone_list, moves: p.line?.moves, takeoff: p.takeoff };
      img.classList.remove('ready');
      needsThumbWatch = true;
    }
  });
  if (needsThumbWatch) watchThumbs(ul, $('#list-scroll'), false);
}

function renderList() {
  syncControls();
  if (state.bandoList && hasBandos()) return renderBandoList();
  const { list, note, label } = orderedSpots();
  renderFilters();
  const noteBox = $('#taste-note');
  noteBox.hidden = !note;
  noteBox.innerHTML = note;
  if (!note && state.where?.region === REGION && state.sort === 'near') whereNote(noteBox);
  noteBox.querySelector('[data-clear-like]')?.addEventListener('click', () => {
    state.like = null;
    syncControls();
    renderList();
  });
  renderSeeds(label);
  renderRegionHits();
  renderBandoHits();

  const ul = $('#spot-list');
  listState.observer?.disconnect();
  listState.list = list;
  listState.rendered = 0;
  listState.sentinel = null;
  ul.replaceChildren();
  const initialCount = Math.min(LIST_BATCH, list.length);
  const frag = document.createDocumentFragment();
  const mineBuilt = state.query || state.like ? [] : builtHere();
  if (mineBuilt.length) {
    frag.append(el('li', { class: 'built-head', 'aria-hidden': 'true' }, 'Built by you'), ...mineBuilt.map(builtRow),
      el('li', { class: 'built-sep', 'aria-hidden': 'true' }));
  }
  for (let i = 0; i < initialCount; i++) frag.append(spotRow(list[i], i));
  listState.rendered = initialCount;
  if (initialCount < list.length) {
    const sentinel = el('li', { class: 'list-sentinel', 'aria-hidden': 'true' });
    frag.append(sentinel);
    listState.sentinel = sentinel;
    listState.observer ||= new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) ensureRenderedIndex(listState.rendered + LIST_BATCH);
    }, { root: $('#list-scroll'), rootMargin: '350px 0px' });
    listState.observer.observe(sentinel);
  }
  ul.append(frag);

  const empty = $('#list-empty');
  empty.hidden = list.length > 0;
  if (!list.length) {
    empty.replaceChildren(state.query ? `No spots match “${state.query}”.`
      : state.starred && !moreActive() && !state.kind ? 'Nothing here yet. Go find a field.' : 'No spots match these filters.',
      el('button', { class: 'linklike', onclick: clearFilters }, 'Clear filters'));
  }
  const total = state.spots[state.profile].features.length;
  $('#list-count').textContent = list.length === total ? `${total} spots` : `${list.length} of ${total}`;
  if (!state.deckOpen) {
    const dl = $('#btn-deck .lbl');
    if (dl) dl.textContent = `List (${list.length})`;
  }
  renderFoot();
  state.order = list;
  state.visible = list;
  const sig = `${REGION}|${state.profile}|${list.length}|${list[0]?.properties.id || ''}|${list[list.length - 1]?.properties.id || ''}|${state.a3only}|${state.kind || ''}|${state.saved}|${state.starred}|${state.query}|${JSON.stringify(state.more)}`;
  if (sig !== lastSpotsSig) {
    lastSpotsSig = sig;
    map?.getSource('spots')?.setData({ type: 'FeatureCollection', features: list });
  }
  syncBandos();
  drawPins();
  watchThumbs($('#list-scroll'), $('#list-scroll'), true);
}

function clearFilters() {
  state.query = '';
  state.a3only = false;
  state.kind = null;
  state.bandoList = false;
  state.saved = false;
  state.starred = false;
  state.more = {};
  $('#search').value = '';
  $('#search-clear').hidden = true;
  savePrefs();
  syncControls();
  renderList();
}

function renderFoot() {
  $('#list-foot').replaceChildren(...[
    SANDBOXED ? null : el('a', { href: './spots/' }, 'All 123 England regions'),
    SANDBOXED ? null : el('a', { href: './welcome/' }, 'Product tour'),
    hasServer() ? el('button', { class: 'linklike', onclick: openFeedbackModal }, 'Feedback') : null,
    SANDBOXED ? null : el('a', { href: `${BASE}/spots_${state.profile}.gpx`, download: `fpv-spots-${REGION}-${state.profile}.gpx` }, 'Spots as GPX'),
    el('button', { class: 'linklike', onclick: exportRatings }, SANDBOXED ? 'Copy my ratings and notes' : 'Download my ratings and notes'),
    el('button', { class: 'linklike', onclick: () => navigate('#/about') }, 'How it works'),
    SANDBOXED ? null : el('a', { href: './privacy/' }, 'Privacy'),
    SANDBOXED ? null : el('a', { href: './terms/' }, 'Terms'),
  ].filter(Boolean));
}

function drawPins() {
  if (!map || !map.getSource?.('spots')) return;
  state.pins.forEach((m) => m.remove());
  state.pins = [];
  pinById.clear();
  prevSelectedPinEl = null;
  prevHoverPinEl = null;
  const show = $('#lyr-spots').checked;
  const a3 = isA3();
  (state.order || []).slice(0, 20).forEach((f, i) => {
    const p = f.properties;
    const on = state.selected === p.id;
    const status = legalStatusOf(p, a3);
    const statusLabel = LEGAL_LABEL[status] || '';
    const btn = el('button', {
      type: 'button',
      class: 'sp-pin',
      title: p.title,
      'aria-label': `Spot ${i + 1}, ${p.title}, ${statusLabel}`,
      'aria-pressed': String(on),
    },
    el('span', { class: 'sp-pin-disc' },
      el('span', {}, String(i + 1)),
      el('span', { class: 'sp-pin-legal', html: legalShapeSvg(status, 10) }),
      pinMark(ratings.savedItem(state.profile, p.id))),
    el('span', { class: 'sp-pin-label' }, p.title));
    const wrap = el('div', { class: `mk${on ? ' on' : ''}`, 'data-id': p.id }, btn);
    if (on) prevSelectedPinEl = wrap;
    wrap.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.checking) return;
      select(p.id, false);
    });
    if (!show) wrap.style.display = 'none';
    pinById.set(p.id, wrap);
    state.pins.push(new maplibregl.Marker({ element: wrap, anchor: 'center' }).setLngLat(f.geometry.coordinates).addTo(map));
  });
  // your built spots: their own pin, no rank number
  builtHere().forEach((f) => {
    const p = f.properties;
    const on = state.selected === p.id;
    const btn = el('button', {
      type: 'button', class: 'sp-pin sp-pin-built', title: `${p.title} (built by you)`,
      'aria-label': `Your built spot, ${p.title}, score ${p.score}`, 'aria-pressed': String(on),
    },
    el('span', { class: 'sp-pin-disc' }, el('span', { class: 'sp-pin-yours', html: svgMarkup('spark') }), pinMark(ratings.savedItem(state.profile, p.id))),
    el('span', { class: 'sp-pin-label' }, p.title));
    const wrap = el('div', { class: `mk mk-built${on ? ' on' : ''}`, 'data-id': p.id }, btn);
    if (on) prevSelectedPinEl = wrap;
    wrap.addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.checking) return;
      select(p.id, false);
    });
    if (!show) wrap.style.display = 'none';
    pinById.set(p.id, wrap);
    state.pins.push(new maplibregl.Marker({ element: wrap, anchor: 'center' }).setLngLat(f.geometry.coordinates).addTo(map));
  });
}

function builtRow(f) {
  const p = f.properties;
  return el('li', { class: `row-item built-row${state.selected === p.id ? ' on' : ''}`, 'data-id': p.id },
    el('span', { class: 'sp-row-rank sp-row-built', title: 'Built by you', html: svgMarkup('spark') }),
    el('span', { class: 'thumb none built-thumb', 'aria-hidden': 'true' }),
    el('div', { class: 'sp-row-main' },
      el('span', { class: 'sp-row-name' }, p.title, ...savedMarks(ratings.savedItem(state.profile, p.id))),
      el('span', { class: 'sp-row-meta' }, el('span', { class: 'sp-row-meta-txt' }, ['Built by you', p.locality].filter(Boolean).join(' \u00b7 ')))),
    el('div', { class: 'row-side' }, el('span', { class: 'sp-row-score' }, p.score)));
}

function feature(id) {
  return activeEntry?.byId?.[state.profile]?.get(id) || builtSpots.get(`${state.profile}/${id}`) || null;
}

// ---------------------------------------------------------------- built spots (Build a spot, Pro preview)

// "<drone>/<id>" -> Feature for spots you built (id b<n>) or opened from someone's share link (s<token>)
const builtSpots = new Map();
let serverUp;
const serverReady = new Promise((r) => { serverUp = r; });
const isBuiltId = (id) => /^(b\d+|s[\w-]+)$/.test(id || '');

// your ready builds in this region for this drone: pins on the map and rows at the top of the list
function builtHere() {
  const out = [];
  for (const [k, f] of builtSpots) {
    if (k.startsWith(`${state.profile}/b`) && f.properties.build?.region === REGION) out.push(f);
  }
  return out.sort((a, b) => (b.properties.build?.created || 0) - (a.properties.build?.created || 0));
}

let myBuildsLoad = null;
function loadMyBuilds(fresh = false) {
  if (!hasFeature('builds') || (canAccount() && !signedInAs())) return Promise.resolve();
  if (myBuildsLoad && !fresh) return myBuildsLoad;
  myBuildsLoad = import('./builds.js').then(async ({ builds }) => {
    const info = await builds.list({ fresh });
    if (!info) return;
    const ready = (info.builds || []).filter((b) => b.status === 'ready' && b.spots);
    for (const k of [...builtSpots.keys()]) {
      const id = k.slice(k.indexOf('/') + 1);
      if (/^b\d+$/.test(id) && !ready.some((b) => b.id === id)) builtSpots.delete(k);
    }
    await Promise.all(ready.map((b) => addBuilt(b)));
    renderList();
  }).catch((e) => reportError(e, 'my builds'));
  return myBuildsLoad;
}
window.addEventListener('fpvspots:builds-changed', () => { if (state.meta) loadMyBuilds(true); });

// a built spot's link (#<drone>.b<id>, or s<token> for one shared with you) opened cold
async function loadBuiltById(drone, id) {
  await serverReady;
  if (!hasFeature('builds')) return null;
  const { builds } = await import('./builds.js');
  const b = id.startsWith('s') ? await builds.shared(id.slice(1)) : await builds.get(id);
  if (b?.status !== 'ready') return null;
  await addBuilt(b, drone);
  return builtSpots.get(`${drone}/${id}`) || null;
}

function buildCtx() {
  return {
    map, maplibregl,
    drone: () => state.profile,
    mapBottom: () => (PHONE.matches ? $('#panel')?.getBoundingClientRect().top ?? innerHeight : innerHeight),
    needsAccount: () => canAccount() && !signedInAs(),
    openAccount: () => openAccount(),
    toast: (t) => toast(t),
    openSpot: (ex) => openListed(ex.drone, ex.id),
    openBuilt: (b, opts) => openBuilt(b, opts),
  };
}

async function openListed(drone, id) {
  if (!state.meta?.profiles?.[drone]) return;
  await ensureProfile(drone);
  if (drone !== state.profile) await setProfile(drone);
  if (feature(id)) select(id, true);
}

// Put a build's spots (one per drone) where feature() finds them; resolves to the one for `drone` (or the
// first there is).
async function addBuilt(b, drone = state.profile) {
  const { builtFeature } = await import('./builds.js');
  const drones = Object.keys(b?.spots || {}).filter((d) => state.meta.profiles?.[d]);
  if (!drones.length) return null;
  for (const d of drones) {
    const f = builtFeature(b, d);
    if (f) builtSpots.set(`${d}/${f.properties.id}`, f);
  }
  const d = drones.includes(drone) ? drone : drones[0];
  return { drone: d, f: builtSpots.get(`${d}/${b.shared ? `s${b.share}` : b.id}`) };
}

// /?b=<token> (where /s/b/<token> sends people): someone's built spot, shared with you. It opens on the
// drone it scores best for, unless the link names one; ?b= is then dropped, the spot's own hash keeps it.
async function openSharedParam() {
  const token = params.get('b');
  await Promise.race([serverReady, new Promise((r) => setTimeout(r, 8000))]);
  const { builds, bestDrone } = await import('./builds.js');
  const b = /^[\w-]{1,64}$/.test(token) && hasFeature('builds') ? await builds.shared(token).catch(() => null) : null;
  if (b?.region && b.region !== REGION && state.meta?.regions?.some?.((r) => r.key === b.region)) {
    location.replace(`/?region=${encodeURIComponent(b.region)}&b=${encodeURIComponent(token)}`);
    return;
  }
  params.delete('b');
  try { history.replaceState(null, '', location.pathname + (params.size ? `?${params}` : '') + location.hash); } catch { /* embeds */ }
  if (!b) return sharedGone();
  const want = /^#(\w+)\./.exec(location.hash)?.[1];
  await openBuilt(b, { drone: want && b.spots?.[want] ? want : bestDrone(b), replace: true });
}

function sharedGone() {
  const note = $('#taste-note');
  note.hidden = false;
  note.textContent = 'This spot is no longer shared. The person who built it has stopped sharing it. Here are the best spots nearby.';
}

// "Build your own spot" on a spot someone shared with you
window.addEventListener('fpvspots:build-own', () => {
  if (canAccount() && !signedInAs()) return openAccount();
  goBack();
  toast('Tap anywhere on the map to build a spot there.');
});

async function openBuilt(b, opts = {}) {
  const got = await addBuilt(b, opts.drone || state.profile);
  if (!got?.f) return;
  closePage();
  await ensureProfile(got.drone);
  if (got.drone !== state.profile) await setProfile(got.drone);
  // a fresh build rises out of the ground and flies its line once
  select(got.f.properties.id, true, !opts.replace, opts.rise ? { rise: true, autoPlay: !!got.f.properties.line } : {});
}

// ---------------------------------------------------------------- seeds ("your spots")

function seedsFor(profile) {
  return (state.meta.seeds || []).filter((s) => s.profile === profile);
}

function seedSpot(s) {
  const a3 = isA3(s.profile);
  return {
    type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
    properties: {
      id: `seed-${s.name}`, title: s.name, locality: 'local favourite', score: s.score, rules: null, taste: null,
      components: s.components, drivers: s.note ? [s.note] : [],
      legal: {
        summary: a3
          ? (s.a3_frac >= 0.9 ? 'Clear of the A3 distances.' : 'Not A3-clear for an 800 g quad: it\'s within 150 m of a park or houses. Fine for a sub-250 g drone under A1.')
          : 'Open A1: fine for a sub-250 g drone outside restriction zones; never over crowds.',
        flags: s.flags, a3_clear_pct: Math.round(100 * (s.a3_frac ?? 0)),
      },
      preview: s.preview, gaps_list: [], lone_list: [],
    },
  };
}

function renderSeeds(label) {
  const box = $('#seeds-box');
  box.hidden = false;
  const seeds = seedsFor(state.profile);
  const showSeeds = seeds.length && !state.query && !state.like;
  // your own places sit at the top of the Saved view
  const places = state.starred && !state.query && !state.like ? ratings.placeList() : [];
  box.replaceChildren(...[
    places.length ? el('div', { class: 'section-label' }, 'Your places') : null,
    places.length ? el('ol', { class: 'seed-list' }, places.map((p) => {
      const li = el('li', { class: 'row-item seed-row', title: 'A place you saved off the map' },
        el('span', { class: 'thumb none' }, svgIcon('pin', 'star-ico')),
        el('div', { class: 'sp-row-main' }, el('span', { class: 'sp-row-name' }, p.name),
          el('span', { class: 'sp-row-meta' }, [p.note, state.me && p.ll ? metres(haversine(state.me, p.ll)) : null].filter(Boolean).join(' · ') || 'Your place')),
        el('div', { class: 'row-side' }));
      li.addEventListener('click', () => openPlace(p));
      return li;
    })) : null,
    showSeeds ? el('div', { class: 'section-label' }, 'Local favourites') : null,
    showSeeds ? el('ol', { class: 'seed-list' }, seeds.map((s) => {
      const f = seedSpot(s);
      const st = legalStatusOf(f.properties, isA3());
      const li = el('li', { class: 'row-item seed-row', title: 'A spot local pilots love: the ranking looks for places like it' },
        thumbBox(s.preview, el('i', { class: 'star' }, '★')),
        el('div', { class: 'sp-row-main' }, el('span', { class: 'sp-row-name' }, s.name),
          el('span', { class: 'sp-row-meta' },
            el('span', { html: legalShapeSvg(st, 12) }),
            el('span', { class: 'sp-row-meta-txt' }, 'Local favourite · the ranking learns from it'))),
        el('div', { class: 'row-side' },
          el('span', { class: 'sp-row-score' }, s.score ?? '–')));
      li.addEventListener('click', () => openSeed(s));
      return li;
    })) : null,
    el('div', { class: 'section-label' }, label),
  ].filter(Boolean));
}

// A marker with a name of its own: MapLibre calls every one "Map marker", and a plain div may not carry a label at all.
// 'img', not 'button': the same places are in the list, where the keyboard gets to them.
function namedMarker(label, inner, open, at, opts = {}) {
  const node = el('div', { class: 'mk', title: label }, inner);
  node.addEventListener('click', (e) => { e.stopPropagation(); if (!state.checking) open(); });
  const marker = new maplibregl.Marker({ element: node, ...opts }).setLngLat(at).addTo(map);
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', label);
  return marker;
}

function drawSeeds() {
  state.seedMarkers.forEach((m) => m.remove());
  state.seedMarkers = seedsFor(state.profile).map((s) => {
    return namedMarker(`Local favourite: ${s.name}`, el('div', { class: 'seed-pin' }), () => openSeed(s), [s.lon, s.lat]);
  });
}

function openSeed(s) {
  const f = seedSpot(s);
  closeCheck();
  state.bandoSel = null;
  state.selected = null;
  markSelected(null);
  map.getSource('sel')?.setData({ type: 'FeatureCollection', features: [] });
  showSpot(f, true);
  if (PHONE.matches) setSheet('half');
  flyToSpot(f, 16);
}

// ---------------------------------------------------------------- list <-> spot

function setDeck(open) {
  state.deckOpen = open;
  document.body.classList.toggle('deck-collapsed', !open);
  const b = $('#btn-deck');
  if (b) {
    b.setAttribute('aria-expanded', String(open));
    const lbl = b.querySelector('.lbl');
    if (lbl) lbl.textContent = open ? 'List' : `List (${state.order?.length || 0})`;
  }
  if (!PHONE.matches && map) {
    requestAnimationFrame(() => map.resize());
  }
}

function flyToday() {
  const feats = state.order?.length ? state.order : state.spots[state.profile]?.features || [];
  if (!feats.length) return;
  const a3 = isA3();
  const candidates = feats.filter((f) => (!a3 || (f.properties.a3 ?? 0) >= 50) && f.properties.preview);
  const pool = candidates.length ? candidates : feats.filter((f) => f.properties.preview);
  const pick = (pool.length ? pool : feats)[0];
  if (!pick) return;
  select(pick.properties.id, true, true, { autoPlay: !!pick.properties.preview });
}

function select(id, fromList, push = true, opts = {}) {
  const f = feature(id);
  if (!f) return;
  if (!PHONE.matches && !state.deckOpen) setDeck(true);
  const wasOpen = !$('#view-spot').hidden;
  closeCheck();  // one thing at a time: a new spot replaces whatever was open
  state.bandoSel = null;
  state.selected = id;
  if (!opts.sharedLine) forgetSharedLink();
  setHash(`${state.profile}.${id}`, push && !wasOpen);
  markSelected(id);
  showSelection(f);
  const key = state.profile;
  // Just this spot's extras (a few KB) rather than waiting on the whole region's file; the whole file
  // still comes in the background on a fast link (rows and "more like this" use it).
  const detailsReady = f.properties.built || detailsDone.has(key) ? null : loadSpotDetails(key, f);
  if (!detailsDone.has(key) && !slowNet()) loadDetails(key);
  showSpot(f, false, { ...opts, detailsReady });
  if (detailsReady) {
    detailsReady.then(() => {
      if (state.selected === id && state.profile === key) showSelection(f);
    });
  }
  if (PHONE.matches) setSheet('half');
  if (!map) {  // tapped before the map engine arrived (slow link): the sheet is open, the camera follows
    mapReady.then(() => { if (state.selected === id) { showSelection(f); flyToSpot(f, 15.5); } });
    return;
  }
  flyToSpot(f, fromList ? 15.5 : Math.max(map.getZoom(), 14.5));
}

// The simulator's Places tab, and links that open straight into it (?fly=1#freestyle5.440-264)
simHost.list = () => ({ features: state.spots?.[state.profile]?.features || [], base: BASE, now: state.selected,
  others: () => profiles().filter((k) => k !== state.profile && state.spots?.[k]).map((k) => [k, state.spots[k].features]) });
// The other drones' spots, for famous places this one has none near
simHost.more = async () => { for (const k of profiles()) if (k !== state.profile && !state.spots[k]) await ensureProfile(k); };
simHost.go = async (id, drone = null) => {
  if (drone && drone !== state.profile) { await setProfile(drone); if (state.profile !== drone) return false; state.selected = null; }
  const f = feature(id), was = $('.p3d-wrap')?._p3d, look = matchMedia('(pointer: coarse)').matches && !navigator.getGamepads?.()?.[0];       // touch only: nothing to steer with, but you can look around
  if (!f) return false;
  const cover = el('div', { class: 'sim-going', role: 'status' }, el('b', {}, f.properties.title || 'On the way'), el('span', {}, 'Building the place\u2026'));
  const mine = (simHost.jump = {}), file = f.properties.preview?.file, still = () => simHost.jump === mine && state.selected === id, t0 = performance.now();
  const rest = (ms) => new Promise((r) => setTimeout(r, ms));
  document.body.append(cover);
  try {
    if (state.selected !== id || !was) select(id, true);
    while (still() && performance.now() - t0 < 25000) {
      // full screen moves the view out of the page, so look everywhere, for this place's own
      const p = [...document.querySelectorAll('.p3d-wrap')].map((w) => w._p3d).find((x) => x && !x.disposed && file && x.srcUrl?.includes(file));
      if (look && p && !p.building && !p.worldUrl) return false;          // no country built there: the page is as far as it goes
      if (p && !p.building && p.flyBtn) {
        p.flyIt(look);
        await Promise.race([p.simLoading, rest(20000)]);
        if (!still()) p.sim?.close();
        return Boolean(p.sim);
      }
      await rest(100);
    }
  } catch (e) { console.warn('jump:', e); } finally { cover.remove(); }
  return false;
};

// find: an address or postcode typed in the simulator: [{ name, where, at: [lon, lat], bng, built }]
simHost.maps = () => (simHost.worlds ||= fetch(`${DATA}/worlds.json`).then((r) => (r.ok ? r.json() : null)).catch(() => { simHost.worlds = null; return null; }));
simHost.style = { url: basemapUrl(), fix: lightBasemap };
simHost.find = async (q) => {
  const worlds = await simHost.maps();
  return (await lookUpUK(q, 5)).map((r) => { const bng = lonlatToBng(...r.at); return { ...r, bng, built: worldsAt(worlds, bng).length > 0 }; });
};
// Take off there. The flight is still a spot's own, the nearest one's: its model is the ground it starts from
simHost.land = async (place) => {
  const keys = worldsAt(await simHost.maps(), place.bng);
  if (!keys.length) return false;
  if (!keys.includes(REGION)) { await switchRegion(keys[0]); if (REGION !== keys[0]) return false; }
  const { p } = nearestTo(state.spots?.[state.profile]?.features || [], place.bng) || {};
  if (!p) return false;
  simHost.from = place;
  const ok = await simHost.go(p.id);
  if (!ok) simHost.from = null;
  return ok;
};

// After a search on the page: straight into the simulator there, where it has the place and there's something to steer with
async function offerFlight(note, place) {
  const said = note.textContent;
  if (!worldsAt(await simHost.maps(), place.bng).length || note.textContent !== said) return;
  note.append(' ', el('button', { class: 'link', type: 'button', onclick: () => simHost.land(place) }, matchMedia('(pointer: coarse)').matches ? 'Look around there in 3D' : 'Fly over it in the simulator'));
}

function whereNote(note) {
  const w = state.where;
  note.hidden = false;
  note.textContent = `Showing spots nearest ${w.name} (${w.title}).`;
  offerFlight(note, w);
}

function flyToSpot(f, zoom) {
  const H = sheetHeights();
  map.flyTo({
    center: f.geometry.coordinates, zoom, pitch: PHONE.matches ? 28 : 42, essential: true,
    padding: PHONE.matches ? { top: 60, bottom: H.half, left: 0, right: 0 } : { top: 40, bottom: 40, left: 40, right: 40 },
    duration: 750,
  });
}

function markSelected(id) {
  const ul = $('#spot-list');
  ul?.querySelector('.row-item.on')?.classList.remove('on');
  if (id) ul?.querySelector(`.row-item[data-id="${id}"]`)?.classList.add('on');
  if (prevSelectedPinEl) {
    prevSelectedPinEl.classList.remove('on');
    prevSelectedPinEl.querySelector('.sp-pin')?.setAttribute('aria-pressed', 'false');
  }
  prevSelectedPinEl = id ? (pinById.get(id) || null) : null;
  if (prevSelectedPinEl) {
    prevSelectedPinEl.classList.add('on');
    prevSelectedPinEl.querySelector('.sp-pin')?.setAttribute('aria-pressed', 'true');
  }
}

// The moves as a path on the map. Between two arches side by side the line swings out round the pier,
// alternately either side of the viaduct, like the 3D view draws it; a move whose way in bends round
// something carries the bend after its own point ([lon, lat, dx, dy]).
function weave(moves) {
  const out = [];
  let n = 0;
  moves.forEach((m, i) => {
    const prev = moves[i - 1];
    if (m[5]) out.push([m[5][0], m[5][1]]);
    if (m[0] === 'arch' && prev?.[0] === 'arch') {
      const ex = m[3] - prev[3], ey = m[4] - prev[4], len = Math.hypot(ex, ey) || 1, side = (n++ % 2 ? 1 : -1) * 9;
      const ox = (-ey / len) * side, oy = (ex / len) * side; // metres across the viaduct
      const lat = (prev[2] + m[2]) / 2;
      out.push([(prev[1] + m[1]) / 2 + ox / (111320 * Math.cos((lat * Math.PI) / 180)), lat + oy / 110540]);
    }
    out.push([m[1], m[2]]);
  });
  return out;
}

// A 5" cine shot on the map: the pass along its way, or the orbit's arc round its centre.
function shotPath(s) {
  if (s.kind === 'pass') return s.path_ll || [s.a_ll, s.b_ll];
  const [lon, lat] = s.ll, n = Math.max(8, Math.round(s.deg / 5)), out = [];
  for (let k = 0; k <= n; k++) {
    const b = ((s.from + (s.deg * k) / n) * Math.PI) / 180;
    out.push([lon + (Math.sin(b) * s.r) / (111320 * Math.cos((lat * Math.PI) / 180)), lat + (Math.cos(b) * s.r) / 110540]);
  }
  return out;
}

function showSelection(f) {
  const p = f.properties;
  const feats = [{ type: 'Feature', geometry: circlePolygon(f.geometry.coordinates, state.meta.profiles[state.profile].radius_m), properties: { k: 'area' } }];
  (p.gaps_list || []).forEach((g) => feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [g[0], g[1]] }, properties: { k: 'gap' } }));
  (p.lone_list || []).forEach((t) => feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [t[0], t[1]] }, properties: { k: 'lone' } }));
  const moves = p.line?.moves || [];
  if (moves.length) { // the suggested line: take-off, then each move in order
    const start = p.takeoff ? [[p.takeoff.lon, p.takeoff.lat]] : [];
    feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [...start, ...weave(moves)] }, properties: { k: 'path' } });
    moves.forEach((m, i) => feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [m[1], m[2]] }, properties: { k: 'move', n: i + 1, kind: m[0] } }));
  }
  if (p.shot) feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: shotPath(p.shot) }, properties: { k: 'path' } });
  if (p.takeoff) feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.takeoff.lon, p.takeoff.lat] }, properties: { k: 'takeoff' } });
  map?.getSource('sel')?.setData({ type: 'FeatureCollection', features: feats });
}

function showSpot(f, isSeed, opts = {}) {
  if ($('#view-spot').hidden) state.listScroll = $('#list-scroll').scrollTop;
  state.detail?.dispose();
  $('#view-list').hidden = !WIDE.matches;
  $('#view-spot').hidden = false;
  document.body.classList.add('spot-open');
  $('#panel').dataset.view = 'spot';
  requestAnimationFrame(() => map?.resize());
  const order = state.order || [];
  const i = isSeed ? -1 : order.findIndex((g) => g.properties.id === f.properties.id);
  const stepTo = (j) => (j >= 0 && j < order.length ? () => select(order[j].properties.id, false) : null);
  state.detail = renderSpot({
    head: $('#spot-head'), body: $('#detail-body'),
    spot: f, meta: state.meta, profile: state.profile, ratings, base: BASE, isSeed,
    compact: !isSeed, autoPlay: !!opts.autoPlay, explore: !!opts.explore, sharedLine: opts.sharedLine || null, detailsReady: opts.detailsReady || null,
    rise: !!opts.rise,
    onOpen: () => navigate(`#/spot/${state.profile}/${f.properties.id}`),
    total: state.spots[state.profile].features.length,
    nav: i < 0 ? null : { prev: stepTo(i - 1), next: stepTo(i + 1) },
    onRate: (v) => {
      ratings.set(state.profile, f.properties.id, v, { title: f.properties.title });
      renderList();
    },
    onLike: () => {
      state.like = f.properties.id;
      showList();
      renderList();
      syncControls();
      $('#list-scroll').scrollTop = 0;
    },
    onBack: () => goBack(),
    onNote: () => renderList(),
    onSave: savedChanged,
    nearBandos: hasBandos() ? () => loadBandos().then(() => bandosNear(f.geometry.coordinates, 1000, 4)) : null,
    onBando: showBandoOnMap,
  });
  $('#spot-scroll').scrollTop = 0;
}

function goBack() {
  if (!SANDBOXED && history.state?.spot) history.back();
  else showList();
}

function showList() {
  const last = state.selected;
  forgetSharedLink();
  state.detail?.dispose();
  state.detail = null;
  state.selected = null;
  state.bandoSel = null;
  $('#view-spot').hidden = true;
  $('#view-list').hidden = false;
  document.body.classList.remove('spot-open');
  $('#panel').dataset.view = 'list';
  requestAnimationFrame(() => map?.resize());
  const sc = $('#list-scroll');
  sc.scrollTop = state.listScroll || 0;
  // after stepping through spots, keep the last one looked at in view
  if (last && listState.list.length > listState.rendered) {
    const idx = listState.list.findIndex((g) => g.properties.id === last);
    if (idx >= listState.rendered) ensureRenderedIndex(idx + 5);
  }
  const row = last && sc.querySelector(`.row-item[data-id="${last}"]`);
  if (row) {
    const r = row.getBoundingClientRect(), b = sc.getBoundingClientRect();
    if (r.top < b.top || r.bottom > b.bottom) sc.scrollTop += r.top - b.top - b.height / 3;
  }
  map?.getSource('sel')?.setData({ type: 'FeatureCollection', features: [] });
  markSelected(null);
  setHash('', false);
  if (map && map.getPitch() > 5) map.easeTo({ pitch: 0, duration: 450 });
}

// Spot links look like #freestyle5.123-456. Opening a spot adds a history entry so the
// phone's back button returns to the list.
function setHash(h, push) {
  const url = location.pathname + location.search + (h ? `#${h}` : '');
  try {
    if (push && !SANDBOXED) history.pushState({ spot: true }, '', url);
    else history.replaceState(h ? history.state : null, '', url);
  } catch {
    /* some embeds refuse history changes */
  }
}

async function openFromHash() {
  if (location.hash === '#me') return navigate('#/me', true);
  const [profile, id] = location.hash.slice(1).split(/[./]/);
  if (profile === 'bando' && id && hasBandos()) {
    loadBandos().then(() => {
      const f = findBando(id);
      if (f && state.bandoSel !== f) showBandoOnMap(f, false);
    });
    return;
  }
  if (!state.meta?.profiles?.[profile]) return;
  await ensureProfile(profile);
  if (!state.spots[profile]) return;
  if (profile !== state.profile) await setProfile(profile);
  if (!id) return;
  if (state.selected === id && !$('#view-spot').hidden) return;
  // a shared line: opens on the spot it was drawn for, even if a re-score has changed that spot's id
  const code = params.get('line');
  const from = code ? decodeLine(code) : null;
  const f = feature(id) || (isBuiltId(id) ? await loadBuiltById(profile, id) : null)
    || (from && nearestSpot(state.spots[profile].features, from.centre, SAVED_MOVED_M))
    || ((readAt(params.get('at')) || readLook(params.get('look'))) && feature(nearestTo(state.spots[profile].features, readAt(params.get('at')) || readLook(params.get('look')).bng)?.p.id));
  if (f) {
    const line = from && fitLine(code, f.geometry.coordinates);
    params.delete('line');             // once: coming back to this spot shows your own line
    if (!line) forgetSharedLink();
    select(f.properties.id, true, false, line ? { sharedLine: line, explore: true, autoPlay: true } : undefined);
    if (params.get('fly')) {
      params.delete('fly');
      simHost.dare = { id: f.properties.id, ...readDare(params.get('beat')), race: params.get('race') };
      params.delete('beat'); params.delete('race');
      const bng = readAt(params.get('at')); params.delete('at');
      if (bng) simHost.from = { bng, at: null, name: '' };
      simHost.view = readLook(params.get('look')); params.delete('look');
      const u = new URL(location.href);
      u.searchParams.delete('fly');
      u.searchParams.delete('beat');
      u.searchParams.delete('at');
      u.searchParams.delete('race');
      u.searchParams.delete('look');
      history.replaceState(history.state, '', u);
      simHost.go?.(f.properties.id);
    }          // once, not on every step back
  } else {
    // an old link: the spot isn't in this ranking any more (or a built spot that's no longer shared)
    for (const k of ['fly', 'beat', 'at', 'race', 'look']) params.delete(k);
    { const u = new URL(location.href); u.searchParams.delete('fly'); u.searchParams.delete('beat'); u.searchParams.delete('at'); u.searchParams.delete('race'); u.searchParams.delete('look'); history.replaceState(history.state, '', u); }      // or the next spot would be taken for the challenge
    setHash('', false);
    if (/^s/.test(id) && isBuiltId(id)) return sharedGone();
    const note = $('#taste-note');
    note.hidden = false;
    note.textContent = 'That shared spot isn\'t in the latest ranking (the scores have been updated since). Here are the best ones now.';
  }
}

window.addEventListener('popstate', () => {
  if (!state.meta) return;
  if (location.hash.startsWith('#/')) return route();
  closePage();
  if (location.hash.length > 1) openFromHash();
  else if (!$('#view-spot').hidden) showList();
});

// ---------------------------------------------------------------- can I fly here?

function setChecking(on) {
  state.checking = on;
  $('#btn-check').setAttribute('aria-pressed', String(on));
  $('#check-hint').hidden = !on;
  $('#map').classList.toggle('checking', on);
  if (!on) closeCheck();
}

function onMapClick(e) {
  if (state.checking) {
    showCheck(e.lngLat, e.point);
    return;
  }
  const hit = map.getLayer('spots-dots') && map.queryRenderedFeatures(e.point, { layers: ['spots-dots'] })[0];
  if (hit) return select(hit.properties.id, false);
  // zoomed out the other regions' dots are faded away ('others-dots' opacity), so they can't be clicked
  const other = map.getZoom() >= 7.4 && map.getLayer('others-dots') && map.queryRenderedFeatures(e.point, { layers: ['others-dots'] })[0];
  if (other) return openOther(other.properties);
  const ob = map.getLayer('others-bandos-dots') && map.getLayoutProperty('others-bandos-dots', 'visibility') !== 'none'
    && map.queryRenderedFeatures([[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]], { layers: ['others-bandos-dots'] })[0];
  if (ob) return openOtherBando(ob.properties);
  const b = bandoAt(e.point);
  if (b) return showBando(b);
  // a tap on empty map puts away whatever was open; with nothing open it offers to build a spot there
  if (buildUi?.chipOpen()) buildUi.closeChip();
  else if (!$('#check-card').hidden) closeCheck();
  else if (!$('#view-spot').hidden) goBack();
  else if (hasFeature('builds')) {
    import('./buildui.js').then((m) => { buildUi = m; return m.showChip(buildCtx(), e.lngLat); })
      .catch((err) => reportError(err, 'build chip'));
  }
}
let buildUi = null;   // buildui.js once loaded

// "Can I fly here?" and your own places take over from an open spot or bando, so the panel never
// shows something other than what you last picked.
function clearPanel() {
  if ($('#view-spot').hidden) return;
  if (!SANDBOXED && history.state?.spot) history.replaceState(null, '', location.pathname + location.search);
  showList();
}

// The answer goes in a Verdict card in the map corner, with a dot where you checked.
function showCheck(lngLat, point, place = null) {
  if (lookup && !lookup.px) {  // not read yet: read it, then answer
    const l = lookup;
    lookupReady(l).then(() => l === lookup && showCheck(lngLat, point, place));
    if (!l.failed) return;
  }
  clearPanel();
  const { lng, lat } = lngLat;
  const zones = map.getLayer('zones-fill') ? map.queryRenderedFeatures(point, { layers: ['zones-fill'] }).map((z) => z.properties.name) : [];
  const v = verdicts(state.meta, lookup?.at(lng, lat), [...new Set(zones)]);
  const card = $('#check-card');
  const coordText = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  const rows = v
    ? v.verdicts.map((x) => {
      const care = x.ok && v.flags.length > 0;
      const ansCls = !x.ok ? 'no' : care ? 'care' : 'yes';
      const shape = !x.ok ? 'nofly' : care ? 'partly' : 'clear';
      const word = !x.ok ? 'No' : care ? 'With care' : 'Yes';
      const reasons = [x.text, ...(care ? v.flags : [])].filter(Boolean).join('. ');
      return el('li', { class: `sp-verdict-row sp-verdict-${ansCls}` },
        el('span', { class: 'sp-verdict-ans' }, el('span', { html: legalShapeSvg(shape, 14) }), el('span', {}, word)),
        el('span', { class: 'sp-verdict-body' },
          el('span', { class: 'sp-verdict-drone' }, x.who),
          reasons ? el('span', { class: 'sp-verdict-why' }, reasons) : null));
    })
    : [];

  card.replaceChildren(...[
    el('button', { class: 'x', 'aria-label': 'Close', onclick: () => (state.checking ? closeCheck() : setChecking(false)) }, '×'),
    el('header', { class: 'sp-verdict-head' },
      place
        ? el('h4', { class: 'sp-verdict-title place-name' }, svgIcon('pin', 'inline-ico'), ' ', place.name)
        : el('h4', { class: 'sp-verdict-title' }, 'Can I fly here?'),
      el('span', { class: 'sp-verdict-place' }, coordText)),
    placeBits(lngLat, place),
    ...(v
      ? [el('ul', { class: 'sp-verdict-list' }, ...rows),
        el('p', { class: 'sp-verdict-foot' }, 'Check the rules and any land-owner permission before you fly.')]
      : [el('div', { class: 'muted small' }, 'Outside the area this region covers.')]),
  ].filter(Boolean));
  card.hidden = false;
  $('#map-tools')?.classList.add('check-open');
  if (!checkPopup) checkPopup = new maplibregl.Marker({ element: el('div', { class: 'check-dot' }) });
  checkPopup.setLngLat(lngLat).addTo(map);
}

// ---------------------------------------------------------------- your own places

// Under "Can I fly here?": save the point as a place of your own, or, for one you've saved, its note,
// directions and delete.
function placeBits({ lng, lat }, place) {
  const ll = [+lng.toFixed(6), +lat.toFixed(6)];
  if (!place) {
    const name = el('input', { class: 'place-input', placeholder: 'Name it, e.g. “Quarry by the farm”', maxlength: 80, 'aria-label': 'Place name' });
    const form = el('form', { class: 'place-form', hidden: true }, name, el('button', { class: 'btn small', type: 'submit' }, 'Save'));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const id = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const value = { name: name.value.trim() || `Place at ${ll[1].toFixed(4)}, ${ll[0].toFixed(4)}`, ll, note: '' };
      ratings.setPlace(id, value);
      drawPlaces();
      renderList();
      showCheck({ lng, lat }, map.project(ll), { id, ...value });
    });
    const open = el('button', { class: 'linklike', onclick: () => { form.hidden = false; open.hidden = true; name.focus(); } }, '☆ Save this place');
    return el('div', { class: 'place-bits' }, open, form);
  }
  const note = el('textarea', { class: 'place-note', rows: 2, maxlength: 2000, placeholder: 'Your notes: access, parking, what to fly…', 'aria-label': 'Notes on this place' }, place.note || '');
  note.addEventListener('change', () => {
    const cur = ratings.places[place.id];
    if (cur) ratings.setPlace(place.id, { ...cur, note: note.value.trim() });
  });
  return el('div', { class: 'place-bits' }, note,
    el('div', { class: 'row' },
      SANDBOXED ? null : el('a', { href: `https://www.google.com/maps/dir/?api=1&destination=${ll[1]},${ll[0]}`, target: '_blank', rel: 'noopener' }, 'Directions'),
      el('button', { class: 'linklike', onclick: () => {
        const n = prompt('Rename this place', place.name);
        const cur = ratings.places[place.id];
        if (n?.trim() && cur) {
          ratings.setPlace(place.id, { ...cur, name: n.trim() });
          drawPlaces();
          renderList();
          showCheck({ lng, lat }, map.project(ll), { ...cur, id: place.id, name: n.trim() });
        }
      } }, 'Rename'),
      el('button', { class: 'linklike del', onclick: () => {
        if (!confirm(`Delete “${place.name}” from your places?`)) return;
        ratings.setPlace(place.id, null);
        drawPlaces();
        renderList();
        closeCheck();
      } }, 'Delete')));
}

function drawPlaces() {
  if (!map) return;
  state.placeMarkers.forEach((m) => m.remove());
  state.placeMarkers = ratings.placeList().filter((p) => Array.isArray(p.ll)).map((p) => {
    return namedMarker(p.name, el('div', { class: 'place-pin', html: svgMarkup('pin') }), () => openPlace(p), p.ll, { anchor: 'bottom' });
  });
}

function openPlace(p) {
  const cur = { id: p.id, ...ratings.places[p.id] };
  if (!cur.ll) return;
  if (PHONE.matches && state.sheet !== 'peek') setSheet('peek');
  map.flyTo({ center: cur.ll, zoom: Math.max(map.getZoom(), 15), essential: true, duration: 900, padding: { top: 0, bottom: 0, left: 0, right: 0 } });
  map.once('moveend', safe(() => {
    const [lng, lat] = cur.ll;
    showCheck({ lng, lat }, map.project(cur.ll), cur);
  }, 'place moveend'));
}

function closeCheck() {
  $('#check-card').hidden = true;
  $('#map-tools')?.classList.remove('check-open');
  checkPopup?.remove();
}

// ---------------------------------------------------------------- bandos

const BANDO_COLOUR = '#6d3fc0';
const hasBandos = () => !!state.meta.sources?.bandos;
// A sandboxed host can't serve the .pbf tiles, and they're too many files to pack.
const has3D = () => !SANDBOXED && !!state.meta.sources?.buildings3d;
const B3D_ZOOM = 14, B3D_FROM = 14.5;
const bandosWanted = () => hasBandos() && (state.bandos || state.bandoList || state.more.bando != null);
let bandosData = null, bandosLoad = null;

function loadBandos(entry = activeEntry) {
  if (!entry) return Promise.resolve();
  entry.bandosLoad ||= fetch(`${entry.base}/bandos.geojson`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)
    .then((d) => {
      d ||= { type: 'FeatureCollection', features: [] };
      d.features.forEach((f, i) => { f.properties.i = i; });
      entry.bandosData = d;
      if (entry === activeEntry) {
        bandosData = d;
        map?.getSource('bandos')?.setData(d);
      }
    });
  bandosLoad = entry.bandosLoad;
  return entry.bandosLoad;
}

// Shown when ticked in Layers, or while the Bandos chip or the bando filter is on.
function syncBandos() {
  syncOtherBandos();
  if (map?.getLayer('bandos-dots')) {
    const on = bandosWanted();
    if (on) loadBandos();
    for (const id of ['bandos-site', 'bandos-dots']) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  }
  renderMapLegend();
}

// The other regions' bandos go with the Bandos layer (or the Bandos list), whether or not this region has any.
let otherBandosFor = null, otherBandosSrc = null;
async function syncOtherBandos() {
  if (!national || !map?.getLayer('others-bandos-dots')) return;
  const on = !!(state.bandos || state.bandoList || state.more.bando != null);
  map.setLayoutProperty('others-bandos-dots', 'visibility', on ? 'visible' : 'none');
  if (!on || (otherBandosFor === REGION && otherBandosSrc === map.getSource('others-bandos'))) return;
  const region = REGION, all = await national.loadBandos();
  if (region !== REGION || !map.getSource('others-bandos')) return;
  map.getSource('others-bandos').setData(bandosGeojson(all.filter((b) => b.region !== region)));
  otherBandosFor = region;
  otherBandosSrc = map.getSource('others-bandos');
}

async function openOtherBando(p) {
  if (!(await switchRegion(p.region))) return;
  await loadBandos();
  const f = findBando(p.id);
  if (f) showBandoOnMap(f);
}

// Asked to see one (or some), so the layer stays on: it's ticked in Layers.
function bandosOnMap() {
  state.bandos = $('#lyr-bandos').checked = true;
  savePrefs();
  syncBandos();
  if (PHONE.matches && state.sheet === 'full') setSheet('half');
  return PHONE.matches ? { top: 260, bottom: sheetHeights().half, left: 30, right: 30 } : { top: 60, bottom: 60, left: 60, right: 60 };
}

function showBandoOnMap(b, push = true) {
  bandosOnMap();
  showBando(b, push);
  const H = sheetHeights();
  map.flyTo({ center: b.geometry.coordinates, zoom: Math.max(map.getZoom(), 15.5), essential: true, duration: 1200,
    padding: PHONE.matches ? { top: 40, bottom: H.half, left: 0, right: 0 } : { top: 0, bottom: 0, left: 0, right: 0 } });
}

function showAllBandos(list) {
  const padding = bandosOnMap();
  const xs = list.map((f) => f.geometry.coordinates[0]), ys = list.map((f) => f.geometry.coordinates[1]);
  map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });  // a fly-to's padding sticks and would add to this
  map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: { ...padding, top: 70 }, maxZoom: 15.5, duration: 1200 });
}

// Searching names a bando too ("priory", "mine", "bunker"; "bandos" lists the lot), above the spots.
const bandoCount = () => {
  const c = state.meta.sources?.bandos;
  return c ? (c.standing || 0) + (c.unknown || 0) : null;
};
const bandoSub = (p) => [p.n ? p.k : null, p.b > 1 ? `${p.b} buildings` : null, BANDO_STATE[p.s](p.h),
  `${Math.round(p.a / 10) * 10} m² of roof`].filter(Boolean).join(' · ');

// The Bandos chip: the derelict buildings themselves, biggest first, instead of spots near them.
function renderBandoList() {
  renderFilters();
  if (!bandosData) {
    loadBandos().then(() => state.bandoList && renderList());
    $('#spot-list').replaceChildren();
    return;
  }
  const q = state.query.trim().toLowerCase();
  const list = bandosData.features
    .filter((f) => !q || /^bandos?$/.test(q) || `${f.properties.n || ''} ${f.properties.k}`.toLowerCase().includes(q))
    .sort((a, b) => (b.properties.s === 1) - (a.properties.s === 1) || b.properties.a - a.properties.a);
  $('#taste-note').hidden = true;
  $('#seeds-box').hidden = true;
  $('#region-hits')?.replaceChildren();
  $('#bando-hits').replaceChildren(el('div', { class: 'section-label bando-label' }, 'Derelict buildings, still standing',
    list.length > 1 ? el('button', { class: 'linklike', onclick: () => showAllBandos(list) }, 'Show all on the map') : null));
  $('#spot-list').replaceChildren(...list.map((f) => {
    const p = f.properties;
    return el('li', { class: 'row-item bando-row', title: 'Show it on the map', onclick: () => showBandoOnMap(f) },
      thumbBox(p.p, el('i', { class: `bdot s${p.s}` })),
      el('div', { class: 'sp-row-main' },
        el('span', { class: 'sp-row-name' }, p.n || p.k),
        el('span', { class: 'sp-row-meta' },
          el('span', { html: legalShapeSvg('bando', 12) }),
          el('span', { class: 'sp-row-meta-txt' }, [state.me ? metres(haversine(state.me, f.geometry.coordinates)) : null, bandoSub(p)].filter(Boolean).join(' · ')))),
      el('div', { class: 'row-side' }));
  }));
  const empty = $('#list-empty');
  empty.hidden = list.length > 0;
  if (!list.length) empty.replaceChildren(`No bandos match “${state.query}”.`);
  $('#list-count').textContent = `${list.length} bandos`;
  renderFoot();
  state.order = [];
  state.visible = [];
  lastSpotsSig = 'bando';
  map?.getSource('spots')?.setData({ type: 'FeatureCollection', features: [] });
  syncBandos();
  drawPins();
  watchThumbs($('#list-scroll'), $('#list-scroll'));
}

function renderRegionHits() {
  const box = $('#region-hits');
  if (!box) return;
  const q = state.query.trim();
  if (SANDBOXED || q.length < 2) return box.replaceChildren();
  const low = q.toLowerCase();
  const matches = (national?.regions || [])
    .filter((r) => r.key !== REGION && (r.name.toLowerCase().includes(low) || r.key.includes(low)))
    .slice(0, 4);
  const items = matches.map((r) => el('li', {
    class: 'region-hit',
    onclick: () => jumpToRegion(r),
  }, svgIcon('locate', 'rh-ico'), el('div', { class: 'sp-row-main' }, el('span', { class: 'sp-row-name' }, r.name), el('span', { class: 'sp-row-meta-txt muted' }, 'Jump to region'))));

  items.push(el('li', {
    class: 'region-hit uk-lookup',
    onclick: () => geocodeUK(q),
  }, svgIcon('pin', 'rh-ico'), el('div', { class: 'sp-row-main' },
    el('span', { class: 'sp-row-name' }, `Search UK postcodes / towns for “${q}”`),
    el('span', { class: 'sp-row-meta-txt muted' }, 'Press Enter to jump anywhere in England'))));

  box.replaceChildren(
    el('div', { class: 'section-label' }, 'Places & regions'),
    el('ul', { class: 'bando-hits' }, items));
}

async function jumpToRegion(r) {
  if (!map) await mapReady;  // first screen (onboarding) can be used before the map engine has loaded
  $('#search').value = '';
  state.query = '';
  $('#search-clear').hidden = true;
  await switchRegion(r.key);
  map.flyTo({ center: r.center, zoom: 10.5, essential: true, duration: 900 });
  if (PHONE.matches && state.sheet === 'full') setSheet('half');
}

function nearestRegion(lon, lat) {
  if (!national?.regions?.length) return null;
  const exact = national.regionAt(lon, lat);
  if (exact) return { region: exact, dist: 0 };
  let best = null, bestD = Infinity;
  for (const r of national.regions) {
    const d = haversine([lon, lat], r.center);
    if (d < bestD) { bestD = d; best = r; }
  }
  return best && bestD <= 45000 ? { region: best, dist: bestD } : null;
}

async function jumpToCoords(lon, lat, label, sortNear = true) {
  if (!map) await mapReady;  // first screen (onboarding) can be used before the map engine has loaded
  const hit = nearestRegion(lon, lat);
  if (hit) {
    if (hit.region.key !== REGION) await switchRegion(hit.region.key);
    state.me = [lon, lat];
    if (sortNear) state.sort = 'near';
    $('#search').value = '';
    state.query = '';
    $('#search-clear').hidden = true;
    syncControls();
    renderList();
    map.flyTo({ center: [lon, lat], zoom: 12.2, essential: true, duration: 1000 });
    if (PHONE.matches && state.sheet === 'full') setSheet('half');
    if (label) {
      state.where = { region: REGION, name: label, at: [lon, lat], bng: lonlatToBng(lon, lat), title: hit.region.name };          // the list is drawn again when the account or the weather comes in
      whereNote($('#taste-note'));
    }
    return true;
  }
  map.flyTo({ center: [lon, lat], zoom: 11, essential: true, duration: 1000 });
  const note = $('#taste-note');
  note.hidden = false;
  note.textContent = `Moved map to ${label || 'that location'} — 1 m LiDAR spot coverage currently covers England.`;
  return false;
}

async function geocodeUK(raw) {
  const q = raw.trim();
  if (!q) return false;
  const low = q.toLowerCase();
  const exactReg = national?.regions.find((r) => r.name.toLowerCase() === low || r.key === low);
  if (exactReg) {
    await jumpToRegion(exactReg);
    return true;
  }
  const [hit] = await lookUpUK(q);
  if (hit) { await jumpToCoords(...hit.at, hit.name); return true; }
  const note = $('#taste-note');
  note.hidden = false;
  note.textContent = `Couldn’t find a UK postcode or place matching “${q}”.`;
  return false;
}

/** A postcode or a place's name -> [{ name, where, at: [lon, lat] }], best first. Asked once per search, never while typing */
async function lookUpUK(q, most = 1) {
  const compact = q.replace(/\s+/g, '').toUpperCase();
  const isFullPc = /^[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}$/.test(compact);
  const isOutPc = /^[A-Z]{1,2}\d[A-Z\d]?$/.test(compact);
  try {
    if (isFullPc || isOutPc) {
      const ep = isFullPc ? `postcodes/${encodeURIComponent(compact)}` : `outcodes/${encodeURIComponent(compact)}`;
      const res = await fetch(`https://api.postcodes.io/${ep}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (Number.isFinite(res?.result?.longitude)) return [{ name: res.result.postcode || compact, where: [res.result.admin_ward, res.result.admin_district].flat().filter(Boolean).slice(0, 2).join(', '), at: [res.result.longitude, res.result.latitude] }];
    }
    const nom = await fetch(`https://nominatim.openstreetmap.org/search?format=json&countrycodes=gb&limit=${most}&q=${encodeURIComponent(q)}`)
      .then((r) => (r.ok ? r.json() : [])).catch(() => []);
    return (nom || []).map((r) => {
      const all = r.display_name.split(',').map((s) => s.trim()), n = /^\d+[a-z]?$/i.test(all[0]) ? 2 : 1;          // a house number goes with its street
      return { name: all.slice(0, n).join(' '), where: all.slice(n, n + 3).join(', '), at: [parseFloat(r.lon), parseFloat(r.lat)] };
    });
  } catch { /* offline or blocked */ }
  return [];
}

function showOnboard() {
  const host = $('#onboard');
  if (!host) return;
  const dismiss = () => {
    save('fpvspots:onboarded', true);
    host.hidden = true;
    host.replaceChildren();
  };
  const cards = profiles().map((k) => {
    const p = state.meta.profiles[k];
    const sub = k === 'freestyle5' ? 'Open A3 · Gaps & trees' : k === 'cine5' ? 'Open A3 · Landmarks & coast' : 'Open A1 · Sub-250 g';
    return el('button', {
      type: 'button',
      class: `ob-drone${state.profile === k ? ' on' : ''}`,
      onclick: () => {
        setProfile(k);
        host.querySelectorAll('.ob-drone').forEach((b, idx) => b.classList.toggle('on', profiles()[idx] === k));
      },
    }, svgIcon('quad', 'ob-dico'), el('b', {}, p.label), el('span', {}, sub));
  });

  const locErr = el('div', { class: 'ob-err', hidden: true });
  const locBtn = el('button', {
    type: 'button',
    class: 'sp-btn sp-btn-primary ob-cta',
    onclick: () => {
      if (!navigator.geolocation) {
        locErr.hidden = false;
        locErr.textContent = 'Location isn’t available in this browser — enter a postcode or town below.';
        return;
      }
      locBtn.disabled = true;
      locBtn.lastChild.textContent = 'Finding you…';
      navigator.geolocation.getCurrentPosition(async (pos) => {
        await jumpToCoords(pos.coords.longitude, pos.coords.latitude, 'your location', true);
        dismiss();
      }, () => {
        locBtn.disabled = false;
        locBtn.lastChild.textContent = 'Use my location';
        locErr.hidden = false;
        locErr.textContent = 'Location permission denied — enter a UK postcode or town below.';
      }, { timeout: 8000 });
    },
  }, svgIcon('locate', 'ob-ico'), el('span', {}, 'Use my location'));

  const pcInput = el('input', { class: 'ob-input', placeholder: 'UK postcode or town (e.g. M1 1AE, Bristol)', autocomplete: 'off' });
  const pcGo = el('button', { type: 'submit', class: 'sp-btn sp-btn-sm' }, 'Go');
  const pcForm = el('form', { class: 'ob-form' }, pcInput, pcGo);
  pcForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const val = pcInput.value.trim();
    if (!val) return;
    pcGo.disabled = true;
    pcGo.textContent = '…';
    const ok = await geocodeUK(val);
    pcGo.disabled = false;
    pcGo.textContent = 'Go';
    if (ok) dismiss();
    else {
      locErr.hidden = false;
      locErr.textContent = `Couldn’t find “${val}” in the UK.`;
    }
  });

  // index.html has already painted the card; its picture and text stay (painting them again counts as the page
  // loading late), and the controls below them are swapped for working ones
  const card = host.querySelector('.onboard-card');
  const intro = card.querySelector('.ob-sub');
  while (intro.nextSibling) intro.nextSibling.remove();
  card.append(
    el('div', { class: 'ob-label' }, '1. Pick your quad'),
    el('div', { class: 'ob-drones' }, cards),
    el('div', { class: 'ob-label' }, '2. Where do you fly?'),
    locBtn,
    pcForm,
    locErr,
    el('button', { type: 'button', class: 'ob-skip', onclick: dismiss }, 'Or explore Newcastle demo →'));
  card.inert = false;
  host.hidden = false;
}

function renderBandoHits() {
  const box = $('#bando-hits');
  const q = state.query.trim().toLowerCase();
  if (q.length < 3 || !hasBandos() || state.bandoList) return box.replaceChildren();
  if (!bandosData) {
    loadBandos().then(() => state.query.trim().toLowerCase() === q && renderBandoHits());
    return box.replaceChildren();
  }
  const all = /^bandos?$/.test(q);
  const hits = bandosData.features
    .filter((f) => all || `${f.properties.n || ''} ${f.properties.k}`.toLowerCase().includes(q))
    .sort((a, b) => (b.properties.s === 1) - (a.properties.s === 1) || !!b.properties.n - !!a.properties.n
      || (b.properties.h ?? 0) - (a.properties.h ?? 0));
  if (!hits.length) return box.replaceChildren();
  box.replaceChildren(
    el('div', { class: 'section-label bando-label' }, `Bandos · ${hits.length}`,
      hits.length > 1 ? el('button', { class: 'linklike', onclick: () => showAllBandos(hits) }, 'Show all on the map') : null),
    el('ul', { class: 'bando-hits' }, hits.slice(0, 5).map((f) => {
      const p = f.properties;
      return el('li', { class: 'bando-hit', title: 'Show it on the map', onclick: () => showBandoOnMap(f) },
        el('i', { class: `bdot s${p.s}` }),
        el('div', { class: 'sp-row-main' },
          el('span', { class: 'sp-row-name' }, p.n || p.k),
          el('span', { class: 'sp-row-meta-txt muted' }, bandoSub(p))));
    })));
}

function bandosNear(c, maxD, n) {
  return (bandosData?.features || [])
    .map((f) => ({ f, d: haversine(c, f.geometry.coordinates) }))
    .filter((x) => x.d <= maxD)
    .sort((a, b) => (b.f.properties.s === 1) - (a.f.properties.s === 1) || a.d - b.d)
    .slice(0, n);
}

// The closest bando to a tap, with some slack: the dots are small for a finger.
function bandoAt(point) {
  if (!bandosData || !bandosWanted()) return null;
  const pad = TOUCH.matches ? 14 : 7;
  const hits = map.queryRenderedFeatures([[point.x - pad, point.y - pad], [point.x + pad, point.y + pad]], { layers: ['bandos-dots', 'bandos-site'] });
  let best = null, bestD = Infinity;
  for (const h of hits) {
    const f = bandosData.features[h.properties.i];
    const q = f && map.project(f.geometry.coordinates);
    const d = q ? (q.x - point.x) ** 2 + (q.y - point.y) ** 2 : Infinity;
    if (d < bestD) [best, bestD] = [f, d];
  }
  return best;
}

// A bando opens in the panel like a spot does, with its own link (#bando.w123), and the map rings it.
function showBando(f, push = true) {
  closeCheck();
  if ($('#view-spot').hidden) state.listScroll = $('#list-scroll').scrollTop;
  const wasOpen = !$('#view-spot').hidden;
  state.detail?.dispose();
  state.selected = null;
  state.bandoSel = f;
  markSelected(null);
  showBandoSelection(f);
  setHash(`bando.${bandoId(f)}`, push && !wasOpen);
  $('#view-list').hidden = !WIDE.matches;
  $('#view-spot').hidden = false;
  document.body.classList.add('spot-open');
  $('#panel').dataset.view = 'spot';
  requestAnimationFrame(() => map?.resize());
  const near = state.spots[state.profile].features
    .map((s) => ({ f: s, d: haversine(f.geometry.coordinates, s.geometry.coordinates) }))
    .sort((a, b) => a.d - b.d).slice(0, 3);
  state.detail = renderBando({
    head: $('#spot-head'), body: $('#detail-body'), bando: f, meta: state.meta, profile: state.profile, ratings, base: BASE, near,
    onBack: () => goBack(),
    onSpot: (s) => select(s.properties.id, true),
    onSave: savedChanged,
    compact: true, onOpen: () => navigate(`#/bando/${bandoId(f)}`),
  });
  $('#spot-scroll').scrollTop = 0;
  if (PHONE.matches) setSheet('half');
}

function showBandoSelection(f) {
  const r = Math.max(25, Math.sqrt((f.properties.a || 0) / Math.PI) + 15);
  map?.getSource('sel')?.setData({ type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: circlePolygon(f.geometry.coordinates, r), properties: { k: 'area' } }] });
}

// ---------------------------------------------------------------- UI wiring

function syncControls() {
  $$('#profile-switch button').forEach((b) => b.classList.toggle('on', b.dataset.profile === state.profile));
  $$('#list-sort button').forEach((b) => {
    const on = b.dataset.tab === 'bandos' ? !!state.bandoList : b.dataset.sort === state.sort && !state.like && !state.bandoList;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  const bt = $('#tab-bandos');
  if (bt) {
    bt.hidden = !hasBandos();
    const n = bandoCount();
    bt.querySelector('.tab-n').textContent = n ? String(n) : '';
  }
  $$('#basemap-switch button').forEach((b) => b.classList.toggle('on', b.dataset.base === state.base));
  const bb = $('#btn-bandos');
  if (bb) {
    bb.hidden = !hasBandos() && !national;
    bb.setAttribute('aria-pressed', String(!!state.bandos));
  }
}

function wireUI() {
  if (SANDBOXED) {
    $('#list-sort button[data-sort="near"]')?.remove();
    $('#basemap-title')?.remove();
    $('#basemap-switch')?.remove();
  }
  $$('#list-sort button').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.tab === 'bandos') {
      state.bandoList = true;
      bandosOnMap();
    } else {
      state.bandoList = false;
      state.sort = b.dataset.sort;
    }
    state.like = null;
    savePrefs();
    syncControls();
    renderList();
    $('#list-scroll').scrollTop = 0;
  }));
  $$('#basemap-switch button').forEach((b) => b.addEventListener('click', () => {
    state.base = b.dataset.base;
    savePrefs();
    syncControls();
    applyLayerToggles();
    map?.getSource('heat')?.setTiles(heatTiles());
    refreshNationalHeat();
    if (map) placeHeat();
  }));
  $('#filters').addEventListener('wheel', (e) => {
    const box = e.currentTarget;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || box.scrollWidth <= box.clientWidth) return;
    box.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });
  $('#filters').addEventListener('click', (e) => {
    const f = e.target.closest('.fchip')?.dataset.filter;
    if (!f) return;
    if (f === 'more') return toggleMore(!state.moreOpen);
    if (f === 'a3') {
      state.a3only = !state.a3only;
      savePrefs();
    } else if (f === 'saved') state.saved = !state.saved;
    else if (f === 'starred') state.starred = !state.starred;
    else if (f.startsWith('kind:')) state.kind = state.kind === f.slice(5) ? null : f.slice(5);
    renderList();
    $('#list-scroll').scrollTop = 0;
  });
  $('#more-filters').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.more) {
      if (b.dataset.v === '') delete state.more[b.dataset.more];
      else state.more[b.dataset.more] = Number(b.dataset.v);
    } else if (b.hasAttribute('data-more-clear')) state.more = {};
    else if (b.hasAttribute('data-more-done')) return toggleMore(false);
    renderList();
    $('#list-scroll').scrollTop = 0;
  });
  const search = $('#search');
  let searchTimer = null;
  search.addEventListener('input', () => {
    state.query = search.value;
    $('#search-clear').hidden = !search.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => renderList(), 120);
  });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      clearTimeout(searchTimer);
      renderList();
      const q = search.value.trim();
      const compact = q.replace(/\s+/g, '').toUpperCase();
      const looksPostcode = /^[A-Z]{1,2}\d[A-Z\d]?(\d[A-Z]{2})?$/.test(compact);
      if (q.length >= 2 && (looksPostcode || !$('#spot-list').children.length)) {
        e.preventDefault();
        geocodeUK(q);
      }
      search.blur();
    }
  });
  search.addEventListener('focus', () => {
    if (PHONE.matches && state.sheet !== 'full') setSheet('full');
  });
  $('#search-clear').addEventListener('click', () => {
    clearTimeout(searchTimer);
    search.value = '';
    state.query = '';
    $('#search-clear').hidden = true;
    renderList();
  });
  $('#spot-list').addEventListener('click', (e) => {
    const li = e.target.closest('.row-item');
    if (li?.dataset.id) select(li.dataset.id, true);
  });
  // hovering a row lights up its pin on the map (O(1) pin lookup)
  $('#spot-list').addEventListener('mouseover', (e) => {
    const id = e.target.closest('.row-item')?.dataset.id;
    if (id === state.hover) return;
    state.hover = id;
    prevHoverPinEl?.classList.remove('hover');
    prevHoverPinEl = id ? (pinById.get(id) || null) : null;
    prevHoverPinEl?.classList.add('hover');
  });
  $('#spot-list').addEventListener('mouseleave', () => {
    state.hover = null;
    prevHoverPinEl?.classList.remove('hover');
    prevHoverPinEl = null;
  });
  const pop = $('#layers-pop');
  $('#btn-layers').addEventListener('click', (e) => {
    e.stopPropagation();
    pop.hidden = !pop.hidden;
    $('#btn-layers').setAttribute('aria-expanded', String(!pop.hidden));
  });
  document.addEventListener('click', (e) => {
    if (!pop.hidden && !pop.contains(e.target)) {
      pop.hidden = true;
      $('#btn-layers').setAttribute('aria-expanded', 'false');
    }
  });
  $('#lyr-bandos').checked = !!state.bandos;
  $('#lyr-3d').checked = state.b3d !== false;
  if ($('#lyr-terrain')) $('#lyr-terrain').checked = !!state.terrain;
  $('#btn-deck')?.addEventListener('click', () => setDeck(!state.deckOpen));
  $('#btn-fly-today')?.addEventListener('click', flyToday);
  $('#lyr-3d').addEventListener('change', (e) => {
    // turning them on near street level: tilt the map so the heights show
    if (e.target.checked && map.getZoom() >= B3D_FROM && map.getPitch() < 20) map.easeTo({ pitch: 50, duration: 600 });
  });
  $('#lyr-bandos').addEventListener('change', (e) => {
    state.bandos = e.target.checked;
    savePrefs();
    syncControls();
  });
  $('#btn-bandos')?.addEventListener('click', () => {
    state.bandos = !state.bandos;
    $('#lyr-bandos').checked = state.bandos;
    savePrefs();
    syncControls();
    syncBandos();
  });
  $('#wx-pill')?.addEventListener('click', () => {
    if (hasServer()) return openForecast();
    const nb = $('#now-box');
    if (nb) nb.hidden = !nb.hidden;
  });
  $$('#layers-pop input').forEach((i) => i.addEventListener('change', applyLayerToggles));
  $('#btn-about').addEventListener('click', () => navigate('#/about'));
  $('#btn-saved').addEventListener('click', () => (location.hash === '#/saved' ? pageBack() : navigate('#/saved')));
  $('#btn-theme').addEventListener('click', toggleTheme);
  $('#tabbar').addEventListener('click', (e) => {
    const t = e.target.closest('button')?.dataset.tab;
    if (!t) return;
    if (t === 'map') {
      if (!$('#page').hidden) {
        closePage();
        setHash('', false);
      }
    } else if (t === 'account') openAccount();
    else if (location.hash !== '#/' + t) navigate('#/' + t);
  });
  $('#btn-check').addEventListener('click', () => setChecking(!state.checking));
  $('#check-done').addEventListener('click', () => setChecking(false));
  window.addEventListener('keydown', (e) => {
    if (document.querySelector('.p3d-wrap.full') || $('#about').open || document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape' && !$('#page').hidden) {
      if (e.target.matches?.('textarea, input')) return e.target.blur();
      return pageBack();
    }
    if (!$('#page').hidden) return;
    if (e.key === 'Escape') {
      if (e.target.matches?.('textarea, input')) return e.target.blur();
      if (state.checking) setChecking(false);
      else if (!$('#check-card').hidden) closeCheck();
      else if (!$('#view-spot').hidden) goBack();
      return;
    }
    // / jumps to the search box from anywhere but a text field
    if (e.key === '/' && !e.target.closest?.('input, textarea, select') && !$('#view-list').hidden) {
      e.preventDefault();
      $('#search').focus();
      return;
    }
    // ← / → (or k / j) step through the spots while one is open, unless typing or steering the map
    const dir = { ArrowLeft: -1, ArrowRight: 1, k: -1, j: 1 }[e.key];
    if (!dir || $('#view-spot').hidden || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.target.closest?.('input, textarea, select, .maplibregl-canvas-container')) return;
    e.preventDefault();
    $(`#spot-head .step${dir < 0 ? '.prev' : ':not(.prev)'}`)?.click();
  });
}

// ---------------------------------------------------------------- pages
// Pages sit over the map, which stays loaded underneath so going back is instant:
// #/spot/<drone>/<id>, #/bando/<id>, #/about. Map links (#freestyle5.<id>, #bando.<id>) stay as they were.

function navigate(h, replace = false) {
  const url = location.pathname + location.search + h;
  try {
    // depth counts the pages opened from inside the app, so Back knows whether there's one to go back to
    const depth = history.state?.depth || 0;
    if (replace || SANDBOXED) history.replaceState({ page: true, depth }, '', url);
    else history.pushState({ page: true, depth: depth + 1 }, '', url);
  } catch { /* some embeds refuse history changes */ }
  route();
}

// Back from a page: to where you came from, or (opened from a link) to the map with it selected.
function pageBack() {
  if (!SANDBOXED && history.state?.depth > 0) return history.back();
  const [kind, a, b] = location.hash.slice(2).split('/');
  closePage();
  if (kind === 'spot' && feature(b)) {
    if (a !== state.profile) setProfile(a);
    setHash(`${a}.${b}`, false);
    select(b, true, false);
  } else if (kind === 'bando') {
    const f = findBando(a);
    setHash('', false);
    if (f) showBandoOnMap(f, false);
  } else setHash('', false);
}

function closePage() {
  const wasOpen = !$('#page').hidden;
  state.page?.dispose?.();
  state.page = null;
  $('#page').hidden = true;
  $('#page-body').classList.remove('prose');
  document.title = 'Spotter — FPV Spot Finder UK';
  setTab('map');
  map?.resize();
  if (wasOpen && !$('#view-spot').hidden && state.selected) {
    const f = feature(state.selected);
    if (f) showSpot(f, false);
  }
}

function showPage() {
  state.page?.dispose?.();
  state.page = null;
  $('#page').hidden = false;
  $('#page').scrollTop = 0;
  $('#page-body').classList.remove('prose');
}

function setTab(t) {
  $$('#tabbar button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
}

function route() {
  const h = location.hash;
  const top = h.startsWith('#/') ? h.slice(2).split('/')[0] : 'map';
  setTab({ saved: 'saved', me: 'saved', about: 'about', account: 'account', flights: 'account' }[top] || 'map');
  if (h === '#me') return navigate('#/me', true);
  if (!h.startsWith('#/')) {
    closePage();
    if (h.length > 1) openFromHash();
    return;
  }
  const [kind, a, b] = h.slice(2).split('/').map(decodeURIComponent);
  if (kind === 'spot') return spotPage(a, b);
  if (kind === 'bando') return bandoPage(a);
  if (kind === 'about') return aboutPage();
  if (kind === 'saved') return savedPage();
  if (kind === 'me') return mySpotsPage();
  // no server (yet): leave the map up; attachServer routes again once it's there
  if (kind === 'account') return hasServer() ? openAccount(a) : closePage();
  if (kind === 'flights') return hasServer() ? openFlights() : closePage();
  navigate('', true);
}

async function spotPage(profile, id) {
  if (!state.meta?.profiles?.[profile]) return navigate('', true);
  await ensureProfile(profile);
  if (!state.spots[profile]) return navigate('', true);
  if (profile !== state.profile) await setProfile(profile);
  await loadDetails(profile);
  const f = feature(id);
  if (!f) return navigate('', true);
  showPage();
  const head = $('#page-head'), body = $('#page-body');
  state.page = renderSpot({
    head, body, spot: f, meta: state.meta, profile, ratings, base: BASE,
    total: state.spots[profile].features.length,
    backLabel: 'Back to the map', onBack: pageBack,
    onRate: (v) => {
      ratings.set(profile, id, v, { title: f.properties.title });
      renderList();
    },
    onLike: () => {
      closePage();
      setHash('', false);
      state.like = id;
      showList();
      renderList();
      syncControls();
    },
    onNote: () => renderList(),
    onSave: savedChanged,
    nearBandos: hasBandos() ? () => loadBandos().then(() => bandosNear(f.geometry.coordinates, 1000, 4)) : null,
    onBando: (b) => navigate(`#/bando/${bandoId(b)}`),
  });
  document.title = `${f.properties.title} · FPV Spot Finder`;
}

function findBando(id) {
  return bandosData?.features.find((b) => bandoId(b) === id) || null;
}

async function bandoPage(id) {
  if (!hasBandos()) return navigate('', true);
  await loadBandos();
  const f = findBando(id);
  if (!f) return navigate('', true);
  showPage();
  const near = state.spots[state.profile].features
    .map((s) => ({ f: s, d: haversine(f.geometry.coordinates, s.geometry.coordinates) }))
    .sort((x, y) => x.d - y.d).slice(0, 3);
  state.page = renderBando({
    head: $('#page-head'), body: $('#page-body'), bando: f, meta: state.meta, profile: state.profile, ratings, base: BASE, near,
    backLabel: 'Back to the map', onBack: pageBack,
    onSpot: (s) => navigate(`#/spot/${state.profile}/${s.properties.id}`),
    onSave: savedChanged,
  });
  document.title = `${f.properties.n || f.properties.k} · FPV Spot Finder`;
}

function aboutPage() {
  showPage();
  const back = el('button', { class: 'icon-btn', 'aria-label': 'Back to the map', title: 'Back to the map', onclick: pageBack });
  back.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/></svg>';
  $('#page-head').replaceChildren(back, el('div', { class: 'sh-main' }, el('div', { class: 'sh-title' }, 'How it works'),
    el('div', { class: 'sh-sub' }, 'Where the spots come from, and what they can and can\'t tell you')));
  const body = $('#page-body');
  body.classList.add('prose');
  body.innerHTML = aboutHtml().replace('<h2>How it works</h2>', '');
  body.append(el('p', { class: 'about-pro' }, 'Spotter is free and stays free. ',
    el('a', { href: '/pro/?from=about' }, 'Spotter Pro'), ' is coming with extra tools for pilots who fly a lot: tell us what you\u2019d use.'));
  body.querySelector('[data-export]')?.addEventListener('click', exportRatings);
  body.querySelector('[data-import]')?.addEventListener('change', importRatings);
  document.title = 'How it works · FPV Spot Finder';
}

function exportRatings(e) {
  e.preventDefault();
  if (SANDBOXED) {
    const link = e.currentTarget;
    const json = ratings.export();
    const showText = () => { // no clipboard here: put the text where it can be selected and copied by hand
      link.textContent = 'Copy this text into config/ratings/<region>.json:';
      const box = el('textarea', { class: 'ratings-json', readonly: true, rows: 4 }, json);
      link.after(box);
      box.select();
    };
    (navigator.clipboard ? navigator.clipboard.writeText(json) : Promise.reject(new Error('no clipboard'))).then(
      () => { link.textContent = 'Copied: paste into config/ratings/<region>.json'; }, showText);
    return;
  }
  const blob = new Blob([ratings.export()], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `fpv-ratings-${REGION}.json` });
  a.click();
  URL.revokeObjectURL(a.href);
}

async function importRatings(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  ratings.import(await file.text());
  renderList();
}

function aboutHtml() {
  const s = state.meta.sources || {};
  return `
  <h2>How it works</h2>
  <p>No satellite photos and no AI image guessing. Every 50 m square of the region is measured from <b>1 m height data</b>
  and map data, then scored on what FPV pilots look for:</p>
  <ul>
    <li><b>Gaps</b>: openings 2–12 m wide between trees or buildings at least 5 m tall (whoop gaps up to 6 m).</li>
    <li><b>Lone trees</b>: single trees with open ground all round, for orbits and power loops.</li>
    <li><b>Viaducts and bridges</b> (arches to fly through), <b>beaches</b>, <b>public land</b> to fly from, and <b>edges, open space, tall stuff, slopes, water and bandos</b> nearby; for 5" cine: a subject to film (a lighthouse, castle, pier, viaduct or the coast) with big water, hills and a sunrise or sunset round it; for the whoop: architecture, plazas, landmarks and under-canopy space. A spot's pin sits on the viaduct, landmark or beach it's about, and a run can weave through a viaduct's arches where trees don't crowd it.</li>
    <li><b>Lines</b>: each top spot gets a suggested line chaining its gaps, trees, arches, tree lines, the edges of woods and, for the whoop, the sides of buildings through clear air (straight, or with one bend round a clump of trees), from a take-off on open ground (a park, common or beach if there's one close) with a clean way in. Lines keep off gardens, car parks, roads, school and hospital grounds, playgrounds, working railways and power lines.</li>
    <li><b>Shots</b> (5" cine): a spot named after a lighthouse, castle, monument or ruin, or by a sea stack, gets an orbit round it, and a bridge or viaduct a pass along it at deck height, and cliffs a pass along them level with the top, kept off houses and roads and clear of anything in the way, with where the golden-hour sun lights it from.</li>
    <li><b>Your taste</b>: each square is compared with your favourite spots (the ★ ones), and with your 👍 / 👎 ratings in “My taste”.</li>
    <li><b>Parks</b>: every public park or common of 4 ha or more gets a spot at its best place, even if it doesn't make the top 250. Tap “Parks” above the list to see them.</li>
    <li><b>3D buildings</b>: zoom in to street level and tilt the map (right-drag, or two fingers on a phone) to see every building at the height the EA LiDAR measured it. Where the LiDAR missed a roof (or the building is newer), the height is an estimate from its floors and size. Turn them off under Layers.</li>
    <li><b>Bandos</b>: derelict, abandoned and disused buildings mapped on OpenStreetMap, still standing at least 4 m tall in the LiDAR. Ruins in parks, monuments, old pit sites and capped shafts aren't bandos, so they're left out. Tap the “Bandos” chip to list them biggest first, tap one for its card and a 3D close-up, or use Filters › Bando within for spots near one.</li>
  </ul>
  <h3>Places worth a look, not permission</h3>
  <p>Spots are suggestions to go and check. Each one says how it sits with the rules: the 800 g 5" flies Open <b>A3</b>
  (150 m from houses, businesses, schools and parks; 50 m from buildings and busy roads), so parks show up but are marked
  <b>sub-250 g only</b> unless they're A3-clear; the 85 mm flies <b>A1</b>. Airport and prison flight restriction zones and
  MOD land are left out. Land-owner rules (National Trust, English Heritage, Forestry England, Woodland Trust, nature reserves) show as warnings, and so do parks and beaches in North Tyneside, where the council bans drones on its land, and County Durham, where you need its licence. Other councils may have rules we don't know about.
  Use <b>Can I fly here?</b>, right-click or long-press the map to check any point.</p>
  <h3>Be real about it</h3>
  <ul>
    <li>Heights: ${esc(s.heights || '')}. ${s.lidar_coverage ? `LiDAR covers ${Math.round(s.lidar_coverage * 100)}% of the region.` : 'Without LiDAR, small trees and gaps under 4 m get missed and building heights are estimates.'}</li>
    <li>Land use and owners come from OpenStreetMap: if a park or a National Trust boundary isn't mapped, it isn't known here.</li>
    <li>It can't see fences, “no drones” signs, livestock, nesting birds or people. Go and look first; take a spotter.</li>
    <li>Airspace: ${esc(s.airspace || '')}.</li>
  </ul>
  <h3>Your ratings</h3>
  <p>Kept in this browser only. <a href="#" data-export>${SANDBOXED ? 'Copy them' : 'Download them'}</a> to keep or feed back into the pipeline, or
  load a file: <input type="file" accept="application/json" data-import /></p>
  <p class="muted">Data: OpenStreetMap contributors (ODbL), Overture Maps, Meta/WRI canopy height, Environment Agency LiDAR (OGL), ONS council boundaries (OGL, contains OS data © Crown copyright),
  NATS UAS restriction zones, Open-Meteo. Base map © OpenFreeMap, OpenMapTiles. Built ${esc(state.meta.generated_at || '')}.</p>`;
}

boot();

if ('serviceWorker' in navigator && import.meta.env.PROD && !SANDBOXED) {
  // A redeploy with a new worker takes over this page straight away; if that happens while the page
  // is still starting up, reload once so the new code and data load together.
  const hadWorker = !!navigator.serviceWorker.controller, t0 = performance.now();
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadWorker || performance.now() - t0 > 15000) return;
    try {
      if (sessionStorage.getItem('sw-reloaded')) return;  // once per tab, never a loop
      sessionStorage.setItem('sw-reloaded', '1');
    } catch {
      return;
    }
    location.reload();
  });
  // Delay offline background precaching until initial paint and map tiles settle
  navigator.serviceWorker.register('./sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then((reg) => {
      const urls = performance.getEntriesByType('resource').map((r) => r.name).filter((u) => u.includes('/assets/'));
      setTimeout(() => scheduleIdle(() => {
        reg.active?.postMessage({ precache: `${BASE}/offline.json`, urls });
      }), 4000);
    })
    .catch(() => {});
}

// ---------------------------------------------------------------- saved: favourites, want to go, been here

function savedMarks(item) {
  if (!item) return [];
  const mk = (k, title) => {
    const m = el('span', { class: `svmark ${k}`, title });
    m.innerHTML = savedIcon(k);
    return m;
  };
  const list = savedList(item);
  return [item.fav ? mk('fav', 'A favourite') : null, list === 'want' ? mk('want', 'Want to go') : null, list === 'been' ? mk('been', 'Been here') : null].filter(Boolean);
}

function pinMark(item) {
  if (!item) return null;
  const k = item.fav ? 'fav' : savedList(item);
  if (!k) return null;
  const m = el('span', { class: `pin-fav ${k}` });
  m.innerHTML = savedIcon(k);
  return m;
}

function savedChanged() {
  renderList();
  const n = updateSavedCount();
  // A few saves in, an account starts to pay for itself: offer it once in a while, never as a wall.
  if (lastSavedN != null && n > lastSavedN && n >= 3 && !SANDBOXED && canAccount() && !signedInAs()) {
    nudge({
      key: 'account-after-saves', max: 2,
      text: `${n} spots saved on this device. Keep them on your phone and laptop: free, just your email.`,
      action: 'Keep them', onAction: () => openAccount(),
    });
  }
  lastSavedN = n;
  if (location.hash === '#/saved') savedPage(true);
}

function updateSavedCount() {
  const n = Object.keys(ratings.saved).length + ratings.placeList().length;
  $('#saved-count').textContent = n ? String(n) : '';
  $('#tab-saved-count').textContent = n ? String(n) : '';
  if (lastSavedN == null) lastSavedN = n;
  return n;
}

// Everything you've saved, across the drones: favourites first as big cards, then want to go, been here
// and your own places. A card opens the spot's or bando's page.
async function savedPage(keepScroll = false) {
  const scroll = $('#page').scrollTop;
  const savedProfiles = [...new Set(Object.keys(ratings.saved).map((k) => k.slice(0, k.indexOf('/'))).filter((k) => k !== 'bando' && state.meta.profiles?.[k]))];
  await Promise.all([
    ...savedProfiles.map((k) => ensureProfile(k)),
    hasBandos() && Object.keys(ratings.saved).some((k) => k.startsWith('bando/')) ? loadBandos() : null,
  ].filter(Boolean));
  showPage();
  if (keepScroll) $('#page').scrollTop = scroll;
  const back = el('button', { class: 'icon-btn', 'aria-label': 'Back to the map', title: 'Back to the map', onclick: pageBack });
  back.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/></svg>';
  const entries = Object.entries(ratings.saved).map(([k, item]) => savedEntry(k, item)).filter(Boolean);
  const drones = [...new Set(entries.map((e) => e.key))];
  const filter = state.savedFilter && drones.includes(state.savedFilter) ? state.savedFilter : null;
  const shown = entries.filter((e) => !filter || e.key === filter).sort((a, b) => (b.item.t || 0) - (a.item.t || 0));
  const favs = shown.filter((e) => e.item.fav), want = shown.filter((e) => e.list === 'want'), been = shown.filter((e) => e.list === 'been');
  $('#page-head').replaceChildren(back, el('div', { class: 'sh-main' }, el('div', { class: 'sh-title' }, 'Saved'),
    el('div', { class: 'sh-sub' }, `${favs.length} favourite${favs.length === 1 ? '' : 's'} · ${want.length} want to go · ${been.length} been here`)));
  const body = $('#page-body');
  body.classList.add('prose', 'saved-page');
  const section = (k, title, hint, list, big, empty) => [
    el('h2', { class: k }, iconSpan(k), title, el('small', {}, hint)),
    list.length ? el('div', { class: `cards${big ? ' big' : ''}` }, list.map(savedCard)) : el('div', { class: 'saved-empty' }, empty),
  ];
  const places = filter ? [] : ratings.placeList();
  const label = (k) => (k === 'bando' ? 'Bandos' : state.meta.profiles[k]?.short || state.meta.profiles[k]?.label || k);
  body.replaceChildren(...[
    signedOutBanner(),
    drones.length > 1 ? el('div', { class: 'saved-filter seg small' },
      [null, ...drones].map((k) => el('button', { class: k === filter ? 'on' : '', onclick: () => { state.savedFilter = k; savedPage(); } }, k ? label(k) : 'All'))) : null,
    ...section('fav', 'Favourites', 'the ones you love', favs, true, 'No favourites yet. Press the heart on a spot or bando you love.'),
    ...section('want', 'Want to go', 'your list to try', want, false, 'Nothing here yet. Press Want to go on any spot or bando to keep it here.'),
    ...section('been', 'Been here', 'flown it', been, false, 'Once you\'ve flown somewhere, press Been here and it moves here.'),
    places.length ? el('h2', {}, 'Your places', el('small', {}, 'points you saved off the map')) : null,
    places.length ? el('div', { class: 'cards' }, places.map((pl) => el('button', { class: 'card', onclick: () => { closePage(); setHash('', false); openPlace(pl); } },
      el('div', { class: 'cimg' }, svgIcon('pin', 'card-ico')),
      el('div', { class: 'cbody' }, el('div', { class: 'ctitle' }, pl.name),
        el('div', { class: 'csub' }, [pl.note, state.me && pl.ll ? metres(haversine(state.me, pl.ll)) : null].filter(Boolean).join(' · ') || 'Your place'))))) : null,
  ].filter(Boolean));
  watchThumbs($('#page'), body);
  document.title = 'Saved · FPV Spot Finder';
}

function iconSpan(k) {
  const s = el('span', { class: 'sv-ico' });
  s.innerHTML = savedIcon(k);
  return s;
}

const SAVED_MOVED_M = 150;

function nearestSpot(feats, ll, maxM) {
  if (!Array.isArray(ll)) return undefined;
  let best, bd = maxM;
  for (const g of feats) {
    const d = haversine(ll, g.geometry.coordinates);
    if (d <= bd) { bd = d; best = g; }
  }
  return best;
}

// a saved spot that's dropped out of the ranking still opens as a place on the map
function openSavedOnMap(ll) {
  closePage();
  setHash('', false);
  map.flyTo({ center: ll, zoom: Math.max(map.getZoom(), 15), essential: true, duration: 900 });
}

function savedEntry(k, item) {
  const i = k.indexOf('/');
  const key = k.slice(0, i), id = k.slice(i + 1);
  const list = savedList(item);
  if (isBuiltId(id) && state.meta.profiles[key]) {
    // a built spot (b<id>) or one shared with you (s<token>): it opens by its id, never "the nearest spot"
    const f = builtSpots.get(k);
    return { k, key, id, item, list, f: f || { properties: {} }, title: item.title || f?.properties.title || 'Built spot',
      kind: id.startsWith('s') ? 'Shared' : 'Built', score: f?.properties.score, preview: null, thumbUrl: f?.properties.preview?.url || null,
      ll: item.ll || f?.geometry.coordinates,
      open: () => { closePage(); setHash(`${key}.${id}`, true); openFromHash(); } };
  }
  if (key === 'bando') {
    const f = findBando(id);
    return { k, key, id, item, list, f, title: item.title || f?.properties.n || f?.properties.k || 'Bando', kind: 'Bando',
      open: () => navigate(`#/bando/${id}`), preview: f?.properties.p, ll: item.ll || f?.geometry.coordinates };
  }
  const prof = state.meta.profiles[key];
  if (!prof) return null;
  const feats = state.spots[key]?.features || [];
  // A re-score moves a spot to a neighbouring grid cell, which changes its id: open the one that's there now.
  const f = feats.find((g) => g.properties.id === id) || nearestSpot(feats, item.ll, SAVED_MOVED_M);
  return { k, key, id, item, list, f, title: item.title || f?.properties.title || id, kind: prof.short || prof.label,
    score: f?.properties.score, open: () => navigate(`#/spot/${key}/${f?.properties.id || id}`), preview: f?.properties.preview, ll: item.ll || f?.geometry.coordinates };
}

function savedCard(e) {
  const when = e.list === 'been' && e.item.been_t ? `flown ${new Date(e.item.been_t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : null;
  const sub = [state.me && e.ll ? `${metres(haversine(state.me, e.ll))} away` : null, e.f?.properties.locality, when,
    e.f ? null : 'not in the latest ranking'].filter(Boolean).join(' · ');
  const open = e.f ? e.open : e.ll ? () => openSavedOnMap(e.ll) : null;
  return el('button', { class: 'card', onclick: open, disabled: !open, title: e.f ? `Open ${e.title}` : open ? `Show ${e.title} on the map` : '' },
    el('div', { class: 'cimg' },
      e.thumbUrl || e.preview ? el('img', { alt: '', 'data-thumb': e.thumbUrl || `${BASE}/${e.preview.file}`, decoding: 'async' })
        : e.picture?.() || iconSpan(e.item.fav ? 'fav' : e.list || 'want'),
      el('span', { class: 'ckind' }, e.kind),
      e.score != null ? el('span', { class: 'cscore', style: `--c:${scoreColour(e.score)}` }, e.score) : null),
    el('div', { class: 'cbody' },
      el('div', { class: 'ctitle' }, e.title, ...savedMarks(e.item)),
      sub ? el('div', { class: 'csub' }, sub) : null));
}

function signedOutBanner() {
  if (SANDBOXED || !canAccount() || signedInAs()) return null;
  return el('div', { class: 'saved-banner' },
    el('span', {}, 'These are kept on this device. Sign in to keep them on your phone and computer too.'),
    el('button', { class: 'btn', onclick: () => openAccount() }, 'Sign in'));
}

// ---------------------------------------------------------------- My spots (#/me): built, saved, your lines

async function mySpotsPage() {
  await Promise.race([serverReady, new Promise((r) => setTimeout(r, 5000))]);
  const savedProfiles = [...new Set(Object.keys(ratings.saved).map((k) => k.slice(0, k.indexOf('/'))).filter((k) => k !== 'bando' && state.meta.profiles?.[k]))];
  await Promise.all([
    ...savedProfiles.map((k) => ensureProfile(k)),
    hasBandos() && Object.keys(ratings.saved).some((k) => k.startsWith('bando/')) ? loadBandos() : null,
    loadMyBuilds(),
  ].filter(Boolean));
  const { renderMySpots } = await import('./myspots.js');
  if (location.hash !== '#/me') return;
  showPage();
  setTab('saved');
  const back = el('button', { class: 'icon-btn', 'aria-label': 'Back to the map', title: 'Back to the map', onclick: pageBack });
  back.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/></svg>';
  const toMap = () => { closePage(); setHash('', false); };
  state.page = renderMySpots({
    head: $('#page-head'), body: $('#page-body'), back, meta: state.meta,
    savedEntries: () => Object.entries(ratings.saved).map(([k, it]) => savedEntry(k, it)).filter(Boolean).sort((a, b) => (b.item.t || 0) - (a.item.t || 0)),
    savedCard,
    regionName: regionName(REGION),
    otherSaved: otherRegionSaves,
    drone: () => state.profile,
    openBuilt: (b, drone) => openBuilt(b, { drone }),
    openCard: (b) => { toMap(); import('./buildui.js').then((m) => { buildUi = m; m.openCard(buildCtx(), b); }); },
    goMap: toMap,
    needsAccount: () => hasFeature('builds') && canAccount() && !signedInAs(),
    canBuild: () => hasFeature('builds') && !(canAccount() && !signedInAs()),
    openAccount: () => openAccount(),
    share: (b, redraw) => shareControls(b, redraw),
    lineHome: (profile, centre) => {
      const f = nearestSpot(state.spots[profile]?.features || [], centre, SAVED_MOVED_M);
      return f ? { id: f.properties.id, title: f.properties.title } : null;
    },
    openLine: async (profile, centre, where) => {
      toMap();
      if (where) {
        if (profile !== state.profile) await setProfile(profile);
        select(where.id, true);
      } else map?.flyTo({ center: centre, zoom: 16, essential: true });
    },
  });
  document.title = 'My spots · FPV Spot Finder';
}

const regionName = (key) => national?.regions?.[national.index.get(key)]?.name
  || (key === REGION ? state.meta?.region?.name : null) || key.replace(/(^|-)(\w)/g, (_, d, c) => (d ? ' ' : '') + c.toUpperCase());

// Saved spots of the regions that aren't open (each region keeps its own in fpvspots:<region>:saved).
// Listed spots get their score and picture from that region's published spot file (fetched only when
// there's something saved there); they open by switching region.
async function otherRegionSaves() {
  const regions = [];
  for (let i = 0; i < localStorage.length; i++) {
    const m = /^fpvspots:(.+):saved$/.exec(localStorage.key(i) || '');
    if (m && m[1] !== REGION && /^[\w-]+$/.test(m[1])) regions.push(m[1]);
  }
  const files = new Map();
  const spotsOf = (r, drone) => {
    const k = `${r}/${drone}`;
    if (!files.has(k)) {
      files.set(k, Promise.race([
        fetch(`${DATA}/${r}/spots_${drone}.geojson`).then((res) => (res.ok ? res.json() : null)),
        new Promise((ok) => setTimeout(() => ok(null), 6000)),
      ]).catch(() => null));
    }
    return files.get(k);
  };
  const groups = await Promise.all(regions.sort().map(async (r) => {
    const saved = store(`fpvspots:${r}:saved`, {});
    const entries = await Promise.all(Object.entries(saved || {}).map(async ([k, item]) => {
      const i = k.indexOf('/');
      const key = k.slice(0, i), id = k.slice(i + 1), list = savedList(item);
      const go = (hash) => () => location.assign(`${location.pathname}?region=${encodeURIComponent(r)}#${hash}`);
      const base = { k, key, id, item, list, ll: item.ll, title: item.title || 'Saved spot', f: { properties: {} } };
      if (key === 'bando') return { ...base, kind: 'Bando', open: go(`/bando/${id}`) };
      const prof = state.meta.profiles?.[key];
      if (!prof) return null;
      if (isBuiltId(id)) return { ...base, kind: id.startsWith('s') ? 'Shared' : 'Built', open: go(`${key}.${id}`) };
      const feats = (await spotsOf(r, key))?.features || [];
      const f = feats.find((g) => g.properties.id === id) || (item.ll ? nearestSpot(feats, item.ll, SAVED_MOVED_M) : null);
      return { ...base, kind: prof.short || prof.label, f: f || base.f, title: item.title || f?.properties.title || id,
        score: f?.properties.score, ll: item.ll || f?.geometry.coordinates,
        thumbUrl: f?.properties.preview?.file ? `${DATA}/${r}/${f.properties.preview.file}` : null,
        open: go(`${key}.${f?.properties.id || id}`) };
    }));
    return { region: r, name: regionName(r), entries: entries.filter(Boolean).sort((a, b) => (b.item.t || 0) - (a.item.t || 0)) };
  }));
  return groups.filter((g) => g.entries.length);
}

// a build card's sharing buttons: Share (copies or shares the /s/b/ link) and, once shared, Stop sharing
function shareControls(b, redraw) {
  const shared = !!b.share;
  const link = (t) => new URL(`/s/b/${encodeURIComponent(t)}`, location.origin).href;
  const share = el('button', {
    class: `ms-mini${shared ? ' on' : ''}`, 'aria-label': shared ? 'Shared: copy the link again' : 'Share this spot',
    onclick: async (e) => {
      e.stopPropagation();
      share.disabled = true;
      const { builds } = await import('./builds.js');
      const t = b.share || (await builds.share(b.id))?.token;
      share.disabled = false;
      if (!t) return toast('Can\u2019t share it right now.');
      try {
        if (navigator.share) await navigator.share({ title: `${b.name || 'A spot'} (Spotter)`, url: link(t) });
        else { await navigator.clipboard.writeText(link(t)); toast('Link copied'); }
      } catch { /* closed */ }
      if (!b.share) redraw();
    },
  }, shared ? 'Shared' : 'Share');
  if (!shared) return share;
  const stop = el('button', {
    class: 'ms-mini',
    onclick: async (e) => {
      e.stopPropagation();
      if (!confirm('Stop sharing? The link will stop working for everyone who has it.')) return;
      stop.disabled = true;
      const { builds } = await import('./builds.js');
      await builds.unshare(b.id);
      redraw();
    },
  }, 'Stop sharing');
  return el('span', { class: 'ms-share' }, share, stop);
}

// the header's My spots button, once the server says builds are on
function addMySpotsButton() {
  if (!hasFeature('builds') || $('#btn-me')) return;
  const b = el('button', { id: 'btn-me', class: 'sp-btn sp-btn-ghost sp-btn-sm tb-btn', title: 'My spots: what you\u2019ve built, saved and drawn', 'aria-label': 'My spots' },
    el('span', { class: 'tb-me-ico', html: svgMarkup('spark') }), el('span', { class: 'lbl' }, 'My spots'));
  b.addEventListener('click', () => (location.hash === '#/me' ? pageBack() : navigate('#/me')));
  $('#btn-saved')?.after(b);
}

// ---------------------------------------------------------------- account and flights as pages

// The server module hands its account, sign-in and flight-log views here, so they're pages
// (#/account, #/flights) with Back, not boxes over the map.
const pageHost = {
  isOpen: (view) => !$('#page').hidden && location.hash.startsWith(`#/${view}`),
  close: () => {
    closePage();
    setHash('', false);
  },
  show(view, nodes) {
    const target = `#/${view}`;
    if (!location.hash.startsWith(target)) {
      const depth = history.state?.depth || 0;
      try {
        history.pushState({ page: true, depth: depth + 1 }, '', location.pathname + location.search + target);
      } catch { /* some embeds refuse history changes */ }
    }
    showPage();
    setTab('account');
    const h2 = nodes[0]?.tagName === 'H2' ? nodes.shift() : null;
    const back = el('button', { class: 'icon-btn', 'aria-label': 'Back to the map', title: 'Back to the map', onclick: pageBack });
    back.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z"/></svg>';
    const title = h2?.textContent.replace(/^👤\s*/, '') || (view === 'flights' ? 'Your flights' : 'Account');
    const signedIn = view === 'account' && signedInAs();
    $('#page-head').replaceChildren(back, el('div', { class: 'sh-main' }, el('div', { class: 'sh-title' }, title),
      el('div', { class: 'sh-sub' }, signedIn ? 'Your account' : view === 'flights' ? 'Where and when you\'ve flown' : 'Keep your saved spots on every device')));
    const body = $('#page-body');
    body.classList.add('prose', 'acct-page');
    const card = el('div', { class: `acct-card${signedIn || view === 'flights' ? ' wide' : ''}` }, ...nodes);
    body.replaceChildren(...[
      signedIn ? yourStuff() : null,
      card,
      view === 'account' ? appearanceBox() : null,
    ].filter(Boolean));
    document.title = `${title} · FPV Spot Finder`;
    card.querySelector('input')?.focus({ preventScroll: true });
  },
};

// at the top of the account page: what you've got, each a way in
function yourStuff() {
  const saved = Object.values(ratings.saved);
  const n = (k) => saved.filter((it) => (k === 'fav' ? it.fav : savedList(it) === k)).length;
  const tile = (k, num, label, go) => {
    const b = el('button', { class: `stuff ${k}`, onclick: go }, iconSpan(k), el('b', {}, num), el('span', {}, label));
    return b;
  };
  return el('div', { class: 'stuff-row' },
    tile('fav', n('fav'), 'favourites', () => navigate('#/saved')),
    tile('want', n('want'), 'want to go', () => navigate('#/saved')),
    tile('been', n('been'), 'been here', () => navigate('#/saved')),
    el('button', { class: 'stuff flights', onclick: () => navigate('#/flights') }, svgIcon('fly', 'sv-ico'), el('b', {}, 'Flight log'), el('span', {}, 'your flights')));
}

function appearanceBox() {
  const pref = themePref();
  const seg = el('div', { class: 'seg small' }, [['system', 'Match my device'], ['light', 'Light'], ['dark', 'Dark']].map(([k, label]) =>
    el('button', { class: pref === k ? 'on' : '', onclick: () => { setTheme(k); route(); } }, label)));
  return el('div', { class: 'box' }, el('h4', {}, 'Appearance'), seg);
}
