// Betaflight stick curves, in Betaflight's own units (`set roll_rc_rate = ...`), so numbers can be copied
// straight from a quad. Formulas follow applyActualRates / applyBetaflightRates / applyQuickRates in
// Betaflight 4.5 src/main/fc/rc.c. Pure.

export const RATE_TYPES = ['actual', 'betaflight', 'quick'];
export const RATE_LABEL = { actual: 'Actual', betaflight: 'Betaflight', quick: 'Quick' };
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

const KEYS = {
  roll_rc_rate: ['roll', 'rc'], pitch_rc_rate: ['pitch', 'rc'], yaw_rc_rate: ['yaw', 'rc'],
  roll_srate: ['roll', 'srate'], pitch_srate: ['pitch', 'srate'], yaw_srate: ['yaw', 'srate'],
  roll_expo: ['roll', 'expo'], pitch_expo: ['pitch', 'expo'], yaw_expo: ['yaw', 'expo'],
};

// Reads rates out of a pasted Betaflight CLI `diff` / `dump`. With several rate profiles, the selected one
// wins (the last bare `rateprofile N` line). Returns { rates, found } or null when there's nothing usable.
// `base` fills what a diff leaves out: a diff only lists what differs from the firmware's defaults.
export const BF_DEFAULT = {
  type: 'actual',
  roll: { rc: 7, srate: 67, expo: 0 }, pitch: { rc: 7, srate: 67, expo: 0 }, yaw: { rc: 7, srate: 67, expo: 0 },
  thrMid: 50, thrExpo: 0,
};
export function parseBetaflight(text, base = BF_DEFAULT) {
  const profiles = new Map();
  let cur = 0, selected = 0, chosen = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/^#.*$/, '').trim();
    const p = /^rateprofile\s+(\d+)$/i.exec(line);
    if (p) { cur = selected = Number(p[1]); chosen = true; continue; }
    const m = /^set\s+(\w+)\s*=\s*(\S+)$/i.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2];
    if (!profiles.has(cur)) profiles.set(cur, {});
    const dst = profiles.get(cur);
    if (key === 'rates_type') {
      const t = val.toLowerCase();
      if (RATE_TYPES.includes(t)) dst.type = t;
      else dst.odd = val;
    } else if (KEYS[key] && Number.isFinite(Number(val))) {
      dst[key] = clamp(Number(val), 0, 255);
    } else if (/^(roll|pitch|yaw)_rate_limit$/.test(key) && Number(val) >= 200) {
      (dst.limits ||= {})[key.split('_')[0]] = Math.min(RATE_LIMIT, Number(val));
    } else if (key === 'quickrates_rc_expo') {
      dst.rcExpo = /^on$/i.test(val);
    } else if ((key === 'thr_mid' || key === 'thr_expo') && Number.isFinite(Number(val))) {
      dst[key] = clamp(Number(val), 0, 100);
    }
  }
  // a diff says nothing about a profile that's still the firmware's own, even when it's the one in use
  const got = profiles.get(selected) || (chosen && profiles.size ? {} : null);
  if (!got) return null;
  if (got.odd) return { error: `${got.odd} rates aren't supported here. In Betaflight, switch the rates type to Actual and copy again.` };
  const out = JSON.parse(JSON.stringify(base));
  if (got.type) out.type = got.type;
  for (const [k, [axis, f]] of Object.entries(KEYS)) if (k in got) out[axis][f] = got[k];
  for (const a of ['roll', 'pitch', 'yaw']) {
    if (got.limits?.[a]) out[a].limit = got.limits[a];
    if (got.rcExpo) out[a].rcExpo = true;
  }
  if ('thr_mid' in got) out.thrMid = got.thr_mid;
  if ('thr_expo' in got) out.thrExpo = got.thr_expo;
  return { rates: out, found: Object.keys(got).length };
}
