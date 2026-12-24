// One grid and one origin for the flight. Each picture uses its own region's fit.
import { Atlas } from './atlas.js';

const valid = (r) => typeof r?.key === 'string' && /^[\w-]+$/.test(r.key) && Array.isArray(r.bbox) &&
  r.bbox.length === 4 && r.bbox.every(Number.isFinite) && r.bbox[0] < r.bbox[2] && r.bbox[1] < r.bbox[3] &&
  (typeof r.rev === 'string' || Number.isFinite(r.rev));
const fit = (a, n) => Array.isArray(a) && a.length === n && a.every(Number.isFinite);
const revision = (rev) => rev == null || rev === '' ? '' : `?v=${encodeURIComponent(rev)}`;
export const distance = ([l, b, r, t], x, y) => Math.hypot(Math.max(l - x, 0, x - r), Math.max(b - y, 0, y - t));

export class Worlds extends Atlas {
  constructor(index, url) {
    super(index);
    this.root = new URL('../../', url);
    this.local = { url, rev: revision(index.rev), atlas: this, rank: -1 };
    this.owners = new Map();
    this.regions = [];
    this.pending = new Set();
    this.coasts = [];
    this.listing = true;
    this.key = new URL('../', url).pathname.split('/').at(-2);
  }

  list(data) {
    this.listing = false;
    if (data?.v !== 1 || !Array.isArray(data.regions) || !data.regions.every(valid)) return;
    const seen = new Set([this.key]);
    for (const { key, bbox, rev } of data.regions) {
      if (seen.has(key)) continue;
      seen.add(key);
      this.regions.push({ key, bbox, rev: revision(rev), url: new URL(key + '/world/', this.root).href, rank: this.regions.length });
    }
  }

  discover(x, z, reach) {
    const next = this.regions.filter((r) => !r.asked && distance(r.bbox, this.home[0] + x, this.home[1] - z) <= reach);
    for (const r of next) { r.asked = true; this.pending.add(r); }
    return next;
  }

  waiting(x, z, reach, rank = Infinity) {
    if (this.listing) return true;
    for (const r of this.pending) if (r.rank < rank && distance(r.bbox, this.home[0] + x, this.home[1] - z) <= reach) return true;
    return false;
  }

  install(r, index) {
    this.pending.delete(r);
    const b = index?.bng;
    if (index?.size !== this.size || index.gn !== this.gn || !Array.isArray(index.tiles) || !index.tiles.length ||
        !fit(b?.o, 4) || ![b.e, b.n, b.lon, b.lat].every((c) => fit(c, 10))) return false;
    r.atlas = new Atlas(index);
    r.atlas.home = this.home;
    if (r.atlas.sea) this.coasts = this.regions.filter((s) => s.atlas?.sea);
    r.rev = revision(index.rev) || r.rev;
    for (const key of r.atlas.tiles) {
      if (this.tiles.has(key) && this.source(key).rank < r.rank) continue;
      this.owners.set(key, r);
      this.tiles.add(key);
    }
    return true;
  }

  source(key) { return this.owners.get(key) || this.local; }

  near(x, z, reach) {
    // A higher priority index might still contain the same square.
    return super.near(x, z, reach).filter((t) => {
      const r = this.source(t.key);
      return r === this.local || !this.waiting(t.x, t.z, 0, r.rank);
    });
  }

  seaAt(tx, ty) {
    const key = `${tx}_${ty}`, owner = this.source(key);
    const read = (s) => s && tx >= s.x0 && ty >= s.y0 && tx < s.x0 + s.w && ty < s.y0 + s.h ?
      Number(s.v[(ty - s.y0) * s.w + tx - s.x0]) : undefined;
    const v = read(owner.atlas.sea) ?? read(this.sea);
    if (v != null) return v;
    for (const r of this.coasts) { const q = read(r.atlas.sea); if (q != null) return q; }
    return 0;
  }
}

// Feather overlapping height maps over 1 km. Outside them use the nearest edge.
export function hill(maps, x, y, sea) {
  let sum = 0, weight = 0, wet = true, nearest = -Infinity, fallback;
  for (const { f, px } of maps) {
    const a = (x - f.x0) / f.step, b = (f.y1 - y) / f.step;
    const edge = Math.min(a, b, f.w - 1 - a, f.h - 1 - b) * f.step;
    if (edge < 0 && edge <= nearest) continue;
    const cx = Math.max(0, Math.min(f.w - 1, a)), cy = Math.max(0, Math.min(f.h - 1, b));
    const i = Math.min(f.w - 2, Math.floor(cx)), j = Math.min(f.h - 2, Math.floor(cy)), u = cx - i, v = cy - j;
    const q = (k) => px[k * 4] * 256 + px[k * 4 + 1], k = j * f.w + i;
    const l = q(k), r = q(k + 1), s = q(k + f.w), t = q(k + f.w + 1);
    const h = ((l * (1 - u) + r * u) * (1 - v) + (s * (1 - u) + t * u) * v) / 10 + f.min;
    const water = l === Math.round((sea - f.min) * 10) && l === r && l === s && l === t;
    if (edge > nearest) { nearest = edge; fallback = { h, wet: water }; }
    if (edge <= 0) continue;
    const w = Math.min(1, edge / 1000);
    sum += w * h; weight += w; wet &&= water;
  }
  return weight ? { h: sum / weight, wet } : fallback;
}
