// Where to stand, inside the full 3D view: a scan band sweeps the tile while stand.worker.js scores every
// place a pilot could stand (standfind.js), the ground fills in green / amber / red behind the band, then
// up to three pins drop: Best signal, the best view of the line, Nearest the path. Tapping a pin walks the pilot
// there and recolours the line from that spot; "Stand here" makes it the line's take-off.
// Loaded on demand by Preview3D.toggleStand().
import * as THREE from 'three';
import { el } from './util.js';
import { svgMarkup } from './icons.js';
import { dressPilot } from './pilotfig.js';
import { stations } from './linesignal.js';
import { savedSignalSettings, ZONE_HEX } from './signal3d.js';
import { LegalLookup } from './legal.js';
import { runStandJob, pickLabel } from './standfind.js';

const STEP = 4;
const STATION_M = 8;
const PX = 4;               // canvas pixels per candidate square
const SWEEP_MS = 1300;
const REDUCED = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: true };
const LIME = '#c6ff33';
const ZONE_RGB = ZONE_HEX.map((h) => [(h >> 16) & 255, (h >> 8) & 255, h & 255]);
const EYE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5C6.5 5 2.7 9.2 1.5 12c1.2 2.8 5 7 10.5 7s9.3-4.2 10.5-7C21.3 9.2 17.5 5 12 5Zm0 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9Zm0-2.3a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z"/></svg>';
const PATH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 3c1.6 0 2.5 1.7 2.5 3.6 0 1.6-.6 3-1.1 4.2l-4.3-.6C5.3 9 5 7.9 5 6.8 5 4.8 6.6 3 8.5 3Zm-3 9.2 4.2.6-.3 1.9c-.2 1.3-1.2 2.1-2.4 1.9-1.2-.2-1.9-1.3-1.7-2.5l.2-1.9ZM15.5 8c1.9 0 3.5 1.8 3.5 3.8 0 1.1-.3 2.2-.6 3.4l-4.3.6c-.5-1.2-1.1-2.6-1.1-4.2 0-1.9.9-3.6 2.5-3.6Zm-1.2 8.8 4.2-.6.2 1.9c.2 1.2-.5 2.3-1.7 2.5-1.2.2-2.2-.6-2.4-1.9l-.3-1.9Z"/></svg>';
const ICON = { signal: () => svgMarkup('vtx'), sight: () => EYE_SVG, path: () => PATH_SVG };
const ease = (t) => 1 - (1 - t) ** 3;

// Which cells of the tile a legal no-go covers: airport/prison zones, prohibited areas, MOD land.
async function legalMask(v) {
  const src = v.legalSrc;
  if (!src?.meta?.region?.legal_corners || !src.url) return null;
  const lk = new LegalLookup(src.meta);
  await Promise.race([lk.load(src.url), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 2500))]);
  const n = v.n, half = v.half, [lon0, lat0] = v.center;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), out = new Uint8Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = (j + 0.5) * v.res - half, z = (i + 0.5) * v.res - half;
      const hit = lk.at(lon0 + x / kx, lat0 - z / 110540);
      if (hit && (hit.code === 1 || hit.code === 2 || hit.flags & 2)) out[i * n + j] = 1;
    }
  }
  lk.clear();
  return out;
}

export function pickSentence(p) {
  const walk = p.walkM == null ? null : p.walkM <= 2 ? 'on the path' : `${p.walkM} m walk from the path`;
  return [`${p.signalPct}% strong signal`, `sees ${p.sightPct}% of the line`, walk].filter(Boolean).join(' · ');
}

export class StandFinder {
  constructor(view) {
    this.v = view;
    this.on = false;
  }

  open() {
    const v = this.v;
    if (this.on || !v.flightPath || !v.scene) return;
    v.toggleFull(true);
    if (v.play) v.stopLine();
    if (v.signalOn) v.toggleSignal();
    if (v.movingPad) v.toggleMovePad(false);
    v.closeGapPop?.();
    this.on = true;
    this.picks = [];
    this.sel = -1;
    this.cells = null;
    this.result = null;
    this.reduced = REDUCED.matches;
    v.standBtn?.classList.add('on');
    v.wrap.classList.add('standing');
    // seen from high up to take in the whole tile, the haze would wash it out: push it back while open
    const fog = v.scene.fog;
    if (fog) { this.fogWas = [fog.near, fog.far]; fog.near = 1100; fog.far = 2600; }
    this.buildDom();
    this.buildOverlay();
    this.frameTile();
    this.scan();
  }

