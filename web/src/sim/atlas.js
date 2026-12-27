// Where the world's squares are (docs/world-contract.md): the national grid, longitude and latitude, and the web map's
// own pixels. The simulator's axes are the spot's: x east, z south, 0 at the middle of the spot. Pure.
const cubic = (c, u, v) => {
  let s = 0, k = 0, pu = 1;
  for (let i = 0; i < 4; i++) { let p = pu; for (let j = 0; j < 4 - i; j++) { s += c[k++] * p; p *= v; } pu *= u; }
  return s;
};

export class Atlas {
  constructor(index) {
    this.size = index.size;
    this.gn = index.gn;
    this.fit = index.bng;
    this.far = index.far;
    this.away = index.away === 5;          // what stands further off: spotfinder/away.py
    this.tiles = new Set(index.tiles);
    this.sea = index.sea?.v?.length === index.sea?.w * index.sea?.h ? index.sea : null;          // how open the sea is round each square: spotfinder/shore.py
  }

  toBng(lon, lat) {
    const { o, e, n } = this.fit, a = (lon - o[2]) * 10, b = (lat - o[3]) * 10;
    return [cubic(e, a, b) * 1e4 + o[0], cubic(n, a, b) * 1e4 + o[1]];
  }

  toLonLat(x, y) {
    const { o, lon, lat } = this.fit, e = (x - o[0]) / 1e4, n = (y - o[1]) / 1e4;
    return [cubic(lon, e, n) / 10 + o[2], cubic(lat, e, n) / 10 + o[3]];
  }

  // The middle of a spot's own square, as the server rounds it: its corner sits on a whole metre
  setHome(lon, lat, sizeM) {
    const [x, y] = this.toBng(lon, lat);
    this.home = [Math.round(x - sizeM / 2) + sizeM / 2, Math.round(y - sizeM / 2) + sizeM / 2];
    return this.home;
  }

  // { key, x, z, d }: squares near a place in the simulator, nearest first. x, z: the square's middle; d: to its nearest edge
  near(px, pz, reach) {
    const { size, home: [hx, hy] } = this, bx = hx + px, by = hy - pz, out = [], k = Math.ceil(reach / size) + 1;
    const cx = Math.floor(bx / size), cy = Math.floor(by / size);
    for (let tx = cx - k; tx <= cx + k; tx++) for (let ty = cy - k; ty <= cy + k; ty++) {
      const key = `${tx}_${ty}`;
      if (!this.tiles.has(key)) continue;
      const d = Math.hypot(Math.max(tx * size - bx, 0, bx - (tx + 1) * size), Math.max(ty * size - by, 0, by - (ty + 1) * size));
      if (d <= reach) out.push({ key, tx, ty, d, ...this.middle(tx, ty) });
    }
    return out.sort((a, b) => a.d - b.d);
  }

  middle(tx, ty) { return { x: (tx + 0.5) * this.size - this.home[0], z: this.home[1] - (ty + 0.5) * this.size }; }

  keyAt(px, pz) { return `${Math.floor((this.home[0] + px) / this.size)}_${Math.floor((this.home[1] - pz) / this.size)}`; }

  // The web map's box round a square of side `span` about (px, pz), and how a place in it turns into 0..1 across that box:
  // u = a0 + a1 x + a2 z, v = b0 + b1 x + b2 z with x, z from the middle. The national grid leans a little against the
  // web map, so the picture is turned with it. Flat enough over 15 km (the error is under a pixel there).
  picture(px, pz, span) {
    const at = (x, z) => mercator(...this.toLonLat(this.home[0] + px + x, this.home[1] - pz - z)), h = span / 2;
    const c = [at(-h, -h), at(h, -h), at(-h, h), at(h, h)];
    const box = [Math.min(...c.map((p) => p[0])), Math.min(...c.map((p) => p[1])), Math.max(...c.map((p) => p[0])), Math.max(...c.map((p) => p[1]))];
    const w = box[2] - box[0], t = box[3] - box[1], m = at(0, 0);
    const line = (i, o, s) => [(m[i] - o) / s, (c[1][i] + c[3][i] - c[0][i] - c[2][i]) / (4 * h * s), (c[2][i] + c[3][i] - c[0][i] - c[1][i]) / (4 * h * s)];
    const u = line(0, box[0], w), v = line(1, box[1], t);
    return { box, uv: [...u, 1 - v[0], -v[1], -v[2]] };          // v up, as textures have it
  }
}

// Longitude, latitude -> 0..1 across the whole web map, y down
export const mercator = (lon, lat) => {
  const r = (lat * Math.PI) / 180;
  return [(lon + 180) / 360, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2];
};

// The web map's tiles over a box at a zoom: [{ x, y, dx, dy }] with where each goes on a picture `px` wide and `py` high
export function mapTiles(box, z, px, py) {
  const n = 2 ** z, out = [], sx = px / ((box[2] - box[0]) * n), sy = py / ((box[3] - box[1]) * n);
  for (let y = Math.floor(box[1] * n); y < box[3] * n; y++) for (let x = Math.floor(box[0] * n); x < box[2] * n; x++) {
    out.push({ x, y, dx: (x - box[0] * n) * sx, dy: (y - box[1] * n) * sy, w: sx, h: sy });
  }
  return out;
}

// Ground height on a square's own grid, on exactly the triangles that are drawn (split from the south-west corner to
// the north-east). x, z from the middle.
export function heightOn(g, gn, size, x, z) {
  const s = size / (gn - 1), c = Math.min(gn - 1.0001, Math.max(0, (x + size / 2) / s)), r = Math.min(gn - 1.0001, Math.max(0, (z + size / 2) / s));
  const j = Math.floor(c), i = Math.floor(r), u = c - j, v = r - i, k = i * gn + j;
  return u + v <= 1 ? g[k] + (g[k + 1] - g[k]) * u + (g[k + gn] - g[k]) * v
    : g[k + gn + 1] + (g[k + gn] - g[k + gn + 1]) * (1 - u) + (g[k + 1] - g[k + gn + 1]) * (1 - v);
}
