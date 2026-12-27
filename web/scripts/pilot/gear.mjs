// The pilot's goggles, their straps, the radio and its neck strap, made to fit the pose build.py worked out.
// node gear.mjs <pose.json> <gear.json>      (three.js only for its shapes; nothing here runs in the page)
import fs from 'node:fs';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const pose = JSON.parse(fs.readFileSync(process.argv[2])), V = (a) => new THREE.Vector3(...a);
const C = { shell: 0, glass: 1, foam: 2, strap: 3, lime: 4, metal: 5, radio: 6, dark: 7, screen: 8, red: 9 };
const colours = [
  { rgb: [196, 199, 203], rough: 0.45, metal: 0 }, { rgb: [9, 11, 18], rough: 0.08, metal: 0.4 }, { rgb: [24, 24, 26], rough: 0.95, metal: 0 }, { rgb: [30, 32, 38], rough: 0.9, metal: 0 },
  { rgb: [172, 214, 48], rough: 0.5, metal: 0 }, { rgb: [178, 182, 188], rough: 0.3, metal: 1 }, { rgb: [74, 78, 87], rough: 0.4, metal: 0 }, { rgb: [18, 19, 22], rough: 0.5, metal: 0 },
  { rgb: [70, 150, 150], rough: 0.15, metal: 0 }, { rgb: [190, 40, 34], rough: 0.5, metal: 0 }];
const out = new Map(), base = new THREE.Matrix4(), m = new THREE.Matrix4(), q = new THREE.Quaternion();
function add(c, g, p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) {
  m.compose(V(p), q.setFromEuler(new THREE.Euler(...r)), V(s)).premultiply(base);
  g = g.index ? g : (() => { g.setIndex([...Array(g.attributes.position.count).keys()]); return g; })(); g.applyMatrix4(m);
  if (!out.has(c)) out.set(c, { c, p: [], n: [], i: [] });
  const o = out.get(c), k = o.p.length / 3, n = g.attributes.normal;
  o.p.push(...[...g.attributes.position.array].map((v) => +v.toFixed(5))); o.n.push(...[...n.array].map((v) => +v.toFixed(3))); for (const i of g.index.array) o.i.push(i + k);
}
const rbox = (x, y, z, r, n = 1) => new RoundedBoxGeometry(x, y, z, n, r), cyl = (r, h, n = 10, r2 = r) => new THREE.CylinderGeometry(r2, r, h, n);

