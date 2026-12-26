// Sports pitches (`pt` in a square's file, from the map): their lines, their grass and their goals. Where a pitch lies and which sport it is
// for is the map's; the lines are the laws of the game fitted to it, and whether its goals are up today is a guess. Pure.
export const SOCCER = 0, RUGBY = 1, TENNIS = 2, COURT = 3;
// the shades in the road picture's blue, where there is no tarmac: under LINE it's grass (terraindetail.js reads them back)
const shade = (v) => `rgb(0,0,${Math.round(v * 255)})`, WORN = 0.3, DARK = 0.4, EVEN = 0.45, LIGHT = 0.5;

/** -> [{ sport, grand, own, x, z: its middle, c, s: along its length, l, w }] */
export function pitches(pt) {
  const out = [];
  for (const r of Array.isArray(pt) ? pt : []) {
    if (!Array.isArray(r) || r.length !== 11 || !r.every(Number.isFinite)) continue;
    const p = r.slice(3).map((v) => v / 10), dx = p[2] - p[0], dz = p[3] - p[1], l = Math.hypot(dx, dz), w = Math.hypot(p[4] - p[2], p[5] - p[3]);
    if (!(l > 5 && w > 5)) continue;
    out.push({ sport: r[0], grand: !!r[1], own: !!r[2], x: (p[0] + p[4]) / 2, z: (p[1] + p[5]) / 2, c: dx / l, s: dz / l, l, w });
  }
  return out;
}

export const hardCourt = (p) => p.sport === TENNIS || p.sport === COURT;
/** The place in the pitch's own directions: along its length and across it, from the middle */
export const within = (p, x, z, by = 0) => { const dx = x - p.x, dz = z - p.z, a = dx * p.c + dz * p.s, b = dz * p.c - dx * p.s; return Math.abs(a) < p.l / 2 + by && Math.abs(b) < p.w / 2 + by ? [a, b] : null; };
const big = (p) => p.l >= 80 && p.w >= 42;

