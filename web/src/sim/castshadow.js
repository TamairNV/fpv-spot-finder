// Shadows of the two small things you look at from close by: the quad and the pilot. The scene's shadow map covers a quarter of
// a mile at 11 cm a dot and is only drawn now and then, so it has neither. These are laid over the ground along the sun's rays:
// crisp when the thing is near the ground, softer the higher it is, gone when something else stands in the sun.
import * as THREE from 'three';

const GRID = 6, SUN = 0.0045;          // the sun is half a degree wide, 0.0093: half of that, so you can still judge your height by it

// Where a point's shadow falls. dir: unit vector towards the sun. Two looks at the ground are plenty for a slope
export function fall(x, y, z, dir, groundAt, out = {}) {
  const up = Math.max(0.12, dir.y);
  let t = Math.max(0, (y - groundAt(x, z)) / up);
  for (let i = 0; i < 2; i++) t = Math.max(0, (y - groundAt(x - dir.x * t, z - dir.z * t)) / up);
  out.x = x - dir.x * t; out.z = z - dir.z * t; out.y = groundAt(out.x, out.z); out.t = t;
  return out;
}

// 1 in the sun, 0 behind a wall or a hill, in between under leaves. A walk of 70 m towards the sun
export function inSun(world, x, y, z, dir) {
  let light = 1;
  for (let d = 0.6, was = 0.05; d < 70; was = d, d += 1.5) {
    const a = x + dir.x * d, b = y + dir.y * d, c = z + dir.z * d;
    if (world.groundAt(a, c) > b + 0.3) return 0;
    if (world.sweep(x + dir.x * was, y + dir.y * was, z + dir.z * was, a, b, c)) return 0;
    light -= world.foliage(a, b, c) * 0.5;
    if (light <= 0) return 0;
  }
  return light;
}

