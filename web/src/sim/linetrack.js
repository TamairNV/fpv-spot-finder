// The line as a track to follow in the simulator: where its ribbon runs, which bit of it you're at and which way it goes. Pure.

const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const flat = (v, t) => { const d = dot(v, t); return [v[0] - t[0] * d, v[1] - t[1] * d, v[2] - t[2] * d]; };

export const AHEAD = 60;

/** path: buildFlightPath's answer. Points every `step` metres, each with the path itself (at), the ribbon's middle (c),
 *  its up and its right. The ribbon hangs `drop` metres off the quad's belly, so it never blocks the view ahead. */
export function makeTrack(path, { groundAt = () => -Infinity, step = 1, drop = 0.5 } = {}) {
  const n = path?.positions?.length || 0;
  if (!(n > 2) || !(path.totalLength > 9)) return null;
  const raw = [], dt = path.totalTime / (n - 1);
  let last = -Infinity;
  for (let i = 0; i < n; i++) {
    if (path.s[i] - last < step && i < n - 1) continue;
    last = path.s[i];
    const p = path.positions[i], up = path.sampleAt(i * dt).att.up;
    raw.push({ s: path.s[i], at: [p.x, p.y, p.z], lift: [up.x, up.y, up.z] });
  }
  const along = raw.map((_, i) => { const a = raw[Math.max(0, i - 1)].at, b = raw[Math.min(raw.length - 1, i + 1)].at; return norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]); });
  // Straight up or down the quad's own up runs along the path and says nothing: carry the last good one on instead
  const good = (i) => { const v = flat(raw[i].lift, along[i]); return Math.hypot(...v) > 0.25 ? norm(v) : null; };
  let up = null;
  for (let i = 0; i < raw.length && !up; i++) up = good(i);
  up ||= Math.abs(along[0][1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  for (let i = 0; i < raw.length; i++) {
    const t = along[i], want = good(i);
    let u = flat(up, t);
    u = Math.hypot(...u) > 0.05 ? norm(u) : want || norm(flat(Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], t));
    if (want) {
      const side = cross(t, u), a = Math.atan2(dot(want, side), dot(want, u)) * 0.4;      // roll towards it, never through zero
      u = norm([0, 1, 2].map((k) => u[k] * Math.cos(a) + side[k] * Math.sin(a)));
    }
    up = u;
    const c = raw[i].at.map((v, k) => v - u[k] * drop);
    c[1] = Math.max(c[1], Math.min(raw[i].at[1], groundAt(c[0], c[2]) + 0.15));
    Object.assign(raw[i], { c, up: u, right: cross(t, u) });
  }
  return { pts: raw, length: path.totalLength };
}

/** Metres along the track nearest to p. hint: where you were a moment ago; where the line crosses itself you stay on
 *  the bit you were on, unless another is clearly nearer. */
export function nearestOn(track, p, hint = null, lo = 0, hi = Infinity) {
  let gs = null, gd = Infinity, ls = null, ld = Infinity;
  for (const q of track.pts) {
    if (q.s < lo - 1 || q.s > hi + 1) continue;
    const d = Math.hypot(q.at[0] - p[0], q.at[1] - p[1], q.at[2] - p[2]);
    if (d < gd) { gd = d; gs = q.s; }
    if (hint != null && Math.abs(q.s - hint) <= 8 && d < ld) { ld = d; ls = q.s; }
  }
  const s = ls != null && ld < gd + 4 ? ls : gs;
  return s == null ? Math.max(0, Math.min(track.length, lo)) : s;
}

/** The part of the track between the last ring and the next one that can't be skipped, and which way it's flown.
 *  Short lines go there and back, so the rings' own metres run past the end of the track. */
export function legOf(course, next) {
  const { rings, laps, length } = course;
  if (next >= rings.length) return null;
  const L = laps ? length / (2 * laps) : length;
  const leg = laps ? Math.floor((rings[next].s - 1e-6) / L) : 0, base = Math.max(0, leg) * L, dir = leg % 2 === 1 ? -1 : 1;
  let i = next;
  while (i < next + 2 && !rings[i].gap && !rings[i].turn && rings[i + 1] && rings[i + 1].s <= base + L + 1e-6) i++;
  const a = Math.max(0, (next ? rings[next - 1].s : 0) - base), b = Math.min(L, rings[i].s - base);
  return dir > 0 ? { dir, lo: a, hi: b } : { dir, lo: L - b, hi: L - a };
}

/** What to draw: { at, dir, ahead, behind } in metres along the track, or null for nothing. */
export function stretch(track, { show, p, hint = null, course = null, next = 0 }) {
  if (show !== 'next' && show !== 'all') return null;
  const leg = course ? legOf(course, next) : { dir: 1, lo: 0, hi: track.length };
  if (!leg) return null;
  if (show === 'all') return { s: null, at: 0, dir: leg.dir, ahead: Infinity, behind: Infinity };
  let s = nearestOn(track, p, hint, leg.dir > 0 ? leg.lo - 3 : leg.lo, leg.dir > 0 ? leg.hi : leg.hi + 3);
  // flown past a ring that counts: keep the last few metres up to it on show, that's where you have to go back to
  if (course) s = leg.dir > 0 ? Math.max(0, Math.min(s, leg.hi - 5)) : Math.min(track.length, Math.max(s, leg.lo + 5));
  // at the very end there would be nothing left to see when just flying around
  return { s, at: course ? s : Math.max(0, Math.min(s, track.length - 20)), dir: leg.dir, ahead: AHEAD, behind: 3 };
}