/** Onto the picture of the roads, under them. g: a canvas already set to metres; dot: how wide one of its dots is */
export function paintPitches(g, list, dot = 0.1) {
  g.setLineDash([]); g.lineCap = 'butt'; g.lineJoin = 'miter';
  for (const p of list) {
    const { l, w } = p, L = l / 2, W = w / 2, box = (x, z, a, b) => { g.beginPath(); g.rect(x, z, a, b); g.stroke(); }, line = (...q) => { g.beginPath(); g.moveTo(q[0], q[1]); for (let k = 2; k < q.length; k += 2) g.lineTo(q[k], q[k + 1]); g.stroke(); };
    const ring = (x, z, r, a = 0, b = Math.PI * 2) => { g.beginPath(); g.arc(x, z, r, a, b); g.stroke(); }, spot = (x, z, r = 0.11) => { g.beginPath(); g.arc(x, z, r, 0, 7); g.fill(); };
    g.save(); g.transform(p.c, p.s, -p.s, p.c, p.x, p.z);
    if (hardCourt(p)) {
      g.fillStyle = '#f00'; g.fillRect(-L, -W, l, w);
      g.strokeStyle = '#f0f'; g.lineWidth = Math.max(0.05, dot);
      if (p.sport === TENNIS) {          // as many courts beside each other as fit, their long side across or along
        const across = w >= 27 && l / Math.max(1, Math.round(l / 16)) < w * 0.75, room = across ? l : w, deep = across ? w : l, n = Math.max(1, Math.round(room / 16.5)), each = room / n, half = Math.min(11.885, deep / 2 - 1.5);
        for (let k = 0; k < n; k++) {
          g.save(); const at = -room / 2 + (k + 0.5) * each; if (across) { g.translate(at, 0); g.rotate(Math.PI / 2); } else g.translate(0, at);
          box(-half, -5.485, 2 * half, 10.97); line(-half, -4.115, half, -4.115); line(-half, 4.115, half, 4.115); line(-6.4, -4.115, -6.4, 4.115); line(6.4, -4.115, 6.4, 4.115); line(-6.4, 0, 6.4, 0);
          g.restore();
        }
      } else {
        const a = Math.min(L - 0.8, 14.325), b = Math.min(W - 0.8, 7.62); box(-a, -b, 2 * a, 2 * b); line(0, -b, 0, b); ring(0, 0, 1.8);
        for (const e of [-1, 1]) { box(e > 0 ? a - 5.8 : -a, -2.45, 5.8, 4.9); ring(e * (a - 5.8), 0, 1.8, e > 0 ? Math.PI / 2 : -Math.PI / 2, e > 0 ? Math.PI * 1.5 : Math.PI / 2); g.beginPath(); g.arc(e * (a - 1.6), 0, Math.min(b - 0.4, 6.75), e > 0 ? Math.PI / 2 : -Math.PI / 2, e > 0 ? Math.PI * 1.5 : Math.PI / 2); g.stroke(); }
      }
      g.restore(); continue;
    }
    g.fillStyle = shade(EVEN); g.fillRect(-L, -W, l, w);
    if (p.grand) { const n = Math.max(6, Math.round(l / 5.6)); for (let k = 0; k < n; k++) { g.fillStyle = shade(k % 2 ? DARK : LIGHT); g.fillRect(-L + (k * l) / n, -W, l / n + 0.02, w); } }
    else if (p.sport === SOCCER) for (const [x, z, r] of [[-L + 1.5, 0, 6], [L - 1.5, 0, 6], [-L + 11, 0, 2.4], [L - 11, 0, 2.4], [0, 0, 3.5]]) {          // where everybody stands: trodden bare
      const f = g.createRadialGradient(x, z, r * 0.25, x, z, r); f.addColorStop(0, shade(WORN)); f.addColorStop(1, 'rgba(0,0,115,0)');
      g.save(); g.beginPath(); g.rect(-L, -W, l, w); g.clip(); g.fillStyle = f; g.fillRect(x - r, z - r, 2 * r, 2 * r); g.restore();
    }
    g.strokeStyle = g.fillStyle = shade(1); g.lineWidth = Math.max(0.11, dot);
    const a = L - 0.1, b = W - 0.1; box(-a, -b, 2 * a, 2 * b); line(0, -b, 0, b);
    if (p.sport === RUGBY) {
      const e = Math.min(a - 6, a > 58 ? 50 : a * 0.87), m = Math.min(b, 35);          // the tries are scored behind the goal line
      for (const q of [-1, 1]) { line(q * e, -b, q * e, b); line(q * (e - 22), -b, q * (e - 22), b); }
      g.setLineDash([5, 5]); for (const q of [-1, 1]) { line(q * 10, -b, q * 10, b); line(q * (e - 5), -b, q * (e - 5), b); line(-e, q * (m - 5), e, q * (m - 5)); line(-e, q * (m - 15), e, q * (m - 15)); } g.setLineDash([]);
    } else {
      const k = big(p) ? 1 : Math.min(1, l / 100, w / 62), r = Math.min(9.15 * k, b * 0.4);
      ring(0, 0, r); spot(0, 0);
      for (const e of [-1, 1]) {
        const deep = 16.5 * k, wide = Math.min(b, 20.16 * k), six = 5.5 * k, by = Math.min(b, 9.16 * k);
        if (l < 50) { ring(e * a, 0, Math.min(b * 0.8, 6.5), e > 0 ? Math.PI / 2 : -Math.PI / 2, e > 0 ? Math.PI * 1.5 : Math.PI / 2); continue; }
        box(e > 0 ? a - deep : -a, -wide, deep, 2 * wide); box(e > 0 ? a - six : -a, -by, six, 2 * by);
        const s = 11 * k, half = Math.acos(Math.min(1, (deep - s) / r)); spot(e * (a - s), 0); ring(e * (a - s), 0, r, (e > 0 ? Math.PI : 0) - half, (e > 0 ? Math.PI : 0) + half);
        for (const q of [-1, 1]) ring(e * a, q * b, 1, Math.atan2(-q, -e) - Math.PI / 4, Math.atan2(-q, -e) + Math.PI / 4);
      }
    }
    g.restore();
  }
}

