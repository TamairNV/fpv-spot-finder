// Some satellite pictures have lost their red, most of all in the dark: whole districts look under water. What the map says is tarmac
// shows by how much: on a good picture it is nearly grey. Measured for each square and blended between them. Pure: runs in
// tile.worker.js and on the page.

export const N = 16, FULL = 0.2;          // squares along the little picture (it repeats), and what its 255 stands for
const line = (g, a, b) => a + (b - a) * ((g - 0.2) / 0.25);

/** land: [r, g, b] a cell, hard: 1 = road; both n x n. -> [how many looked at, red missing in the dark, in the middle tones], screen values; null without roads */
export function castOf(land, hard) {
  const dark = [], mid = [];
  for (let k = 0; k < hard.length; k += 3) {
    if (hard[k] !== 1) continue;
    const r = land[k * 3] / 255, g = land[k * 3 + 1] / 255;
    if (g > 0.1 && g < 0.58) (g < 0.32 ? dark : mid).push(line(g, 0.171, 0.443) - r);
  }
  if (dark.length + mid.length < 60) return null;
  const of = (v) => (v.length < 25 ? null : Math.min(0.16, Math.max(0, v.sort((a, b) => a - b)[v.length >> 1] - 0.015))), d = of(dark), m = of(mid);
  return [dark.length + mid.length, d ?? m, m ?? d * 0.7];
}

/** The red to add to a colour of the picture; the shader's satCast does the same */
export const redMissing = (g, d, m) => (g < 0.45 ? d + (m - d) * Math.max(0, (g - 0.2) / 0.25) : m * Math.max(0, 1 - (g - 0.45) / 0.3)) * Math.min(1, g / 0.12);

/** Ground short of red where no road says by how much; the shader's satTeal does the same. Screen values */
export function unTeal([r, g, b]) {
  const R = r ** 2.2, G = g ** 2.2, B = b ** 2.2, lo = Math.min(G, B), step = (p, q, x) => { const t = Math.min(1, Math.max(0, (x - p) / (q - p))); return t * t * (3 - 2 * t); };
  const k = step(0.04, 0.25, (lo - R) / (0.3 * R + 0.55 * G + 0.15 * B + 0.01)) * (1 - step(1.45, 1.9, B / Math.max(G, 0.001)));
  return k ? [(R + (lo * 1.1 - R) * k) ** (1 / 2.2), g, (B + (lo * 0.85 - B) * k) ** (1 / 2.2)] : [r, g, b];
}

export class Casts {
  /** shown: the uniforms of satmix.js */
  constructor(texture, [hx, hy], size, { uCast, uCastAt, uCastFar }) {
    this.far = uCastFar.value;
    this.weight = this.dark = this.mid = 0;
    this.tex = texture; this.known = new Map(); this.mean = [0, 0]; this.home = [hx / size, hy / size]; this.size = size;
    uCast.value = texture; uCastAt.value.set((hx / size / N) % 1, (hy / size / N) % 1, 1 / (size * N));
  }

  add(tx, ty, cast) {
    this.remove(tx, ty);
    if (!cast) return;
    this.known.set(`${tx}_${ty}`, [tx, ty, ...cast]);
    this.count(Math.min(400, cast[0]), cast[1], cast[2]);
  }

  remove(tx, ty) {
    const key = `${tx}_${ty}`, v = this.known.get(key);
    if (!v) return;
    this.known.delete(key);
    this.count(-Math.min(400, v[2]), v[3], v[4]);
  }

  count(w, d, m) {
    this.weight += w; this.dark += w * d; this.mid += w * m;
    this.mean = this.weight ? [this.dark / this.weight, this.mid / this.weight] : [0, 0];
    this.far.set(...this.mean);
  }

  // Each square takes after its neighbours, so that no line shows where one ends
  at(tx, ty) {
    let w = 4, d = 4 * this.mean[0], m = 4 * this.mean[1];
    for (const [x, y, n, a, b] of this.known.values()) {
      const s = (x - tx) ** 2 + (y - ty) ** 2; if (s > 9) continue;
      const q = Math.min(n, 400) * Math.exp(-s / 1.2); w += q; d += q * a; m += q * b;
    }
    return [d / w, m / w];
  }

  cell(tx, ty) { return ((((ty % N) + N) % N) * N + (((tx % N) + N) % N)) * 4; }

  /** tiles: the squares there are; here: [tx, ty], where you are. -> did it change enough round you for the grass to be coloured again */
  paint(tiles, here = null) {
    const px = this.tex.image.data, all = new Map(); let same = true, near = false;
    for (const { tx, ty } of tiles) for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) all.set(`${tx + a}_${ty + b}`, [tx + a, ty + b]);          // one more all round: they're blended
    for (const [tx, ty] of all.values()) {
      const k = this.cell(tx, ty), v = this.at(tx, ty);
      for (let q = 0; q < 2; q++) {
        const c = Math.round((v[q] / FULL) * 255); if (px[k + q] === c) continue;
        if (here && Math.abs(px[k + q] - c) > 2 && Math.abs(tx - here[0]) < 2 && Math.abs(ty - here[1]) < 2) near = true;
        px[k + q] = c; same = false;
      }
    }
    if (!same) this.tex.needsUpdate = true;
    return near;
  }

  /** The picture's colour at x, z as it's shown */
  mend(c, x, z) {
    if (!c) return c;
    const px = this.tex.image.data, u = this.home[0] + x / this.size - 0.5, v = this.home[1] - z / this.size - 0.5, i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
    const p = this.cell(i, j), q = this.cell(i + 1, j), r = this.cell(i, j + 1), s = this.cell(i + 1, j + 1);
    const [d, m] = [0, 1].map((o) => (((px[p + o] * (1 - a) + px[q + o] * a) * (1 - b) + (px[r + o] * (1 - a) + px[s + o] * a) * b) / 255) * FULL);
    return unTeal([Math.min(1, c[0] + redMissing(c[1], d, m)), c[1], c[2]]);
  }
}
