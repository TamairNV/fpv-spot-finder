// A tour of what stands out round a spot: its tallest building, a pylon, a bridge, the biggest tree, against the clock.
// The places come from the squares themselves, so there's one wherever the country is. Pure, but for Beacons.
import * as THREE from 'three';

const NAME = { building: 'tallest building', building2: 'tall building', tower: 'pylon', bridge: 'bridge', tree: 'biggest tree', tree2: 'big tree', water: 'open water', cars: 'busy car park' };
export const NEAR = 22;                       // metres from the point above it that counts as there
const REACH = 620, APART = 110, FROM = 90;

/** What a square has to offer (made with it, in the worker). Metres in the square's axes, y above sea level. */
export function marks({ radio, trees, power, bridges, size, groundAt, level = null, n = 0, cars = [] }) {
  const out = [], half = size / 2, cell = size / radio.n;
  let b = -1;
  // as wide as a building, not a mast or a lamp post: most of the cells round it are nearly as tall
  const wide = (k) => { let c = 0; for (const i of [-radio.n - 1, -radio.n, -radio.n + 1, -1, 1, radio.n - 1, radio.n, radio.n + 1]) if (radio.cls[k + i] === 1 && radio.h[k + i] > radio.h[k] * 0.7) c++; return c >= 4; };
  for (let k = 0; k < radio.h.length; k++) if (radio.cls[k] === 1 && radio.h[k] < 220 && (b < 0 || radio.h[k] > radio.h[b]) && wide(k)) b = k;
  if (b >= 0 && radio.h[b] > 9) { const x = ((b % radio.n) + 0.5) * cell - half, z = (Math.floor(b / radio.n) + 0.5) * cell - half; out.push({ kind: 'building', x, z, h: radio.h[b], y: groundAt(x, z) + radio.h[b] }); }
  let t = -1;
  for (let q = 0; q < trees.length; q += 7) if (trees[q + 3] < 45 && (t < 0 || trees[q + 3] > trees[t + 3])) t = q;
  if (t >= 0 && trees[t + 3] > 12) out.push({ kind: 'tree', x: trees[t], z: trees[t + 2], h: trees[t + 3], y: trees[t + 1] + trees[t + 3] });
  for (const p of power.towers) if (p.h > 15) { const g = groundAt(p.x, p.z); out.push({ kind: 'tower', x: p.x, z: p.z, h: p.h, y: g + p.h }); }
  const d = bridges.deck?.position;
  if (d?.length > 60) {
    let x = 0, y = -1e9, z = 0; const n = d.length / 3; for (let q = 0; q < d.length; q += 3) { x += d[q] / n; z += d[q + 2] / n; }
    let near = 1e9; for (let q = 0; q < d.length; q += 3) { const e = Math.hypot(d[q] - x, d[q + 2] - z); if (e < near) { near = e; x += 0; y = d[q + 1]; } }
    const h = y - groundAt(x, z); if (near < 25 && h > 3) out.push({ kind: 'bridge', x, z, h, y });
  }
  // the middle of the widest water, if a quad has room over it
  if (level) {
    const s = size / n, D = new Uint16Array(n * n); let best = 0, at = -1;
    for (let k = 0; k < n * n; k++) if (level[k] === level[k]) D[k] = k % n && k >= n ? 1 + Math.min(D[k - 1], D[k - n], D[k - n - 1]) : 1;
    for (let k = 0; k < n * n; k++) if (D[k] > best) { best = D[k]; at = k; }
    if (best * s > 24) { const x = ((at % n) + 1 - best / 2) * s - half, z = (Math.floor(at / n) + 1 - best / 2) * s - half; out.push({ kind: 'water', x, z, h: best * s, y: level[at - Math.floor(best / 2) * (n + 1)] }); }
  }
  if (cars.length >= 30) {
    let best = 0, at = null;
    for (const c of cars) { let k = 0; for (const d of cars) if (Math.hypot(c[0] - d[0], c[1] - d[1]) < 35) k++; if (k > best) { best = k; at = c; } }
    if (best >= 25) out.push({ kind: 'cars', x: at[0], z: at[1], h: best, y: groundAt(at[0], at[1]) });
  }
  return out;
}

