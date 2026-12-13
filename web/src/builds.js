// Build a spot: the /api/builds client (contract in docs/superpowers/specs/2026-12-12-stand-build-myspots-design.md)
// and the small pure helpers the UI needs. Loaded on demand (buildui.js, myspots.js); nothing here is in
// the first-load bundle.

const KEY = 'fpvspots:server-key';
export const STEP_LABELS = ['Reading the laser scan', 'Finding trees, walls and gaps', 'Checking the rules', 'Scoring it', 'Planning a line'];
export const POLL_MS = 1500;
export const CHANGED = 'fpvspots:builds-changed';

const apiUrl = (path) => new URL(`api/${path}`, (globalThis.location?.href || 'http://localhost/').split('#')[0]).href;
function key() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
}

// One request: { status, data } for every answer the contract defines (errors included), throws only when
// the network fails. FastAPI may wrap a body in { detail }, so that's unwrapped.
async function req(path, { method = 'GET', body, auth = true, timeout = 15000 } = {}) {
  const headers = {};
  const k = auth ? key() : null;
  if (k) headers.Authorization = `Bearer ${k}`;
  if (body) headers['Content-Type'] = 'application/json';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(apiUrl(path), { method, headers, body: body && JSON.stringify(body), signal: ctl.signal });
    let data = res.status === 204 ? null : await res.json().catch(() => null);
    if (data && data.detail && typeof data.detail === 'object' && !Array.isArray(data.detail)) data = data.detail;
    return { status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

const changed = (detail) => { try { globalThis.dispatchEvent?.(new CustomEvent(CHANGED, { detail })); } catch { /* no window */ } };

let listCache = null;
export const builds = {
  // { credits, regions, builds } or null (signed out, API down); cached for a few seconds
  async list({ fresh = false } = {}) {
    if (!fresh && listCache && Date.now() - listCache.t < 8000) return listCache.v;
    if (!key()) return null;  // no profile key yet (first visit, before /api/sync): the API would only say 401
    const r = await req('builds').catch(() => ({ status: 0 }));
    const v = r.status === 200 ? r.data : null;
    listCache = v ? { t: Date.now(), v } : null;
    return v;
  },
  // { status, ...body }: 201/200 build, 409 existing, 402 no credits, 422 outside, 429 one running, 401 sign in
  async create(lat, lon, drone = null) {
    const r = await req('builds', { method: 'POST', body: drone ? { lat, lon, drone } : { lat, lon } });
    listCache = null;
    if (r.status === 200 || r.status === 201) changed({ id: r.data?.id });
    return { status: r.status, ...(r.status < 300 ? { build: r.data } : r.data || {}) };
  },
  async get(id) {
    const r = await req(`builds/${encodeURIComponent(id)}`);
    return r.status === 200 ? r.data : null;
  },
  async remove(id) {
    const r = await req(`builds/${encodeURIComponent(id)}`, { method: 'DELETE' });
    listCache = null;
    changed({ id, removed: true });
    return r.status === 204 || r.status === 200 || r.status === 404;
  },
  async share(id) {
    const r = await req(`builds/${encodeURIComponent(id)}/share`, { method: 'POST' });
    listCache = null;
    if (r.status === 200) changed({ id, share: r.data?.token });
    return r.status === 200 ? r.data : null;
  },
  async unshare(id) {
    const r = await req(`builds/${encodeURIComponent(id)}/share`, { method: 'DELETE' });
    listCache = null;
    changed({ id, share: null });
    return r.status === 204 || r.status === 200;
  },
  // someone's shared build, by its token: the Build, or null when unknown or no longer shared
  async shared(token) {
    const r = await req(`shared/${encodeURIComponent(token)}`, { auth: false });
    return r.status === 200 ? { ...r.data, shared: true, share: r.data?.share || token } : null;
  },
  // Poll one build every 1.5 s while the page is visible, until it's ready or failed. cb(build) on every
  // answer. Returns stop().
  watch(id, cb, { every = POLL_MS, doc = globalThis.document } = {}) {
    let stopped = false, timer = null, busy = false;
    const tick = async () => {
      timer = null;
      if (stopped) return;
      if (doc?.hidden) return;                      // picked up again by visibilitychange
      busy = true;
      const b = await builds.get(id).catch(() => undefined);
      busy = false;
      if (stopped) return;
      if (b) cb(b);
      if (b === null) return cb({ id, status: 'gone' });
      if (b && (b.status === 'ready' || b.status === 'failed')) {
        changed({ id, status: b.status });
        return stop();
      }
      timer = setTimeout(tick, every);
    };
    const onVis = () => { if (!doc.hidden && !timer && !busy && !stopped) tick(); };
    doc?.addEventListener?.('visibilitychange', onVis);
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      timer = null;
      doc?.removeEventListener?.('visibilitychange', onVis);
    };
    tick();
    return stop;
  },
};

// ---------- pure helpers

// "in 5 h 12 min", "in 40 min", "soon"
export function waitText(sec) {
  if (!(sec > 0)) return 'soon';
  const h = Math.floor(sec / 3600), m = Math.ceil((sec % 3600) / 60);
  if (h && m === 60) return `in ${h + 1} h`;
  if (h) return m ? `in ${h} h ${m} min` : `in ${h} h`;
  return `in ${Math.max(1, m)} min`;
}

export function creditsText(c) {
  if (!c) return '';
  if (c.left > 0) return `${c.left} left`;
  return `${c.daily || 2} more ${waitText(c.next_in_s)}`;
}

// Is the point inside one of the processed regions' boxes? The region, or null.
export function regionAt(regions, lat, lon) {
  return (regions || []).find((r) => {
    const [w, s, e, n] = r.bbox_lonlat || [];
    return lon >= w && lon <= e && lat >= s && lat <= n;
  }) || null;
}

// Each step: 'done', 'now' or 'next' (or 'failed' where a failed build stopped).
export function stepStates(b) {
  const n = STEP_LABELS.length, step = Math.max(0, Math.min(n - 1, b?.step ?? 0));
  return STEP_LABELS.map((_, i) => {
    if (b?.status === 'ready') return 'done';
    if (b?.status === 'queued') return 'next';
    if (b?.status === 'failed') return i < step ? 'done' : i === step ? 'failed' : 'next';
    return i < step ? 'done' : i === step ? 'now' : 'next';
  });
}

// A built spot as a GeoJSON Feature the spot sheet can open: the build's feature for that drone with its
// details and 3D model folded into the properties, like a listed spot after its details have loaded.
// The model's image address carries its own secret (?t=...), so it is used exactly as the server gives it.
export function builtFeature(b, drone) {
  const part = b?.spots?.[drone];
  if (!part?.feature) return null;
  const f = JSON.parse(JSON.stringify(part.feature));
  const p = Object.assign(f.properties, part.detail || {});
  p.id = b.shared ? `s${b.share}` : b.id;
  p.built = true;
  p.build = { id: b.id, share: b.share || null, shared: !!b.shared, by: b.by ?? null, name: b.name, created: b.created, region: b.region };
  if (!p.title) p.title = b.name || 'Your spot';
  const m = part.model;
  if (m) {
    if (m.preview?.file) p.preview = { ...m.preview, url: new URL(m.preview.file, (globalThis.location?.href || 'http://localhost/').split('#')[0]).href };
    if (m.lines?.length) p.lines = m.lines;
    p.line = m.line || m.lines?.[0] || p.line || null;
  }
  return f;
}

// Plain reasons a spot scores low, from its stats, rules and what it lacks. Prefers the builder's own.
export function lowReasons(p) {
  for (const own of [p?.built_notes, p?.reasons]) if (Array.isArray(own) && own.length) return own.slice(0, 4);
  const s = p?.stats || {}, out = [];
  if (s.water_pct >= 40) out.push(`Mostly water (${s.water_pct}%)`);
  if (s.tree_pct >= 55) out.push(`Mostly trees (${s.tree_pct}%), little room to fly`);
  if (s.bld_pct >= 40) out.push(`Mostly buildings (${s.bld_pct}%)`);
  if (s.open_pct != null && s.open_pct < 20 && !(s.water_pct >= 40)) out.push(`Little open space (${s.open_pct}% open)`);
  if (p?.legal?.a3_clear_pct === 0 && /A3/.test(p?.profile || 'freestyle5')) out.push('Too close to houses, roads or a park for an A3 quad');
  if ((p?.legal?.flags || []).length) out.push(p.legal.flags[0]);
  if (!s.gaps && !s.lone_trees && !(s.edge_m > 150)) out.push('Nothing to fly round: no gaps, lone trees or edges');
  if (s.lidar_pct != null && s.lidar_pct < 50) out.push('Only part of it has a laser scan, so heights are guessed');
  return out.slice(0, 4);
}

// The drone a shared build is best for (highest score), which its share card shows.
export function bestDrone(b) {
  let best = null, top = -Infinity;
  for (const [d, part] of Object.entries(b?.spots || {})) {
    const sc = part?.feature?.properties?.score ?? -1;
    if (sc > top) { top = sc; best = d; }
  }
  return best;
}
