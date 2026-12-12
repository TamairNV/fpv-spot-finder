// "Edit line": drag the moves of a line about in the 3D view and watch it re-fly as you go.
// Handles are real buttons laid over the canvas, so they work with a finger, a mouse or the keyboard.
import * as THREE from 'three';
import { el } from './util.js';
import { svgMarkup } from './icons.js';
import { MOVE_COLOUR, KIND_NAME } from './lineplan.js';
import { trickName } from './movecards.js';
import * as L from './lineedit.js';

const HINT = 'Drag a number to move it. Tap one to change it.';
const ASK = { point: 'Tap where you want to fly', gap: 'Tap one of the pink rings', power_loop: 'Tap a tree. The ringed ones have room all round.' };
const NO = { gap: 'No gap there. Put it on a pink ring.', tree: 'No tree there. Put it on a tree.', full: `That's the most moves a line can have (${L.MAX_MOVES})` };
const SLOW_BUILD_MS = 24;

export class LineEditor {
  // view: the Preview3D. line: an editable line. onDone(line, {watch}), onShare(line) -> Promise<string>
  constructor(view, { line, original, onChange, onDone, onShare }) {
    this.v = view;
    this.line = line;
    this.first = JSON.stringify(original);
    this.onChange = onChange;
    this.onDone = onDone;
    this.onShare = onShare;
    this.undoStack = [];
    this.redoStack = [];
    this.sel = -1;
    this.adding = null;
    this.drag = null;
    this.problems = [];
    this.buildMs = 0;
    this.ray = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this.plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.tmp = new THREE.Vector3();
    this.env = {
      gaps: view.spot.gaps_list,
      trees: view.spot.lone_list,
      half: view.half,
      treeH: (dx, dy) => { const k = view.idx(dx, -dy); return k >= 0 && view.cls[k] === 4 ? view.h[k] : 0; },
    };
    this.buildDom();
    this.onTapDown = (e) => { this.tap = e.button > 0 ? null : { x: e.clientX, y: e.clientY, id: e.pointerId }; };
    this.onTapUp = (e) => {
      const d = this.tap;
      this.tap = null;
      if (!d || d.id !== e.pointerId || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) return;
      if (this.adding) this.addAt(e.clientX, e.clientY);
      else this.select(-1);
    };
    view.canvas.addEventListener('pointerdown', this.onTapDown);
    view.canvas.addEventListener('pointerup', this.onTapUp);
    this.apply();
    this.lookDown();
  }

  // ---------- DOM

  buildDom() {
    const btn = (label, onclick, attrs = {}) => el('button', { type: 'button', class: 'p3d-ed-btn', onclick, ...attrs }, label);
    const icon = (name, label, onclick) => el('button', { type: 'button', class: 'p3d-ed-btn ico', 'aria-label': label, title: label, html: svgMarkup(name), onclick });
    this.goals = el('div', { class: 'p3d-ed-goals', 'aria-hidden': 'true' });
    this.dots = el('div', { class: 'p3d-ed-dots' });
    this.layer = el('div', { class: 'p3d-ed-layer' }, this.goals, this.dots);
    this.goalAt = [];
    this.stats = el('span', { class: 'p3d-ed-stats' });
    this.undoBtn = icon('rotl', 'Undo', () => this.undo());
    this.redoBtn = icon('rotr', 'Redo', () => this.redo());
    this.msg = el('div', { class: 'p3d-ed-msg', role: 'status', 'aria-live': 'polite' });
    this.row = el('div', { class: 'p3d-ed-row' });
    this.resetBtn = btn('Start again', () => { this.commit(JSON.parse(this.first)); this.select(-1); });
    this.shareBtn = btn('Share link', () => this.share());
    this.panel = el('div', { class: 'p3d-ed', role: 'region', 'aria-label': 'Edit line' },
      el('div', { class: 'p3d-ed-head' }, el('b', {}, 'Your line'), this.stats, this.undoBtn, this.redoBtn),
      this.msg, this.row,
      el('div', { class: 'p3d-ed-foot' }, this.resetBtn, this.shareBtn,
        btn('Done', () => this.finish(false)),
        btn('Watch', () => this.finish(true), { class: 'p3d-ed-btn primary' })));
    this.btn = btn;
    this.v.stage.append(this.layer, this.panel);
  }

