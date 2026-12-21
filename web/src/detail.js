// The spot sheet: sticky header, ScoreBlock (OSD brackets + BatteryCells), instant readout strip,
// 3D LiDAR stage, Spotter pill action bar, FactGrid, WindStrip, and segmented detail tabs.
import { nudge } from './nudge.js';
import { foreground } from './settle.js';
import { el, metres, compass, SANDBOXED } from './util.js';
import { savedList } from './ratings.js';
import { goldenSun, sunBox, sunTimes, nowConditions, weatherBox } from './conditions.js';
import { flightBox, fetchModel, spotReviews, signedInAs, openAccount, canAccount, spotShareUrl, spotFlags, sendSpotFlag, hasServer } from './server.js';
import { svgIcon, svgMarkup } from './icons.js';
import { legalStatusOf, legalShapeSvg, batteryCellsEl } from './shapes.js';
import { lineSummary, trickName } from './movecards.js';
import { ownerNote } from './ownernote.js';
import { lookAroundButton, lookAroundCard } from './lookaround.js';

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
const scene3dByBase = new Map();

function resolveScene3d(base, meta) {
  if (meta != null) {
    const on = Boolean(meta?.sources?.scene3d);
    if (base) scene3dByBase.set(base, on);
    return Promise.resolve(on);
  }
  if (!base) return Promise.resolve(false);
  if (scene3dByBase.has(base)) return Promise.resolve(scene3dByBase.get(base));
  return fetch(`${base}/meta.json`).then((r) => (r.ok ? r.json() : null)).then((m) => {
    const on = Boolean(m?.sources?.scene3d);
    scene3dByBase.set(base, on);
    return on;
  }).catch(() => false);
}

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
  const st = legalStatusOf(p, a3);
  let txt;
  if (!a3) {
    txt = (L.flags || []).length ? 'A1 · check owner' : 'A1 ok';
  } else {
    const pct = L.a3_clear_pct ?? 0;
    if (pct >= 90) txt = 'A3 clear';
    else if (pct >= 30) txt = big ? `Partly A3 (${pct}%)` : 'Partly A3';
    else txt = 'Sub-250 g only';
  }
  return el('span', { class: `sp-badge sp-badge-${st}`, title: L.summary || '' },
    el('span', { html: legalShapeSvg(st, 12) }),
    el('span', {}, txt));
}

