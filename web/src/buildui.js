// Build a spot: the chip where you tapped the map, then the build card (a panel on a desktop, a sheet on a
// phone) with the five real steps lighting up while the server works, over a laser-scan sweep of the
// satellite picture of that square. When it's ready the card hands over to the spot sheet, where the 3D
// rises out of the ground. Loaded on demand from main.js (onMapClick) and myspots.js.
import { el } from './util.js';
import { svgMarkup } from './icons.js';
import { batteryCellsEl } from './shapes.js';
import { builds, STEP_LABELS, stepStates, regionAt, waitText, creditsText } from './builds.js';

const SAT = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const CELL_M = 320;          // the square a build covers (the 3D model's tile)
const PRO = 'Pro preview, free during launch';
const STEP_HOLD_MS = 520;     // each step shows at least this long
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6 11-11-1.4-1.4z"/></svg>';
const CROSS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.3 7.1 16.9 5.7 12 10.6 7.1 5.7 5.7 7.1l4.9 4.9-4.9 4.9 1.4 1.4 4.9-4.9 4.9 4.9 1.4-1.4-4.9-4.9z"/></svg>';

let chip = null;   // { marker, node }
let card = null;   // { node, stop, id }

export const chipOpen = () => !!chip;

export function closeChip() {
  chip?.marker.remove();
  chip = null;
}

// ---------- the chip at the tapped point

// ctx (from main.js): { map, maplibregl, signedIn(), needsAccount(), openAccount(), openSpot(existing), openBuilt(build, opts), toast(text) }
export async function showChip(ctx, lngLat) {
  closeChip();
  const { lng, lat } = lngLat;
  const body = el('div', { class: 'bd-chip-body' }, el('span', { class: 'bd-chip-wait' }, 'Checking this place…'));
  const x = el('button', { class: 'bd-chip-x', 'aria-label': 'Close', onclick: (e) => { e.stopPropagation(); closeChip(); } }, el('span', { html: CROSS }));
  // MapLibre places a marker by its element's transform, so the animated chip sits inside a plain wrapper
  const node = el('div', { class: 'bd-chip-mk' }, el('div', { class: 'bd-chip', role: 'dialog', 'aria-label': 'Build a spot here' },
    el('div', { class: 'bd-chip-card' }, body, x),
    el('span', { class: 'bd-chip-pt', 'aria-hidden': 'true' })));
  node.addEventListener('click', (e) => e.stopPropagation());
  const mine = (chip = { marker: new ctx.maplibregl.Marker({ element: node, anchor: 'bottom' }).setLngLat([lng, lat]).addTo(ctx.map), node });
  // keep the chip clear of the top bar and (on a phone) the sheet: bring the point into the open map
  const pt = ctx.map.project([lng, lat]), box = ctx.map.getContainer().getBoundingClientRect();
  const top = 190, bottom = Math.min(box.height, (ctx.mapBottom?.() ?? box.bottom) - box.top) - 30;
  if (bottom > top && (pt.y < top || pt.y > bottom)) {
    ctx.map.panBy([0, pt.y - (top + bottom) / 2], { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 320 });
  }
  const say = (...kids) => { if (chip === mine) body.replaceChildren(...kids); };

  if (ctx.needsAccount()) {
    return say(el('button', { class: 'bd-chip-go', onclick: () => { closeChip(); ctx.openAccount(); } },
      el('span', { class: 'bd-chip-ico', html: svgMarkup('user') }), el('span', {}, 'Sign in to build spots')),
    el('span', { class: 'bd-chip-note' }, PRO));
  }
  const info = await builds.list({ fresh: true });
  if (chip !== mine) return;
  if (!info) {
    return say(el('span', { class: 'bd-chip-msg' }, 'Building spots isn’t available right now.'));
  }
  if (!regionAt(info.regions, lat, lng)) return notScanned(ctx, say, lat, lng, info.regions);
  const c = info.credits;
  if (c && c.left <= 0) {
    return say(el('span', { class: 'bd-chip-msg' }, `No builds left. ${creditsText(c).replace(/^./, (m) => m.toUpperCase())}.`),
      el('span', { class: 'bd-chip-note' }, PRO));
  }
  const go = el('button', { class: 'bd-chip-go', onclick: () => start(ctx, mine, say, lat, lng) },
    el('span', { class: 'bd-chip-ico', html: svgMarkup('spark') }),
    el('span', {}, `Build a spot here${c ? ` · ${c.left} left` : ''}`));
  say(go, el('span', { class: 'bd-chip-note' }, PRO));
  go.focus({ preventScroll: true });
}

