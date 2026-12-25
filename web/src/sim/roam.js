// Look around without flying: drag, scroll and glide over the map like in a map viewer, and take off from wherever you are.
import * as THREE from 'three';
import { el } from '../util.js';
import { svgMarkup } from '../icons.js';
import { RoamMove, FAR, padWant } from './roammove.js';
import { host, nearestTo, writeLook } from '../simplaces.js';

const FOV = 55, UPRIGHT = 76, KEYS = { KeyW: ['ahead', 1], ArrowUp: ['ahead', 1], KeyS: ['ahead', -1], ArrowDown: ['ahead', -1], KeyD: ['right', 1], ArrowRight: ['right', 1], KeyA: ['right', -1], ArrowLeft: ['right', -1], KeyE: ['up', 1], PageUp: ['up', 1], KeyQ: ['up', -1], PageDown: ['up', -1] };
const TAP_PX = 7, TWICE_MS = 380;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class Roam {
  constructor(sim, eye, look) {
    this.sim = sim; this.was = { state: sim.state, view: sim.view };
    const d = [look.x - eye.x, look.y - eye.y, look.z - eye.z];
    this.move = new RoamMove([eye.x, eye.y, eye.z], Math.atan2(-d[0], -d[2]), clamp(Math.atan2(d[1], Math.hypot(d[0], d[2])), -1.2, 0.3));
    this.keys = new Set(); this.touches = new Map(); this.aimIn = 0;
    this.build();
  }

  get p() { return this.move.p; }

  build() {
    const touch = matchMedia('(pointer: coarse)').matches;
    this.area = el('div', { class: 'sim-roam', 'aria-hidden': 'true' });
    const on = (k, f) => this.area.addEventListener(k, f, { passive: false });
    on('pointerdown', (e) => this.press(e)); on('pointermove', (e) => this.drag(e)); on('pointerup', (e) => this.lift(e)); on('pointercancel', (e) => this.lift(e, true));
    on('wheel', (e) => this.wheel(e)); on('contextmenu', (e) => e.preventDefault());
    this.takeBtn = this.sim.eyes ? el('button', { hidden: true }) : el('button', { class: 'sim-roam-go', onclick: () => this.sim.takeOffHere() }, 'Take off here');
    this.root = el('div', { class: 'sim-reel sim-roam-bar', role: 'group', 'aria-label': 'Look around' },
      el('p', {}, touch ? 'Drag to look, pinch to move, tap twice to go there.' : 'Drag to look, scroll to move, double-click to go there. W A S D to glide, E and Q for up and down.'),
      this.takeBtn, ...(this.sim.country ? [el('button', { class: 'p3d-pill', title: 'Map (M)', html: `${svgMarkup('pin')}<span>Map</span>`, onclick: () => this.map() })] : []),
      this.photoBtn = el('button', { class: 'p3d-pill', title: 'Save a photo (P)', html: `${svgMarkup('camera')}<span>Photo</span>`, onclick: () => this.photo() }),
      ...(this.sim.linkable ? [this.linkBtn = el('button', { class: 'p3d-pill', title: 'A link to exactly this view', html: `${svgMarkup('share')}<span>Share view</span>`, onclick: () => this.link() })] : []), el('button', { class: 'p3d-pill', title: this.sim.eyes ? 'Close' : 'Back to the menu (Esc)', html: this.sim.eyes ? `${svgMarkup('close')}<span>Close</span>` : `${svgMarkup('back')}<span>Menu</span>`, onclick: () => this.sim.endRoam() }));
    const g = new THREE.RingGeometry(1.35, 1.75, 48).rotateX(-Math.PI / 2);
    this.ring = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xc6f432, transparent: true, opacity: 0.9, depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
    this.ring.renderOrder = 20; this.ring.visible = false;
    this.sim.p.scene.add(this.ring);
  }

  end() { this.root.remove(); this.area.remove(); this.ring.removeFromParent(); this.ring.geometry.dispose(); this.ring.material.dispose(); }

  // ---------- hands

  // up and down; an upright phone sees too little to the sides with the same
  get fov() { const r = this.area.getBoundingClientRect(); return r.height > r.width ? UPRIGHT : FOV; }

  // a point of the picture as tangents from its middle
  at(x, y) { const r = this.area.getBoundingClientRect(), t = Math.tan((this.fov * Math.PI) / 360) / (r.height / 2 || 1); return [(x - r.left - r.width / 2) * t, (y - r.top - r.height / 2) * t, t]; }

  press(e) {
    e.preventDefault();
    try { this.area.setPointerCapture(e.pointerId); } catch { /* already up again */ }
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touches.size === 1) this.went = 0; else { this.went = 1e9; const n = this.pinch(); this.span = this.reach(this.move.dir(...this.at(n.x, n.y))); }          // two fingers are never a tap
    this.area.classList.add('held');
  }

  drag(e) {
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    const was = this.pinch(), dx = e.clientX - t.x, dy = e.clientY - t.y;
    t.x = e.clientX; t.y = e.clientY;
    const now = this.pinch(), k = this.at(0, 0)[2];
    if (!now) { this.went += Math.abs(dx) + Math.abs(dy); this.move.turn(dx * k, dy * k); return; }          // the place under the pointer stays under it
    // twice as far apart: half the way there
    const d = this.move.dir(...this.at(now.x, now.y)), f = clamp(was.d / Math.max(20, now.d), 0.5, 1.5), m = this.span;
    this.move.along(d, m * (1 - f));
    this.span = clamp(m * f, 6, 900);
    const s = (m * k), c = Math.cos(this.move.yaw), q = Math.sin(this.move.yaw), px = -(now.x - was.x) * s, pz = -(now.y - was.y) * s;
    this.move.along([c * px + q * pz, 0, -q * px + c * pz], 1);
  }

  pinch() { const [a, b] = this.touches.values(); return b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) } : null; }

  lift(e, off = false) {
    if (!this.touches.delete(e.pointerId) || this.touches.size) return;
    this.area.classList.remove('held');
    if (off || this.went > TAP_PX) { this.tap = null; return; }
    const now = performance.now(), t = this.tap;
    if (t && now - t.t < TWICE_MS && Math.hypot(t.x - e.clientX, t.y - e.clientY) < 24) { this.tap = null; this.move.goTo(this.sim.world, this.move.dir(...this.at(e.clientX, e.clientY))); }
    else this.tap = { t: now, x: e.clientX, y: e.clientY };
  }

  reach(d) { return clamp(this.move.aim(this.sim.world, d)?.m ?? FAR, 6, 900); }

  wheel(e) {
    e.preventDefault();
    const d = this.move.dir(...this.at(e.clientX, e.clientY)), y = clamp(e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1), -240, 240) * (e.ctrlKey ? 5 : 1);          // ctrl: a pinch on a trackpad
    if (!this.span || performance.now() - this.spanAt > 220) this.span = this.reach(d);          // one measure for one turn of the wheel
    this.spanAt = performance.now();
    this.move.along(d, -this.span * 0.0016 * clamp(y, -300, 300));
    this.span *= 1 + 0.0016 * clamp(y, -300, 300);
  }

  key(e, down) {
    if (e.key === 'Shift') { this.fast = down; return false; }
    if (KEYS[e.code]) { if (down) this.keys.add(e.code); else this.keys.delete(e.code); return true; }
    if (!down) return false;
    if (e.key === 'Escape') { this.sim.endRoam(); return true; }
    if (e.code === 'KeyP') { if (!e.repeat) this.photo(); return true; }
    if (e.code === 'KeyM' && this.sim.country) { if (!e.repeat) this.map(); return true; }
    return false;
  }

  map() { this.idle(); this.sim.openMap(); }

  // Said on the button itself, for a moment
  tell(btn, text, usual) { const s = btn.lastChild; s.textContent = text; clearTimeout(btn._said); btn._said = setTimeout(() => { s.textContent = usual; }, 2600); }

  // Easting and northing of the simulator's own middle
  get home() { return this.sim.country?.atlas.home || this.sim.p.spot?.preview?.bng; }

  /** The address of exactly this view, by the spot nearest to it */
  url() {
    const [x, y, z] = this.p, [e, n] = this.home, bng = [e + x, n - z], u = new URL(location.href), { features = [] } = host.list?.() || {};
    for (const k of [...u.searchParams.keys()]) if (k !== 'region') u.searchParams.delete(k);
    u.searchParams.set('fly', '1');
    u.searchParams.set('look', writeLook({ bng, up: y - this.sim.world.groundAt(x, z), way: (-this.move.yaw * 180) / Math.PI, tilt: (this.move.pitch * 180) / Math.PI }));
    const near = nearestTo(features, bng)?.p.id, m = /^#([a-z0-9]+)\./.exec(location.hash);
    if (near && m) u.hash = `${m[1]}.${near}`;
    return u.href.replaceAll('%2C', ',');
  }

  async link() {
    if (this.landing) return;
    const url = this.url(), done = (t) => this.tell(this.linkBtn, t, 'Share view');
    if (matchMedia('(pointer: coarse)').matches && navigator.share) { try { await navigator.share({ url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(url); done('Link copied'); } catch { window.prompt('The link to this view', url); }
  }

  /** To a view from a link, as soon as its square is here */
  stand(look) {
    const [e, n] = this.home;
    this.move = new RoamMove([look.bng[0] - e, this.p[1], n - look.bng[1]], (-look.way * Math.PI) / 180, (look.tilt * Math.PI) / 180);
    this.landing = look; this.takeBtn.disabled = true;
  }

  async photo() {
    const { sim } = this, tell = (t) => this.tell(this.photoBtn, t, 'Photo');
    if (this.snapping || this.landing) return;
    this.snapping = true;
    try {
      const { takePhoto } = await import('./photo.js');
      if (sim.roam !== this) return;
      const got = await takePhoto(sim, () => { this.ring.visible = false; this.shoot(0); }, sim.p.spotName || sim.p.spot?.title || '');
      if (got) tell(got === 'saved' ? 'Saved' : 'Shared');
    } catch (e) { console.warn('photo', e); tell('Didn\u2019t work'); } finally { this.snapping = false; }
  }

  /** Over another place, as soon as its squares are here */
  jump(x, z) { this.move = new RoamMove([x, this.p[1], z], this.move.yaw, -0.6); this.landing = true; this.span = this.spot = null; this.ring.visible = false; this.takeBtn.disabled = true; }

  idle() { this.keys.clear(); this.fast = false; this.touches.clear(); this.area.classList.remove('held'); }

  // ---------- the picture

  frame(dt) {
    const { sim, move } = this, { world } = sim, want = { ahead: 0, right: 0, up: 0, fast: this.fast };
    for (const k of this.keys) { const [a, v] = KEYS[k]; want[a] += v; }
    const there = () => (sim.country ? sim.country.footing(move.p[0], move.p[2]) : Math.max(Math.abs(move.p[0]), Math.abs(move.p[2])) < world.half ? 'here' : 'none');
    if (this.landing?.bng && there() === 'here') {
      move.p[1] = world.groundAt(move.p[0], move.p[2]) + this.landing.up; move.clear(world);
      this.landing = false; this.takeBtn.disabled = false;
    } else if (this.landing && there() === 'here') {          // over the place, and back a little so that it's what you see
      this.landing = false; this.takeBtn.disabled = false;
      const g = world.groundAt(move.p[0], move.p[2]);
      move.p[1] = g + 60; const d = move.dir();
      for (let k = 0; k < 9; k++) { const x = move.p[0] - d[0] * 10, z = move.p[2] - d[2] * 10; if (sim.country.footing(x, z) !== 'here') break; move.p[0] = x; move.p[2] = z; }
      move.clear(world);
    }
    if (this.landing) {
      const none = there() === 'none'; this.lost = none ? (this.lost || 0) + dt : 0;
      sim.say(this.lost > 6 ? 'That place couldn\u2019t be loaded. Pick another on the map.' : 'On the way');
      return;
    }
    let pad = null; try { for (const g of navigator.getGamepads?.() || []) pad ||= padWant(g); } catch { /* blocked by the browser */ }
    if (pad) { want.ahead += pad.ahead; want.right += pad.right; want.up += pad.up; want.fast ||= pad.fast; move.turn(pad.turn * dt, pad.tilt * dt); }
    const held = move.step(dt, want, world, sim.country ? (x, z) => sim.country.footing(x, z) : (x, z) => (Math.max(Math.abs(x), Math.abs(z)) < world.half ? 'here' : 'none'));
    sim.say(held === 'coming' ? 'Loading the map there' : held === 'none' ? 'The map stops here' : '');
    if ((this.aimIn -= dt) <= 0) { this.aimIn = 0.08; this.mark(); }
    this.shoot(dt);
  }

  // One picture from where the eye is
  shoot(dt) {
    const { sim, move } = this, { cam, p } = sim, v = sim.viewSize(), [x, y, z] = move.p, d = move.dir();
    cam.fov = this.fov; cam.aspect = v.w / v.h;
    cam.position.set(x, y, z); cam.lookAt(x + d[0], y + d[1], z + d[2]);
    cam.updateProjectionMatrix();
    sim.placeModel(dt);
    sim.grass.mesh.visible = sim.grassy;
    if (sim.grassy) { sim.grass.update(cam.position); sim.grass.around(null); }
    sim.followLine(cam);
    p.sceneMeshes?.setResolution(v.w, v.h);
    sim.outside(cam, 1.3);
  }

  // Where "Take off here" would put you: what's in the middle of the picture, or below you
  mark() {
    const { world } = this.sim, hit = this.move.aim(world, this.move.dir(), 900), g = this.ring, dry = hit && !hit.solid && !Number.isFinite(world.waterAt?.(hit.p[0], hit.p[2]));
    this.spot = dry ? [hit.p[0], hit.p[2]] : [this.p[0], this.p[2]];
    g.visible = Boolean(dry) && !this.sim.eyes;
    if (!g.visible) return;
    const [x, , z] = hit.p, e = 0.8, s = (a, b) => world.groundAt(a, b);
    g.position.set(x, s(x, z) + 0.12, z);
    g.quaternion.setFromUnitVectors(UP, (this.n ||= new THREE.Vector3()).set(s(x - e, z) - s(x + e, z), 2 * e, s(x, z - e) - s(x, z + e)).normalize());
    g.scale.setScalar(Math.max(1, hit.m / 45));          // still to be seen from high up
  }
}
const UP = new THREE.Vector3(0, 1, 0);
