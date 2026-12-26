// The simulator: the spot's own 3D model as a simulator. This file is the loop and the screens; the flying is physics.js, the
// radio radio.js, the picture link.js + analog.js. Loaded on tap from preview3d.js.
import * as THREE from 'three';
import SunCalc from 'suncalc';
import './sim.css';
import { el, store, save } from '../util.js';
import { svgMarkup } from '../icons.js';
import { ANTENNAS, POWERS_MW } from '../signal.js';
import { savedSignalSettings } from '../signal3d.js';
import { QUADS, QUAD_KEYS, quadForProfile } from './quads.js';
import { ratesTab } from './ratestab.js';
import { Quad, STEP } from './physics.js';
import { PadMesh } from './padmesh.js';
import { worldFrom, clearPad, outlook, platform, shutIn } from './simworld.js';
import { Country } from './country.js';
import { host as places, cards, famousCards, KINDS, satTiles } from '../simplaces.js';
import { Pace } from './pace.js';
import { easeDown, steady, under } from './assist.js';
import { Lesson, STEPS, lessonText, openWay } from './lesson.js';
import { pickTour, tourKey, about, TourRun, Beacons } from './tour.js';
import { grain } from './grain.js';
import { uGrain } from '../terraindetail.js';
import { uSat, setSatMix, simPicture } from '../satmix.js';
import { windNow } from './sway.js';
import { uRoofNear } from '../scenemesh.js';
import { VideoLink, meanLink } from './link.js';
import { Goggles } from './analog.js';
import { DroneModel, skyReflections } from './dronemodel.js';
import { QuadShadow, StandingShadow } from './castshadow.js';
import { dressPilot } from '../pilotfig.js';
import { precompile } from '../precompile.js';
import { Osd } from './osd.js';
import { MotorSound, doppler } from './sound.js';
import { StickTrace } from './sticks.js';
import { Wind, MPH } from './wind.js';
import { packRun, unpackRun } from './racelink.js';
import { buildCourse, courseId, cleanBests, Run, Tape, lapTime } from './course.js';
import { leafyBushes, Grass } from './scenery.js';
import { uAutumn } from './season.js';
import { LineShow } from './lineshow.js';
import { weather, weatherCredit } from '../conditions.js';
import { SIM_KEY, cleanSettings, mergeSettings } from './settings.js';
import { SKIES, bare, wear } from './skies.js';
import { clearUpTo, hidden, standFor } from './outside.js';
import { Reel } from './reel.js';
import { Replay, worthWatching } from './replay.js';
import { Roam } from './roam.js';
import { KeyTrick, ROOM_M } from './keytrick.js';
import { Logbook, GOALS, LOG_KEY, progress, flownFor } from './logbook.js';
import { Caption } from './streetnames.js';
import { MEDALS, parTimes, medalFor, lineOfTheDay, today } from './medals.js';
import { Freestyle, RUN_S, cleanScores, roomRound, styleKey } from './freestyle.js';
import {
  STICKS, SWITCHES, pickPad, radioKey, radioName, guessMap, readSticks, widen, switchOn, SwitchFinder, Teacher, PAD_MAP,
} from './radio.js';

const TOUR_KEY = 'fpvspots:simtours', STYLE_KEY = 'fpvspots:simstyle';
const BEST_KEY = 'fpvspots:simbest', BEST_MAX = 8;      // best runs kept, newest first
const WINDS = { breeze: { mean: 9, gust: 14, from: 240 }, windy: { mean: 18, gust: 29, from: 240 } };
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const LOW = 0.05;                 // throttle counts as down
const EYE = 1.7;
const FIELD_MS = 10.5;
const VIEWS = ['goggles', 'chase', 'pilot'], V3 = new THREE.Vector3();
const VIEW_LABEL = { goggles: 'Goggles', chase: 'Chase', pilot: 'From the ground' };
const HIT_NAME = { turbine: 'a wind turbine', pilot: 'yourself', car: 'a car', train: 'a train', barrier: 'a barrier', ground: 'the ground', building: 'something solid', tree: 'a tree', wire: 'a power line', water: 'the water' };
const TEACH = {
  rest: ['Hands off', 'Throttle all the way down, let the other stick sit in the middle.'],
  throttle: ['Throttle up', 'Push the throttle all the way up, hold it a moment, then pull it right down.'],
  yaw: ['Turn right', 'Push yaw fully right, then let go.'],
  pitch: ['Lean forward', 'Push pitch fully forward (away from you), then let go.'],
  roll: ['Lean right', 'Push roll fully right, then let go.'],
};
// [left x, left y, right x, right y]
const STICK_MODE = {
  1: ['yaw', 'pitch', 'roll', 'throttle'], 2: ['yaw', 'throttle', 'roll', 'pitch'],
  3: ['roll', 'pitch', 'yaw', 'throttle'], 4: ['roll', 'throttle', 'yaw', 'pitch'],
};
const KEYS = { KeyW: ['climb', 1], KeyS: ['climb', -1], KeyA: ['yaw', -1], KeyD: ['yaw', 1], ArrowUp: ['pitch', 1], ArrowDown: ['pitch', -1], ArrowLeft: ['roll', -1], ArrowRight: ['roll', 1] };

const pace = new Pace();             // kept from place to place: it's the same machine

const TIPS = [
  'B plays your last two minutes back, filmed from outside. You can save it as a video.',
  'M opens the map. Tap anywhere on it to take off there.',
  'V changes the view: goggles, chase or from the ground.',
  'The [ and ] keys fade the satellite picture into painted ground while you fly.',
  'The static is worked out from where the pilot stands. Climb to get the picture back.',
  'Surprise me, under Places, picks somewhere new to fly.',
  'Golden hour, mist and night are under Light on the Flight tab.',
];

export class FlySim {
  /** eyes: only to look around, for a touch screen: no goggles, no menu, a lighter map */
  constructor(preview, { eyes = false } = {}) {
    this.p = preview; this.eyes = eyes;
    this.pace = pace;
    pace.moved();
    this.work = 0;
    this.kit = savedSignalSettings();
    this.set = cleanSettings(store(SIM_KEY, {}), this.kit); this.setWas = structuredClone(this.set);
    this.state = 'menu';
    this.tab = Object.keys(this.set.radios).length ? 'flight' : 'controls';
    if (places.jumped || places.dare?.beat || places.dare?.race) this.tab = 'flight';
    places.jumped = false; this.facing = places.look; places.look = null;          // something famous near here to face
    this.openAt = places.view || null; places.view = null;          // a link to a view (roam.js)
    this.from = places.from; places.from = null;          // an address: { bng, at, name }; taken off from once the country there stands (comeDown)
    if (this.from) { this.tab = 'flight'; this.facing = null; this.set.fly = 'free'; }
    this.view = eyes ? 'chase' : 'goggles';
    if (eyes) { this.set.fly = 'free'; this.tab = 'flight'; }
    this.keys = new Set();
    this.ease = { climb: 0, yaw: 0, pitch: 0, roll: 0 };
    this.sticks = null;
    this.teacher = null;
    this.finder = null;
    this.on = false;
  }

  get key() { return this.set.quad || quadForProfile(this.p.profile); }
  get spec() { return QUADS[this.key]; }
  get tune() { return this.set.tune[this.key]; }

  save() { if (save(SIM_KEY, mergeSettings(store(SIM_KEY, {}), this.setWas, this.set))) this.setWas = structuredClone(this.set); }

  // ---------- open / close

  open() {
    if (this.on) return;
    const { p } = this;
    this.on = true;
    p.sim = this;
    p.resetOccluders();
    if (p.detailU) p.detailU.value = 1;
    uRoofNear.value = 1;
    simPicture(true, this.set.nearPaint);
    this.groundWas = p.hemi.groundColor.getHex();
    this.world = worldFrom(p);
    this.hidden = [];
    this.findPad();
    this.goggles = new Goggles(p.renderer);
    this.easeOff();
    this.osd = new Osd();
    this.link = new VideoLink();
    this.cam = new THREE.PerspectiveCamera(50, 1, 0.02, 3000);
    this.chase = this.off = null;
    this.exposure = 1;
    this.msg = el('div', { class: 'sim-msg', role: 'status', hidden: true });
    this.book = new Logbook(store(LOG_KEY, null));
    this.goalBox = el('div', { class: 'sim-goal', role: 'status' });
    this.streetBox = el('div', { class: 'sim-street' }, el('b'), el('span')); this.caption = new Caption();
    this.trace = new StickTrace();
    this.reel = new Reel();
    this.replay = this.roam = null;
    this.style = new Freestyle();
    this.lesson = new Lesson();
    if (!store(SIM_KEY, null)) { this.set.fly = this.eyes ? 'free' : 'first'; this.newcomer = true; }          // never been here: start with the basics, unless a radio turns up
    if (places.dare?.beat && places.dare.id === p.spot?.id) { this.dare = places.dare; this.set.fly = 'style'; }          // somebody's score to beat, from their link
    if (places.dare?.race && places.dare.id === p.spot?.id) {          // a friend's run to race
      this.rival = unpackRun(places.dare.race); this.sadly = !this.rival;
      if (this.rival) { Object.assign(this.set, { fly: 'line', quad: this.rival.quad, ghost: true }); const { line } = this.rival; if (line !== p.activeLineIdx && p.orderedLineEntries().some((l) => l.idx === line)) p.selectLine(line); }
    }
    places.dare = null; if (this.rival) this.findPad();          // their line may start somewhere else
    this.lessonBox = el('div', { class: 'sim-lesson', role: 'status', hidden: true }, el('i'), el('b'), el('span'), el('div', {}, el('i')));
    this.styleBox = el('div', { class: 'sim-style', hidden: true }, el('i'), el('b'), el('span'), el('div', { class: 'sim-pop', role: 'status' }), el('p', { role: 'status' }));
    this.makePilot();
    this.makeCourse();
    if (this.rival && (!this.course || courseId(this.course) !== this.rival.course)) { this.rival = null; this.sadly = true; }          // the line isn't the one they flew any more
    this.makeQuad();
    this.scenery();
    this.getWind();
    this.applyGuides();
    this.timeWas = p.time;
    this.applyLight();
    this.loading = { t0: performance.now(), part: 0 };
    this.buildUI();
    this.onKeyDown = (e) => this.key_(e, true);
    this.onKeyUp = (e) => this.key_(e, false);
    // going full screen makes some systems hide the page for a moment: only a page that stays hidden is somebody leaving.
    // Nothing moves meanwhile, there are no frames
    this.onBlur = () => {
      this.keys.clear(); this.roam?.idle();
      clearTimeout(this.away);
      if (document.hidden && this.replay?.playing && !this.filming) this.replay.toggle(false);          // frames stop, the sound wouldn't
      const gone = () => document.hidden || !document.hasFocus();          // or somebody busy in another window
      if (this.state === 'fly' && gone()) this.away = setTimeout(() => { if (gone()) this.pause(); }, 1200);
    };
    this.onFull = () => { if (document.fullscreenElement) return; if (this.wentFull && this.state === 'fly') this.pause(); this.wentFull = false; };
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('pagehide', this.onLeave = () => this.keepBook());
    document.addEventListener('visibilitychange', this.onBlur);
    document.addEventListener('fullscreenchange', this.onFull);
    p.wrap.classList.add('simming');
    this.last = performance.now();
    this.raf = requestAnimationFrame((now) => this.loop(now));
    this.goOut().catch((e) => console.warn('country', e)).then(() => this.warmUp());
  }

  // The country around the spot, where the region has it: flying on past the spot's edge
  async goOut() {
    const { p } = this;
    if (!p.worldUrl) return;
    const c = new Country(p, this.world, { url: p.worldUrl, small: this.eyes || (navigator.deviceMemory || 8) < 4 });
    this.leaving = () => c.dispose();
    if (!(await c.open().catch((e) => { console.warn('country', e); return false; })) || !this.on) { c.dispose(); return; }
    this.country = c; c.nobody = !this.set.traffic;
    this.world = c.world;
    this.goggles.split = 60; this.goggles.cull = (cam) => this.country?.cull(cam);
    this.goggles.sky = p.skyMesh;
    this.cam.far = 16000;
    this.cam.near = 0.04;
    p.skyMesh.scale.setScalar(7);
    this.setWind();
    this.applyLight();
    c.parkHome(this.bushes);
    if (this.from) { const { bng: [e, n] } = this.from, [he, hn] = c.atlas.home; this.wish = [Math.round(e) - he, hn - Math.round(n)]; }          // whole metres, as in the link
    c.rush = true;
    // all you can see from here, or on a slow line what's close by
    const t0 = performance.now(), full = () => c.progress() === 1, near = () => c.settled;
    let early = false;
    for (let t = 0; this.on && !full() && !(t > 14000 && near()) && t < 20000; t = performance.now() - t0) {
      this.load(0.05 + 0.8 * c.progress(), 'Building the area');
      if (!early && c.progress() > 0.15) { early = true; this.buildShaders(); }          // a few squares hold nearly every sort of thing there is
      await new Promise((ok) => setTimeout(ok, 60));
    }
    c.rush = false;
    if (this.on) { this.easeOff(); if (this.wish) this.comeDown(); else if (this.state === 'menu') { this.movePad(); this.respawn(); } }
    this.drawCard();
  }

  // Take-off at an address instead of at the spot, facing it
  comeDown() {
    const [x, z] = this.wish; this.wish = null;
    if (!this.world.known(x, z)) { this.from = null; this.lost = true; return; }
    this.landed = [x, z];
    this.dropCourse(); this.rings = null; this.makeCourse();
    this.movePad();
    this.respawn();
  }

  findPad() {
    const t = this.p.takeoff || { x: 0, z: 0 };
    if (this.landed) {
      const [x, z] = this.landed; [this.padX, this.padZ] = clearPad(this.world, x, z, true); this.sight = null;
      this.padHeading = outlook(this.world, this.padX, this.padZ, [x, z]);
      return;
    }
    [this.padX, this.padZ] = clearPad(this.world, t.x, t.z);
    this.padHeading = Math.hypot(this.padX, this.padZ) > 6 ? (Math.atan2(-this.padX, this.padZ) * 180) / Math.PI : 0;
    const at = this.p.spot?.preview?.bng;          // the middle, metres on the national grid
    this.sight = this.facing && at ? { x: this.facing[0] - at[0], z: at[1] - this.facing[1] } : null;          // the famous thing that was picked, in the simulator's own metres
    if (this.sight) this.padHeading = (Math.atan2(this.sight.x - this.padX, this.padZ - this.sight.z) * 180) / Math.PI;
  }

  // The loading screen: nothing behind it is drawn, so that all of the machine goes into getting ready
  load(part, what) {
    const l = this.loading; if (!l) return;
    l.part = Math.max(l.part, part);
    if (!l.el) return;
    l.bar.style.transform = `scaleX(${l.part.toFixed(3)})`;
    l.el.setAttribute('aria-valuenow', String(Math.round(l.part * 100)));
    if (what) l.what.textContent = what;
  }

