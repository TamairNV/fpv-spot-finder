// Photoreal & playable 3D LiDAR engine:
// - Live Esri satellite texture draped onto 2 m LiDAR terrain (+ Sat/LiDAR toggle)
// - Stylized organic trees, architectural buildings, viaduct arches, shimmering water
// - Physical sky dome + visible sun disc driven by real SunCalc azimuth/altitude
// - Banking 3D FPV quad with spinning props & glowing race gates
// - VTX Line-of-Sight signal shadow overlay + draggable/clickable take-off pad
// - Betaflight OSD Fly-It sim (USB radio acro, keyboard, touch twin-sticks) + Gate Time-Trial + WebM Clip Recorder
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import SunCalc from 'suncalc';
import { el, store, save, SANDBOXED } from './util.js';
import { svgMarkup } from './icons.js';
import { loadSatelliteTexture } from './sat3d.js';

const CLASS_COLOUR = {
  0: new THREE.Color('#6f8a5a'),
  1: new THREE.Color('#1d5e82'),
  2: new THREE.Color('#44484d'),
  3: new THREE.Color('#b8a27a'),
  4: new THREE.Color('#4f7a3f'),
  5: new THREE.Color('#8a8a86'),
};
const TREE = new THREE.Color('#3b7a36');
const TREE_TALL = new THREE.Color('#214f24');
const BUILDING = new THREE.Color('#ded9ce');
const DECK_COL = new THREE.Color('#b3a99b');
const OTHER = new THREE.Color('#9b8f80');

const DRONES = {
  freestyle5: { name: '5"', twr: 4.5, drag: 0.035, rate: 670, expo: 0.45, uptilt: 25, radius: 0.15 },
  cine5: { name: '5" CINE', twr: 3.8, drag: 0.045, rate: 480, expo: 0.4, uptilt: 20, radius: 0.15 },
  cine85: { name: '85MM', twr: 2.4, drag: 0.15, rate: 450, expo: 0.35, uptilt: 12, radius: 0.06 },
};
const G = 9.81;
const MOVE_COLOUR = { gap: '#ff3b7f', orbit: '#ffb800', dive: '#b36bff', skim: '#38bdf8', edge: '#38bdf8', wall: '#38bdf8', arch: '#fb923c' };
const DECK = 6;
const DECK_T = 2.5;
const WEAVE_OUT = 9;
const LINE_SPEED = { freestyle5: 15, cine5: 11, cine85: 6 };
const COARSE = matchMedia('(pointer: coarse)');
const AXES_KEY = 'fpvspots:gamepad-axes';
const PIXEL_CACHE_MAX = 6;
const pixelCache = new Map();

// Pooled WebGLRenderer + canvas so opening many spots never exhausts browser WebGL contexts
let sharedRenderer = null;
let sharedCanvas = null;
let activePreview = null;
let contextLost = false;

function acquireRenderer(owner) {
  if (activePreview && activePreview !== owner) {
    activePreview.dispose();
  }
  if (!sharedCanvas) {
    sharedCanvas = el('canvas', { class: 'p3d' });
    sharedCanvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      contextLost = true;
      activePreview?.onContextLost?.();
    });
    sharedCanvas.addEventListener('webglcontextrestored', () => {
      contextLost = false;
      activePreview?.onContextRestored?.();
    });
  }
  if (!sharedRenderer) {
    const dpr = window.devicePixelRatio || 1;
    sharedRenderer = new THREE.WebGLRenderer({
      canvas: sharedCanvas,
      antialias: !COARSE.matches && dpr < 2,
      powerPreference: 'default',
    });
    sharedRenderer.shadowMap.enabled = true;
    sharedRenderer.shadowMap.type = THREE.PCFShadowMap;
    sharedRenderer.shadowMap.autoUpdate = false;
    sharedRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    sharedRenderer.outputColorSpace = THREE.SRGBColorSpace;
  }
  activePreview = owner;
  sharedRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, COARSE.matches ? 1.25 : 1.5));
  return { renderer: sharedRenderer, canvas: sharedCanvas };
}

// Reusable scratch math objects to eliminate per-frame GC churn in play/fly loops
const _axisX = new THREE.Vector3(1, 0, 0);
const _tiltQ = new THREE.Quaternion();
const _eul = new THREE.Euler(0, 0, 0, 'YXZ');
const _wEul = new THREE.Euler(0, 0, 0, 'XYZ');
const _tEul = new THREE.Euler(0, 0, 0, 'YXZ');
const _dq = new THREE.Quaternion();
const _targetQ = new THREE.Quaternion();
const _up = new THREE.Vector3();
const _acc = new THREE.Vector3();
const _prevPos = new THREE.Vector3();
const _tmpV = new THREE.Vector3();
const _want = new THREE.Vector3();

function firstPad() {
  try {
    return navigator.getGamepads ? [...navigator.getGamepads()].find(Boolean) ?? null : null;
  } catch {
    return null;
  }
}

async function loadPixels(url) {
  if (pixelCache.has(url)) {
    const cached = pixelCache.get(url);
    pixelCache.delete(url);
    pixelCache.set(url, cached);
    return cached;
  }
  const p = (async () => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    await img.decode();
    const n = img.width;
    const c = document.createElement('canvas');
    c.width = n;
    c.height = img.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, n, img.height).data;
    const cls = new Uint8Array(n * n);
    const h = new Float32Array(n * n);
    const g = new Float32Array(n * n);
    for (let i = 0; i < n * n; i++) {
      cls[i] = Math.round(data[i * 4] / 40);
      h[i] = data[i * 4 + 1] * 0.25;
      g[i] = data[i * 4 + 2] * 0.5;
    }
    return { w: n, cls, h, g };
  })();
  pixelCache.set(url, p);
  p.catch(() => pixelCache.delete(url));
  if (pixelCache.size > PIXEL_CACHE_MAX) {
    pixelCache.delete(pixelCache.keys().next().value);
  }
  return p;
}

function playTone(freqs) {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    playTone._ctx ||= new Ctx();
    const ctx = playTone._ctx;
    if (ctx.state === 'suspended') ctx.resume();
    let t = ctx.currentTime;
    for (const [f0, f1, dur] of freqs) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f0, t);
      osc.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.7);
      gain.gain.setValueAtTime(0.08, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.01);
      t += dur * 0.75;
    }
  } catch { /* audio blocked */ }
}

export class Preview3D {
  constructor(host, { spot, preview, center, profile, radiusM, autoPlay = false, onClose }) {
    this.host = host;
    this.onClose = onClose;
    this.spot = spot;
    this.preview = preview;
    this.center = center;
    this.profile = profile;
    this.radiusM = radiusM;
    this.autoPlay = autoPlay;
    this.disposed = false;
    this.fly = null;
    this.rec = null;
    this.sat = null;
    this.satMode = false;
    this.vtxOn = false;
    this.movingPad = false;
    this.keys = new Set();
    this.touchSticks = { lx: 0, ly: 0, rx: 0, ry: 0 };
    this.date = new Date();
    this.build();
  }

  build() {
    this.wrap = el('div', { class: 'p3d-wrap' });
    this.canvas = el('div', { class: 'p3d' });
    this.tag = el('div', { class: 'p3d-tag' }, 'Loading 3D…');
    this.tools = el('div', { class: 'p3d-tools' },
      el('button', {
        class: 'p3d-pill p3d-open',
        html: `${svgMarkup('expand')}<span>Explore</span>`,
        onclick: () => this.toggleFull(true),
      }));
    const close = el('button', {
      class: 'p3d-close',
      html: `${svgMarkup('close')}<span>Close</span>`,
      onclick: () => this.toggleFull(false),
    });
    this.stage = el('div', { class: 'p3d-stage' }, this.canvas, this.tag, this.tools);
    if (COARSE.matches) this.stage.append(el('button', { class: 'p3d-tap', 'aria-label': 'Explore in 3D', onclick: () => this.toggleFull(true) }));
    this.wrap.append(this.stage, close);
    this.host.append(this.wrap);
    this.onEsc = (e) => {
      if (e.key !== 'Escape' || this.fly) return;
      if (this.movingPad) return this.toggleMovePad(false);
      if (this.play) this.stopLine();
      else if (this.wrap.classList.contains('full')) this.toggleFull(false);
    };
    window.addEventListener('keydown', this.onEsc);
  }

  applyMode() {
    const full = this.wrap.classList.contains('full');
    if (this.controls) {
      this.controls.enableZoom = full;
      this.controls.enabled = !this.fly && !this.play && (full || !COARSE.matches);
    }
    this.canvas.style.touchAction = full ? 'none' : 'pan-y';
  }

  async load(url) {
    const px = await loadPixels(url);
    if (this.disposed) return;
    const n = px.w, res = this.preview.res, half = (n * res) / 2;
    this.n = n;
    this.res = res;
    this.half = half;
    this.cls = px.cls;
    this.h = px.h;
    this.g = px.g;
    this.initThree();
    this.buildSky();
    this.buildTerrain();
    this.buildWater();
    this.buildObjects();
    this.buildMarkers();
    this.buildLine();
    this.buildUI();
    this.setTime(this.defaultTime());
    this.markShadowsDirty();
    this.updateTag();
    this.render();

    if (!SANDBOXED && navigator.onLine !== false) this.loadSat();
    if (this.autoPlay && this.line) {
      this.autoPlay = false;
      this.playLine(false);
    }
  }

  updateTag(extra = '') {
    if (!this.tag) return;
    const base = `${this.satMode ? 'Sat + ' : ''}${this.preview.lidar ? `EA LiDAR ${this.res}m` : 'Tree + building model'} · ${this.n * this.res}m`;
    this.tag.textContent = extra ? `${base} · ${extra}` : base;
  }

