// The spot card: sticky header, 1-line Instant Verdict Strip, Hero 3D LiDAR stage,
// consolidated 3-button primary action bar, and in-drawer segmented tabs (Overview | Rules & Weather | Log & Notes).
import { el, metres, compass, scoreColour, SANDBOXED } from './util.js';
import { savedList } from './ratings.js';
import { goldenSun, sunBox, sunTimes, nowConditions, weatherBox } from './conditions.js';
import { flightBox, fetchModel, spotReviews, signedInAs, openAccount, canAccount, spotShareUrl, spotFlags, sendSpotFlag, hasServer } from './server.js';
import { svgIcon, svgMarkup } from './icons.js';

const NICE = {
  gaps: 'Gaps', lone: 'Lone trees', edges: 'Tree lines / edges', space: 'Open space', mix: 'Obstacle mix',
  vertical: 'Tall stuff', relief: 'Slopes / drops', bando: 'Bando nearby', water: 'Water', bridge: 'Bridge / viaduct',
  architecture: 'Architecture', trees: 'Trees', under: 'Under-canopy space', landmark: 'Landmark', plaza: 'Plazas',
  hero: 'Big landmark to fly round',
  busy: 'Busy (minus)', hazard: 'Masts / cranes (minus)', crowds: 'Crowds (minus)', wet: 'Mostly water (minus)',
  permission: 'Owner permission (minus)',
};

const ico = (k) => svgIcon(k, 'ico');
const BACK_ICON = svgMarkup('back');
const STEP_ICON = svgMarkup('step');

let activeDrawerTab = 'overview';

export function spotArchetype(p, a3) {
  const kinds = p.kinds || [];
  const s = p.stats || {};
  const moves = p.line?.moves || [];
  if (moves.some((m) => m[0] === 'arch') || kinds.includes('bridge') || (s.bridge_m != null && s.bridge_m <= 160)) {
    return { label: 'VIADUCT', cls: 'arch-bridge' };
  }
  if (s.bando_m != null && s.bando_m <= 250) {
    return { label: 'BANDO NEARBY', cls: 'arch-bando' };
  }
  if (kinds.includes('coast') || kinds.includes('beach')) {
    return { label: 'COASTAL', cls: 'arch-water' };
  }
  if (kinds.includes('hero') || kinds.includes('landmark')) {
    return { label: 'LANDMARK', cls: 'arch-amber' };
  }
  if (moves.length >= 3 || (a3 ? (s.gaps ?? 0) >= 25 : (s.gaps_whoop ?? 0) >= 12)) {
    return { label: 'GAP RUN', cls: 'arch-gap' };
  }
  if ((s.lone_trees ?? 0) >= 10) {
    return { label: 'LONE TREES', cls: 'arch-amber' };
  }
  if (kinds.includes('edges') || kinds.includes('under')) {
    return { label: 'WOODLAND', cls: 'arch-ok' };
  }
  if (p.park || kinds.includes('park')) {
    return { label: 'PARK', cls: 'arch-ok' };
  }
  return null;
}

export function missionTag(p, a3) {
  const s = p.stats || {};
  const moves = p.line?.moves || [];
  const kinds = p.kinds || [];
  if (moves.some((m) => m[0] === 'arch')) return 'Viaduct Arch Weave';
  if (p.shot?.kind === 'pass') return p.shot.along === 'top' ? 'Coastal Cliff Pass' : 'Bridge Deck Pass';
  if (p.shot?.kind === 'orbit') return `Orbit: ${p.shot.subject || 'Landmark'}`;
  if (s.bando_m != null && s.bando_m <= 220) return `Bando Run · ${metres(s.bando_m)}`;
  const g = a3 ? (s.gaps ?? 0) : (s.gaps_whoop ?? 0);
  if (moves.length >= 3 && g >= 12) return `${g}-Gap Flow Line`;
  if (g >= 30) return `${g}-Gap Woodland Run`;
  if ((s.lone_trees ?? 0) >= 12) return `${s.lone_trees} Lone Trees to Orbit`;
  if ((s.max_height_m ?? 0) >= 20 && (s.relief_m ?? 0) >= 10) return `${Math.round(s.max_height_m)} m Drop & Dive`;
  if (kinds.includes('coast') || kinds.includes('beach')) return 'Coastal Flight Line';
  if (p.park || kinds.includes('park')) return 'Open Park Line';
  return `${Math.round(s.max_height_m || 12)} m Feature Spot`;
}

export function legalBadge(p, a3, big = false) {
  const L = p.legal;
  if (!L) return null;
  const cls = big ? ' big' : '';
  if (!a3) {
    return (L.flags || []).length
      ? el('span', { class: `badge part${cls}`, title: L.flags.join(' · ') }, 'A1 · check owner')
      : el('span', { class: `badge ok${cls}`, title: L.summary }, 'A1 ok');
  }
  const pct = L.a3_clear_pct ?? 0;
  if (pct >= 90) return el('span', { class: `badge ok${cls}`, title: L.summary }, big ? 'A3-clear for the 5"' : 'A3 clear');
  if (pct >= 30) return el('span', { class: `badge part${cls}`, title: L.summary }, big ? `Partly A3-clear (${pct}%)` : `A3 ${pct}%`);
  return el('span', { class: `badge no${cls}`, title: L.summary }, big ? 'Not A3: sub-250 g only' : 'Sub-250');
}