  close() {
    if (!this.on) return;
    const v = this.v;
    this.on = false;
    this.worker?.terminate();
    this.worker = null;
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.camRaf);
    cancelAnimationFrame(this.walkRaf);
    clearTimeout(this.pinTimer);
    this.layer?.remove();
    this.panel?.remove();
    if (this.group) {
      v.scene?.remove(this.group);
      this.person?.dispose();
      this.group.traverse((o) => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
      this.group = null;
    }
    if (this.cv) { this.cv.width = this.cv.height = 0; this.cv = null; }
    v.standBtn?.classList.remove('on');
    v.wrap.classList.remove('standing');
    v.standPilot = null;
    if (this.fogWas && v.scene?.fog) [v.scene.fog.near, v.scene.fog.far] = this.fogWas;
    this.fogWas = null;
    if (!v.disposed) {
      v.colourLine?.();
      v.render();
    }
  }

  // ---------- DOM: pins over the canvas, the card at the bottom

  buildDom() {
    const v = this.v;
    this.pins = el('div', { class: 'p3d-st-pins' });
    this.layer = el('div', { class: 'p3d-st-layer' }, this.pins);
    this.hud = el('div', { class: 'p3d-st-hud', role: 'status', 'aria-live': 'polite' },
      el('span', { class: 'p3d-st-hud-k' }, 'Scanning'), el('span', { class: 'p3d-st-hud-v' }, 'the ground for places to stand'));
    this.layer.append(this.hud);
    this.tabs = el('div', { class: 'p3d-st-tabs', role: 'tablist', 'aria-label': 'Suggested places' });
    this.stats = el('dl', { class: 'p3d-st-stats' });
    this.msg = el('p', { class: 'p3d-st-msg' }, 'Scoring every few metres of ground from the link along your whole line.');
    this.hereBtn = el('button', { class: 'p3d-ed-btn primary', disabled: true, onclick: () => this.standHere() }, 'Stand here');
    const close = el('button', { class: 'p3d-ed-btn', onclick: () => this.close() }, 'Close');
    this.panel = el('div', { class: 'p3d-st', role: 'region', 'aria-label': 'Where to stand' },
      el('div', { class: 'p3d-st-top' },
        el('b', {}, 'Where to stand'),
        el('span', { class: 'p3d-st-pro' }, 'Pro preview, free during launch')),
      this.tabs, this.stats, this.msg,
      el('p', { class: 'p3d-st-care' }, el('span', { html: svgMarkup('warn'), 'aria-hidden': 'true' }),
        el('span', {}, 'Check you’re allowed to stand here. We can’t see who owns the land.')),
      el('div', { class: 'p3d-st-foot' }, this.hereBtn, close));
    v.stage.append(this.layer, this.panel);
  }

  // ---------- the ground overlay (same draped mesh as the Signal planner's) and the pilot