  async loadSat() {
    try {
      const sat = await loadSatelliteTexture(this.center, this.half);
      if (!sat || this.disposed) return;
      this.sat = sat;
      if (this.satBtn) this.satBtn.hidden = false;
      this.setSatMode(true);
    } catch { /* stay in LiDAR mode */ }
  }

  setSatMode(on) {
    if (!this.sat || !this.terrainMat) return;
    this.satMode = on;
    this.terrainMat.map = on ? this.sat.texture : null;
    this.terrainMat.vertexColors = !on;
    this.terrainMat.needsUpdate = true;
    if (this.crownInst && this.treeData?.length) {
      const c = new THREE.Color(), satC = new THREE.Color();
      this.treeData.forEach((td, idx) => {
        if (on) {
          const [r, g, b] = this.sat.sampleRGB(td.u, td.v);
          satC.setRGB(r, g, b);
          c.copy(td.baseCol).lerp(satC, 0.52);
        } else {
          c.copy(td.baseCol);
        }
        this.crownInst.setColorAt(idx, c);
      });
      if (this.crownInst.instanceColor) this.crownInst.instanceColor.needsUpdate = true;
    }
    this.satBtn?.classList.toggle('on', on);
    if (this.satBtn) this.satBtn.innerHTML = `${svgMarkup('sat')}<span>${on ? 'Sat 3D' : 'LiDAR'}</span>`;
    this.updateTag();
    this.render();
  }

  // ---------- scene

  markShadowsDirty() {
    if (this.renderer?.shadowMap) this.renderer.shadowMap.needsUpdate = true;
  }

  setFlyPixelRatio(flying) {
    if (!this.renderer) return;
    const dpr = window.devicePixelRatio || 1;
    this.renderer.setPixelRatio(Math.min(dpr, flying ? (COARSE.matches ? 1.0 : 1.25) : (COARSE.matches ? 1.25 : 1.5)));
    this.resize();
  }

  onContextLost() {
    if (this.fly) this.stopFly();
    if (this.play) this.stopLine();
    if (this.tag) this.tag.textContent = '3D paused (GPU reset)';
  }

  onContextRestored() {
    this.updateTag();
    this.markShadowsDirty();
    this.render();
  }

