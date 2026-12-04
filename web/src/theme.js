// Daylight ("light", default) and Night ("dark") themes, plus optional "system" preference.
// index.html sets data-theme before first paint so there is no flash of the wrong theme.
import { store, save } from './util.js';

const KEY = 'fpvspots:theme';
const SYSTEM_DARK = matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set();

export const themePref = () => store(KEY, 'light');
export const theme = () => {
  const p = themePref();
  if (p === 'light' || p === 'dark') return p;
  return SYSTEM_DARK.matches ? 'dark' : 'light';
};

function apply() {
  const resolved = theme();
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = resolved === 'dark' ? '#201d1a' : '#fdf6e8';
  listeners.forEach((fn) => fn(resolved));
}

export function setTheme(pref) {
  save(KEY, pref);
  apply();
}

export const toggleTheme = () => setTheme(theme() === 'dark' ? 'light' : 'dark');
export const onTheme = (fn) => listeners.add(fn);

SYSTEM_DARK.addEventListener('change', () => themePref() === 'system' && apply());
apply();