// ---------- goggles: in the head's own frame, eyes in the middle, looking along +z
const turn = pose.headTurn;           // rows are the head's axes
base.makeBasis(V(turn[0]), V(turn[1]), V(turn[2])).setPosition(V(pose.eye));
const inv = base.clone().invert(), [skull, hair] = pose.head.map((l) => l.map((p) => V(p).applyMatrix4(inv)).filter((p) => p.y > -0.12));
const Y = -0.004, face = 0.03, D = 0.066;
{ // body: wider at the front, a scoop for the nose is hidden by the foam
  const g = rbox(0.17, 0.094, D, 0.017, 3), a = g.attributes.position;
  for (let i = 0; i < a.count; i++) { const f = a.getZ(i) / D + 0.5, x = a.getX(i); a.setX(i, x * (0.93 + 0.07 * f)); a.setZ(i, a.getZ(i) - 0.9 * x * x); }
  g.computeVertexNormals(); add(C.shell, g, [0, Y, face + D / 2]);
  add(C.glass, rbox(0.138, 0.058, 0.008, 0.0038), [0, Y + 0.003, face + D - 0.0035]);
  add(C.lime, rbox(0.05, 0.0045, 0.004, 0.0015, 1), [0, Y - 0.036, face + D - 0.0012]);
  for (const s of [-1, 1]) { add(C.dark, cyl(0.0085, 0.006, 14), [s * 0.048, Y + 0.047, face + 0.034]); add(C.metal, cyl(0.0042, 0.006, 8), [s * 0.0835, Y - 0.012, face + 0.03], [0, 0, Math.PI / 2]); }
}
add(C.foam, rbox(0.152, 0.086, 0.045, 0.015), [0, Y, face - 0.012]);
for (const s of [-1, 1]) {           // two antennas off the top corners, one on a patch, and not quite alike
  const lean = s * 0.16, x = s * 0.066, y = Y + 0.045;
  add(C.metal, cyl(0.0036, 0.009, 8), [x, y + 0.003, face + 0.02], [0, 0, -lean]);
  add(C.dark, cyl(0.0024, 0.03, 8), [x + Math.sin(lean) * 0.018, y + 0.02, face + 0.02], [0, 0, -lean]);
  add(C.lime, cyl(0.0125, 0.015, 12, 0.0115), [x + Math.sin(lean) * 0.042, y + 0.044, face + 0.02], [0, 0, -lean]);
}
// straps: a band round the head, pressing the hair down to about a centimetre
function band( axisA, axisB, axisN, at, width, t, from, to, c) {
  const N = 28, r = [];
  for (let i = 0; i <= N; i++) { const a = from + (to - from) * i / N; const far = (points) => { let best = 0; for (const p of points) if (Math.abs(p[axisN] - at(a)) < 0.02) { const x = p[axisA], z = p[axisB] + 0.08, d = Math.atan2(z, x) - a, w = Math.abs(Math.atan2(Math.sin(d), Math.cos(d))); if (w < 0.2) best = Math.max(best, Math.hypot(x, z) * Math.cos(w)); } return best; }; r.push(Math.min(far(hair) || 9, far(skull) + 0.011)); }
  for (let k = 0; k < 3; k++) for (let i = 0; i <= N; i++) r[i] = Math.max(r[i], ((r[i - 1] ?? r[i]) + (r[i + 1] ?? r[i])) / 2);
  const pos = [], idx = [], put = (a, d, n) => { const p = {}; p[axisA] = Math.cos(a) * d; p[axisB] = Math.sin(a) * d - 0.08; p[axisN] = n; pos.push(p.x, p.y, p.z); };
  for (let i = 0; i <= N; i++) { const a = from + (to - from) * i / N, d = r[i] + 0.001; put(a, d, at(a) - width / 2); put(a, d + t, at(a) - width / 2 + 0.002); put(a, d + t, at(a) + width / 2 - 0.002); put(a, d, at(a) + width / 2); }
  for (let i = 0; i < N; i++) for (let j = 0; j < 3; j++) { const a = i * 4 + j, b = a + 4; idx.push(a, b, a + 1, a + 1, b, b + 1, a, a + 1, b, a + 1, b + 1, b); }
  // both ways round, as it is thin: normals from the outside
  const g = new THREE.BufferGeometry(), out_ = idx.filter((_, i) => (i % 12 < 6) === (axisN === 'y'));
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(out_); g.computeVertexNormals(); add(c, g);
  return r;
}
const T0 = -0.18, back = band('x', 'z', 'y', (a) => Y + 0.012 * Math.max(0, -Math.sin(a)), 0.034, 0.003, Math.PI - T0, Math.PI * 2 + T0, C.strap);
band('z', 'y', 'x', () => 0.0, 0.026, 0.0025, 0.62, Math.PI * 0.98, C.strap);
{ const R = back[14] + 0.013; add(C.dark, rbox(0.066, 0.036, 0.02, 0.005), [0, Y + 0.012, -0.08 - R]); add(C.lime, rbox(0.03, 0.006, 0.002, 0.0008, 1), [0, Y + 0.012, -0.0905 - R]); }

