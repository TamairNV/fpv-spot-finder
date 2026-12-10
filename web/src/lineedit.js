// Editing a suggested line: pure data in, pure data out (no DOM, no three.js).
//
// An edited line is ordinary v2 line JSON with style "custom", so the planner, flight model, move cards,
// signal colouring and cameras all treat it like any other line. Positions are metres east/north of the
// spot centre, as in the pipeline's data.
//
// What a move can sit on: gaps go on a real gap, tree moves on a real tree, waypoints anywhere.

export const MAX_MOVES = 16;
export const EDGE_M = 6;         // keep this far inside the 3D tile
const SNAP_M = 14;

export const TRICK = {
  point: { kind: 'point', name: 'Waypoint', on: 'ground' },
  gap: { kind: 'gap', name: 'Gap', on: 'gap' },
  gap_spin: { kind: 'gap', name: 'Gap + yaw spin', on: 'gap' },
  power_loop: { kind: 'orbit', name: 'Power loop', on: 'tree' },
  split_s: { kind: 'dive', name: 'Split-S', on: 'tree' },
  orbit: { kind: 'orbit', name: 'Orbit', on: 'tree' },
  dive: { kind: 'dive', name: 'Dive', on: 'tree' },
};

export const xOf = (m) => (m && m[6] && typeof m[6] === 'object' ? m[6] : null);
export const trickOf = (m) => xOf(m)?.trick || m?.[0];
export const onOf = (m) => TRICK[trickOf(m)]?.on || 'ground';
const copy = (v) => JSON.parse(JSON.stringify(v));
const num = (v) => typeof v === 'number' && Number.isFinite(v);

function diffOf(trick, x) {
  if (trick === 'gap') return x.w >= 5 ? 1 : x.w >= 3 ? 2 : 3;
  return { gap_spin: 3, power_loop: 2, split_s: 2, orbit: 1, dive: 1 }[trick] ?? null;
}

function makeMove(trick, dx, dy, x = {}) {
  const t = TRICK[trick];
  const xm = { trick, name: t.name, ...x };
  const d = diffOf(trick, xm);
  if (d) xm.diff = d;
  return [t.kind, null, null, dx, dy, null, xm];
}

// A copy of a suggested line, ready to edit. takeoff: [dx, dy].
export function toCustom(line, takeoff, half = Infinity) {
  const moves = (line?.moves || [])
    .filter((m) => num(m[3]) && num(m[4]) && Math.abs(m[3]) <= half && Math.abs(m[4]) <= half)
    .map((m) => {
      const c = copy(m);
      while (c.length < 7) c.push(null);
      return c;
    });
  return { v: 2, style: 'custom', moves, takeoff: [takeoff[0], takeoff[1]] };
}

export const clampToTile = (dx, dy, half) => {
  const lim = Math.max(0, half - EDGE_M);
  return [Math.max(-lim, Math.min(lim, dx)), Math.max(-lim, Math.min(lim, dy))];
};

// ---------- what's under the finger

// env: { gaps: gaps_list, trees: lone_list, treeH(dx, dy) -> crown height above ground or 0, half }
export function snapGap(dx, dy, env, maxD = SNAP_M) {
  let best = null, bd = maxD;
  for (const g of env.gaps || []) {
    if (!num(g[4]) || !num(g[5]) || Math.abs(g[4]) > env.half || Math.abs(g[5]) > env.half) continue;
    const d = Math.hypot(g[4] - dx, g[5] - dy);
    if (d < bd) { bd = d; best = g; }
  }
  if (!best || !num(best[6]) || !num(best[7])) return null;
  return { dx: best[4], dy: best[5], axis: [best[6], best[7]], w: best[2], h: best[3] || 6, gtype: best[8] || 'mixed' };
}

export function snapTree(dx, dy, env, maxD = SNAP_M, minH = 6) {
  let best = null, bd = maxD;
  for (const t of env.trees || []) {
    if (Math.abs(t[3]) > env.half - 1 || Math.abs(t[4]) > env.half - 1 || t[2] < minH) continue;
    const d = Math.hypot(t[3] - dx, t[4] - dy);
    if (d < bd) { bd = d; best = [t[3], t[4], t[2]]; }
  }
  if (best || !env.treeH) return best;
  // not one of the listed lone trees: the highest crown close by
  let hi = minH;
  for (let a = -6; a <= 6; a++) {
    for (let b = -6; b <= 6; b++) {
      if (a * a + b * b > 36) continue;
      if (Math.abs(dx + a) > env.half - 1 || Math.abs(dy + b) > env.half - 1) continue;
      const h = env.treeH(dx + a, dy + b);
      const score = h - 0.15 * Math.hypot(a, b);
      if (h >= minH && score > hi) { hi = score; best = [dx + a, dy + b, h]; }
    }
  }
  return best;
}