  loadScreen() {
    const l = this.loading; if (!l) return null;
    const name = this.from?.name || this.p.spotName || document.querySelector('#view-spot h2')?.textContent || 'this spot';
    l.bar = el('i', {}); l.what = el('span', {}, 'Fetching the map');
    // the place from above, streamed: half the size it's shown at, it lies dim behind the words
    const pic = el('div', { class: 'sim-load-pic', 'aria-hidden': 'true' }), at = this.from?.at || this.p.spot?.preview?.center;
    if (at) {
      const t = satTiles(at, 960, 600);
      pic.append(el('i', { style: `background-image: ${t.map((q) => `url("${q.url}")`).join(',')}; background-position: ${t.map((q) => `${q.x}px ${q.y}px`).join(',')}` }));
    }
    l.el = el('div', { class: 'sim-load', role: 'progressbar', 'aria-label': this.eyes ? 'Loading the map' : 'Loading the simulator', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, pic,
      el('b', {}, name), el('div', { class: 'sim-load-bar' }, l.bar), l.what,
      el('p', { class: 'sim-load-tip' }, this.eyes ? 'Drag to look, pinch to move, tap twice on something to go there.' : TIPS[Math.floor(Math.random() * TIPS.length)]),
      at && el('small', {}, 'Imagery © Esri, Maxar, Earthstar Geographics'),
      el('button', { class: 'sim-x', 'aria-label': 'Leave the simulator', html: svgMarkup('close'), onclick: () => this.close() }));
    return l.el;
  }

  // The goggle picture is drawn off screen, which needs its own build of every shader: do it behind the menu
  async warmUp() {
    if (!this.on) return;
    const r = this.p.renderer, wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
    this.load(0.88, 'Warming up');
    await Promise.race([this.person?.ready, wait(4000)]);       // on a slow line the plain figure stands in until it's there
    await wait(30);
    if (!this.on) return;
    try {
      this.goggles.setLens(this.tune.hfov, this.aspect());
      if (!this.eyes) this.showCourse();
      this.buildShaders();
      const until = performance.now() + 9000;
      while (this.on && r.info.programs.some((g) => !g.isReady()) && performance.now() < until) await wait(20);
      if (!this.on) return;
      // one goggle picture for real, so that nothing is made for the first time in the air. The menu is drawn over it at once
      // All the way round, or the first turn does it
      const q = this.quad, was = [...q.q], round = async (each) => {
        for (let k = 0; k < 4 && this.on; k++) {
          const a = Math.PI * k / 4; q.q = [0, Math.sin(a), 0, Math.cos(a)];
          try { if (!this.eyes) this.goggleFrame(performance.now() / 1000, 1 / 60); each?.(k); } finally { q.q = [...was]; }
          await wait(0);
        }
      };
      this.makeShadows();
      await round((k) => { this.menuFrame(performance.now() / 1000); this.load(0.9 + k * 0.02); });
      if (!this.eyes) await this.tryOut();
      // a slow one may go down to small pictures in the air: have those ready too
      const g = this.goggles, sharp = g.scale;
      if (this.on && !this.eyes && Object.values(this.pace.level).some(Boolean)) {
        g.plainToo = g.again = true; g.scale = Math.min(sharp, 0.66);
        try { await round(); } catch (e) { g.plainToo = false; throw e; } finally { g.scale = sharp; g.again = true; }
      }
      // then a few frames at their proper pace before the curtain goes up
      if (this.loading) { this.loading.show = true; this.loading.calm = 0; }
      for (const t = performance.now(); this.on && this.loading.calm < 12 && performance.now() - t < 2500;) await wait(30);
    } catch (e) { console.warn('warm-up', e); r.setRenderTarget(null); }
    if (!this.on) return;
    this.load(1);
    const done = this.loading.el; this.loading = null; this.root?.classList.remove('sim-loading');
    done?.classList.add('off'); setTimeout(() => done?.remove(), 450);
    this.warm = true;
    this.syncGo();
    if (this.eyes || this.openAt) this.lookAround();
  }

  // Sets the driver to work on every shader for both sorts of picture, the goggles' and the one on the page, and doesn't wait. Drawing
  // something whose shader isn't there yet stops the page until it is: one after the other, that was four seconds of a first visit
  buildShaders() {
    const r = this.p.renderer, was = r.getRenderTarget();
    try {
      if (!this.eyes) {
        r.setRenderTarget(this.goggles.sceneTarget(!this.set.analog, this.viewSize().w));
        r.compile(this.p.scene, this.goggles.cam);
        this.goggles.compile(false);
      }
      r.setRenderTarget(null);
      r.compile(this.p.scene, this.cam);
      if (!this.eyes) this.goggles.compile(true);
    } catch (e) { console.warn('shaders', e); } finally { r.setRenderTarget(was); }
  }

  // three draws all plain shadows with one material, and which shader that gets hangs on what was drawn before it: a sort of thing that doesn't
  // stand near the start would have its shader made in the air. So each sort once, with a shadow material of its own that stays until the end.
  // The camera looks at nothing: only the shadows are drawn
  makeShadows() {
    const { p } = this, r = p.renderer, plane = new THREE.PlaneGeometry(0.02, 0.02), pic = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1), F = THREE.FrontSide, B = THREE.BackSide, D = THREE.DoubleSide;
    const sorts = [];          // side, picture, cut out, many at once, each in its own colour
    for (const side of [F, B, D]) for (const map of [null, pic]) sorts.push([side, map, 0]);
    for (const tint of [false, true]) sorts.push([F, null, 0, true, tint], [D, null, 0, true, tint], [D, pic, 0.5, true, tint]);
    const cars = this.country?.m, all = [];
    const add = (mat, depth, many, tint) => {
      const o = many ? new THREE.InstancedMesh(plane, mat, 1) : new THREE.Mesh(plane, mat);
      if (many) { o.setMatrixAt(0, new THREE.Matrix4()); if (tint) o.setColorAt(0, new THREE.Color(1, 1, 1)); }
      o.customDepthMaterial = depth; o.position.set(...this.quad.p); o.castShadow = true; all.push(o);
    };
    for (const [side, map, alphaTest, many, tint] of sorts) {
      const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
      (this.depths ||= []).push(depth);
      add(new THREE.MeshBasicMaterial({ map, alphaTest, side }), depth, many, tint);
    }
    if (cars) add(new THREE.MeshBasicMaterial(), cars.carDepth, true, true);
    const blind = new THREE.PerspectiveCamera(1, 1, 0.01, 0.02), was = r.getRenderTarget();
    blind.position.set(this.quad.p[0], this.quad.p[1] + 500, this.quad.p[2]); blind.updateMatrixWorld();
    try {
      p.scene.add(...all); p.markShadowsDirty();
      r.setRenderTarget(this.eyes ? null : this.goggles.sceneTarget(!this.set.analog, this.viewSize().w));
      r.render(p.scene, blind);
    } finally {
      r.setRenderTarget(was);
      for (const o of all) { o.removeFromParent(); o.material.dispose(); if (o.isInstancedMesh) o.dispose(); }
      plane.dispose(); pic.dispose(); p.markShadowsDirty();
    }
  }