/** all: marks in the sim's own axes; home: [x, z]. Up to `most` places, in the order to fly them, or null if it's too dull here. */
export function pickTour(all, home, most = 5) {
  const far = (a) => Math.hypot(a.x - home[0], a.z - home[1]), can = all.filter((a) => far(a) > FROM && far(a) < REACH && [a.x, a.y, a.z, a.h].every(Number.isFinite)), got = [];
  const take = (list, kind) => { const a = list.find((c) => got.every((g) => Math.hypot(g.x - c.x, g.z - c.z) > APART)); if (a) got.push({ ...a, kind }); return !!a; };
  const by = (k) => can.filter((a) => a.kind === k), tall = (l) => [...l].sort((a, b) => b.h - a.h || a.x - b.x), close = (l) => [...l].sort((a, b) => far(a) - far(b));
  take(tall(by('building')), 'building'); take(close(by('bridge')), 'bridge'); take(close(by('tower')), 'tower'); take(tall(by('tree')), 'tree'); take(tall(by('water')), 'water'); if (got.length < most) take(tall(by('cars')), 'cars');
  while (got.length < most && (take(tall(by('building')), 'building2') || take(tall(by('tree')), 'tree2')));
  if (got.length < 3) return null;
  const order = []; let at = { x: home[0], z: home[1] };
  while (got.length) { got.sort((a, b) => Math.hypot(a.x - at.x, a.z - at.z) - Math.hypot(b.x - at.x, b.z - at.z)); order.push((at = got.shift())); }
  const stops = order.map((a) => ({ ...a, name: NAME[a.kind], c: [a.x, a.y + ({ bridge: 5, water: 4, cars: 8 }[a.kind] || 6), a.z] }));
  const length = stops.reduce((s, a, i) => s + Math.hypot(a.x - (i ? stops[i - 1].x : home[0]), a.z - (i ? stops[i - 1].z : home[1])), 0) + far(stops.at(-1));
  return { stops, length };
}

/** What to call a stop and how big it is, for the menu and on the way */
export const about = (s) => `${s.name[0].toUpperCase()}${s.name.slice(1)}${s.kind === 'cars' ? `, about ${Math.round(s.h / 5) * 5} cars` : `, ${Math.round(s.h)} m ${{ bridge: 'up', water: 'across' }[s.kind] || 'tall'}`}`;

export const tourKey = (spot, t) => `${spot}|${t.stops.map((s) => `${Math.round(s.x / 10)},${Math.round(s.z / 10)}`).join(';')}`;

/** Where you are on it. step() returns null, 'there' or 'done'. The last leg is home. */
export class TourRun {
  constructor(tour, home) { this.tour = tour; this.home = home; this.reset(); }
  reset() { this.t = 0; this.next = 0; this.going = this.done = false; }
  get total() { return this.tour.stops.length + 1; }
  get target() { return this.done ? null : this.tour.stops[this.next] || { name: 'take-off', c: this.home, home: true }; }
  step(p, off, dt) {
    if (this.done) return null;
    if (!this.going) { if (!off) return null; this.going = true; }
    this.t += dt;
    const a = this.target, d = Math.hypot(p[0] - a.c[0], p[1] - a.c[1], p[2] - a.c[2]);
    if (!(d < NEAR)) return null;
    this.next++;
    if (a.home) { this.done = true; return 'done'; }
    return 'there';
  }
}

// A column of light over each place, the next one bright
export class Beacons {
  constructor(tour, home) {
    this.group = new THREE.Group();
    this.geo = new THREE.CylinderGeometry(1.2, 1.2, 1, 14, 1, true).translate(0, 0.5, 0);
    const mat = (o) => new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { k: { value: o } }, vertexShader: 'varying float vH; varying vec3 vN, vV; void main() { vH = position.y; vN = normalMatrix * normal; vec4 q = modelViewMatrix * vec4(position, 1.0); vV = q.xyz; gl_Position = projectionMatrix * q; }', fragmentShader: 'varying float vH; varying vec3 vN, vV; uniform float k; void main() { float e = abs(dot(normalize(vN), normalize(vV))); gl_FragColor = vec4(vec3(1.0, 0.62, 0.12) * k * e * pow(clamp(1.0 - vH, 0.0, 1.0), 1.5), 1.0); }' });
    this.mats = [mat(0.75), mat(0.22)];
    this.beams = [...tour.stops.map((s) => s.c), home].map(([x, y, z]) => { const m = new THREE.Mesh(this.geo, this.mats[1]); m.position.set(x, y - 6, z); m.scale.set(1, 90, 1); this.group.add(m); return m; });
  }
  show(next, eye) { this.beams.forEach((b, i) => { b.visible = i >= next && (i < this.beams.length - 1 || next === i); b.material = this.mats[i === next ? 0 : 1]; const w = Math.max(1, b.position.distanceTo(eye) / 170); b.scale.set(w, 90, w); }); }
  dispose() { this.geo.dispose(); this.mats.forEach((m) => m.dispose()); this.group.removeFromParent(); }
}
