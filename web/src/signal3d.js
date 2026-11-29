// Signal planner inside the 3D preview: a pilot you can stand anywhere, facing a way you choose, with
// goggle antennas and VTX power; the ground is painted green (fly freely), amber (watch out) or red
// (video likely lost) from the link estimate in signal.js. A see-through wedge shows a patch's 90° beam.
import * as THREE from 'three';
import { el, store, save } from './util.js';
import { ANTENNAS, SYSTEMS, POWERS_MW, DEFAULTS, linkMargin, hasPatch } from './signal.js';

const KEY = 'fpvspots:signal';
const PILOT_H = 1.7;
const TREE = 4;
const MAX_STEPS = 60;
const HANDLE_D = 14;
// green / amber / red, RGBA for the ground overlay
const ZONE_RGBA = [[74, 222, 128, 105], [255, 184, 0, 135], [255, 59, 92, 150]];
export const ZONE_HEX = [0x4ade80, 0xffb800, 0xff3b5c];

export class SignalPlanner {
  constructor(p) {
    this.p = p;
    this.on = false;
    this.settings = { ...DEFAULTS, ...store(KEY, {}) };
    if (!ANTENNAS[this.settings.antenna]) this.settings.antenna = DEFAULTS.antenna;
    if (!SYSTEMS[this.settings.system]) this.settings.system = DEFAULTS.system;
    if (!POWERS_MW.includes(Number(this.settings.powerMw))) this.settings.powerMw = DEFAULTS.powerMw;
    this.settings.altM = Math.min(30, Math.max(2, Number(this.settings.altM) || DEFAULTS.altM));
    const t = p.takeoff;
    this.pilot = { x: t ? t.x : 0, z: t ? t.z : 0, heading: 0 };
    this.placing = false;
    this.drag = null;
    this.pending = false;
    this.ray = new THREE.Raycaster();
  }

  // ---------- public

  toggle(want) {
    this.on = want ?? !this.on;
    this.p.signalBtn?.classList.toggle('on', this.on);
    if (this.on) {
      this.ensureScene();
      this.panel.hidden = false;
      this.group.visible = true;
      this.compute();
    } else {
      if (this.group) this.group.visible = false;
      if (this.panel) this.panel.hidden = true;
      this.setPlacing(false);
      this.p.updateTag();
      this.p.onSignalChanged?.();
      this.p.render();
    }
  }

  // zone (0 green, 1 amber, 2 red) for the quad at a 3D point, from where the pilot stands now
  signalAt(x, y, z) {
    return linkMargin(this.settings, this.pilotPos(), { x, y, z }, this.samplesTo(x, z, y)).zone;
  }

  dispose() {
    this.removeListeners();
    this.tex?.dispose();
    this.wedgeMat?.dispose();
    this.edgeMat?.dispose();
    if (this.cv) { this.cv.width = this.cv.height = 0; this.cv = null; }
    this.img = null;
  }

  // ---------- scene

  pilotPos() {
    const { x, z, heading } = this.pilot;
    return { x, z, heading, y: this.p.groundAt(x, z) + PILOT_H };
  }

  samplesTo(tx, tz, ty) {
    const p = this.p, pos = this.pilotPos();
    const dist = Math.hypot(tx - pos.x, tz - pos.z);
    const steps = Math.min(MAX_STEPS, Math.ceil(dist / p.res));
    const out = [];
    for (let s = 1; s < steps; s++) {
      const u = s / steps;
      const k = p.idx(pos.x + (tx - pos.x) * u, pos.z + (tz - pos.z) * u);
      if (k < 0) continue;
      const ground = p.g[k], h = p.h[k] >= 0.75 ? p.h[k] : 0;
      out.push({ u, ground, top: ground + h, tree: p.cls[k] === TREE && h > 0 });
    }
    return out;
  }