  // Can this machine keep up? Better found out now than in the first ten seconds of a flight. The goggle picture, looking slowly round
  tryOut() {
    const q = this.quad, wide = !!this.country && !this.country.small, can = { pixels: true, near: wide, trees: wide, grass: this.set.grass }, body = this.model.group, blades = this.grass.mesh;
    return new Promise((ok) => {
      let last = 0, frames = [], skip = 3, n = 0, over = false;
      const end = () => { over = true; ok(); };
      setTimeout(end, 5500);          // a hidden page gets no frames at all
      const look = (now) => {
        if (over) return;
        if (!this.on || this.p.disposed) return end();
        const dt = (now - last) / 1000, t0 = performance.now(), was = [q.q, body.visible, blades.visible], a = (n++ % 48) * Math.PI / 48;
        last = now;
        try {
          q.q = [0, Math.sin(a), 0, Math.cos(a)]; body.visible = false; blades.visible = this.grassy;          // as in flight
          this.goggleFrame(now / 1000, 1 / 60);
        } catch (e) { console.warn('try-out', e); return end(); } finally { [q.q, body.visible, blades.visible] = was; }
        if (skip-- <= 0) frames.push([dt, (performance.now() - t0) / 1000]);
        try {
          if (frames.length >= 11) {
            if (!this.pace.gauge(frames, can)) return end();
            this.easeOff(); frames = []; skip = 4;          // the first ones after a change are slow by themselves
          }
        } catch (e) { console.warn('try-out', e); return end(); }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
  }

  close() {
    if (!this.on) return;
    this.keepBook();
    this.replay?.end(); this.roam?.end(); this.roam = null;
    this.mapOpen?.map?.close();
    this.p.vid?.end?.();
    const { p } = this;
    this.on = false;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    clearTimeout(this.away);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('pagehide', this.onLeave);
    document.removeEventListener('visibilitychange', this.onBlur);
    document.removeEventListener('fullscreenchange', this.onFull);
    if (this.wentFull && document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    this.wake?.release?.().catch(() => {});
    clearInterval(this.poll);
    this.seen?.disconnect();
    this.leaving?.();
    this.beacons?.dispose(); this.lights?.dispose();
    if (this.country) { this.country = null; p.skyMesh?.scale.setScalar(1); p.skyMesh?.position.set(0, 0, 0); }
    this.sound?.dispose();
    this.sound = null;
    this.model?.dispose();
    this.under?.dispose();
    this.ghost?.dispose();
    this.dropCourse();
    this.grass?.dispose();
    for (const m of this.depths || []) m.dispose();
    if (this.bushes) { for (const g of this.bushes.userData.makes) g.dispose(); this.bushes.material.map?.dispose(); this.bushes.material.dispose(); this.bushes.dispose(); this.bushes.removeFromParent(); p.bushInst.visible = true; }
    if (p.skyUniforms) p.skyUniforms.uClouds.value = 0;
    this.dropPilot();
    this.goggles?.dispose();
    this.osd?.dispose();
    this.hidden?.forEach((o) => { o.visible = true; });
    this.linearSky(false);
    if (p.detailU) p.detailU.value = 0;
    uRoofNear.value = 0;
    simPicture(false);
    this.root?.remove();
    p.wrap.classList.remove('simming', 'sim-flying');
    this.board?.dispose(); this.board = null;
    if (p.padMesh) p.padMesh.visible = true;
    if (p.padMesh && p.takeoff) p.placeTakeoffPad(p.takeoff.x, p.takeoff.z);
    p.sim = null;
    if (p.disposed || !p.renderer) return;
    p.renderer.setRenderTarget(null);
    if (p.skyUniforms) bare(p, this.groundWas);
    if (this.timeWas) p.setTime(this.timeWas);
    if (p.sceneMeshes?.hasPower) p.sceneMeshes.setHazards(p.hazardsOn);
    p.syncMix();
    p.setPlayPixelRatio(false);
    p.markShadowsDirty();
    p.render();
  }

  makeQuad() {
    this.reel.clear();
    const old = this.state === 'paused' ? this.quad : null;           // the new one takes the old one's place
    this.model?.dispose();
    this.sound?.dispose();
    this.sound = null;
    this.ghost?.dispose();
    this.ghost = null;
    this.model = new DroneModel(this.key, this.spec, this.p.renderer);
    this.p.scene.add(this.model.group);
    this.under?.dispose();
    this.under = new QuadShadow(this.spec, this.p.scene);
    this.quad = new Quad(this.spec, { rates: this.tune.rates, seed: 11, infiniteBattery: this.set.endless });
    const trip = this.book.trip;
    this.respawn();
    if (!old) return;
    if (this.restart) old.armed = false;            // it had to start again anyway: not back in the air
    const there = this.quad.takeOver(old, this.world);
    // a time belongs to one quad, and from the water or a wreck you start again
    this.restart ||= !there || this.racing || this.touring || this.styling || this.learning || (Boolean(old.crashed) && !this.set.flip);
    if (!this.restart) this.book.resume(trip);
    this.crashSaid = null;
  }

  // ---------- what's around: clouds, leaves, grass, wind

  scenery() {
    const { p } = this;
    if (p.skyUniforms) { p.skyUniforms.uClouds.value = 1; const [a = 0, b = 0] = p.center || []; this.skyAt = [(a * 977) % 60, (b * 1361) % 60]; this.clouds(0); }
    this.bushes = leafyBushes(p, (navigator.deviceMemory || 8) < 4);
    if (this.bushes) { p.bushInst.visible = false; p.scene.add(this.bushes); }
    uGrain.value = grain();
    this.grass = new Grass(p, [this.padX, this.padZ], this);
    p.scene.add(this.grass.mesh);
  }

  // Another sky over every place; it drifts slowly
  clouds(t) {
    if (this.skyAt) this.p.skyUniforms.uDrift.value.set(this.skyAt[0] + (t % 36000) * 0.0022, this.skyAt[1] + (t % 36000) * 0.0011);
  }

  async getWind() {
    const [lon, lat] = this.p.center || [];
    try {
      const d = await weather(lon, lat), h = d.hourly, now = Date.now();
      let i = h.time.findIndex((t) => new Date(t).getTime() > now - 1800e3);
      if (i < 0) i = 0;
      this.today = { mean: h.wind_speed_10m[i], gust: h.wind_gusts_10m[i], from: h.wind_direction_10m?.[i] ?? 240, source: d.source };
      if (!Number.isFinite(this.today.mean)) this.today = null;
    } catch { this.today = null; }          // no forecast: still air
    if (!this.on) return;
    this.setWind();
    if (this.state !== 'fly' && this.tab === 'flight') this.drawCard();
  }

  setWind() {
    const { p } = this, w = this.learning ? null : this.set.wind === 'now' ? this.today : WINDS[this.set.wind];
    const topAt = (x, z) => { const k = p.idx(x, z); return k < 0 ? -1e3 : p.g[k] + p.h[k]; };
    this.wind = w ? new Wind({ mean: w.mean * MPH, gust: (w.gust ?? w.mean * 1.4) * MPH, from: w.from, groundAt: (x, z) => (this.country ? this.world.groundAt(x, z) : p.groundAt(x, z)), topAt }) : null;
    if (!w) this.quad?.wind.fill(0);
  }

  // ---------- the line, against the clock

  makeCourse() {
    const { p } = this;
    this.course = !this.landed && p.flightPath && p.linePlan ? buildCourse(p.flightPath, p.linePlan.gates) : null;
    this.run = this.course ? new Run(this.course) : null;
    this.lineShow = p.flightPath ? new LineShow(p.scene, p.flightPath, (x, z) => p.drawnGroundAt(x, z)) : null;
    if (!this.course) return;
    const mat = (c, o) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, fog: false, toneMapped: false, side: THREE.DoubleSide });
    this.ringMats = [mat(0xc6f432, 0.95), mat(0xff5fa2, 0.95), mat(0xffffff, 0.3)];    // next guide ring, next gap, the one after
    this.rings = new THREE.Group();
    for (const r of this.course.rings) {
      const m = new THREE.Mesh(new THREE.TorusGeometry(r.r, r.gap ? 0.09 : 0.06, 6, 40), this.ringMats[2]);
      m.position.set(...r.c);
      m.lookAt(r.c[0] + r.n[0], r.c[1] + r.n[1], r.c[2] + r.n[2]);
      m.visible = false;
      this.rings.add(m);
    }
    p.scene.add(this.rings);
  }

  // ---------- a tour of the area

  get touring() { return this.set.fly === 'tour' && Boolean(this.tour); }

  // Once every square it could lead to is there
  findTour() {
    if (this.tour !== undefined || !this.country || this.state === 'fly' || (this.looks = (this.looks || 0) + 1) % 20) return;
    const all = this.country.marksNear(this.padX, this.padZ, Math.min(640, this.country.reach - 60));
    if (!all) return;
    this.tour = pickTour(all, [this.padX, this.padZ]);
    if (this.tour) { this.tourId = tourKey(`${new URLSearchParams(location.search).get('region') || ''}/${location.hash.slice(1, 60)}`, this.tour); this.setTour(); }
    if (this.touring && this.state === 'paused') this.restart = true;      // the clock only ever starts on the ground
    this.drawCard();
  }

  // Picked, but still looking for places to go
  get seeking() { return this.set.fly === 'tour' && Boolean(this.country) && this.tour === undefined; }

  setTour() {
    this.tourRun = null; this.beacons?.dispose(); this.beacons = null;
    if (!this.touring) return;
    const home = [this.padX, this.world.groundAt(this.padX, this.padZ) + 2, this.padZ];
    this.tourRun = new TourRun(this.tour, home);
    this.beacons = new Beacons(this.tour, home);
    this.p.scene.add(this.beacons.group);
  }

  stepTour(dt) {
    const q = this.quad, r = this.tourRun, off = q.armed && q.p[1] - this.floor(q.p) > this.rest + 0.25, at = r.target, got = r.step(q.p, off, dt);
    if (!got) return;
    this.sound?.ping(got === 'done' ? 3 : 2);
    if (got === 'there') { const n = r.target; this.say(`${about(at)}. Next: ${n.home ? 'back to take-off' : `${n.name}, ${Math.round(Math.hypot(n.c[0] - q.p[0], n.c[2] - q.p[2]))} m away`}.`); this.sayFor = 4; return; }
    this.book.note('tours');
    const all = store(TOUR_KEY, {}) || {}, was = Number(all[this.tourId]) || 0;
    if (!was || r.t < was) { all[this.tourId] = r.t; save(TOUR_KEY, Object.fromEntries(Object.entries(all).slice(-60))); }
    this.say(`${lapTime(r.t)}. ${!was ? 'That\u2019s the time to beat.' : r.t < was ? `New best, ${(was - r.t).toFixed(1)} s quicker.` : `Best is ${lapTime(was)}.`} Reset to go again, or pause to watch it back.`); this.sayFor = 7;
  }

  dropCourse() {
    this.lineShow?.dispose();
    this.rings?.traverse((o) => o.geometry?.dispose());
    this.ringMats?.forEach((m) => m.dispose());
    this.rings?.removeFromParent();
  }

  // Another of the spot's lines. One drawn by hand can take off from somewhere else, and then everything moves with it
  pickLine(idx) {
    const { p } = this;
    if (idx === p.activeLineIdx) return;
    if (p.stand?.on) p.stand.close();      // its answers were for the other line
    p.selectLine(idx);
    this.dropCourse();
    if (this.country) { this.country.homeLamps(); this.country.goalNew = this.country.staNew = true; }          // what stood in the way of the other line, or not
    this.rings = null;
    this.makeCourse();
    this.movePad();
    this.applyGuides();
    this.state = 'menu';
    this.respawn();
    this.drawCard();
  }

  // Find the take-off again; whatever stands by it goes along
  movePad() {
    const { p } = this, was = [this.padX, this.padZ];
    this.findPad();
    if (this.padX !== was[0] || this.padZ !== was[1]) {
      this.tour = undefined;
      this.setTour();
      this.dropPilot();
      this.makePilot();
      this.grass.dispose();
      this.grass = new Grass(p, [this.padX, this.padZ], this);
      p.scene.add(this.grass.mesh);
    }
  }

  get showing() { return this.set.showLine[this.racing ? 'line' : 'free']; }

  // Before every picture, with the camera that takes it
  followLine(cam) {
    this.lineShow?.update(cam, { show: this.showing, p: this.quad.p, course: this.racing ? this.course : null, next: this.run?.next });
  }

  get racing() { return this.set.fly === 'line' && Boolean(this.course); }

  showCourse() {
    if (!this.rings) return;
    const on = this.racing, { next, done } = this.run;
    this.rings.children.forEach((m, i) => {
      m.visible = on && !done && (i === next || i === next + 1);
      if (m.visible) m.material = i === next ? this.ringMats[this.course.rings[i].gap ? 1 : 0] : this.ringMats[2];
    });
  }

  get bestKey() {
    const { p } = this, l = p.availableLines?.[p.activeLineIdx];
    return [p.spot?.id || p.center?.map((v) => v.toFixed(4)).join(','), l?.style || 'line', this.course ? courseId(this.course) : '', this.key].join('|');
  }

  /** The run in the link, while you fly the same line with the same quad */
  get duel() { return this.rival && this.racing && this.key === this.rival.quad && courseId(this.course) === this.rival.course ? this.rival : null; }

  /** Your best on this line, for a link; null if it can't go in one */
  get raceCode() {
    const { p } = this, l = p.availableLines?.[p.activeLineIdx], b = this.racing && this.linkable && this.best; if (!b || l?.style === 'custom') return null;
    return packRun(b, { quad: this.key, line: p.activeLineIdx, course: courseId(this.course) });
  }

  /** [bronze, silver, gold] in seconds for this line and quad */
  get par() { return parTimes(this.course, this.p.flightPath?.totalTime, this.key); }

  medalRow(best) {
    const par = this.par, got = Math.max(medalFor(best?.t, par), this.book.log.medals[this.bestKey] || 0);
    return el('ul', { class: 'sim-medals', 'aria-label': 'Times to beat' }, par.map((t, i) => el('li', { class: `m${i + 1}${got > i ? ' got' : ''}` }, el('i', { 'aria-hidden': 'true' }), el('b', {}, MEDALS[i + 1]), el('span', {}, lapTime(t)), got > i ? el('em', {}, 'Won') : null)));
  }

  get best() { const k = this.bestKey; return cleanBests(store(BEST_KEY, [])).find((x) => x.k === k) || null; }

  // ---------- a freestyle run: two minutes, points for what you fly

  get styling() { return this.set.fly === 'style'; }

  get styleId() { return styleKey(new URLSearchParams(location.search).get('region') || '', this.landed ? `at${this.landed.map(Math.round)}` : this.p.spot?.id || this.p.center?.map((v) => v.toFixed(4)).join(','), this.key); }

  get styleBest() { return cleanScores(store(STYLE_KEY, {}))[this.styleId] || 0; }

  stepStyle(dt) {
    const q = this.quad, r = this.style;
    if (r.done) return;
    const h = q.p[1] - this.floor(q.p);
    this.roomN = (this.roomN + 1 || 0) % 2;
    if (!this.roomN || !this.room3) this.room3 = q.armed && !q.crashed ? roomRound(this.world, q) : {};
    r.step(q, q.armed && h > this.rest + 0.25, this.room3, dt);
    for (const n of r.take()) this.styleNews(n);
  }

  styleNews(n) {
    if (n.kind === 'move') { this.sound?.ping(1); this.stylePop = { text: `${n.name} +${n.pts}`, for: 1.5 }; return; }
    if (n.kind === 'bank') { if (n.moves > 1) { this.sound?.ping(2); this.stylePop = { text: `Combo of ${n.moves}: +${n.pts}`, for: 2, good: true }; } return; }
    if (n.kind === 'lost') { this.stylePop = { text: `Combo lost: ${n.pts}`, for: 2, bad: true }; return; }
    const was = this.styleBest, top = this.style.best1;
    this.book.note('score', n.score);
    if (n.score > was) { const all = cleanScores(store(STYLE_KEY, {})); delete all[this.styleId]; all[this.styleId] = n.score; save(STYLE_KEY, cleanScores(all)); }
    this.sound?.ping(3);
    const d = this.dare, left = d && n.score - d.beat;
    this.styleEnd = `${d ? (left > 0 ? `You beat the challenge by ${left}! ` : left ? `${-left} short of the challenge. ` : 'Level with the challenge. ') : ''}${!was ? (n.score ? 'That\u2019s the score to beat.' : 'Fly some tricks next time.') : n.score > was ? `New best, ${n.score - was} more.` : `Best is ${was}.`}${top && top.moves.length > 1 ? ` Best combo: ${top.moves.slice(0, 4).join(', ')}${top.moves.length > 4 ? '\u2026' : ''}, ${top.pts}.` : ''} Reset to go again, or pause to watch it back.`;
  }

  // Clock, score and the combo that's still open. Only touched when a word of it changes
  showStyle(dt) {
    const on = this.styling && this.state === 'fly', r = this.style, b = this.styleBox;
    if (b.hidden === on) b.hidden = !on;
    if (!on) return;
    if (this.stylePop && (this.stylePop.for -= dt) < 0) this.stylePop = null;
    const s = Math.ceil(r.left), pop = this.stylePop, put = [`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}${this.dare ? `  \u00b7  ${r.score > this.dare.beat ? 'ahead of' : 'beat'} ${this.dare.beat}` : ''}`, String(r.score), r.moves.length ? `${r.moves.slice(-3).map((m) => m.name).join(' + ')}${r.multiplier > 1 ? `  \u00d7${r.multiplier}` : ''}` : '', pop?.text || '', r.done ? this.styleEnd : ''];
    const all = put.join('|') + (pop?.bad ? 'b' : pop?.good ? 'g' : '');
    if (all === this.styleSaid) return;
    this.styleSaid = all;
    put.forEach((t, i) => { if (b.children[i].textContent !== t) b.children[i].textContent = t; });
    b.children[3].className = `sim-pop${pop ? ' on' : ''}${pop?.bad ? ' bad' : ''}${pop?.good ? ' good' : ''}`;
    b.classList.toggle('last', r.going && s <= 10 && !r.done);
  }

  // ---------- the logbook (logbook.js)

  stepBook(dt) {
    const q = this.quad, home = this.country?.atlas?.home, h = q.p[1] - this.floor(q.p);
    this.famous ||= home ? this.country.famous.map((f) => ({ n: f.n, x: f.e - home[0], z: home[1] - f.y })) : null;
    this.bookAt = Object.assign(this.bookAt || {}, { spot: this.p.spot?.id || '', quad: this.key, light: this.set.light, home: this.home, famous: this.famous || [], down: h < this.rest + 0.12, room: this.styling ? this.room3 : null, train: (this.set.traffic && this.country?.trains?.near(...q.p)) || null });
    this.book.step(q, q.armed && h > this.rest + 0.25, this.bookAt, dt);
    if ((this.bookFor = (this.bookFor || 0) + dt) > 30) this.keepBook();
  }

  keepBook() {
    this.bookFor = 0; if (!this.book.dirty) return;
    const { log, from } = this.book;
    if (!save(LOG_KEY, this.book.toSave(store(LOG_KEY, null)))) Object.assign(this.book, { log, from, dirty: true });          // nowhere to put it: go on counting from where we were
  }

  // One line at a time, out of the way of the flying
  showGoal(dt) {
    if ((this.goalFor = (this.goalFor || 0) - dt) > 0) return;
    const on = this.goalBox.classList.contains('on');
    if (on) { this.goalBox.classList.remove('on'); this.goalFor = 0.4; return; }
    const n = this.state === 'fly' && !this.replay && this.lessonBox.hidden ? this.book.take() : null;
    if (!n) return;
    this.goalBox.textContent = n; this.goalBox.classList.add('on'); this.goalFor = 4;
    if (n.startsWith('Goal')) { this.sound?.ping(3); this.keepBook(); }
  }

  /** The name of the street you've come to, for a few seconds; not while you're racing or being taught */
  nameStreet(dt) {
    const p = this.roam ? this.roam.p : this.quad.p, on = this.set.streets && (this.state === 'fly' || this.roam) && !this.replay && !this.racing && this.lessonBox.hidden && this.country;
    if (!on) { if (this.streetBox.classList.contains('on')) this.streetBox.classList.remove('on'); this.caption.reset(); return; }
    if ((this.nameIn = (this.nameIn || 0) + dt) < 0.2) return;
    const n = this.caption.step(this.nameIn, { ...this.country.called(p[0], p[2]), up: p[1] - this.world.groundAt(p[0], p[2]) });
    this.nameIn = 0;
    if (n === null) return;
    if (n) { const [b, s] = this.streetBox.children; b.textContent = n.street || n.area; s.textContent = n.street ? n.area : ''; }
    this.streetBox.classList.toggle('on', Boolean(n));
  }

  logTab() {
    const l = this.book.log, n = (v) => Math.floor(v).toLocaleString('en-GB'), done = GOALS.filter((g) => l.done[g.id]).length, tricks = Object.values(l.moves).reduce((a, b) => a + b, 0);
    const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const facts = [[flownFor(l.secs), 'in the air'], [`${(l.m / 1000).toFixed(1)} km`, 'flown'], [`${n(l.top * 3.6)} km/h`, 'top speed'], [n(l.spots.length), l.spots.length === 1 ? 'spot' : 'spots'], [n(tricks), tricks === 1 ? 'move' : 'moves'], [n(l.crashes), l.crashes === 1 ? 'crash' : 'crashes']];
    const medals = [3, 2, 1].map((m) => [m, Object.values(l.medals).filter((x) => x === m).length]).filter(([, k]) => k);
    return [
      el('dl', { class: 'sim-facts' }, facts.map(([v, t]) => el('div', {}, el('dt', {}, t), el('dd', {}, v)))),
      medals.length ? el('p', {}, `Medals on lines: ${medals.map(([m, k]) => `${k} ${MEDALS[m].toLowerCase()}`).join(', ')}.`) : null,
      el('h3', {}, `Goals: ${done} of ${GOALS.length}`),
      el('ul', { class: 'sim-goals' }, GOALS.map((g) => {
        const [part, words] = progress(g, l), d = l.done[g.id];
        return el('li', { class: d ? 'done' : '' }, el('b', {}, g.name), el('span', {}, g.how), d ? el('i', {}, `Done ${day(d)}`) : words ? el('i', {}, words) : null, d || !words ? null : el('div', { 'aria-hidden': 'true' }, el('div', { style: `width:${Math.round(part * 100)}%` })));
      })),
      this.country?.famous?.length ? el('p', { class: 'sim-note' }, l.seen.length ? `Famous places flown up to: ${l.seen.join(', ')}.` : 'Famous places are on the Places tab.') : null,
      el('p', { class: 'sim-note' }, 'Kept on this device only.'),
    ];
  }

  // ---------- a first flight (lesson.js)

  get learning() { return this.set.fly === 'first'; }

  // Two lights: somewhere open to fly to, and take-off
  setLesson() {
    this.lights?.dispose(); this.lights = null;
    if (!this.learning) return;
    const w = this.world, ground = w.groundAt(this.padX, this.padZ);
    const dry = (x, z) => { const y = w.water ? w.water(x, z) : w.waterAt(x, z); return Number.isNaN(y) || y < w.groundAt(x, z); };
    const here = (x, z) => (w.known ? w.known(x, z) : Math.max(Math.abs(x), Math.abs(z)) < this.p.half - 8);
    const clear = (x, z, up) => here(x, z) && dry(x, z) && Math.abs(w.groundAt(x, z) - ground) < 6 && [up - 1.5, up + 1, up + 4].every((h) => { const y = w.groundAt(x, z) + h; return !w.touch(x, y, z, 1.6) && !(w.foliage(x, y, z) > 0); });
    const [x, z, up] = openWay([this.padX, this.padZ], this.padHeading, clear) || [this.padX, this.padZ, 4];          // shut in on every side: straight on to landing
    this.goal = [x, z]; this.lesson.up = Math.max(3, up - 1);
    this.lights = new Beacons({ stops: [{ c: [x, w.groundAt(x, z) + up, z] }] }, [this.padX, ground + 2, this.padZ]);
    this.lights.show(9, this.cam.position);
    this.p.scene.add(this.lights.group);
  }

  lessonFar() { const [x, z] = this.lesson.step === 'land' ? [this.padX, this.padZ] : this.goal || [this.padX, this.padZ]; return Math.hypot(this.quad.p[0] - x, this.quad.p[2] - z); }

  // To the right of the nose is more than 0
  lessonTurn() {
    const q = this.quad, f = q.toWorld([0, 0, -1]), [x, z] = this.lesson.step === 'land' ? [this.padX, this.padZ] : this.goal || [0, 0], a = Math.atan2(x - q.p[0], q.p[2] - z) - Math.atan2(f[0], -f[2]);
    return Math.atan2(Math.sin(a), Math.cos(a));
  }

  stepLesson(dt) {
    const q = this.quad, h = q.p[1] - this.floor(q.p) - this.rest, f = q.toWorld([0, 0, -1]);
    if (q.crashed) { this.lesson.again(); return; }          // falling on the pad isn't landing
    const got = this.lesson.tick({ h, speed: q.speed, yaw: Math.atan2(f[0], -f[2]), off: this.lessonFar(), down: h < 0.12 && q.speed < 0.5 }, dt);
    if (!got) return;
    this.sound?.ping(got === 'done' ? 3 : 2);
    if (got !== 'done') return;
    this.book.note('lesson');
    this.learntFor = 14;
    this.set.fly = 'free'; this.newcomer = false; this.save(); this.setLesson(); this.setWind();
  }

  showLesson(dt) {
    const b = this.lessonBox, l = this.lesson, end = this.learntFor > 0;
    if (end && this.state === 'fly') this.learntFor -= dt;
    const on = this.state === 'fly' && !this.replay && !this.quad.crashed && (this.learning || end);
    if (b.hidden === on) b.hidden = !on;
    this.lights?.show(!on || end ? 9 : l.step === 'go' ? 0 : l.step === 'land' ? 1 : 9, this.view === 'goggles' ? this.goggles.cam.position : this.cam.position);
    if (!on) return;
    const m = this.radio && this.stickOrder(), stick = m && ((k) => (m.indexOf(k) < 2 ? 'left' : 'right'));
    const put = end ? ['Well done', 'That\u2019s flying', 'Press Esc for what\u2019s next: fly the line, tour the area, or just go anywhere'] : [`First flight \u00b7 ${l.at + 1} of ${STEPS.length}`, ...lessonText(l.at && l.step !== 'land' && !l.going ? 'up' : l.step, stick, this.lessonFar(), this.lessonTurn(), l.up)];
    put.forEach((t, i) => { if (b.children[i].textContent !== t) b.children[i].textContent = t; });
    b.lastChild.firstChild.style.transform = `scaleX(${end ? 1 : l.got.toFixed(2)})`;
  }

  // A link that opens this spot in the simulator. The address itself is shown where it can't be copied
  copyLink(button, said, more = {}) {
    const u = new URL(location.href);
    for (const k of ['fly', 'beat', 'line', 'at', 'race', 'look']) u.searchParams.delete(k);
    for (const [k, v] of Object.entries({ fly: '1', ...(this.landed && this.from && { at: this.from.bng.map(Math.round).join(',') }), ...more })) u.searchParams.set(k, v);
    const show = () => { const box = el('input', { class: 'sim-url', type: 'text', readonly: true, value: u.href, 'aria-label': 'The link, to copy' }); button.replaceWith(box); box.focus(); box.select(); };
    if (navigator.clipboard) navigator.clipboard.writeText(u.href).then(() => { button.textContent = said; }, show); else show();
  }

  // An abandoned place has an address of its own kind, which doesn't lead to the simulator
  get linkable() { return /^#(?!bando)[a-z0-9]+\../.test(location.hash); }

  styleNote() {
    const best = this.styleBest;
    return el('div', {}, this.dare ? el('p', { class: 'sim-dare' }, el('b', {}, `You\u2019ve been challenged: beat ${this.dare.beat} points here.`), Object.hasOwn(QUADS, this.dare.quad) ? ` Flown with the ${QUADS[this.dare.quad].label}.` : '') : null,
      el('p', {}, `Two minutes from take-off. Rolls, flips, power loops, split-S, yaw spins, dives, gaps and flying close all score. `, best ? el('b', {}, `Your best: ${best}`) : 'No score set yet.'),
      el('p', { class: 'sim-note' }, 'String different moves together: each new one makes the whole combo worth more. Crash and you lose the combo, not the rest.'),
      !this.pad ? el('p', { class: 'sim-note' }, 'On the keyboard: hold Shift and press an arrow to flip or roll.') :
      this.set.mode === 'angle' && !this.map?.switches?.mode ? el('p', { class: 'sim-note' }, 'Self-level won\u2019t let you roll or flip. For those, choose Acro under Quad.') : null,
      best && this.linkable ? el('button', { class: 'sim-link', onclick: (e) => this.copyLink(e.currentTarget, 'Challenge copied. Send it to someone', { beat: `${best}.${this.key}` }) }, 'Challenge a friend to beat it') : null);
  }

  startRun() {
    if (this.newcomer && this.learning && !this.lesson.at && !this.lesson.going && this.radio && !this.map.sprung) { this.set.fly = 'free'; this.setWind(); }          // whoever brings a radio has flown before
    this.lesson.again(); this.setLesson();
    this.style.reset(); this.stylePop = this.styleEnd = null; this.room3 = null;
    this.tourRun?.reset();
    this.run?.reset();
    this.lineShow?.forget();
    this.tape = new Tape();
    this.toBeat = this.racing ? this.duel || this.best : null;
    this.makeGhost();
    this.showCourse();
  }

  makeGhost() {
    this.ghostTape = this.toBeat && this.set.ghost ? new Tape(this.toBeat.d) : null;
    if (this.ghostTape && !this.ghost) {
      this.ghost = new DroneModel(this.key, this.spec, this.p.renderer, true);
      this.ghostMat = new THREE.MeshBasicMaterial({ color: 0x7fe7ff, transparent: true, opacity: 0.42, depthWrite: false, fog: false });
      this.ghost.group.traverse((o) => { if (o.isMesh) { o.material.dispose(); o.material = this.ghostMat; } });
      for (const q of this.ghost.props) q.disc.visible = false;          // blades, not four solid plates
      this.ghost.group.scale.setScalar(1.6);        // easier to see from behind
      this.p.scene.add(this.ghost.group);
    }
    if (this.ghost) this.ghost.group.visible = false;
  }

  // With every step of the physics, so the clock is as fine as the flying
  stepRun(dt) {
    const q = this.quad, r = this.run;
    const off = !r.going && q.armed && (q.p[1] - this.floor(q.p) > this.rest + 0.25 || Math.hypot(q.p[0] - this.home[0], q.p[2] - this.home[2]) > 1.5);
    const got = r.step(q.p, off, dt);
    if (r.going && !r.done) this.tape.add(q, dt);
    if (got) { this.sound?.ping(got === 'done' ? 3 : got === 'gap' ? 2 : 1); this.showCourse(); }
    if (got === 'done') {
      if (this.course.rings.some((x) => x.gap)) this.book.note('lines');
      const was = this.best?.t, better = !was || r.t < was;
      if (better) {
        const all = cleanBests(store(BEST_KEY, [])).filter((x) => x.k !== this.bestKey);
        save(BEST_KEY, [{ k: this.bestKey, t: Math.round(r.t * 100) / 100, d: this.tape.d }, ...all].slice(0, BEST_MAX));
      }
      const skipped = r.missed ? ` ${r.missed} guide ring${r.missed > 1 ? 's' : ''} skipped.` : '';
      const duel = this.duel, by = duel && duel.t - r.t, par = this.par, m = medalFor(r.t, par), up = this.book.medal(this.bestKey, m);
      const won = duel ? '' : up ? ` ${MEDALS[m]}!${m < 3 ? ` ${MEDALS[m + 1]} is ${lapTime(par[m])}.` : ''}` : '';
      this.say(duel ? `${lapTime(r.t)}. ${by > 0 ? `You beat them by ${by.toFixed(1)} s! Send yours back from the Flight tab.` : `They were ${(-by).toFixed(1)} s quicker.`}${skipped} Reset to go again.` : `${lapTime(r.t)}.${won} ${!was ? 'That\u2019s the time to beat.' : better ? `New best, ${(was - r.t).toFixed(1)} s quicker.` : `Best is ${lapTime(was)}.`}${skipped} Reset to go again, or pause to watch it back.`);
      this.sayFor = 7; this.tab = 'flight';          // pause now and the link to send is there
    }
  }

  placeGhost() {
    const r = this.run;
    if (this.ghost && this.ghostTape) {
      const g = this.ghost.group, o = (this.ghostAt ||= {});
      g.visible = r.going && !r.done && r.t < this.ghostTape.secs && this.ghostTape.at(r.t, o);
      if (g.visible) { g.position.set(...o.p); g.quaternion.set(...o.q); }
    }
  }

  dropPilot() {
    this.person?.dispose();
    this.person = null;
    this.pilotShade?.dispose();
    this.pilotFig?.removeFromParent();
  }

  // Someone your height where the Signal planner or Where to stand has you, else a few steps behind the pad
  makePilot() {
    const { p } = this, away = (this.padHeading * Math.PI) / 180;
    const chosen = this.landed ? null : p.standPilot || (p.planner?.on ? p.planner.pilot : null);
    const x = chosen ? chosen.x : this.padX - Math.sin(away) * 3, z = chosen ? chosen.z : this.padZ + Math.cos(away) * 3;
    const g = this.world.groundAt(x, z);
    const heading = Number.isFinite(chosen?.heading) ? chosen.heading : !this.landed && Math.hypot(x, z) > 1 ? (Math.atan2(-x, z) * 180) / Math.PI : this.padHeading;
    this.pilot = { x, z, y: g + EYE, heading };
    const fig = (this.pilotFig = new THREE.Group()), mat = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 });
    const add = (geo, c, y, dz = 0) => { const m = new THREE.Mesh(geo, mat(c)); m.position.set(0, y, dz); fig.add(m); };
    add(new THREE.CapsuleGeometry(0.17, 0.62, 4, 10), 0x2b3a55, 0.5);
    add(new THREE.CapsuleGeometry(0.22, 0.42, 4, 12), 0xd2452f, 1.15);
    add(new THREE.SphereGeometry(0.12, 14, 10), 0xd8a884, 1.63);
    add(new THREE.BoxGeometry(0.2, 0.11, 0.1), 0x15171a, 1.65, -0.12);
    add(new THREE.BoxGeometry(0.17, 0.09, 0.05), 0xe8b90a, 1.12, -0.3);      // the radio
    fig.position.set(x, g, z);
    fig.rotation.y = (-heading * Math.PI) / 180;
    p.scene.add(fig);
    this.person = dressPilot(fig, [...fig.children], {
      env: skyReflections(p.renderer), still: matchMedia('(prefers-reduced-motion: reduce)').matches,
      // late, or after picking another line: have its shaders built, for the goggles and for the plain view, before it's first drawn
      prepare: async (who, wanted) => {
        const alive = () => wanted() && this.on && !p.disposed;
        if (!this.warm || !alive()) return;
        await precompile(p.renderer, who, this.goggles.cam, p.scene, alive, this.goggles.sceneTarget(!this.set.analog, this.viewSize().w));
        await precompile(p.renderer, who, this.cam, p.scene, alive);
      },
      onReady: (shape) => { this.pilotShape = shape; },
    });
    this.pilotShade = new StandingShadow(p.scene);
  }

  // Bright by default: under a low December sun the ground is close to black
  applyLight() {
    const { p } = this, sky = SKIES[this.set.light];
    let t = this.timeWas;
    uAutumn.value = this.set.season === 'autumn' ? 1 : 0;
    if (this.country) this.country.sunAt = null;          // the patch of shadows round you, from the new side
    if (sky && p.skyUniforms) { wear(p, sky); this.country?.nightfall(Boolean(sky.night)); p.markShadowsDirty(); return; }
    this.country?.nightfall(false);
    if (p.skyUniforms) bare(p, this.country ? 0x8b8f78 : this.groundWas);
    if (this.set.light === 'summer' && p.center) {
      const june = new Date((p.date || new Date()).getFullYear(), 5, 21, 12);
      t = new Date(+SunCalc.getTimes(june, p.center[1], p.center[0]).solarNoon + 2.5 * 3600e3);
    }
    if (t) { p.setTime(t); p.markShadowsDirty(); }
    if (this.country) p.hemi.intensity *= 1.6;           // the open sky fills the shade
  }

  applyGuides() {
    const { p } = this, on = this.set.guides;
    this.hidden.forEach((o) => { o.visible = true; });
    this.hidden = [p.planner?.group, p.stand?.group, p.quad, p.losRing, ...(on ? [p.tube, ...(p.lineSprites || [])] : [p.markers])].filter((o) => o?.visible);
    this.hidden.forEach((o) => { o.visible = false; });
    p.sceneMeshes?.setHazards(on);
  }

  // ---------- screens

  buildUI() {
    this.card = el('div', { class: 'sim-card' });
    this.credit = el('div', { class: 'sim-credit', text: 'Imagery © Esri, Maxar, Earthstar Geographics' });
    this.hud = el('div', { class: 'sim-hud', hidden: true },
      el('button', { class: 'p3d-pill', html: `${svgMarkup('pause')}<span>Menu</span>`, title: 'Pause (Esc)', onclick: () => this.pause() }),
      this.viewBtn = el('button', { class: 'p3d-pill', title: 'Change view (V)', onclick: () => this.nextView() }),
      el('button', { class: 'p3d-pill', html: `${svgMarkup('pin')}<span>Map</span>`, title: 'Map (M)', onclick: () => { this.pause(); this.openMap(); } }),
      el('button', { class: 'p3d-pill', html: `${svgMarkup('rotl')}<span>Reset</span>`, title: 'Back to take-off (R)', onclick: () => this.respawn() }));
    this.root = el('div', { class: `sim${this.loading ? ' sim-loading' : ''}` }, this.card, this.hud, this.credit, this.styleBox, this.lessonBox, this.goalBox, this.streetBox, this.msg, this.loadScreen());
    this.p.wrap.append(this.root);
    this.drawCard();
    this.card.hidden = this.eyes;
  }

  drawCard() {
    const tabs = [['flight', 'Flight'], ...(places.list ? [['places', 'Places']] : []), ['controls', 'Controls'], ['quad', 'Quad'], ['rates', 'Rates'], ['video', 'Video'], ['log', 'Logbook']];
    const flown = this.quad.flightT > 0 || this.state === 'paused';
    this.live = null; if (this.tab !== 'rates') this.tryQ = null;
    this.goBtn = el('button', { class: 'sim-go', onclick: () => this.fly() });
    const body = { flight: () => this.flightTab(), places: () => this.placesTab(), controls: () => this.controlsTab(), quad: () => this.quadTab(), rates: () => ratesTab(this), video: () => this.videoTab(), log: () => this.logTab() }[this.tab]();
    this.card.replaceChildren(
      el('div', { class: 'sim-head' },
        el('h2', {}, flown ? 'Paused' : 'Simulator'),
        el('button', { class: 'sim-x', 'aria-label': 'Leave the simulator', html: svgMarkup('close'), onclick: () => this.close() })),
      el('div', { class: 'sim-tabs', role: 'tablist' }, tabs.map(([k, l]) => el('button', {
        role: 'tab', 'aria-selected': String(this.tab === k), onclick: () => { this.tab = k; this.finder = this.teacher = null; this.drawCard(); },
      }, l))),
      el('div', { class: 'sim-body' }, body),
      el('div', { class: 'sim-foot' }, this.goBtn,
        this.watchBtn = this.state === 'paused' && worthWatching(this.reel) ? el('button', { class: 'sim-watch', title: 'Watch it back (B while flying)', html: `${svgMarkup('play')}<span>Watch that flight back</span>`, onclick: () => this.watch() }) : null,
        this.lookBtn = el('button', { class: 'sim-look', title: 'Move over the map freely, no quad needed', html: `${svgMarkup('locate')}<span>Look around without flying</span>`, onclick: () => this.lookAround() }),
        el('p', {}, 'Practice only. Whether you can fly here for real is on the spot\u2019s page. Settings save by themselves on this device.')));
    this.syncGo();
  }

  syncGo() {
    if (!this.goBtn) return;
    this.goBtn.textContent = !this.warm ? 'Getting ready\u2026' : this.state === 'paused' ? (this.restart ? 'Start again from take-off' : 'Carry on') : this.radio ? 'Fly' : 'Fly with the keyboard';
    this.goBtn.disabled = !this.warm || Boolean(this.teacher) || this.seeking;
    if (this.lookBtn) this.lookBtn.disabled = !this.warm;
  }

  // Which control is on which stick, left across, left up, right across, right up
  stickOrder() {
    const m = STICK_MODE[this.map?.sprung ? 2 : this.set.stickMode];      // gamepads are always laid out as mode 2
    return this.map?.swap ? m.map((k) => ({ yaw: 'roll', roll: 'yaw' }[k] || k)) : m;
  }

  stickPicture() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 220 100');
    svg.setAttribute('class', 'sim-sticks');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Your sticks, live');
    svg.innerHTML = [55, 165].map((x) => `<rect x="${x - 42}" y="8" width="84" height="84" rx="14"/><path d="M${x} 14v72M${x - 36} 50h72"/>`).join('')
      + '<circle class="want" r="11" visibility="hidden"/><line/><line/><circle class="dot" r="8"/><circle class="dot" r="8"/>';
    const dots = [...svg.querySelectorAll('.dot')], arms = [...svg.querySelectorAll('line')], want = svg.querySelector('.want');
    return {
      svg,
      show: (s) => {
        const mode = this.stickOrder(), at = (k) => (k === 'throttle' && !this.map?.sprung ? s[k] * 2 - 1 : s[k]);
        [0, 1].forEach((i) => {
          const c = i ? 165 : 55, x = c + at(mode[i * 2]) * 34, y = 50 - at(mode[i * 2 + 1]) * 34;
          dots[i].setAttribute('cx', x); dots[i].setAttribute('cy', y);
          for (const [k, v] of [['x1', c], ['y1', 50], ['x2', x], ['y2', y]]) arms[i].setAttribute(k, v);
        });
      },
      // a ghost making the move being asked for
      ghost: (step, t) => {
        const mode = STICK_MODE[this.set.stickMode], i = mode.indexOf(step);
        want.setAttribute('visibility', i < 0 ? 'hidden' : 'visible');
        dots.concat(arms).forEach((o) => o.setAttribute('visibility', 'hidden'));
        if (i < 0) return;
        const u = Math.min(1, (t % 1.8) / 0.7), e = u * u * (3 - 2 * u), v = step === 'throttle' ? e * 2 - 1 : e;
        want.setAttribute('cx', (i > 1 ? 165 : 55) + (i % 2 ? 0 : v * 34));
        want.setAttribute('cy', 50 - (i % 2 ? v * 34 : 0));
      },
    };
  }

