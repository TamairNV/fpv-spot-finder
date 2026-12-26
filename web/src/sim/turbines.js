// Wind turbines, near and far: where they stand, how high the hub is and how long the blades are come from the map and the laser points
// (spotfinder/windfarm.py, key `wind` in the squares' index.json); their shape, colour and speed are those of an ordinary three-bladed one.
// They face the wind of the day and turn with it. All in the simulator's metres: x east, z south.
import * as THREE from 'three';

export const SIDES = 20, TIP_MS = 72, NEAR_M = 700;
const TAU = Math.PI * 2, clamp = (v, a, b) => Math.min(b, Math.max(a, v));
/** Half the tower's width at height y (0 at the foot, 1 at the hub), as a share of the hub's height */
const tower = (y) => 0.0265 - 0.0105 * clamp(y, 0, 1);
/** Half the blade's width at u (0 = hub, 1 = tip), as a share of its length: a round root, widest at a fifth, a slim tip */
export const chord = (u) => (u < 0.2 ? 0.02 + 0.018 * Math.sin((clamp((u - 0.04) / 0.16, 0, 1) * Math.PI) / 2) : 0.038 - 0.031 * ((u - 0.2) / 0.8) ** 0.8);
/** Turns a second (radians) in a wind of v m/s at the hub: never quite still, never faster at the tip than they are allowed to be */
export const spin = (v, blade) => clamp(6.5 * Math.max(3.5, v), 0, TIP_MS) / blade;
/** Wind up at the hub from the wind at 10 m */
export const aloft = (mean, hub) => mean * Math.log(hub / 0.05) / Math.log(200);

// --- shapes. Size 1: the tower is one hub high, the head and the blades are one blade long; front = -z
function geometry(tris, smooth = 0) {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris.flat(2)), 3)); g.computeVertexNormals();
  if (smooth) { const n = g.attributes.normal; for (let i = 0; i < n.count; i++) { const v = smooth(g.attributes.position, i); if (v) n.setXYZ(i, ...v); } }
  return g;
}
const quads = (rings, out) => { for (let k = 0; k + 1 < rings.length; k++) { const a = rings[k], b = rings[k + 1], m = a.length; for (let i = 0; i < m; i++) { const j = (i + 1) % m; out.push([a[i], b[i], b[j]], [a[i], b[j], a[j]]); } } return out; };
export function towerGeometry() {
  const ring = (y, r) => Array.from({ length: SIDES }, (_, i) => [Math.cos((i / SIDES) * TAU) * r, y, Math.sin((i / SIDES) * TAU) * r]);
  return geometry(quads([-0.05, 0, 0.34, 0.67, 0.985].map((y) => ring(y, tower(y))), []), (p, i) => { const x = p.getX(i), z = p.getZ(i), l = Math.hypot(x, z) || 1; return [x / l, 0, z / l]; });
}
export function headGeometry() {          // the nacelle, a rounded box from just behind the blades to well past the tower
  const ring = (z, w, lo, hi) => Array.from({ length: 12 }, (_, i) => { const a = (i / 12) * TAU, c = Math.cos(a), s = Math.sin(a), q = 1 / (Math.abs(c) ** 5 + Math.abs(s) ** 5) ** 0.2; return [c * q * w, (lo + hi) / 2 + s * q * (hi - lo) / 2, z]; });
  const rings = [ring(-0.062, 0.012, -0.012, 0.012), ring(-0.058, 0.032, -0.034, 0.034), ring(-0.02, 0.04, -0.04, 0.042), ring(0.13, 0.039, -0.036, 0.044), ring(0.165, 0.03, -0.02, 0.04), ring(0.168, 0.01, 0.0, 0.02)];
  return geometry(quads(rings, []).map((t) => [t[0], t[2], t[1]]));
}
export function rotorGeometry(near) {          // three blades and the cone in the middle, in the plane z = -HUB_OUT
  const tris = [], us = near ? [0.025, 0.06, 0.12, 0.2, 0.32, 0.46, 0.62, 0.78, 0.9, 0.97, 1] : [0.025, 0.2, 0.6, 1], n = near ? 10 : 4;
  for (let b = 0; b < 3; b++) {
    const rings = us.map((u) => {
      const c = u >= 1 ? 0.002 : chord(u), root = clamp((0.16 - u) / 0.12, 0, 1), thick = c * (root + (1 - root) * 0.2), twist = 0.3 * (1 - u) ** 2 + 0.03, lead = c * 0.35 * (1 - root);
      return Array.from({ length: n }, (_, i) => { const a = (i / n) * TAU, x = Math.cos(a) * c + lead, z = Math.sin(a) * thick, X = x * Math.cos(twist) - z * Math.sin(twist), Z = x * Math.sin(twist) + z * Math.cos(twist) - u * u * 0.025, A = (b / 3) * TAU; return [X * Math.cos(A) + u * Math.sin(A), u * Math.cos(A) - X * Math.sin(A), Z]; });
    });
    quads(rings, tris);
  }
  const cone = [[0, 0.036], [-0.03, 0.032], [-0.05, 0.02], [-0.06, 0.003]].map(([z, r]) => Array.from({ length: near ? 14 : 6 }, (_, i) => [Math.cos((i / (near ? 14 : 6)) * TAU) * r, Math.sin((i / (near ? 14 : 6)) * TAU) * r, z + 0.03]));
  quads(cone, tris);
  return geometry(tris);
}
/** How far the blades' plane stands in front of the tower's middle, as a share of the blade's length */
export const HUB_OUT = 0.095;