// ---------- edits: each returns a new line (or null when the move can't go there)

const posOf = (line, i) => (i < 0 ? line.takeoff : [line.moves[i][3], line.moves[i][4]]);
const unit = (a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return l > 1e-6 ? [(b[0] - a[0]) / l, (b[1] - a[1]) / l] : [0, 0]; };

// Fly each gap the way that turns least, unless the pilot chose the direction.
function orient(line) {
  line.moves.forEach((m, i) => {
    const x = xOf(m);
    if (!x?.axis || x.fixed || (x.trick !== 'gap' && x.trick !== 'gap_spin')) return;
    const p = posOf(line, i), a = unit(posOf(line, i - 1), p);
    const b = i + 1 < line.moves.length ? unit(p, posOf(line, i + 1)) : [0, 0];
    if ((a[0] + b[0]) * x.axis[0] + (a[1] + b[1]) * x.axis[1] < 0) x.axis = [-x.axis[0], -x.axis[1]];
  });
  return line;
}

// bends steer round something between two particular moves: meaningless once either has moved
function dropBends(line, i) {
  if (line.moves[i]) line.moves[i][5] = null;
  if (line.moves[i + 1]) line.moves[i + 1][5] = null;
}

function place(trick, dx, dy, env, old = null) {
  const on = TRICK[trick]?.on || 'ground';
  if (on === 'gap') {
    const g = snapGap(dx, dy, env);
    return g && makeMove(trick, g.dx, g.dy, { axis: g.axis, w: g.w, h: g.h, gtype: g.gtype });
  }
  if (on === 'tree') {
    const t = snapTree(dx, dy, env);
    return t && makeMove(trick, t[0], t[1], { tree: t });
  }
  const [px, py] = clampToTile(dx, dy, env.half);
  return makeMove('point', px, py, { y: num(old?.y) ? old.y : 3 });
}

// Best place in the order: where it adds the least distance.
export function insertIndex(line, dx, dy) {
  const p = [dx, dy], d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let best = line.moves.length, bc = Infinity;
  for (let i = 0; i <= line.moves.length; i++) {
    const a = posOf(line, i - 1), b = i < line.moves.length ? posOf(line, i) : null;
    const c = d(a, p) + (b ? d(p, b) - d(a, b) : 0);
    if (c < bc - 1e-9) { bc = c; best = i; }
  }
  return best;
}

export function addMove(line, trick, dx, dy, env) {
  if (line.moves.length >= MAX_MOVES) return null;
  const m = place(trick, dx, dy, env);
  if (!m) return null;
  const out = copy(line), i = insertIndex(out, m[3], m[4]);
  out.moves.splice(i, 0, m);
  dropBends(out, i);
  return { line: orient(out), i };
}

export function moveTo(line, i, dx, dy, env) {
  const old = line.moves[i], trick = trickOf(old), x = xOf(old);
  let m;
  if (TRICK[trick] && trick !== 'point') {
    m = place(trick, dx, dy, env);
    if (!m) return null;
    if (Math.hypot(m[3] - old[3], m[4] - old[4]) < 0.05) return line;
  } else {
    const [px, py] = clampToTile(dx, dy, env.half), ox = px - old[3], oy = py - old[4];
    m = copy(old);
    m[3] = px; m[4] = py;
    // a run along an edge slides as a whole
    if (x?.from && x?.to) {
      m[6].from = [x.from[0] + ox, x.from[1] + oy];
      m[6].to = [x.to[0] + ox, x.to[1] + oy];
    } else if (x?.tree) {
      m[6].tree = [x.tree[0] + ox, x.tree[1] + oy, x.tree[2]];
    }
  }
  const out = copy(line);
  out.moves[i] = m;
  dropBends(out, i);
  return orient(out);
}

export function moveTakeoff(line, dx, dy, env) {
  const out = copy(line);
  out.takeoff = clampToTile(dx, dy, env.half);
  if (out.moves[0]) out.moves[0][5] = null;
  return orient(out);
}

export function removeMove(line, i) {
  const out = copy(line);
  out.moves.splice(i, 1);
  if (out.moves[i]) out.moves[i][5] = null;
  return orient(out);
}

export function reorderMove(line, i, by) {
  const j = i + by;
  if (j < 0 || j >= line.moves.length) return null;
  const out = copy(line);
  const [m] = out.moves.splice(i, 1);
  out.moves.splice(j, 0, m);
  for (const k of [i, j]) dropBends(out, k);
  return { line: orient(out), i: j };
}

// Same gap or tree, another way of flying it.
export function setTrick(line, i, trick) {
  const m = line.moves[i], x = xOf(m);
  if (!TRICK[trick] || TRICK[trick].on !== onOf(m)) return null;
  const { trick: _t, name: _n, diff: _d, ...rest } = x || {};
  const out = copy(line);
  out.moves[i] = makeMove(trick, m[3], m[4], copy(rest));
  return out;
}