  controlsTab() {
    const pad = this.pad;
    if (!pad) {
      return [
        el('h3', {}, 'Plug in your radio'),
        el('ol', { class: 'sim-steps' },
          el('li', {}, 'Connect it to this computer with a USB data cable.'),
          el('li', {}, 'If the radio asks, choose ', el('b', {}, 'USB Joystick (HID)'), '.'),
          el('li', {}, 'Move a stick.')),
        el('p', { class: 'sim-wait' }, 'Looking for it\u2026'),
        el('h3', {}, 'No radio?'),
        el('p', {}, el('kbd', {}, 'W'), el('kbd', {}, 'S'), ' up and down, ', el('kbd', {}, 'A'), el('kbd', {}, 'D'), ' turn, arrow keys lean. ', el('kbd', {}, 'Shift'), ' with an arrow does a flip or a roll. It levels and holds height by itself. A gamepad works too.'),
      ];
    }
    const pic = this.stickPicture();
    const name = this.set.radios[this.padKey]?.name || radioName(pad.id);
    if (this.teacher) {
      const h = el('h3', {}), t = el('p', { class: 'sim-ask' }), dots = el('div', { class: 'sim-dots' }, this.teacher.steps.map(() => el('i', {})));
      let shown = null, t0 = 0;
      this.live = (now) => {
        const { step, i } = this.teacher;
        if (step !== shown) {
          shown = step; t0 = now;
          [h.textContent, t.textContent] = TEACH[step] || ['Done', ''];
          [...dots.children].forEach((d, q) => { d.className = q < i ? 'done' : q === i ? 'now' : ''; });
        }
        if (this.teacher.wait) t.textContent = this.teacher.wait.down ? 'Now all the way back down.' : 'Got it. Let go.';
        pic.ghost(step, now - t0);
      };
      return [h, t, pic.svg, dots, this.modeRow(), el('button', { class: 'sim-link', onclick: () => { this.teacher = null; this.drawCard(); } }, 'Cancel')];
    }
    if (!this.map) {
      const guess = guessMap(pad);
      if (guess) {
        this.live = () => pic.show(readSticks(guess, this.pad));
        return [
          el('h3', {}, `${name} found`),
          el('p', {}, 'Move your sticks. Does the picture copy them?'),
          pic.svg,
          el('div', { class: 'sim-two' },
            el('button', { class: 'sim-yes', onclick: () => this.learn(guess, name) }, 'Yes, that\u2019s right'),
            el('button', { onclick: () => { this.teacher = new Teacher(); this.drawCard(); } }, 'No, show it')),
          this.modeRow(),
        ];
      }
      this.live = () => { if (guessMap(this.pad)) this.drawCard(); };      // throttle came down: a guess is possible now
      return [
        el('h3', {}, `${name} found`),
        el('p', {}, 'Pull the throttle right down and let the other stick centre. Or show it your sticks in four moves:'),
        el('button', { class: 'sim-yes', onclick: () => { this.teacher = new Teacher(); this.drawCard(); } }, 'Set up my sticks'),
      ];
    }
    const label = { arm: ['Arm', 'by itself'], mode: ['Self-level', 'off'], reset: ['Reset', 'R key, or by itself'] };
    const what = (s) => (s.b != null ? `CH${s.b + 9}` : `CH${s.a + 1}`);
    const rows = SWITCHES.filter((k) => !this.map.sprung || k === 'reset').map((k) => {          // a gamepad arms and levels by itself
      const sw = this.map.switches[k], busy = this.finder?.for === k;
      const lamp = el('i', { class: 'sim-lamp' });
      return { k, lamp, row: el('div', { class: 'sim-row' }, lamp, el('span', {}, label[k][0]),
        el('em', {}, busy ? 'Flip the switch now' : sw ? (this.map.sprung ? 'Button' : what(sw)) : label[k][1]),
        el('button', { onclick: () => { this.finder = busy ? null : Object.assign(new SwitchFinder(this.map, this.pad), { for: k }); this.drawCard(); } }, busy ? 'Cancel' : sw ? 'Change' : 'Set'),
        sw && !busy ? el('button', { 'aria-label': `Clear ${label[k][0]}`, onclick: () => { delete this.map.switches[k]; this.keep(); this.drawCard(); } }, '\u00d7') : null) };
    });
    this.live = () => {
      pic.show(readSticks(this.map, this.pad));
      rows.forEach((r) => r.lamp.classList.toggle('on', switchOn(this.map.switches[r.k], this.pad)));
    };
    return [
      el('h3', { class: 'sim-ok' }, `${name} ready`),
      pic.svg,
      this.map.sprung ? el('p', {}, `Left stick climbs and ${this.map.swap ? 'leans sideways, right stick turns and leans forward' : 'turns, right stick leans'}. It holds height when you let go.`) : this.modeRow(),
      this.swapRow(),
      el('h3', {}, 'Switches ', el('small', {}, 'optional')),
      ...rows.map((r) => r.row),
      this.map.sprung ? null : el('button', { class: 'sim-link', onclick: () => { this.teacher = new Teacher(); this.drawCard(); } }, 'Sticks wrong? Set them up again'),
    ];
  }

