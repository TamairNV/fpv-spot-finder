// The spot's own line as something to fly against the clock: rings to go through in order, made from the path Watch
// line plays. The gaps are the size they really are; the rings in between are only there to keep you on the line. Pure.

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const EVERY = 32, WIDE = 6, SHORT = 150, MOST = 7 * 1800;      // a ghost: three minutes is enough

// path: { positions: [{x,y,z}], s: metres along it, totalLength }; gates: [{ centre: {x,y,z}, r }]
export function buildCourse(path, gates = []) {
  const P = path.positions, S = path.s, n = P.length;
  if (!(n > 2) || !(path.totalLength > 9)) return null;
  const tangent = (i) => {
    const a = P[Math.max(0, i - 3)], b = P[Math.min(n - 1, i + 3)], d = [b.x - a.x, b.y - a.y, b.z - a.z], l = Math.hypot(...d) || 1;
    return d.map((v) => v / l);
  };
  const out = [];
  let after = -1;
  for (const g of new Set(gates)) {
    // each time the path comes by; a gap flown twice takes the passes in turn
    const pass = [];
    let best = -1, bd = 3;
    for (let i = 0; i <= n; i++) {
      const d = i < n ? Math.hypot(P[i].x - g.centre.x, P[i].y - g.centre.y, P[i].z - g.centre.z) : 99;
      if (d < bd) { bd = d; best = i; } else if (d > 3 && best >= 0) { pass.push({ i: best, d: bd }); best = -1; bd = 3; }
    }
    const near = Math.min(...pass.map((x) => x.d)), good = pass.filter((x) => x.d < near + 0.5);
    best = (good.find((x) => S[x.i] > after) || good[0])?.i ?? -1;
    if (best >= 0) after = S[best];
    if (best >= 0) out.push({ s: S[best], c: [g.centre.x, g.centre.y, g.centre.z], n: tangent(best), r: Math.max(1, g.r), gap: true });
  }
  const far = (s) => out.every((o) => Math.abs(o.s - s) > EVERY * 0.45);
  for (let s = EVERY * 0.6; s < path.totalLength - 8; s += 4) {
    if (!far(s)) continue;
    let i = 0;
    while (i < n - 1 && S[i] < s) i++;
    const t = tangent(i);
    if (Math.abs(t[1]) > 0.55) continue;             // in the middle of a loop or a dive
    out.push({ s, c: [P[i].x, P[i].y, P[i].z], n: t, r: WIDE, gap: false });
  }
  const e = P[n - 1], turn = true;
  if (far(path.totalLength) || !out.some((o) => o.s > path.totalLength - 8)) out.push({ s: path.totalLength, c: [e.x, e.y, e.z], n: tangent(n - 1), r: WIDE, gap: false, turn });
  out.sort((a, b) => a.s - b.s);
  // Many lines are over in four seconds: those are flown there and back, until it's a proper run
  const L = path.totalLength;
  if (L >= SHORT) return { rings: out, length: L, laps: 0 };
  const laps = Math.min(6, Math.ceil(SHORT / (2 * L))), rings = [];
  const home = { s: 0, c: [P[0].x, P[0].y, P[0].z], n: tangent(0), r: WIDE, gap: false, turn };
  if (home.n[1] > 0.55) home.n = out[0].n;           // straight up off the pad: turn there facing down the line
  for (let l = 0; l < laps; l++) {
    const at = 2 * L * l;
    rings.push(...out.map((r) => ({ ...r, s: at + r.s })), ...out.slice(0, -1).reverse().map((r) => ({ ...r, s: at + 2 * L - r.s })));
    rings.push({ ...home, s: at + 2 * L });
  }
  return { rings, length: 2 * L * laps, laps };
}

// Short name for exactly these rings: an edited line is another race
export function courseId({ rings }) {
  let h = 2166136261;
  for (const r of rings) for (const v of [...r.c, r.r]) h = Math.imul(h ^ Math.round(v * 2), 16777619);
  return (h >>> 0).toString(36);
}

// Saved best runs, minus anything that isn't one
export function cleanBests(raw) {
  return (Array.isArray(raw) ? raw : []).filter((b) => b && typeof b.k === 'string' && Number.isFinite(b.t) && b.t > 0
    && Array.isArray(b.d) && b.d.length >= 14 && b.d.length % 7 === 0 && b.d.length <= MOST + 7 && b.d.every(Number.isFinite));
}

// Did the hop from a to b go through this ring, either way round?
export function through(ring, a, b, spare = 0.4) {
  const da = dot(sub(a, ring.c), ring.n), db = dot(sub(b, ring.c), ring.n);
  if (da === db || da * db > 0) return false;
  const f = da / (da - db), at = [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * f);
  return Math.hypot(...sub(at, ring.c)) <= ring.r + spare;
}

export class Run {
  constructor(course) { this.course = course; this.reset(); }

  reset() { this.next = 0; this.t = 0; this.going = false; this.done = false; this.last = null; this.missed = 0; }

  // p: where the quad is; off: has it left the ground. Returns 'ring', 'gap' or 'done' when something happened.
  step(p, off, dt) {
    const { rings } = this.course;
    if (this.done) return null;
    if (!this.going) { if (!off) { this.last = [...p]; return null; } this.going = true; }
    this.t += dt;
    const a = this.last || p;
    this.last = [...p];
    // two wide ones may be skipped: they're only a guide. A gap may not, and nor may the turn at either end.
    for (let i = this.next; i < Math.min(rings.length, this.next + 3); i++) {
      if (through(rings[i], a, p)) {
        this.missed += i - this.next;
        this.next = i + 1;
        if (this.next >= rings.length) { this.done = true; return 'done'; }
        return rings[i].gap ? 'gap' : 'ring';
      }
      if (rings[i].gap || rings[i].turn) break;
    }
    return null;
  }
}

// A flight to race: position and attitude ten times a second, packed small enough for the browser to keep
export class Tape {
  constructor(data = []) { this.d = data; this.acc = 0; }

  add(q, dt) {
    this.acc += dt;
    if (this.d.length && this.acc < 0.1) return;
    if (this.d.length > MOST) return;
    this.acc = this.d.length ? this.acc - 0.1 : 0;
    this.d.push(...q.p.map((v) => Math.round(v * 100)), ...q.q.map((v) => Math.round(v * 1000)));
  }

  get secs() { return Math.max(0, this.d.length / 7 - 1) * 0.1; }

  at(t, out) {
    const n = this.d.length / 7, f = Math.min(n - 1, Math.max(0, t / 0.1)), i = Math.min(n - 2, Math.floor(f)), k = f - i;
    if (n < 2) return false;
    const a = i * 7, b = a + 7, d = this.d;
    let s = 0;
    for (let j = 3; j < 7; j++) s += d[a + j] * d[b + j];
    s = s < 0 ? -1 : 1;
    out.p = [0, 1, 2].map((j) => (d[a + j] + (d[b + j] - d[a + j]) * k) / 100);
    out.q = [3, 4, 5, 6].map((j) => d[a + j] + (d[b + j] * s - d[a + j]) * k);
    const l = Math.hypot(...out.q) || 1;
    out.q = out.q.map((v) => v / l);
    return true;
  }
}

export function lapTime(s) {
  const t = Math.round(s * 10);
  return `${Math.floor(t / 600)}:${((t % 600) / 10).toFixed(1).padStart(4, '0')}`;
}
