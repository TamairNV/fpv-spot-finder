// Betaflight stick curves, in Betaflight's own units (`set roll_rc_rate = ...`), so numbers can be copied
// straight from a quad and back. Formulas follow applyActualRates and its four sisters in Betaflight 4.5
// src/main/fc/rc.c. Pure.

export const RATE_TYPES = ['betaflight', 'raceflight', 'kiss', 'actual', 'quick'];
export const RATE_LABEL = { actual: 'Actual', betaflight: 'Betaflight', quick: 'Quick', kiss: 'KISS', raceflight: 'RaceFlight' };
export const AXES = ['roll', 'pitch', 'yaw'];
export const LIMIT_TYPES = ['off', 'scale', 'clip'];
/** What the three numbers of an axis are called, and how Betaflight's own screen shows them: shown = stored * k, stored from lo to hi (its
 * ratesSettingLimits). start: where that screen starts from when you pick the type */
export const RATE_FIELDS = {
  betaflight: { rc: { label: 'RC rate', k: 0.01, lo: 1, hi: 255 }, srate: { label: 'Super rate', k: 0.01, lo: 0, hi: 100 }, expo: { label: 'RC expo', k: 0.01, lo: 0, hi: 100 }, start: { rc: 100, srate: 70, expo: 0 } },
  raceflight: { rc: { label: 'Rate', k: 10, lo: 1, hi: 200 }, srate: { label: 'Acro+', k: 1, lo: 0, hi: 255 }, expo: { label: 'Expo', k: 1, lo: 0, hi: 100 }, start: { rc: 37, srate: 80, expo: 50 } },
  kiss: { rc: { label: 'RC rate', k: 0.01, lo: 1, hi: 255 }, srate: { label: 'Rate', k: 0.01, lo: 0, hi: 99 }, expo: { label: 'RC curve', k: 0.01, lo: 0, hi: 100 }, start: { rc: 100, srate: 70, expo: 0 } },
  actual: { rc: { label: 'Centre', k: 10, lo: 1, hi: 200 }, srate: { label: 'Max rate', k: 10, lo: 1, hi: 200 }, expo: { label: 'Expo', k: 0.01, lo: 0, hi: 100 }, start: { rc: 7, srate: 67, expo: 0 } },
  quick: { rc: { label: 'RC rate', k: 0.01, lo: 1, hi: 255 }, srate: { label: 'Max rate', k: 10, lo: 1, hi: 200 }, expo: { label: 'Expo', k: 0.01, lo: 0, hi: 100 }, start: { rc: 100, srate: 67, expo: 0 } },
};
export const RATE_LIMIT = 1998; // deg/s, SETPOINT_RATE_LIMIT_MAX

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// x: stick -1..1 -> deg/s. r = { rc, srate, expo } as the CLI stores them, and if set: limit (deg/s), rcExpo (Quick
// rates with `quickrates_rc_expo = ON`).
export function stickRate(type, r, x) {
  x = clamp(x, -1, 1);
  const a = Math.abs(x);
  const e = (r.expo || 0) / 100;
  let out;
  if (type === 'betaflight') {
    const c = x * a ** 3 * e + x * (1 - e);
    let rc = r.rc / 100;
    if (rc > 2) rc += 14.54 * (rc - 2);
    out = 200 * rc * c;
    // the super factor uses the stick before expo, as the firmware does
    if (r.srate) out *= 1 / clamp(1 - a * (r.srate / 100), 0.01, 1);
  } else if (type === 'quick') {
    const rc = Math.max(1, r.rc * 2);
    const max = Math.max(r.srate * 10, rc);
    const sf = (max / rc - 1) / (max / rc);
    const curve = a ** 3 * e + a * (1 - e);
    out = (r.rcExpo ? Math.sign(x) * curve : x) * rc * (1 / clamp(1 - curve * sf, 0.01, 1));
  } else if (type === 'raceflight') {
    out = 10 * r.rc * (1 + e * (x * x - 1)) * x * (1 + a * (r.srate / 100));
  } else if (type === 'kiss') {
    out = 2 * r.rc * (x ** 3 * e + x * (1 - e)) / clamp(1 - a * (r.srate / 100), 0.01, 1);
  } else {
    const curve = a * (x ** 5 * e + x * (1 - e));
    const centre = r.rc * 10;
    out = x * centre + Math.max(0, r.srate * 10 - centre) * curve;
  }
  const top = Math.min(RATE_LIMIT, r.limit || RATE_LIMIT);
  return clamp(out, -top, top);
}