function verdictStrip(p, a3, lon, lat, profile) {
  const L = p.legal || {};
  const pct = L.a3_clear_pct ?? 0;
  let legalText = '–', legalCls = 'no';
  if (!a3) {
    const fl = (L.flags || []).length;
    legalText = fl ? 'A1 · owner' : 'A1 OK';
    legalCls = fl ? 'part' : 'ok';
  } else if (pct >= 90) {
    legalText = 'A3 CLEAR';
    legalCls = 'ok';
  } else if (pct >= 30) {
    legalText = `A3 ${pct}%`;
    legalCls = 'part';
  } else {
    legalText = 'SUB-250';
    legalCls = 'no';
  }

  const st = sunTimes(lon, lat);
  const hm = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const now = Date.now();
  const goldenVal = now < st.goldenMorningEnd.getTime() ? `${hm(st.sunrise)} AM` : hm(st.goldenEveningStart);

  const t = p.takeoff;
  let accessVal = 'Check map';
  if (t) {
    const kind = { public: 'Park', beach: 'Beach', farm: 'Farm' }[t.on] || 'Open';
    accessVal = `${kind} · ${metres(t.path_m)}`;
  } else if (p.stats?.remote_m != null) {
    accessVal = `${metres(p.stats.remote_m)} walk`;
  }

  const windVal = el('b', { class: 'vs-val' }, SANDBOXED ? 'Offline' : '…');
  const windCell = el('div', { class: 'vs-cell', title: 'Live wind & flyability' },
    el('span', { class: 'vs-lbl' }, 'Wind'), windVal);

  if (!SANDBOXED) {
    nowConditions(lon, lat, profile).then((w) => {
      if (!windCell.isConnected) return;
      windVal.textContent = `${Math.round(w.wind)} mph ${w.cls.toUpperCase()}`;
      windCell.classList.add(`vs-${w.cls}`);
    }).catch(() => {
      if (windCell.isConnected) windVal.textContent = '–';
    });
  }

  return el('div', { class: 'verdict-strip' },
    el('div', { class: `vs-cell vs-${legalCls}`, title: L.summary || '' },
      el('span', { class: 'vs-lbl' }, 'Rules'), el('b', { class: 'vs-val' }, legalText)),
    windCell,
    el('div', { class: 'vs-cell', title: `Sunrise ${hm(st.sunrise)} · Sunset ${hm(st.sunset)}` },
      el('span', { class: 'vs-lbl' }, 'Golden hr'), el('b', { class: 'vs-val' }, goldenVal)),
    el('div', { class: 'vs-cell', title: t ? `Nearest path ${metres(t.path_m)} · parking ${metres(t.parking_m)}` : '' },
      el('span', { class: 'vs-lbl' }, 'Access'), el('b', { class: 'vs-val' }, accessVal)));
}

function tiles(s, a3) {
  const out = [];
  const add = (v, label) => out.push(el('div', { class: 'tile' }, el('b', {}, v), el('span', {}, label)));
  if (!a3) add(s.gaps_whoop, s.gaps_whoop === 1 ? 'whoop gap' : 'whoop gaps');
  else add(s.gaps, s.gaps === 1 ? 'gap' : 'gaps');
  add(s.lone_trees, s.lone_trees === 1 ? 'lone tree' : 'lone trees');
  add(metres(s.edge_m), 'of edges');
  add(`${s.open_pct}%`, 'open');
  add(`${s.tree_pct}%`, 'trees');
  add(`${Math.round(s.max_height_m)} m`, 'tallest');
  if (s.bld_pct) add(`${s.bld_pct}%`, 'buildings');
  if (s.relief_m >= 8) add(`${Math.round(s.relief_m)} m`, 'of drop');
  if (s.water_m < 300) add(metres(s.water_m), 'to water');
  if (s.bando_m < 400) add(metres(s.bando_m), 'to a bando');
  if (s.bridge_m < 400) add(metres(s.bridge_m), 'to a bridge');
  if (s.hazard_m < 150) add(metres(s.hazard_m), 'to a mast/crane');
  return el('div', { class: 'tiles' }, out);
}

function compBars(comps, meta, profile) {
  const w = meta.profiles[profile].weights;
  const rows = Object.keys(w)
    .filter((k) => comps[k] != null)
    .sort((a, b) => Math.abs(w[b] * comps[b]) - Math.abs(w[a] * comps[a]));
  return el('div', { class: 'comp-grid' },
    rows.flatMap((k) => [
      el('span', {}, NICE[k] || k),
      el('span', { class: `comp-bar${w[k] < 0 ? ' neg' : ''}`, title: `${Math.round(comps[k] * 100)}% · weight ${w[k]}` },
        el('i', { style: `width:${Math.round(comps[k] * 100)}%` })),
    ]));
}

function whyList(p) {
  if (Array.isArray(p.why) && p.why.length) {
    return el('ul', { class: 'why' }, p.why.slice(0, 6).map((w) => (typeof w === 'string'
      ? el('li', {}, w, el('span'))
      : el('li', {}, w.text, el('span', { class: 'pts' }, w.pts != null ? `${w.pts > 0 ? '+' : ''}${Math.round(w.pts)}` : '')))));
  }
  if (p.drivers?.length) return el('ul', { class: 'why' }, p.drivers.map((d) => el('li', {}, d, el('span'))));
  return null;
}

