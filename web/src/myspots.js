// My spots (#/me): everything that's yours on one page. Built (your Build a spot results, with live
// progress for ones still building), Saved (every saved spot, every region and drone) and My lines (lines
// you drew or edited, kept on this device). Saved covers every region, grouped by region when there's more
// than one. Loaded on demand by main.js route().
import { el, store } from './util.js';
import { thumb } from './thumbs.js';
import { svgMarkup } from './icons.js';
import { batteryCellsEl } from './shapes.js';
import { decodeLine } from './lineedit.js';
import { builds, STEP_LABELS, stepStates, waitText, bestDrone } from './builds.js';

const PRO = 'Pro preview, free during launch';
const STYLE_LABEL = { flowy: 'Flowy', technical: 'Technical', beginner: 'Beginner', custom: 'Mine' };
const SAT = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const day = (ms) => (Number.isFinite(+ms) && +ms > 0 ? new Date(+ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');

// the satellite tile over a build's square, as its card picture
function satThumb(lat, lon) {
  if (!Number.isFinite(+lat) || !Number.isFinite(+lon)) return null;
  const z = 16, n = 2 ** z, r = (lat * Math.PI) / 180;
  const fx = ((+lon + 180) / 360) * n, fy = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  const img = el('img', { alt: '', decoding: 'async', loading: 'lazy', src: SAT(z, Math.floor(fx), Math.floor(fy)), class: 'ms-sat' });
  img.style.objectPosition = `${((fx % 1) * 100).toFixed(0)}% ${((fy % 1) * 100).toFixed(0)}%`;
  img.onerror = () => img.remove();
  return img;
}

// ctx (main.js): { head, body, back, meta, ratings, savedEntries(), savedCard(e), openBuilt(b, drone),
//   openLine(entry), goMap(), needsAccount(), canBuild(), openAccount(), share(b) }
export function renderMySpots(ctx) {
  const stops = new Map();
  let gone = false;
  const page = { dispose() { gone = true; stops.forEach((s) => s()); stops.clear(); } };

  const head = el('div', { class: 'sh-main' }, el('div', { class: 'sh-title' }, 'My spots'),
    el('div', { class: 'sh-sub' }, 'What you’ve built, saved and drawn'));
  ctx.head.replaceChildren(ctx.back, head);
  ctx.body.classList.add('prose', 'saved-page', 'my-page');

  const creditsBox = el('div', { class: 'ms-credits', hidden: !ctx.canBuild() });
  const builtList = el('div', { class: 'cards ms-built' });
  const savedBox = el('div');
  const linesBox = el('div');
  ctx.body.replaceChildren(creditsBox,
    ...(ctx.canBuild() || ctx.needsAccount() ? [el('h2', { class: 'ms-h' }, el('span', { class: 'sv-ico ms-spark', html: svgMarkup('spark') }), 'Built', el('small', {}, 'spots made for you')), builtList] : []),
    el('h2', { class: 'ms-h' }, el('span', { class: 'sv-ico', html: svgMarkup('fav') }), 'Saved', el('small', {}, 'every region, every drone')), savedBox,
    el('h2', { class: 'ms-h' }, el('span', { class: 'sv-ico', html: svgMarkup('move') }), 'My lines', el('small', {}, 'drawn or edited on this device')), linesBox);

  // ---- Built
  const paintCredits = (c) => {
    if (!c) return;
    creditsBox.hidden = false;
    creditsBox.replaceChildren(
      el('div', { class: 'ms-cred-cells' }, batteryCellsEl((c.left / (c.cap || 10)) * 100)),
      el('div', { class: 'ms-cred-txt' },
        el('b', {}, `${c.left} of ${c.cap || 10} builds left`),
        el('span', {}, c.left >= (c.cap || 10) ? `Full. ${c.daily || 2} more a day once you use some.` : `${c.daily || 2} more ${waitText(c.next_in_s)}, up to ${c.cap || 10}.`)),
      el('span', { class: 'ms-pro' }, PRO));
  };

  const builtCard = (b) => {
    const drone = ctx.drone && b.spots?.[ctx.drone()] ? ctx.drone() : bestDrone(b);
    const p = b.spots?.[drone]?.feature?.properties;
    const st = stepStates(b);
    const status = b.status === 'ready' ? null
      : b.status === 'failed' ? el('span', { class: 'ms-st bad' }, 'Didn’t work. Your build credit is back.')
        : el('span', { class: 'ms-st live' },
          el('span', { class: 'ms-bar', 'aria-hidden': 'true' }, st.map((s) => el('i', { class: s }))),
          b.status === 'queued' ? (b.ahead > 0 ? `Waiting: ${b.ahead} ahead` : 'Next in line') : `${STEP_LABELS[b.step] || 'Working'}…`);
    const del = el('button', {
      class: 'ms-mini bad', 'aria-label': `Delete ${b.name || 'this build'}`,
      onclick: async (e) => {
        e.stopPropagation();
        if (!confirm(`Delete “${b.name || 'this built spot'}”? The build credit isn’t given back.`)) return;
        del.disabled = true;
        await builds.remove(b.id);
        drawBuilt(true);
      },
    }, 'Delete');
    const shareBits = b.status === 'ready' && ctx.share ? ctx.share(b, () => drawBuilt(true)) : null;
    const card = el('div', { class: `card ms-card s-${b.status}`, 'data-build': b.id },
      el('button', {
        class: 'ms-open', disabled: b.status !== 'ready' && b.status !== 'queued' && b.status !== 'building',
        'aria-label': b.status === 'ready' ? `Open ${p?.title || b.name}` : `See ${b.name || 'this build'} building`,
        onclick: () => (b.status === 'ready' ? ctx.openBuilt(b, drone) : ctx.openCard(b)),
      },
      el('div', { class: 'cimg' }, satThumb(b.lat, b.lon),
        el('span', { class: 'ckind' }, b.status === 'ready' ? 'Built' : b.status === 'failed' ? 'Failed' : 'Building'),
        p?.score != null && b.status === 'ready' ? el('span', { class: 'cscore' }, p.score) : null),
      el('div', { class: 'cbody' },
        el('div', { class: 'ctitle' }, p?.title || b.name || 'Your spot'),
        el('div', { class: 'csub' }, [p?.title && b.name && p.title !== b.name ? b.name : null, day(b.created)].filter(Boolean).join(' · ')),
        status)),
      el('div', { class: 'ms-acts' }, shareBits, del));
    if ((b.status === 'queued' || b.status === 'building') && !stops.has(b.id)) {
      stops.set(b.id, builds.watch(b.id, (nb) => {
        if (gone) return;
        if (nb.status === 'ready' || nb.status === 'failed' || nb.status === 'gone') {
          stops.get(b.id)?.();
          stops.delete(b.id);
          return drawBuilt(true);
        }
        card.replaceWith(builtCard(nb));
      }));
    }
    return card;
  };

  const drawBuilt = async (fresh = false) => {
    if (!ctx.canBuild()) {
      if (ctx.needsAccount()) {
        builtList.replaceChildren(el('div', { class: 'saved-empty ms-empty' },
          el('span', {}, 'Sign in, then tap anywhere on the map to build a spot of your own.'),
          el('button', { class: 'btn', onclick: () => ctx.openAccount() }, 'Sign in to build spots')));
      }
      return;
    }
    const info = await builds.list({ fresh });
    if (gone) return;
    if (!info) {
      builtList.replaceChildren(el('div', { class: 'saved-empty' }, 'Your built spots can’t be loaded right now.'));
      return;
    }
    paintCredits(info.credits);
    const list = info.builds || [];
    builtList.replaceChildren(...(list.length ? list.map(builtCard) : [el('div', { class: 'saved-empty ms-empty' },
      el('span', {}, 'Tap anywhere on the map to build your first spot. You get a score, the rules, a 3D model and a line, in seconds.'),
      el('button', { class: 'btn', onclick: () => ctx.goMap() }, 'Go to the map'))]));
  };
  drawBuilt(true);

  // ---- Saved
  // A card's picture: the same painted height map as the list (or a built spot's own model), else the
  // satellite view of the place, else the tidy save icon.
  const sat = (e) => (e.ll ? satThumb(e.ll[1], e.ll[0]) : null);
  const group = (name, list) => [name ? el('h3', { class: 'ms-region' }, name) : null,
    el('div', { class: 'cards' }, list.map((e) => {
      const c = ctx.savedCard({ ...e, picture: () => sat(e) });
      const img = c.querySelector('img[data-thumb]');
      if (img) {
        thumb(img.dataset.thumb).then((src) => {
          img.src = src;
          img.classList.add('ready');
        }, () => img.replaceWith(sat(e) || el('span')));
      }
      return c;
    }))];
  const here = ctx.savedEntries();
  const drawSaved = (others = []) => {
    if (gone) return;
    const parts = [
      ...(here.length ? group(others.length ? ctx.regionName : null, here) : []),
      ...others.flatMap((g) => group(g.name, g.entries)),
    ].filter(Boolean);
    savedBox.replaceChildren(...(parts.length ? parts
      : [el('div', { class: 'saved-empty' }, 'Nothing saved yet. Press Save on any spot, built or listed, and it\u2019s kept here.')]));
  };
  drawSaved();
  ctx.otherSaved?.().then((others) => { if (others?.length) drawSaved(others); }).catch(() => {});

  // ---- My lines
  const raw = store('fpvspots:mylines', []);
  const lines = (Array.isArray(raw) ? raw : []).map((e) => ({ e, d: decodeLine(e?.c) })).filter((x) => x.d?.line?.moves?.length);
  linesBox.replaceChildren(lines.length
    ? el('div', { class: 'cards' }, lines.map(({ e, d }) => {
      const where = ctx.lineHome(e.p, d.centre);
      const prof = ctx.meta.profiles?.[e.p];
      return el('button', { class: 'card ms-line', onclick: () => ctx.openLine(e.p, d.centre, where) },
        el('div', { class: 'cimg ms-line-img' }, lineSketch(d.line), el('span', { class: 'ckind' }, prof?.short || prof?.label || e.p)),
        el('div', { class: 'cbody' },
          el('div', { class: 'ctitle' }, where?.title || 'Your line'),
          el('div', { class: 'csub' }, [`${d.line.moves.length} move${d.line.moves.length === 1 ? '' : 's'}`, STYLE_LABEL[d.line.style] || 'Mine', day(e.t)].filter(Boolean).join(' · '))));
    }))
    : el('div', { class: 'saved-empty' }, 'No lines of your own yet. In any spot’s 3D view, Edit line or Draw a line, and it’s kept here.'));
  return page;
}

// the line from above, as a small drawing: take-off dot, path, numbered moves
function lineSketch(line) {
  const pts = [line.takeoff || [0, 0], ...line.moves.map((m) => [m[3], m[4]])].filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (pts.length < 2) return null;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const w = Math.max(40, Math.max(...xs) - Math.min(...xs)), h = Math.max(40, Math.max(...ys) - Math.min(...ys));
  const s = 80 / Math.max(w, h), cx = (Math.max(...xs) + Math.min(...xs)) / 2, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  const P = pts.map(([x, y]) => [50 + (x - cx) * s, 50 - (y - cy) * s]);
  const d = P.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  return el('span', {
    class: 'ms-sketch', 'aria-hidden': 'true',
    html: `<svg viewBox="0 0 100 100"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>`
      + `<circle cx="${P[0][0].toFixed(1)}" cy="${P[0][1].toFixed(1)}" r="4.5" class="to"/>`
      + P.slice(1).map((p) => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.6"/>`).join('') + '</svg>',
  });
}
