// Draws the line for someone flying it: a see-through ribbon just under the path, brighter towards where it's going, and
// a name tag where each move starts. In the scene, so the camera, the lens and the static treat it like everything else.
import * as THREE from 'three';
import { makeTrack, stretch } from './linetrack.js';

const WIDE = 0.12, THICK = 0.03, SIDES = 8, TAG_NEAR = 6, TAG_FAR = 130;
const AMBER = 0xffb21a;                    // the 3D view's blue is lost against the sky, lime and pink are the rings

const VERT = `
  attribute vec3 off; attribute float along;
  uniform float uFine;
  varying float vS, vD;
  void main() {
    float d = -(viewMatrix * modelMatrix * vec4(position, 1.0)).z;
    // far away it would be thinner than a pixel and flicker: never less than about one
    vec3 o = off * max(1.0, uFine * max(d, 0.0) / length(off));
    vS = along; vD = d;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position + o, 1.0);
  }`;
const FRAG = `
  uniform vec3 uColor; uniform float uAt, uDir, uAhead, uBehind, uAlpha;
  varying float vS, vD;
  void main() {
    float on = (vS - uAt) * uDir;
    float a = smoothstep(-uBehind, -uBehind + 2.0, on) * (1.0 - smoothstep(uAhead * 0.65, uAhead, on));
    a *= smoothstep(1.2, 5.0, vD) * mix(1.0, 0.55, smoothstep(80.0, 260.0, vD));
    float run = fract(vS * uDir / 4.0), beat = 0.5 + 0.5 * smoothstep(0.0, 0.85, run) * (1.0 - smoothstep(0.94, 1.0, run));
    a *= mix(beat, 0.75, smoothstep(35.0, 80.0, vD)) * uAlpha;
    if (a < 0.004) discard;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
  }`;

function ribbon(track) {
  const n = track.pts.length, pos = [], off = [], along = [], idx = [];
  track.pts.forEach((q, i) => {
    for (let j = 0; j < SIDES; j++) {
      const a = (j / SIDES) * 2 * Math.PI, x = Math.cos(a) * WIDE, y = Math.sin(a) * THICK;
      pos.push(...q.c);
      off.push(q.right[0] * x + q.up[0] * y, q.right[1] * x + q.up[1] * y, q.right[2] * x + q.up[2] * y);
      along.push(q.s);
      if (i < n - 1) { const k = i * SIDES + j, m = i * SIDES + ((j + 1) % SIDES); idx.push(k, m, k + SIDES, m, m + SIDES, k + SIDES); }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('off', new THREE.Float32BufferAttribute(off, 3));
  g.setAttribute('along', new THREE.Float32BufferAttribute(along, 1));
  g.setIndex(idx);
  return g;
}

function tag(text, colour) {
  const c = document.createElement('canvas'), x = c.getContext('2d'), font = '700 44px system-ui, sans-serif';
  x.font = font;
  c.width = Math.ceil(x.measureText(text).width) + 92; c.height = 72;
  x.fillStyle = 'rgba(24, 22, 20, .82)';
  x.beginPath(); x.roundRect(0, 0, c.width, c.height, 36); x.fill();
  x.fillStyle = colour;
  x.beginPath(); x.arc(38, 36, 13, 0, 2 * Math.PI); x.fill();
  x.fillStyle = '#fff'; x.font = font; x.textBaseline = 'middle';
  x.fillText(text, 64, 38);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false, depthWrite: false, transparent: true, fog: false, toneMapped: false }));
  s.renderOrder = 7;
  s.center.set(0.5, -0.9);                 // hangs above its spot, clear of where you're steering
  s.userData.wide = c.width / c.height;
  return s;
}

export class LineShow {
  /** path, moves: from the 3D view's flight path. Returns with .track null when there's nothing to follow. */
  constructor(scene, path, groundAt) {
    this.group = new THREE.Group();
    this.group.visible = false;
    this.track = makeTrack(path, { groundAt });
    this.hint = null;
    this.tags = [];
    if (!this.track) return;
    const geo = ribbon(this.track), u = { uFine: { value: 0.003 }, uColor: { value: new THREE.Color(AMBER) }, uAt: { value: 0 }, uDir: { value: 1 }, uAhead: { value: 60 }, uBehind: { value: 3 } };
    this.u = u;
    const draw = (alpha, depthFunc) => {
      const m = new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { ...u, uAlpha: { value: alpha } }, transparent: true, depthWrite: false, depthFunc, toneMapped: false }));
      m.frustumCulled = false;             // its corners move in the shader
      m.renderOrder = 6;
      this.group.add(m);
    };
    draw(0.8, THREE.LessEqualDepth);
    draw(0.2, THREE.GreaterDepth);         // behind trees and walls: faint, so a corner doesn't swallow it
    for (const mv of path.moves || []) {
      const at = path.positions[mv.startIdx];
      if (!mv.name || !at) continue;
      const s = tag(mv.name, mv.colour || '#38bdf8');
      s.position.set(at.x, at.y, at.z);
      s.userData.s = mv.startS;
      this.tags.push(s);
      this.group.add(s);
    }
    scene.add(this.group);
  }

  forget() { this.hint = null; }

  /** Every frame, with the camera that's about to draw. p: where the quad is; course and next only in a run. */
  update(cam, { show, p, course = null, next = 0 }) {
    const w = this.track && stretch(this.track, { show, p, hint: this.hint, course, next });
    this.group.visible = Boolean(w);
    if (!w) return;
    this.hint = w.s;
    const { u } = this, tan = Math.tan((cam.fov * Math.PI) / 360), far = 1e6;
    u.uFine.value = tan * 0.0034;
    u.uAt.value = w.at; u.uDir.value = w.dir;
    u.uAhead.value = Math.min(far, w.ahead); u.uBehind.value = Math.min(far, w.behind);
    for (const t of this.tags) {
      const d = t.position.distanceTo(cam.position), on = t.userData.s - w.at;
      // the way back is flown backwards, and moves aren't
      const a = w.dir < 0 || on < -w.behind || on > w.ahead ? 0 : Math.min(1, Math.max(0, (d - TAG_NEAR) / 6), Math.max(0, (TAG_FAR - d) / 25));
      t.visible = a > 0.02;
      if (!t.visible) continue;
      t.material.opacity = a * 0.95;
      const h = d * tan * 0.07;
      t.scale.set(h * t.userData.wide, h, 1);
    }
  }

  dispose() {
    this.group.removeFromParent();
    this.group.traverse((o) => { o.material?.map?.dispose(); o.material?.dispose(); if (o.isMesh) o.geometry.dispose(); });
  }
}