function legalBox(p, a3, cat) {
  const L = p.legal;
  const flags = L.flags || [];
  const pct = L.a3_clear_pct ?? 0;
  const tone = a3 ? (pct >= 90 ? 'ok' : pct >= 30 ? 'warn' : 'bad') : 'ok';
  return el('div', { class: 'box' },
    el('h4', {}, `Can you fly it? · ${cat}`),
    el('div', { class: 'legal-status' }, el('span', { class: tone }, tone === 'ok' ? '✓' : '!'), el('span', {}, L.summary)),
    flags.length ? el('ul', { class: 'legal-flags' }, flags.map((f) => el('li', {}, f))) : null,
    el('p', { class: 'muted small', style: 'margin-top:8px' },
      'This is a place worth a look, not a permission. In goggles you need a spotter. Check the ',
      el('a', { href: 'https://dronesafetymap.co.uk/', target: '_blank', rel: 'noopener' }, 'drone safety map'),
      ' and the ', el('a', { href: 'https://register-drones.caa.co.uk/drone-code', target: '_blank', rel: 'noopener' }, 'Drone Code'),
      ' before you go.'));
}

export const BANDO_STATE = { 1: (h) => `still standing, ${Math.round(h)} m`, 0: () => 'little left', '-1': () => 'not checked' };
function bandoBox(nearBandos, onBando, radiusM) {
  if (!nearBandos) return null;
  const box = el('div', { class: 'box', hidden: true });
  nearBandos().then((list) => {
    if (!list.length) return;
    box.replaceChildren(el('h4', {}, 'Bandos nearby'),
      el('ul', { class: 'bando-near' }, list.map(({ f, d }) => {
        const b = f.properties;
        const gap = d - radiusM - Math.sqrt((b.a || 0) / Math.PI);
        return el('li', {},
          el('button', { class: 'linklike', title: 'Show it on the map', onclick: () => onBando(f) }, b.n || b.k),
          el('div', { class: 'muted small' }, [b.n ? b.k : null, BANDO_STATE[b.s](b.h), b.m ? 'protected site' : null, gap < 25 ? 'in the spot' : `${metres(gap)} from the spot`]
            .filter(Boolean).join(' · ')));
      })));
    box.hidden = false;
  });
  return box;
}

function takeoffBox(p) {
  const t = p.takeoff;
  if (!t) return null;
  const d = Math.hypot(t.dx, t.dy);
  const where = d < 30 ? 'right by the pin' : `${metres(d)} ${compass(t.dx, t.dy)} of the pin`;
  const named = t.on_name ? ` (${t.on_name})` : '';
  const on = {
    public: `It's on public open space${named}. Many parks' byelaws ban flying models, so check first.`,
    beach: `It's on the beach${named}.`,
    farm: "It's farmland: ask the farmer before you take off.",
  }[t.on] || '';
  return el('div', { class: 'box' },
    el('h4', {}, 'Getting there'),
    el('p', {}, `Suggested take-off ${where} (the volt-green dot).${on ? ` ${on}` : ''}`),
    el('p', { class: 'muted small' }, `Nearest path ${metres(t.path_m)} · nearest car park ${metres(t.parking_m)}.`),
    el('div', { class: 'links' },
      el('a', { href: `https://www.google.com/maps/dir/?api=1&destination=${t.lat},${t.lon}`, target: '_blank', rel: 'noopener' }, 'Directions to the take-off')));
}

