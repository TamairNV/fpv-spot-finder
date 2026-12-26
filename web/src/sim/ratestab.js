// The Rates tab of the simulator's menu, laid out like Betaflight's own: four rate profiles, the five rates types with their numbers and curves,
// the throttle's curve and limit, and the way in from and out to Betaflight's CLI. With a radio on, the curves show where the sticks are and
// the quad behind the menu turns as fast as it would in the air.
import { el } from '../util.js';
import { AXES, BF_DEFAULT, LIMIT_TYPES, RATE_FIELDS, RATE_LABEL, RATE_TYPES, convertRates, parseBetaflight, stickRate, throttleCurve, throttleLimit, toBetaflight } from './rates.js';
import { cleanRates } from './settings.js';
import { readSticks } from './radio.js';

const NAME = { roll: 'Roll', pitch: 'Pitch', yaw: 'Yaw' }, W = 340, H = 190, TW = 340, TH = 96;
const flat = (rc, srate, expo, yaw = [rc, srate, expo]) => ({ type: 'actual', roll: { rc, srate, expo }, pitch: { rc, srate, expo }, yaw: { rc: yaw[0], srate: yaw[1], expo: yaw[2] } });
/** Places to start from. The first is the firmware's own; the others are typical numbers for that sort of flying, nobody's in particular */
export const STARTS = {
  bf: ['Betaflight default', BF_DEFAULT],
  easy: ['First flights', flat(6, 36, 20)],
  cine: ['Cinematic', flat(5, 42, 35, [5, 30, 35])],
  free: ['Freestyle', flat(10, 85, 30, [10, 70, 30])],
  race: ['Racing', flat(16, 60, 10, [16, 50, 10])],
};
const copy = (o) => JSON.parse(JSON.stringify(o));
/** The top of the graph: a round number over the fastest axis */
export const graphTop = (r) => Math.max(400, Math.ceil(Math.max(...AXES.map((a) => stickRate(r.type, r[a], 1))) / 200 - 1e-6) * 200);
export function ratePath(r, axis, top) {
  let d = ''; for (let k = -40; k <= 40; k++) d += `${d ? 'L' : 'M'}${(W / 2 + k / 40 * (W / 2 - 8)).toFixed(1)} ${(H / 2 - stickRate(r.type, r[axis], k / 40) / top * (H / 2 - 8)).toFixed(1)}`;
  return d;
}
export const throttleOut = (r, t) => throttleLimit(throttleCurve(t, { mid: r.thrMid, expo: r.thrExpo }), r);
const thrX = (t) => 8 + t * (TW - 16), thrY = (v) => TH - 8 - v * (TH - 16);

