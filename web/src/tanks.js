// Round things that aren't houses: storage tanks, silos, digesters, treatment tanks and cooling towers, from one short row each
// (spotfinder/tanks.py measures them; docs/world-contract.md "Tanks"). Pure: rows in, plain triangles out, of the same sort as a
// bridge's parts, so whatever draws, hits or looks past those does it here too. Stairs, rails and legs are typical, not measured.

export const TANK = { ROOFED: 0, OPEN: 1, TOWER: 2, POOL: 3 };
export const TANK_PARTS = ['tank', 'tin', 'vat', 'concrete', 'gantry'];          // white steel, bare metal, green, concrete; stairs and rails
const PAINT = ['tank', 'tin', 'vat'], CM = 0.01, TURN = Math.PI * 2;
const STAIR_M = 0.85, WALL_M = 0.3;          // tanks.py leaves BESIDE_M for the stairs

const sidesFor = (r) => (r < 3 ? 20 : r < 8 ? 28 : r < 20 ? 40 : 56);

class Skin {
  constructor() { this.parts = new Map(); }
  part(k) { if (!this.parts.has(k)) this.parts.set(k, { k, v: [], f: [] }); return this.parts.get(k); }
  /** Rings [[r, y], ...] round (x, z), joined; seen from outside when the profile runs up (down: from inside) */
  turned(k, x, z, profile, sides) {
    const p = this.part(k), at = p.v.length / 3;
    for (const [r, y] of profile) for (let i = 0; i < sides; i++) { const a = (i / sides) * TURN; p.v.push(x + Math.cos(a) * r, y, z + Math.sin(a) * r); }
    for (let j = 0; j + 1 < profile.length; j++) for (let i = 0; i < sides; i++) {
      const a = at + j * sides + i, b = at + j * sides + ((i + 1) % sides), c = b + sides, d = a + sides;
      if (profile[j][0] > 0.03) p.f.push(a, c, b);
      if (profile[j + 1][0] > 0.03) p.f.push(a, d, c);
    }
  }
  quad(k, a, b, c, d) { const p = this.part(k), at = p.v.length / 3; p.v.push(...a, ...b, ...c, ...d); p.f.push(at, at + 1, at + 2, at, at + 2, at + 3); }
  /** A square bar from a to b */
  bar(k, a, b, w) {
    const d = [0, 1, 2].map((i) => b[i] - a[i]), l = Math.hypot(...d) || 1, flat = Math.hypot(d[0], d[2]);
    const s = flat < 1e-3 ? [1, 0, 0] : [-d[2] / flat, 0, d[0] / flat], t = [(d[1] * s[2] - d[2] * s[1]) / l, (d[2] * s[0] - d[0] * s[2]) / l, (d[0] * s[1] - d[1] * s[0]) / l];
    const at = (o, u, v) => o.map((q, i) => q + (s[i] * u + t[i] * v) * (w / 2)), ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let i = 0; i < 4; i++) { const [u, v] = ring[i], [m, n] = ring[(i + 1) % 4]; this.quad(k, at(a, u, v), at(a, m, n), at(b, m, n), at(b, u, v)); }
  }
}

/** Stairs winding up the wall, or a ladder on a slim one; dir: where they start */
function climb(skin, x, z, r, from, to, dir) {
  const high = to - from, on = (a, q, y) => [x + Math.cos(a) * q, y, z + Math.sin(a) * q];
  if (r < 3.2 || high > 3.4 * r + 12) {
    for (const s of [-0.24, 0.24]) skin.bar('gantry', on(dir + s / r, r + 0.18, from), on(dir + s / r, r + 0.18, to + 1.05), 0.07);
    for (let y = from + 0.6; y < to; y += 0.9) skin.bar('gantry', on(dir - 0.24 / r, r + 0.18, y), on(dir + 0.24 / r, r + 0.18, y), 0.05);
    return;
  }
  const n = Math.max(3, Math.round(high / 0.9)), turn = high / Math.tan(0.7) / (r + STAIR_M / 2), a = (i) => dir + (turn * i) / n, y = (i) => from + (high * i) / n;
  for (let i = 0; i < n; i++) {
    const [p, q] = [a(i), a(i + 1)], [u, w] = [y(i), y(i + 1)], o = r + STAIR_M;
    skin.quad('gantry', on(p, r, u), on(q, r, w), on(q, o, w), on(p, o, u));          // the treads, as one ramp
    skin.quad('gantry', on(p, o, u - 0.22), on(q, o, w - 0.22), on(q, o, w + 0.04), on(p, o, u + 0.04));
    skin.quad('gantry', on(p, o, u + 0.98), on(q, o, w + 0.98), on(q, o, w + 1.05), on(p, o, u + 1.05));
    if (i % 2 === 0) skin.bar('gantry', on(p, o, u), on(p, o, u + 1.0), 0.05);
  }
}