export function renderSpot({ head, body, spot, meta, profile, ratings, base, isSeed = false, total, nav, nearBandos, onRate, onLike, onBack, onNote, onBando, onSave, compact = false, autoPlay = false, detailsReady = null, onOpen, backLabel = 'Back to the list' }) {
  const p = spot.properties;
  const [lon, lat] = spot.geometry.coordinates;
  let rating = ratings.get(profile, p.id);
  const { label, category } = meta.profiles[profile];
  const a3 = /A3/.test(category || '');

  // ---- header
  const back = el('button', { class: 'icon-btn', 'aria-label': backLabel, title: backLabel, onclick: onBack });
  back.innerHTML = BACK_ICON;
  const score = p.score ?? null;
  const step = (fn, prev) => {
    const b = el('button', {
      class: `icon-btn step${prev ? ' prev' : ''}`, disabled: !fn, onclick: fn,
      'aria-label': prev ? 'Previous spot' : 'Next spot', title: prev ? 'Previous spot (←)' : 'Next spot (→)',
    });
    b.innerHTML = STEP_ICON;
    return b;
  };
  const arch = spotArchetype(p, a3);
  head.replaceChildren(back,
    el('div', { class: 'sh-main' },
      el('div', { class: 'sh-title', title: p.title }, p.title),
      el('div', { class: 'sh-sub' },
        arch ? el('span', { class: `arch-pill ${arch.cls}` }, arch.label) : null,
        isSeed ? 'Your spot' : `#${p.rank}${total ? ` of ${total}` : ''} · ${label}`,
        p.locality && !isSeed ? ` · ${p.locality}` : '', p.gridref ? ` · ${p.gridref}` : '')),
    nav ? el('div', { class: 'sh-nav' }, step(nav.prev, true), step(nav.next, false)) : el('span'),
    el('div', { class: 'sh-score', style: `--c:${scoreColour(score ?? 0)};--p:${score ?? 0}`, title: score != null ? `Score ${score} out of 100` : '' },
      el('span', {}, score ?? '–')));

  // ---- top strip: Verdict Strip -> Hero 3D -> Consolidated Action Bar
  const topKids = [];
  if (p.legal) topKids.push(verdictStrip(p, a3, lon, lat, profile));
  else if (p.rules != null || p.taste != null) {
    const badges = [];
    if (p.rules != null) badges.push(el('span', { class: 'badge plain big' }, `Rules ${p.rules}`));
    if (p.taste != null) badges.push(el('span', { class: 'badge plain big' }, `Like your spots ${p.taste}`));
    topKids.push(el('div', { class: 'd-badges' }, badges));
  }

  const p3dHost = el('div');
  topKids.push(p3dHost);

  if (!isSeed) {
    const url = spotShareUrl(profile, p.id);
    const dest = p.takeoff ? `${p.takeoff.lat},${p.takeoff.lon}` : `${lat},${lon}`;
    const saveWrap = compactSaveControl(ratings, profile, p.id, { title: p.title, ll: [lon, lat] }, onSave);
    const shareBtn = el('button', {
      class: 'act-pri',
      onclick: async () => {
        try {
          if (navigator.share) await navigator.share({ title: `${p.title} (FPV spot)`, url });
          else {
            await navigator.clipboard.writeText(url);
            shareBtn.lastChild.textContent = 'Copied';
            setTimeout(() => { if (shareBtn.isConnected) shareBtn.lastChild.textContent = 'Share'; }, 1600);
          }
        } catch { /* share closed */ }
      },
    }, ico('share'), el('span', {}, 'Share'));

    topKids.push(el('div', { class: 'actions-primary' },
      saveWrap.btn,
      el('a', { class: 'act-pri', href: `https://www.google.com/maps/dir/?api=1&destination=${dest}`, target: '_blank', rel: 'noopener' },
        ico('go'), el('span', {}, 'Directions')),
      SANDBOXED ? null : shareBtn));
    topKids.push(saveWrap.tray);

    const rate = (v) => {
      rating = rating === v ? 0 : v;
      up.classList.toggle('on', rating > 0);
      down.classList.toggle('on', rating < 0);
      up.setAttribute('aria-pressed', String(rating > 0));
      down.setAttribute('aria-pressed', String(rating < 0));
      onRate(rating);
    };
    const up = el('button', { class: `act-mini up${rating > 0 ? ' on' : ''}`, 'aria-pressed': String(rating > 0), title: 'Tune My Taste: good spot', onclick: () => rate(1) },
      ico('up'), el('span', {}, 'Good'));
    const down = el('button', { class: `act-mini down${rating < 0 ? ' on' : ''}`, 'aria-pressed': String(rating < 0), title: 'Tune My Taste: not for me', onclick: () => rate(-1) },
      ico('down'), el('span', {}, 'Skip'));
    const sim = el('button', { class: 'act-mini', title: 'List spots most like this one', onclick: onLike },
      ico('similar'), el('span', {}, 'Similar'));
    const fullBtn = compact && onOpen
      ? el('button', { class: 'act-mini', title: 'Open full-page spot view', onclick: onOpen }, ico('expand'), el('span', {}, 'Full page'))
      : null;

    topKids.push(el('div', { class: 'actions-util' }, up, down, sim, fullBtn));
  }

  // ---- content sections
  let lineHost = lineBox(p) || el('div');
  const shot = shotBox(p, lon, lat);
  const why = whyList(p);
  const whyHost = el('div', {},
    why ? el('div', { class: 'muted small', style: 'margin-top:8px' }, 'Why it stands out') : null,
    why);
  const statTiles = p.stats ? tiles(p.stats, a3) : null;
  const nearB = bandoBox(nearBandos, onBando, meta.profiles[profile].radius_m || 0);
  const seeLinks = p.links ? el('div', { class: 'box' },
    el('h4', {}, 'See it for real'),
    el('p', { class: 'muted small' }, 'Geograph has ground-level photos of this 1 km square: often the quickest way to judge a spot.'),
    el('div', { class: 'links' },
      el('a', { href: p.links.geograph, target: '_blank', rel: 'noopener' }, 'Geograph photos'),
      el('a', { href: p.links.streetview, target: '_blank', rel: 'noopener' }, 'Street View'),
      el('a', { href: p.links.satellite, target: '_blank', rel: 'noopener' }, 'Satellite'),
      el('a', { href: p.links.osmaps, target: '_blank', rel: 'noopener' }, 'OS map'))) : null;
  const src = p.stats?.lidar_pct >= 50 ? 'EA LiDAR (1 m)' : 'a 1 m tree-height model and building heights (no LiDAR here yet)';
  const foot = el('div', { class: 'd-foot' }, `Heights from ${src}.`);

  const legalEl = p.legal ? legalBox(p, a3, category) : null;
  const groundEl = !isSeed && hasServer() ? groundCheckBox(p, profile) : null;
  const takeoffEl = takeoffBox(p);
  const wxEl = weatherBox(lon, lat, profile);
  const sunEl = sunBox(lon, lat);
  const breakdownEl = p.components
    ? el('details', { class: 'box' }, el('summary', {}, 'Score breakdown'), compBars(p.components, meta, profile))
    : null;

  const reviewEl = !isSeed ? reviewBox(p, profile, ratings, [lon, lat], onNote) : null;
  const notesEl = !isSeed ? notesBox(p, ratings, onNote) : null;
  const flightEl = !isSeed ? flightBox(spot, profile, onNote) : null;

  if (compact) {
    const overviewPane = el('div', { class: 'tab-pane' },
      lineHost, shot,
      whyHost,
      statTiles, nearB, seeLinks, foot);
    const rulesPane = el('div', { class: 'tab-pane', hidden: true },
      legalEl, groundEl, takeoffEl, wxEl, sunEl, breakdownEl);
    const logPane = el('div', { class: 'tab-pane', hidden: true },
      reviewEl, notesEl, flightEl);

    const tabs = [
      ['overview', 'Overview', overviewPane],
      ['rules', 'Rules & Weather', rulesPane],
      ...(isSeed ? [] : [['log', 'Log & Notes', logPane]]),
    ];
    if (!tabs.some(([k]) => k === activeDrawerTab)) activeDrawerTab = 'overview';

    const tabBar = el('div', { class: 'seg small drawer-tabs', role: 'tablist', 'aria-label': 'Spot details' });
    const setTab = (key) => {
      activeDrawerTab = key;
      [...tabBar.children].forEach((b) => {
        const on = b.dataset.dtab === key;
        b.classList.toggle('on', on);
        b.setAttribute('aria-selected', String(on));
      });
      tabs.forEach(([k, , pane]) => { pane.hidden = k !== key; });
    };
    tabs.forEach(([k, lbl]) => {
      tabBar.append(el('button', { 'data-dtab': k, role: 'tab', onclick: () => setTab(k) }, lbl));
    });
    setTab(activeDrawerTab);

    body.replaceChildren(...topKids.filter(Boolean), tabBar, ...tabs.map(([, , pane]) => pane));
  } else {
    body.replaceChildren(...[
      ...topKids,
      lineHost, shot,
      reviewEl, notesEl, flightEl,
      whyHost,
      statTiles, nearB,
      legalEl, groundEl, takeoffEl, wxEl, sunEl, breakdownEl, seeLinks, foot,
    ].filter(Boolean));
  }

  return load3D();

  function load3D() {
    let preview = null;
    let gone = false;
    const note = (text) => p3dHost.replaceChildren(el('div', { class: 'muted small', style: 'margin:0 0 12px' }, text));
    p3dHost.append(el('div', { class: 'p3d-wrap' }, el('div', { class: 'p3d' }), el('div', { class: 'p3d-tag' }, 'Loading 3D…')));
    const waitDetails = detailsReady
      ? Promise.race([detailsReady.catch(() => null), new Promise((r) => setTimeout(r, 1500))])
      : Promise.resolve();
    const waitSettle = autoPlay ? Promise.resolve() : new Promise((r) => setTimeout(r, 120));
    Promise.all([waitDetails, waitSettle]).then(() => {
      if (gone) return;
      if (!lineHost.classList.contains('line-box')) {
        const box = lineBox(p);
        if (box) { lineHost.replaceWith(box); lineHost = box; }
      }
      if (!whyHost.children.length) {
        const w = whyList(p);
        if (w) whyHost.replaceChildren(el('div', { class: 'muted small', style: 'margin-top:8px' }, 'Why it stands out'), w);
      }
      const model = p.preview
        ? Promise.resolve({ preview: p.preview, url: `${base}/${p.preview.file}` })
        : fetchModel(meta.region?.key, profile, p.id).then((m) => {
          if (!m) return null;
          p.preview = m.preview;
          if (!p.line && m.line) {
            p.line = m.line;
            const box = lineBox(p);
            if (box && !gone) lineHost.replaceWith(box);
            if (box) lineHost = box;
          }
          return { preview: m.preview, url: m.url };
        });
      return Promise.all([model, import('./preview3d.js')]).then(([m, { Preview3D }]) => {
        if (gone) return;
        if (!m) {
          note('No 3D model for this spot yet.');
          return;
        }
        p3dHost.replaceChildren();
        preview = new Preview3D(p3dHost, {
          spot: p, preview: m.preview, center: m.preview.center, profile,
          radiusM: meta.profiles[profile].radius_m, autoPlay,
        });
        return preview.load(m.url);
      });
    }).catch((e) => {
      if (!gone) note(`3D view unavailable (${e.message || e}).`);
    });
    return { dispose: () => { gone = true; preview?.dispose(); } };
  }
}