  initThree() {
    const { renderer: r, canvas } = acquireRenderer(this);
    if (this.canvas !== canvas) {
      this.canvas.replaceWith(canvas);
      this.canvas = canvas;
    }
    this.renderer = r;
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x9cc7e8, 360, 1250);
    this.camera = new THREE.PerspectiveCamera(45, 4 / 3, 0.1, 3000);
    this.camera.position.set(170, 190, 230);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.target.set(0, this.groundAt(0, 0), 0);
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 15;
    this.controls.maxDistance = 900;
    this.controls.enableDamping = true;
    this.controls.addEventListener('change', () => this.render());
    this.applyMode();
    this.sun = new THREE.DirectionalLight(0xffffff, 2.6);
    this.sun.castShadow = true;
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -230;
    sc.right = sc.top = 230;
    sc.near = 1;
    sc.far = 1400;
    const smSize = COARSE.matches ? 512 : 1024;
    this.sun.shadow.mapSize.set(smSize, smSize);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.7;
    this.scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight(0xcfe6ff, 0x4a5a3a, 0.9);
    this.scene.add(this.hemi);
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(this.wrap);
    this.resize();
  }

  buildSky() {
    this.skyUniforms = {
      uSunDir: { value: new THREE.Vector3(0.4, 0.5, -0.5).normalize() },
      uZenith: { value: new THREE.Color(0x2d6aa6) },
      uHorizon: { value: new THREE.Color(0xaed3ee) },
      uSunColor: { value: new THREE.Color(0xfff1c9) },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uSunColor;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 sky = mix(uHorizon, uZenith, pow(h, 0.55));
          float sdot = max(dot(d, normalize(uSunDir)), 0.0);
          sky += uSunColor * pow(sdot, 12.0) * 0.42;
          sky += uSunColor * smoothstep(0.9991, 0.9997, sdot) * 1.45;
          gl_FragColor = vec4(sky, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(1800, 32, 20), mat);
    this.scene.add(this.skyMesh);
  }

  resize() {
    if (this.disposed || !this.renderer || contextLost || activePreview !== this) return;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  idx(x, z) {
    const j = Math.floor((x + this.half) / this.res), i = Math.floor((z + this.half) / this.res);
    if (i < 0 || j < 0 || i >= this.n || j >= this.n) return -1;
    return i * this.n + j;
  }

  groundAt(x, z) {
    const k = this.idx(x, z);
    return k < 0 ? 0 : this.g[k];
  }

  topAt(x, z, y = Infinity) {
    const k = this.idx(x, z);
    if (k < 0) return -Infinity;
    const h = this.h[k] >= 0.75 ? this.h[k] : 0;
    return this.cls[k] === DECK && y < this.g[k] + h - DECK_T ? this.g[k] : this.g[k] + h;
  }

  buildTerrain() {
    const { n, res, half } = this;
    // Downsample visual terrain mesh by 2x (approx 81x81 = 12.8k tris) while keeping full n*n ground/collision physics
    const step = n > 100 ? 2 : 1;
    const idxs = [];
    for (let q = 0; q < n - 1; q += step) idxs.push(q);
    idxs.push(n - 1);
    const m = idxs.length;
    this.meshIdxs = idxs;

    const pos = new Float32Array(m * m * 3);
    const col = new Float32Array(m * m * 3);
    const uv = new Float32Array(m * m * 2);
    const c = new THREE.Color();
    for (let ri = 0; ri < m; ri++) {
      const i = idxs[ri];
      for (let rj = 0; rj < m; rj++) {
        const j = idxs[rj];
        const k = i * n + j;
        const vk = ri * m + rj;
        pos[vk * 3] = (j + 0.5) * res - half;
        pos[vk * 3 + 1] = this.g[k];
        pos[vk * 3 + 2] = (i + 0.5) * res - half;
        uv[vk * 2] = j / Math.max(1, n - 1);
        uv[vk * 2 + 1] = 1 - i / Math.max(1, n - 1);
        c.copy(CLASS_COLOUR[this.cls[k]] || CLASS_COLOUR[0]);
        c.offsetHSL(0, 0, ((k * 2654435761) % 1000) / 1000 * 0.04 - 0.02);
        col[vk * 3] = c.r;
        col[vk * 3 + 1] = c.g;
        col[vk * 3 + 2] = c.b;
      }
    }
    const index = [];
    for (let ri = 0; ri < m - 1; ri++) {
      for (let rj = 0; rj < m - 1; rj++) {
        const a = ri * m + rj, b = a + 1, d = a + m, e = d + 1;
        index.push(a, d, b, b, d, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(index);
    geo.computeVertexNormals();
    this.terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0 });
    this.terrainMesh = new THREE.Mesh(geo, this.terrainMat);
    this.terrainMesh.receiveShadow = true;
    this.scene.add(this.terrainMesh);

    const base = new THREE.Mesh(new THREE.BoxGeometry(n * res, 4, n * res), new THREE.MeshStandardMaterial({ color: 0x1d2328, roughness: 0.95 }));
    let gmin = Infinity;
    for (const v of this.g) gmin = Math.min(gmin, v);
    base.position.y = gmin - 2.05;
    this.scene.add(base);
  }

  buildWater() {
    const { n, res, half } = this;
    const step = n > 100 ? 2 : 1;
    const pad = res * 0.04;
    const pos = [], idx = [];
    let v = 0;
    for (let i = 0; i < n; i += step) {
      const z0 = i * res - half - pad;
      const z1 = Math.min(n, i + step) * res - half + pad;
      let j = 0;
      while (j < n) {
        const k = i * n + j;
        if (this.cls[k] !== 1) {
          j += step;
          continue;
        }
        const j0 = j;
        const y0 = this.g[k] + 0.14;
        let j1 = j;
        while (j1 + step < n) {
          const nk = i * n + (j1 + step);
          if (this.cls[nk] !== 1 || Math.abs((this.g[nk] + 0.14) - y0) > 0.35) break;
          j1 += step;
        }
        const x0 = j0 * res - half - pad;
        const x1 = Math.min(n, j1 + step) * res - half + pad;
        pos.push(x0, y0, z0, x1, y0, z0, x0, y0, z1, x1, y0, z1);
        idx.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
        v += 4;
        j = j1 + step;
      }
    }
    if (!v) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: 0x185c82, roughness: 0.14, metalness: 0.42, transparent: true, opacity: 0.86,
    });
    const water = new THREE.Mesh(geo, mat);
    water.receiveShadow = true;
    this.scene.add(water);
  }

  buildObjects() {
    const { n, res, half } = this;
    const rawBoxCells = [];
    const peakTrees = [];
    const strideTrees = [];
    const MAX_TREES = COARSE.matches ? 450 : 750;

    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const k = i * n + j;
        const h = this.h[k], cls = this.cls[k];
        if (h < 0.75 || cls === 1 || cls === 2) continue;
        if (cls === 4) {
          if (h < 1.6) continue;
          // Local 3x3 peak check preserves lone trees and prominent canopy tops
          let isPeak = true;
          for (let di = -1; di <= 1 && isPeak; di++) {
            for (let dj = -1; dj <= 1; dj++) {
              if (!di && !dj) continue;
              const ni = i + di, nj = j + dj;
              if (ni >= 0 && ni < n && nj >= 0 && nj < n) {
                const nk = ni * n + nj;
                if (this.cls[nk] === 4 && (this.h[nk] > h || (this.h[nk] === h && nk < k))) isPeak = false;
              }
            }
          }
          if (isPeak) peakTrees.push(k);
          else if ((i % 2 === 0) && (j % 2 === 0)) strideTrees.push(k);
        } else {
          rawBoxCells.push(k);
        }
      }
    }

    let boxCells = rawBoxCells;
    if (rawBoxCells.length > 2800) {
      boxCells = rawBoxCells.filter((k) => {
        const cls = this.cls[k];
        if (cls === DECK) return true;
        const i = Math.floor(k / n), j = k % n;
        if ((i % 2 === 0) && (j % 2 === 0)) return true;
        const h = this.h[k];
        const neighbors = [i > 0 ? k - n : -1, i + 1 < n ? k + n : -1, j > 0 ? k - 1 : -1, j + 1 < n ? k + 1 : -1];
        for (const nk of neighbors) {
          if (nk < 0 || this.cls[nk] !== cls || Math.abs(this.h[nk] - h) > 1.5) return true;
        }
        return false;
      });
    }

    // Architectural buildings, viaduct decks & miscellaneous structures
    if (boxCells.length) {
      const geo = new THREE.BoxGeometry(1, 1, 1);
      geo.translate(0, 0.5, 0);
      const mat = new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.06 });
      const inst = new THREE.InstancedMesh(geo, mat, boxCells.length);
      const m = new THREE.Matrix4(), c = new THREE.Color();
      boxCells.forEach((k, idx) => {
        const i = Math.floor(k / n), j = k % n, h = this.h[k];
        const slab = this.cls[k] === DECK ? Math.min(h, DECK_T) : h;
        m.makeScale(res, slab, res);
        m.setPosition((j + 0.5) * res - half, this.g[k] + h - slab, (i + 0.5) * res - half);
        inst.setMatrixAt(idx, m);
        if (this.cls[k] === 5) c.copy(BUILDING).offsetHSL(0, 0, Math.min(h, 30) / 320);
        else if (this.cls[k] === DECK) c.copy(DECK_COL);
        else c.copy(OTHER);
        inst.setColorAt(idx, c);
      });
      inst.castShadow = boxCells.length <= 2500;
      inst.receiveShadow = true;
      this.scene.add(inst);
    }

    // Stylized multi-tiered organic trees (peaks first, then stride fill up to MAX_TREES)
    let treeCells = peakTrees.slice(0, MAX_TREES);
    if (treeCells.length < MAX_TREES && strideTrees.length) {
      const need = MAX_TREES - treeCells.length;
      const step = Math.max(1, Math.floor(strideTrees.length / need));
      for (let q = 0; q < strideTrees.length && treeCells.length < MAX_TREES; q += step) treeCells.push(strideTrees[q]);
    }

    if (treeCells.length) {
      const trunkGeo = new THREE.CylinderGeometry(0.16, 0.34, 1, 5);
      trunkGeo.translate(0, 0.5, 0);
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4b382a, roughness: 0.95 });
      const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treeCells.length);

      const crownGeo = new THREE.IcosahedronGeometry(1, 0);
      const pAttr = crownGeo.attributes.position;
      for (let vi = 0; vi < pAttr.count; vi++) {
        const vx = pAttr.getX(vi), vy = pAttr.getY(vi), vz = pAttr.getZ(vi);
        const lump = 1 + 0.14 * Math.sin(vi * 2.1) * Math.cos(vi * 1.3);
        pAttr.setXYZ(vi, vx * lump, vy * (vy > 0 ? 1.05 : 0.82), vz * lump);
      }
      crownGeo.computeVertexNormals();
      const crownMat = new THREE.MeshStandardMaterial({ roughness: 0.86, metalness: 0.0, flatShading: true });
      const crowns = new THREE.InstancedMesh(crownGeo, crownMat, treeCells.length);

      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3();
      const eul = new THREE.Euler();
      this.treeData = [];
      treeCells.forEach((k, idx) => {
        const i = Math.floor(k / n), j = k % n, h = this.h[k];
        const x = (j + 0.5) * res - half, z = (i + 0.5) * res - half, g = this.g[k];
        const trunkH = Math.max(1.2, h * 0.45);
        m.makeScale(1, trunkH, 1);
        m.setPosition(x, g, z);
        trunks.setMatrixAt(idx, m);

        const rad = Math.max(1.8, Math.min(5.2, 1.3 + h * 0.22));
        const crownH = Math.max(1.8, h * 0.58);
        eul.set(0, ((k * 1.618) % 6.28), 0);
        q.setFromEuler(eul);
        sc.set(rad, crownH * 0.55, rad);
        pos.set(x, g + h - crownH * 0.45, z);
        m.compose(pos, q, sc);
        crowns.setMatrixAt(idx, m);

        const baseCol = TREE.clone().lerp(TREE_TALL, Math.min(h / 25, 1)).offsetHSL(0, 0, ((k * 40503) % 100) / 100 * 0.06 - 0.03);
        crowns.setColorAt(idx, baseCol);
        this.treeData.push({ u: j / Math.max(1, n - 1), v: 1 - i / Math.max(1, n - 1), baseCol });
      });
      trunks.castShadow = trunks.receiveShadow = false;
      crowns.castShadow = crowns.receiveShadow = true;
      this.scene.add(trunks, crowns);
      this.crownInst = crowns;
    }
  }

  gapAxis(x, z, width) {
    let best = 0, bestScore = -1;
    for (let a = 0; a < 180; a += 15) {
      const t = (a * Math.PI) / 180, dx = Math.cos(t), dz = Math.sin(t);
      let score = 0;
      for (const s of [-1, 1]) {
        for (let d = width / 2; d <= width / 2 + 4; d += 1) {
          const k = this.idx(x + s * dx * d, z + s * dz * d);
          if (k >= 0 && this.h[k] >= 4) { score++; break; }
        }
      }
      if (score > bestScore) { bestScore = score; best = t; }
    }
    return best;
  }

  buildMarkers() {
    const grp = (this.markers = new THREE.Group());
    this.gates = [];
    this.gateRingGeo = new THREE.TorusGeometry(1, 0.06, 6, 24);
    this.gateHaloGeo = new THREE.TorusGeometry(1, 0.12, 6, 24);
    this.gateMats = {
      core: new THREE.MeshBasicMaterial({ color: 0xff3b7f, transparent: true, opacity: 0.95 }),
      halo: new THREE.MeshBasicMaterial({ color: 0xff3b7f, transparent: true, opacity: 0.25 }),
      coreHit: new THREE.MeshBasicMaterial({ color: 0xc6ff33, transparent: true, opacity: 0.95 }),
      haloHit: new THREE.MeshBasicMaterial({ color: 0xc6ff33, transparent: true, opacity: 0.25 }),
    };
    for (const g of this.spot.gaps_list || []) {
      const [, , width, flank, dx, dy] = g;
      const x = dx, z = -dy;
      if (Math.abs(x) > this.half || Math.abs(z) > this.half) continue;
      const r = Math.max(width / 2, 1);
      const y = this.groundAt(x, z) + Math.min(Math.max(r + 0.6, 1.6), Math.max(flank - r, 1.6));
      const ring = new THREE.Mesh(this.gateRingGeo, this.gateMats.core);
      const halo = new THREE.Mesh(this.gateHaloGeo, this.gateMats.halo);
      ring.scale.setScalar(r);
      halo.scale.setScalar(r + 0.22);
      const axis = this.gapAxis(x, z, width);
      ring.position.set(x, y, z);
      halo.position.set(x, y, z);
      ring.rotation.y = halo.rotation.y = -axis + Math.PI / 2;
      grp.add(ring, halo);
      const normal = new THREE.Vector3(0, 0, 1).applyEuler(ring.rotation);
      this.gates.push({ ring, halo, centre: ring.position.clone(), normal, r, hit: false });
    }
    const yellow = new THREE.LineBasicMaterial({ color: 0xffb800 });
    const unitPts = [];
    for (let a = 0; a <= 36; a++) unitPts.push(new THREE.Vector3(Math.cos((a / 36) * 2 * Math.PI), 0, Math.sin((a / 36) * 2 * Math.PI)));
    this.loneLoopGeo = new THREE.BufferGeometry().setFromPoints(unitPts);
    for (const t of this.spot.lone_list || []) {
      const [, , h, dx, dy] = t;
      const x = dx, z = -dy;
      if (Math.abs(x) > this.half || Math.abs(z) > this.half) continue;
      const rad = Math.max(5, h * 0.45);
      const loop = new THREE.Line(this.loneLoopGeo, yellow);
      loop.scale.setScalar(rad);
      loop.position.set(x, this.groundAt(x, z) + h * 0.5, z);
      grp.add(loop);
    }

    const to = this.spot.takeoff;
    const tx = to ? to.dx : 0, tz = to ? -to.dy : 0;
    this.padMesh = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 1.8, 0.14, 32), new THREE.MeshBasicMaterial({ color: 0xc6ff33 }));
    this.poleMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 12, 6), new THREE.MeshBasicMaterial({ color: 0xc6ff33 }));
    grp.add(this.padMesh, this.poleMesh);
    this.placeTakeoffPad(tx, tz);

    if (this.radiusM) {
      const pts = [];
      for (let a = 0; a <= 96; a++) {
        const t = (a / 96) * 2 * Math.PI, x = Math.cos(t) * this.radiusM, z = Math.sin(t) * this.radiusM;
        pts.push(new THREE.Vector3(x, this.groundAt(x, z) + 0.6, z));
      }
      grp.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 4, gapSize: 3 })));
      grp.children.at(-1).computeLineDistances();
    }

    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 44px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', 32, 34);
    const north = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    north.scale.set(16, 16, 1);
    north.position.set(0, this.groundAt(0, -this.half + 4) + 12, -this.half - 10);
    grp.add(north);
    this.scene.add(grp);
  }

  placeTakeoffPad(x, z) {
    const g = this.groundAt(x, z);
    this.padMesh.position.set(x, g + 0.08, z);
    this.poleMesh.position.set(x, g + 6, z);
    this.takeoff = new THREE.Vector3(x, g + 0.3, z);
  }

  // ---------- VTX Line-of-Sight signal shadow overlay

  toggleVTX() {
    this.vtxOn = !this.vtxOn;
    this.vtxBtn?.classList.toggle('on', this.vtxOn);
    if (!this.vtxOn) {
      if (this.vtxMesh) this.vtxMesh.visible = false;
      this.updateTag();
      this.render();
      return;
    }
    this.computeVTX();
  }

  computeVTX() {
    const { n, res, half } = this;
    const idxs = this.meshIdxs || (() => {
      const out = [];
      for (let q = 0; q < n; q++) out.push(q);
      return out;
    })();
    const m = idxs.length;
    if (!this.vtxMesh) {
      const pos = new Float32Array(m * m * 3);
      const uv = new Float32Array(m * m * 2);
      for (let ri = 0; ri < m; ri++) {
        const i = idxs[ri];
        for (let rj = 0; rj < m; rj++) {
          const j = idxs[rj];
          const k = i * n + j;
          const vk = ri * m + rj;
          pos[vk * 3] = (j + 0.5) * res - half;
          pos[vk * 3 + 1] = this.g[k] + 0.35;
          pos[vk * 3 + 2] = (i + 0.5) * res - half;
          uv[vk * 2] = rj / Math.max(1, m - 1);
          uv[vk * 2 + 1] = 1 - ri / Math.max(1, m - 1);
        }
      }
      const index = [];
      for (let ri = 0; ri < m - 1; ri++) {
        for (let rj = 0; rj < m - 1; rj++) {
          const a = ri * m + rj, b = a + 1, d = a + m, e = d + 1;
          index.push(a, d, b, b, d, e);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geo.setIndex(index);
      this.vtxCanvas = document.createElement('canvas');
      this.vtxCanvas.width = this.vtxCanvas.height = m;
      this.vtxTex = new THREE.CanvasTexture(this.vtxCanvas);
      this.vtxTex.minFilter = THREE.LinearFilter;
      this.vtxMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        map: this.vtxTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
      }));
      this.scene.add(this.vtxMesh);
    }

    const ctx = this.vtxCanvas.getContext('2d');
    const img = (this._vtxImg ||= ctx.createImageData(m, m));
    const sx = this.takeoff.x, sz = this.takeoff.z;
    const sy = this.groundAt(sx, sz) + 1.8; // pilot goggle/antenna height
    let clearCount = 0;

    for (let ri = 0; ri < m; ri++) {
      const i = idxs[ri];
      for (let rj = 0; rj < m; rj++) {
        const j = idxs[rj];
        const k = i * n + j;
        const tx = (j + 0.5) * res - half, tz = (i + 0.5) * res - half;
        const ty = this.g[k] + 4.0; // low-cruise flying altitude above ground
        const dist = Math.hypot(tx - sx, tz - sz);
        let minClear = 10;
        if (dist > res * 1.5) {
          const steps = Math.min(60, Math.ceil(dist / res));
          for (let s = 1; s < steps; s++) {
            const u = s / steps;
            const mx = sx + (tx - sx) * u, mz = sz + (tz - sz) * u;
            const mk = this.idx(mx, mz);
            if (mk < 0) continue;
            const rayY = sy + (ty - sy) * u;
            const obsY = this.g[mk] + (this.h[mk] >= 0.75 ? this.h[mk] : 0);
            const cl = rayY - obsY;
            if (cl < minClear) {
              minClear = cl;
              if (minClear < -1.0) break;
            }
          }
        }
        const p = (ri * m + rj) * 4;
        if (minClear >= 1.5) {
          clearCount++;
          img.data[p] = 74; img.data[p + 1] = 222; img.data[p + 2] = 128; img.data[p + 3] = 78;
        } else if (minClear >= -0.8) {
          img.data[p] = 255; img.data[p + 1] = 184; img.data[p + 2] = 0; img.data[p + 3] = 105;
        } else {
          img.data[p] = 255; img.data[p + 1] = 59; img.data[p + 2] = 92; img.data[p + 3] = 135;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    this.vtxTex.needsUpdate = true;
    this.vtxMesh.visible = true;
    const pct = Math.round((clearCount / (m * m)) * 100);
    this.updateTag(`VTX LOS · ${pct}% clear from pad`);
    this.render();
  }

  toggleMovePad(want) {
    this.movingPad = want ?? !this.movingPad;
    this.moveBtn?.classList.toggle('on', this.movingPad);
    this.canvas.style.cursor = this.movingPad ? 'crosshair' : '';
    if (this.movingPad) {
      if (!this.wrap.classList.contains('full')) this.toggleFull(true);
      this.updateTag('Tap ground to move take-off pad');
      if (!this.onPadClick) {
        this.onPadClick = (e) => {
          if (!this.movingPad || !this.terrainMesh) return;
          const rect = this.canvas.getBoundingClientRect();
          const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
          const rc = new THREE.Raycaster();
          rc.setFromCamera(ndc, this.camera);
          const hit = rc.intersectObject(this.terrainMesh)[0];
          if (!hit) return;
          this.placeTakeoffPad(hit.point.x, hit.point.z);
          if (!this.vtxOn) this.toggleVTX();
          else this.computeVTX();
          this.toggleMovePad(false);
        };
        this.canvas.addEventListener('click', this.onPadClick);
      }
    } else {
      this.updateTag(this.vtxOn ? undefined : '');
    }
  }

  // ---------- the suggested line + banking 3D FPV quad

  buildQuadMesh() {
    const g = new THREE.Group();
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x161b22, roughness: 0.4, metalness: 0.5 });
    const armGeo = new THREE.BoxGeometry(0.14, 0.05, 1.55);
    const a1 = new THREE.Mesh(armGeo, frameMat);
    a1.rotation.y = Math.PI / 4;
    const a2 = new THREE.Mesh(armGeo, frameMat);
    a2.rotation.y = -Math.PI / 4;
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.16, 0.72), frameMat);
    body.position.y = 0.06;
    const cam = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.2, 0.2), new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3 }));
    cam.position.set(0, 0.16, 0.22);
    const rearLed = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.06, 0.06), new THREE.MeshBasicMaterial({ color: 0xc6ff33 }));
    rearLed.position.set(0, 0.06, -0.37);
    const frontLed = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.05, 0.05), new THREE.MeshBasicMaterial({ color: 0xff3b7f }));
    frontLed.position.set(0, 0.04, 0.37);
    g.add(a1, a2, body, cam, rearLed, frontLed);

    this.props = [];
    const propGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.02, 10);
    const propMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.48 });
    for (const [px, pz] of [[-0.55, 0.55], [0.55, 0.55], [-0.55, -0.55], [0.55, -0.55]]) {
      const p = new THREE.Mesh(propGeo, propMat);
      p.position.set(px, 0.07, pz);
      g.add(p);
      this.props.push(p);
    }
    g.scale.setScalar(1.35);
    return g;
  }

  buildLine() {
    this.lineSprites = [];
    if (!this.spot.line?.moves?.length && this.spot.shot) return this.buildShot(this.spot.shot);
    const moves = (this.spot.line?.moves || []).filter((m) => Math.abs(m[3]) <= this.half && Math.abs(m[4]) <= this.half);
    if (!moves.length) return;
    const pts = [this.takeoff.clone().add(new THREE.Vector3(0, 2, 0))];
    let weave = 0;
    moves.forEach(([kind, , , dx, dy, bend], i) => {
      if (bend) {
        const bx = bend[2], bz = -bend[3];
        pts.push(new THREE.Vector3(bx, this.groundAt(bx, bz) + 2.5, bz));
      }
      const x = dx, z = -dy, prev = pts.at(-1);
      const into = new THREE.Vector3(x - prev.x, 0, z - prev.z).normalize();
      const ground = this.groundAt(x, z);
      let mark;
      if (kind === 'orbit') {
        const tree = this.nearest(this.spot.lone_list, x, z, 3, 4, 8);
        const h = tree ? tree[2] : 10, rad = Math.max(6, h * 0.45), y = ground + Math.max(3, h * 0.5);
        const a0 = Math.atan2(-into.z, -into.x);
        for (let k = 0; k <= 12; k++) {
          const a = a0 - (k / 12) * 2 * Math.PI;
          pts.push(new THREE.Vector3(x + Math.cos(a) * rad, y, z + Math.sin(a) * rad));
        }
        mark = new THREE.Vector3(x, y + h * 0.5 + 3, z);
      } else if (kind === 'dive') {
        const top = this.topAt(x, z);
        pts.push(new THREE.Vector3(x, top + 10, z));
        const fx = x + into.x * 18, fz = z + into.z * 18;
        pts.push(new THREE.Vector3(fx, this.groundAt(fx, fz) + 3, fz));
        mark = new THREE.Vector3(x, top + 14, z);
      } else if (kind === 'arch') {
        const k = this.idx(x, z), deck = k >= 0 ? this.h[k] : 12;
        const y = ground + Math.max(3, (deck - DECK_T) * 0.4);
        if (moves[i - 1]?.[0] === 'arch') {
          const side = (weave++ % 2 ? 1 : -1) * WEAVE_OUT, mx = (prev.x + x) / 2 - into.z * side, mz = (prev.z + z) / 2 + into.x * side;
          pts.push(new THREE.Vector3(mx, Math.max(y, this.groundAt(mx, mz) + 3), mz));
        }
        pts.push(new THREE.Vector3(x, y, z));
        mark = new THREE.Vector3(x, ground + deck + 4, z);
      } else if (kind === 'gap') {
        const gate = this.gates.reduce((b, g) => {
          const d = Math.hypot(g.centre.x - x, g.centre.z - z);
          return d < (b?.d ?? 6) ? { g, d } : b;
        }, null);
        const p = gate ? gate.g.centre.clone() : new THREE.Vector3(x, ground + 2.5, z);
        pts.push(p);
        mark = p.clone().add(new THREE.Vector3(0, (gate?.g.r ?? 2) + 3, 0));
      } else {
        pts.push(new THREE.Vector3(x, ground + 2, z));
        mark = new THREE.Vector3(x, ground + 6, z);
      }
      const sp = this.numberSprite(i + 1, MOVE_COLOUR[kind] || '#ffffff', mark);
      this.lineSprites.push(sp);
      this.markers.add(sp);
    });
    this.drawLine(pts);
  }

  drawLine(pts) {
    this.line = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    this.tube = new THREE.Mesh(new THREE.TubeGeometry(this.line, Math.max(80, pts.length * 12), 0.36, 6, false),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.88 }));
    this.markers.add(this.tube);
  }

  buildShot(s) {
    const pts = [], gm = this.preview.ground_min;
    const level = s.alt != null && gm != null ? s.alt - gm : null;
    if (s.kind === 'orbit') {
      const [cx, cy] = s.c, ground = this.groundAt(cx, -cy), n = Math.max(8, Math.round(s.deg / 5));
      for (let k = 0; k <= n; k++) {
        const b = ((s.from + (s.deg * k) / n) * Math.PI) / 180;
        pts.push(new THREE.Vector3(cx + Math.sin(b) * s.r, level ?? ground + s.h, -(cy + Math.cos(b) * s.r)));
      }
      const [tx, ty] = s.top || s.c;
      const target = new THREE.Vector3(tx, this.groundAt(tx, -ty) + Math.max(2, s.subject_h * 0.7), -ty);
      this.shotLook = () => target;
    } else if (s.path?.length > 1) {
      const inside = s.path.map((q, i) => i).filter((i) => Math.abs(s.path[i][0]) <= this.half && Math.abs(s.path[i][1]) <= this.half);
      if (inside.length < 2) return;
      const way = inside.map((i) => [s.path[i][0], -s.path[i][1]]);
      const low = Math.min(...way.map(([x, z]) => this.groundAt(x, z)));
      way.forEach(([x, z]) => pts.push(new THREE.Vector3(x, level ?? low + s.h, z)));
      const look = inside.map((i) => [s.look[i][0], -s.look[i][1]]);
      const drop = s.along === 'top' ? s.h * 0.5 : 0.15 * s.off;
      this.shotLook = (p) => {
        let k = 0;
        way.forEach(([x, z], i) => { if (Math.hypot(x - p.x, z - p.z) < Math.hypot(way[k][0] - p.x, way[k][1] - p.z)) k = i; });
        return new THREE.Vector3(look[k][0], p.y - drop, look[k][1]);
      };
    } else {
      const [ax, ay] = s.a, [bx, by] = s.b;
      const along = (k) => [ax + (bx - ax) * k, -(ay + (by - ay) * k)];
      let low = Infinity;
      for (let k = 0; k <= 20; k++) low = Math.min(low, this.groundAt(...along(k / 20)));
      for (let k = 0; k <= 10; k++) {
        const [x, z] = along(k / 10);
        pts.push(new THREE.Vector3(x, level ?? low + s.h, z));
      }
      const r = (s.side * Math.PI) / 180, back = new THREE.Vector3(-Math.sin(r), -0.15, Math.cos(r)).multiplyScalar(s.off);
      this.shotLook = (p) => p.clone().add(back);
    }
    this.drawLine(pts);
  }

  nearest(list, x, z, ix, iy, maxD) {
    let best = null, bd = maxD;
    for (const row of list || []) {
      const d = Math.hypot(row[ix] - x, -row[iy] - z);
      if (d < bd) [best, bd] = [row, d];
    }
    return best;
  }

  numberSprite(n, colour, pos) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(32, 32, 28, 0, 2 * Math.PI);
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#111';
    ctx.stroke();
    ctx.fillStyle = '#111';
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(n), 32, 34);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    sp.scale.set(7, 7, 1);
    sp.position.copy(pos);
    sp.renderOrder = 2;
    return sp;
  }

  playLine(recordClip = false) {
    if (!this.line || this.fly) return;
    if (this.play) return this.stopLine();
    if (this.movingPad) this.toggleMovePad(false);
    if (!this.wrap.classList.contains('full')) this.toggleFull(true);
    const len = this.line.getLength(), speed = LINE_SPEED[this.profile] || 12;
    this.play = { t0: performance.now(), dur: (len / speed) * 1000, len };
    this.controls.enabled = false;
    this.camera.fov = 72;
    this.camera.near = 0.05;
    this.camera.updateProjectionMatrix();
    this.lineSprites.forEach((sp) => { sp.visible = false; });
    this.quad ||= this.buildQuadMesh();
    if (!this.shotLook) this.scene.add(this.quad);
    else this.tube.visible = false;
    this.playBtn?.classList.add('on');
    if (this.playBtn) this.playBtn.innerHTML = `${svgMarkup('stop')}<span>Stop</span>`;

    let recState = null;
    if (recordClip && typeof MediaRecorder !== 'undefined' && this.canvas.captureStream) {
      recState = this.startClipRecorder();
    }

    const at = (m, out) => this.line.getPointAt(Math.min(1, Math.max(0, m / len)), out);
    const cam = new THREE.Vector3();
    let first = true;
    const t1 = new THREE.Vector3(), t2 = new THREE.Vector3();
    const _p = new THREE.Vector3(), _ahead = new THREE.Vector3(), _ahead2 = new THREE.Vector3(), _behind = new THREE.Vector3();
    this.setFlyPixelRatio(true);
    const loop = () => {
      if (!this.play || this.disposed || contextLost || activePreview !== this) return;
      const u = Math.min(1, (performance.now() - this.play.t0) / this.play.dur), m = u * len;
      const p = at(m, _p), ahead = at(m + 4, _ahead), ahead2 = at(m + 9, _ahead2);
      if (this.shotLook) {
        this.camera.position.copy(p);
        this.camera.lookAt(this.shotLook(p));
      } else {
        t1.subVectors(ahead, p).normalize();
        t2.subVectors(ahead2, ahead).normalize();
        const turn = t1.x * t2.z - t1.z * t2.x;
        const bank = Math.max(-0.85, Math.min(0.85, -turn * 6.5));
        this.quad.position.copy(p);
        this.quad.lookAt(ahead);
        this.quad.rotateZ(bank);
        for (const pr of this.props || []) pr.rotation.y += 0.65;

        _want.copy(at(m - 8.5, _behind));
        _want.y += 3.2;
        _want.y = Math.max(_want.y, this.topAt(_want.x, _want.z, _want.y) + 1.5);
        if (first) cam.copy(_want);
        else cam.lerp(_want, 0.22);
        first = false;
        this.camera.position.copy(cam);
        this.camera.lookAt(ahead);
      }
      this.renderer.render(this.scene, this.camera);
      if (recState) this.drawClipFrame(recState);
      if (u >= 1) return this.stopLine();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  startClipRecorder() {
    try {
      const comp = document.createElement('canvas');
      comp.width = Math.min(1280, this.canvas.width || 960);
      comp.height = Math.round(comp.width * (this.canvas.height / Math.max(1, this.canvas.width)));
      const ctx = comp.getContext('2d');
      const stream = comp.captureStream(30);
      const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 3_500_000 }) : new MediaRecorder(stream);
      const chunks = [];
      recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
      recorder.onstop = () => {
        if (this.disposed || !chunks.length) return;
        const blob = new Blob(chunks, { type: mime || 'video/webm' });
        const slug = (this.spot.title || 'fpv-line').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'spot';
        const url = URL.createObjectURL(blob);
        const a = el('a', { href: url, download: `${slug}-line.webm` });
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      };
      recorder.start(250);
      this.clipBtn?.classList.add('recording');
      if (this.clipBtn) this.clipBtn.innerHTML = `${svgMarkup('stop')}<span>Recording…</span>`;
      this.rec = { comp, ctx, recorder };
      return this.rec;
    } catch {
      return null;
    }
  }

  drawClipFrame(r) {
    const { comp, ctx } = r;
    ctx.drawImage(this.canvas, 0, 0, comp.width, comp.height);
    const pad = 16;
    ctx.save();
    ctx.font = '700 16px "Space Grotesk", system-ui, sans-serif';
    const label = `${this.spot.title || 'FPV Spot'} · 1m LiDAR · FPV Spot Finder`;
    const w = ctx.measureText(label).width + 26;
    ctx.fillStyle = 'rgba(9, 12, 16, 0.72)';
    ctx.beginPath();
    ctx.roundRect(pad, comp.height - 44 - pad, w, 34, 8);
    ctx.fill();
    ctx.fillStyle = '#c6ff33';
    ctx.beginPath();
    ctx.arc(pad + 14, comp.height - 27 - pad, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f0f4f8';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, pad + 26, comp.height - 27 - pad);
    ctx.restore();
  }

  stopClipRecorder() {
    if (!this.rec) return;
    try {
      if (this.rec.recorder.state !== 'inactive') this.rec.recorder.stop();
    } catch { /* ignore */ }
    this.rec = null;
    this.clipBtn?.classList.remove('recording');
    if (this.clipBtn) this.clipBtn.innerHTML = `${svgMarkup('record')}<span>Clip</span>`;
  }

  stopLine() {
    if (!this.play) return;
    this.play = null;
    cancelAnimationFrame(this.raf);
    this.stopClipRecorder();
    this.lineSprites.forEach((sp) => { sp.visible = true; });
    if (this.quad) this.scene.remove(this.quad);
    if (this.tube) this.tube.visible = true;
    this.playBtn?.classList.remove('on');
    if (this.playBtn) this.playBtn.innerHTML = `${svgMarkup('play')}<span>${this.playLabel}</span>`;
    this.camera.fov = 45;
    this.camera.near = 0.1;
    this.camera.updateProjectionMatrix();
    this.camera.position.set(170, 190, 230);
    this.applyMode();
    this.controls.target.set(0, this.groundAt(0, 0), 0);
    this.camera.lookAt(this.controls.target);
    this.setFlyPixelRatio(false);
  }

  // ---------- sun & physical sky dome

  defaultTime() {
    const t = SunCalc.getTimes(this.date, this.center[1], this.center[0]);
    const now = new Date();
    return now > t.sunrise && now < t.sunset ? now : t.goldenHour;
  }

  setTime(d) {
    this.time = d;
    const [lon, lat] = this.center;
    const p = SunCalc.getPosition(d, lat, lon);
    const azN = p.azimuth + Math.PI;
    const alt = Math.max(p.altitude, 0.02);
    const dir = new THREE.Vector3(Math.sin(azN) * Math.cos(alt), Math.sin(alt), -Math.cos(azN) * Math.cos(alt));
    this.sun.position.copy(dir.clone().multiplyScalar(500));
    const warm = Math.max(0, 1 - p.altitude / 0.35);
    const night = p.altitude < 0;
    this.sun.color.setHSL(0.09, 0.4 + 0.5 * warm, 0.5 + 0.4 * (1 - warm) * 0.5 + 0.1);
    this.sun.intensity = night ? 0.18 : 1.3 + 1.6 * Math.min(1, p.altitude / 0.5);

    const zenith = new THREE.Color(night ? 0x0a111a : 0x2a66a3).lerp(new THREE.Color(0x3a4a6e), night ? 0 : warm * 0.6);
    const horizon = new THREE.Color(night ? 0x162230 : 0xaad0eb).lerp(new THREE.Color(0xf6a96b), night ? 0 : warm * 0.85);
    if (this.skyUniforms) {
      this.skyUniforms.uSunDir.value.copy(dir);
      this.skyUniforms.uZenith.value.copy(zenith);
      this.skyUniforms.uHorizon.value.copy(horizon);
      this.skyUniforms.uSunColor.value.copy(this.sun.color);
    }
    this.scene.fog.color.copy(horizon);
    this.hemi.intensity = night ? 0.25 : 0.72 + 0.4 * (1 - warm);
    if (this.timeLabel) {
      this.timeLabel.textContent = `${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · ${Math.round((p.altitude * 180) / Math.PI)}°`;
      const t0 = this.dayStart.getTime();
      this.slider.value = String(Math.round((d.getTime() - t0) / 60000));
    }
    this.markShadowsDirty();
    this.render();
  }

  buildUI() {
    const [lon, lat] = this.center;
    const t = SunCalc.getTimes(this.date, lat, lon);
    this.dayStart = new Date(t.sunrise.getTime() - 45 * 60000);
    const span = Math.round((t.sunset - this.dayStart) / 60000 + 45);
    this.slider = el('input', { type: 'range', class: 'p3d-sun-slider', min: 0, max: span, step: 5, 'aria-label': 'Time of day' });
    this.slider.addEventListener('input', () => this.setTime(new Date(this.dayStart.getTime() + Number(this.slider.value) * 60000)));
    this.timeLabel = el('span', { class: 'p3d-time' });
    const jump = (label, d) => el('button', { onclick: () => this.setTime(d) }, label);
    const mid = (a, b) => new Date((a.getTime() + b.getTime()) / 2);
    const sunIco = el('span', { class: 'p3d-sun-ico', html: svgMarkup('sun'), 'aria-hidden': 'true' });
    const rowSun = el('div', { class: 'p3d-row' }, sunIco, this.slider, this.timeLabel);

    this.satBtn = el('button', {
      class: 'p3d-pill',
      hidden: true,
      title: 'Switch between Satellite 3D and LiDAR 3D',
      html: `${svgMarkup('sat')}<span>Sat 3D</span>`,
      onclick: () => this.setSatMode(!this.satMode),
    });
    this.vtxBtn = el('button', {
      class: 'p3d-pill',
      title: 'Show VTX Line-of-Sight signal shadow from take-off pad',
      html: `${svgMarkup('vtx')}<span>VTX</span>`,
      onclick: () => this.toggleVTX(),
    });
    this.moveBtn = el('button', {
      class: 'p3d-pill',
      title: 'Click terrain to reposition take-off pad & recalculate VTX',
      html: `${svgMarkup('move')}<span>Pad</span>`,
      onclick: () => this.toggleMovePad(),
    });
    this.tools.prepend(this.moveBtn);
    this.tools.prepend(this.vtxBtn);
    this.tools.prepend(this.satBtn);

    this.flyBtn = el('button', {
      class: 'p3d-pill hero-fly',
      html: `${svgMarkup('fly')}<span>Fly it</span>`,
      onclick: () => (this.fly ? this.stopFly() : this.startFly()),
    });
    this.tools.prepend(this.flyBtn);

    if (this.line) {
      this.playLabel = this.shotLook ? 'Watch shot' : 'Watch line';
      this.playBtn = el('button', {
        class: 'p3d-pill hero-play',
        html: `${svgMarkup('play')}<span>${this.playLabel}</span>`,
        onclick: () => this.playLine(false),
      });
      this.tools.prepend(this.playBtn);

      if (!SANDBOXED && typeof MediaRecorder !== 'undefined' && this.canvas.captureStream) {
        this.clipBtn = el('button', {
          class: 'p3d-pill hero-clip',
          title: 'Record a WebM video clip of this line',
          html: `${svgMarkup('record')}<span>Clip</span>`,
          onclick: () => (this.rec ? this.stopLine() : this.playLine(true)),
        });
        this.tools.prepend(this.clipBtn);
      }
    }

    const rowJump = el('div', { class: 'p3d-row p3d-chips' },
      jump('Golden AM', mid(t.sunrise, t.goldenHourEnd)), jump('Midday', t.solarNoon),
      jump('Golden PM', mid(t.goldenHour, t.sunset)), jump('Now', new Date()));
    const keys = [
      this.spot.gaps_list?.length ? el('span', {}, el('b', { style: 'color:#ff3b7f' }, '◯'), ' gaps') : null,
      this.spot.lone_list?.length ? el('span', {}, el('b', { style: 'color:#ffb800' }, '◯'), ' lone trees') : null,
      this.spot.takeoff ? el('span', {}, el('b', { style: 'color:#c6ff33' }, '●'), ' take-off') : null,
      this.line ? el('span', {}, el('b', { style: 'color:#38bdf8' }, '━'), this.shotLook ? ' shot' : ' line') : null,
      this.radiusM ? el('span', {}, '- - spot') : null,
    ].filter(Boolean);
    const legend = keys.length ? el('div', { class: 'p3d-legend' }, keys) : null;
    this.ui = el('div', { class: 'p3d-ui' }, rowSun, rowJump, legend);
    this.wrap.append(this.ui);
  }

  toggleFull(want) {
    const on = want ?? !this.wrap.classList.contains('full');
    if (on === this.wrap.classList.contains('full')) return;
    if (on) {
      this.home = { parent: this.wrap.parentNode, next: this.wrap.nextSibling };
      document.body.append(this.wrap);
    } else if (this.home?.parent?.isConnected) {
      this.home.parent.insertBefore(this.wrap, this.home.next);
    }
    this.wrap.classList.toggle('full', on);
    document.body.classList.toggle('p3d-full', on);
    if (!on && this.fly) this.stopFly();
    if (!on && this.play) this.stopLine();
    if (!on && this.movingPad) this.toggleMovePad(false);
    this.applyMode();
    this.resize();
    if (!on) this.onClose?.();
  }

  render() {
    if (this.disposed || !this.renderer || contextLost || activePreview !== this) return;
    if (this.fly || this.play) return;
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => {
      if (this.disposed || !this.renderer || contextLost || activePreview !== this) return;
      this.controls.update();
      this.renderer.render(this.scene, this.camera);
    });
  }

  // ---------- fly mode + Betaflight OSD + Gate Time Trial + Touch Twin-Sticks

  pbKey() {
    return `fpvspots:pb:${this.spot.id || this.spot.title || 'spot'}`;
  }

  startFly() {
    this.stopLine();
    if (this.movingPad) this.toggleMovePad(false);
    const spec = DRONES[this.profile] || DRONES.freestyle5;
    this.controls.enabled = false;
    this.wrap?.classList.add('flying');
    this.flyBtn?.classList.add('on');
    if (this.flyBtn) this.flyBtn.innerHTML = `${svgMarkup('stop')}<span>Exit sim</span>`;
    if (!this.wrap.classList.contains('full')) this.toggleFull(true);
    this.camera.fov = 85;
    this.camera.near = 0.05;
    this.camera.updateProjectionMatrix();
    this.setFlyPixelRatio(true);
    this.axes = store(AXES_KEY, { roll: 0, pitch: 1, thr: 2, yaw: 3, inv: [false, true, false, false] });
    this.fly = {
      spec, acro: !!firstPad(), pos: new THREE.Vector3(), vel: new THREE.Vector3(),
      q: new THREE.Quaternion(), heading: 0, crashes: 0, gatesHit: 0, last: performance.now(), armed: false,
      gateFlashUntil: 0, trialStart: null, trialFinish: null, trialBanner: '',
      pb: store(this.pbKey(), null), lastOsd: 0, prevMode: '', prevState: '', prevGates: '', prevBot: '', prevWarn: '', prevHintMode: '',
    };
    this.resetDrone();
    this.buildOSD();
    if (COARSE.matches) this.buildTouchSticks();
    this.onKey = (e) => {
      if (e.type === 'keydown') {
        this.keys.add(e.code);
        if (e.code === 'KeyR') this.resetDrone();
        if (e.code === 'KeyM') this.fly.acro = !this.fly.acro;
        if (e.code === 'Escape') this.stopFly();
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      } else this.keys.delete(e.code);
    };
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('keyup', this.onKey);
    const loop = () => {
      if (!this.fly || this.disposed || contextLost || activePreview !== this) return;
      this.stepFly();
      this.renderer.render(this.scene, this.camera);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  buildOSD() {
    this.osd = el('div', { class: 'osd-layer' });
    this.osdModeEl = el('span', { class: 'osd-tag' });
    this.osdStateEl = el('span', { class: 'osd-state warn' });
    this.osdTopL = el('div', { class: 'osd-tl' }, this.osdModeEl, this.osdStateEl);
    this.osdTopR = el('div', { class: 'osd-tr' });
    this.osdHorizon = el('div', { class: 'osd-horizon' });
    this.osdCenter = el('div', { class: 'osd-center' },
      this.osdHorizon,
      el('div', { class: 'osd-cross' }));
    this.osdWarn = el('div', { class: 'osd-warn', hidden: true });
    this.osdSpdVal = el('b', {}, '0');
    this.osdAglVal = el('b', {}, '0');
    this.osdBotL = el('div', { class: 'osd-bl' },
      el('span', {}, 'SPD ', this.osdSpdVal, ' KM/H'),
      el('span', {}, 'AGL ', this.osdAglVal, ' M'));
    this.osdDotL = el('i', { class: 'osd-sdot' });
    this.osdDotR = el('i', { class: 'osd-sdot' });
    this.osdHint = el('div', { class: 'osd-hint' });
    this.osdBotR = el('div', { class: 'osd-br' },
      el('div', { class: 'osd-sticks' },
        el('div', { class: 'osd-sbox' }, this.osdDotL),
        el('div', { class: 'osd-sbox' }, this.osdDotR)),
      this.osdHint);
    this.osd.append(this.osdTopL, this.osdTopR, this.osdCenter, this.osdWarn, this.osdBotL, this.osdBotR);
    this.wrap.append(this.osd);
  }

  buildTouchSticks() {
    this.touchSticks = { lx: 0, ly: 0, rx: 0, ry: 0 };
    const makePad = (side, onMove) => {
      const knob = el('div', { class: 'ts-knob' });
      const pad = el('div', { class: `ts-pad ts-${side}` }, el('div', { class: 'ts-ring' }, knob));
      let activeId = null;
      const update = (e) => {
        const r = pad.getBoundingClientRect();
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2, maxR = r.width * 0.38;
        let dx = (e.clientX - cx) / maxR, dy = (e.clientY - cy) / maxR;
        const len = Math.hypot(dx, dy);
        if (len > 1) { dx /= len; dy /= len; }
        knob.style.transform = `translate(${dx * maxR}px, ${dy * maxR}px)`;
        onMove(dx, dy);
      };
      pad.addEventListener('pointerdown', (e) => {
        if (activeId != null) return;
        e.preventDefault();
        activeId = e.pointerId;
        try { pad.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        update(e);
      });
      pad.addEventListener('pointermove', (e) => { if (e.pointerId === activeId) update(e); });
      const end = (e) => {
        if (e.pointerId !== activeId) return;
        activeId = null;
        knob.style.transform = '';
        onMove(0, 0);
      };
      pad.addEventListener('pointerup', end);
      pad.addEventListener('pointercancel', end);
      return pad;
    };
    const left = makePad('left', (x, y) => { this.touchSticks.lx = x; this.touchSticks.ly = y; });
    const right = makePad('right', (x, y) => { this.touchSticks.rx = x; this.touchSticks.ry = y; });
    const resetBtn = el('button', { class: 'ts-reset', onclick: () => this.resetDrone() }, 'Reset');
    this.touchLayer = el('div', { class: 'ts-layer' }, left, right, resetBtn);
    this.wrap.append(this.touchLayer);
  }

  stopFly() {
    if (!this.fly) return;
    this.fly = null;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('keyup', this.onKey);
    this.osd?.remove();
    this.touchLayer?.remove();
    this.wrap?.classList.remove('flying');
    this.flyBtn?.classList.remove('on');
    if (this.flyBtn) this.flyBtn.innerHTML = `${svgMarkup('fly')}<span>Fly it</span>`;
    this.camera.fov = 45;
    this.camera.near = 0.1;
    this.camera.updateProjectionMatrix();
    this.camera.position.set(170, 190, 230);
    this.applyMode();
    this.controls.target.set(0, this.groundAt(0, 0), 0);
    this.camera.lookAt(this.controls.target);
    this.gates.forEach((g) => {
      g.hit = false;
      if (this.gateMats) {
        g.ring.material = this.gateMats.core;
        if (g.halo) g.halo.material = this.gateMats.halo;
      }
    });
    this.setFlyPixelRatio(false);
  }

  resetDrone() {
    const f = this.fly;
    f.pos.copy(this.takeoff).add(new THREE.Vector3(0, 0.5, 0));
    f.vel.set(0, 0, 0);
    f.heading = Math.atan2(-(0 - f.pos.x), -(0 - f.pos.z));
    if (!isFinite(f.heading)) f.heading = 0;
    f.q.setFromEuler(new THREE.Euler(0, f.heading, 0, 'YXZ'));
    f.armed = COARSE.matches ? true : false;
    f.crashMsg = '';
    f.trialStart = null;
    f.trialFinish = null;
    f.trialBanner = '';
    f.gatesHit = 0;
    this.gates.forEach((g) => {
      g.hit = false;
      if (this.gateMats) {
        g.ring.material = this.gateMats.core;
        if (g.halo) g.halo.material = this.gateMats.halo;
      }
    });
  }

  readSticks() {
    const k = (c) => (this.keys.has(c) ? 1 : 0);
    let roll = k('KeyD') - k('KeyA') + this.touchSticks.rx;
    let pitch = k('KeyW') - k('KeyS') - this.touchSticks.ry;
    let yaw = k('ArrowRight') - k('ArrowLeft') + this.touchSticks.lx;
    roll = Math.max(-1, Math.min(1, roll));
    pitch = Math.max(-1, Math.min(1, pitch));
    yaw = Math.max(-1, Math.min(1, yaw));
    let thr = null, pad = false;
    const gp = firstPad();
    if (gp && gp.axes.length >= 4) {
      const a = this.axes;
      const ax = (i, inv) => (gp.axes[i] ?? 0) * (inv ? -1 : 1);
      roll = ax(a.roll, a.inv[0]);
      pitch = ax(a.pitch, a.inv[1]);
      thr = (ax(a.thr, a.inv[2]) + 1) / 2;
      yaw = ax(a.yaw, a.inv[3]);
      pad = true;
    }
    const climb = thr == null ? 5 * k('ArrowUp') - 4 * k('ArrowDown') + 3 * k('Space') - 6 * this.touchSticks.ly : null;
    return { roll, pitch, yaw, thr: thr == null ? null : Math.max(0, Math.min(1, thr)), climb, pad };
  }

  stepFly() {
    const f = this.fly, s = f.spec;
    const now = performance.now();
    let left = Math.min((now - f.last) / 1000, 0.1);
    f.last = now;
    const st = this.readSticks();
    if (!f.armed && (st.thr == null || st.thr < 0.08)) f.armed = true;
    while (left > 1e-4) {
      const h = Math.min(left, 1 / 120);
      this.physics(st, h);
      left -= h;
    }
    if (f.crashMsg && !f.armed && st.pad && st.thr < 0.05) this.resetDrone();
    this.camera.position.copy(f.pos);
    _tiltQ.setFromAxisAngle(_axisX, (s.uptilt * Math.PI) / 180 * (f.acro && st.pad ? 1 : 0.3));
    this.camera.quaternion.copy(f.q).multiply(_tiltQ);

    // Horizon & stick dots stay at full 60 fps via GPU transforms
    _eul.setFromQuaternion(f.q, 'YXZ');
    const rollDeg = -(_eul.z * 180) / Math.PI;
    const pitchPx = Math.max(-44, Math.min(44, ((_eul.x * 180) / Math.PI) * 0.9));
    this.osdHorizon.style.transform = `translate3d(0, ${pitchPx.toFixed(1)}px, 0) rotate(${rollDeg.toFixed(1)}deg)`;
    const ly = st.thr != null ? (0.5 - st.thr) * 2 : -Math.max(-1, Math.min(1, (st.climb || 0) / 6));
    this.osdDotL.style.transform = `translate3d(${(st.yaw * 10).toFixed(1)}px, ${(ly * 10).toFixed(1)}px, 0)`;
    this.osdDotR.style.transform = `translate3d(${(st.roll * 10).toFixed(1)}px, ${(-st.pitch * 10).toFixed(1)}px, 0)`;

    const pulse = now < f.gateFlashUntil;
    this.osdTopR.classList.toggle('osd-pulse', pulse);

    // Text telemetry updates throttled to 10 Hz with dirty checks (no 60 Hz innerHTML parsing)
    if (now - f.lastOsd < 100 && !pulse) return;
    f.lastOsd = now;

    const modeTxt = `${s.name} ${f.acro && st.pad ? 'ACRO' : 'ANGLE'}`;
    if (modeTxt !== f.prevMode) {
      f.prevMode = modeTxt;
      this.osdModeEl.textContent = modeTxt;
    }
    const stateCls = f.crashMsg ? 'bad' : f.armed ? 'ok' : 'warn';
    const stateTxt = f.crashMsg ? 'CRASHED' : f.armed ? 'ARMED' : 'DISARMED';
    const stateKey = `${stateCls}:${stateTxt}`;
    if (stateKey !== f.prevState) {
      f.prevState = stateKey;
      this.osdStateEl.className = `osd-state ${stateCls}`;
      this.osdStateEl.textContent = stateTxt;
    }

    const elapsed = f.trialStart ? ((f.trialFinish || now) - f.trialStart) / 1000 : 0;
    const timeBit = f.trialStart ? ` · ${elapsed.toFixed(1)}s` : '';
    const pbBit = f.pb != null ? ` · PB ${f.pb.toFixed(1)}s` : '';
    const gatesStr = `GATES ${f.gatesHit}/${this.gates.length}${timeBit}${pbBit} · CRASHES ${f.crashes}`;
    if (gatesStr !== f.prevGates) {
      f.prevGates = gatesStr;
      this.osdTopR.textContent = gatesStr;
    }

    const banner = f.crashMsg || f.trialBanner || '';
    const warnKey = `${banner}|${!f.crashMsg && !!f.trialBanner}`;
    if (warnKey !== f.prevWarn) {
      f.prevWarn = warnKey;
      this.osdWarn.hidden = !banner;
      this.osdWarn.classList.toggle('win', !f.crashMsg && !!f.trialBanner);
      if (banner) this.osdWarn.textContent = banner;
    }

    const kmh = String(Math.round(f.vel.length() * 3.6));
    const agl = String(Math.round(Math.max(0, f.pos.y - this.groundAt(f.pos.x, f.pos.z))));
    const botKey = `${kmh}|${agl}`;
    if (botKey !== f.prevBot) {
      f.prevBot = botKey;
      this.osdSpdVal.textContent = kmh;
      this.osdAglVal.textContent = agl;
    }

    const hintMode = st.pad ? 'pad' : COARSE.matches ? 'touch' : 'kbd';
    if (hintMode !== f.prevHintMode) {
      f.prevHintMode = hintMode;
      if (hintMode === 'pad') {
        const link = el('a', { href: '#', onclick: (e) => { e.preventDefault(); this.mapSticks(); } }, 'Remap sticks');
        this.osdHint.replaceChildren('USB Radio · M mode · R reset · Esc exit · ', link);
      } else if (hintMode === 'touch') {
        this.osdHint.textContent = 'Twin sticks: left climb/yaw · right pitch/roll';
      } else {
        this.osdHint.textContent = 'WASD pitch/roll · ←→ yaw · ↑↓ climb · R reset · Esc exit (or plug USB radio)';
      }
    }
  }

  physics(st, dt) {
    const f = this.fly, s = f.spec;
    const rate = (x) => (s.rate * Math.PI / 180) * (x * (1 - s.expo) + x * x * x * s.expo);
    if (f.acro && st.pad) {
      _wEul.set(-rate(st.pitch) * dt, -rate(st.yaw) * dt, -rate(st.roll) * dt, 'XYZ');
      _dq.setFromEuler(_wEul);
      f.q.multiply(_dq).normalize();
    } else {
      f.heading -= rate(st.yaw) * 0.6 * dt;
      _tEul.set(-st.pitch * 0.75, f.heading, -st.roll * 0.75, 'YXZ');
      _targetQ.setFromEuler(_tEul);
      f.q.slerp(_targetQ, 1 - Math.exp(-dt * 9));
    }
    _up.set(0, 1, 0).applyQuaternion(f.q);
    let thr = st.thr;
    if (thr == null) {
      const tiltCos = Math.max(_up.y, 0.35);
      thr = (G + 2.5 * (st.climb - f.vel.y)) / tiltCos / (s.twr * G);
      thr = Math.max(0, Math.min(1, thr));
    }
    const thrust = f.armed ? thr * s.twr * G : 0;
    _acc.copy(_up).multiplyScalar(thrust);
    _acc.y -= G;
    _acc.addScaledVector(f.vel, -s.drag * f.vel.length());
    f.vel.addScaledVector(_acc, dt);
    _prevPos.copy(f.pos);
    f.pos.addScaledVector(f.vel, dt);
    for (const g of this.gates) {
      if (g.hit) continue;
      _tmpV.copy(f.pos).sub(g.centre);
      const side = Math.sign(_tmpV.dot(g.normal));
      _tmpV.copy(_prevPos).sub(g.centre);
      const was = Math.sign(_tmpV.dot(g.normal));
      if (side && was && side !== was) {
        _tmpV.copy(f.pos).sub(g.centre);
        _tmpV.addScaledVector(g.normal, -_tmpV.dot(g.normal));
        if (_tmpV.length() < g.r) {
          g.hit = true;
          const now = performance.now();
          if (!f.trialStart) f.trialStart = now;
          f.gatesHit++;
          f.gateFlashUntil = now + 450;
          g.ring.material = this.gateMats.coreHit;
          if (g.halo) g.halo.material = this.gateMats.haloHit;
          if (f.gatesHit === this.gates.length) {
            f.trialFinish = now;
            const sec = (now - f.trialStart) / 1000;
            const isPb = f.pb == null || sec < f.pb;
            if (isPb) {
              f.pb = sec;
              save(this.pbKey(), sec);
            }
            f.trialBanner = `COURSE CLEAR · ${sec.toFixed(1)}s${isPb ? ' (NEW PB!)' : ''}`;
            playTone([[660, 880, 0.12], [880, 1100, 0.12], [1100, 1320, 0.22]]);
          } else {
            playTone([[660, 990, 0.14]]);
          }
        }
      }
    }
    const top = this.topAt(f.pos.x, f.pos.z, f.pos.y + s.radius);
    if (f.pos.y < top + s.radius) {
      const hard = f.vel.length() > 3 || top - this.groundAt(f.pos.x, f.pos.z) > 0.5;
      if (hard && f.armed && thr > 0.02) {
        f.crashes++;
        f.crashMsg = COARSE.matches ? 'CRASHED — TAP RESET' : 'CRASHED — PRESS R (OR THROTTLE DOWN)';
        f.vel.set(0, 0, 0);
        f.armed = false;
      }
      f.pos.y = top + s.radius;
      if (f.vel.y < 0) f.vel.y = 0;
      f.vel.multiplyScalar(0.8);
    }
    if (Math.abs(f.pos.x) > this.half || Math.abs(f.pos.z) > this.half) {
      this.resetDrone();
      f.crashMsg = 'OUT OF BOUNDS — RESET';
    }
  }

  async mapSticks() {
    const steps = [['roll', 'Move ROLL (aileron) left and right'], ['pitch', 'Move PITCH (elevator) up and down'],
      ['thr', 'Move THROTTLE all the way up and down'], ['yaw', 'Move YAW (rudder) left and right']];
    const map = { inv: [false, false, false, false] };
    const box = el('div', { class: 'p3d-help', style: 'top:auto;bottom:120px;right:8px' });
    this.wrap.append(box);
    for (const [name, text] of steps) {
      box.textContent = `${text}…`;
      const lo = [], hi = [], firstUp = [];
      const t0 = performance.now();
      await new Promise((resolve) => {
        const tick = () => {
          const gp = firstPad();
          if (gp) gp.axes.forEach((v, i) => {
            lo[i] = Math.min(lo[i] ?? v, v);
            hi[i] = Math.max(hi[i] ?? v, v);
            if (firstUp[i] == null && Math.abs(v) > 0.6) firstUp[i] = v;
          });
          if (performance.now() - t0 > 3000) resolve();
          else requestAnimationFrame(tick);
        };
        tick();
      });
      let best = 0;
      hi.forEach((h, i) => { if (h - lo[i] > hi[best] - lo[best]) best = i; });
      map[name] = best;
    }
    map.inv = [false, true, false, false];
    save(AXES_KEY, map);
    this.axes = map;
    box.textContent = `Saved: roll ${map.roll}, pitch ${map.pitch}, throttle ${map.thr}, yaw ${map.yaw}`;
    setTimeout(() => box.remove(), 2500);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopFly();
    this.stopLine();
    if (this.onPadClick) this.canvas?.removeEventListener('click', this.onPadClick);
    this.sat?.texture.dispose();
    this.vtxTex?.dispose();
    if (this.vtxCanvas) {
      this.vtxCanvas.width = 0;
      this.vtxCanvas.height = 0;
      this.vtxCanvas = null;
      this._vtxImg = null;
    }
    this.sun?.shadow?.map?.dispose();
    window.removeEventListener('keydown', this.onEsc);
    document.body.classList.remove('p3d-full');
    cancelAnimationFrame(this.raf);
    this.resizeObs?.disconnect();
    this.controls?.dispose();

    const geos = new Set();
    const mats = new Set();
    const collect = (root) => root?.traverse((o) => {
      if (o.geometry) geos.add(o.geometry);
      if (o.material) {
        for (const m of [].concat(o.material)) mats.add(m);
      }
    });
    collect(this.scene);
    collect(this.quad);
    if (this.gateRingGeo) geos.add(this.gateRingGeo);
    if (this.gateHaloGeo) geos.add(this.gateHaloGeo);
    if (this.loneLoopGeo) geos.add(this.loneLoopGeo);
    if (this.gateMats) {
      Object.values(this.gateMats).forEach((m) => mats.add(m));
    }
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => { m.map?.dispose(); m.dispose(); });

    if (activePreview === this) {
      sharedRenderer?.renderLists?.dispose();
      sharedRenderer?.clear();
      sharedCanvas?.remove();
      activePreview = null;
    }
    this.renderer = null;
    this.cls = this.h = this.g = this.treeData = this.gates = this.quad = null;
    this.wrap.remove();
  }
}