/** list: [easting, northing, ground, hub, blade] a turbine; home: the spot's middle in the same grid; drop: what takes heights above the sea to the simulator's */
export class Turbines {
  constructor() { this.list = []; this.keys = new Set(); this.from = 240; this.wind = 5; this.changed = 0; }

  add(rows, home, drop) {
    for (const [e, n, g, hub, blade] of rows || []) {
      const key = `${Math.round(e / 20)}_${Math.round(n / 20)}`;
      if (this.keys.has(key) || ![e, n, g, hub, blade].every(Number.isFinite) || !(hub > 5) || !(blade > 2)) continue;          // two regions both list what stands near their border
      this.keys.add(key); this.list.push({ x: e - home[0], z: home[1] - n, y: g + drop, hub, blade, a: (e * 0.013 + n * 0.007) % TAU });
    }
    this.changed++;
  }

  /** Where the wind comes from (compass degrees) and how strong it is at 10 m, m/s. No wind: they idle */
  blow(from, mean) { if (from !== this.from) { this.from = from; this.changed++; } this.wind = mean; }

  step(dt) { for (const t of this.list) t.a = (t.a + spin(aloft(this.wind, t.hub), t.blade) * dt) % TAU; }

  /** What a ball of radius r at p touches: { t, part: 'tower' | 'blade', n: the way out, v: how fast what it touched is moving } or null */
  hit(x, y, z, r, dt = 0.016) {
    const f = this.from * Math.PI / 180, fx = Math.sin(f), fz = -Math.cos(f);          // towards the wind
    for (const t of this.list) {
      const dx = x - t.x, dz = z - t.z, d = Math.hypot(dx, dz), h = y - t.y;
      if (d > t.blade * 1.2 + r || h > t.hub + t.blade + r || h < -3) continue;
      const wide = tower(h / t.hub) * t.hub;
      if (h < t.hub && d < wide + r) return { t, part: 'tower', n: d > 1e-3 ? [dx / d, 0, dz / d] : [1, 0, 0], out: wide + r - d, v: [0, 0, 0] };
      const ahead = dx * fx + dz * fz, side = -dx * fz + dz * fx, up = h - t.hub, R = t.blade;          // side: to the right as you look into the wind
      if (Math.abs(side) < 0.04 * R + r && Math.abs(up) < 0.042 * R + r && ahead < 0.062 * R + r && ahead > -0.168 * R - r) {
        // out through its nearest face
        const lie = [[0.04 * R + r - Math.abs(side), [-fz * Math.sign(side || 1), 0, fx * Math.sign(side || 1)]], [0.042 * R + r - Math.abs(up), [0, Math.sign(up || 1), 0]], [0.062 * R + r - ahead, [fx, 0, fz]], [ahead + 0.168 * R + r, [-fx, 0, -fz]]].reduce((a, b) => (b[0] < a[0] ? b : a));
        return { t, part: 'tower', n: lie[1], out: lie[0], v: [0, 0, 0] };
      }
      const q = Math.hypot(side, up), w = spin(aloft(this.wind, t.hub), R);
      if (q < 0.036 * R + r && Math.abs(ahead - HUB_OUT * R) < 0.032 * R + r) return { t, part: 'blade', n: [fx, 0, fz], out: 0, v: [0, 0, 0] };          // the cone
      if (Math.abs(ahead - HUB_OUT * R - 0.025 * R * (q / R) ** 2) > (0.006 + 0.02 * (1 - Math.min(1, q / R)) ** 2) * R + r || q > R + r) continue;
      const at = Math.atan2(side, up), third = TAU / 3, u = Math.min(1, q / R), c = chord(u) * R;
      let off = (((at + t.a) % third) + third) % third; if (off > third / 2) off -= third;          // from the nearest blade's axis, + behind it
      const been = w * q * Math.min(dt, 0.1) / 2;          // what it went through since the last picture lies behind it
      if (Math.abs(off * q - 0.35 * c * clamp((u - 0.04) / 0.12, 0, 1) - been) > c + r + been) continue;
      const front = Math.sign(ahead - HUB_OUT * R - 0.025 * R * (q / R) ** 2 || 1);          // of the bent blade, not of the flat disc
      const v = w * q, cu = Math.cos(at), su = Math.sin(at);          // clockwise seen from the front, so up and to the left from behind
      return { t, part: 'blade', n: [fx * front, 0, fz * front], out: 0, v: [fz * cu * v, su * v, -fx * cu * v] };
    }
    return null;
  }
}