export const savedIcon = (k) => svgMarkup(k);

// Consolidated primary Save pill + expandable quick 3-pill tray
function compactSaveControl(ratings, key, id, extra, onChange) {
  const lbl = el('span', {}, 'Save');
  const iconWrap = ico('want');
  const btn = el('button', { class: 'act-pri act-save', 'aria-expanded': 'false' }, iconWrap, lbl);
  const tray = el('div', { class: 'save-tray', hidden: true });

  const makeOpt = (k, label) => el('button', { class: `sv sv-${k}`, 'aria-pressed': 'false' },
    el('span', { class: 'sv-ico', html: svgMarkup(k) }), el('span', {}, label));
  const want = makeOpt('want', 'Want to go');
  const been = makeOpt('been', 'Been here');
  const fav = makeOpt('fav', 'Favourite');
  tray.append(want, been, fav);

  const paint = () => {
    const item = ratings.savedItem(key, id);
    const list = savedList(item);
    want.setAttribute('aria-pressed', String(list === 'want'));
    been.setAttribute('aria-pressed', String(list === 'been'));
    fav.setAttribute('aria-pressed', String(!!item?.fav));
    const active = item?.fav || list;
    btn.classList.toggle('on', !!active);
    btn.dataset.state = active || '';
    if (item?.fav) {
      lbl.textContent = 'Favourite';
      iconWrap.innerHTML = svgMarkup('fav');
    } else if (list === 'been') {
      lbl.textContent = 'Flown';
      iconWrap.innerHTML = svgMarkup('been');
    } else if (list === 'want') {
      lbl.textContent = 'Want to go';
      iconWrap.innerHTML = svgMarkup('want');
    } else {
      lbl.textContent = 'Save';
      iconWrap.innerHTML = svgMarkup('want');
    }
  };
  const set = (change) => {
    ratings.setSavedState(key, id, change, extra);
    paint();
    onChange?.();
  };
  btn.onclick = () => {
    const open = tray.hidden;
    tray.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
  };
  want.onclick = () => set({ list: savedList(ratings.savedItem(key, id)) === 'want' ? null : 'want' });
  been.onclick = () => set({ list: savedList(ratings.savedItem(key, id)) === 'been' ? null : 'been' });
  fav.onclick = () => set({ fav: !ratings.savedItem(key, id)?.fav });
  paint();
  return { btn, tray };
}