function scoreBlock(p, label, total, isSeed) {
  const score = p.score;
  if (score == null) return null;
  const context = p.built
    ? `${p.build?.shared ? `Built by ${p.build.by || 'a pilot'} on Spotter` : 'Built by you'} \u00b7 ${label}`
    : isSeed ? 'Local favourite' : `#${p.rank}${total ? ` of ${total}` : ''} for ${label}`;
  const parts = [];
  if (p.rules != null) parts.push({ label: 'Rules', value: p.rules });
  if (p.taste != null) parts.push({ label: 'Like local favourites', value: p.taste });
  return el('section', { class: `sp-score${p.built ? ' sp-score-built' : ''}`, 'aria-label': 'Spot score' },
    el('div', { class: 'sp-score-head' },
      el('div', { class: 'sp-score-num sp-osd' }, String(score)),
      el('div', { class: 'sp-score-of' },
        el('span', {}, 'Out of 100'),
        el('span', {}, context))),
    parts.length
      ? el('dl', { class: 'sp-score-parts' }, parts.map((pt) => el('div', { class: 'sp-score-part' },
        el('dt', {}, pt.label),
        el('dd', {}, batteryCellsEl(pt.value), el('span', { class: 'sp-score-val' }, String(Math.round(pt.value)))))))
      : null);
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
      windVal.textContent = `${Math.round(w.wind)}mph ${w.cls.toUpperCase()}`;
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

function splitUnit(str) {
  const m = /^([\d.]+)\s*(.+)$/.exec(String(str));
  return m ? [m[1], m[2]] : [String(str), ''];
}

function factGrid(s, a3) {
  const facts = [];
  const add = (value, unit, label) => facts.push({ value: String(value), unit: unit || '', label });
  if (!a3) add(s.gaps_whoop, '', s.gaps_whoop === 1 ? 'whoop gap' : 'whoop gaps');
  else add(s.gaps, '', s.gaps === 1 ? 'gap' : 'gaps');
  add(s.lone_trees, '', s.lone_trees === 1 ? 'lone tree' : 'lone trees');
  { const [v, u] = splitUnit(metres(s.edge_m)); add(v, u, 'of edges'); }
  add(s.open_pct, '%', 'open');
  add(s.tree_pct, '%', 'trees');
  add(Math.round(s.max_height_m), 'm', 'tallest');
  if (s.bld_pct) add(s.bld_pct, '%', 'buildings');
  if (s.relief_m >= 8) add(Math.round(s.relief_m), 'm', 'of drop');
  if (s.water_m < 300) { const [v, u] = splitUnit(metres(s.water_m)); add(v, u, 'to water'); }
  if (s.bando_m < 400) { const [v, u] = splitUnit(metres(s.bando_m)); add(v, u, 'to a bando'); }
  if (s.bridge_m < 400) { const [v, u] = splitUnit(metres(s.bridge_m)); add(v, u, 'to a bridge'); }
  if (s.hazard_m < 150) { const [v, u] = splitUnit(metres(s.hazard_m)); add(v, u, 'to a mast'); }

  return el('dl', { class: 'sp-facts' }, facts.map((f) => el('div', { class: 'sp-fact' },
    el('dt', {}, f.label),
    el('dd', {}, f.value, f.unit ? el('span', { class: 'sp-fact-unit' }, f.unit) : null))));
}

function compBars(comps, meta, profile) {
  const w = meta.profiles[profile].weights;
  const rows = Object.keys(w)
    .filter((k) => comps[k] != null)
    .sort((a, b) => Math.abs(w[b] * comps[b]) - Math.abs(w[a] * comps[a]));
  return el('div', { class: 'comp-grid' },
    rows.flatMap((k) => {
      const pct = Math.round(comps[k] * 100);
      return [
        el('span', {}, NICE[k] || k),
        batteryCellsEl(pct),
        el('span', { class: 'comp-val' }, `${pct}%`),
      ];
    }));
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
  const st = legalStatusOf(p, a3);
  return el('div', { class: 'box' },
    el('h4', {}, `Can you fly it? · ${cat}`),
    el('div', { class: 'legal-status' },
      el('span', { class: tone, html: legalShapeSvg(st, 14) }),
      el('span', {}, L.summary)),
    flags.length ? el('ul', { class: 'legal-flags' }, flags.map((f) => el('li', {}, f))) : null,
    el('p', { class: 'muted small', style: 'margin-top:8px' },
      'Check the ',
      el('a', { href: 'https://dronesafetymap.co.uk/', target: '_blank', rel: 'noopener' }, 'drone safety map'),
      ' and the ',
      el('a', { href: 'https://register-drones.caa.co.uk/drone-code', target: '_blank', rel: 'noopener' }, 'Drone Code'),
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
    public: `It is on public open space${named}. Many parks have byelaws banning models, so check first.`,
    beach: `It is on the beach${named}.`,
    farm: 'It is farmland: ask the farmer before you take off.',
  }[t.on] || '';
  return el('div', { class: 'box' },
    el('h4', {}, 'Getting there'),
    el('p', {}, `Suggested take-off ${where} (the lime dot).${on ? ` ${on}` : ''}`),
    el('p', { class: 'muted small' }, `Nearest path ${metres(t.path_m)} · nearest car park ${metres(t.parking_m)}.`),
    el('div', { class: 'links' },
      el('a', { href: `https://www.google.com/maps/dir/?api=1&destination=${t.lat},${t.lon}`, target: '_blank', rel: 'noopener' }, 'Directions to take-off')));
}

export function renderSpot({ head, body, spot, meta, profile, ratings, base, isSeed = false, total, nav, nearBandos, onRate, onLike, onBack, onNote, onBando, onSave, compact = false, autoPlay = false, explore = false, sharedLine = null, detailsReady = null, onOpen, backLabel = 'Back to the list', rise = false }) {
  const p = spot.properties;
  const [lon, lat] = spot.geometry.coordinates;
  let rating = ratings.get(profile, p.id);
  const { label, category } = meta.profiles[profile];
  const a3 = /A3/.test(category || '');

  // ---- header
  const back = el('button', { class: 'icon-btn', 'aria-label': backLabel, title: backLabel, onclick: onBack });
  back.innerHTML = BACK_ICON;
  const step = (fn, prev) => {
    const b = el('button', {
      class: `icon-btn step${prev ? ' prev' : ''}`, disabled: !fn, onclick: fn,
      'aria-label': prev ? 'Previous spot' : 'Next spot', title: prev ? 'Previous spot (←)' : 'Next spot (→)',
    });
    b.innerHTML = STEP_ICON;
    return b;
  };
  head.replaceChildren(back,
    el('div', { class: 'sh-main' },
      el('h2', { class: 'ms-name sh-title', title: p.title }, p.title),
      el('div', { class: 'ms-sub sh-sub' },
        legalBadge(p, a3),
        !isSeed && p.locality ? el('span', {}, p.locality) : null,
        p.gridref ? el('span', { class: 'ms-grid' }, p.gridref) : null)),
    nav ? el('div', { class: 'sh-nav' }, step(nav.prev, true), step(nav.next, false)) : el('span'));

  // ---- top strip: ScoreBlock -> VerdictStrip -> 3D Stage -> Spotter Actions
  // On a phone the sheet only shows ~350px: lead with the 3D stage (and its Signal / Explore tools),
  // so a shared link that promises "Opening in 3D" lands on the 3D, with the score right under it.
  const topKids = [];
  const p3dHost = el('div');
  const phone = typeof matchMedia === 'function' && matchMedia('(max-width: 820px)').matches;
  const owner = ownerNote(p.legal?.flags);
  if (owner) {
    topKids.push(el('p', { class: 'owner-note', role: 'note' },
      el('span', { html: legalShapeSvg('partly', 14) }),
      el('span', {}, owner.text, owner.more ? ` (+${owner.more} more)` : '')));
  }
  if (phone) topKids.push(p3dHost);
  topKids.push(scoreBlock(p, label, total, isSeed));
  if (p.built && p.score != null && p.score < 45) {
    // a poor built spot says plainly why, so a number on its own never oversells it
    const low = el('p', { class: 'built-low', role: 'note' });
    topKids.push(low);
    import('./builds.js').then(({ lowReasons }) => {
      const r = lowReasons(p);
      low.replaceChildren(el('b', {}, 'Why it scores low: '), r.length ? `${r.join('. ')}.` : 'not much here suits this drone.');
    }).catch(() => low.remove());
  }
  if (p.built && p.build?.shared) {
    topKids.push(el('div', { class: 'built-cta' },
      el('span', {}, el('b', {}, 'Want one for your own patch?'), ' Tap anywhere on the map and Spotter builds a spot there.'),
      el('button', { class: 'sp-btn sp-btn-sm sp-btn-primary', onclick: () => dispatchEvent(new CustomEvent('fpvspots:build-own')) }, 'Build your own spot')));
  }
  if (p.legal) topKids.push(verdictStrip(p, a3, lon, lat, profile));
  // Apple's street picture of the spot, only where Apple has imagery (the card stays out otherwise)
  const laCard = SANDBOXED ? null : lookAroundCard(lon, lat, p.title || 'this spot');
  topKids.push(laCard);
  if (!phone) topKids.push(p3dHost);

  if (!isSeed) {
    const url = spotShareUrl(profile, p.id);
    const dest = p.takeoff ? `${p.takeoff.lat},${p.takeoff.lon}` : `${lat},${lon}`;
    const saveWrap = compactSaveControl(ratings, profile, p.id, { title: p.title, ll: [lon, lat] }, onSave);

    const rate = (v) => {
      rating = rating === v ? 0 : v;
      up.className = `sp-btn sp-btn-sm ${rating > 0 ? 'sp-btn-pop' : 'sp-btn-pop-outline'}`;
      down.setAttribute('aria-pressed', String(rating < 0));
      up.setAttribute('aria-pressed', String(rating > 0));
      onRate(rating);
      if (rating > 0 && !SANDBOXED) {
        nudge({ key: 'share-after-up', max: 3, text: 'Good one. Know a pilot who\u2019d fly it?', action: 'Share spot', onAction: () => shareBtn.click() });
      }
    };
    const up = el('button', {
      class: `sp-btn sp-btn-sm ${rating > 0 ? 'sp-btn-pop' : 'sp-btn-pop-outline'}`,
      'aria-pressed': String(rating > 0),
      title: 'Tune My taste: good spot',
      onclick: () => rate(1),
    }, ico('up'), el('span', {}, 'Good spot'));
    const down = el('button', {
      class: 'sp-btn sp-btn-sm',
      'aria-pressed': String(rating < 0),
      title: 'Tune My taste: not for me',
      onclick: () => rate(-1),
    }, el('span', {}, 'Not for me'));
    const dirBtn = el('a', {
      class: 'sp-btn sp-btn-sm sp-btn-primary',
      href: `https://www.google.com/maps/dir/?api=1&destination=${dest}`,
      target: '_blank', rel: 'noopener',
    }, ico('go'), el('span', {}, 'Fly it'));

    topKids.push(el('div', { class: 'ms-rate' }, up, down, saveWrap.btn, dirBtn));
    topKids.push(saveWrap.tray);

    const shareBtn = el('button', {
      class: 'act-mini',
      onclick: async () => {
        try {
          // a built spot is shared by its own link (/s/b/<token>): yours is made on the first tap
          let link = url;
          if (p.built) {
            const { builds } = await import('./builds.js');
            const token = p.build?.share || (p.build?.shared ? null : (await builds.share(p.build?.id))?.token);
            if (!token) { shareBtn.lastChild.textContent = 'Can\u2019t share now'; return; }
            if (p.build) p.build.share = token;
            link = new URL(`/s/b/${encodeURIComponent(token)}`, location.origin).href;
          }
          if (navigator.share) await navigator.share({ title: `${p.title} (Spotter)`, url: link });
          else {
            await navigator.clipboard.writeText(link);
            shareBtn.lastChild.textContent = 'Copied';
            setTimeout(() => { if (shareBtn.isConnected) shareBtn.lastChild.textContent = 'Share'; }, 1600);
          }
        } catch { /* share closed */ }
      },
    }, ico('share'), el('span', {}, 'Share'));
    const sim = el('button', { class: 'act-mini', title: 'List spots most like this one', onclick: onLike },
      ico('similar'), el('span', {}, 'More like this'));
    const fullBtn = compact && onOpen
      ? el('button', { class: 'act-mini', title: 'Open full-page spot view', onclick: onOpen }, ico('expand'), el('span', {}, 'Full page'))
      : null;

    topKids.push(el('div', { class: 'actions-util' }, sim, SANDBOXED ? null : shareBtn, fullBtn));
  }

  // ---- content sections
  let lineHost = lineBox(p, profile) || el('div');
  const shot = shotBox(p, lon, lat);
  const why = whyList(p);
  const whyHost = el('div', {},
    why ? el('div', { class: 'muted small' }, 'Why it stands out') : null,
    why);
  const statTiles = p.stats ? factGrid(p.stats, a3) : null;
  const nearB = bandoBox(nearBandos, onBando, meta.profiles[profile].radius_m || 0);
  // the links come with the spot's details, which can land after the sheet opens: build them from the pin if not
  const L = p.links || {
    streetview: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`,
    satellite: `https://www.google.com/maps/@${lat},${lon},250m/data=!3m1!1e3`,
    osmaps: `https://explore.osmaps.com/pin?lat=${lat}&lon=${lon}&zoom=16`,
  };
  const seeLinks = el('div', { class: 'box' },
    el('h4', {}, 'See it for real'),
    L.geograph ? el('p', { class: 'muted small' }, 'Geograph has ground-level photos of this 1 km square: often the quickest way to judge a spot.') : null,
    el('div', { class: 'links' },
      L.geograph ? el('a', { href: L.geograph, target: '_blank', rel: 'noopener' }, 'Geograph photos') : null,
      lookAroundButton(lon, lat, p.title || 'this spot', 'btn la-btn'),
      el('a', { href: L.streetview, target: '_blank', rel: 'noopener' }, 'Street View'),
      el('a', { href: L.satellite, target: '_blank', rel: 'noopener' }, 'Satellite'),
      el('a', { href: L.osmaps, target: '_blank', rel: 'noopener' }, 'OS map')));
  const src = p.stats?.lidar_pct >= 50 ? 'EA LiDAR (1 m)' : 'a 1 m tree-height model and building heights (no LiDAR here yet)';
  const foot = el('div', { class: 'd-foot' },
    'Check the rules and any land-owner permission before you fly. ',
    el('span', {}, `Heights from ${src}.`));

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
      statTiles, lineHost, shot, whyHost, nearB, seeLinks, foot);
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

    const tabBar = el('div', { class: 'sp-seg sp-seg-sm seg small drawer-tabs', role: 'tablist', 'aria-label': 'Spot details' });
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
      statTiles, lineHost, shot,
      reviewEl, notesEl, flightEl,
      whyHost, nearB,
      legalEl, groundEl, takeoffEl, wxEl, sunEl, breakdownEl, seeLinks, foot,
    ].filter(Boolean));
  }

  const d3 = load3D();
  return { dispose: () => { laCard?.destroy(); d3?.dispose?.(); } };

  function load3D() {
    let preview = null;
    let gone = false;
    const note = (text) => p3dHost.replaceChildren(el('div', { class: 'muted small' }, text));
    p3dHost.append(el('div', { class: 'p3d-wrap' }, el('div', { class: 'p3d' }), el('div', { class: 'p3d-tag' }, 'Loading 3D…')));
    const waitDetails = detailsReady
      ? Promise.race([detailsReady.catch(() => null), new Promise((r) => setTimeout(r, 1500))])
      : Promise.resolve();
    const waitSettle = autoPlay ? Promise.resolve() : new Promise((r) => setTimeout(r, 120));
    Promise.all([waitDetails, waitSettle]).then(() => {
      if (gone) return;
      if (!lineHost.classList.contains('line-box')) {
        const box = lineBox(p, profile);
        if (box) { lineHost.replaceWith(box); lineHost = box; }
      }
      if (!whyHost.children.length) {
        const w = whyList(p);
        if (w) whyHost.replaceChildren(el('div', { class: 'muted small' }, 'Why it stands out'), w);
      }
      const model = p.preview
        ? Promise.resolve({ preview: p.preview, url: p.preview.url || `${base}/${p.preview.file}` })
        : fetchModel(meta.region?.key, profile, p.id).then((m) => {
          if (!m) return null;
          p.preview = m.preview;
          if (!p.line && (m.line || m.lines?.length)) {
            if (m.lines?.length && !p.lines) p.lines = m.lines;
            p.line = m.line || m.lines?.[0];
            const box = lineBox(p, profile);
            if (box && !gone) lineHost.replaceWith(box);
            if (box) lineHost = box;
          }
          return { preview: m.preview, url: m.url };
        });
      // start the spot's own model (~15 KB) now, alongside the 3D engine, not after it (slow links)
      const modelEarly = model.then((m) => { if (m?.url) fetch(m.url).catch(() => {}); return m; });
      return foreground(Promise.all([modelEarly, import('./preview3d.js')]).then(([m, { Preview3D }]) => {
        if (gone) return;
        if (!m) {
          note('No 3D model for this spot yet.');
          return;
        }
        const hasScene3d = Boolean(meta?.sources?.scene3d);
        if (base) scene3dByBase.set(base, hasScene3d);
        p3dHost.replaceChildren();
        preview = new Preview3D(p3dHost, {
          spot: p, preview: m.preview, center: m.preview.center, profile,
          radiusM: meta.profiles[profile].radius_m, autoPlay, explore, sharedLine,
          legalSrc: base && meta.region?.legal_corners ? { meta, url: `${base}/legal_lookup.png` } : null,
          rise,
          scene3d: hasScene3d,
          shareUrl: SANDBOXED || isSeed ? null : (code) => spotShareUrl(profile, p.id, code),
        });
        return preview.load(m.url);
      }));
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
  const btn = el('button', { class: 'sp-btn sp-btn-sm act-save', 'aria-expanded': 'false' }, iconWrap, lbl);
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

export function renderBando({ head, body, bando, meta = null, profile, ratings, base, near, onBack, onSpot, onSave, compact = false, onOpen, backLabel = 'Back to the list' }) {
  const p = bando.properties;
  const [lon, lat] = bando.geometry.coordinates;
  const id = bandoId(bando);
  const title = p.n || p.k;
  const back = el('button', { class: 'icon-btn', 'aria-label': backLabel, title: backLabel, onclick: onBack });
  back.innerHTML = BACK_ICON;
  head.replaceChildren(back,
    el('div', { class: 'sh-main' },
      el('h2', { class: 'ms-name sh-title', title }, title),
      el('div', { class: 'ms-sub sh-sub' },
        el('span', { class: 'sp-badge sp-badge-bando' }, el('span', { html: legalShapeSvg('bando', 12) }), el('span', {}, 'Bando')),
        el('span', {}, [p.n ? p.k : null, p.b > 1 ? `${p.b} buildings` : null].filter(Boolean).join(' · ')))),
    el('div', { class: `sh-bando s${p.s}`, title: BANDO_LONG[p.s](p.h), html: legalShapeSvg('bando', 16) }));

  const kids = [];
  const state = { 1: ['clear', BANDO_STATE[1](p.h)], 0: ['sub250', 'Little left'], '-1': ['partly', 'Not checked'] }[p.s];
  kids.push(el('div', { class: 'd-badges' },
    el('span', { class: `sp-badge sp-badge-${state[0]}` }, state[1][0].toUpperCase() + state[1].slice(1)),
    p.a ? el('span', { class: 'sp-badge sp-badge-plain' }, `${Math.round(p.a / 10) * 10} m² of roof`) : null,
    p.m ? el('span', { class: 'sp-badge sp-badge-partly', title: 'A scheduled monument, listed or open to visitors' }, 'Protected site') : null));

  kids.push(saveControls(ratings, 'bando', id, { title, ll: [lon, lat], bando: true }, onSave));
  const link = (href, icon, text, primary = false) => el('a', {
    class: `sp-btn sp-btn-sm${primary ? ' sp-btn-primary' : ''}`,
    href, target: '_blank', rel: 'noopener',
  }, ico(icon), el('span', {}, text));
  kids.push(el('div', { class: 'ms-rate' },
    link(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`, 'go', 'Directions', true),
    link(`https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`, 'street', 'Street View'),
    lookAroundButton(lon, lat, title, 'sp-btn sp-btn-sm la-btn'),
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
  kids.push(el('div', { class: 'd-foot' }, 'Check the rules and any land-owner permission before you fly. Mapped on OpenStreetMap as derelict or abandoned; heights from EA LiDAR.'));
  body.replaceChildren(...kids.filter(Boolean));

  let preview = null, gone = false;
  if (p.p) {
    p3dHost.append(el('div', { class: 'p3d-wrap' }, el('div', { class: 'p3d' }), el('div', { class: 'p3d-tag' }, 'Loading 3D…')));
    Promise.all([import('./preview3d.js'), resolveScene3d(base, meta)]).then(([{ Preview3D }, hasScene3d]) => {
      if (gone) return;
      p3dHost.replaceChildren();
      preview = new Preview3D(p3dHost, {
        spot: { title }, preview: { ...p.p, center: [lon, lat] }, center: [lon, lat], profile, radiusM: 0,
        scene3d: hasScene3d,
      });
      return preview.load(`${base}/${p.p.file}`);
    }).catch((e) => {
      if (!gone) p3dHost.replaceChildren(el('div', { class: 'muted small' }, `3D view unavailable (${e.message || e}).`));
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
  const text = el('textarea', { class: 'review-text', rows: 2, maxlength: 2000, placeholder: 'What is it like to fly? (optional)', 'aria-label': 'Your review' }, mine()?.text || '');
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
function lineBox(p, profile) {
  const line = p.line || p.lines?.[0];
  const moves = line?.moves;
  if (!moves?.length) return null;
  const sum = lineSummary(line);
  const head = p.stats?.line_mix || '';
  return el('div', { class: 'box line-box' },
    el('h4', {}, 'A line to fly'),
    sum ? el('p', { class: 'line-sum' }, sum) : null,
    head ? el('p', { class: 'muted small' }, `${head}. From take-off, in this order; press Watch line in 3D above to preview it.`)
      : el('p', { class: 'muted small' }, 'From take-off, in this order; press Watch line in 3D above to preview it.'),
    el('ol', { class: 'moves' }, moves.map((m, i) => {
      const kind = m[0];
      const xm = m.length >= 7 && m[6] && typeof m[6] === 'object' ? m[6] : null;
      const label = trickName(xm, profile) || (kind === 'arch' && moves[i - 1]?.[0] === 'arch'
        ? 'Round the pier and back through the next arch'
        : MOVE_TEXT[kind] || kind);
      return el('li', {}, el('span', { class: `mv mv-${kind}` }, i + 1), label);
    })));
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
    el('p', { class: 'muted small' }, 'It keeps off houses, roads and the rest, and clear of anything that sticks up into it. Press Watch shot in 3D above to preview it.'),
    el('div', { class: 'small' }, `Morning golden hour (${sun.am.time}): sun in the ${towards(sun.am.bearing)}, so ${light(sun.am.bearing)}.`),
    el('div', { class: 'small' }, `Evening golden hour (${sun.pm.time}): sun in the ${towards(sun.pm.bearing)}, so ${light(sun.pm.bearing)}.`));
}

export function nice(k) {
  return NICE[k] || k;
}

const FLAG_OPTS = [
  ['clear', 'All clear', false],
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
