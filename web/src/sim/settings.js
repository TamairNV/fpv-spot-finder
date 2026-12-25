// Everything the sim remembers, in one localStorage entry. Anything missing or broken falls back to a default, so an
// old or damaged save never stops a flight. Pure.
import { QUADS } from './quads.js';
import { RATE_TYPES, BF_DEFAULT } from './rates.js';
import { validMap } from './radio.js';

export const SIM_KEY = 'fpvspots:sim';
const SHOW = ['off', 'next', 'all'];
const num = (v, lo, hi, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.min(hi, Math.max(lo, Number(v))) : d);
const pick = (v, list, d) => (list.includes(v) ? v : d);

export function cleanRates(r, d = BF_DEFAULT) {
  if (!r || typeof r !== 'object') return JSON.parse(JSON.stringify(d));
  const axis = (k) => ({ rc: num(r[k]?.rc, 1, 255, d[k].rc), srate: num(r[k]?.srate, 0, 200, d[k].srate), expo: num(r[k]?.expo, 0, 100, d[k].expo),
    ...(r[k]?.limit ? { limit: num(r[k].limit, 200, 1998, 1998) } : {}), ...(r[k]?.rcExpo ? { rcExpo: true } : {}) });
  return { type: pick(r.type, RATE_TYPES, d.type), roll: axis('roll'), pitch: axis('pitch'), yaw: axis('yaw'), thrMid: num(r.thrMid, 0, 100, 50), thrExpo: num(r.thrExpo, 0, 100, 0) };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Two tabs, one store: what this one changed since `was` goes over what's saved now; radios and quads one by one */
export function mergeSettings(saved, was, mine) {
  const s = saved && typeof saved === 'object' ? saved : {}, out = { ...s };
  for (const k of Object.keys(mine)) {
    if (k === 'radios' || k === 'tune') {
      const at = s[k] && typeof s[k] === 'object' ? s[k] : {}; out[k] = { ...at };
      for (const q of Object.keys(mine[k])) if (!at[q] || !same(mine[k][q], was[k]?.[q])) out[k][q] = mine[k][q];
    } else if (!(k in s) || !same(mine[k], was[k])) out[k] = mine[k];
  }
  return out;
}

export function cleanSettings(raw = {}, kit = {}) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const tune = {};
  for (const [k, q] of Object.entries(QUADS)) {
    const t = s.tune?.[k] || {};
    tune[k] = { rates: cleanRates(t.rates, q.rates), tilt: num(t.tilt, 0, 60, q.cam.tilt), hfov: num(t.hfov, 80, 128, q.cam.hfov) };
  }
  const radios = {};
  for (const [k, r] of Object.entries(s.radios || {})) {
    if (validMap(r?.map)) radios[k] = { name: String(r.name || 'Radio').slice(0, 60), map: { ...r.map, switches: r.map.switches || {} } };
  }
  return {
    quad: Object.hasOwn(QUADS, s.quad) ? s.quad : null,             // null: whatever suits the spot
    mode: pick(s.mode, ['acro', 'angle'], 'acro'),
    tune,
    radios,
    stickMode: pick(s.stickMode, [1, 2, 3, 4], 2),
    analog: s.analog !== false,
    range: pick(s.range, ['real', 'free'], 'real'),
    powerMw: pick(s.powerMw, [25, 200, 400, 600, 1000], kit.powerMw || 25),
    antenna: pick(s.antenna, ['stubby', 'pagoda', 'patch', 'combo'], kit.antenna || 'pagoda'),
    light: pick(s.light, ['summer', 'golden', 'sunset', 'mist', 'grey', 'night', 'now'], 'summer'),
    osd: s.osd !== false,
    volume: num(s.volume, 0, 1, 0.5),
    endless: Boolean(s.endless),
    wind: pick(s.wind, ['now', 'none', 'breeze', 'windy'], 'now'),
    fly: pick(s.fly, ['free', 'first', 'style', 'line', 'tour'], 'free'),
    showLine: { free: pick(s.showLine?.free, SHOW, 'off'), line: pick(s.showLine?.line, SHOW, 'next') },
    flip: s.flip !== false,
    ghost: s.ghost !== false,
    grass: s.grass !== false,
    traffic: s.traffic !== false,
    streets: s.streets !== false,
    season: pick(s.season, ['summer', 'autumn'], 'summer'),
    nearPaint: s.nearPaint !== false,
    guides: Boolean(s.guides),
    fullscreen: s.fullscreen !== false,
  };
}