  modeRow() {
    return el('label', { class: 'sim-row' }, el('span', {}, 'Stick mode'),
      this.select([1, 2, 3, 4].map((m) => [m, m === 2 ? 'Mode 2 (throttle left)' : m === 1 ? 'Mode 1 (throttle right)' : `Mode ${m}`]), this.set.stickMode, (v) => { this.set.stickMode = Number(v); this.save(); }));
  }

  swapRow() {
    const i = el('input', { type: 'checkbox', checked: Boolean(this.map.swap), onchange: () => { this.map.swap = i.checked; this.keep(); this.drawCard(); } });
    return el('label', { class: 'sim-check' }, i, el('span', {}, 'Swap yaw and roll'));
  }

  // On two tabs: people look for it with the flying, and with the antennas
  powerRow() {
    return el('label', { class: 'sim-row' }, el('span', {}, 'VTX power'),
      this.select(POWERS_MW.map((m) => [m, `${m} mW${m === 25 ? ' (UK limit)' : ''}`]), this.set.powerMw, (v) => { this.set.powerMw = Number(v); this.save(); }));
  }

  // A photo from above, fetched when it scrolls into view
  satPic(at) {
    const box = el('i', { class: 'sim-sat' });
    if (!at) return box;
    this.seen ||= new IntersectionObserver((l) => l.forEach((e) => {
      if (!e.isIntersecting) return;
      this.seen.unobserve(e.target);
      const t = satTiles(e.target._at, e.target.clientWidth, e.target.clientHeight);
      e.target.style.backgroundImage = t.map((q) => `url("${q.url}")`).join(',');
      e.target.style.backgroundPosition = t.map((q) => `${q.x}px ${q.y}px`).join(',');
    }), { rootMargin: '200px' });
    box._at = at;
    this.seen.observe(box);
    return box;
  }

  /** The map over everything: where you are, where you've just been, and a tap to take off somewhere else */
  async openMap() {
    if (this.mapOpen || !this.country) return;
    const { atlas } = this.country, [e, n] = atlas.home, { roam } = this, q = roam ? roam.p : this.quad.p, mark = (this.mapOpen = {});
    const here = (x, z) => atlas.toLonLat(e + x, n - z), [a, b, c, w] = this.quad.q, f = roam ? [roam.move.dir()[0], roam.move.dir()[2]] : [-2 * (a * c + b * w), 2 * (a * a + b * b) - 1];
    try {
      const [{ flyMap }, worlds] = await Promise.all([import('./flymap.js'), places.maps?.()]);
      if (this.mapOpen !== mark || !this.on) return;          // Escape meanwhile, or gone
      if (this.state === 'fly') { this.mapOpen = null; return; }          // carried on without it
      mark.map = await flyMap({ holder: this.root, at: here(q[0], q[2]), turned: (Math.atan2(f[0], -f[1]) * 180) / Math.PI, trail: this.reel.way().map(([x, z]) => here(x, z)), worlds: worlds || { regions: [] },
        toLonLat: (x, y) => atlas.toLonLat(x, y), toBng: (a, b) => atlas.toBng(a, b), style: places.style,
        ...(roam && { verb: 'Look around here' }),
        go: (x) => { if (roam) { if (this.roam === roam) roam.jump(Math.round(x.bng[0]) - e, n - Math.round(x.bng[1])); return; } places.jumped = true; this.close(); places.land(x); }, closed: () => { if (this.mapOpen === mark) this.mapOpen = null; } });
      if (!this.on || this.state === 'fly' || this.mapOpen !== mark) mark.map.close();
    } catch (err) { console.warn('map:', err); this.mapOpen = null; }
  }

  placesTab() {
    const { features, now, others } = places.list(), q = (this.looking ||= { kind: 'all', find: '', most: 24 });
    const grid = el('div', { class: 'sim-places' }), note = el('p', { class: 'sim-note', 'aria-live': 'polite' });
    const go = (x) => { places.jumped = true; places.look = x.look || null; if (x.drone) { this.set.quad = this.key; this.save(); }          // another drone's spot, but you keep the quad you fly
      this.close(); places.go(x.id, x.drone); }, famous = () => famousCards(this.country?.famous, features, { find: q.find, not: now, others: others?.() }).filter((x) => !x.here);
    const found = () => (q.kind === 'famous' ? famous() : [...(q.kind === 'all' ? famous() : []), ...cards(features, { ...q, not: now })]);
    // An address or postcode: looked up when asked for, not while typing
    const there = el('div', { class: 'sim-there', 'aria-live': 'polite' }), lookUp = async () => {
      const want = q.find.trim(); if (want.length < 3 || !places.find) return;
      there.replaceChildren(el('p', { class: 'sim-wait' }, 'Looking it up'));
      const got = await places.find(want).catch(() => []);
      if (!there.isConnected || q.find.trim() !== want) return;
      const can = got.filter((x) => x.built);
      if (can.length && !found().length) note.textContent = '';
      there.replaceChildren(can.length ? el('div', { class: 'sim-places' }, can.map((x) => el('button', { class: 'sim-place', onclick: () => { places.jumped = true; this.close(); places.land(x); } },
        this.satPic(x.at), el('b', {}, x.name), el('span', {}, x.where)))) : el('p', { class: 'sim-note' }, got.length ? `${got[0].name} is outside the area you can fly so far.` : 'No address or postcode like that.'));
    };
    const ask = () => there.replaceChildren(...(places.find && q.find.trim().length >= 3 ? [el('button', { class: 'sim-more', onclick: lookUp }, `Take off at \u201c${q.find.trim()}\u201d`)] : []));
    const draw = () => {
      const got = found();
      note.textContent = got.length ? `${got.length} real place${got.length > 1 ? 's' : ''} to fly, best first. Pictures \u00a9 Esri, Maxar, Earthstar Geographics.` : q.find.trim().length >= 3 && places.find ? 'No spot by that name. Press Enter to look it up as an address or postcode.' : 'Nothing matches. Try another word or kind.';
      grid.replaceChildren(...got.slice(0, q.most).map((x) => el('button', { class: 'sim-place', onclick: () => go(x) },
        this.satPic(x.at), el('b', {}, x.title), el('span', {}, [x.where, x.note].filter(Boolean).join(' \u00b7 ')))),
      ...(got.length > q.most ? [el('button', { class: 'sim-more', onclick: () => { q.most += 24; draw(); } }, 'Show more')] : []));
    };
    const chips = el('div', { class: 'sim-kinds', role: 'group', 'aria-label': 'Kind of place' });
    const paint = () => chips.replaceChildren(...(this.country?.famous?.length ? [KINDS[0], ['famous', 'Famous'], ...KINDS.slice(1)] : KINDS).map(([k, l]) => el('button', { 'aria-pressed': String(q.kind === k), onclick: () => { q.kind = k; q.most = 24; paint(); draw(); } }, l)));
    paint(); ask();
    if (this.country?.famous?.length && !this.askedMore) { this.askedMore = true; places.more?.().then(() => { if (grid.isConnected) draw(); }, () => { this.askedMore = false; }); }
    setTimeout(draw);            // once the card holds it: the pictures load as they scroll into view
    // one line a day, the same for everybody who flies this drone
    const daily = lineOfTheDay(features, today()), day = daily && el('button', { class: 'sim-day', onclick: () => { this.set.fly = 'line'; this.save(); if (daily.id === now) { this.tab = 'flight'; this.restart = true; this.setWind(); this.startRun(); this.drawCard(); } else go(daily); } }, this.satPic(daily.at), el('span', {}, el('i', {}, 'Line of the day'), el('b', {}, daily.title), daily.where && el('small', {}, daily.where)));
    return [
      day,
      el('div', { class: 'sim-find' },
        el('input', { type: 'search', placeholder: 'Place or postcode', 'aria-label': 'Place, address or postcode', value: q.find, onkeydown: (e) => { if (e.key === 'Enter') lookUp(); }, oninput: (e) => { q.find = e.target.value; q.most = 24; ask(); draw(); } }),
        ...(this.country && places.style ? [el('button', { onclick: () => this.openMap() }, 'Map')] : []),
        el('button', { onclick: () => { const got = found().slice(0, 80); if (got.length) go(got[Math.floor(Math.random() * got.length)]); } }, 'Surprise me')),
      there, chips, note, grid,
    ];
  }

  tourNote() {
    if (this.tour === undefined) return el('p', { class: 'sim-wait' }, 'Looking for places to visit nearby');
    if (!this.tour) return el('p', {}, 'Nothing that stands out near this spot. Fly around instead.');
    const best = Number((store(TOUR_KEY, {}) || {})[this.tourId]) || 0;
    return el('div', {}, el('p', {}, `${(this.tour.length / 1000).toFixed(1)} km round real places here, then home. Fly over each beam of light, in order. `, best ? el('b', {}, `Your best: ${lapTime(best)}`) : 'No time set yet.'),
      el('ol', { class: 'sim-steps' }, this.tour.stops.map((x) => el('li', {}, about(x)))),
      this.set.analog && this.set.range === 'real' ? el('p', { class: 'sim-note' }, 'You may lose the picture on the way. For an easy ride set Range to Free, below.') : null);
  }

  rangeRow() {
    return el('label', { class: 'sim-row' }, el('span', {}, 'Range'),
      this.select([['real', 'Real, it can drop out'], ['free', 'Never drops out']], this.set.range, (v) => { this.set.range = v; this.save(); }));
  }

  select(options, value, on) {
    const s = el('select', { onchange: () => on(s.value) }, options.map(([v, l]) => el('option', { value: v, selected: String(v) === String(value) }, l)));
    return s;
  }

  slider(label, value, { min, max, step = 1, unit = '' }, on) {
    const out = el('output', {}, `${value}${unit}`);
    const i = el('input', { type: 'range', min, max, step, value, oninput: () => { out.textContent = `${i.value}${unit}`; on(Number(i.value)); } });
    return el('label', { class: 'sim-slide' }, el('span', {}, label), out, i);
  }

  toggle(label, key, on) {
    const i = el('input', { type: 'checkbox', checked: this.set[key], onchange: () => { this.set[key] = i.checked; this.save(); on?.(); } });
    return el('label', { class: 'sim-check' }, i, el('span', {}, label));
  }

  choice(name, options, value, on) {
    return el('div', { class: options.length > 4 ? 'sim-seg two' : 'sim-seg', role: 'radiogroup', 'aria-label': name }, options.map(([v, l]) => el('button', {
      role: 'radio', 'aria-checked': String(v === value), onclick: () => on(v),
    }, l)));
  }

  flightTab() {
    const s = this.set, w = this.today, best = this.course && this.best;
    const row = (l, x) => el('label', { class: 'sim-row' }, el('span', {}, l), x);
    const say = (v) => `${Math.round(v.mean)} mph, gusts ${Math.round(v.gust)}, from the ${COMPASS[Math.round((v.from % 360) / 45) % 8]}`;
    const gaps = this.course?.rings.filter((r) => r.gap).length;
    const track = !this.landed && this.lineShow?.track, lines = this.p.orderedLineEntries(), mine = this.racing ? 'line' : 'free';
    const name = this.pad && (this.set.radios[this.padKey]?.name || radioName(this.pad.id));
    return [
      el('p', { class: 'sim-note sim-ready' }, !this.pad ? 'No radio plugged in. The keyboard works too: see Controls.' : this.map ? `${name} ready.` : `${name} needs setting up: see Controls.`),
      this.lost ? el('p', { class: 'sim-note' }, 'That place couldn\u2019t be loaded, so you start at the nearest spot.') : this.landed && this.from?.name ? el('p', { class: 'sim-note' }, `Taking off at ${this.from.name}.`) : null,
      this.choice('What to do', [['first', 'First flight'], ['free', 'Fly around'], ['style', 'Freestyle'], this.course && ['line', 'Fly the line'], this.country && ['tour', 'Tour']].filter(Boolean), s.fly === 'tour' && !this.country ? 'free' : s.fly, (v) => { this.newcomer = false; if (v === s.fly) return; s.fly = v; this.learntFor = 0; this.restart = true; this.save(); this.setWind(); this.setLesson(); this.setTour(); if (this.seeking) this.respawn(); else this.startRun(); this.drawCard(); }),
      s.fly === 'first' ? el('p', {}, 'Never flown? Five small steps, a couple of minutes: climb, hold still, turn, fly to a light and land. No wind, and it levels itself.') :
      s.fly === 'style' ? this.styleNote() :
      s.fly === 'tour' && this.country ? this.tourNote() :
      s.fly === 'line' && this.course ? el('p', {}, `The line from Watch line${this.course.laps ? `, there and back ${['', 'once', 'twice'][this.course.laps] || `${this.course.laps} times`}` : ''}: ${Math.round(this.course.length)} m, ${gaps ? `${gaps} gap${gaps > 1 ? 's' : ''} to thread` : 'no gaps'}. The clock starts when you leave the ground. `,
        best ? el('b', {}, `Your best: ${lapTime(best.t)}`) : 'No time set yet.') : el('p', {}, this.course ? `No clock, no rings. ${this.country ? 'Go anywhere: the country carries on past the spot.' : 'Go anywhere inside the model.'}` : 'This spot has no line yet. Draw one in the 3D view and it can be flown against the clock.'),
      s.fly === 'line' && this.course ? this.medalRow(best) : null,
      this.sadly ? el('p', { class: 'sim-note' }, 'The run in that link can\u2019t be raced any more: the line here has changed since.') : null,
      this.duel ? el('p', { class: 'sim-dare' }, el('b', {}, `You\u2019ve been challenged: beat ${lapTime(this.duel.t)} on this line.`), ` Flown with the ${QUADS[this.duel.quad].label}. Their ghost flies with you.`) : null,
      this.raceCode ? el('button', { class: 'sim-link', onclick: (e) => this.copyLink(e.currentTarget, 'Race copied. Send it to someone', { race: this.raceCode }) }, 'Challenge a friend to race your ghost') : null,
      s.fly === 'line' && this.course ? this.toggle(this.duel ? 'Show their ghost' : 'Race the ghost of your best run', 'ghost', () => this.makeGhost()) : null,
      track ? row('Show the line', this.select([['off', 'Off'], ['next', 'Next stretch'], ['all', 'Whole line']], s.showLine[mine], (v) => { s.showLine[mine] = v; this.save(); this.drawCard(); })) : null,
      !this.landed && lines.length > 1 && (this.racing || this.showing !== 'off' || !track) ? row('Which line', this.select(lines.map((l) => [l.idx, l.label]), this.p.activeLineIdx, (v) => this.pickLine(Number(v)))) : null,
      row('Wind', this.select([['now', 'Today\u2019s, here'], ['none', 'None'], ['breeze', 'Breezy'], ['windy', 'Windy']], s.wind, (v) => { s.wind = v; this.save(); this.setWind(); this.drawCard(); })),
      el('p', { class: 'sim-note' }, s.wind === 'none' ? 'Still air.' : s.wind === 'now' ? (w ? [say(w), '. Calmer behind buildings and trees. ', weatherCredit(w.source)] : 'No forecast right now, so still air.') : [say(WINDS[s.wind]), '.']),
      s.analog ? this.powerRow() : null,
      s.analog ? this.rangeRow() : null,
      row('Light', this.select([['summer', 'Summer afternoon'], ...Object.entries(SKIES).map(([k, v]) => [k, v.name]), ['now', 'As in the 3D view']], s.light, (v) => { s.light = v; this.save(); this.applyLight(); })),
      this.country ? row('Trees', this.select([['summer', 'Summer green'], ['autumn', 'Autumn']], s.season, (v) => { s.season = v; this.save(); this.applyLight(); })) : null,
      this.toggle('After a crash, carry on from where it landed', 'flip'),
      this.toggle('Battery never runs out', 'endless', () => { this.quad.infiniteBattery = s.endless; }),
      this.toggle('Show every gap and power lines', 'guides', () => this.applyGuides()),
      this.linkable && el('button', { class: 'sim-link', onclick: (e) => this.copyLink(e.currentTarget, 'Link copied. It opens straight into the simulator') }, 'Copy a link to fly here'),
    ];
  }