export function setHeight(line, i, y) {
  const out = copy(line), m = out.moves[i];
  m[6] = { trick: trickOf(m), name: xOf(m)?.name, ...(m[6] || {}), y: Math.max(1, Math.min(60, y)) };
  if (!m[6].name) delete m[6].name;
  return out;
}

export const canFlip = (m) => { const x = xOf(m); return Boolean(x?.axis || (x?.from && x?.to)); };
export function flip(line, i) {
  if (!canFlip(line.moves[i])) return null;
  const out = copy(line), x = out.moves[i][6];
  if (x.axis) { x.axis = [-x.axis[0], -x.axis[1]]; x.fixed = true; }
  if (x.from && x.to) { [x.from, x.to] = [x.to, x.from]; x.side = -(x.side || 1); }
  return out;
}

// ---------- does it fly? Plain warnings from the solved flight: [{ i, text }]

export function lineProblems(line, fp, env) {
  const out = [], seen = new Set();
  const add = (i, text) => { const k = `${i}:${text}`; if (!seen.has(k)) { seen.add(k); out.push({ i, text }); } };
  const moves = fp?.moves || [];
  if (!moves.length || !(fp.totalTime > 0)) return out;
  moves.forEach((mv, i) => {
    const want = trickOf(line.moves[i]);
    if (env.canInvert !== false) {
      if (want === 'power_loop' && mv.trick !== want) add(i, 'No room for a full loop here, so it climbs over instead');
      if (want === 'split_s' && mv.trick !== want) add(i, 'No room for a split-S here, so it drops round instead');
    }
  });
  const nearMove = (t) => {
    let b = 0, bd = Infinity;
    moves.forEach((mv, i) => { const d = t < mv.startTime ? mv.startTime - t : t > mv.endTime ? t - mv.endTime : 0; if (d < bd) { bd = d; b = i; } });
    return b;
  };
  const gates = env.gates || [], miss = gates.map(() => Infinity);
  const dt = 0.05;
  let clip = 0, slow = 0;       // seconds in a row: a brush or a slow apex isn't a problem
  for (let t = 0; t <= fp.totalTime; t += dt) {
    const s = fp.sampleAt(t), p = s.position;
    let gated = false;
    gates.forEach((g, k) => {
      const d = Math.hypot(p.x - g.centre.x, p.y - g.centre.y, p.z - g.centre.z);
      if (d < miss[k]) miss[k] = d;
      if (d < 7) gated = true;
    });
    const inside = !gated && p.y < env.topAt(p.x, p.z, p.y) - 1 && p.y > env.groundAt(p.x, p.z) + 0.3;
    clip = inside ? clip + dt : 0;
    if (clip > 0.2) add(nearMove(t), 'Clips something on the way: move it, or fly higher');
    slow = !s.trick && t > 2 && t < fp.totalTime - 1.5 && s.speed < env.slowMs ? slow + dt : 0;
    if (slow > 0.3) add(nearMove(t), 'Almost stops here: the turn is too tight');
  }
  gates.forEach((g, k) => { if (miss[k] > 1) add(g.moveIdx ?? nearMove(0), 'Can’t line up with this gap: give it more run-up'); });
  return out.sort((a, b) => a.i - b.i);
}

// ---------- the whole line in a link: about 10 bytes a move, base64url

const CODE = ['point', 'gap', 'gap_spin', 'power_loop', 'split_s', 'orbit', 'dive', 'skim', 'edge', 'wall', 'arch', 'weave'];
const KIND = { ...Object.fromEntries(Object.entries(TRICK).map(([k, v]) => [k, v.kind])), skim: 'skim', edge: 'edge', wall: 'wall', arch: 'arch', weave: 'arch' };
const NAME = { ...Object.fromEntries(Object.entries(TRICK).map(([k, v]) => [k, v.name])), skim: 'Proximity skim', arch: 'Arch', weave: 'Arch weave' };
const GTYPE = ['mixed', 'hedge', 'tree_line', 'tree_pair', 'wall', 'building', 'arch'];
const F = { axis: 1, tree: 2, run: 4, y: 8 };
const FIXED = 16, BEND = 32, SIDE = 64;

const sum = (bytes) => bytes.reduce((a, b) => (a * 31 + b) & 0xff, 7);

