// A freestyle run: two minutes, points for what you fly. It knows the moves from how the quad turned and where it went, not from the
// sticks. Moves close together make a combo that is worth more; a crash loses the combo, never what's in the bank. Pure.

export const RUN_S = 120, HOLD_S = 2.8;                 // how long a combo waits for the next move
const TURN = 2 * Math.PI, START = 1.9, STOP = 1.2, QUIET = 0.12;
const TIMES = ['', '', 'Double ', 'Triple ', 'Quad '];

export class Freestyle {
  constructor() { this.reset(); }

  reset() {
    this.t = 0; this.going = this.done = this.flying = false;
    this.bank = 0; this.moves = []; this.since = 0; this.count = {}; this.news = []; this.best1 = null;
    this.calm();
  }

  // Nothing half done: at the start, and after a crash
  calm() {
    this.ax = [0, 1, 2].map(() => ({ sum: 0, quiet: 0, on: false }));
    this.turned = null; this.was = null; this.dive = 0; this.close = { near: 0, low: 0, off: 0, offLow: 0 }; this.gapWait = 0; this.tight = false;
  }

  get multiplier() { return Math.min(5, 1 + 0.5 * Math.max(0, new Set(this.moves.map((m) => m.key)).size - 1)); }
  get pending() { return Math.round(this.moves.reduce((s, m) => s + m.pts, 0) * this.multiplier); }
  get score() { return this.bank + (this.done ? 0 : this.pending); }
  get left() { return Math.max(0, RUN_S - this.t); }

  add(key, name, pts) {
    const n = (this.count[key] = (this.count[key] || 0) + 1), m = { key, name, pts: Math.round(pts / (1 + 0.4 * (n - 1)) / 5) * 5 };      // the tenth roll isn't news
    this.moves.push(m); this.since = 0;
    this.news.push({ kind: 'move', ...m, times: this.multiplier });
  }

  settle() {
    if (!this.moves.length) return;
    const pts = this.pending;
    this.bank += pts;
    if (!this.best1 || pts > this.best1.pts) this.best1 = { pts, moves: this.moves.map((m) => m.name) };
    this.news.push({ kind: 'bank', pts, moves: this.moves.length });
    this.moves = [];
  }

  /** q: { p, v, w (body rates: right, up, back), up: [x, y, z], crashed, armed }; off: in the air;
   * room: { side: metres to things left and right when both are near, over: to something overhead, near: to the nearest thing that isn't ground, low: to the ground } */
  step(q, off, room, dt) {
    if (this.done) return;
    if (!this.going) { if (!off) return; this.going = true; }
    this.t += dt;
    const cut = this.flying && !q.armed;                    // motors off in the air is a crash that hasn't happened yet
    this.flying = off;
    if (q.crashed || cut) {
      if (this.moves.length) { this.news.push({ kind: 'lost', pts: this.pending }); this.moves = []; }
      this.calm();
    } else if (off) this.watch(q, room, dt);
    else this.calm();
    const busy = this.ax.some((a) => a.on && Math.abs(a.sum) > 1.5) || this.dive > 6;          // in the middle of the next one
    if (this.moves.length && !busy && (this.since += dt) > HOLD_S) this.settle();
    if (this.t >= RUN_S) { this.settle(); this.done = true; this.news.push({ kind: 'done', score: this.bank }); }
  }

  watch(q, room, dt) {
    const y = q.p[1], speed = Math.hypot(...q.v);
    this.about(q, dt);
    for (let i = 0; i < 3; i++) {
      const a = this.ax[i], r = q.w[i];
      if (!a.on) { if (Math.abs(r) > START) Object.assign(a, { on: true, sum: 0, quiet: 0, y0: y, top: y, h0: Math.hypot(q.v[0], q.v[2]), up0: q.up[1], low: 1, by: [0, 0, 0] }); else continue; }
      const back = Math.sign(r) !== Math.sign(a.sum) && Math.abs(a.sum) > 0.6 && Math.abs(r) > STOP;
      if (!back) a.sum += r * dt;
      for (let k = 0; k < 3; k++) a.by[k] += Math.abs(q.w[k]) * dt;
      a.top = Math.max(a.top, y); a.low = Math.min(a.low, q.up[1]);
      a.quiet = Math.abs(r) < STOP ? a.quiet + dt : 0;
      if (back || a.quiet > QUIET) { this.finish(i, a, q); a.on = false; }
    }
    // a dive counts once you've pulled out of it
    if (q.v[1] < -7) this.dive -= q.v[1] * dt;
    else if (q.v[1] > -3.5) { if (this.dive > 12) this.add('dive', `${Math.round(this.dive)} m dive`, Math.min(400, 6 * this.dive)); this.dive = 0; }
    this.rooms(room, speed, dt);
  }

