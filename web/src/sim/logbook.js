// The logbook: what you have flown on this device, and goals to fly for. It is told about every flight, whatever the mode. Pure.
import { Freestyle } from './freestyle.js';

export const LOG_KEY = 'fpvspots:simlog', SEE_M = 90;          // metres from a famous thing that count as having been there
const NIGHT = ['night'], BACK_M = 200, HOME_M = 4, LIMIT = 400;
const TRICKS = ['roll', 'front', 'back', 'loop', 'split', 'immelmann', 'yaw', 'dive'];
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const words = (v, max = LIMIT) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x.length < 80))].slice(-max) : []);

/** Goals, easiest first. of: how many it takes; at(log): how many there are */
export const GOALS = [
  { id: 'first', name: 'Off the ground', how: 'Fly for a minute in all', of: 60, at: (l) => l.secs },
  { id: 'lesson', name: 'First flight', how: 'Finish the five steps of First flight', of: 1, at: (l) => l.lesson },
  { id: 'back', name: 'There and back', how: `Fly ${BACK_M} m away, then land back on your take-off mark`, of: 1, at: (l) => l.back },
  { id: 'places', name: 'Getting about', how: 'Fly at 5 different spots', of: 5, at: (l) => l.spots.length },
  { id: 'gap', name: 'Threader', how: 'Fly a line with every gap in it', of: 1, at: (l) => l.lines },
  { id: 'tour', name: 'Tourist', how: 'Finish a tour', of: 1, at: (l) => l.tours },
  { id: 'tricks', name: 'Bag of tricks', how: 'Fly 5 different moves', of: 5, at: (l) => TRICKS.filter((k) => l.moves[k]).length },
  { id: 'quads', name: 'Test pilot', how: 'Fly all four quads', of: 4, at: (l) => l.quads.length },
  { id: 'night', name: 'Night shift', how: 'Fly 2 minutes at night', of: 120, at: (l) => l.night },
  { id: 'clean', name: 'Clean pack', how: 'Fly 4 minutes without a crash', of: 240, at: (l) => l.clean },
  { id: 'fast', name: 'Hundred club', how: 'Reach 100 km/h in level flight', of: 100, at: (l) => l.level * 3.6 },
  { id: 'sights', name: 'Sightseer', how: 'Fly up to 5 famous places', of: 5, at: (l) => l.seen.length },
  { id: 'combo', name: 'Flow', how: 'Join 5 moves into one combo', of: 5, at: (l) => l.combo },
  { id: 'train', name: 'Trainspotter', how: 'Stay within 12 m of a moving train for 10 seconds', of: 10, at: (l) => l.train },
  { id: 'gold', name: 'Gold', how: 'Fly a line in its gold time', of: 1, at: (l) => Object.values(l.medals).filter((m) => m === 3).length },
  { id: 'score', name: 'Showtime', how: 'Score 3,000 in a freestyle run', of: 3000, at: (l) => l.score },
  { id: 'far', name: 'Marathon', how: 'Fly 42.2 km in all', of: 42195, at: (l) => l.m },
  { id: 'all', name: 'Local legend', how: 'Fly up to 12 famous places', of: 12, at: (l) => l.seen.length },
];

/** Whatever was saved, made good */
export function cleanLog(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}, l = {};
  for (const k of ['secs', 'm', 'top', 'level', 'clean', 'night', 'combo', 'score', 'train', 'crashes', 'lesson', 'back', 'tours', 'lines']) l[k] = num(r[k]);
  l.moves = Object.fromEntries(TRICKS.concat('gap', 'near', 'low').map((k) => [k, num(r.moves?.[k])]).filter(([, n]) => n));
  l.spots = words(r.spots); l.seen = words(r.seen); l.quads = words(r.quads, 20);
  l.medals = Object.fromEntries(Object.entries(r.medals && typeof r.medals === 'object' ? r.medals : {}).filter(([k, m]) => k.length < 120 && [1, 2, 3].includes(m)).slice(-2 * LIMIT));
  l.done = Object.fromEntries(GOALS.map((g) => [g.id, r.done?.[g.id]]).filter(([, d]) => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d)));
  return l;
}

/** Two tabs, one logbook: what this one has added since `from` goes on top of what's saved now */
export function mergeLog(saved, from, l) {
  const s = cleanLog(saved), out = cleanLog(l);
  for (const k of ['secs', 'm', 'night', 'crashes', 'lesson', 'back', 'tours', 'lines']) out[k] = s[k] + Math.max(0, l[k] - from[k]);
  for (const k of ['top', 'level', 'clean', 'combo', 'score', 'train']) out[k] = Math.max(s[k], l[k]);
  for (const k of new Set([...Object.keys(s.moves), ...Object.keys(l.moves)])) out.moves[k] = (s.moves[k] || 0) + Math.max(0, (l.moves[k] || 0) - (from.moves[k] || 0));
  for (const k of ['spots', 'seen', 'quads']) out[k] = words([...s[k], ...l[k]]);
  for (const [k, m] of Object.entries(s.medals)) out.medals[k] = Math.max(m, out.medals[k] || 0);
  out.done = { ...l.done, ...s.done };
  return out;
}