  ensureScene() {
    if (this.group) return;
    const p = this.p;
    this.group = new THREE.Group();

    // ground overlay on the same cells as the terrain mesh
    const { n, res, half } = p;
    const idxs = p.meshIdxs || [...Array(n).keys()];
    const m = (this.m = idxs.length);
    this.idxs = idxs;
    const pos = new Float32Array(m * m * 3), uv = new Float32Array(m * m * 2);
    for (let ri = 0; ri < m; ri++) {
      for (let rj = 0; rj < m; rj++) {
        const k = idxs[ri] * n + idxs[rj], vk = ri * m + rj;
        pos[vk * 3] = (idxs[rj] + 0.5) * res - half;
        pos[vk * 3 + 1] = p.g[k] + 0.35;
        pos[vk * 3 + 2] = (idxs[ri] + 0.5) * res - half;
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
    this.cv = document.createElement('canvas');
    this.cv.width = this.cv.height = m;
    this.tex = new THREE.CanvasTexture(this.cv);
    this.tex.minFilter = THREE.LinearFilter;
    this.overlay = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      map: this.tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
    }));
    this.group.add(this.overlay);

    // the pilot: drawn ~2.5x life size so it reads from a few hundred metres up
    const fig = (this.figure = new THREE.Group());
    const body = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const accent = new THREE.MeshBasicMaterial({ color: 0xff3b7f });
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 1.3, 10), body);
    torso.position.y = 0.65;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), body);
    head.position.y = 1.55;
    const goggles = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.14, 0.18), accent);
    goggles.position.set(0, 1.58, -0.2);
    fig.add(torso, head, goggles);
    fig.scale.setScalar(2.5);
    const ring = new THREE.Mesh(new THREE.RingGeometry(2.2, 3, 32), new THREE.MeshBasicMaterial({ color: 0xff3b7f, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthTest: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 3;
    this.ring = ring;

    // heading arrow on the ground + a ball at its tip you drag to turn
    const shaft = new THREE.Shape();
    shaft.moveTo(-0.5, 0); shaft.lineTo(0.5, 0); shaft.lineTo(0.5, HANDLE_D - 3);
    shaft.lineTo(1.8, HANDLE_D - 3); shaft.lineTo(0, HANDLE_D); shaft.lineTo(-1.8, HANDLE_D - 3);
    shaft.lineTo(-0.5, HANDLE_D - 3); shaft.closePath();
    const arrow = new THREE.Mesh(new THREE.ShapeGeometry(shaft), new THREE.MeshBasicMaterial({ color: 0xff3b7f, side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.95 }));
    arrow.rotation.x = -Math.PI / 2; // shape +y -> world -z (north) before heading rotation
    arrow.renderOrder = 3;
    this.arrow = arrow;
    this.handle = new THREE.Mesh(new THREE.SphereGeometry(1.7, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
    this.handle.renderOrder = 4;

    this.wedgeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide });
    this.edgeMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 });

    this.group.add(fig, ring, arrow, this.handle);
    p.scene.add(this.group);
    this.buildPanel();
    this.addListeners();
    this.placeFigure();
  }

  placeFigure() {
    const { x, z, heading } = this.pilot, g = this.p.groundAt(x, z);
    const r = (-heading * Math.PI) / 180;
    this.figure.position.set(x, g, z);
    this.figure.rotation.y = r;
    this.ring.position.set(x, g + 0.4, z);
    this.arrow.position.set(x, g + 0.5, z);
    this.arrow.rotation.set(-Math.PI / 2, 0, 0);
    this.arrow.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), r);
    const hx = x + Math.sin((heading * Math.PI) / 180) * HANDLE_D, hz = z - Math.cos((heading * Math.PI) / 180) * HANDLE_D;
    this.handle.position.set(hx, Math.max(g, this.p.groundAt(hx, hz)) + 1.8, hz);
    this.buildWedge();
  }

  // a patch's half-power beam (±45°) draped on the ground out to the edge of the square
  buildWedge() {
    for (const o of [this.wedge, this.edges]) {
      if (!o) continue;
      this.group.remove(o);
      o.geometry.dispose();
    }
    this.wedge = this.edges = null;
    if (!hasPatch(this.settings.antenna)) return;
    const p = this.p, { x, z, heading } = this.pilot, R = p.half * 1.5;
    const A = 24, RAD = 32, pos = [], index = [];
    const lift = (px, pz) => p.groundAt(px, pz) + 0.8;
    for (let a = 0; a <= A; a++) {
      const b = ((heading - 45 + (90 * a) / A) * Math.PI) / 180;
      for (let r = 0; r <= RAD; r++) {
        const d = (R * r) / RAD, px = x + Math.sin(b) * d, pz = z - Math.cos(b) * d;
        const inside = Math.abs(px) <= p.half && Math.abs(pz) <= p.half;
        pos.push(px, inside ? lift(px, pz) : lift(Math.max(-p.half, Math.min(p.half, px)), Math.max(-p.half, Math.min(p.half, pz))), pz);
      }
    }
    for (let a = 0; a < A; a++) {
      for (let r = 0; r < RAD; r++) {
        const i0 = a * (RAD + 1) + r, i1 = i0 + RAD + 1;
        index.push(i0, i1, i0 + 1, i0 + 1, i1, i1 + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(index);
    this.wedge = new THREE.Mesh(geo, this.wedgeMat);
    const seg = [];
    for (const side of [0, A]) {
      for (let r = 0; r < RAD; r++) {
        const k0 = (side * (RAD + 1) + r) * 3, k1 = k0 + 3;
        seg.push(new THREE.Vector3(pos[k0], pos[k0 + 1] + 0.1, pos[k0 + 2]), new THREE.Vector3(pos[k1], pos[k1 + 1] + 0.1, pos[k1 + 2]));
      }
    }
    this.edges = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(seg), this.edgeMat);
    this.group.add(this.wedge, this.edges);
  }

  compute() {
    if (!this.on || !this.overlay) return;
    const p = this.p, { n, res, half } = p, m = this.m, idxs = this.idxs;
    const ctx = this.cv.getContext('2d');
    const img = (this.img ||= ctx.createImageData(m, m));
    const pilot = this.pilotPos(), alt = this.settings.altM;
    let green = 0;
    for (let ri = 0; ri < m; ri++) {
      for (let rj = 0; rj < m; rj++) {
        const k = idxs[ri] * n + idxs[rj];
        const tx = (idxs[rj] + 0.5) * res - half, tz = (idxs[ri] + 0.5) * res - half;
        const ty = p.g[k] + alt;
        const zone = linkMargin(this.settings, pilot, { x: tx, y: ty, z: tz }, this.samplesTo(tx, tz, ty)).zone;
        if (zone === 0) green++;
        const c = ZONE_RGBA[zone], o = (ri * m + rj) * 4;
        img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = c[3];
      }
    }
    ctx.putImageData(img, 0, 0);
    this.tex.needsUpdate = true;
    this.overlay.visible = true;
    p.updateTag(`Signal · ${Math.round((green / (m * m)) * 100)}% fly freely`);
    p.onSignalChanged?.();
    p.render();
  }

  schedule() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      if (!this.p.disposed) this.compute();
    });
  }

  set(key, value) {
    this.settings[key] = value;
    save(KEY, this.settings);
    if (key === 'antenna') this.placeFigure();
    this.syncPanel();
    this.schedule();
  }

  // ---------- panel

  buildPanel() {
    const s = this.settings;
    const select = (key, opts, label) => {
      const sel = el('select', { class: 'p3d-sig-sel', 'aria-label': label, onchange: () => this.set(key, key === 'powerMw' ? Number(sel.value) : sel.value) },
        opts.map(([v, t]) => el('option', { value: v, selected: String(s[key]) === String(v) }, t)));
      return sel;
    };
    const antenna = select('antenna', Object.entries(ANTENNAS).map(([k, a]) => [k, a.label]), 'Goggle antennas');
    const power = select('powerMw', POWERS_MW.map((mw) => [mw, `${mw} mW`]), 'VTX power');
    const system = select('system', Object.entries(SYSTEMS).map(([k, v]) => [k, v.label]), 'Video system');
    this.altOut = el('span', { class: 'p3d-sig-val' }, `${s.altM} m`);
    const alt = el('input', { type: 'range', min: 2, max: 30, step: 1, value: s.altM, class: 'p3d-sig-alt', 'aria-label': 'Flying height above ground' });
    alt.addEventListener('input', () => { this.altOut.textContent = `${alt.value} m`; this.set('altM', Number(alt.value)); });
    this.placeBtn = el('button', { class: 'p3d-sig-btn', onclick: () => this.setPlacing(!this.placing) }, 'Move you');
    const top = el('button', { class: 'p3d-sig-btn', onclick: () => this.topDown() }, 'Top-down');
    this.licence = el('p', { class: 'p3d-sig-note warn' }, 'Over 25 mW on 5.8 GHz needs a UK amateur radio licence.');
    this.panel = el('div', { class: 'p3d-signal', hidden: true },
      el('div', { class: 'p3d-sig-row' }, antenna, power, system),
      el('div', { class: 'p3d-sig-row' }, el('span', { class: 'p3d-sig-lab' }, 'Height'), alt, this.altOut, this.placeBtn, top),
      el('div', { class: 'p3d-sig-legend' },
        el('span', {}, el('i', { class: 'z0' }), 'Fly freely'),
        el('span', {}, el('i', { class: 'z1' }), 'Watch out'),
        el('span', {}, el('i', { class: 'z2' }), 'Video likely lost')),
      this.licence,
      el('p', { class: 'p3d-sig-note' }, 'Drag the white ball to turn. Estimate: ignores reflections and interference. Beyond this square isn’t modelled.'));
    this.p.wrap.append(this.panel);
    this.syncPanel();
  }

  syncPanel() {
    if (this.licence) this.licence.hidden = Number(this.settings.powerMw) <= 25;
    if (this.placeBtn) this.placeBtn.classList.toggle('on', this.placing);
  }

  setPlacing(on) {
    this.placing = on;
    this.p.canvas.style.cursor = on ? 'crosshair' : '';
    if (on) {
      if (!this.p.wrap.classList.contains('full')) this.p.toggleFull(true);
      this.p.updateTag('Tap the ground where you’ll stand');
    }
    this.syncPanel();
  }

  topDown() {
    const p = this.p;
    if (!p.wrap.classList.contains('full')) p.toggleFull(true);
    const { x, z } = this.pilot, g = p.groundAt(x, z);
    p.camera.position.set(x, g + p.half * 2.1, z + 0.01);
    p.controls.target.set(x, g, z);
    p.controls.update();
    p.render();
  }

  // ---------- dragging the pilot and the heading ball

  pick(e, objects) {
    const rect = this.p.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.p.camera);
    return this.ray.intersectObjects(objects, true)[0] || null;
  }

  ground(e) {
    return this.p.terrainMesh ? this.pick(e, [this.p.terrainMesh])?.point : null;
  }

  addListeners() {
    const c = this.p.canvas;
    this.onDown = (e) => {
      if (!this.on || this.p.play) return;
      if (this.placing) {
        const pt = this.ground(e);
        if (pt) this.moveTo(pt.x, pt.z);
        this.setPlacing(false);
        e.stopImmediatePropagation();
        return;
      }
      const hit = this.pick(e, [this.handle, this.figure, this.ring]);
      if (!hit) return;
      this.drag = hit.object === this.handle ? 'turn' : 'move';
      this.p.controls.enabled = false;
      c.setPointerCapture?.(e.pointerId);
      e.stopImmediatePropagation();
      e.preventDefault();
    };
    this.onMove = (e) => {
      if (!this.drag) return;
      const pt = this.ground(e);
      if (!pt) return;
      if (this.drag === 'move') this.moveTo(pt.x, pt.z);
      else {
        const dx = pt.x - this.pilot.x, dz = pt.z - this.pilot.z;
        if (Math.hypot(dx, dz) < 1) return;
        this.pilot.heading = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
        this.placeFigure();
        this.schedule();
      }
    };
    this.onUp = (e) => {
      if (!this.drag) return;
      this.drag = null;
      c.releasePointerCapture?.(e.pointerId);
      this.p.applyMode();
    };
    c.addEventListener('pointerdown', this.onDown, { capture: true });
    c.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
  }

  removeListeners() {
    const c = this.p.canvas;
    if (!this.onDown) return;
    c?.removeEventListener('pointerdown', this.onDown, { capture: true });
    c?.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    this.onDown = this.onMove = this.onUp = null;
  }

  moveTo(x, z) {
    const h = this.p.half - 0.5;
    this.pilot.x = Math.max(-h, Math.min(h, x));
    this.pilot.z = Math.max(-h, Math.min(h, z));
    this.placeFigure();
    this.schedule();
  }
}