function notScanned(ctx, say, lat, lng, regions) {
  const names = (regions || []).map((r) => r.name).join(', ');
  const tell = el('button', { class: 'bd-chip-tell', onclick: async () => {
    tell.disabled = true;
    try {
      const res = await fetch(new URL('api/feedback', location.href.split('#')[0]).href, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'area', message: `Tell me when my area is added: ${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lon: lng, page: location.pathname + location.hash }),
      });
      tell.textContent = res.ok ? 'Thanks, we’ll count your area' : 'Couldn’t send that. Try again later';
    } catch {
      tell.textContent = 'Couldn’t send that. Try again later';
      tell.disabled = false;
    }
  } }, 'Tell me when my area is added');
  say(el('span', { class: 'bd-chip-title' }, 'Not scanned yet'),
    el('span', { class: 'bd-chip-msg' }, names ? `Spots can be built in ${names} for now.` : 'This area hasn’t been processed yet.'),
    tell);
}

async function start(ctx, mine, say, lat, lng) {
  say(el('span', { class: 'bd-chip-wait' }, 'Starting the build…'));
  const r = await builds.create(lat, lng, ctx.drone?.()).catch(() => ({ status: 0 }));
  if (chip !== mine) return;
  if (r.status === 201 || r.status === 200) {
    closeChip();
    return openCard(ctx, r.build, { fresh: true });
  }
  if (r.status === 409 && r.existing) {
    closeChip();
    ctx.toast?.('There’s already a listed spot here. Opening it.');
    return ctx.openSpot(r.existing);
  }
  if (r.status === 409) return say(el('span', { class: 'bd-chip-msg' }, r.error === 'full' ? 'You have 50 built spots. Delete some in My spots to build more.' : 'You can’t build here.'));
  if (r.status === 402) return say(el('span', { class: 'bd-chip-msg' }, `No builds left. 2 more arrive ${waitText(r.next_in_s)}.`), el('span', { class: 'bd-chip-note' }, PRO));
  if (r.status === 422) return notScanned(ctx, say, lat, lng, r.regions);
  if (r.status === 429 && r.build) {
    closeChip();
    ctx.toast?.('You already have a spot building. Here it is.');
    return openCard(ctx, r.build);
  }
  if (r.status === 429) return say(el('span', { class: 'bd-chip-msg' }, 'Too many builds for now. Try again in a while.'));
  if (r.status === 401 || r.status === 403) {
    closeChip();
    return ctx.openAccount();
  }
  say(el('span', { class: 'bd-chip-msg' }, 'Couldn’t start the build. Try again in a moment.'));
}

// ---------- the build card

function satellite(lat, lng) {
  const z = 15, n = 2 ** z;
  const fx = ((lng + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const fy = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  const tx = Math.floor(fx), ty = Math.floor(fy);
  const mPerPx = (40075016.7 * Math.cos(r)) / (n * 256);
  const sq = CELL_M / mPerPx;                           // the square, in tile pixels
  const tiles = el('div', { class: 'bd-sat-tiles' });
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const img = el('img', { alt: '', decoding: 'async', loading: 'eager', src: SAT(z, tx + dx, ty + dy), style: `left:${(dx + 1) * 256}px;top:${(dy + 1) * 256}px` });
      img.onerror = () => img.remove();
      tiles.append(img);
    }
  }
  // put the tapped point in the middle of the window
  tiles.style.setProperty('--ox', `${-((fx - tx + 1) * 256)}px`);
  tiles.style.setProperty('--oy', `${-((fy - ty + 1) * 256)}px`);
  return el('div', { class: 'bd-sat', style: `--sq:${sq.toFixed(1)}px` }, tiles,
    el('div', { class: 'bd-sq' }, el('span', { class: 'bd-sweep' }), el('span', { class: 'bd-grid' })));
}

export function closeCard() {
  if (!card) return;
  card.stop?.();
  card.node.remove();
  document.body.classList.remove('bd-card-open');
  card = null;
}

export function openCard(ctx, build, { fresh = false } = {}) {
  closeCard();
  if (!build?.id) return;
  const title = el('h3', { class: 'bd-title' }, 'Building your spot');
  const place = el('p', { class: 'bd-place' }, build.name || `${(+build.lat).toFixed(4)}, ${(+build.lon).toFixed(4)}`);
  const steps = el('ol', { class: 'bd-steps' }, STEP_LABELS.map((t) => el('li', { class: 'bd-step next' },
    el('span', { class: 'bd-step-mk', 'aria-hidden': 'true' }), el('span', { class: 'bd-step-t' }, t))));
  const queue = el('p', { class: 'bd-queue', role: 'status', 'aria-live': 'polite' });
  const credits = el('div', { class: 'bd-credits' });
  const close = el('button', { class: 'bd-x', 'aria-label': 'Close (it keeps building)', title: 'Close: it keeps building, find it in My spots', onclick: () => closeCard() }, el('span', { html: CROSS }));
  const node = el('section', { class: 'bd-card', role: 'dialog', 'aria-label': 'Building a spot' },
    el('header', { class: 'bd-head' }, el('div', {}, title, place), close),
    Number.isFinite(+build.lat) ? satellite(+build.lat, +build.lon) : null,
    steps, queue,
    el('footer', { class: 'bd-foot' }, credits, el('span', { class: 'bd-pro' }, PRO)));
  document.body.append(node);
  document.body.classList.add('bd-card-open');
  const mine = (card = { node, id: build.id });
  builds.list().then((info) => {
    if (card !== mine || !info?.credits) return;
    const c = info.credits;
    credits.replaceChildren(batteryCellsEl((c.left / (c.cap || 10)) * 100), el('span', {}, c.left > 0 ? `${c.left} build${c.left === 1 ? '' : 's'} left` : `More ${waitText(c.next_in_s)}`));
  });

  const paint = (b) => {
    if (card !== mine) return;
    const st = stepStates(b);
    [...steps.children].forEach((li, i) => {
      li.className = `bd-step ${st[i]}`;
      li.firstChild.innerHTML = st[i] === 'done' ? CHECK : st[i] === 'failed' ? CROSS : '';
      li.setAttribute('aria-current', st[i] === 'now' ? 'step' : 'false');
    });
    node.dataset.status = b.status;
    if (b.status === 'queued') {
      queue.textContent = b.ahead > 0 ? `Waiting in line: ${b.ahead} build${b.ahead === 1 ? '' : 's'} ahead of yours.` : 'Next in line. Starting in a moment.';
    } else if (b.status === 'building') {
      queue.textContent = `${STEP_LABELS[b.step] || 'Working'}…`;
    } else if (b.status === 'failed') {
      title.textContent = 'This build didn’t work';
      queue.textContent = `${b.error || 'Something went wrong on our side.'} Your build credit is back.`;
    } else if (b.status === 'gone') {
      title.textContent = 'Build deleted';
      queue.textContent = 'This build isn’t there any more.';
    } else if (b.status === 'ready') {
      title.textContent = 'Your spot is ready';
      queue.textContent = 'Raising it out of the ground…';
    }
    if (b.name) place.textContent = b.name;
  };
  // The server can finish in a third of a second: each step still shows for a moment (>= 2.5 s in all),
  // so you see what was done. `latest` is what the server says, `shown` is what the card shows.
  const rank = (b) => (b.status === 'queued' ? -1 : b.status === 'building' ? b.step : b.status === 'ready' ? 5 : 99);
  let latest = build;
  let shown = fresh && rank(build) > 0 && rank(build) <= 5 ? { ...build, status: 'building', step: 0 } : build;
  const reveal = (b) => setTimeout(() => {
    if (card !== mine) return;
    closeCard();
    ctx.openBuilt(b, { rise: true });
  }, 900);
  paint(shown);
  if (!fresh && build.status === 'ready') { reveal(build); return; }
  const pace = setInterval(() => {
    if (card !== mine) return clearInterval(pace);
    if (rank(latest) === 99) {                 // failed or deleted: say so at once
      clearInterval(pace);
      return paint((shown = latest));
    }
    const r = rank(shown);
    if (r >= rank(latest)) return;
    shown = r + 1 >= 5 ? latest : { ...latest, status: 'building', step: r + 1 };
    paint(shown);
    if (shown.status === 'ready') {
      clearInterval(pace);
      reveal(latest);
    }
  }, STEP_HOLD_MS);
  const stopPace = () => clearInterval(pace);
  const stopWatch = build.status === 'ready' ? () => {} : builds.watch(build.id, (b) => {
    latest = b;
    if (rank(b) === rank(shown) || (b.status === 'queued' && shown.status === 'queued')) paint((shown = b));   // queue position moves
  });
  mine.stop = () => { stopPace(); stopWatch(); };
}