/** The drawing: one draw for the towers, one for the heads, two for the blades (near and far) */
export class TurbineMeshes {
  constructor() {
    this.mat = new THREE.MeshStandardMaterial({ color: 0xdfe2e1, roughness: 0.5, metalness: 0.02 });
    this.geo = [towerGeometry(), headGeometry(), rotorGeometry(true), rotorGeometry(false)];
    this.group = new THREE.Group(); this.group.name = 'turbines'; this.max = 0; this.done = -1; this.meshes = [];
    this.o = new THREE.Object3D(); this.o.rotation.order = 'YXZ';
  }

  room(n) {
    if (n <= this.max) return;
    this.max = Math.ceil(n / 32) * 32; this.meshes.forEach((m) => { this.group.remove(m); m.dispose(); });
    this.meshes = this.geo.map((g, k) => { const m = new THREE.InstancedMesh(g, this.mat, this.max); m.frustumCulled = false; m.castShadow = k === 0; m.receiveShadow = k < 2; m.count = 0; this.group.add(m); return m; });
    this.done = -1;
  }

  put(T, eye) {
    const { o } = this, yaw = -T.from * Math.PI / 180; this.room(T.list.length); if (!T.list.length) return;
    const [towers, heads, near, far] = this.meshes, fx = Math.sin(T.from * Math.PI / 180), fz = -Math.cos(T.from * Math.PI / 180);
    if (this.done !== T.changed) {
      this.done = T.changed;
      T.list.forEach((t, i) => {
        o.position.set(t.x, t.y, t.z); o.rotation.set(0, 0, 0); o.scale.setScalar(t.hub); o.updateMatrix(); towers.setMatrixAt(i, o.matrix);
        o.position.y += t.hub; o.rotation.set(0, yaw, 0); o.scale.setScalar(t.blade); o.updateMatrix(); heads.setMatrixAt(i, o.matrix);
      });
      for (const m of [towers, heads]) { m.count = T.list.length; m.instanceMatrix.needsUpdate = true; }
    }
    let a = 0, b = 0;
    for (const t of T.list) {
      const out = HUB_OUT * t.blade; o.position.set(t.x + fx * out, t.y + t.hub, t.z + fz * out); o.rotation.set(0, yaw, t.a); o.scale.setScalar(t.blade); o.updateMatrix();
      if (Math.hypot(t.x - eye.x, t.z - eye.z) < NEAR_M) near.setMatrixAt(a++, o.matrix); else far.setMatrixAt(b++, o.matrix);
    }
    near.count = a; far.count = b; near.instanceMatrix.needsUpdate = far.instanceMatrix.needsUpdate = true;
  }

  dispose() { this.meshes.forEach((m) => m.dispose()); this.geo.forEach((g) => g.dispose()); this.mat.dispose(); }
}