// ---------- the radio: x across, y the way its face looks, -z towards its top edge
const rn = V(pose.rn), rt = V(pose.rt), rx = new THREE.Vector3(1, 0, 0);
base.makeBasis(rx, rn, rt.clone().negate()).setPosition(V(pose.radio));
{
  const s = new THREE.Shape(), P = [[-0.062, 0.058], [0.062, 0.058], [0.083, 0.044], [0.088, 0.004], [0.083, -0.05], [0.07, -0.068], [0.05, -0.068], [0.036, -0.05], [-0.036, -0.05], [-0.05, -0.068], [-0.07, -0.068], [-0.083, -0.05], [-0.088, 0.004], [-0.083, 0.044]];
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; s.moveTo(...mid(P[13], P[0])); P.forEach((p, i) => s.quadraticCurveTo(...p, ...mid(p, P[(i + 1) % 14])));
  const slab = (t, b, k) => { const g = new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: true, bevelSize: b, bevelThickness: b, bevelSegments: 1, curveSegments: 2, steps: 1 }); g.scale(k, k, 1); g.rotateX(-Math.PI / 2); g.translate(0, -t, 0); return g; };
  add(C.radio, slab(0.018, 0.005, 0.95), [0, -0.005, 0]); add(C.dark, slab(0.014, 0.006, 0.9), [0, -0.026, 0]);
  add(C.dark, rbox(0.07, 0.016, 0.05, 0.005), [0, -0.048, -0.012]);              // module bay
}
for (const [S, x] of [['L', 0.043], ['R', -0.043]]) {
  const p = V(pose.sticks[S]).applyMatrix4(base.clone().invert());
  add(C.dark, cyl(0.0225, 0.003, 20), [x, 0.001, -0.006]); add(C.metal, new THREE.TorusGeometry(0.0222, 0.0014, 4, 20).rotateX(Math.PI / 2), [x, 0.0026, -0.006]);
  const dx = p.x - x, dz = p.z + 0.006, h = 0.022;
  add(C.metal, cyl(0.0022, h, 8), [x + dx * 0.4, h / 2, -0.006 + dz * 0.4], [dz * 20 * Math.PI / 180 * 3, 0, -dx * 3]); add(C.metal, cyl(0.0042, 0.007, 10), [p.x * 0.6 + x * 0.4, h, p.z * 0.6 - 0.006 * 0.4]);
}
add(C.screen, rbox(0.046, 0.002, 0.026, 0.0008, 1), [0, 0.0008, 0.026]); add(C.dark, rbox(0.054, 0.002, 0.034, 0.0008, 1), [0, 0.0002, 0.026]);
for (const x of [-0.016, 0, 0.016]) add(C.dark, cyl(0.0032, 0.003, 10), [x, 0.001, 0.0045]);
add(C.lime, cyl(0.004, 0.003, 12), [0, 0.001, -0.03]);
for (const x of [-0.066, -0.05, 0.05, 0.066]) { add(C.dark, cyl(0.0034, 0.004, 8), [x, 0.001, -0.044]); add(C.metal, cyl(0.0015, 0.014, 6, 0.0021), [x, 0.008, -0.045], [-0.35, 0, 0]); }
add(C.metal, new THREE.TorusGeometry(0.03, 0.0026, 5, 8, Math.PI).rotateX(-Math.PI / 2), [0, -0.012, -0.055]);          // carry handle
add(C.dark, cyl(0.004, 0.012, 10), [0.036, -0.016, -0.064], [Math.PI / 2, 0, 0]); add(C.dark, rbox(0.012, 0.085, 0.007, 0.003), [0.036, 0.022, -0.07], [0.12, 0, 0]);          // folded-up antenna
// neck strap, from a hook in the middle of the face up behind the neck
add(C.metal, new THREE.TorusGeometry(0.004, 0.0011, 4, 6), [0, 0.006, -0.016]);
const hook = new THREE.Vector3(0, 0.01, -0.016).applyMatrix4(base), neck = V(pose.neck);
base.identity();
for (const s of [-1, 1]) {
  const c = new THREE.CatmullRomCurve3([hook, hook.clone().lerp(neck, 0.4).add(new THREE.Vector3(s * 0.03, -0.012, 0.03)), new THREE.Vector3(s * 0.088, neck.y - 0.045, neck.z + 0.115), new THREE.Vector3(s * 0.078, neck.y + 0.005, neck.z + 0.03), new THREE.Vector3(s * 0.05, neck.y + 0.02, neck.z - 0.055)]);
  const N = 16, pos = [], idx = [], p = new THREE.Vector3(), t = new THREE.Vector3(), w = new THREE.Vector3();
  for (let i = 0; i <= N; i++) { c.getPoint(i / N, p); c.getTangent(i / N, t); w.set(1, 0, 0).addScaledVector(t, -t.x).normalize(); const u = new THREE.Vector3().crossVectors(t, w); for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pos.push(...p.clone().addScaledVector(w, a * 0.0065).addScaledVector(u, b * 0.0009).toArray()); }
  for (let i = 0; i < N; i++) for (let j = 0; j < 4; j++) { const a = i * 4 + j, b = i * 4 + (j + 1) % 4; idx.push(a, b, a + 4, b, b + 4, a + 4); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); const g2 = g.toNonIndexed(); g2.computeVertexNormals(); add(C.strap, g2);
}
fs.writeFileSync(process.argv[3], JSON.stringify({ colours, meshes: [...out.values()] }));
console.log('gear', [...out.values()].reduce((a, o) => a + o.i.length / 3, 0), 'triangles');