function rail(skin, x, z, r, y, sides) {
  const on = (i, h) => { const a = (i / sides) * TURN; return [x + Math.cos(a) * r, y + h, z + Math.sin(a) * r]; };
  for (let i = 0; i < sides; i++) {
    for (const h of [0.52, 1.02]) skin.quad('gantry', on(i, h), on(i + 1, h), on(i + 1, h + 0.06), on(i, h + 0.06));
    skin.bar('gantry', on(i, 0), on(i, 1.05), 0.05);
  }
}

/** How high a roof stands at t of the way out: eave at 1, top at 0, `round` of the rise is left half way (0.5 a cone, 0.75 a dome) */
export const roofAt = (t, eave, top, round) => eave + (top - eave) * (1 - t ** -Math.log2(1 - Math.min(0.9, Math.max(0.5, round))));

function build(skin, [kind, X, Z, R, BASE, EAVE, TOP, ROUND, look, ...rings]) {
  const paint = look & 3, dir = ((look >> 2) / 64) * TURN;          // which way its stairs or arm point
  const [x, z, r, base, eave, top] = [X, Z, R, BASE, EAVE, TOP].map((q) => q * CM), round = ROUND / 100, sides = sidesFor(r), foot = base - 1.2, k = PAINT[paint] || 'tank';
  if (kind === TANK.TOWER) {
    const shell = []; for (let q = 0; q + 1 < rings.length; q += 2) shell.push([rings[q] * CM, rings[q + 1] * CM]);
    if (shell.length < 2) return;
    const n = 64, [r0, h0] = shell[0], [r1, h1] = shell[1], out = (h) => r0 + ((r0 - r1) / (h1 - h0)) * (h0 - h), end = shell[shell.length - 1];
    const rAt = (h) => { for (let q = 0; q + 1 < shell.length; q++) if (h <= shell[q + 1][1]) { const [a, u] = shell[q], [b, w] = shell[q + 1]; return a + ((b - a) * (h - u)) / (w - u); } return end[0]; };
    const inside = shell.filter(([, h]) => h > eave).map(([q, h]) => [q - WALL_M, h]);
    skin.turned('concrete', x, z, [[r0 - WALL_M, h0], ...shell, [end[0] + 0.35, end[1]], [end[0] + 0.35, end[1] + 0.12], [end[0] - WALL_M, end[1] + 0.12], ...inside.reverse(), [rAt(eave) - WALL_M, eave]], n);
    skin.turned('jetty', x, z, [[0, foot], [out(base) - 3.4, foot], [r0 - 2.6, h0], [r0 - WALL_M, h0 + 0.05]], n);          // the packing behind the legs
    skin.turned('jetty', x, z, [[rAt(eave) - WALL_M, eave], [0, eave]], n);
    const legs = Math.round(r0 * 1.2), low = out(foot), on = (i, q, h) => { const a = (i / legs) * TURN; return [x + Math.cos(a) * q, h, z + Math.sin(a) * q]; };
    for (let i = 0; i < legs; i++) for (const s of [-0.5, 0.5]) skin.bar('concrete', on(i, low - 0.2, foot), on(i + s, r0 - 0.15, h0 + 0.1), 0.6);
    return;
  }
  if (kind === TANK.POOL) {
    skin.turned('concrete', x, z, [[0, foot], [r, foot], [r, eave], [r - WALL_M, eave], [r - WALL_M, top - 0.6]], sides);
    if (paint === 1) {          // a bed of stones, four thin arms that sprinkle it
      skin.turned('jetty', x, z, [[r - WALL_M, top], [0, top]], sides);
      for (let i = 0; i < 4; i++) { const a = dir + (i * TURN) / 4; skin.bar('gantry', [x, top + 0.45, z], [x + Math.cos(a) * (r - 0.5), top + 0.3, z + Math.sin(a) * (r - 0.5)], 0.14); }
      skin.bar('gantry', [x, top - 0.1, z], [x, top + 1, z], 0.4);
      return;
    }
    skin.turned('cabin', x, z, [[r - WALL_M, top], [0, top]], sides);          // dark still water
    const c = [Math.cos(dir), Math.sin(dir)], at = (q, s, h) => [x + c[0] * q - c[1] * s, eave + h, z + c[1] * q + c[0] * s];
    skin.quad('gantry', at(0, -0.5, 0.12), at(r, -0.5, 0.12), at(r, 0.5, 0.12), at(0, 0.5, 0.12));          // the arm that turns over it
    for (const s of [-0.5, 0.5]) { skin.quad('gantry', at(0, s, -0.2), at(r, s, -0.2), at(r, s, 0.12), at(0, s, 0.12)); skin.quad('gantry', at(0, s, 1.05), at(r, s, 1.05), at(r, s, 1.12), at(0, s, 1.12)); }
    return;
  }
  if (kind === TANK.OPEN) {
    skin.turned(k, x, z, [[0, foot], [r, foot], [r, eave - 1.1], [r + 0.55, eave - 1.1], [r + 0.55, eave - 1.0], [r, eave - 1.0], [r, eave], [r - 0.08, eave], [r - 0.08, top]], sides);          // a girder round it against the wind
    skin.turned('tin', x, z, [[r - 0.08, top], [0, top + 0.1]], sides);
    if (eave - base > 3.5) climb(skin, x, z, r, base, eave, dir);
    return;
  }
  const curve = round > 0.55 ? [1, 0.93, 0.83, 0.7, 0.52, 0.28, 0] : [1, 0.5, 0];
  skin.turned(k, x, z, [[0, foot], [r, foot], [r, eave - 0.06], [r + 0.06, eave - 0.06], [r + 0.06, eave + 0.03], [r, eave + 0.04], ...curve.slice(1).map((t) => [t * r, Math.max(eave + 0.04, roofAt(t, eave, top, round))])], sides);
  if (eave - base > 3.5) {
    climb(skin, x, z, r, base, eave, dir);
    if (r > 2.2 && round <= 0.65) rail(skin, x, z, r - 0.08, eave, Math.round(sides * 0.7));
  }
}