  syncRow() {
    const { btn } = this, m = this.line.moves[this.sel];
    if (this.adding) {
      this.row.replaceChildren(btn('Cancel', () => this.setAdding(null)));
      return;
    }
    if (!m) {
      const on = (t, label, ok, why) => btn(label, () => this.setAdding(t), ok ? {} : { disabled: true, title: why });
      const half = this.v.half, inTile = (a, i) => Math.abs(a[i]) < half && Math.abs(a[i + 1]) < half;
      this.row.replaceChildren(
        el('span', { class: 'p3d-ed-lbl' }, 'Add'),
        on('point', 'Waypoint', true),
        on('gap', 'Gap', (this.env.gaps || []).some((g) => inTile(g, 4) && Number.isFinite(g[6])), 'No gaps found at this spot'),
        on('power_loop', 'Tree move', true));
      return;
    }
    const kids = [], trick = L.trickOf(m), on = L.onOf(m), i = this.sel;
    if (on !== 'ground') {
      kids.push(...Object.entries(L.TRICK).filter(([, t]) => t.on === on).map(([k, t]) => btn(
        trickName({ trick: k, name: t.name }, this.v.profile),
        () => this.commit(L.setTrick(this.line, i, k)),
        { class: `p3d-ed-btn${k === trick ? ' on' : ''}`, 'aria-pressed': String(k === trick) })));
    } else if (!L.xOf(m)?.from) {
      const y = L.xOf(m)?.y ?? 2, step = (d) => () => this.commit(L.setHeight(this.line, i, y + d));
      kids.push(el('span', { class: 'p3d-ed-lbl' }, 'Height'),
        btn('−', step(y > 10 ? -2 : -1), { 'aria-label': 'Lower' }), el('b', { class: 'p3d-ed-h' }, `${Math.round(y)} m`),
        btn('+', step(y >= 10 ? 2 : 1), { 'aria-label': 'Higher' }));
    }
    if (L.canFlip(m)) kids.push(btn('Other way', () => this.commit(L.flip(this.line, i))));
    const shift = (by) => () => { const r = L.reorderMove(this.line, i, by); if (r) { this.sel = r.i; this.commit(r.line); } };
    kids.push(btn('Earlier', shift(-1), i === 0 ? { disabled: true } : {}), btn('Later', shift(1), i === this.line.moves.length - 1 ? { disabled: true } : {}),
      btn('Remove', () => this.remove(i), { class: 'p3d-ed-btn bad' }));
    this.row.replaceChildren(...kids);
  }

  say(text, bad = false) {
    this.msg.textContent = text;
    this.msg.classList.toggle('bad', bad);
  }

  syncMsg() {
    if (this.adding) return this.say(ASK[this.adding]);
    if (!this.line.moves.length) return this.say('Nothing to fly yet. Add a waypoint, a gap or a tree move.');
    const p = this.problems.find((q) => q.i === this.sel) || this.problems[0];
    if (p) return this.say(`${p.i + 1}. ${p.text}`, true);
    const m = this.line.moves[this.sel];
    return this.say(m ? `${this.sel + 1}. ${this.nameOf(m)}` : HINT);
  }

  nameOf(m) {
    return trickName(L.xOf(m), this.v.profile) || KIND_NAME[m[0]] || m[0];
  }

  // One handle per move plus the take-off; kept between rebuilds so a drag never loses its element.
  syncHandles() {
    const want = this.line.moves.length + 1;
    // while placing a new move, taps go through the handles to the 3D view: a waypoint can sit on a tree that already has a move
    this.dots.classList.toggle('adding', Boolean(this.adding));
    while (this.dots.children.length > want) this.dots.lastChild.remove();
    while (this.dots.children.length < want) this.dots.append(this.makeHandle(this.dots.children.length - 1));
    [...this.dots.children].forEach((h, k) => {
      const i = k - 1, m = this.line.moves[i];
      const colour = m ? MOVE_COLOUR[L.trickOf(m)] || '#38bdf8' : '#c6ff33';
      h.style.setProperty('--tk', colour);
      h.firstChild.textContent = m ? i + 1 : 'T';
      h.setAttribute('aria-label', m ? `Move ${i + 1}, ${this.nameOf(m)}. Arrow keys move it.` : 'Take-off. Arrow keys move it.');
      h.classList.toggle('on', i === this.sel && i >= 0);
      h.classList.toggle('warn', i >= 0 && this.problems.some((p) => p.i === i));
    });
  }