  buildOverlay() {
    const v = this.v, { n, res, half } = v;
    const idxs = v.meshIdxs || [...Array(n).keys()];
    const m = idxs.length;
    const pos = new Float32Array(m * m * 3), uv = new Float32Array(m * m * 2);
    for (let ri = 0; ri < m; ri++) {
      for (let rj = 0; rj < m; rj++) {
        const k = idxs[ri] * n + idxs[rj], vk = ri * m + rj;
        pos[vk * 3] = (idxs[rj] + 0.5) * res - half;
        pos[vk * 3 + 1] = v.g[k] + 0.4;
        pos[vk * 3 + 2] = (idxs[ri] + 0.5) * res - half;
        uv[vk * 2] = ((idxs[rj] + 0.5) * res) / (2 * half);
        uv[vk * 2 + 1] = 1 - ((idxs[ri] + 0.5) * res) / (2 * half);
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
    this.cols = Math.max(1, Math.floor((2 * half) / STEP));
    this.cv = document.createElement('canvas');
    this.cv.width = this.cv.height = this.cols * PX;
    this.ctx = this.cv.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.cv);
    this.tex.minFilter = THREE.LinearFilter;
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.group = new THREE.Group();
    this.group.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      map: this.tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3,
    })));

    // the pilot: life size x2.5 like the Signal planner's, lime goggles, a ring on the ground
    const fig = (this.figure = new THREE.Group());
    const body = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const accent = new THREE.MeshBasicMaterial({ color: 0xc6ff33 });
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, 1.3, 10), body);
    torso.position.y = 0.65;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), body);
    head.position.y = 1.55;
    const goggles = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.14, 0.18), accent);
    goggles.position.set(0, 1.58, -0.2);
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.05, 1.4, 40), new THREE.MeshBasicMaterial({ color: 0xc6ff33, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    fig.add(torso, head, goggles, ring);
    fig.scale.setScalar(2.5);
    this.person = dressPilot(fig, [torso, head, goggles], { marker: 0xffffff, onReady: () => v.render() });
    fig.visible = false;
    this.group.add(fig);
    v.scene.add(this.group);
  }

  // Ease the camera up to see the whole tile above the card.
  frameTile() {
    const v = this.v, cam = v.camera, half = v.half;
    const t = Math.tan((cam.fov * Math.PI) / 360);
    const free = Math.max(0.4, 1 - (this.panel.offsetHeight + 24) / Math.max(1, v.canvas.clientHeight));
    const need = 2 * half + 20;
    const dist = Math.min(880, Math.max(need / (2 * t * free), need / (2 * t * cam.aspect)) * 0.98);
    const g = v.groundAt(0, 0), shift = dist * t * (1 - free) * 0.9;
    const toT = new THREE.Vector3(0, g, shift * 0.7);
    const toP = new THREE.Vector3(0, g + dist * 0.82, shift * 0.7 + dist * 0.57);
    const fromT = v.controls.target.clone(), fromP = cam.position.clone();
    const dur = this.reduced ? 0 : 750, t0 = performance.now();
    const step = (now) => {
      const k = dur ? ease(Math.min(1, (now - t0) / dur)) : 1;
      v.controls.target.lerpVectors(fromT, toT, k);
      cam.position.lerpVectors(fromP, toP, k);
      cam.up.set(0, 1, 0);
      v.controls.update();
      if (!this.raf) v.render();
      if (k < 1 && this.on) this.camRaf = requestAnimationFrame(step);
    };
    this.camRaf = requestAnimationFrame(step);
  }

  // ---------- the scan

  async scan() {
    const v = this.v;
    const sg = v.sigGrid;
    const grid = sg
      ? { w: sg.w, res: sg.res, cls: sg.cls, h: sg.h, g: sg.g, cb: sg.cb }
      : { w: v.n, res: v.res, cls: v.cls, h: v.h, g: v.g };
    const job = {
      grid,
      stations: stations(v.flightPath, STATION_M).pts,
      settings: v.planner?.settings || savedSignalSettings(),
      legal: await legalMask(v).catch(() => null),
      legalW: v.n,
      legalRes: v.res,
      step: STEP,
      maxMs: 1400,
    };
    if (!this.on) return;
    this.t0 = performance.now();
    const got = (m) => {
      if (!this.on) return;
      if (m.cells) this.cells = m.cells;
      if (m.progress != null) this.progress = m.progress;
      if (m.done) {
        this.result = m;
        this.ms = performance.now() - this.t0;
      }
    };
    try {
      this.worker = new Worker(new URL('./stand.worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = ({ data }) => got(data);
      this.worker.onerror = () => this.inPage(job, got);
      this.worker.postMessage({ id: 1, ...job });
    } catch {
      this.inPage(job, got);
    }
    this.sweep();
  }

  // no workers here (old browser, locked-down embed): do it on the page in one go
  inPage(job, got) {
    this.worker?.terminate();
    this.worker = null;
    setTimeout(() => { if (this.on) runStandJob(job, got); }, 30);
  }

  sweep() {
    const v = this.v, rows = this.cols;
    let pass0 = performance.now(), last = 0;
    const tick = (now) => {
      if (!this.on) return;
      const done = !!this.result;
      if (this.reduced) {
        if (!done) { this.raf = requestAnimationFrame(tick); return; }
        this.raf = 0;
        this.draw(rows + 10, 0);
        return this.finish();
      }
      let k = (now - pass0) / SWEEP_MS;
      if (k >= 1 && !done) { pass0 = now; k = 0; }       // still working: sweep again
      const band = ease(Math.min(1, k)) * (rows + 14);
      if (now - last > 28 || k >= 1) {
        last = now;
        this.draw(band, k >= 1 ? 0 : 1);
        this.hud.lastChild.textContent = `${this.shown.toLocaleString('en-GB')} places scored`;
        v.render();
      }
      if (k >= 1 && done) {
        this.raf = 0;
        return this.finish();
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  // cells up to row `band` (north first), a bright band at the front while it moves
  draw(band, bandAlpha) {
    const { ctx, cols } = this, S = cols * PX, cells = this.cells;
    ctx.clearRect(0, 0, S, S);
    this.shown = 0;
    if (cells) {
      const lim = Math.min(cols, Math.floor(band));
      for (let ci = 0; ci < lim; ci++) {
        const fresh = Math.max(0, Math.min(1, (band - ci) / 10));
        for (let cj = 0; cj < cols; cj++) {
          const s = cells[ci * cols + cj];
          if (!(s >= 0)) continue;
          // the good places glow, the poor ones stay a faint wash, so the eye goes where to stand
          const z = s >= 0.62 ? 0 : s >= 0.45 ? 1 : 2, [r, g, b] = ZONE_RGB[z];
          this.shown++;
          ctx.fillStyle = `rgba(${r},${g},${b},${[0.62, 0.42, 0.24][z] * fresh})`;
          ctx.fillRect(cj * PX + 0.5, ci * PX + 0.5, PX - 1, PX - 1);
        }
      }
    }
    if (bandAlpha > 0) {
      const y = band * PX, grad = ctx.createLinearGradient(0, y - 46, 0, y + 2);
      grad.addColorStop(0, 'rgba(198,255,51,0)');
      grad.addColorStop(0.85, `rgba(198,255,51,${0.34 * bandAlpha})`);
      grad.addColorStop(1, `rgba(240,255,200,${0.95 * bandAlpha})`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, y - 46, S, 48);
    }
    this.tex.needsUpdate = true;
  }

  finish() {
    const v = this.v, r = this.result;
    if (r.error || !r.picks?.length) {
      this.hud.firstChild.textContent = 'Nowhere good';
      this.hud.lastChild.textContent = 'on this tile for this line';
      this.msg.textContent = r.error
        ? 'The scan stopped with an error. Close and try again.'
        : 'Nowhere on this tile keeps a strong link and a clear view of this line. Try more VTX power in Signal, or move the line.';
      this.panel.classList.add('empty');
      v.render();
      return;
    }
    const n = Number.isFinite(r.cells?.length) ? [...r.cells].filter((s) => s >= 0).length : 0;
    this.hud.firstChild.textContent = `${n.toLocaleString('en-GB')} places`;
    this.hud.lastChild.textContent = `scored in ${(this.ms / 1000).toFixed(1)} s`;
    this.picks = r.picks;
    this.tabs.replaceChildren(...this.picks.map((p, i) => el('button', {
      class: 'p3d-st-tab', role: 'tab', 'aria-selected': 'false', onclick: () => this.select(i),
    }, el('span', { class: 'p3d-st-ico', html: ICON[p.kind]() }), el('span', {}, this.label(p)))));
    this.pins.replaceChildren(...this.picks.map((p, i) => {
      const b = el('button', {
        class: `p3d-st-pin k-${p.kind}`, style: `--d:${this.reduced ? 0 : 140 * i}ms`, 'aria-label': `${this.label(p)}: ${pickSentence(p)}`,
        onclick: () => this.select(i),
      },
      el('span', { class: 'p3d-st-drop' },
        el('span', { class: 'p3d-st-head', html: ICON[p.kind]() }),
        el('span', { class: 'p3d-st-lbl' }, this.label(p))));
      b.dataset.kind = p.kind;
      return b;
    }));
    this.layer.classList.add('landed');
    this.frame();
    this.select(0);
  }

  label(p) {
    return pickLabel(p);
  }

  select(i) {
    const p = this.picks[i];
    if (!p) return;
    this.sel = i;
    [...this.pins.children].forEach((b, k) => b.classList.toggle('on', k === i));
    [...this.tabs.children].forEach((b, k) => { b.classList.toggle('on', k === i); b.setAttribute('aria-selected', String(k === i)); });
    const far = p.distM > 300 ? `, out to ${p.distM} m: further than you can keep it in sight` : '';
    this.stats.replaceChildren(
      this.stat(`${p.signalPct}%`, 'strong signal', p.signalPct >= 80 ? 0 : p.signalPct >= 50 ? 1 : 2),
      this.stat(`${p.sightPct}%`, 'of the line in sight', p.sightPct >= 80 ? 0 : p.sightPct >= 50 ? 1 : 2),
      this.stat(p.walkM == null ? '-' : p.walkM <= 2 ? 'On' : `${p.walkM} m`, p.walkM == null ? 'no path on this tile' : p.walkM <= 2 ? 'the path' : 'walk from the path', null));
    this.msg.textContent = `${pickSentence(p)}${far}.`;
    this.hereBtn.disabled = !this.v.editable;
    this.hereBtn.textContent = 'Stand here';
    this.walkTo(p.x, p.z);
  }

  stat(value, label, zone) {
    return el('div', { class: `p3d-st-stat${zone == null ? '' : ` z${zone}`}` }, el('dd', {}, value), el('dt', {}, label));
  }

  // the pilot walks over (or jumps, with reduced motion); the line recolours from where they stand
  walkTo(x, z) {
    const v = this.v, fig = this.figure;
    const to = new THREE.Vector3(x, v.groundAt(x, z), z);
    const from = fig.visible ? fig.position.clone() : to.clone().add(new THREE.Vector3(0, 30, 0));
    fig.visible = true;
    if (x || z) fig.rotation.y = Math.atan2(x, z);          // facing the middle of the spot
    cancelAnimationFrame(this.walkRaf);
    const dur = this.reduced ? 0 : 480, t0 = performance.now();
    const step = (now) => {
      if (!this.on) return;
      const k = dur ? ease(Math.min(1, (now - t0) / dur)) : 1;
      fig.position.lerpVectors(from, to, k);
      v.render();
      if (k < 1) this.walkRaf = requestAnimationFrame(step);
    };
    this.walkRaf = requestAnimationFrame(step);
    v.standPilot = { x, z, y: v.groundAt(x, z) + 1.7 };
    v.planner?.moveTo(x, z);
    v.colourLine();
  }

  standHere() {
    const p = this.picks[this.sel];
    if (!p || !this.v.standHere(p.x, p.z)) return;
    this.hereBtn.disabled = true;
    this.hereBtn.textContent = 'Take-off moved';
    this.msg.textContent = 'Your line now takes off here. It’s kept on this device as your line for this spot.';
    this.v.standPilot = { x: p.x, z: p.z, y: this.v.groundAt(p.x, p.z) + 1.7 };
    this.v.colourLine();
  }

  // pins follow the camera (called after every render)
  frame() {
    if (!this.on || !this.picks?.length || !this.pins) return;
    const v = this.v, c = v.canvas, w = c.clientWidth, h = c.clientHeight, q = new THREE.Vector3();
    [...this.pins.children].forEach((b, i) => {
      const p = this.picks[i];
      q.set(p.x, v.groundAt(p.x, p.z) + 1, p.z).project(v.camera);
      b.style.transform = `translate(${((q.x + 1) / 2 * w).toFixed(1)}px, ${((1 - q.y) / 2 * h).toFixed(1)}px)`;
      b.style.visibility = q.z > 1 ? 'hidden' : '';
    });
  }
}

export { LIME };