export function saveControls(ratings, key, id, extra, onChange) {
  const btn = (k, label, title) => el('button', { class: `sv sv-${k}`, title, 'aria-pressed': 'false' },
    el('span', { class: 'sv-ico', html: svgMarkup(k) }), el('span', {}, label));
  const want = btn('want', 'Want to go', 'Put it on your Want to go list');
  const been = btn('been', 'Been here', 'You\'ve flown it: moves it to Been here');
  const fav = btn('fav', 'Favourite', 'One of your favourites');
  const paint = () => {
    const item = ratings.savedItem(key, id);
    const list = savedList(item);
    want.setAttribute('aria-pressed', String(list === 'want'));
    been.setAttribute('aria-pressed', String(list === 'been'));
    fav.setAttribute('aria-pressed', String(!!item?.fav));
  };
  const set = (change) => {
    ratings.setSavedState(key, id, change, extra);
    paint();
    onChange?.();
  };
  want.onclick = () => set({ list: savedList(ratings.savedItem(key, id)) === 'want' ? null : 'want' });
  been.onclick = () => set({ list: savedList(ratings.savedItem(key, id)) === 'been' ? null : 'been' });
  fav.onclick = () => set({ fav: !ratings.savedItem(key, id)?.fav });
  paint();
  return el('div', { class: 'save-row' }, el('div', { class: 'sv-seg' }, want, been), fav);
}

function openButton(text, onclick) {
  return el('button', { class: 'btn-open', onclick }, el('span', {}, text), el('span', { class: 'arr', 'aria-hidden': 'true' }, '→'));
}

export const bandoId = (f) => {
  const m = /\/(node|way|relation)\/(\d+)/.exec(f.properties.osm || '');
  if (m) return `${m[1][0]}${m[2]}`;
  const [lon, lat] = f.geometry.coordinates;
  return `${lon.toFixed(5)},${lat.toFixed(5)}`;
};

const BANDO_LONG = {
  1: (h) => `Still standing: LiDAR sees something about ${Math.round(h)} m tall here.`,
  0: () => 'Little left: LiDAR sees nothing much standing, so it may only be a site now.',
  '-1': () => 'Not checked: no LiDAR here, so it may or may not still be standing.',
};