/** sim: FlySim. -> what goes into the menu; sets sim.live, which runs every frame while a radio is on */
export function ratesTab(sim) {
  const t = sim.tune, r = t.rates, F = RATE_FIELDS[r.type];
  const use = (rates) => { t.profiles[t.profile] = t.rates = sim.quad.rates = rates; };
  const again = (said = '') => { sim.save(); sim.ratesSaid = said; sim.drawCard(); };
  const keep = () => { sim.ratesAll = null; sim.ratesWas = { key: sim.key, tune: copy({ rates: t.rates, profile: t.profile, profiles: t.profiles }) }; };          // for Undo
  const put = (key, from) => { const q = sim.set.tune[key]; q.profiles = copy(from.profiles); q.profile = from.profile; q.rates = q.profiles[q.profile]; if (key === sim.key) sim.quad.rates = q.rates; };

  // --- the curves
  const graph = el('div', { class: 'sim-curve' }), dots = {}, now = {}, paths = {}, tops = {};
  graph.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="How fast it turns at each stick position"><path class="grid" d="M${W / 2} 8V${H - 8}M8 ${H / 2}H${W - 8}M${W / 4 + 4} 8V${H - 8}M${W * 3 / 4 - 4} 8V${H - 8}"/>`
    + [...AXES].reverse().map((a) => `<path class="line ${a}"/>`).join('') + AXES.map((a) => `<circle class="dot ${a}" r="5" visibility="hidden"/>`).join('')
    + `<text class="top" x="${W / 2 + 6}" y="17"></text>${AXES.map((a, i) => `<text class="now ${a}" x="12" y="${20 + i * 17}"></text>`).join('')}</svg>`;
  for (const a of AXES) { paths[a] = graph.querySelector(`.line.${a}`); dots[a] = graph.querySelector(`.dot.${a}`); now[a] = graph.querySelector(`.now.${a}`); }
  const thr = el('div', { class: 'sim-curve' });
  thr.innerHTML = `<svg viewBox="0 0 ${TW} ${TH}" role="img" aria-label="Throttle stick to power"><path class="grid" d="M8 ${TH - 8}H${TW - 8}M8 ${TH / 2}H${TW - 8}M${TW / 2} 8V${TH - 8}"/><path class="line thr"/><circle class="dot thr" r="5" visibility="hidden"/><text class="now" x="12" y="20"></text></svg>`;
  let top = 400;
  const draw = () => {
    top = graphTop(r); graph.querySelector('.top').textContent = `${top}\u00b0/s`;
    for (const a of AXES) { paths[a].setAttribute('d', ratePath(r, a, top)); if (tops[a]) tops[a].textContent = `${Math.round(stickRate(r.type, r[a], 1))}`; }
    let d = ''; for (let k = 0; k <= 50; k++) d += `${d ? 'L' : 'M'}${thrX(k / 50).toFixed(1)} ${thrY(throttleOut(r, k / 50)).toFixed(1)}`;
    thr.querySelector('.line').setAttribute('d', d);
  };

  // --- the numbers
  const number = (o, f, { k, lo, hi }, label) => {
    const show = () => Number((o[f] * k).toFixed(2)), read = () => Math.round(Math.min(hi, Math.max(lo, Number(i.value) / k)));
    const i = el('input', { type: 'number', inputmode: 'decimal', step: k, min: Number((lo * k).toFixed(2)), max: Number((hi * k).toFixed(2)), 'aria-label': label, value: show(),
      onfocus: () => { i.was = o[f]; keep(); i.select(); },
      oninput: () => { if (i.value !== '' && Number.isFinite(Number(i.value))) { o[f] = read(); draw(); } },
      onchange: () => { if (i.value === '') o[f] = i.was ?? o[f]; i.value = show(); draw(); sim.save(); } });
    return i;
  };
  const row = (a) => el('tr', {}, el('th', { scope: 'row', class: a }, NAME[a]), ...['rc', 'srate', 'expo'].map((f) => el('td', {}, number(r[a], f, F[f], `${NAME[a]} ${F[f].label}`))), tops[a] = el('td', { class: 'max' }));
  const table = el('table', {}, el('thead', {}, el('tr', {}, el('th', {}), ...['rc', 'srate', 'expo'].map((f) => el('th', { scope: 'col' }, F[f].label)), el('th', { scope: 'col' }, 'Max \u00b0/s'))), el('tbody', {}, AXES.map(row)));
  const part = { k: 0.01, lo: 0, hi: 100 };
  const field = (label, i) => el('label', {}, el('span', {}, label), i);

  // --- in from Betaflight, and out to it
  const paste = el('textarea', { rows: 3, placeholder: 'Betaflight > CLI > type diff all > copy it all in here', 'aria-label': 'Betaflight CLI text' });
  const said = el('p', { class: 'sim-said', role: 'status' }, sim.ratesSaid || ''); sim.ratesSaid = '';
  paste.addEventListener('input', () => {
    if (!paste.value.trim()) { said.textContent = ''; return; }
    if (paste.value === sim.ratesOut) return;
    const got = parseBetaflight(paste.value);
    if (!got || got.error) { said.textContent = got?.error || 'No rates in that text yet.'; return; }
    keep();
    const all = Object.entries(got.profiles || {}).filter(([k]) => k < 4);
    if (all.length && got.selected < 4) { for (const [k, v] of all) t.profiles[k] = cleanRates(v); t.profile = got.selected; use(t.profiles[t.profile]); again(all.length > 1 ? `Your ${all.length} rate profiles are in. Number ${t.profile + 1} is the one in use.` : 'Your rates are in.'); } else { use(cleanRates(got.rates)); again('Your rates are in.'); }
  });
  const out = async () => {
    sim.ratesOut = toBetaflight(r);
    try { await navigator.clipboard.writeText(sim.ratesOut); said.textContent = 'Copied. Paste it into Betaflight\u2019s CLI, check the Rates screen there, then type save.'; } catch { paste.value = sim.ratesOut; paste.focus(); paste.select(); said.textContent = 'Copy the lines above into Betaflight\u2019s CLI.'; }
  };

  // --- live
  draw();
  sim.live = (time) => {
    const on = sim.radio; if (!on) return;
    const s = readSticks(sim.map, sim.pad), deg = {};
    for (const a of AXES) {
      const v = deg[a] = stickRate(r.type, r[a], s[a]);
      dots[a].setAttribute('visibility', 'visible'); dots[a].setAttribute('cx', W / 2 + s[a] * (W / 2 - 8)); dots[a].setAttribute('cy', H / 2 - v / top * (H / 2 - 8));
      now[a].textContent = `${NAME[a]} ${Math.round(v)}\u00b0/s`;
    }
    if (!sim.map.sprung) {
      const v = throttleOut(r, s.throttle), d = thr.querySelector('.dot'); d.setAttribute('visibility', 'visible'); d.setAttribute('cx', thrX(s.throttle)); d.setAttribute('cy', thrY(v));
      thr.querySelector('.now').textContent = `Power ${Math.round(v * 100)}%`;
    }
    sim.tryRates(deg, time);
  };

  const limited = r.limit !== 'off';
  return [
    sim.choice('Rate profile', t.profiles.map((q, k) => [k, q.name || `${k + 1}`]), t.profile, (k) => { t.profile = k; use(t.profiles[k]); again(); }),
    el('div', { class: 'sim-row' }, el('span', {}, 'Rates type'), sim.select(RATE_TYPES.map((k) => [k, RATE_LABEL[k]]), r.type, (v) => { keep(); use(cleanRates(convertRates(r, v))); again(`Changed to ${RATE_LABEL[v]} numbers with as near the same feel as they allow.`); })),
    graph,
    sim.radio ? null : el('p', { class: 'sim-note' }, 'Switch your radio on and move the sticks: they show on the curves, and the quad turns with them.'),
    el('div', { class: 'sim-rates' }, table),
    sim.set.mode === 'angle' ? el('p', { class: 'sim-note' }, 'Self-level is on (Quad tab): roll and pitch rates only count in Acro.') : null,
    el('h3', {}, 'Throttle'),
    thr,
    el('div', { class: 'sim-thr' },
      field('Mid', number(r, 'thrMid', part, 'Throttle mid')), field('Expo', number(r, 'thrExpo', part, 'Throttle expo')),
      field('Limit', sim.select(LIMIT_TYPES.map((k) => [k, { off: 'Off', scale: 'Scale', clip: 'Clip' }[k]]), r.limit, (v) => { keep(); r.limit = v; if (v !== 'off' && r.limitPct === 100) r.limitPct = 80; again(); })),
      limited ? field('Limit %', number(r, 'limitPct', { k: 1, lo: 25, hi: 100 }, 'Throttle limit in per cent')) : null),
    el('div', { class: 'sim-row' }, el('span', {}, 'Start from'), sim.select([['', 'Pick one\u2026'], ...Object.entries(STARTS).map(([k, [l]]) => [k, l])], '', (v) => { if (!v) return; keep(); use(cleanRates({ ...copy(STARTS[v][1]), ...(r.name ? { name: r.name } : {}) })); again(`${STARTS[v][0]} rates are in profile ${t.profile + 1}.`); })),
    el('h3', {}, 'Same as your real quad'),
    el('p', {}, 'Paste your rates out of Betaflight, all profiles at once if you like:'), paste, said,
    el('div', { class: 'sim-two' }, el('button', { onclick: out }, 'Copy for Betaflight'), el('button', { onclick: () => { keep(); sim.ratesAll = copy(sim.set.tune); for (const k of Object.keys(sim.set.tune)) put(k, copy(t)); again('All four quads have these rates now.'); } }, 'Use on every quad')),
    sim.ratesWas || sim.ratesAll ? el('button', { class: 'sim-link sim-undo', onclick: () => {
      if (sim.ratesAll) for (const [k, v] of Object.entries(sim.ratesAll)) put(k, v); else put(sim.ratesWas.key, sim.ratesWas.tune);
      sim.ratesAll = sim.ratesWas = null; again('Back to how it was.');
    } }, 'Undo the last change') : null,
    el('button', { class: 'sim-link', onclick: () => { keep(); use(cleanRates(sim.spec.rates)); again('This profile has the simulator\u2019s own rates again.'); } }, 'Back to this quad\u2019s default rates'),
  ].filter(Boolean);
}