// centre: [lon, lat] of the spot, so the line can be put back in place if the spot's grid cell shifts
export function encodeLine(line, centre) {
  const b = [1];
  const u8 = (v) => b.push(Math.max(0, Math.min(255, Math.round(v))));
  const i16 = (v) => { const n = Math.max(-32768, Math.min(32767, Math.round(v * 10))) & 0xffff; b.push(n >> 8, n & 255); };
  const i32 = (v) => { const n = Math.round(v * 1e6) | 0; b.push((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255); };
  i32(centre[0]); i32(centre[1]);
  i16(line.takeoff[0]); i16(line.takeoff[1]);
  for (const m of line.moves.slice(0, MAX_MOVES)) {
    const x = xOf(m), t = CODE.indexOf(trickOf(m));
    if (t < 0) continue;
    const f = (x?.axis ? F.axis : 0) | (x?.tree ? F.tree : 0) | (x?.from && x?.to ? F.run : 0) | (num(x?.y) ? F.y : 0)
      | (x?.fixed ? FIXED : 0) | (Array.isArray(m[5]) ? BEND : 0) | ((x?.side || 1) < 0 ? SIDE : 0);
    b.push(t, f);
    i16(m[3]); i16(m[4]);
    if (f & F.axis) {
      let a = Math.atan2(x.axis[0], x.axis[1]); if (a < 0) a += 2 * Math.PI;
      b.push(Math.round(a / (2 * Math.PI) * 256) & 255);
      u8((x.w || 0) * 5); u8((x.h || 0) * 4); b.push(Math.max(0, GTYPE.indexOf(x.gtype)));
    }
    if (f & F.tree) { i16(x.tree[0]); i16(x.tree[1]); u8(x.tree[2] * 4); }
    if (f & F.run) { i16(x.from[0]); i16(x.from[1]); i16(x.to[0]); i16(x.to[1]); }
    if (f & F.y) u8(x.y * 4);
    if (f & BEND) { i16(m[5][2]); i16(m[5][3]); }
  }
  b.push(sum(b));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// null for anything that isn't a whole, sane line: links are untrusted input
export function decodeLine(code) {
  if (typeof code !== 'string' || code.length > 600 || !/^[\w-]+$/.test(code)) return null;
  let b;
  try { b = Array.from(atob(code.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)); } catch { return null; }
  if (b.length < 14 || b[0] !== 1 || sum(b.slice(0, -1)) !== b.at(-1)) return null;
  const end = b.length - 1;
  let o = 1, bad = false;
  const u8 = () => { if (o >= end) { bad = true; return 0; } return b[o++]; };
  const i16 = () => { const n = (u8() << 8) | u8(); return (n > 32767 ? n - 65536 : n) / 10; };
  const i32 = () => ((u8() << 24) | (u8() << 16) | (u8() << 8) | u8()) / 1e6;
  const centre = [i32(), i32()];
  const takeoff = [i16(), i16()];
  const moves = [];
  while (o < end && !bad && moves.length < MAX_MOVES) {
    const trick = CODE[u8()], f = u8();
    if (!trick) return null;
    const dx = i16(), dy = i16(), x = { trick };
    if (NAME[trick]) x.name = NAME[trick];
    if (f & F.axis) {
      const a = u8() / 256 * 2 * Math.PI;
      x.axis = [Math.sin(a), Math.cos(a)]; x.w = u8() / 5; x.h = u8() / 4; x.gtype = GTYPE[u8()] || 'mixed';
    }
    if (f & F.tree) x.tree = [i16(), i16(), u8() / 4];
    if (f & F.run) { x.from = [i16(), i16()]; x.to = [i16(), i16()]; x.side = f & SIDE ? -1 : 1; }
    if (f & F.y) x.y = u8() / 4;
    if (f & FIXED) x.fixed = true;
    const bend = f & BEND ? [null, null, i16(), i16()] : null;
    if (TRICK[trick]?.on === 'gap' && !x.axis) return null;
    if (TRICK[trick]?.on === 'tree' && !x.tree) return null;
    const d = diffOf(trick, x); if (d) x.diff = d;
    const bare = ['skim', 'edge', 'wall'].includes(trick) && !x.from && !num(x.y);
    moves.push([KIND[trick], null, null, dx, dy, bend, bare ? null : x]);
  }
  if (bad || o !== end || Math.abs(centre[0]) > 180 || Math.abs(centre[1]) > 90) return null;
  return { line: { v: 2, style: 'custom', moves, takeoff }, centre };
}

// The same line measured from another spot centre (a re-score can shift a spot by a grid cell).
export function shiftLine(line, from, to) {
  const ex = (from[0] - to[0]) * 111320 * Math.cos(to[1] * Math.PI / 180), ny = (from[1] - to[1]) * 111280;
  if (Math.hypot(ex, ny) < 0.5) return line;
  const out = copy(line), s = (p) => { p[0] += ex; p[1] += ny; };
  s(out.takeoff);
  for (const m of out.moves) {
    m[3] += ex; m[4] += ny;
    if (m[5]) { m[5][2] += ex; m[5][3] += ny; }
    const x = m[6];
    if (x?.tree) s(x.tree);
    if (x?.from) { s(x.from); s(x.to); }
  }
  return out;
}
