// Watching a flight back: the film (reel.js), the cameras (director.js), and a bar to play it with.
import { el } from '../util.js';
import { svgMarkup } from '../icons.js';
import { Director } from './director.js';
import { doppler } from './sound.js';

const CAMS = [['film', 'Film crew'], ['chase', 'Chase'], ['goggles', 'Goggles']], SPEEDS = [1, 0.5, 0.25], EARLY = 0.6;
export const CLIP_S = 30;          // a video
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export class Replay {
  constructor(sim, reel) {
    this.sim = sim; this.reel = reel; this.t = 0; this.playing = true; this.speed = 1; this.camera = 'film';
    this.was = { quad: sim.quad, view: sim.view, exposure: sim.exposure };
    // the same quad to everything that draws it, but where the film says it was
    this.quad = Object.assign(Object.create(sim.quad), { p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], n: [0, 0, 0, 0], cmd: { climb: null, throttle: 0 }, crashed: null, turnAt: null });
    this.eye = {}; this.look = {};
    this.build();
    this.seek(0);
  }

  build() {
    const b = (icon, label, fn) => el('button', { class: 'p3d-pill', title: label, 'aria-label': label, html: icon, onclick: fn });
    this.playBtn = b('', 'Play or pause (Space)', () => this.toggle());
    this.bar = el('input', { type: 'range', min: '0', max: String(this.reel.length), step: '0.02', value: '0', 'aria-label': 'Where in the flight', oninput: () => this.seek(Number(this.bar.value)) });
    this.time = el('span', { class: 'sim-reel-t' });
    this.slow = el('button', { class: 'p3d-pill', title: 'Slow motion (S)', onclick: () => this.slower() });
    this.cam = el('button', { class: 'p3d-pill', title: 'Another camera (V)', onclick: () => this.nextCam() });
    this.root = el('div', { class: 'sim-reel', role: 'group', 'aria-label': 'Replay' }, this.playBtn, this.bar, this.time, this.slow, this.cam,
      this.saveBtn = el('button', { class: 'p3d-pill', title: `Save ${CLIP_S} seconds from here as a video`, html: `${svgMarkup('camera')}<span>Save video</span>`, 'aria-expanded': 'false', onclick: () => this.askShape() }),
      this.photoBtn = el('button', { class: 'p3d-pill', title: 'Save this picture (P)', html: `${svgMarkup('camera')}<span>Photo</span>`, onclick: () => this.photo() }),
      el('button', { class: 'p3d-pill', title: 'Back to the menu (Esc)', onclick: () => this.sim.endReplay() }, 'Done'));
    this.labels();
  }

  labels() {
    if (this.playing) this.sim.sound?.resume(); else this.sim.sound?.hush();
    this.playBtn.innerHTML = svgMarkup(this.playing ? 'pause' : 'play');
    this.slow.textContent = `${{ 1: '1', 0.5: '\u00bd', 0.25: '\u00bc' }[this.speed]}\u00d7`;
    this.slow.setAttribute('aria-label', `Speed ${this.speed}. Slow motion`);
    this.cam.innerHTML = `${svgMarkup('camera')}<span>${CAMS.find(([k]) => k === this.camera)[1]}</span>`;
  }

  toggle(on = !this.playing) { if (on && this.t >= this.reel.length) this.seek(0); this.playing = on; this.labels(); }
  slower() { this.speed = SPEEDS[(SPEEDS.indexOf(this.speed) + 1) % SPEEDS.length]; this.labels(); }
  nextCam() { this.setCam(CAMS[(CAMS.findIndex(([k]) => k === this.camera) + 1) % CAMS.length][0]); }
  setCam(k) { this.camera = k; this.sim.setView(k === 'goggles' ? 'goggles' : 'chase'); this.labels(); }
  seek(t) { this.t = Math.min(this.reel.length, Math.max(0, t)); this.shotAt = null; this.sim.chase = this.sim.off = null; this.reel.at(this.t, this.quad).updateBasis(); this.show(); }
  show() {
    this.bar.value = String(this.t);
    const s = `${clock(this.t)} / ${clock(this.reel.length)}`; if (this.time.textContent !== s) { this.time.textContent = s; this.bar.setAttribute('aria-valuetext', clock(this.t)); }
  }

  // Tall for a phone, wide for a screen
  askShape() {
    if (this.shape) { this.shape.remove(); this.shape = null; this.saveBtn.setAttribute('aria-expanded', 'false'); return; }
    const pick = (label, wide) => el('button', { class: 'p3d-pill', onclick: () => { this.askShape(); this.saveBtn.focus({ preventScroll: true }); this.save(wide); } }, label);
    this.toggle(false);
    this.shape = el('div', { class: 'sim-shape' }, el('span', {}, this.reel.length > CLIP_S + 0.5 ? `${CLIP_S} seconds, from ${clock(Math.min(this.t, this.reel.length - CLIP_S))}` : 'The whole flight'), pick('Tall', false), pick('Wide', true));
    this.saveBtn.setAttribute('aria-expanded', 'true');
    this.root.append(this.shape);
    this.shape.querySelector('button').focus({ preventScroll: true });
  }

  async save(wide) {
    if (this.panel) return;
    const job = this.panel = { close: () => { this.panel = null; } };
    try {
      const { saveReplay } = await import('./replayvideo.js');
      if (this.panel !== job || this.sim.replay !== this) return;
      this.panel = saveReplay(this.sim, this, { wide, onClose: () => { this.panel = null; } });
    } catch (e) { console.warn('replay video', e); this.panel = null; this.saveBtn.lastChild.textContent = 'Couldn\u2019t load, try again'; }
  }

  /** The picture on screen, large */
  async photo() {
    if (this.panel || this.snapping) return;
    this.snapping = true;
    const tell = (t) => { const s = this.photoBtn.lastChild; s.textContent = t; clearTimeout(this.told); this.told = setTimeout(() => { s.textContent = 'Photo'; }, 2600); };
    try {
      const { takePhoto } = await import('./photo.js'), { p } = this.sim;
      if (this.sim.replay !== this) return;
      const got = await takePhoto(this.sim, () => this.draw(0, performance.now()), p.spotName || p.spot?.title || '');
      if (got) tell(got === 'saved' ? 'Saved' : 'Shared');
    } catch (e) { console.warn('photo', e); tell('Didn\u2019t work'); } finally { this.snapping = false; }
  }

  end() { this.panel?.close(); this.root.remove(); }

  key(e, down) {
    if (this.panel) { if (down && e.key === 'Escape') { this.panel.close(); return true; } return false; }
    const onBar = e.target === this.bar;
    if (!down) return false;
    if (e.key === 'Escape') { if (this.shape) { this.askShape(); this.saveBtn.focus(); } else this.sim.endReplay(); }
    else if (e.code === 'Space' && e.target?.tagName !== 'BUTTON') { if (!e.repeat) this.toggle(); }
    else if (e.code === 'KeyV') { if (!e.repeat) this.nextCam(); }
    else if (e.code === 'KeyP') { if (!e.repeat) this.photo(); }
    else if (e.code === 'KeyS') { if (!e.repeat) this.slower(); }
    else if (!onBar && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) this.seek(this.t + (e.code === 'ArrowLeft' ? -3 : 3));
    else return false;
    return true;
  }

  /** One picture. ready: the map here is loaded */
  frame(dt, now, ready) {
    const go = this.playing && ready;
    if (go) {
      this.t += dt * this.speed;
      if (this.t >= this.reel.length) { this.t = this.reel.length; this.playing = false; this.labels(); }
      this.put(this.t); this.show();
    }
    if (this.playing) this.hear();
    this.draw(go ? dt * this.speed : 0, now);
  }

  hear() {
    const { sim, quad: q } = this, cam = sim.cam.position;
    const near = this.camera === 'goggles' ? 1 : Math.min(1, 6 / Math.max(3, Math.hypot(q.p[0] - cam.x, q.p[1] - cam.y, q.p[2] - cam.z)));
    const standing = this.camera === 'film' && this.director?.shot(this.t).kind === 'stand';
    sim.sound?.update(q.n, q.speed, near, (standing ? doppler(q.p, q.v, cam) : 1) * this.speed ** 0.4);          // slower, so lower
    sim.sound?.passing(0, 4, 0, q.speed);          // whatever it was next to when you stopped isn't here
  }

  /** How fast time goes by in the film just now */
  get pace() { return this.playing ? this.speed : 0; }

  put(t) { this.t = t; this.reel.at(t, this.quad).updateBasis(); }

  /** dt: how much later in the flight than the last picture */
  draw(dt, now) {
    const { sim } = this;
    sim.placeModel(dt);
    sim.grass.mesh.visible = sim.grassy;
    if (this.camera === 'goggles') { sim.goggleFrame(now / 1000, dt || 0.016); return; }
    if (this.camera === 'chase') { sim.outsideFrame(dt); return; }
    this.director ||= new Director(this.reel, sim.world, sim.spec.arm[0] * 3);
    const { eye, look } = this, { cam, p } = sim, v = sim.viewSize();
    cam.fov = this.director.frame(this.t, eye, look);
    cam.aspect = v.w / v.h;
    cam.position.set(eye.x, eye.y, eye.z);
    cam.lookAt(look.x, look.y, look.z);
    cam.updateProjectionMatrix();
    if (sim.grassy) sim.grass.update(cam.position);
    sim.followLine(cam);
    p.sceneMeshes?.setResolution(v.w, v.h);
    sim.outside(cam, 1.22);
  }
}

/** Is there enough to be worth watching? */
export const worthWatching = (reel) => reel.length > EARLY;