/** The goals of one pitch: [{ x, z: the middle of its mouth, c, s: along the mouth, bx, bz: backwards, wide, high, rugby, net: stadiums only, elsewhere they're put up on match days }] */
export function goals(p) {
  if (hardCourt(p) || (p.sport === SOCCER && p.l < 45)) return [];
  const rugby = p.sport === RUGBY, a = p.l / 2 - 0.1, at = rugby ? Math.min(a - 6, a > 58 ? 50 : a * 0.87) : a;
  const [wide, high] = rugby ? [5.6, 3] : big(p) ? [7.32, 2.44] : p.l >= 68 ? [6.4, 2.13] : [4.88, 1.83];
  return [-1, 1].map((e) => ({ x: p.x + e * at * p.c, z: p.z + e * at * p.s, c: -p.s, s: p.c, bx: e * p.c, bz: e * p.s, wide, high, rugby, net: p.grand && !rugby }));
}

const TUBE = 0.06;          // half of it, metres
/** What it's made of: bars as [x0, y0, z0, x1, y1, z1, thickness], up from the ground at 0; `net` = its faces, four corners each */
export function frame(o) {
  const { x, z, c, s, bx, bz, wide, high } = o, h = wide / 2, at = (a, y, d) => [x + c * a + bx * d, y, z + s * a + bz * d], bar = (p, q, t = TUBE) => [...p, ...q, t], bars = [], net = [];
  if (o.rugby) {
    for (const a of [-h, h]) bars.push(bar(at(a, 0, 0), at(a, 9.5, 0)));
    bars.push(bar(at(-h, high, 0), at(h, high, 0)));
    return { bars, net };
  }
  const top = high * 0.42, back = high * 0.72, thin = 0.025;
  for (const a of [-h, h]) bars.push(bar(at(a, 0, 0), at(a, high, 0)), bar(at(a, high, 0), at(a, high, top), thin), bar(at(a, high, top), at(a, 0, back), thin), bar(at(a, 0, 0), at(a, 0, back), thin));
  bars.push(bar(at(-h - TUBE, high, 0), at(h + TUBE, high, 0)), bar(at(-h, high, top), at(h, high, top), thin), bar(at(-h, 0, back), at(h, 0, back), thin));
  if (!o.net) return { bars, net };
  net.push([at(-h, high, 0), at(h, high, 0), at(h, high, top), at(-h, high, top)], [at(-h, high, top), at(h, high, top), at(h, 0, back), at(-h, 0, back)]);
  for (const a of [-h, h]) net.push([at(a, 0, 0), at(a, high, 0), at(a, high, top), at(a, 0, back)]);
  return { bars, net };
}

/** Bars and nets as boxes to hit, [x0, y0, z0, x1, y1, z1, ...], y above the ground */
export function goalBoxes({ bars, net }) {
  const out = [], run = (p, q, t) => {
    const n = Math.max(1, Math.ceil(Math.min(Math.hypot(q[0] - p[0], q[2] - p[2]), 99) / 0.35));
    for (let k = 0; k < n; k++) { const a = p.map((v, i) => v + ((q[i] - v) * k) / n), b = p.map((v, i) => v + ((q[i] - v) * (k + 1)) / n); out.push(...[0, 1, 2].map((i) => Math.min(a[i], b[i]) - t), ...[0, 1, 2].map((i) => Math.max(a[i], b[i]) + t)); }
  };
  for (const b of bars) run(b.slice(0, 3), b.slice(3, 6), b[6]);
  // a net stops you anywhere: rows of boxes no further apart than they are thick
  for (const [a, b, c, d] of net) for (let k = 1, n = Math.max(2, Math.ceil(Math.max(Math.hypot(...a.map((v, i) => v - d[i])), Math.hypot(...b.map((v, i) => v - c[i]))) / 0.16)), t = 1 / n; k < n; t = ++k / n) run(a.map((v, i) => v + (d[i] - v) * t), b.map((v, i) => v + (c[i] - v) * t), 0.03);
  return out;
}

/** Is it a grass court? By the picture: rgb(x, z) of the square's own metres. Only the part in the square can be asked */
export function grassy(p, size, rgb) {
  let n = 0, green = 0;
  for (let a = -0.4; a <= 0.41; a += 0.1) for (let b = -0.4; b <= 0.41; b += 0.1) {
    const x = p.x + p.c * a * p.l - p.s * b * p.w, z = p.z + p.s * a * p.l + p.c * b * p.w;
    if (Math.max(Math.abs(x), Math.abs(z)) > size / 2) continue;
    const [r, g, c] = rgb(x, z); n++; if (g > r * 1.08 && g > c * 1.25) green++;
  }
  return n > 8 && green > 0.6 * n;
}
