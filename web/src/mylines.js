// The pilot's own lines, kept on this device as link codes (the code holds the spot's centre, so a line is
// still found after a re-score has given its spot a new id).
import { haversine, store, save } from './util.js';
import { decodeLine, encodeLine, shiftLine } from './lineedit.js';

const KEY = 'fpvspots:mylines';
const MAX = 60;
const SAME_M = 150;

const all = () => { const v = store(KEY, []); return Array.isArray(v) ? v.filter((e) => e && typeof e.c === 'string') : []; };
const at = (e, profile, centre) => {
  if (e.p !== profile) return null;
  const d = decodeLine(e.c);
  return d && haversine(d.centre, centre) <= SAME_M ? d : null;
};

// A decoded link, fitted to this spot; null if it belongs somewhere else.
export function fitLine(code, centre) {
  const d = decodeLine(code);
  if (!d || haversine(d.centre, centre) > SAME_M) return null;
  return shiftLine(d.line, d.centre, centre);
}

// The address keeps a shared line while you look at it (so a refresh does too), and loses it once you move on.
export function forgetSharedLink() {
  const u = new URL(location.href);
  if (!u.searchParams.has('line')) return;
  u.searchParams.delete('line');
  history.replaceState(history.state, '', u.pathname + u.search + u.hash);
}

export function myLine(profile, centre) {
  for (const e of all()) {
    const d = at(e, profile, centre);
    if (d) return shiftLine(d.line, d.centre, centre);
  }
  return null;
}

export function saveMyLine(profile, centre, line) {
  const rest = all().filter((e) => !at(e, profile, centre));
  if (line?.moves?.length) rest.unshift({ p: profile, c: encodeLine(line, centre), t: Date.now() });
  save(KEY, rest.slice(0, MAX));
}