  makeHandle(i) {
    const h = el('button', { type: 'button', class: 'p3d-ed-dot' }, el('span', {}));
    h.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || this.drag) return;
      e.preventDefault();
      h.focus({ preventScroll: true });
      h.setPointerCapture(e.pointerId);
      const p = this.posOf(i);
      this.plane.constant = -p.y;
      const s = this.toScreen(p);
      const r = this.v.canvas.getBoundingClientRect();
      this.drag = { i, id: e.pointerId, x: e.clientX, y: e.clientY, ox: s.x + r.left - e.clientX, oy: s.y + r.top - e.clientY, from: this.line, moved: false };
    });
    h.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d || e.pointerId !== d.id) return;
      if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
      d.moved = true;
      if (i >= 0) this.showGoals(L.onOf(d.from.moves[i]));
      h.classList.add('drag');
      d.at = [e.clientX + d.ox, e.clientY + d.oy];
      // the handle stays under the finger even when the line takes a moment to catch up
      const r = this.v.canvas.getBoundingClientRect();
      h.style.transform = `translate(${(d.at[0] - r.left).toFixed(1)}px, ${(d.at[1] - r.top).toFixed(1)}px)`;
      this.queueDrag();
    });
    const up = (e) => {
      const d = this.drag;
      if (!d || e.pointerId !== d.id) return;
      clearTimeout(this.dragTimer);
      cancelAnimationFrame(this.dragRaf);
      this.dragTimer = this.dragRaf = null;
      if (d.moved && d.at && e.type !== 'pointercancel') this.dragTo();
      this.drag = null;
      this.showGoals(null);
      h.classList.remove('drag', 'no');
      if (!d.moved) { if (i >= 0) this.select(this.sel === i ? -1 : i); return; }
      const next = e.type === 'pointercancel' ? d.from : this.line;
      this.line = d.from;
      if (i >= 0) this.sel = i;
      if (next === d.from) { this.apply(); if (d.refused) this.say(d.refused, true); } else this.commit(next);
    };
    h.addEventListener('pointerup', up);
    h.addEventListener('pointercancel', up);
    h.addEventListener('click', (e) => { if (e.detail === 0 && i >= 0) this.select(this.sel === i ? -1 : i); });
    h.addEventListener('keydown', (e) => {
      const k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      if ((e.key === 'Delete' || e.key === 'Backspace') && i >= 0) { e.preventDefault(); this.remove(i); return; }
      if (!k) return;
      e.preventDefault();
      e.stopPropagation();
      const [dx, dy] = i < 0 ? this.line.takeoff : [this.line.moves[i][3], this.line.moves[i][4]];
      // moves that snap need a longer reach to get to the next gap or tree
      const on = i < 0 ? 'ground' : L.onOf(this.line.moves[i]), st = e.shiftKey ? 5 : 1;
      let next = null;
      for (const reach of on === 'ground' ? [st] : [15, 25, 40, 60]) {
        next = this.moved(this.line, i, dx + k[0] * reach, dy + k[1] * reach);
        if (next && next !== this.line) break;
      }
      if (next && next !== this.line) this.commit(next);
    });
    return h;
  }

  // ---------- geometry

  posOf(i) {
    const v = this.v, m = this.line.moves[i];
    const [dx, dy] = m ? [m[3], m[4]] : this.line.takeoff;
    const x = dx, z = -dy, x6 = L.xOf(m), g = v.groundAt(x, z);
    const up = !m ? 0.5 : x6?.tree ? x6.tree[2] : x6?.y ?? (x6?.axis ? Math.min(4, (x6.h || 6) * 0.45) : 2);
    return this.tmp.set(x, g + up, z);
  }

  toScreen(p) {
    const q = p.clone().project(this.v.camera), c = this.v.canvas;
    return { x: (q.x + 1) / 2 * c.clientWidth, y: (1 - q.y) / 2 * c.clientHeight, behind: q.z > 1 };
  }

  aim(cx, cy) {
    const r = this.v.canvas.getBoundingClientRect();
    this.ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(this.ndc, this.v.camera);
  }

  frame() {
    const put = (h, p) => {
      const s = this.toScreen(p);
      h.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px)`;
      h.style.visibility = s.behind ? 'hidden' : '';
    };
    const held = this.drag?.moved ? this.drag.i + 1 : -1;
    [...this.dots.children].forEach((h, k) => { if (k !== held) put(h, this.posOf(k - 1)); });
    [...this.goals.children].forEach((h, k) => put(h, this.goalAt[k]));
  }

  // Rings on everything a gap or tree move can go on (hoops are edge-on, so hard to see, from above)
  showGoals(on) {
    if (this.goalsOn === on) return;
    this.goalsOn = on;
    const { v, env } = this, lim = v.half - 1, at = [];
    const add = (dx, dy, up) => { if (Math.abs(dx) < lim && Math.abs(dy) < lim) at.push(new THREE.Vector3(dx, v.groundAt(dx, -dy) + up, -dy)); };
    if (on === 'gap') for (const g of env.gaps || []) { if (Number.isFinite(g[6])) add(g[4], g[5], Math.min(4, (g[3] || 6) * 0.45)); }
    if (on === 'tree') for (const t of env.trees || []) { if (t[2] >= 6) add(t[3], t[4], t[2]); }
    this.goalAt = at;
    this.goals.style.setProperty('--tk', on === 'gap' ? '#ff3b7f' : '#ffb800');
    this.goals.replaceChildren(...at.map(() => el('i')));
    this.frame();
  }

  lookDown() {
    const v = this.v, pts = [this.line.takeoff, ...this.line.moves.map((m) => [m[3], m[4]])];
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const w = Math.max(60, Math.max(...xs) - Math.min(...xs)) + 40, h = Math.max(60, Math.max(...ys) - Math.min(...ys)) + 40;
    const cam = v.camera, t = Math.tan(cam.fov * Math.PI / 360);
    // the panel covers the bottom: fit the line into what's left above it
    const free = Math.max(0.35, 1 - this.panel.offsetHeight / Math.max(1, v.canvas.clientHeight));
    const dist = Math.min(600, Math.max(h / (2 * t * free), w / (2 * t * cam.aspect)) * 1.1);
    const g = v.groundAt(cx, -cy), shift = dist * t * (1 - free);
    v.controls.target.set(cx, g, -cy + shift);
    cam.up.set(0, 1, 0);
    cam.position.set(cx, g + dist, -cy + shift + dist * 0.12);
    v.controls.update();
    v.render();
  }

  // ---------- edits

  moved(line, i, dx, dy) {
    return i < 0 ? L.moveTakeoff(line, dx, dy, this.env) : L.moveTo(line, i, dx, dy, this.env);
  }

  queueDrag() {
    if (this.dragRaf || this.dragTimer) return;
    // one rebuild a frame where that's cheap; on a slow phone, a few a second
    const run = () => { this.dragRaf = this.dragTimer = null; this.dragTo(); };
    if (this.buildMs < SLOW_BUILD_MS) this.dragRaf = requestAnimationFrame(run);
    else this.dragTimer = setTimeout(run, Math.min(300, this.buildMs * 2));
  }

  dragTo() {
    const d = this.drag;
    if (!d?.at) return;
    this.aim(...d.at);
    const hit = this.ray.ray.intersectPlane(this.plane, this.tmp.clone());
    if (!hit) return;
    const next = this.moved(d.from, d.i, hit.x, -hit.z);
    this.dots.children[d.i + 1]?.classList.toggle('no', !next);
    d.refused = next ? null : NO[L.onOf(d.from.moves[d.i])];
    if (!next) return this.say(d.refused, true);
    if (next === this.line) return undefined;
    this.line = next;
    return this.apply();
  }

  setAdding(t) {
    if (t && this.line.moves.length >= L.MAX_MOVES) return this.say(NO.full, true);
    this.adding = t;
    this.sel = -1;
    this.showGoals(t ? L.TRICK[t].on : null);
    this.v.canvas.style.cursor = t ? 'crosshair' : '';
    this.syncHandles();
    this.syncRow();
    return this.syncMsg();
  }

  addAt(cx, cy) {
    this.aim(cx, cy);
    let hit = this.v.terrainMesh && this.ray.intersectObject(this.v.terrainMesh, false)[0]?.point;
    if (!hit) {
      this.plane.constant = -this.v.groundAt(0, 0);
      hit = this.ray.ray.intersectPlane(this.plane, this.tmp.clone());
    }
    if (!hit) return;
    const r = L.addMove(this.line, this.adding, hit.x, -hit.z, this.env);
    if (!r) { this.say(NO[L.TRICK[this.adding].on] || ASK[this.adding], true); return; }
    this.adding = null;
    this.showGoals(null);
    this.v.canvas.style.cursor = '';
    this.sel = r.i;
    this.commit(r.line);
  }

  remove(i) {
    this.sel = -1;
    this.commit(L.removeMove(this.line, i));
    (this.dots.children[Math.min(i + 1, this.line.moves.length)] || this.undoBtn).focus({ preventScroll: true });
  }

  select(i) {
    this.sel = i;
    this.syncHandles();
    this.syncRow();
    this.syncMsg();
  }

  commit(next) {
    if (!next || next === this.line) return;
    this.undoStack.push(this.line);
    if (this.undoStack.length > 60) this.undoStack.shift();
    this.redoStack = [];
    this.line = next;
    this.apply();
    this.onChange?.(this.line);
  }

  step(from, to) {
    if (!from.length) return;
    to.push(this.line);
    this.line = from.pop();
    this.sel = -1;
    this.apply();
    this.onChange?.(this.line);
  }

  undo() { this.step(this.undoStack, this.redoStack); }
  redo() { this.step(this.redoStack, this.undoStack); }

  // re-plan and re-fly the line, then refresh everything that shows it
  apply() {
    const t0 = performance.now(), v = this.v;
    const solved = v.showEdited(this.line);
    this.problems = solved ? L.lineProblems(this.line, solved.fp, {
      gates: solved.plan.moves.filter((m) => m.gate).map((m) => ({ centre: m.gate.centre, moveIdx: m.idx })),
      groundAt: (x, z) => v.groundAt(x, z),
      topAt: (x, z, y) => v.topAt(x, z, y),
      canInvert: v.profile === 'freestyle5',
      slowMs: v.profile === 'freestyle5' ? 1.5 : 0.8,
    }) : [];
    this.buildMs = performance.now() - t0;
    const n = this.line.moves.length, s = solved ? solved.fp.totalTime : 0;
    this.stats.textContent = solved
      ? `${n} move${n === 1 ? '' : 's'} · ${Math.round(solved.fp.totalLength)} m · ${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
      : '';
    this.undoBtn.disabled = !this.undoStack.length;
    this.redoBtn.disabled = !this.redoStack.length;
    this.resetBtn.disabled = JSON.stringify(this.line) === this.first;
    this.shareBtn.disabled = !n;
    this.syncHandles();
    if (!this.drag) this.syncRow();
    this.syncMsg();
    this.frame();
    v.render();
  }

  async share() {
    const text = await this.onShare?.(this.line);
    if (text && this.layer.isConnected) this.say(text);
  }

  finish(watch) {
    this.onDone(this.line, { watch: watch && this.line.moves.length > 0 });
  }

  dispose() {
    clearTimeout(this.dragTimer);
    cancelAnimationFrame(this.dragRaf);
    this.drag = null;
    this.v.canvas.removeEventListener('pointerdown', this.onTapDown);
    this.v.canvas.removeEventListener('pointerup', this.onTapUp);
    this.v.canvas.style.cursor = '';
    this.layer.remove();
    this.panel.remove();
  }
}