export function renderBando({ head, body, bando, profile, ratings, base, near, onBack, onSpot, onSave, compact = false, onOpen, backLabel = 'Back to the list' }) {
  const p = bando.properties;
  const [lon, lat] = bando.geometry.coordinates;
  const id = bandoId(bando);
  const title = p.n || p.k;
  const back = el('button', { class: 'icon-btn', 'aria-label': backLabel, title: backLabel, onclick: onBack });
  back.innerHTML = BACK_ICON;
  head.replaceChildren(back,
    el('div', { class: 'sh-main' },
      el('div', { class: 'sh-title', title }, title),
      el('div', { class: 'sh-sub' },
        el('span', { class: 'arch-pill arch-bando' }, 'BANDO'),
        [p.n ? p.k : null, p.b > 1 ? `${p.b} buildings` : null].filter(Boolean).join(' · '))),
    el('span'),
    el('div', { class: `sh-bando s${p.s}`, title: BANDO_LONG[p.s](p.h) }, el('i', { class: `bdot s${p.s}` })));

  const kids = [];
  const state = { 1: ['ok', BANDO_STATE[1](p.h)], 0: ['no', 'Little left'], '-1': ['part', 'Not checked'] }[p.s];
  kids.push(el('div', { class: 'd-badges' },
    el('span', { class: `badge ${state[0]} big` }, state[1][0].toUpperCase() + state[1].slice(1)),
    p.a ? el('span', { class: 'badge plain big' }, `${Math.round(p.a / 10) * 10} m² of roof`) : null,
    p.m ? el('span', { class: 'badge part big', title: 'A scheduled monument, listed or open to visitors' }, 'Protected site') : null));

  kids.push(saveControls(ratings, 'bando', id, { title, ll: [lon, lat], bando: true }, onSave));
  const link = (href, icon, text) => el('a', { class: 'act', href, target: '_blank', rel: 'noopener' }, ico(icon), el('span', {}, text));
  kids.push(el('div', { class: 'actions' },
    link(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`, 'go', 'Directions'),
    link(`https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`, 'street', 'Street View'),
    p.osm ? link(p.osm, 'osm', 'OSM') : null));

  kids.push(el('p', {}, BANDO_LONG[p.s](p.h)));
  const p3dHost = el('div');
  kids.push(p3dHost);

  if (near?.length) {
    kids.push(el('div', { class: 'box' }, el('h4', {}, 'Nearest spots'),
      el('ul', { class: 'bando-near' }, near.map(({ f, d }) => el('li', {},
        el('button', { class: 'linklike', onclick: () => onSpot(f) }, f.properties.title),
        el('div', { class: 'muted small' }, `${metres(d)} away · score ${f.properties.score}`))))));
  }
  if (compact && onOpen) kids.push(openButton('See everything about this bando', onOpen));
  if (!compact) kids.push(notesBox({ id: `bando-${id}`, title }, ratings));
  if (!compact) kids.push(el('div', { class: 'box' }, el('h4', {}, 'Before you go'),
    el('p', { class: 'small' }, p.m
      ? 'A protected heritage site (a scheduled monument, listed or open to visitors): it has a keeper, so ask before flying and keep clear of people.'
      : 'Old buildings are usually private and can be unsafe: ask the owner first and keep out of anything unstable.')));
  if (!compact) kids.push(weatherBox(lon, lat, profile), sunBox(lon, lat));
  kids.push(el('div', { class: 'd-foot' }, 'Mapped on OpenStreetMap as derelict or abandoned; heights from EA LiDAR.'));
  body.replaceChildren(...kids.filter(Boolean));

  let preview = null, gone = false;
  if (p.p) {
    p3dHost.append(el('div', { class: 'p3d-wrap' }, el('div', { class: 'p3d' }), el('div', { class: 'p3d-tag' }, 'Loading 3D…')));
    import('./preview3d.js').then(({ Preview3D }) => {
      if (gone) return;
      p3dHost.replaceChildren();
      preview = new Preview3D(p3dHost, {
        spot: { title }, preview: { ...p.p, center: [lon, lat] }, center: [lon, lat], profile, radiusM: 0,
      });
      return preview.load(`${base}/${p.p.file}`);
    }).catch((e) => {
      if (!gone) p3dHost.replaceChildren(el('div', { class: 'muted small', style: 'margin:0 0 12px' }, `3D view unavailable (${e.message || e}).`));
    });
  }
  return { dispose: () => { gone = true; preview?.dispose(); } };
}

export function starsText(v) {
  const n = Math.round(v);
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}

function reviewBox(p, profile, ratings, ll, onChange) {
  const box = el('div', { class: 'box review' });
  const mine = () => ratings.review(profile, p.id);
  let stars = mine()?.stars || 0;
  const text = el('textarea', { class: 'review-text', rows: 2, maxlength: 2000, placeholder: 'What’s it like to fly? (optional)', 'aria-label': 'Your review' }, mine()?.text || '');
  const keep = () => {
    ratings.setReview(profile, p.id, stars ? { stars, text: text.value.trim() } : null, { title: p.title, ll });
    onChange?.();
  };
  const picker = el('div', { class: 'stars-pick', role: 'radiogroup', 'aria-label': 'Your rating' });
  const paint = (hover = 0) => [...picker.children].forEach((b, i) => {
    b.classList.toggle('on', i < (hover || stars));
    b.setAttribute('aria-checked', String(i + 1 === stars));
  });
  for (let i = 1; i <= 5; i++) {
    picker.append(el('button', {
      type: 'button', role: 'radio', 'aria-label': `${i} star${i > 1 ? 's' : ''}`, title: ['Not worth it', 'Meh', 'OK', 'Good', 'Brilliant'][i - 1],
      onclick: () => {
        stars = stars === i ? 0 : i;
        paint();
        text.hidden = !stars;
        keep();
      },
      onmouseenter: () => paint(i), onmouseleave: () => paint(),
    }, '★'));
  }
  paint();
  text.hidden = !stars;
  let timer;
  text.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(keep, 600); });
  text.addEventListener('change', () => { clearTimeout(timer); keep(); });
  const user = signedInAs();
  const others = el('div', { class: 'reviews' });
  box.append(
    el('div', { class: 'review-head' }, el('h4', {}, 'Your rating'), picker),
    text,
    user ? el('p', { class: 'muted small' }, `Shows to other pilots as ${user}.`)
      : canAccount() ? el('p', { class: 'muted small' }, el('button', { class: 'linklike', onclick: openAccount }, 'Sign in'),
        ' to share your rating with other pilots. Until then it stays with you.') : '',
    others);
  spotReviews(profile, p.id)?.then((r) => {
    if (!r?.n) return;
    const list = r.reviews.filter((x) => x.user !== user);
    others.replaceChildren(
      el('div', { class: 'review-avg' }, el('span', { class: 'stars' }, starsText(r.avg)), ` ${r.avg} from ${r.n} pilot${r.n > 1 ? 's' : ''}`),
      list.length ? el('ol', { class: 'review-list' }, list.slice(0, 20).map((x) => el('li', {},
        el('div', {}, el('b', {}, x.user), ' ', el('span', { class: 'stars small' }, starsText(x.stars)),
          el('span', { class: 'muted small' }, ` · ${new Date(x.t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`)),
        x.text ? el('div', { class: 'small' }, x.text) : null))) : null);
  }).catch(() => {});
  return box;
}

function notesBox(p, ratings, onNote) {
  const text = ratings.note(p.id);
  const area = el('textarea', { class: 'note-text', rows: 3, placeholder: 'Parking, access, who to ask, when it is quiet…', 'aria-label': 'Your notes' }, text);
  let timer;
  const keep = () => {
    clearTimeout(timer);
    ratings.setNote(p.id, area.value, { title: p.title });
    onNote?.();
  };
  area.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => ratings.setNote(p.id, area.value, { title: p.title }), 400);
  });
  area.addEventListener('change', keep);
  return el('details', { class: 'box notes', open: !!text },
    el('summary', {}, el('span', { class: 'sum-lbl' }, svgIcon('note', 'sum-ico'), text ? 'Your notes' : 'Add a private note')),
    area);
}

const MOVE_TEXT = {
  gap: 'Through the gap', orbit: 'Orbit the lone tree', dive: 'Dive over the tall stuff', skim: 'Skim low along the tree line',
  edge: 'Skim along the edge of the trees', wall: 'Skim along the side of the building', arch: 'Through the viaduct arch',
};
function lineBox(p) {
  const moves = p.line?.moves;
  if (!moves?.length) return null;
  const head = [p.stats?.line_mix, p.line.length_m ? `about ${Math.round(p.line.length_m / 10) * 10} m` : null].filter(Boolean).join(' · ');
  return el('div', { class: 'box line-box' },
    el('h4', {}, 'A line to fly'),
    head ? el('p', { class: 'muted small' }, `${head}. From take-off, in this order; press Watch line in 3D above to preview it.`) : null,
    el('ol', { class: 'moves' }, moves.map(([kind], i) => el('li', {},
      el('span', { class: `mv mv-${kind}` }, i + 1),
      kind === 'arch' && moves[i - 1]?.[0] === 'arch' ? 'Round the pier and back through the next arch' : MOVE_TEXT[kind] || kind))));
}

const towards = (deg) => compass(Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180));
const apart = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);
function shotBox(p, lon, lat) {
  const s = p.shot;
  if (!s) return null;
  const sun = goldenSun(lon, lat);
  const inArc = (deg) => s.deg >= 360 || (((deg - s.from) % 360) + 360) % 360 <= s.deg;
  const light = (sb) => {
    if (s.kind === 'pass') {
      const d = apart(sb, s.side);
      return d < 70 ? 'the pass sees it lit up' : d > 110 ? 'the pass sees it against the sun, a silhouette' : 'the pass sees it lit from the side';
    }
    if (s.deg >= 360) return `fly the ${towards(sb)} side for it lit up, the ${towards(sb + 180)} side for a silhouette`;
    if (inArc(sb)) return `the ${towards(sb)} part of the arc sees it lit up`;
    if (inArc(sb + 180)) return 'the arc sees it against the sun, a silhouette';
    return 'the arc sees it lit from the side';
  };
  const what = s.kind === 'orbit'
    ? `Orbit ${s.subject}: ${s.r} m out and ${s.h} m up, ${s.deg >= 360 ? 'all the way round' : `round its ${towards(s.from + s.deg / 2)} side (${s.deg}°)`}.`
    : s.along === 'top'
      ? `Fly along ${s.subject} level with the top, ${s.h} m up and ${s.off} m out from the edge on the ${towards(s.side)} side, for ${s.len} m.`
      : `Fly along ${s.subject} at its deck height, ${s.h} m up and ${s.off} m off its ${towards(s.side)} side, for ${s.len} m.`;
  return el('div', { class: 'box line-box shot-box' },
    el('h4', {}, 'A shot to film'),
    el('p', {}, what),
    el('p', { class: 'muted small' }, `It keeps off houses, roads and the rest, and clear of anything that sticks up into it. Press Watch shot in 3D above to preview it.`),
    el('div', { class: 'small' }, `Morning golden hour (${sun.am.time}): sun in the ${towards(sun.am.bearing)}, so ${light(sun.am.bearing)}.`),
    el('div', { class: 'small' }, `Evening golden hour (${sun.pm.time}): sun in the ${towards(sun.pm.bearing)}, so ${light(sun.pm.bearing)}.`));
}

export function nice(k) {
  return NICE[k] || k;
}

const FLAG_OPTS = [
  ['clear', '✓ All clear', false],
  ['nodrones', 'No drones sign', true],
  ['fenced', 'Fenced / locked', true],
  ['busy', 'Very busy', true],
];

function groundCheckBox(p, profile) {
  const row = el('div', { class: 'gcheck-row' });
  const hint = el('p', { class: 'muted small', style: 'margin:0 0 4px' }, 'Been here recently? 1-tap ground report (no sign-in needed):');
  const box = el('div', { class: 'box' }, el('h4', {}, 'Ground check'), hint, row);
  let mine = null;

  const paint = (data) => {
    const counts = data?.counts || {};
    row.replaceChildren(...FLAG_OPTS.map(([k, lbl, warn]) => {
      const n = counts[k] || 0;
      return el('button', {
        type: 'button',
        class: `gcheck-btn${warn ? ' warn' : ''}${mine === k ? ' on' : ''}`,
        onclick: async () => {
          mine = k;
          paint(data);
          try {
            const updated = await sendSpotFlag(profile, p.id, k);
            if (updated && box.isConnected) paint(updated);
          } catch { /* offline */ }
        },
      }, lbl, n ? el('b', {}, n) : null);
    }));
  };

  paint({ counts: {} });
  spotFlags(profile, p.id).then((d) => { if (d && box.isConnected) paint(d); }).catch(() => {});
  return box;
}