function material(map) {
  const m = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, forceSinglePass: true,          // a quad on its back turns its shadow over too
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6,
    uniforms: { map: { value: map }, soft: { value: 0 }, dark: { value: 0 } },
    vertexShader: 'varying vec2 u; void main() { u = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D map; uniform float soft, dark; varying vec2 u;
      void main() {
        float far = log2(max(max(length(dFdx(u)), length(dFdy(u))) * 256.0, 1.0));          // the card's own choice, softened only as far as it isn't already
        float a = texture2D(map, u, max(0.0, soft - far)).a * dark; if (a < 0.004) discard; gl_FragColor = vec4(0.012, 0.022, 0.035, a); }`,
  });
  return m;
}

function canvas(n) { const c = document.createElement('canvas'); c.width = c.height = n; return [c, c.getContext('2d')]; }
function texture(c) { const t = new THREE.CanvasTexture(c); t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.anisotropy = 4; return t; }
function grid() { const g = new THREE.PlaneGeometry(1, 1, GRID, GRID); g.attributes.position.setUsage(THREE.DynamicDrawUsage); return g; }

// Seen from above: arms, body, motors, props
function quadPicture(spec, half, turning) {
  const n = 256, [c, g] = canvas(n), k = n / 2 / half, [ax, az] = spec.arm;
  g.translate(n / 2, n / 2); g.scale(k, k); g.strokeStyle = g.fillStyle = '#000'; g.lineCap = 'round';
  g.lineWidth = spec.duct ? 0.006 : 0.014;
  for (const s of [-1, 1]) { g.beginPath(); g.moveTo(-ax * s, -az); g.lineTo(ax * s, az); g.stroke(); }
  const w = spec.duct ? ax * 0.55 : 0.038, l = ax * (spec.duct ? 1.9 : 2.05);
  g.beginPath(); g.rect(-w / 2, -l / 2, w, l); g.fill();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    g.beginPath(); g.arc(sx * ax, sz * az, spec.propR * 0.21, 0, 7); g.fill();
    if (spec.duct) { g.lineWidth = spec.duct * 0.09; g.beginPath(); g.arc(sx * ax, sz * az, spec.duct * 0.97, 0, 7); g.stroke(); }
    if (turning) { g.globalAlpha = 0.45; g.beginPath(); g.arc(sx * ax, sz * az, spec.propR, 0, 7); g.fill(); g.globalAlpha = 1; } else {
      g.lineWidth = spec.propR * 0.24; for (let i = 0; i < 3; i++) { const a = i * 2.094 + sx + sz * 0.4; g.beginPath(); g.moveTo(sx * ax, sz * az); g.lineTo(sx * ax + Math.cos(a) * spec.propR * 0.88, sz * az + Math.sin(a) * spec.propR * 0.88); g.stroke(); }
    }
  }
  return texture(c);
}

export class QuadShadow {
  constructor(spec, scene) {
    this.half = (Math.max(...spec.arm) + (spec.duct || spec.propR)) * 1.5;
    this.still = quadPicture(spec, this.half, false);
    this.turning = quadPicture(spec, this.half, true);
    this.mesh = new THREE.Mesh(grid(), material(this.still));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 1;
    this.light = 1; this.want = 1; this.n = 0; this.v = new THREE.Vector3(); this.o = {};
    scene.add(this.mesh);
  }

  // group: the quad as placed; turning: are its props a blur
  update(group, dir, groundAt, world, turning) {
    const { mesh, v, o, half } = this, m = mesh.material.uniforms, c = group.position;
    fall(c.x, c.y, c.z, dir, groundAt, o);
    const far = o.t;
    // whether the sun gets here is a walk through the world: a few times a second will do
    if (this.n++ % 8 === 0) this.want = dir.y > 0.05 && far < 60 ? inSun(world, c.x, c.y + 0.1, c.z, dir) : 0;
    this.light += (this.want - this.light) * 0.2;
    m.dark.value = 0.62 * this.light * Math.min(1, (dir.y - 0.05) / 0.12) * Math.max(0, 1 - far / 60);
    mesh.visible = m.dark.value > 0.01;
    if (!mesh.visible) return;
    m.map.value = turning ? this.turning : this.still;
    m.soft.value = Math.min(5, Math.log2(1 + (far * SUN) / (half / 128)));
    const p = mesh.geometry.attributes.position;
    for (let i = 0, k = 0; i <= GRID; i++) for (let j = 0; j <= GRID; j++, k++) {
      v.set((j / GRID * 2 - 1) * half, 0, (i / GRID * 2 - 1) * half).applyQuaternion(group.quaternion).add(c);
      fall(v.x, Math.max(v.y, groundAt(v.x, v.z)), v.z, dir, groundAt, o);
      p.setXYZ(k, o.x, o.y + 0.012, o.z);
    }
    p.needsUpdate = true;
  }

  dispose() { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.still.dispose(); this.turning.dispose(); }
}

// Something that stands still: its true outline as the sun sees it, drawn once (and again if the sun moves)
export class StandingShadow {
  constructor(scene) {
    [this.c, this.g] = canvas(256);
    this.mesh = new THREE.Mesh(grid(), material(texture(this.c)));
    this.mesh.renderOrder = 1; this.mesh.visible = false;
    this.dir = new THREE.Vector3();
    scene.add(this.mesh);
  }

  // geometry: the thing; matrix: where it stands
  cast(geometry, matrix, dir, groundAt, world) {
    if (this.dir.distanceTo(dir) < 0.002) return;
    this.dir.copy(dir);
    const at = new THREE.Vector3().setFromMatrixPosition(matrix), light = dir.y > 0.05 ? inSun(world, at.x, at.y + 1, at.z, dir) : 0;
    this.mesh.visible = light > 0.02;
    if (!this.mesh.visible) return;
    const p = geometry.attributes.position, idx = geometry.index.array, xz = new Float32Array(p.count * 2), v = new THREE.Vector3(), up = Math.max(0.12, dir.y);
    let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(matrix);
      const t = (v.y - at.y) / up, x = v.x - dir.x * t, z = v.z - dir.z * t;
      xz[i * 2] = x; xz[i * 2 + 1] = z; if (x < x0) x0 = x; if (x > x1) x1 = x; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    const size = Math.max(x1 - x0, z1 - z0) * 1.12, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, k = 256 / size, g = this.g;
    g.clearRect(0, 0, 256, 256);
    g.beginPath();
    for (let i = 0; i < idx.length; i += 3) {
      let [a, b, c] = [idx[i] * 2, idx[i + 1] * 2, idx[i + 2] * 2];
      // all the same way round, or overlapping triangles would cut holes in each other
      if ((xz[b] - xz[a]) * (xz[c + 1] - xz[a + 1]) - (xz[b + 1] - xz[a + 1]) * (xz[c] - xz[a]) < 0) [b, c] = [c, b];
      [a, b, c].forEach((q, j) => g[j ? 'lineTo' : 'moveTo']((xz[q] - cx) * k + 128, (xz[q + 1] - cz) * k + 128));
      g.closePath();
    }
    g.fill();
    const u = this.mesh.material.uniforms;
    u.map.value.needsUpdate = true; u.soft.value = 1.2; u.dark.value = 0.62 * light * Math.min(1, (dir.y - 0.05) / 0.12);
    const q = this.mesh.geometry.attributes.position;
    for (let i = 0, n = 0; i <= GRID; i++) for (let j = 0; j <= GRID; j++, n++) { const x = cx + (j / GRID - 0.5) * size, z = cz + (i / GRID - 0.5) * size; q.setXYZ(n, x, groundAt(x, z) + 0.012, z); }
    q.needsUpdate = true;
    this.mesh.geometry.computeBoundingSphere();
  }

  dispose() { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mesh.material.uniforms.map.value.dispose(); this.mesh.material.dispose(); }
}