export class Logbook {
  constructor(raw, today = () => new Date().toISOString().slice(0, 10)) { this.log = cleanLog(raw); this.today = today; this.news = []; this.dirty = false; this.moves = new Freestyle(); this.start(); this.check(true); this.from = cleanLog(this.log); }

  /** saved: what's in the store now -> what to put there */
  toSave(saved) { this.check(); this.log = mergeLog(saved, this.from, this.log); this.from = cleanLog(this.log); this.dirty = false; return this.log; }

  // Another quad in the place of this one is the same flight
  get trip() { return { run: this.run, away: this.away }; }
  resume(t) { Object.assign(this, t); }

  // A new flight from the pad
  start() { this.run = 0; this.fast = 0; this.away = false; this.wait = 0; this.crashed = false; this.moves.reset(); }

  /** q: the quad; off: in the air; at: { down: standing on something, room: as for freestyle.js, if known, spot, quad, light, home: [x, , z], famous: [{ n, x, z }] } */
  step(q, off, at, dt) {
    const l = this.log, [x, , z] = q.p, speed = Math.hypot(...q.v);
    this.moves.t = 0;                                   // a detector without a clock
    this.moves.step(q, off, at.room || {}, dt);
    for (const n of this.moves.take()) {
      if (n.kind === 'move') l.moves[n.key] = (l.moves[n.key] || 0) + 1;
      if (n.kind === 'bank') l.combo = Math.max(l.combo, n.moves);
    }
    if (q.crashed) { if (!this.crashed) { l.crashes++; this.run = 0; this.away = false; this.dirty = true; } this.crashed = true; this.fast = this.by = 0; return; }
    this.crashed = false;
    const out = Math.hypot(x - at.home[0], z - at.home[2]);
    if (!off) {
      this.fast = this.by = 0;
      if (this.flew) { this.flew = false; this.check(); }
      if (this.away && at.down && out < HOME_M && speed < 0.5) { l.back++; this.away = false; this.dirty = true; this.check(); }
      return;
    }
    this.flew = true;
    this.dirty = true;
    l.secs += dt; l.m += speed * dt; l.top = Math.max(l.top, speed);
    this.run += dt; l.clean = Math.max(l.clean, this.run);
    if (NIGHT.includes(at.light)) l.night += dt;
    if (out > BACK_M) this.away = true;
    this.fast = Math.abs(q.v[1]) < speed * 0.15 ? this.fast + dt : 0;          // held for half a second, not at the end of a dive
    if (this.fast > 0.5) l.level = Math.max(l.level, speed);
    this.by = at.train && at.train[0] < 12 && at.train[1] > 5 ? (this.by || 0) + dt : 0; l.train = Math.max(l.train, this.by);
    if ((this.wait -= dt) > 0) return;
    this.wait = 0.5;
    if (this.run > 5) { if (!l.spots.includes(at.spot) && at.spot) l.spots = [...l.spots, at.spot].slice(-LIMIT); if (!l.quads.includes(at.quad)) l.quads.push(at.quad); }
    for (const f of at.famous) if (!l.seen.includes(f.n) && Math.hypot(f.x - x, f.z - z) < SEE_M) { l.seen.push(f.n); this.news.push(`${f.n}: in the logbook`); }
    this.check();
  }

  /** lesson, tours, lines: one more; score: this many */
  note(what, n = 1) { if (what === 'score') this.log.score = Math.max(this.log.score, n); else this.log[what] += n; this.dirty = true; this.check(); }

  /** A medal on a line -> true if it's better than what was there */
  medal(key, m) { if (!(m > (this.log.medals[key] || 0))) return false; this.log.medals[key] = m; this.dirty = true; this.check(); return true; }

  check(quiet = false) {
    for (const g of GOALS) if (!this.log.done[g.id] && g.at(this.log) >= g.of) { this.log.done[g.id] = this.today(); this.dirty = true; if (!quiet) this.news.push(`Goal: ${g.name}`); }
  }

  take() { return this.news.shift() || null; }

  get next() { return GOALS.find((g) => !this.log.done[g.id]) || null; }
}

/** What the page shows for a goal that's on its way: 0..1 and words */
export function progress(g, l) {
  const n = Math.min(g.of, g.at(l)), part = n / g.of;
  if (g.of === 1) return [part, ''];
  const t = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  return [part, g.of === 42195 ? `${(n / 1000).toFixed(1)} of 42.2 km` : ['first', 'night', 'clean'].includes(g.id) ? `${t(n)} of ${t(g.of)}` : `${Math.floor(n).toLocaleString('en-GB')} of ${g.of.toLocaleString('en-GB')}${g.id === 'fast' ? ' km/h' : ''}`];
}

export const flownFor = (s) => (s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`);
