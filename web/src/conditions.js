// Sun times (computed locally) and wind/rain: from our API (/api/weather: Apple WeatherKit, or Open-Meteo
// when WeatherKit isn't set up), else straight from Open-Meteo when the API can't be reached.
import { isUS } from './country.js';
import SunCalc from 'suncalc';
import { el, SANDBOXED } from './util.js';

const hm = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

export function sunTimes(lon, lat, date = new Date()) {
  const t = SunCalc.getTimes(date, lat, lon);
  return {
    sunrise: t.sunrise, sunset: t.sunset,
    goldenMorningEnd: t.goldenHourEnd, goldenEveningStart: t.goldenHour,
  };
}

// Where the sun is in the middle of each golden hour today: { am, pm } of { time, bearing (° from north) }.
export function goldenSun(lon, lat, date = new Date()) {
  const t = SunCalc.getTimes(date, lat, lon);
  const at = (a, b) => {
    const time = new Date((a.getTime() + b.getTime()) / 2);
    return { time: hm(time), bearing: ((SunCalc.getPosition(time, lat, lon).azimuth * 180) / Math.PI + 180) % 360 };
  };
  return { am: at(t.sunrise, t.goldenHourEnd), pm: at(t.goldenHour, t.sunset) };
}

export function sunBox(lon, lat) {
  const t = sunTimes(lon, lat);
  return el('div', { class: 'box' },
    el('h4', {}, 'Light today'),
    el('div', { class: 'small' }, `Sunrise ${hm(t.sunrise)} · golden till ${hm(t.goldenMorningEnd)}`),
    el('div', { class: 'small' }, `Golden from ${hm(t.goldenEveningStart)} · sunset ${hm(t.sunset)}`));
}

// Rough flyability for each hour. Gust limits are a judgement call, not a rule.
const LIMITS = {
  freestyle5: { gust: 28, wind: 20 },
  cine5: { gust: 28, wind: 20 },
  cine85: { gust: 12, wind: 8 },
};

const cache = new Map();
const WX_PREFIX = 'fpvspots:wx:';
const WX_TTL_MS = 30 * 60 * 1000;
const WX_MAX_KEYS = 10;

