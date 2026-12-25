// Night: street lamps with their light on the ground, and the lights of the cars that drive past. The map has next to no lamps, so
// they stand where British streets have them: beside every road with pavements, some thirty metres apart, from side to side. Being a
// guess, they can't be hit. Lit windows are in scenemesh.js (uNight), stars and moon in the sky shader (preview3d.js).
import * as THREE from 'three';

export const APART = 31, CLOSE = 17;          // metres from lamp to lamp along a street, and the least there is between any two

/** Where a square's lamps stand, by its roads (roads.js strokes()), metres from its middle: [{ x, z, dx, dz: towards the road, h }] */
export function lampsAlong(roads, size) {
  const lit = roads.filter((r) => r.kind <= 1 && r.pave), out = [];
  if (!lit.length) return out;
  const tar = roads.filter((r) => r.kind < 3), grid = new Map();
  const onRoad = (x, z) => tar.some(({ w, p }) => {
    for (let q = 0; q + 3 < p.length; q += 2) {
      const dx = p[q + 2] - p[q], dz = p[q + 3] - p[q + 1], t = Math.max(0, Math.min(1, ((x - p[q]) * dx + (z - p[q + 1]) * dz) / (dx * dx + dz * dz || 1)));
      if (Math.hypot(x - p[q] - t * dx, z - p[q + 1] - t * dz) < w / 2 + 0.3) return true;
    }
    return false;
  });
  const cell = (x, z) => [Math.floor(x / CLOSE), Math.floor(z / CLOSE)];
  const crowded = (x, z) => { const [a, b] = cell(x, z); for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) for (const o of grid.get(`${a + i},${b + j}`) || []) if (Math.hypot(o.x - x, o.z - z) < CLOSE) return true; return false; };
  for (const { w, p } of lit) {
    let next = APART / 2, side = 1, gone = 0;
    for (let q = 0; q + 3 < p.length; q += 2) {
      const dx = p[q + 2] - p[q], dz = p[q + 3] - p[q + 1], l = Math.hypot(dx, dz);
      if (l < 0.01) continue;
      for (; next < gone + l; next += APART) {
        const t = (next - gone) / l, nx = (-dz / l) * side, nz = (dx / l) * side, x = p[q] + dx * t + nx * (w / 2 + 0.75), z = p[q + 1] + dz * t + nz * (w / 2 + 0.75);
        side = -side;
        if (Math.abs(x) > size / 2 || Math.abs(z) > size / 2 || crowded(x, z) || onRoad(x, z)) continue;
        const o = { x, z, dx: -nx, dz: -nz, h: w > 6.5 ? 8 : 6 }, k = cell(x, z).join();
        out.push(o); grid.has(k) ? grid.get(k).push(o) : grid.set(k, [o]);
      }
      gone += l;
    }
  }
  return out;
}

