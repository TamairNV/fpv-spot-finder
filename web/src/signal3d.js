// Signal planner inside the 3D preview: a pilot you can stand anywhere, facing a way you choose, with
// goggle antennas and VTX power; the ground is painted green (fly freely), amber (watch out) or red
// (video likely lost) from the link estimate in signal.js. A see-through wedge shows a patch's 90° beam.
import * as THREE from 'three';
import { el, store, save } from './util.js';
import { svgMarkup } from './icons.js';
import { ANTENNAS, SYSTEMS, POWERS_MW, DEFAULTS, linkMargin, hasPatch } from './signal.js';

const KEY = 'fpvspots:signal';
const PILOT_H = 1.7;
const TREE = 4;
const MAX_STEPS = 60;
const HINTS_KEY = 'fpvspots:signal-hints';
const PINK = 0xff3b7f, PINK_HI = 0xffffff;
const DIAL_PX = 84; // dial radius on screen, px
const PUCK_R = 0.3; // move puck radius, as a fraction of the dial
const ARC = 28; // the bold arc runs this many degrees either side of where you face
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const MOVE_PATH = 'M12 2l3 3h-2v4h4V7l3 3-3 3v-2h-4v4h2l-3 3-3-3h2v-4H7v2l-3-3 3-3v2h4V5H9l3-3Z';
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
      this.setHover(null);
      this.frame();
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
    this.puckTex?.dispose();
    this.hintMove?.remove();
    this.hintTurn?.remove();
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
    this.group.add(fig);
    this.buildGizmo();
    this.wedgeMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.16, depthWrite: false, side: THREE.DoubleSide });
    this.edgeMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 });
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
    this.giz.position.set(x, g + 0.6, z);
    this.giz.rotation.y = r;
    const patch = hasPatch(this.settings.antenna);
    this.dial.visible = patch;
    this.buildWedge();
    this.syncPanel();
    this.frame();
  }

  // ---------- on-screen handles: a move puck under the pilot and, for a patch, a dial to turn them.
  // Built at unit size in the pilot's frame (north = -z) and scaled every frame to a fixed on-screen size.

  buildGizmo() {
    const giz = (this.giz = new THREE.Group());
    const flat = (geo) => geo.rotateX(-Math.PI / 2);
    const mat = (opacity) => new THREE.MeshBasicMaterial({ color: PINK, transparent: true, opacity, depthTest: false, side: THREE.DoubleSide });
    const hit = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });

    // move puck: pink disc with the four-way move arrows
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ff3b7f';
    ctx.beginPath(); ctx.arc(64, 64, 58, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 7; ctx.strokeStyle = '#ffffff'; ctx.stroke();
    ctx.save(); ctx.translate(24, 24); ctx.scale(80 / 24, 80 / 24);
    ctx.fillStyle = '#ffffff'; ctx.fill(new Path2D(MOVE_PATH)); ctx.restore();
    this.puckTex = new THREE.CanvasTexture(c);
    this.puckTex.colorSpace = THREE.SRGBColorSpace;
    this.puck = new THREE.Mesh(flat(new THREE.CircleGeometry(PUCK_R, 40)),
      new THREE.MeshBasicMaterial({ map: this.puckTex, transparent: true, depthTest: false }));
    this.puckHit = new THREE.Mesh(flat(new THREE.CircleGeometry(PUCK_R * 1.35, 24)), hit);

    // turn dial: faint full track (it turns all the way round), a bold arc either side of where
    // you face with arrowheads at both ends, and a pointer from the puck to it
    const dial = (this.dial = new THREE.Group());
    const deg = Math.PI / 180;
    const ringAt = (a0, len, r0, r1) => flat(new THREE.RingGeometry(r0, r1, 64, 1, (90 - a0 - len) * deg, len * deg));
    this.track = new THREE.Mesh(ringAt(0, 360, 0.97, 1.03), mat(0.35));
    this.arc = new THREE.Mesh(ringAt(-ARC, ARC * 2, 0.92, 1.08), mat(0.95));
    const head = (bearing, dir) => {
      // arrowhead at `bearing` on the unit circle, pointing along the circle in direction `dir` (+1 cw)
      const b = bearing * deg, t = (bearing + dir * 90) * deg;
      const px = Math.sin(b), pz = -Math.cos(b), tx = Math.sin(t) * 0.16, tz = -Math.cos(t) * 0.16;
      const nx = Math.sin(b) * 0.13, nz = -Math.cos(b) * 0.13;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([
        px + tx, 0, pz + tz, px + nx, 0, pz + nz, px - nx, 0, pz - nz], 3));
      return new THREE.Mesh(g, this.arc.material);
    };
    const pointer = new THREE.Mesh(flat(new THREE.PlaneGeometry(0.05, 0.92 - PUCK_R).translate(0, (0.92 + PUCK_R) / 2, 0)), mat(0.9));
    this.dialHit = new THREE.Mesh(ringAt(0, 360, 0.78, 1.26), hit);
    dial.add(this.track, this.arc, head(ARC, 1), head(-ARC, -1), pointer, this.dialHit);
    for (const o of [this.puck, this.track, this.arc, pointer, ...dial.children]) o.renderOrder = 5;
    this.puck.renderOrder = 6;
    giz.add(dial, this.puck, this.puckHit);
    this.group.add(giz);

    // labels next to the handles until each has been used once
    this.hints = { ...{ moved: false, turned: false }, ...store(HINTS_KEY, {}) };
    this.hintMove = el('div', { class: 'p3d-hint' }, 'Drag to move');
    this.hintTurn = el('div', { class: 'p3d-hint' }, 'Drag the ring to turn');
    this.p.stage.append(this.hintMove, this.hintTurn);
  }

  // keep the handles a fixed size on screen, and pin the hint labels to them
  frame() {
    if (!this.giz) return;
    const cam = this.p.camera, h = this.p.canvas.clientHeight || 1;
    const show = this.on && !this.p.play;
    this.hintMove.hidden = !show || this.hints.moved || this.placing;
    this.hintTurn.hidden = !show || this.hints.turned || !this.dial.visible || this.placing;
    if (!show) return;
    const d = cam.position.distanceTo(this.giz.position);
    const perPx = (2 * d * Math.tan((cam.fov * Math.PI) / 360)) / h;
    this.giz.scale.setScalar(DIAL_PX * perPx);
    this.giz.updateMatrixWorld(true);
    const at = (lx, lz, label) => {
      if (label.hidden) return;
      const v = new THREE.Vector3(lx, 0, lz).applyMatrix4(this.giz.matrixWorld).project(cam);
      if (v.z > 1) { label.hidden = true; return; }
      label.style.left = `${((v.x + 1) / 2) * this.p.canvas.clientWidth}px`;
      label.style.top = `${((1 - v.y) / 2) * h}px`;
    };
    at(0, PUCK_R + 0.25, this.hintMove);
    at(0, -1.55, this.hintTurn);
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

  turnTo(heading) {
    this.pilot.heading = ((Math.round(heading) % 360) + 360) % 360;
    this.placeFigure();
    this.schedule();
  }

  turnBy(deg) {
    this.turnTo(this.pilot.heading + deg);
    this.used('turned');
  }

  used(what) {
    if (this.hints[what]) return;
    this.hints[what] = true;
    save(HINTS_KEY, this.hints);
    this.frame();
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

    const iconBtn = (icon, label, onclick, extra = {}) => el('button', { class: 'p3d-sig-btn', type: 'button', onclick, ...extra, html: `${svgMarkup(icon)}<span>${label}</span>` });
    this.placeBtn = iconBtn('pin', 'Pick on map', () => this.setPlacing(!this.placing), { title: 'Then tap the ground where you\u2019ll stand (Esc cancels)' });
    const home = iconBtn('home', 'Take-off', () => { const t = this.p.takeoff; if (t) this.moveTo(t.x, t.z); }, { title: 'Stand back on the take-off pad' });
    const turnBtn = (icon, deg, label) => el('button', {
      class: 'p3d-sig-btn icon', type: 'button', 'aria-label': label, title: `${label} (${deg < 0 ? 'Q' : 'E'})`,
      onclick: () => this.turnBy(deg), html: svgMarkup(icon),
    });
    this.faceOut = el('output', { class: 'p3d-sig-face', 'aria-live': 'polite' });
    this.faceRow = el('div', { class: 'p3d-sig-row' }, el('span', { class: 'p3d-sig-lab' }, 'Face'),
      turnBtn('rotl', -15, 'Turn left 15°'), this.faceOut, turnBtn('rotr', 15, 'Turn right 15°'));
    this.omniNote = el('p', { class: 'p3d-sig-note' }, 'Omni antennas hear all round, so the way you face doesn\u2019t matter.');
    this.licence = el('p', { class: 'p3d-sig-note warn' }, 'Over 25 mW on 5.8 GHz needs a UK amateur radio licence.');
    this.panel = el('div', { class: 'p3d-signal', hidden: true },
      el('div', { class: 'p3d-sig-row' }, el('span', { class: 'p3d-sig-lab' }, 'Stand'), this.placeBtn, home),
      this.faceRow,
      el('div', { class: 'p3d-sig-row' }, el('span', { class: 'p3d-sig-lab' }, 'Kit'), antenna, power),
      el('div', { class: 'p3d-sig-row' }, el('span', { class: 'p3d-sig-lab' }, 'Video'), system),
      el('div', { class: 'p3d-sig-row' }, el('span', { class: 'p3d-sig-lab' }, 'Height'), alt, this.altOut,
        el('button', { class: 'p3d-sig-btn', type: 'button', onclick: () => this.topDown() }, 'Top-down')),
      el('div', { class: 'p3d-sig-legend' },
        el('span', {}, el('i', { class: 'z0' }), 'Fly freely'),
        el('span', {}, el('i', { class: 'z1' }), 'Watch out'),
        el('span', {}, el('i', { class: 'z2' }), 'Video likely lost')),
      this.omniNote,
      this.licence,
      el('p', { class: 'p3d-sig-note' }, 'Estimate: ignores reflections and interference. Beyond this square isn\u2019t modelled.'));
    this.p.wrap.append(this.panel);
    this.syncPanel();
  }

  syncPanel() {
    if (!this.panel) return;
    const patch = hasPatch(this.settings.antenna);
    this.licence.hidden = Number(this.settings.powerMw) <= 25;
    this.faceRow.hidden = !patch;
    this.omniNote.hidden = patch;
    const h = this.pilot.heading;
    this.faceOut.textContent = `${COMPASS[Math.round(h / 45) % 8]} \u00b7 ${h}\u00b0`;
    this.placeBtn.classList.toggle('on', this.placing);
    this.placeBtn.querySelector('span').textContent = this.placing ? 'Tap the ground\u2026' : 'Pick on map';
  }

  setPlacing(on) {
    this.placing = on;
    this.p.canvas.style.cursor = on ? 'crosshair' : '';
    if (on) {
      if (!this.p.wrap.classList.contains('full')) this.p.toggleFull(true);
      this.p.updateTag('Tap the ground where you\u2019ll stand \u00b7 Esc to cancel');
    } else if (this.on) this.compute();
    this.syncPanel();
    this.frame();
    this.p.render();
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

  // ---------- pointer: hover feedback, drag the puck to move, drag the ring to turn

  pick(e, objects) {
    const rect = this.p.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.p.camera);
    return this.ray.intersectObjects(objects, false)[0] || null;
  }

  ground(e) {
    return this.p.terrainMesh ? this.pick(e, [this.p.terrainMesh])?.point : null;
  }

  handleAt(e) {
    const hit = this.pick(e, this.dial.visible ? [this.puckHit, this.dialHit] : [this.puckHit]);
    return hit ? (hit.object === this.puckHit ? 'move' : 'turn') : null;
  }

  setHover(what) {
    if (this.hover === what) return;
    this.hover = what;
    this.puck.scale.setScalar(what === 'move' ? 1.12 : 1);
    this.arc.material.color.setHex(what === 'turn' ? PINK_HI : PINK);
    this.track.material.opacity = what === 'turn' ? 0.6 : 0.35;
    if (!this.placing) this.p.canvas.style.cursor = what === 'move' ? 'move' : what === 'turn' ? 'grab' : '';
    this.p.render();
  }

  bearingTo(pt) {
    return (Math.atan2(pt.x - this.pilot.x, -(pt.z - this.pilot.z)) * 180) / Math.PI;
  }

  addListeners() {
    const c = this.p.canvas;
    this.onDown = (e) => {
      if (!this.on || this.p.play || e.button > 0) return;
      if (this.placing) {
        const pt = this.ground(e);
        if (pt) { this.moveTo(pt.x, pt.z); this.used('moved'); }
        this.setPlacing(false);
        e.stopImmediatePropagation();
        return;
      }
      const what = this.handleAt(e);
      if (!what) return;
      const pt = this.ground(e) || { x: this.pilot.x, z: this.pilot.z };
      this.drag = what === 'move'
        ? { what, dx: this.pilot.x - pt.x, dz: this.pilot.z - pt.z }
        : { what, h0: this.pilot.heading, b0: this.bearingTo(pt) };
      this.p.controls.enabled = false;
      c.style.cursor = what === 'move' ? 'move' : 'grabbing';
      c.setPointerCapture?.(e.pointerId);
      e.stopImmediatePropagation();
      e.preventDefault();
    };
    this.onMove = (e) => {
      if (!this.on || this.p.play) return;
      if (!this.drag) {
        if (e.pointerType === 'mouse' && !this.placing) this.setHover(this.handleAt(e));
        return;
      }
      const pt = this.ground(e);
      if (!pt) return;
      if (this.drag.what === 'move') this.moveTo(pt.x + this.drag.dx, pt.z + this.drag.dz);
      else if (Math.hypot(pt.x - this.pilot.x, pt.z - this.pilot.z) > 0.5) this.turnTo(this.drag.h0 + this.bearingTo(pt) - this.drag.b0);
    };
    this.onUp = (e) => {
      if (!this.drag) return;
      this.used(this.drag.what === 'move' ? 'moved' : 'turned');
      this.drag = null;
      c.releasePointerCapture?.(e.pointerId);
      c.style.cursor = this.hover === 'move' ? 'move' : this.hover === 'turn' ? 'grab' : '';
      this.p.applyMode();
    };
    this.onKey = (e) => {
      if (!this.on || this.p.play || e.target.closest?.('input, select, textarea') || !this.dial.visible) return;
      if (e.key === 'q' || e.key === 'Q') this.turnBy(-15);
      else if (e.key === 'e' || e.key === 'E') this.turnBy(15);
    };
    c.addEventListener('pointerdown', this.onDown, { capture: true });
    c.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('keydown', this.onKey);
  }

  removeListeners() {
    const c = this.p.canvas;
    if (!this.onDown) return;
    c?.removeEventListener('pointerdown', this.onDown, { capture: true });
    c?.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    window.removeEventListener('keydown', this.onKey);
    this.onDown = this.onMove = this.onUp = this.onKey = null;
  }

  moveTo(x, z) {
    const h = this.p.half - 0.5;
    this.pilot.x = Math.max(-h, Math.min(h, x));
    this.pilot.z = Math.max(-h, Math.min(h, z));
    this.placeFigure();
    this.schedule();
  }

}