// thr 0..1 -> 0..1 with Betaflight's thr_mid / thr_expo
export function throttleCurve(thr, { mid = 50, expo = 0 } = {}) {
  // the firmware works out 12 points in whole numbers and joins them up
  const point = (i) => {
    const d = 10 * i - mid, y = d > 0 ? 100 - mid : d < 0 ? mid : 1;
    return 10 * mid + Math.trunc((d * (100 - expo + Math.trunc((expo * d * d) / (y * y)))) / 10);
  };
  const t = clamp(thr, 0, 1) * 10, i = Math.min(9, Math.floor(t));
  return clamp((point(i) + (point(i + 1) - point(i)) * (t - i)) / 1000, 0, 1);
}

/** Throttle after the curve -> what the motors may have of it (applyThrottleLimit in flight/mixer.c) */
export function throttleLimit(t, { limit = 'off', limitPct = 100 } = {}) {
  return limit === 'scale' ? t * limitPct / 100 : limit === 'clip' ? Math.min(t, limitPct / 100) : t;
}

const top3 = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
/** The same axis in another type's numbers, as close to the same curve as those allow */
export function convertAxis(from, r, to) {
  if (from === to) return { ...r };
  const f = RATE_FIELDS[to], want = top3.map((x) => stickRate(from, r, x)), { limit } = r, keep = limit ? { limit } : {};
  // deg/s off, and round the middle, where you fly most, as a share as well
  const off = (q) => top3.reduce((s, x, i) => { const d = stickRate(to, q, x) - want[i]; return s + d * d * (1 + 40 / (1 + Math.abs(want[i]))); }, 0);
  let best = null, least = Infinity;
  const go = (q) => { const e = off(q); if (e < least) { least = e; best = q; return true; } return false; };
  for (let a = 0; a <= 12; a++) for (let b = 0; b <= 12; b++) for (let c = 0; c <= 8; c++) go({ rc: Math.round(f.rc.lo + (f.rc.hi - f.rc.lo) * (a / 12) ** 2), srate: Math.round(f.srate.lo + (f.srate.hi - f.srate.lo) * b / 12), expo: Math.round(100 * c / 8), ...keep });
  for (let step = 16; step >= 1; step = step > 1 ? step >> 1 : 0) for (let more = true, n = 0; more && n < 60; n++) {
    more = false;
    for (const d of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, -1, 0], [0, 1, 1], [0, 1, -1], [1, 0, 1], [1, 0, -1]]) for (const s of [step, -step]) {
      const at = (k, i) => clamp(best[k] + d[i] * s, f[k].lo, f[k].hi);
      if (go({ rc: at('rc', 0), srate: at('srate', 1), expo: at('expo', 2), ...keep })) more = true;
    }
  }
  return best;
}

export const convertRates = (r, to) => ({ ...r, type: to, ...Object.fromEntries(AXES.map((a) => [a, convertAxis(r.type, r[a], to)])) });

const KEYS = {
  roll_rc_rate: ['roll', 'rc'], pitch_rc_rate: ['pitch', 'rc'], yaw_rc_rate: ['yaw', 'rc'],
  roll_srate: ['roll', 'srate'], pitch_srate: ['pitch', 'srate'], yaw_srate: ['yaw', 'srate'],
  roll_expo: ['roll', 'expo'], pitch_expo: ['pitch', 'expo'], yaw_expo: ['yaw', 'expo'],
};

/** What a new rate profile has in the firmware. A diff only lists what differs from this */
export const BF_DEFAULT = {
  type: 'actual',
  roll: { rc: 7, srate: 67, expo: 0 }, pitch: { rc: 7, srate: 67, expo: 0 }, yaw: { rc: 7, srate: 67, expo: 0 },
  thrMid: 50, thrExpo: 0, limit: 'off', limitPct: 100,
};