function readWxStorage(key) {
  try {
    const raw = localStorage.getItem(WX_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.t !== 'number' || Date.now() - parsed.t >= WX_TTL_MS || !parsed.data?.hourly) {
      localStorage.removeItem(WX_PREFIX + key);
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function writeWxStorage(key, data) {
  try {
    const now = Date.now();
    const wxKeys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(WX_PREFIX)) wxKeys.push(k);
    }
    if (wxKeys.length >= WX_MAX_KEYS) {
      const entries = wxKeys.map((k) => {
        try {
          const v = JSON.parse(localStorage.getItem(k) || '{}');
          return { k, t: typeof v.t === 'number' ? v.t : 0 };
        } catch {
          return { k, t: 0 };
        }
      }).sort((a, b) => a.t - b.t);
      for (const e of entries) {
        if (now - e.t >= WX_TTL_MS || entries.length >= WX_MAX_KEYS) {
          localStorage.removeItem(e.k);
          if (entries.filter((x) => localStorage.getItem(x.k)).length < WX_MAX_KEYS) break;
        }
      }
    }
    localStorage.setItem(WX_PREFIX + key, JSON.stringify({ t: now, data }));
  } catch { /* quota or sandboxed */ }
}

export async function weather(lon, lat) {
  const key = `${lon.toFixed(2)},${lat.toFixed(2)}`;
  if (cache.has(key)) return cache.get(key);
  const stored = SANDBOXED ? null : readWxStorage(key);
  if (stored) {
    const p = Promise.resolve(stored);
    cache.set(key, p);
    return p;
  }
  const direct = 'https://api.open-meteo.com/v1/forecast'
    + `?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`
    + '&hourly=wind_speed_10m,wind_gusts_10m,wind_direction_10m,precipitation_probability,precipitation'
    + `&wind_speed_unit=mph&timezone=${isUS() ? 'auto' : 'Europe%2FLondon'}&forecast_days=3`;
  const get = (url) => fetch(url).then((r) => {
    if (!r.ok) throw new Error(`weather ${r.status}`);
    return r.json();
  }).then((data) => {
    if (!data?.hourly?.time?.length) throw new Error('weather: empty');
    return data;
  });
  const ours = SANDBOXED || isUS() ? Promise.reject(new Error('no API'))
    : get(`/api/weather?lon=${lon.toFixed(4)}&lat=${lat.toFixed(4)}`);
  const p = ours.catch(() => get(direct).then((d) => ({ ...d, source: 'open-meteo' }))).then((data) => {
    if (!SANDBOXED) writeWxStorage(key, data);
    return data;
  });
  cache.set(key, p);
  p.catch(() => cache.delete(key));
  return p;
}

// Flyability for the next hour at one point, for the topbar pill and spot verdict strip.
export async function nowConditions(lon, lat, profile) {
  const w = await weather(lon, lat);
  const h = w.hourly;
  const now = Date.now();
  let i = h.time.findIndex((t) => new Date(t).getTime() > now - 1800e3);
  if (i < 0) i = 0;
  const lim = LIMITS[profile] || LIMITS.freestyle5;
  const gust = h.wind_gusts_10m[i], wind = h.wind_speed_10m[i], rain = h.precipitation_probability[i] ?? 0;
  const dir = h.wind_direction_10m?.[i] ?? 0;
  const cls = gust > lim.gust * 1.3 || rain > 60 ? 'no' : gust > lim.gust || wind > lim.wind || rain > 30 ? 'meh' : 'go';
  return { wind, gust, rain, dir, cls, source: w.source };
}

function noForecast(box, lon, lat) {
  box.replaceChildren(
    el('div', { class: 'sp-wind-head' }, el('span', { class: 'sp-wind-title' }, 'Wind and rain')),
    el('div', { class: 'muted small' }, 'Could not load the forecast here. ',
      el('a', { href: `https://www.windy.com/?${lat.toFixed(3)},${lon.toFixed(3)},13`, target: '_blank', rel: 'noopener' }, 'Open on Windy'),
      '.'));
}

// Apple requires its Weather mark and a link to its data sources wherever WeatherKit data is shown.
const APPLE_WX = 'https://weatherkit.apple.com/assets/branding/en/Apple_Weather_';
export function weatherCredit(source) {
  if (source === 'weatherkit') {
    return el('a', {
      class: 'wx-credit', href: 'https://developer.apple.com/weatherkit/data-source-attribution/',
      target: '_blank', rel: 'noopener', title: 'Weather data: Apple Weather (data sources)',
    },
    el('img', { class: 'wx-credit-dark', src: `${APPLE_WX}wht_en_2X_090122.png`, alt: 'Apple Weather', height: '12' }),
    el('img', { class: 'wx-credit-light', src: `${APPLE_WX}blk_en_2X_090122.png`, alt: 'Apple Weather', height: '12' }));
  }
  return el('a', { class: 'wx-credit muted small', href: 'https://open-meteo.com/', target: '_blank', rel: 'noopener' }, 'Weather: Open-Meteo');
}

export function weatherBox(lon, lat, profile) {
  const box = el('div', { class: 'box sp-wind' },
    el('div', { class: 'sp-wind-head' }, el('span', { class: 'sp-wind-title' }, 'Wind and rain')),
    el('div', { class: 'muted small' }, 'Loading forecast…'));
  if (SANDBOXED) {
    noForecast(box, lon, lat);
    return box;
  }
  weather(lon, lat).then((w) => {
    const lim = LIMITS[profile] || LIMITS.freestyle5;
    const now = Date.now();
    const h = w.hourly;
    const hours = [];
    let firstGood = null;
    for (let i = 0; i < h.time.length && hours.length < 15; i++) {
      const t = new Date(h.time[i]);
      if (t.getTime() < now - 3600e3) continue;
      const gust = h.wind_gusts_10m[i] ?? 0;
      const wind = h.wind_speed_10m[i] ?? 0;
      const prob = h.precipitation_probability?.[i] ?? 0;
      const mm = h.precipitation?.[i] ?? 0;
      const cls = gust > lim.gust * 1.3 || prob > 60 ? 'no' : gust > lim.gust || wind > lim.wind || prob > 30 ? 'meh' : 'go';
      if (cls === 'go' && !firstGood) firstGood = t;
      hours.push({
        time: `${String(t.getHours()).padStart(2, '0')}:00`,
        wind,
        gust,
        prob,
        mm,
      });
    }
    const maxV = Math.max(lim.gust * 1.4, ...hours.map((x) => Math.max(x.gust, x.wind, 1)));
    const plot = el('div', {
      class: 'sp-wind-plot',
      role: 'img',
      'aria-label': hours.map((x) => `${x.time} wind ${Math.round(x.wind)} mph, gusts ${Math.round(x.gust)} mph`).join(', '),
    },
    el('span', { class: 'sp-wind-limit', style: `bottom:${Math.min(100, (lim.gust / maxV) * 100)}%` }),
    ...hours.map((x) => {
      const over = x.gust > lim.gust;
      return el('span', {
        class: `sp-wind-col${over ? ' is-over' : ''}`,
        title: `${x.time} · ${Math.round(x.wind)} mph, gusts ${Math.round(x.gust)} mph, rain ${x.prob}%`,
      },
      el('span', { class: 'sp-wind-gust', style: `height:${Math.min(100, (x.gust / maxV) * 100)}%` }),
      el('span', { class: 'sp-wind-bar', style: `height:${Math.min(100, (x.wind / maxV) * 100)}%` }));
    }));

    const rainRow = el('div', { class: 'sp-wind-rain', 'aria-hidden': 'true' },
      ...hours.map((x) => {
        const cls = (x.mm >= 1.5 || x.prob >= 70) ? 'r3' : (x.mm >= 0.5 || x.prob >= 45) ? 'r2' : (x.mm >= 0.1 || x.prob >= 20) ? 'r1' : '';
        return el('span', { class: `sp-rain${cls ? ` ${cls}` : ''}`, title: `${x.time} rain ${x.prob}%` });
      }));

    const timeRow = el('div', { class: 'sp-wind-times', 'aria-hidden': 'true' },
      ...hours.map((x, i) => el('span', {}, i % 3 === 0 ? x.time : '')));

    const summary = firstGood
      ? `Next good window from ${firstGood.toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.`
      : 'No calm, dry hours in the next 15 h for this drone.';

    box.replaceChildren(
      el('div', { class: 'sp-wind-head' },
        el('span', { class: 'sp-wind-title' }, 'Wind and rain'),
        el('span', { class: 'sp-wind-unit' }, `mph, limit ${lim.gust}`)),
      plot,
      rainRow,
      timeRow,
      el('div', { class: 'muted small' }, summary),
      weatherCredit(w.source));
  }).catch(() => noForecast(box, lon, lat));
  return box;
}