const HAZE = /* glsl */`uniform float uDense; float clear(float d) { return exp(-uDense * uDense * d * d); }`;
// Points of light: as big as they look, never under a dot and a half, and then so much fainter. aWay: which way it shines (0: all round)
const glowMaterial = () => new THREE.ShaderMaterial({
  uniforms: { uTall: { value: 720 }, uDense: { value: 2.3e-4 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: /* glsl */`
    attribute vec4 aLight; attribute vec3 aWay; uniform float uTall; varying vec3 vLight; ${HAZE}
    void main() {
      vec4 at = modelMatrix * vec4(position, 1.0), mv = viewMatrix * at; float d = max(0.5, -mv.z);
      float px = projectionMatrix[1][1] * uTall * 0.5 * aLight.w * 2.0 / d, size = clamp(px, 2.2, 160.0);
      vec3 to = normalize(cameraPosition - at.xyz); float ahead = dot(aWay, aWay) > 0.1 ? smoothstep(-0.05, 0.75, dot(to, aWay)) : 1.0;
      vLight = aLight.rgb * ahead * clear(d) * pow(min(1.0, px / size), 1.1);
      gl_Position = projectionMatrix * mv; gl_PointSize = size;
    }`,
  fragmentShader: /* glsl */`
    varying vec3 vLight;
    void main() {
      float r = length(gl_PointCoord - 0.5) * 2.0; if (r > 1.0) discard;
      float core = 1.0 - smoothstep(0.08, 0.2, r), halo = pow(1.0 - r, 3.0) * 0.3;
      gl_FragColor = vec4(vLight * (core * 1.4 + halo), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});
// What they light: a soft patch on the ground
const poolMaterial = () => new THREE.ShaderMaterial({
  uniforms: { uDense: { value: 2.3e-4 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -12,
  vertexShader: /* glsl */`
    varying vec2 vAt; varying vec3 vLight; ${HAZE}
    void main() {
      vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      vAt = position.xz; vLight = instanceColor * clear(length(mv.xyz)); gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */`
    varying vec2 vAt; varying vec3 vLight;
    void main() {
      float r = length(vAt); if (r > 1.0) discard;
      gl_FragColor = vec4(vLight * (0.75 * pow(1.0 - r, 2.2) + 0.25 * (1.0 - r * r)), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});

const LED = [1.0, 0.86, 0.66], SODIUM = [1.0, 0.55, 0.18];          // most of the region's lamps are white by now, some streets still orange
const hash = (a, b) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

export class Nightfall {
  /** groundAt(x, z): the world's ground, NaN where there is none. drop: how the squares' heights lie to it */
  constructor({ groundAt, drop, size, post, dense }) {
    Object.assign(this, { groundAt, drop, size, post });
    this.glow = glowMaterial(); this.pool = poolMaterial(); this.glow.uniforms.uDense.value = this.pool.uniforms.uDense.value = dense;
    this.disc = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2);
    this.pole = new THREE.CylinderGeometry(0.045, 0.085, 1, 6).translate(0, 0.5, 0);
    this.arm = new THREE.BoxGeometry(1, 0.07, 0.09).translate(0.5, 0, 0);
    this.shared = new Set([this.disc, this.pole, this.arm]);
  }

  points(n) {
    const g = new THREE.BufferGeometry();
    for (const [k, w] of [['position', 3], ['aLight', 4], ['aWay', 3]]) g.setAttribute(k, new THREE.BufferAttribute(new Float32Array(n * w), w));
    const o = new THREE.Points(g, this.glow); o.renderOrder = 3; o.frustumCulled = false;
    o.onBeforeRender = (r) => { const t = r.getRenderTarget(), tall = t ? t.height : r.domElement.height; if (this.glow.uniforms.uTall.value !== tall) { this.glow.uniforms.uTall.value = tall; this.glow.uniformsNeedUpdate = true; } };
    return o;
  }

  /** A square's lamps -> a group to hang in the square's own (its middle at x0, z0), or null */
  street(roads, x0, z0) {
    const at = lampsAlong(roads, this.size).map((l) => ({ ...l, y: this.groundAt(x0 + l.x, z0 + l.z) - this.drop })).filter((l) => l.y === l.y);
    if (!at.length) return null;
    const g = new THREE.Group(), M = new THREE.Matrix4(), X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), c = new THREE.Color();
    const posts = new THREE.InstancedMesh(this.pole, this.post, at.length), arms = new THREE.InstancedMesh(this.arm, this.post, at.length), pools = new THREE.InstancedMesh(this.disc, this.pool, at.length), dots = this.points(at.length);
    at.forEach((l, i) => {
      const [r, gr, b] = hash(Math.floor((x0 + l.x) / 420), Math.floor((z0 + l.z) / 420)) < 0.3 ? SODIUM : LED, hx = l.x + l.dx * 1.25, hz = l.z + l.dz * 1.25, k = 0.85 + 0.3 * hash(l.x, l.z);
      posts.setMatrixAt(i, M.makeScale(1, l.h, 1).setPosition(l.x, l.y, l.z));
      arms.setMatrixAt(i, M.makeBasis(X.set(l.dx * 1.3, 0, l.dz * 1.3), Y.set(0, 1, 0), Z.set(-l.dz, 0, l.dx)).setPosition(l.x, l.y + l.h, l.z));
      dots.geometry.attributes.position.setXYZ(i, hx, l.y + l.h - 0.1, hz); dots.geometry.attributes.aLight.setXYZW(i, r * 5 * k, gr * 5 * k, b * 5 * k, 0.85);
      // the patch lies on the slope: the ground a few steps either way
      const R = l.h * 1.9, s = 5, h = (dx, dz) => { const v = this.groundAt(x0 + hx + dx, z0 + hz + dz) - this.drop; return v === v && Math.abs(v - l.y) < 2.5 ? v : l.y; };
      X.set(2 * s, h(s, 0) - h(-s, 0), 0).normalize().multiplyScalar(R); Z.set(0, h(0, s) - h(0, -s), 2 * s).normalize().multiplyScalar(R); Y.crossVectors(Z, X).normalize();
      pools.setMatrixAt(i, M.makeBasis(X, Y, Z).setPosition(hx, h(0, 0) + 0.14, hz)); pools.setColorAt(i, c.setRGB(r * 0.17 * k, gr * 0.17 * k, b * 0.17 * k));
    });
    pools.renderOrder = 2;
    for (const o of [posts, arms, pools]) { o.computeBoundingSphere(); g.add(o); }
    dots.geometry.computeBoundingSphere(); dots.frustumCulled = true; g.add(dots);
    return g;
  }

  drop_(g) { g.removeFromParent(); g.children.forEach((o) => { if (o.isInstancedMesh) o.dispose(); else o.geometry.dispose(); }); }

  /** White lights at the front of every train, red ones at the back */
  trains(t, group) {
    if (!this.trainLights) { this.trainLights = this.points(t.max * 2); group.add(this.trainLights); }
    const { position: P, aLight: L, aWay: W } = this.trainLights.geometry.attributes, q = (this.tq ||= new THREE.Quaternion()), f = (this.tf ||= new THREE.Vector3());
    let n = 0;
    for (let i = 0; i < t.n; i++) if (t.cab[i]) {
      q.fromArray(t.dir, i * 4); f.set(1, 0, 0).applyQuaternion(q);
      const first = t.cab[i] === 1;                          // the last coach looks backwards
      for (const s of [0.8, -0.8]) {
        P.setXYZ(n, t.pos[i * 3] + f.x * 10.1 - f.z * s, t.pos[i * 3 + 1] + f.y * 10.1 + 1.6, t.pos[i * 3 + 2] + f.z * 10.1 + f.x * s);
        if (first) L.setXYZW(n, 6, 5.8, 5.2, 0.6); else L.setXYZW(n, 1.6, 0.05, 0.03, 0.34);
        W.setXYZ(n++, f.x, f.y, f.z);
      }
    }
    this.trainLights.geometry.setDrawRange(0, n); P.needsUpdate = L.needsUpdate = W.needsUpdate = true;
  }

  /** Two white lights ahead, two red ones behind and the road lit in front of every car of a Traffic */
  cars({ n, pos, dir }, group, most) {
    if (!this.lights) {
      this.lights = this.points(most * 4); this.beams = new THREE.InstancedMesh(this.disc, this.pool, most); this.beams.frustumCulled = false; this.beams.renderOrder = 2;
      const c = new THREE.Color(0.2, 0.185, 0.155); for (let i = 0; i < most; i++) this.beams.setColorAt(i, c);
      group.add(this.lights, this.beams);
    }
    const { position: P, aLight: L, aWay: W } = this.lights.geometry.attributes, M = (this.M ||= new THREE.Matrix4()), q = (this.q ||= new THREE.Quaternion()), f = (this.f ||= new THREE.Vector3()), s = (this.s ||= new THREE.Vector3()), u = (this.u ||= new THREE.Vector3());
    for (let i = 0; i < n; i++) {
      q.fromArray(dir, i * 4); f.set(1, 0, 0).applyQuaternion(q); u.set(0, 1, 0).applyQuaternion(q); s.crossVectors(f, u);
      const [x, y, z] = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
      for (let k = 0; k < 4; k++) {
        const front = k < 2, a = front ? 2.12 : -2.1, b = k % 2 ? 0.62 : -0.62, j = i * 4 + k;
        P.setXYZ(j, x + f.x * a + s.x * b + u.x * 0.66, y + f.y * a + s.y * b + u.y * 0.66, z + f.z * a + s.z * b + u.z * 0.66);
        if (front) { L.setXYZW(j, 4.4, 4.2, 3.7, 0.5); W.setXYZ(j, f.x, f.y, f.z); } else { L.setXYZW(j, 1.5, 0.05, 0.03, 0.34); W.setXYZ(j, -f.x, -f.y, -f.z); }
      }
      f.multiplyScalar(8.5); s.multiplyScalar(3.6);
      this.beams.setMatrixAt(i, M.makeBasis(f, u, s).setPosition(x + f.x * 1.15, y + f.y * 1.15 + 0.12, z + f.z * 1.15));
    }
    this.lights.geometry.setDrawRange(0, n * 4); this.beams.count = n;
    P.needsUpdate = L.needsUpdate = W.needsUpdate = this.beams.instanceMatrix.needsUpdate = true;
  }

  dispose() { if (this.lights) { this.lights.removeFromParent(); this.lights.geometry.dispose(); this.beams.removeFromParent(); this.beams.dispose(); } if (this.trainLights) { this.trainLights.removeFromParent(); this.trainLights.geometry.dispose(); } this.shared.forEach((g) => g.dispose()); this.glow.dispose(); this.pool.dispose(); }
}