  finish(i, a, q) {
    // one move, not a tumble: another axis turning nearly as much makes it neither. Yaw may help a roll along, that's how you roll round the camera
    for (let k = 0; k < 3; k++) if (k !== i && a.by[k] > Math.abs(a.sum) * (k === 1 ? 0.9 : 0.6)) return;
    const n = Math.min(4, Math.floor(Math.abs(a.sum) / TURN + 0.09)), name = (x) => `${TIMES[n]}${x}`.replace(/^./, (c) => c.toUpperCase());
    if (!n) return;
    if (i === 1) { if (Math.abs(a.up0) > 0.3) this.add('yaw', name('yaw spin'), 90 * n ** 1.3); return; }
    if (a.low > -0.45) return;                              // never went over
    this.turned = null;
    const pulled = i === 0 && a.sum > 0;
    if (i === 2) this.add('roll', name('roll'), 100 * n ** 1.35);
    else if (pulled && a.top - a.y0 > 2.5 && a.top - q.p[1] > 0.3 * (a.top - a.y0) && a.h0 > 3 && a.up0 > 0) this.add('loop', name('power loop'), 300 * n ** 1.3);
    else this.add(pulled ? 'back' : 'front', name(pulled ? 'backflip' : 'front flip'), 120 * n ** 1.35);
  }

  // Over onto its back and off the other way: lower is a split-S, higher an Immelmann. Told by where it ends up, because nobody rolls
  // exactly half, stops, and then pulls (checked against real race flights)
  about(q, dt) {
    const up = q.up[1], h = Math.hypot(q.v[0], q.v[2]), dir = h > 2 ? [q.v[0] / h, q.v[2] / h] : null, y = q.p[1];
    if (up > 0.5 && dir && !this.turned) this.was = { dir, y, for: 0 };
    else if (this.was) this.was.for += dt;
    if (up < -0.3 && !this.turned && this.was && this.was.for < 1.5) this.turned = { ...this.was, for: 0, back: 0 };
    const t = this.turned;
    if (!t) return;
    t.for += dt;
    if (up > 0.4) t.back += dt;
    if (t.back && dir && dir[0] * t.dir[0] + dir[1] * t.dir[1] < -0.5 && Math.abs(t.y - y) > 2) { this.add(y < t.y ? 'split' : 'immelmann', y < t.y ? 'Split-S' : 'Immelmann', 260); this.turned = null; } else if (t.for > 4 || t.back > 0.9) this.turned = null;
  }

  rooms({ side = 9, over = 9, near = 9, low = 9 }, speed, dt) {
    const c = this.close;
    this.gapWait = Math.max(0, this.gapWait - dt);
    const tight = side < 2.6 || (over < 3.2 && low < 6);
    if (tight && !this.tight && !this.gapWait && speed > 4) { this.add('gap', side < 2.6 ? (side < 1.3 ? 'Tight gap' : 'Gap') : 'Under it', side < 1.3 ? 260 : 170); this.gapWait = 1.2; }
    this.tight = tight;
    // metres flown a hand's width from something, paid out when you come away from it
    if (near < 1.1 && speed > 6) { c.near += speed * dt; c.off = 0; } else if (c.near && (c.off += dt) > 0.35) { if (c.near > 7) this.add('near', `${Math.round(c.near)} m close`, Math.min(350, 7 * c.near)); c.near = 0; }
    if (low < 0.7 && speed > 8) { c.low += speed * dt; c.offLow = 0; } else if (c.low && (c.offLow += dt) > 0.35) { if (c.low > 15) this.add('low', `${Math.round(c.low)} m skim`, Math.min(300, 3.5 * c.low)); c.low = 0; }
  }

  /** What has happened since the last look */
  take() { const n = this.news; this.news = []; return n; }
}

/** What's round the quad, for step(): rays would be exact, a few touches will do. world: touch(), pool, groundAt() */
export function roomRound(world, q) {
  const [x, y, z] = q.p, h = Math.hypot(q.v[0], q.v[2]), g = world.groundAt(x, z), out = { side: 9, over: 9, near: 9, low: y - g };
  const solid = (a, b, c, r) => { for (let k = 0, n = world.touch(a, b, c, r); k < n; k++) if (world.pool[k].kind !== 'ground') return true; return false; };
  if (solid(x, y, z, 1.1)) out.near = solid(x, y, z, 0.6) ? 0.6 : 1.05;
  if (h > 3) {
    const sx = -q.v[2] / h, sz = q.v[0] / h, to = (s) => { for (const d of [0.7, 1.3, 1.9, 2.5]) if (solid(x + sx * s * d, y, z + sz * s * d, 0.34)) return d; return 9; };
    const a = to(1); if (a < 9) out.side = Math.max(a, to(-1));
  }
  // something with its underside to you, not the wall beside you. Close steps, so the ball is still outside it at first touch
  for (let d = 0.4; out.low < 6 && out.over === 9 && d < 2.7; d += 0.4) for (let k = 0, n = world.touch(x, y + d, z, 0.42); k < n; k++) if (world.pool[k].kind !== 'ground' && world.pool[k].ny < -0.6) out.over = d;
  return out;
}

export const styleKey = (region, spot, quad) => `${region}/${spot}|${quad}`;
/** Stored bests, whatever somebody did to them: { key: points } */
export function cleanScores(s, keep = 80) {
  return Object.fromEntries(Object.entries(s && typeof s === 'object' && !Array.isArray(s) ? s : {}).filter(([k, v]) => k.length < 120 && Number.isFinite(v) && v > 0).slice(-keep));
}