/** Reads a pasted Betaflight CLI `diff` / `dump`, or a few `set` lines out of one -> { rates, found, selected, profiles }: the profile in use
 * (the last bare `rateprofile N`), its number, and every one the text has ({ 0: rates, ... }; null when it names none). null: nothing usable */
export function parseBetaflight(text, base = BF_DEFAULT) {
  const profiles = new Map();
  let cur = 0, selected = 0, chosen = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/^#.*$/, '').trim();
    const p = /^rateprofile\s+(\d+)$/i.exec(line);
    if (p) { cur = selected = Number(p[1]); chosen = true; continue; }
    const m = /^set\s+(\w+)\s*=\s*(\S.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim(), n = Number(val);
    const put = (f) => { if (!profiles.has(cur)) profiles.set(cur, {}); f(profiles.get(cur)); };
    if (key === 'rates_type') put((d) => { const t = val.toLowerCase(); if (RATE_TYPES.includes(t)) { d.type = t; delete d.odd; } else d.odd = val; });
    else if (KEYS[key] && Number.isFinite(n)) put((d) => { d[key] = clamp(Math.round(n), 0, 255); });
    else if (/^(roll|pitch|yaw)_rate_limit$/.test(key) && n >= 200) put((d) => { (d.limits ||= {})[key.split('_')[0]] = Math.min(RATE_LIMIT, n); });
    else if (key === 'quickrates_rc_expo') put((d) => { d.rcExpo = /^on$/i.test(val); });
    else if ((key === 'thr_mid' || key === 'thr_expo') && Number.isFinite(n)) put((d) => { d[key] = clamp(Math.round(n), 0, 100); });
    else if (key === 'throttle_limit_type' && LIMIT_TYPES.includes(val.toLowerCase())) put((d) => { d.limit = val.toLowerCase(); });
    else if (key === 'throttle_limit_percent' && n >= 25 && n <= 100) put((d) => { d.limitPct = Math.round(n); });
    else if (key === 'rateprofile_name' && val !== '-') put((d) => { d.name = val.slice(0, 8); });
  }
  // a diff says nothing about a profile that's still the firmware's own, even when it's the one in use
  const got = profiles.get(selected) || (chosen && profiles.size ? {} : null);
  if (!got) return null;
  if (got.odd) return { error: `${got.odd} rates aren\u2019t supported here. In Betaflight, switch the rates type to Actual and copy again.` };
  const full = (d) => {
    const out = JSON.parse(JSON.stringify(base));
    if (d.type) out.type = d.type;
    for (const [k, [axis, f]] of Object.entries(KEYS)) if (k in d) out[axis][f] = d[k];
    for (const a of AXES) { if (d.limits?.[a]) out[a].limit = d.limits[a]; if (d.rcExpo) out[a].rcExpo = true; }
    if ('thr_mid' in d) out.thrMid = d.thr_mid;
    if ('thr_expo' in d) out.thrExpo = d.thr_expo;
    for (const k of ['limit', 'limitPct', 'name']) if (k in d) out[k] = d[k];
    return out;
  };
  const all = chosen ? Object.fromEntries([...profiles, ...(profiles.has(selected) ? [] : [[selected, {}]])].filter(([, d]) => !d.odd).map(([k, d]) => [k, full(d)])) : null;
  return { rates: full(got), found: Object.keys(got).length, selected, profiles: all };
}

/** Rates -> lines for Betaflight's CLI. No `rateprofile` and no `save`: they go into the profile that's in use there, and saving is up to the pilot */
export function toBetaflight(r) {
  const out = [`set rates_type = ${r.type.toUpperCase()}`];
  for (const [k, [axis, f]] of Object.entries(KEYS)) out.push(`set ${k} = ${r[axis][f]}`);
  for (const a of AXES) out.push(`set ${a}_rate_limit = ${r[a].limit || RATE_LIMIT}`);
  if (r.type === 'quick') out.push(`set quickrates_rc_expo = ${r.roll.rcExpo ? 'ON' : 'OFF'}`);
  out.push(`set thr_mid = ${r.thrMid}`, `set thr_expo = ${r.thrExpo}`, `set throttle_limit_type = ${(r.limit || 'off').toUpperCase()}`, `set throttle_limit_percent = ${r.limitPct ?? 100}`);
  return out.join('\n');
}