// what sticks out over the square is drawn by the next one, which has the row too
function clip(poly, axis, at, sign) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], p = (a[axis] - at) * sign, q = (b[axis] - at) * sign;
    if (p >= 0) out.push(a);
    if ((p > 0 && q < 0) || (p < 0 && q > 0)) { const t = p / (p - q), c = a.map((v, k) => v + (b[k] - v) * t); c[axis] = at; out.push(c); }
  }
  return out;
}
function within(part, half) {
  const v = part.v, over = (i) => Math.abs(v[i * 3]) > half || Math.abs(v[i * 3 + 2]) > half, f = [], more = [];
  for (let q = 0; q < part.f.length; q += 3) {
    const t = [part.f[q], part.f[q + 1], part.f[q + 2]];
    if (!t.some(over)) { f.push(...t); continue; }
    let p = t.map((i) => [v[i * 3], v[i * 3 + 1], v[i * 3 + 2]]);
    for (const axis of [0, 2]) for (const sign of [1, -1]) p = p.length ? clip(p, axis, -sign * half, sign) : p;
    if (p.length > 2) more.push(p);
  }
  for (const p of more) { const at = v.length / 3; for (const c of p) v.push(...c); for (let k = 1; k + 1 < p.length; k++) f.push(at, at + k, at + k + 1); }
  return { k: part.k, v, f };
}

const sound = (r) => Array.isArray(r) && r.length >= 9 && r.every(Number.isFinite) && r[3] > 50 && r[3] < 10000 && r[5] > r[4] && r[8] >= 0;

/** Their outsides, for what has to keep clear of a wall: [ax, az, bx, bz, height, ...] */
export function tankWalls(rows) {
  const out = [];
  for (const q of Array.isArray(rows) ? rows : []) if (sound(q) && q[5] - q[4] > 100) for (let i = 0, on = (k) => [(q[1] + Math.cos((k / 16) * TURN) * q[3]) * CM, (q[2] + Math.sin((k / 16) * TURN) * q[3]) * CM]; i < 16; i++) out.push(...on(i), ...on(i + 1), (q[5] - q[4]) * CM);
  return out;
}

/** Nobody parks right beside a tank: what looks like cars there is pipes, valves and low walls. rows: `tn` -> (x, z) => whether it's that close */
export function besideTanks(rows, away = 14) {
  const at = (Array.isArray(rows) ? rows : []).filter(sound).map((q) => [q[1] * CM, q[2] * CM, q[3] * CM + away]);
  return (x, z) => at.some(([a, b, r]) => Math.hypot(x - a, z - b) < r);
}

/** rows: `tn` of a square or spot, cm; half: half its width, m. -> [{ k, v: [x, y, z, ...] m, f }] */
export function tankParts(rows, half) {
  const skin = new Skin();
  for (const r of Array.isArray(rows) ? rows : []) if (sound(r)) build(skin, r);
  return [...skin.parts.values()].map((p) => within(p, half)).filter((p) => p.f.length);
}
