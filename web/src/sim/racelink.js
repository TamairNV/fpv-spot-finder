// A run round a spot's line, small enough for a link: a friend races its ghost. Nothing is stored anywhere. Pure.
// Six pictures a second of which way up, every second one of where (10 cm), about 40 characters per second of flight.
import { Tape } from './course.js';

const HZ = 6, V = 1, LONGEST = 100, Q = 80, N = 2 * Q + 1;          // Q: steps of a quaternion's part, up to 1/sqrt(2) either way; 4 * N^3 must fit in three bytes
const QUADS_IN_ORDER = ['freestyle5', 'cine5', 'cinewhoop35', 'whoop85'];          // only ever add at the end: links hold the number

const pictures = (t) => 2 * Math.ceil((t * HZ) / 2) + 1;          // so the last one has a place too
const b64 = (bytes) => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** run: { t: seconds, d: a Tape's data }; quad: its key; line: number of the line; course: courseId() -> text for a link, or null if it's too long for one */
export function packRun({ t, d }, { quad, line, course, quads = QUADS_IN_ORDER }) {
  const tape = new Tape(d), k = quads.indexOf(quad), n = pictures(t); if (k < 0 || !(t > 0) || t > LONGEST || tape.secs < t - 1 || d.length < 14 || !(line >= 0 && line < 256)) return null;
  const out = [V, k, line], id = parseInt(course, 36) >>> 0, c = Math.round(t * 100), at = {};
  out.push(id >>> 24, (id >>> 16) & 255, (id >>> 8) & 255, id & 255, c >>> 8, c & 255);
  const num = (v) => { let u = v < 0 ? -v * 2 - 1 : v * 2; while (u > 127) { out.push((u & 127) | 128); u = Math.floor(u / 128); } out.push(u); };
  const a = [0, 0, 0], b = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    tape.at(i / HZ, at);
    if (i % 2 === 0) for (let j = 0; j < 3; j++) { const v = Math.round(at.p[j] * 10); num(v - 2 * a[j] + b[j]); b[j] = a[j]; a[j] = v; }          // how far off a straight line at the same speed
    let big = 0; for (let j = 1; j < 4; j++) if (Math.abs(at.q[j]) > Math.abs(at.q[big])) big = j;          // the biggest of the four follows from the others
    const s = at.q[big] < 0 ? -1 : 1, r = at.q.filter((_, j) => j !== big).map((v) => Math.max(-Q, Math.min(Q, Math.round(v * s * Math.SQRT2 * Q))) + Q), u = ((big * N + r[0]) * N + r[1]) * N + r[2];
    out.push(u >>> 16, (u >>> 8) & 255, u & 255);
  }
  return b64(out);
}

/** -> { t, quad, line, course, d: a Tape's data }, or null for anything that isn't a whole run */
export function unpackRun(text, quads = QUADS_IN_ORDER) {
  if (typeof text !== 'string' || text.length > 9000 || !/^[\w-]{20,}$/.test(text)) return null;
  let B; try { B = unb64(text); } catch { return null; }
  const quad = quads[B[1]], t = (B[7] * 256 + B[8]) / 100, n = pictures(t); let o = 9;
  if (B[0] !== V || !quad || !(t > 0) || t > LONGEST) return null;
  const num = () => { let u = 0, m = 1; for (let k = 0; k < 4; k++) { const v = B[o++]; if (v === undefined) return NaN; u += (v & 127) * m; m *= 128; if (v < 128) return u % 2 ? -(u + 1) / 2 : u / 2; } return NaN; };
  const P = [], R = [], a = [0, 0, 0], b = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    if (i % 2 === 0) { for (let j = 0; j < 3; j++) { const v = num() + 2 * a[j] - b[j]; if (!(Math.abs(v) < 2e5)) return null; b[j] = a[j]; a[j] = v; } P.push(a.map((v) => v / 10)); }
    if (o + 3 > B.length) return null;
    let u = B[o] * 65536 + B[o + 1] * 256 + B[o + 2]; o += 3;
    const r = []; for (let j = 0; j < 3; j++) { r.unshift((u % N - Q) / Q / Math.SQRT2); u = Math.floor(u / N); }
    if (u > 3) return null;
    r.splice(u, 0, Math.sqrt(Math.max(0, 1 - r[0] ** 2 - r[1] ** 2 - r[2] ** 2))); R.push(r);
  }
  // back to a tape of ten a second: places along a smooth curve, turns the short way round
  const d = [], last = (n - 1) / HZ, get = (l, i) => l[Math.max(0, Math.min(l.length - 1, i))];
  const on = (i) => { const e = P.length - 1; return i < 0 ? P[0].map((v, j) => 2 * v - P[1][j]) : i > e ? P[e].map((v, j) => v + (i - e) * (v - P[e - 1][j])) : P[i]; };          // before and after, straight on
  for (let k = 0; k / 10 <= last + 1e-6; k++) {
    const f = (k / 10) * (HZ / 2), i = Math.min(P.length - 1, Math.floor(f)), e = f - i, [p0, p1, p2, p3] = [-1, 0, 1, 2].map((q) => on(i + q));
    for (let j = 0; j < 3; j++) d.push(Math.round(50 * (2 * p1[j] + (p2[j] - p0[j]) * e + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * e * e + (3 * p1[j] - p0[j] - 3 * p2[j] + p3[j]) * e ** 3)));
    const g = (k / 10) * HZ, h = Math.min(n - 1, Math.floor(g)), w = g - h, x = get(R, h), y = get(R, h + 1), s = x.reduce((m, v, j) => m + v * y[j], 0) < 0 ? -1 : 1, z = x.map((v, j) => v + (y[j] * s - v) * w), l = Math.hypot(...z) || 1;
    d.push(...z.map((v) => Math.round((v / l) * 1000)));
  }
  return { t, quad, line: B[2], course: (((B[3] << 24) | (B[4] << 16) | (B[5] << 8) | B[6]) >>> 0).toString(36), d };
}