  quadTab() {
    const t = this.tune;
    return [
      el('div', { class: 'sim-quads', role: 'radiogroup', 'aria-label': 'Quad' }, QUAD_KEYS.map((k) => el('button', {
        role: 'radio', 'aria-checked': String(k === this.key), onclick: () => { const was = this.key; this.set.quad = k; this.save(); if (k === was) return; if (this.state !== 'paused') this.state = 'menu'; this.makeQuad(); this.drawCard(); },
      }, el('b', {}, QUADS[k].label), el('span', {}, QUADS[k].blurb)))),
      this.choice('Flight mode', [['acro', 'Acro'], ['angle', 'Self-level']], this.set.mode, (v) => { this.set.mode = v; this.save(); this.drawCard(); }),
      this.slider('Camera tilt', t.tilt, { min: 0, max: 60, unit: '\u00b0' }, (v) => { t.tilt = v; this.save(); }),
      this.slider('Lens width', t.hfov, { min: 80, max: 128, unit: '\u00b0' }, (v) => { t.hfov = v; this.save(); }),
      el('button', { class: 'sim-link', onclick: () => { this.tab = 'rates'; this.drawCard(); } }, 'Change how fast it turns (Rates)'),
    ];
  }

  videoTab() {
    const s = this.set, row = (l, x) => el('label', { class: 'sim-row' }, el('span', {}, l), x);
    return [
      this.choice('Picture', [[true, 'Analog'], [false, 'Clean']], s.analog, (v) => { s.analog = v; this.save(); this.drawCard(); }),
      ...(s.analog ? [
        el('p', {}, 'The static is worked out from where the pilot stands: distance, buildings, trees and antennas. Move the pilot in Signal, then come back.'),
        this.powerRow(),
        this.rangeRow(),
        row('Goggle antennas', this.select(Object.entries(ANTENNAS).map(([k, a]) => [k, a.label]), s.antenna, (v) => { s.antenna = v; this.save(); })),
      ] : []),
      this.slider('Satellite picture', Math.round(uSat.value * 100), { min: 0, max: 100, step: 5, unit: '%' }, (v) => setSatMix(v / 100)),
      el('p', { class: 'sim-note' }, 'All of it is the photo, none of it is a painted version. The [ and ] keys change it while you fly.'),
      this.toggle('Paint the ground close to you', 'nearPaint', () => simPicture(true, s.nearPaint)),
      ...(this.country ? [this.toggle('Street names', 'streets')] : []),
      ...(this.country ? [this.toggle('Cars, trains and people', 'traffic', () => this.country?.noCars(!s.traffic))] : []),
      this.toggle('Grass close to the ground', 'grass', () => { this.lite = false; this.pace.giveBack('grass'); }),
      this.toggle('Numbers on screen (OSD)', 'osd'),
      this.toggle('Full screen when flying', 'fullscreen'),
      this.slider('Sound', Math.round(s.volume * 100), { min: 0, max: 100, step: 5, unit: '%' }, (v) => { s.volume = v / 100; this.sound?.setVolume(s.volume); this.save(); }),
    ];
  }

  // ---------- radio

  learn(map, name) {
    this.map = map;
    this.teacher = null;
    this.set.radios[this.padKey] = { name, map };
    this.save();
    this.drawCard();
  }

  keep() {
    if (!this.pad || !this.map) return;
    this.set.radios[this.padKey] = { name: this.set.radios[this.padKey]?.name || radioName(this.pad.id), map: this.map };
    this.save();
  }

  get radio() { return Boolean(this.pad && this.map); }

  pollPad(dt) {
    let pad = null;
    try { pad = pickPad(navigator.getGamepads?.()); } catch { /* blocked by the browser: keyboard only */ }
    const key = pad ? radioKey(pad.id) : null;
    // browsers lose sight of a controller for a moment when the window changes (full screen): everything waits for it
    if (!pad && this.padKey && this.state === 'fly' && performance.now() - (this.blindAt ||= performance.now()) < 1200) return;
    this.blindAt = 0;
    this.pad = pad;
    if (key !== this.padKey || (pad && pad.index !== this.padAt)) {          // two of the same radio: the other one
      this.padKey = key; this.padAt = pad?.index;
      this.teacher = this.finder = null;
      this.held = {};
      this.map = pad ? this.set.radios[key]?.map || (pad.mapping === 'standard' ? JSON.parse(JSON.stringify(PAD_MAP)) : null) : null;
      // a radio only shows itself once a stick or a button moves, which may be just after take-off was pressed
      if (this.state === 'fly' && this.map && !this.wasPad && !this.quad.flightT) { this.wasPad = true; this.drawCard(); return; }
      if (pad) this.wasPad = true;
      if (this.state !== 'menu') this.restart = true;            // whatever comes back starts from the ground, disarmed
      if (this.state === 'fly') this.pause(pad ? 'A different controller took over.' : 'The radio was unplugged.');
      else if (this.state !== 'fly') { if (pad && !this.map) this.tab = 'controls'; this.drawCard(); }
    }
    if (!pad) return;
    if (this.teacher) {
      this.teacher.feed(pad, dt);
      if (this.teacher.done) this.learn({ ...this.teacher.map, switches: this.map?.switches || {} }, radioName(pad.id));
      return;
    }
    if (this.finder) {
      const sw = this.finder.feed(pad, dt);
      if (sw) {
        this.map.switches[this.finder.for] = sw;
        this.finder = null;
        this.keep();
        this.drawCard();
      }
    }
    if (this.map && !this.map.sprung && widen(this.map, pad)) this.dirty = true;
    if (this.dirty && this.state !== 'fly') { this.dirty = false; this.keep(); }
  }

  key_(e, down) {
    if (e.key === 'Escape' && e.target?.matches?.('input[type="search"]') && e.target.value) { e.stopPropagation(); return; }     // clears the box first
    // by what is printed on the key: on many keyboards a bracket needs Alt
    if (down && (this.state === 'fly' || this.roam) && !e.metaKey && (e.key === '[' || e.key === ']')) { e.preventDefault(); e.stopPropagation(); this.mixBy(e.key === '[' ? -0.1 : 0.1); return; }
    if (!down) this.keys.delete(e.code);          // also with Ctrl held, or it stays down
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (this.mapOpen) { if (down && (e.key === 'Escape' || e.code === 'KeyM')) { e.preventDefault(); e.stopPropagation(); if (this.mapOpen.map) this.mapOpen.map.close(); else this.mapOpen = null; } return; }
    if (this.replay || this.roam) { if ((this.replay || this.roam).key(e, down)) { e.preventDefault(); e.stopPropagation(); } return; }
    if (this.state !== 'fly') {
      if (down && e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); if (this.finder || this.teacher) { this.finder = this.teacher = null; this.drawCard(); } else this.close(); }
      return;
    }
    e.stopPropagation();
    if (down && e.shiftKey && e.code.startsWith('Arrow') && !(this.radio && !this.map.sprung)) { e.preventDefault(); if (!e.repeat) this.keyTrick(...KEYS[e.code]); return; }
    if (KEYS[e.code]) { e.preventDefault(); if (down) this.keys.add(e.code); else this.keys.delete(e.code); return; }
    if (!down || e.repeat) return;
    if (e.key === 'Escape') this.pause();
    else if (e.code === 'KeyR') this.respawn();
    else if (e.code === 'KeyV') this.nextView();
    else if (e.code === 'KeyB') this.watch();
    else if (e.code === 'KeyM' && this.country) { this.pause(); this.openMap(); }
    else return;
    e.preventDefault();
  }

  // Shift and an arrow: once round, for whoever has no radio
  keyTrick(axis, dir) {
    const q = this.quad;
    if (this.trick || !q.armed || q.crashed) return;
    if (q.p[1] - this.floor(q.p) < ROOM_M) { this.say('Climb a little first: a flip needs room'); this.sayFor = 1.6; return; }
    this.trick = new KeyTrick(axis, dir);
  }

  // ---------- flying

  fly() {
    if (!this.warm || !this.on || this.seeking) return;
    this.quad.rates = this.tune.rates;
    this.quad.infiniteBattery = this.set.endless;
    if (this.restart) this.respawn();
    this.restart = false;
    this.menuEye = null;
    this.held = {};                // switches moved in the menu don't count as flicked now
    this.lowFor = this.downFor = 0;
    this.state = 'fly';
    this.keys.clear();
    this.finder = null;
    this.card.hidden = true;
    this.hud.hidden = false;
    this.p.wrap.classList.add('sim-flying');
    this.save();
    document.activeElement?.blur?.();
    if (this.set.fullscreen && !document.fullscreenElement && this.p.wrap.requestFullscreen) {
      this.p.wrap.requestFullscreen().then(() => { this.wentFull = true; }).catch(() => {});
    }
    // sticks don't count as using the computer: without this the screen sleeps mid-flight
    navigator.wakeLock?.request('screen').then((w) => { this.wake?.release?.().catch(() => {}); this.wake = w; }).catch(() => {});
    if (!this.sound && this.set.volume > 0) this.sound = new MotorSound(this.spec, this.set.volume);
    this.sound?.resume();
    this.goggles.setLens(this.tune.hfov, this.aspect());
    this.setView(this.view);
    if (!(this.racing ? this.run : this.touring ? this.tourRun : this.styling ? this.style : this.learning ? this.lesson : this.run)?.going) this.startRun();      // carrying on after a pause keeps what you had
    this.trace.clear();
    clearInterval(this.poll);
    this.poll = setInterval(() => this.sample(), 4);
    this.acc = 0;
    this.lastField = 0;
    this.last = performance.now();
  }

  pause(why = null) {
    if (this.state !== 'fly') return;
    this.state = 'paused';
    this.goalBox.classList.remove('on'); this.goalFor = 0;
    this.keepBook();
    this.sound?.hush();
    this.card.hidden = false;
    this.hud.hidden = true;
    this.p.wrap.classList.remove('sim-flying');
    clearInterval(this.poll);
    this.linearSky(false);
    this.drawCard();
    this.say(why || '');
  }

  meetCar(cars) {
    const q = this.quad, i = cars.hit(q.p[0], q.p[1], q.p[2], this.spec.arm[0] * 1.3);
    if (i >= 0 && i !== this.carHit) {
      const e = i * 4, d = cars.dir, y = 2 * (d[e] * d[e + 2] - d[e + 3] * d[e + 1]), x = 1 - 2 * (d[e + 1] ** 2 + d[e + 2] ** 2), v = cars.speed[i], along = [x * v, 0, y * v];
      const hard = Math.hypot(q.v[0] - along[0], q.v[1], q.v[2] - along[2]);
      for (let k = 0; k < 3; k++) q.v[k] = along[k] * 0.8 - (q.v[k] - along[k]) * 0.25 + (k === 1 ? 1.5 : 0);        // thrown off it
      if (q.armed && !q.crashed && hard > this.spec.crash) q.crash('car', hard);
    }
    this.carHit = i;
  }

  meetBarrier() {
    const q = this.quad, on = this.country.crossings?.hit(q.p[0], q.p[1], q.p[2], this.spec.arm[0], this.country.trains.ground) || false;
    if (on && !this.gateHit) {
      const hard = Math.hypot(...q.v);
      for (let k = 0; k < 3; k++) q.v[k] *= -0.3;
      if (q.armed && !q.crashed && hard > this.spec.crash) q.crash('barrier', hard);
    }
    this.gateHit = on;
  }

  // Yourself, standing there with the goggles on
  meetPilot() {
    const q = this.quad, o = this.pilot, r = this.spec.arm[0], h = o ? q.p[1] - (o.y - EYE) : -9, on = Boolean(o) && h > -r && h < 1.76 + r && Math.hypot(q.p[0] - o.x, q.p[2] - o.z) < 0.24 + r;
    if (on && this.pilotHit === false) {
      const hard = Math.hypot(...q.v);
      for (let k = 0; k < 3; k++) q.v[k] *= -0.3;
      if (q.armed && !q.crashed && hard > this.spec.crash) q.crash('pilot', hard);
    }
    this.pilotHit = on;
  }

  // Wind turbines: the tower stands, a blade knocks you out of the sky
  meetTurbine(mills, dt) {
    const q = this.quad, got = mills.hit(q.p[0], q.p[1], q.p[2], this.spec.arm[0] * 1.2, dt);
    if (!got) { this.millHit = false; return; }
    const { n, v, out } = got, rel = [0, 1, 2].map((k) => q.v[k] - v[k]), into = rel[0] * n[0] + rel[1] * n[1] + rel[2] * n[2], hard = got.part === 'blade' ? Math.hypot(...rel) : Math.max(0, -into);
    for (let k = 0; k < 3; k++) { q.p[k] += n[k] * out; if (into < 0) q.v[k] -= n[k] * into * 1.3; if (got.part === 'blade' && !this.millHit) q.v[k] += v[k] * 0.3; }
    if (!this.millHit && q.armed && !q.crashed && hard > this.spec.crash) q.crash('turbine', hard);
    this.millHit = got.part === 'blade';
  }

  // Trains: the same, but nothing gives
  meetTrain(trains) {
    this.meetBarrier();
    const q = this.quad, i = trains.hit(q.p[0], q.p[1], q.p[2], this.spec.arm[0] * 1.3);
    if (i >= 0 && i !== this.trainHit) {
      const v = trains.speed, along = [v[i * 3], 0, v[i * 3 + 2]], hard = Math.hypot(q.v[0] - along[0], q.v[1], q.v[2] - along[2]);
      for (let k = 0; k < 3; k++) q.v[k] = along[k] * 0.8 - (q.v[k] - along[k]) * 0.3 + (k === 1 ? 1.5 : 0);
      if (q.armed && !q.crashed && hard > this.spec.crash) q.crash('train', hard);
    }
    this.trainHit = i;
  }

  eyeOf(p) { return (this.eyeAt ||= new THREE.Vector3()).set(...p); }

  // Water, leaves, cars and sky at t seconds, for a film with a clock of its own
  surroundings(t, dt, eye) {
    if (this.p.waterU) this.p.waterU.uTime.value = t;
    windNow(this.wind, t);
    this.clouds(t);
    if (!this.country) return;
    if (this.set.traffic) this.country.drive(dt, eye);
    this.country.wildlife(dt, eye, this.quad.p); this.country.turnMills(dt, eye, this.wind);
    if (this.country.waterU !== this.p.waterU) this.country.waterU.uTime.value = t;
    this.p.skyMesh.position.copy(eye);
    this.haze();
  }

  // Between frames: just the sticks
  sample() {
    if (this.state !== 'fly' || !this.radio || this.map.sprung) return;
    try {
      const pad = navigator.getGamepads()[this.pad.index];
      if (pad?.connected && pad.id === this.pad.id) this.trace.push(performance.now(), readSticks(this.map, pad));
    } catch { /* the frame loop notices */ }
  }

  // Level whatever the slope, and solid. The page's own take-off mark is out of the way meanwhile
  layPad() {
    this.world.pad = platform(this.world, this.padX, this.padZ);
    if (this.p.padMesh) this.p.padMesh.visible = false;
    if (this.eyes) return;                       // only looking round
    if (!this.board) { this.board = new PadMesh(); this.p.scene.add(this.board.mesh); }
    this.board.lay(this.world.pad, this.padHeading);
  }

  /** The ground under a point, or the platform */
  floor(p) { const g = this.world.groundAt(p[0], p[2]), o = this.world.pad; return o && Math.hypot(p[0] - o.x, p[2] - o.z) < o.r ? Math.max(g, o.y) : g; }

  // Did it end up inside a building when it hit it? Asked once a crash: from in there you can't fly on
  inside() { const q = this.quad; if (this.insideOf !== q.crashed) { this.insideOf = q.crashed; this.isInside = shutIn(this.world, q.p[0], q.p[1] + 0.3, q.p[2]); } return this.isInside; }

  respawn() {
    this.trick = null;
    this.reel.cut();
    this.layPad();
    this.link.forget();
    this.quad.wind.fill(0);                                           // settle in still air
    this.quad.reset(this.padX, this.world.pad.y + 0.1, this.padZ, this.padHeading);
    for (let i = 0; i < 700; i++) this.quad.step(this.world);        // settle on its feet
    this.quad.hit = null;
    this.quad.flightT = 0;
    this.quad.used = 0;
    this.quad.amps = 0;
    this.quad.cell = 4.2;
    this.lowFor = this.downFor = 0;
    this.chase = this.off = null;
    this.home = [...this.quad.p];
    this.rest = this.quad.p[1] - this.floor(this.quad.p);
    this.wind?.calm();
    this.book.start();
    this.startRun();
    this.say('');
  }

  // kind: 'bad' (down), 'wait' (something to do first), 'ready' (it's yours); next: the line under it
  say(text, kind = '', next = '') {
    this.sayFor = 0;
    const all = text && `${kind}|${text}|${next}`;
    if (this.said === all) return;
    this.said = all;
    this.msg.className = `sim-msg ${kind}`;
    this.msg.replaceChildren(...(kind ? [el('b', {}, text), next && el('span', {}, next)].filter(Boolean) : [text]));
    this.msg.hidden = !text;
  }

  // What went wrong stays up, with what to do about it
  down(next) { this.say(this.wreck || 'Down', 'bad', next); }

  // [ and ]: less or more of the satellite picture, without stopping
  mixBy(d) {
    const v = setSatMix(Math.round((uSat.value + d) * 10) / 10);
    this.say(`Satellite ${Math.round(v * 100)}%`);
    this.sayFor = 1.5;
  }

  // ---------- watching it back

  watch() {
    if (this.state === 'fly') this.pause();
    if (this.state !== 'paused' || !worthWatching(this.reel)) return;
    this.country?.filmCars(true);
    this.replay = new Replay(this, this.reel);
    this.state = 'replay';
    this.quad = this.replay.quad;
    if (this.ghost) this.ghost.group.visible = false;          // it isn't in the film
    this.card.hidden = true;
    this.setView('chase');
    this.root.append(this.replay.root);
    this.replay.playBtn.focus({ preventScroll: true });
  }

  endReplay() {
    const r = this.replay; if (!r) return;
    r.end();
    this.sound?.hush();
    this.replay = null;
    this.quad = r.was.quad;
    this.country?.filmCars(false, this.eyeOf(this.quad.p));
    this.exposure = r.was.exposure;
    this.setView(r.was.view);
    this.linearSky(false);
    this.menuEye = null;
    this.state = 'paused';
    this.frozen = false;
    this.say('');
    this.card.hidden = false;
    this.drawCard();
    this.watchBtn?.focus({ preventScroll: true });
  }

  // ---------- looking around without a quad (roam.js)

  lookAround() {
    if (!this.warm || !this.on || this.roam || !['menu', 'paused'].includes(this.state)) return;
    this.finder = this.teacher = null;
    // from above, on the side the menu's camera was, over a tower rather than in it
    const at = this.model.group.position, away = (this.menuEye || this.cam.position).clone().sub(at).setY(0), eye = away.setLength(away.length() > 0.1 ? 65 : 0).add(at);
    eye.y = Math.max(at.y, this.world.groundAt(eye.x, eye.z)) + 45;
    for (let k = 0; k < 10 && this.world.touch(eye.x, eye.y, eye.z, 9); k++) eye.y += 12;
    this.roam = new Roam(this, eye, at);
    if (this.openAt) { this.roam.stand(this.openAt); this.openAt = null; }
    if (this.ghost) this.ghost.group.visible = false;
    this.state = 'roam';
    this.card.hidden = true;
    this.setView('chase');
    this.root.insertBefore(this.roam.area, this.card); this.root.append(this.roam.root);
    this.roam.takeBtn.focus({ preventScroll: true });
  }

  endRoam() {
    const r = this.roam; if (!r) return;
    if (this.eyes) { this.close(); return; }          // there's no menu behind it
    r.end();
    this.roam = null;
    this.state = r.was.state;
    this.setView(r.was.view);
    this.linearSky(false);
    this.menuEye = null;
    this.say('');
    this.card.hidden = false;
    this.drawCard();
    this.lookBtn?.focus({ preventScroll: true });
  }

  /** The quad to where you've looked, and off you go */
  takeOffHere() {
    const [x, z] = this.roam?.spot || []; if (!Number.isFinite(x) || !this.world.known(x, z)) return;
    this.endRoam();
    this.keepBook();
    if (this.country) { const { atlas } = this.country, [e, n] = atlas.home, bng = [Math.round(e + x), Math.round(n - z)]; this.from = { bng, at: atlas.toLonLat(...bng), name: this.country.called(x, z).street || '' }; }
    if (this.set.fly !== 'style') { this.set.fly = 'free'; this.setWind(); }          // the first flight has none
    this.restart = false; this.lost = false;
    this.wish = [x, z];
    this.comeDown();
    this.fly();
  }

  nextView() { this.setView(VIEWS[(VIEWS.indexOf(this.view) + 1) % VIEWS.length]); }

  setView(v) {
    this.view = v;
    this.link.forget();
    this.viewBtn.innerHTML = `${svgMarkup('camera')}<span>${VIEW_LABEL[v]}</span>`;
    this.chase = this.stood = this.off = null;
    this.linearSky(v === 'goggles');
    this.sharpness();
  }

  // Far things fade into exactly the sky behind them
  haze() {
    const { p } = this, c = p.scene.fog.color.copy(p.skyUniforms.uHorizon.value);
    c.setRGB(c.r ** 2.2 * 1.6, c.g ** 2.2 * 1.6, c.b ** 2.2 * 1.6);      // as the sky shader does
  }

  // The sky shader writes screen colours; the goggle picture is drawn in linear light first
  linearSky(on) { if (this.p.skyUniforms?.uLinear) this.p.skyUniforms.uLinear.value = on ? 1 : 0; }

  aspect() { return this.set.analog ? 4 / 3 : Math.max(1.2, Math.min(2.2, this.viewSize().w / this.viewSize().h)); }

  viewSize() {
    const c = this.p.canvas;
    return { w: Math.max(1, c.width || c.clientWidth), h: Math.max(1, c.height || c.clientHeight) };
  }

  control(dt) {
    const q = this.quad, c = q.cmd, sw = this.map?.switches || {};
    if (this.trick && this.radio && !this.map.sprung) { this.trick.end(q); this.trick = null; }          // somebody took the sticks
    const flick = (k) => {                            // true once, as the switch goes on
      const on = switchOn(sw[k], this.pad), was = this.held?.[k];
      this.held = { ...this.held, [k]: on };
      return on && was === false;
    };
    if (this.radio && flick('reset')) this.respawn();
    if (this.radio && !this.map.sprung) {
      const s = (this.sticks = readSticks(this.map, this.pad));
      Object.assign(c, s, { climb: null });
      q.mode = this.learning ? 'angle' : sw.mode ? (switchOn(sw.mode, this.pad) ? 'angle' : 'acro') : this.set.mode;
      const low = s.throttle < LOW;
      this.lowFor = low ? (this.lowFor || 0) + dt : 0;
      if (q.crashed) {
        this.downFor = (this.downFor || 0) + dt;
        const goOn = this.set.flip && q.canGoOn && !this.inside(), or = sw.reset ? ', or flip your reset switch' : '';
        if (!low) this.down(goOn ? `Throttle right down to carry on from here${or}` : sw.reset ? 'Flip your reset switch to start again' : 'Throttle right down to start again');
        else if (!goOn) { if (sw.reset) this.down('Flip your reset switch to start again'); else if (this.downFor > 1.6 && this.lowFor > 0.35) this.respawn(); else this.down('Back to take-off\u2026'); }
        else if (this.downFor > 0.7 && this.lowFor > 0.35) {
          q.pickUp();
          if (!q.crashed) {
            this.crashSaid = null;
            this.lowFor = this.downFor = 0;
          } else if (q.turtle) this.say('Upside down', 'wait', this.downFor > 12 ? 'Not turning over? Press R to start again' : 'Push roll or pitch all the way to flip it over');
          else this.down('Wait until it lies still\u2026');
        } else this.down('Keep the throttle down\u2026');
      } else if (sw.arm) {
        const on = switchOn(sw.arm, this.pad), was = this.held?.arm;
        this.held = { ...this.held, arm: on };
        if (!on) q.armed = false;
        else if (!q.armed && was === false && low) q.armed = true;
        if (!q.armed) this.say('Not armed', 'wait', on ? (low ? 'Flip the arm switch off and on' : 'Throttle down, then flip the arm switch off and on') : low ? 'Flip your arm switch' : 'Throttle right down, then flip your arm switch');
      } else if (!q.armed) {
        if (this.lowFor > 0.25) q.armed = true; else this.say('Not armed', 'wait', low ? 'Keep the throttle down\u2026' : 'Throttle right down to start');
      }
    } else {
      let want = { climb: 0, yaw: 0, pitch: 0, roll: 0 };
      for (const k of this.keys) { const [a, v] = KEYS[k]; want[a] += v; }
      if (this.radio) {
        const s = readSticks(this.map, this.pad);
        want = { climb: want.climb + s.throttle, yaw: want.yaw + s.yaw, pitch: want.pitch + s.pitch, roll: want.roll + s.roll };
      }
      const rate = this.radio ? 25 : 9;
      for (const a of Object.keys(want)) this.ease[a] += (Math.max(-1, Math.min(1, want[a])) - this.ease[a]) * Math.min(1, dt * rate);
      const lean = { roll: this.ease.roll * 0.85, pitch: this.ease.pitch * 0.85 }, off = under(this.world, q.p) - this.rest;
      if (want.climb > 0.05 || q.air > 0.25) this.settled = false; else if (q.air < 0.03 && q.speed < 1.5 && want.climb < -0.05) this.settled = true;          // down: motors idle, or it slides off down the slope
      Object.assign(c, off > 0.15 ? steady(q.v, q.toWorld([0, 0, -1]), lean) : lean, { yaw: this.ease.yaw * 0.35, throttle: 0, climb: this.settled ? -9 : easeDown(this.ease.climb * 7, off) });
      q.mode = 'angle';
      if (this.trick?.step(q, c, dt)) this.trick = null;
      if (q.crashed) {
        this.downFor = (this.downFor || 0) + dt;
        const goOn = this.set.flip && q.canGoOn && !this.inside();
        this.down(goOn ? 'Setting it back on its feet\u2026' : 'Back to take-off\u2026');
        if (this.downFor > 2.2) { if (goOn) { q.standUp(this.world); this.crashSaid = null; this.downFor = 0; this.sound?.ready(); } else this.respawn(); }
      } else if (!q.armed) {
        if (this.learning && !this.radio) this.say(''); else this.say('Ready', 'ready', this.radio ? 'Left stick up to take off' : 'Hold W to take off');
        if (want.climb > 0.3) q.armed = true;
      }
    }
    if (q.armed && !this.wasArmed && this.radio && !this.map.sprung) { this.ready = true; this.sound?.ready(); }
    this.wasArmed = q.armed;
    if (this.ready) {                                                // until the throttle comes up
      if (q.armed && this.sticks.throttle < LOW * 1.5 && q.speed < 1) { this.say('Ready', 'ready', 'Throttle up to take off'); return; }
      this.ready = false;
    }
    this.sayFor = Math.max(0, (this.sayFor || 0) - dt);
    if (q.armed && this.said && !this.sticky && !this.sayFor) this.say('');
  }

  bounds(dt) {
    if (this.country) {                 // the edge is where the map stops, not where the spot does
      const [x, , z] = this.quad.p, [vx, , vz] = this.quad.v;
      this.offMap = this.country.footing(x, z) === 'none' ? (this.offMap || 0) + dt : 0;
      if (this.offMap > 4) { this.offMap = 0; this.respawn(); return; }
      this.sticky = this.country.footing(x + vx * 2.5, z + vz * 2.5) === 'none';
      if (this.sticky && !this.quad.crashed) this.say('Turn back: the map stops here');
      return;
    }
    const [x, , z] = this.quad.p, over = Math.max(Math.abs(x), Math.abs(z)) - this.world.half;
    if (over > 25) { this.respawn(); return; }
    this.sticky = over > -22;
    if (this.sticky && !this.quad.crashed) this.say('Turn back: this is the edge of the model');
  }

  loop(now) {
    if (!this.on) return;
    this.raf = requestAnimationFrame((t) => this.loop(t));
    const t0 = performance.now();
    this.turn(now);
    this.work += (performance.now() - t0) / 1000;      // our own share of the time since the last picture
  }

  turn(now) {
    if (!this.p.renderer || this.p.disposed) return;
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.pollPad(dt);
    if (this.filming) return;          // replayvideo.js draws, by its own clock
    if (this.p.waterU) this.p.waterU.uTime.value = now / 1000;
    windNow(this.wind, now / 1000);
    this.clouds(now / 1000);
    if (this.country) {
      const at = this.roam ? this.roam.p : this.state !== 'menu' ? this.quad.p : this.wish ? [this.wish[0], 0, this.wish[1]] : [this.padX, 0, this.padZ], eye = (this.eyeAt ||= new THREE.Vector3()).set(...at);
      this.country.update(eye);
      this.country.turnMills(this.state === 'paused' ? 0 : this.replay ? this.replay.pace * dt : dt, eye, this.wind);
      if (this.set.traffic && !this.loading && this.state !== 'paused') this.country.drive(this.replay ? this.replay.pace * dt : dt, eye);
      if (!this.loading && this.state !== 'paused') this.country.wildlife(this.replay ? this.replay.pace * dt : dt, eye, this.roam || this.state === 'menu' ? null : this.quad.p);
      if (this.country.waterU !== this.p.waterU) this.country.waterU.uTime.value = now / 1000;
      this.p.skyMesh.position.copy(eye);
      this.haze();
      this.findTour();
      this.beacons?.show(this.tourRun.next, this.cam.position);
    }
    this.person?.tick(now / 1000);
    if (this.loading) { if (!this.loading.show) return; this.loading.calm = dt < 0.03 ? this.loading.calm + 1 : 0; }
    this.showStyle(dt);
    this.showLesson(dt);
    this.showGoal(dt);
    this.nameStreet(dt);
    if (this.replay) {
      const p = this.quad.p, ready = this.country?.footing(p[0], p[2]) !== 'coming';
      if (!ready !== Boolean(this.frozen)) { this.frozen = !ready; this.say(ready ? '' : 'Loading the map there'); }
      this.keepUp(dt);
      this.replay.frame(dt, now, ready);
      return;
    }
    if (this.roam) { this.keepUp(dt); this.roam.frame(dt); return; }
    if (this.state !== 'fly') { this.menuFrame(now / 1000); return; }

    const q = this.quad;
    // outrun the map (a slow line): hold the world still until there's something to hit again
    if (this.blindAt || this.country?.footing(q.p[0] + q.v[0] * 0.4, q.p[2] + q.v[2] * 0.4) === 'coming') { this.frozen = true; this.acc = 0; this.say(this.blindAt ? 'Lost the radio' : 'Loading the map ahead'); if (this.view === 'goggles') this.goggleFrame(now / 1000, dt); return; }
    if (this.frozen) { this.frozen = false; this.say(''); }
    this.control(dt);
    if (this.state !== 'fly') return;
    this.acc = Math.min(0.1, this.acc + dt);
    const live = this.radio && !this.map.sprung;
    if (live) { this.trace.push(performance.now(), this.sticks); q.smooth = this.trace.smooth; } else q.smooth = 0.012;
    const race = this.racing, tour = this.touring && this.tourRun, style = this.styling, learn = this.learning;
    const cars = this.set.traffic && (q.armed || q.crashed) ? this.country?.traffic : null, trains = cars && this.country.trains;          // not one that's waiting on its pad
    this.carN ||= 0;
    while (this.acc >= STEP) {
      if (live) this.trace.at(now - this.acc * 1000, q.cmd);
      if (this.wind && (this.windN = (this.windN + 1 || 0) % 5) === 0) { const w = this.wind.step(q.p, q.speed, STEP * 5); q.wind[0] = w[0]; q.wind[1] = w[1]; q.wind[2] = w[2]; }
      q.step(this.world);
      this.reel.add(q, STEP);
      if ((this.bookN = (this.bookN + 1 || 0) % 8) === 0) this.stepBook(STEP * 8);
      if (q.armed && (this.meN = (this.meN + 1 || 0) % 4) === 0) this.meetPilot();
      if (this.country?.mills?.list.length && (this.millN = (this.millN + 1 || 0) % 3) === 0) this.meetTurbine(this.country.mills, dt);
      if (cars && ++this.carN % 4 === 0) this.meetCar(cars);
      if (trains && (trains.n || this.country.crossings?.list.length) && this.carN % 4 === 2) this.meetTrain(trains);
      if (race) this.stepRun(STEP); else if (tour) this.stepTour(STEP); else if (style && (this.styleN = (this.styleN + 1 || 0) % 8) === 0) this.stepStyle(STEP * 8);
      else if (learn && (this.lessonN = (this.lessonN + 1 || 0) % 8) === 0) this.stepLesson(STEP * 8);
      this.acc -= STEP;
    }
    this.placeGhost();
    this.bounds(dt);
    if (q.hit) { this.sound?.knock(q.hit.speed); q.hit = null; }
    if (q.crashed && this.crashSaid !== q.crashed) {
      this.crashSaid = q.crashed;
      const c = q.crashed;
      this.ready = false;
      this.wreck = c.how === 'empty' ? 'The battery is empty' : c.how === 'stuck' ? (this.quad.p[1] - this.floor(this.quad.p) < 1.5 ? 'Stuck in the bushes' : 'Stuck in a tree') : `Hit ${HIT_NAME[c.kind]} at ${Math.round(c.speed * 3.6)} km/h`;
      this.down('');
    }

    // goggles run at about 60 fields a second on any screen: every frame up to 90 Hz, every other one above that
    // (at 75 Hz every other one is a choppy 37). Physics above has already caught up
    const fast = this.view === 'goggles' && this.set.analog;
    if (fast && now - this.lastField < FIELD_MS) return;
    const fdt = Math.min(0.1, (now - (this.lastField || now - 16)) / 1000);
    this.lastField = now;
    this.keepUp(fdt);
    this.placeModel(fdt);
    this.grass.mesh.visible = this.grassy && this.view !== 'pilot';
    if (this.view === 'goggles') this.goggleFrame(now / 1000, fdt); else this.outsideFrame(fdt);
    const near = this.view === 'goggles' ? 1 : Math.min(1, 6 / Math.max(3, this.cam.position.distanceTo(this.model.group.position)));
    this.sound?.update(q.n, q.speed, near, this.view === 'pilot' ? doppler(q.p, q.v, this.cam.position) : 1);
    if (this.sound) {
      const e = this.cam.position, tr = this.set.traffic && this.state === 'fly' && this.country?.trains?.near(e.x, e.y, e.z); this.sound.train(tr ? tr[0] : 999, tr ? tr[1] : 0); this.sound.alarm(tr && this.country.crossings ? this.country.crossings.near(e.x, e.z) : 999);
      // one look a frame, in turn round the quad: a single wide one misses what's in the next cell
      const w = this.world, i = (this.ear = ((this.ear || 0) + 1) % 5), ox = [0, 2.2, -2.2, 0, 0][i], oz = [0, 0, 0, 2.2, -2.2][i];
      let gap = 9;
      for (let k = 0, n = w.touch(q.p[0] + ox, q.p[1], q.p[2] + oz, 2.2); k < n; k++) { const c = w.pool[k];          // from inside something the direction can't be trusted
        if (c.depth < 2.15) { const d = 2.2 - c.depth; gap = Math.min(gap, Math.hypot(ox - c.nx * d, c.ny * d, oz - c.nz * d)); } }
      (this.gaps ||= [9, 9, 9, 9, 9])[i] = gap;
      gap = Math.min(...this.gaps);
      this.sound.passing(near * Math.max(0, 1 - gap / 4), Math.min(gap, 4), near * Math.min(1, w.foliage(q.p[0], q.p[1], q.p[2]) || 0), q.speed);
    }
  }

  get grassy() { return this.set.grass && !this.lite && !this.eyes; }

  // Slow machine: do with less rather than drop frames (pace.js), and have it back when there's room
  keepUp(dt) {
    const wide = !!this.country && !this.country.small, work = this.work;
    this.work = 0;
    if (this.pace.frame(dt, work, { pixels: true, near: wide, trees: wide, grass: this.set.grass && this.view !== 'pilot' })) this.easeOff();
  }

  easeOff() {
    const { level } = this.pace;
    this.goggles.scale = [1, 0.83, 0.66, 0.5][level.pixels];
    this.lite = level.grass > 0;
    this.sharpness();
    this.country?.ease(level);
  }

  // The goggle picture has a size of its own; seen from outside it's the screen itself that gets fewer pixels
  sharpness() {
    const r = this.p.renderer, base = (this.sharp ||= r.getPixelRatio()), want = this.view === 'goggles' ? base : Math.max(0.6, base * this.goggles.scale);
    if (r.getPixelRatio() !== want) r.setPixelRatio(want);
  }

  placeModel(dt) {
    const q = this.quad, g = this.model.group;
    g.position.set(q.p[0], q.p[1], q.p[2]);
    g.quaternion.set(q.q[0], q.q[1], q.q[2], q.q[3]);
    this.model.spin(q.n, dt);
    g.visible = this.view !== 'goggles';
    const { p } = this, dir = p.skyUniforms?.uSunDir.value;
    if (!dir) { this.under.mesh.visible = this.under.under.visible = false; return; }
    this.groundUnder ||= (x, z) => (Math.max(Math.abs(x), Math.abs(z)) < p.half - 1 ? p.drawnGroundAt(x, z) : this.world.groundAt(x, z));
    this.under.update(g, dir, this.groundUnder, this.world, this.model.blurred);
    if (this.pilotShape && this.pilotFig) { this.pilotFig.updateMatrixWorld(); this.pilotShade.cast(this.pilotShape, this.pilotFig.matrixWorld, dir, this.groundUnder, this.world); }
  }

  goggleFrame(t, dt) {
    const { p, quad: q, set: s } = this, cam = this.goggles.cam, a = (this.tune.tilt * Math.PI) / 180;
    this.goggles.setLens(this.tune.hfov, this.aspect());
    const [cx, cy, cz] = this.spec.cam.pos, o = q.toWorld([cx, cy, cz]);
    cam.position.set(q.p[0] + o[0], q.p[1] + o[1], q.p[2] + o[2]);
    (this.tiltQ ||= new THREE.Quaternion()).setFromAxisAngle(this.axX ||= new THREE.Vector3(1, 0, 0), a);
    cam.quaternion.set(q.q[0], q.q[1], q.q[2], q.q[3]).multiply(this.tiltQ);
    cam.updateMatrixWorld();
    if (this.grassy) this.grass.update(cam.position);
    // the camera meters the whole view: more sky, darker ground
    const look = (this.look ||= new THREE.Vector3()).set(0, 0, -1).applyQuaternion(cam.quaternion);
    const want = 1.18 - 0.5 * Math.min(1, Math.max(0, look.y * 1.1 + 0.42));
    this.exposure += (want - this.exposure) * Math.min(1, dt / 0.25);
    const kit = { antenna: s.antenna, powerMw: s.powerMw, system: 'analog' };
    let link = null;
    if (s.analog) {
      const state = { p: q.p, v: q.v, up: q.up };
      const mean = meanLink(kit, this.pilot, state, this.country?.radio || p.getSignalGrid());
      if (s.range === 'free' && mean.margin < 16) Object.assign(mean, { margin: 16, blocked: 0, trees: 0 });      // a little snow, no more
      link = this.link.field(mean, state, { antenna: s.antenna, dt });
    }
    const dx = this.home[0] - q.p[0], dz = this.home[2] - q.p[2];
    const tr = this.touring && !this.replay ? this.tourRun : null, r = tr || (this.racing && !this.replay ? this.run : null), target = tr ? tr.target : r && !r.done ? this.course.rings[r.next] : null;
    let turn = null;
    if (target) {
      const d = (this.aim ||= new THREE.Vector3()).set(...target.c).sub(cam.position).applyQuaternion((this.inv ||= new THREE.Quaternion()).copy(cam.quaternion).invert());
      if (d.z > 0 || Math.hypot(d.x, d.y) > -d.z * 0.75) turn = Math.atan2(d.x, d.y);
    }
    const osd = s.osd ? this.osd.draw({
      lap: r ? `${r.next}/${tr ? tr.total : this.course.rings.length}  ${lapTime(r.t)}` : '', next: turn,
      t: q.flightT, cell: q.cell, cells: this.spec.cells, mah: q.used, amps: q.amps,
      throttle: q.cmd.climb == null ? q.cmd.throttle : (q.n[0] + q.n[1] + q.n[2] + q.n[3]) / 4,
      speed: q.speed, alt: q.p[1] - this.home[1], homeDist: Math.hypot(dx, dz), homeDir: Math.atan2(dx, -dz) - Math.atan2(-q.back[0], q.back[2]),
      mode: q.mode, armed: q.armed, bars: link ? Math.max(0, Math.min(1, (link.margin + 6) / 26)) : 1,
      warn: q.crashed || !q.armed ? 'DISARMED' : q.p[1] - this.floor(q.p) > 120 ? 'OVER 120M' : '',
    }, t) : null;
    p.sceneMeshes?.setResolution(1000, 750);
    this.followLine(cam);
    this.goggles.close = this.grass?.mesh;
    this.country?.before(this.goggles.cam.position);
    this.goggles.render(p.scene, { link, osd, exposure: this.exposure, view: this.viewSize() });
  }

  outsideFrame(dt) {
    const { p, quad: q, cam } = this, v = this.viewSize(), at = this.model.group.position;
    cam.aspect = v.w / v.h;
    if (this.view === 'pilot') {
      // from where you stand, or the nearest place with a view: two seconds behind a tree and it's time to step aside
      if ((this.lookT = (this.lookT || 0) + dt) > 0.25) { this.blind = this.stood && hidden(this.world, this.stood, at) >= 1 ? (this.blind || 0) + this.lookT : 0; this.lookT = 0; }
      if (!this.stood || this.blind > 2) { this.stood = standFor(this.world, this.pilot, at); this.blind = 0; }
      cam.position.set(this.stood.x, this.stood.y, this.stood.z);
      cam.fov = Math.max(6, Math.min(50, 260 / Math.max(4, cam.position.distanceTo(at))));
      this.pilotFig.visible = false;
      cam.lookAt(at);
    } else {
      const size = this.spec.arm[0] * 9;
      const h = Math.hypot(q.v[0], q.v[2]) > 2 ? [q.v[0], q.v[2]] : [-q.back[0], -q.back[2]], l = Math.hypot(...h) || 1;
      const want = new THREE.Vector3(at.x - (h[0] / l) * size, at.y + size * 0.36, at.z - (h[1] / l) * size);
      want.y = Math.max(want.y, this.world.groundAt(want.x, want.z) + 0.15);
      if (!this.chase) { this.chase = want.clone(); this.chaseAt = null; }
      // follow by the quad's own movement, then ease round behind: no lag at speed
      if (this.chaseAt) this.chase.add(at.clone().sub(this.chaseAt));
      this.chaseAt = at.clone();
      this.chase.lerp(want, 1 - Math.exp(-dt * 4));
      // in front of walls and boughs, not in them: in at once, out again gently
      const own = { own: this.spec.arm[0] * 1.2 }, eye = this.chase.clone(); let room = clearUpTo(this.world, at, eye, own);
      if (room < 0.45) {          // a wall right behind: look down on it from above instead
        const over = at.clone().lerp(this.chase, 0.25).setY(at.y + size * 0.95), k = clearUpTo(this.world, at, over, own);
        if (k > room) { room = k; eye.copy(over); }
      }
      if (room * eye.distanceTo(at) < this.spec.arm[0] * 2.4) eye.copy(at).setY(at.y + this.spec.arm[0] * 2.4).add(V3.set(-h[0] / l, 0, -h[1] / l).multiplyScalar(0.02)), room = 1;          // boxed in: from right above
      eye.sub(at).multiplyScalar(room);
      this.off = this.off ? this.off.lerp(eye, 1 - Math.exp(-dt * (eye.lengthSq() < this.off.lengthSq() ? 16 : 3.5))) : eye;
      if (this.off !== eye) { const k = clearUpTo(this.world, at, V3.copy(at).add(this.off), own); if (k < 1 && k * this.off.length() > this.spec.arm[0] * 2.4) this.off.multiplyScalar(k); }          // on the way there too
      cam.position.copy(at).add(this.off);
      cam.fov = 62;
      cam.lookAt(at);
    }
    cam.updateProjectionMatrix();
    if (this.grassy && this.view === 'chase') this.grass.update(cam.position);
    this.followLine(cam);
    p.sceneMeshes?.setResolution(v.w, v.h);
    this.outside(cam);
    this.pilotFig.visible = true;
  }

  // Straight to the screen, a stop brighter than the 3D view: here you look at the shaded side of things too
  outside(cam, bright = 1.5) {
    const { renderer: r, scene, skyUniforms: u } = this.p, was = r.toneMappingExposure;
    this.country?.before(cam.position);
    r.setRenderTarget(null);
    r.toneMappingExposure = was * bright;
    if (u) u.uLift.value = 1;
    this.country?.cull(cam);
    try { r.render(scene, cam); } finally { this.country?.cull(null); r.toneMappingExposure = was; if (u) u.uLift.value = 0; }
  }

  // Behind the menu: walk round the quad on its pad
  /** Rates tab, a radio on: the quad behind the menu turns at the rates the sticks ask for, and comes back level once they're let go. deg: degrees a second */
  tryRates(deg, t) {
    const dt = Math.min(0.05, Math.max(0, t - (this.tryT ?? t))), b = this.quad.back, R = Math.PI / 180; this.tryT = t;
    const fresh = !this.tryQ; if (fresh) { this.tryQ = new THREE.Quaternion(); this.tryFrom = Math.atan2(b[0], b[2]); this.tryRest = 9; }
    const level = (this.tryLevel ||= new THREE.Quaternion()).setFromAxisAngle(this.axY ||= new THREE.Vector3(0, 1, 0), this.tryFrom); if (fresh) this.tryQ.copy(level);
    const v = [-deg.pitch * R, -deg.yaw * R, -deg.roll * R], n = Math.hypot(...v);
    this.tryRest = n > 0.05 ? 0 : this.tryRest + dt;
    if (n > 1e-4) this.tryQ.multiply((this.tryStep ||= new THREE.Quaternion()).setFromAxisAngle((this.tryAxis ||= new THREE.Vector3()).set(v[0] / n, v[1] / n, v[2] / n), n * dt)).normalize();
    if (this.tryRest > 1.2) this.tryQ.slerp(level, 1 - Math.exp(-dt * 5));
  }

  menuFrame(t) {
    if (this.live && this.pad) this.live(t);
    const { p, cam } = this, v = this.viewSize(), g = this.model.group;
    this.placeModel(0.016);
    const trying = this.tab === 'rates' && this.radio && this.tryQ; if (trying) { g.position.y += this.spec.arm[0] * 3.4; g.quaternion.copy(this.tryQ); }
    g.visible = true;
    cam.aspect = v.w / v.h;
    const wide = v.w / v.h > 1.1, still = matchMedia('(prefers-reduced-motion: reduce)').matches, dt = Math.min(0.1, Math.max(0, t - (this.menuT ?? t)));
    this.menuT = t;
    // before a flight: round the place from above. Once you've flown, and to choose a quad or set up sticks: the quad itself
    const tour = this.state === 'menu' && (this.tab === 'flight' || this.tab === 'places'), a = still ? 0.6 : t * (tour ? 0.07 : 0.22), at = g.position;
    const eye = (this.eyeWant ||= new THREE.Vector3()), look = (this.lookWant ||= new THREE.Vector3()).copy(at);
    if (tour) {
      const R = this.sight ? 150 : 120, { sight } = this;
      if (sight) look.set(sight.x, (this.world.groundAt(sight.x, sight.z) || 0) + 14, sight.z);
      eye.set(look.x + Math.sin(a) * R, 0, look.z + Math.cos(a) * R);
      eye.y = Math.max(sight ? look.y - 14 : at.y, this.world.groundAt(eye.x, eye.z)) + (sight ? 38 : 62);
      for (let k = 0; k < 8 && this.world.touch(eye.x, eye.y, eye.z, 9); k++) eye.y += 12;         // over a tower, not through it
      if (!sight) look.y += 6;
    } else {
      const r = this.spec.arm[0] * (trying ? 8 : 6.4), from = trying ? this.tryFrom : a;          // trying rates out: from behind, so that right is right
      eye.set(at.x + Math.sin(from) * r, at.y + r * 0.42, at.z + Math.cos(from) * r);
      eye.y = Math.max(eye.y, this.world.groundAt(eye.x, eye.z) + 0.05);
    }
    const jump = still || !this.menuEye || dt === 0, k = jump ? 1 : 1 - Math.exp(-dt * 2.6);
    if (!this.menuEye) { this.menuEye = eye.clone(); this.menuLook = look.clone(); this.menuFov = tour ? 52 : 34; }
    this.menuEye.lerp(eye, k); this.menuLook.lerp(look, k); this.menuFov += ((tour ? 52 : 34) - this.menuFov) * k;
    cam.position.copy(this.menuEye);
    cam.fov = this.menuFov;
    cam.lookAt(this.menuLook);
    this.grass.mesh.visible = this.grassy;
    if (this.grassy) { this.grass.update(cam.position); this.grass.around(!tour && cam.position.distanceTo(at) < 4 ? at : null); }
    this.followLine(cam);
    // keep the quad in the space the card leaves
    cam.setViewOffset(v.w, v.h, wide ? -v.w * 0.16 : 0, wide ? 0 : v.h * 0.3, v.w, v.h);
    cam.updateProjectionMatrix();
    this.outside(cam);
    cam.clearViewOffset();
  }
}
