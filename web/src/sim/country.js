// The world outside the spot, in the simulator: squares of the national grid streamed in around the quad as it flies
// (docs/world-contract.md), hills to the horizon behind them, and sharper satellite pictures on everything, the spot
// included. Building and picture-stitching happen in tile.worker.js; here they are put on the card a piece at a time.
import { Away, AWAY } from './away.js';
import * as THREE from 'three';
import { Pool, within, json, failed, usable, persist } from './stream.js';
import { Worlds, hill } from './worlds.js';
import { WideWorld, COLLAR } from './wideworld.js';
import { WideRadio } from './wideradio.js';
import { crownGeometry, lightCrownGeometry, trunkGeometry, leafLight, leafTexture, rng, shapeOf, SHAPES, crownColour, BARK, PALE, PINE } from '../trees3d.js';
import { buildBarrierArrays, fenceLumps } from '../scene3d.js';
import { patchBridgeMaterial, patchBarrierMaterial, panelMaterial, patchRoofMaterial, patchWallMaterial, buildSceneMeshes, BRIDGE_LOOK } from '../scenemesh.js';
import { boughGeometry, boughMaterial, sprayTexture, thinned, tufted } from './boughs.js';
import { bushColour, Thicket } from './bushes.js';
import { seasoned } from './season.js';
import { bark } from './bark.js';
import { astride, carDice, carGeometry, carPlace, carShell, cleared, findCars, isSurf, byWater, realCar, PAINT } from './cars.js';
import { Nightfall, lampPost } from './nightfall.js';
import { inTheWay, lampBoxes } from './lamps.js';
import { goals, within as onPitch } from './pitches.js';
import { GoalMeshes, hits } from './goalmesh.js';
import { streetAt } from './streetnames.js';
import { nearDetail, uSea, uSeaAt, uTide, uRoad, uRoadAt, uWide, uWideAt, uShut, uShutAt, uYard, uDeck, uDeckAt, uDeckWide, uDeckWideAt, uNear, uNearAt, noDecks, noNear, noRoads } from '../terraindetail.js';
import { floorAt } from './castshadow.js';
import { balance, carLumps, fillBays } from './bays.js';
import { SimWorld } from './world.js';
import { behindKerb, carRoom, dryRoads, NEAR as NEAR_SPAN, SPAN as ROAD_SPAN, WIDE as WIDE_SPAN, MAJOR, MINOR, RAIL, RAILS, WALK } from './roads.js';
import { comesNear, Walkers, ways } from './walkers.js';
import { WalkerMeshes } from './walkermesh.js';
import { blockers, SHUT_PX, SHUT_SPAN } from './shadeground.js';
import { Traffic, trafficMesh, place, probeRoads } from './traffic.js';
import { Rails, Trains } from './trains.js';
import { TrainMeshes } from './trainbody.js';
import { Turbines, TurbineMeshes } from './turbines.js';
import { SHELTER, STOP, stationBoxes } from './stations.js';
import { StationMeshes, signMaterial } from './stationmesh.js';
import { Crossings, findCrossings } from './crossings.js';
import { CrossingMeshes } from './crossingmesh.js';
import { Birds } from './birds.js';
import { Tracks } from './tracks.js';
import { BirdMeshes } from './birdmesh.js';
import { noCast, uCast, uCastAt, uCastFar } from '../satmix.js';
import { Casts, N as CASTS } from './cast.js';
import { joinDecks } from './deckroads.js';
import { drives, markDrives } from './drives.js';
import { NearCars, bodyMaterial, leaveOut, REACH as CARS } from './carbody.js';
import { levelAt } from './meshlod.js';
import { dissolve, NearTrees, TRUNK } from './neartrees.js';
import { NearHedges, REACH as HEDGES } from './hedgerow.js';
import { skyReflections } from './dronemodel.js';
import { shimmer } from '../preview3d.js';

const FAR_SEA = -0.3;      // what far.png holds for the open sea: a metre under its level (LEVEL_M in spotfinder/tide.py)
const TIDE = 2.9;          // metres above sea level that a spring tide reaches
const REACH = 1150, NEAR = 650, KEEP = 350;   // metres to a square's nearest edge: fetched (all of it, a slow machine), and let go of this much further out
const FAR_SPAN = 14080, FAR_DROP = 2;         // the hills
const MID = { span: 5400, px: 2048, step: 700 }, MID_SMALL = { span: 2700, px: 1024, step: 400 };          // a sharper picture of them round you (2.6 m a dot, theirs has 7), and how far you go before the next
// The flat pictures of all sorts of tree in one draw: which sort is in the red of a tree's own colour, in steps of four
function oneForAll(mat, sorts) {
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey();
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r);
    sh.vertexShader = sh.vertexShader.replace('#include <color_vertex>', `#include <color_vertex>
      #ifdef USE_INSTANCING_COLOR
        { float sort = floor(instanceColor.r * 0.25); vColor.r = instanceColor.r - 4.0 * sort; vMapUv.x += sort / ${sorts.toFixed(1)}; }
      #endif`);
  };
  mat.customProgramCacheKey = () => `${key}|sorts`;
  return mat;
}
const LEAFY = 95, LEAFY_SLOW = 32, LIGHT = 420;          // trees: every leaf (neartrees.js; on a slow machine), a lighter crown, then flat pictures of one
const THIN = 450;                             // poles and fences
const THICK = 90;                             // bushes likewise, a square at a time
const CAR_PLAIN = 140, CAR_BOX = 320;         // parked cars: no wheels past the first, a body and a cabin past the second
const BUSH_FAR = 330, BUSH_MOST = 900;
const PICS = [[60, 19, 2048], [430, 18, 1024], [Infinity, 17, 512]];       // within, web map zoom, pixels across
const SUN_REACH = 230, SUN_STEP = 40;
const CONIFER = SHAPES.indexOf('conifer');
const MASK = 64;
// Could this line cross the square of 2 r round (x, z)? Its corners needn't lie in it
function overlaps(p, x, z, r) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let q = 0; q < p.length; q += 2) { x0 = Math.min(x0, p[q]); x1 = Math.max(x1, p[q]); z0 = Math.min(z0, p[q + 1]); z1 = Math.max(z1, p[q + 1]); }
  return x0 < x + r && x1 > x - r && z0 < z + r && z1 > z - r;
}
const WIDE_STEP = 90;                         // and the wide picture of them
const ROAD_STEP = 28;                         // metres flown before the roads are painted anew

// small numbers come padded to four (slim.js)
const attr = (geo, name, a, n) => { if (a) geo.setAttribute(name, a instanceof Float32Array ? new THREE.BufferAttribute(a, n) : new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(a, 4), n, 0, true)); return geo; };
const freed = function () { this.array = null; };          // on the card: the page needn't keep its own copy

const ONE = new THREE.Vector3(1, 1, 1);
// Dark in the middle, nothing at the edge
function blob() {
  const n = 32, d = new Uint8Array(n * n * 4);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = Math.abs((j + 0.5) / n * 2 - 1), y = Math.abs((i + 0.5) / n * 2 - 1), e = (v, a) => Math.min(1, Math.max(0, (1 - v) / a)); d[(i * n + j) * 4 + 3] = 165 * e(x, 0.4) * e(y, 0.55); }
  const t = new THREE.DataTexture(d, n, n); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  return new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
}

/** A square never moves: three.js works its place out once, and again when something is added to it, not every frame for each thing in it */
function stay(g) {
  let fresh = true;
  g.addEventListener('childadded', () => { fresh = true; });
  g.updateMatrixWorld = function () { if (!fresh) return; fresh = false; THREE.Group.prototype.updateMatrixWorld.call(this, true); };
}

/** The box round everything in a square, in the simulator's metres: what may sway or be hung up later has room in it */
function extent(g, half) {
  const box = new THREE.Box3(), s = new THREE.Sphere(), one = new THREE.Box3(), { x, z } = g.position, plot = new THREE.Box3(new THREE.Vector3(x - half, -1e4, z - half), new THREE.Vector3(x + half, 1e4, z + half));
  g.traverse((o) => {
    if (!o.geometry) return;
    if (o.isInstancedMesh) { if (!o.boundingSphere) o.computeBoundingSphere(); s.copy(o.boundingSphere); } else { if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere(); s.copy(o.geometry.boundingSphere); }
    // a sphere round something flat and square reaches far past it: only cables really do leave their square
    if (s.radius >= 0) { s.applyMatrix4(o.matrixWorld).getBoundingBox(one); box.union(o.isLineSegments || o.parent !== g ? one : one.intersect(plot)); }
  });
  return box.expandByScalar(15);
}

export class Country {
  /** p: Preview3D; base: its SimWorld; url: the region's world/ folder; small: a machine to go easy on */
  constructor(p, base, { url, small = false, onNews = () => {} }) {
    this.p = p; this.base = base; this.url = url; this.small = small; this.onNews = onNews;
    this.light = small;             // lighter trees: no leaf by leaf ones
    this.reach = small ? NEAR : REACH;
    this.edge = p.half - p.res / 2;
    this.tiles = new Map();
    this.queue = [];
    this.group = new THREE.Group();
    this.group.add((this.posts = new GoalMeshes()).group);          // empty yet: its shaders are made with the others
    this.group.name = 'country';
    this.eye = new THREE.Vector3();
    this.dead = false;
    this.loose = new Set();         // pictures that have come in but aren't on the card yet
  }

  // Resolves true once there's a map here, false if this spot has none
  async open() {
    this.stopIndex = new AbortController();
    // always asked for: `rev` says whether the squares the browser kept from last time still count
    const index = await this.getIndex(this.url + 'index.json');
    this.famous = index?.famous || [];
    if (!index?.tiles?.length || this.dead || !this.p.center || !Number.isFinite(this.p.preview?.ground_min)) return false;
    const { p } = this, a = (this.atlas = new Worlds(index, new URL(this.url, location.href).href));
    a.setHome(p.center[0], p.center[1], p.n * p.res);
    this.drop = -p.preview.ground_min;
    this.world = new WideWorld(this.base, { edge: this.edge, drop: this.drop, keyAt: (x, z) => a.keyAt(x, z) });
    this.radio = new WideRadio(this.p.getSignalGrid(), this.edge, this.world);
    const n = this.small ? 1 : 2;
    this.pool = new Pool(n, () => new Worker(new URL('./tile.worker.js', import.meta.url), { type: 'module' }));
    this.sentTo = new WeakSet(); this.sent = 0; this.shadowDue = Infinity;
    this.materials();
    this.mills = new Turbines(); this.millMeshes = new TurbineMeshes(); this.group.add(this.millMeshes.group); this.mills.add(index.wind, a.home, this.drop);
    p.scene.add(this.group);
    this.fogWas = p.scene.fog;
    p.scene.fog = new THREE.FogExp2(p.scene.fog.color.clone(), 2.3e-4);
    this.sunWas = { size: p.sun.shadow.mapSize.x, bias: p.sun.shadow.normalBias, depth: p.sun.shadow.bias, under: p.hemi.groundColor.clone() };
    p.sun.shadow.normalBias = 0.3;
    p.sun.shadow.bias = -0.0001;          // a share of the 1.4 km the sun's camera sees: at -0.0006 shadows began 0.8 m away from the wall that threw them
    p.hemi.groundColor.set(0x8b8f78);          // light off the ground: shade you can see into
    this.shadowSize(this.small ? 2048 : 4096);
    this.baseMesh = p.scene.children.filter((o) => o.userData.plinth);
    this.baseMesh.forEach((o) => { o.visible = false; });
    this.dress();
    this.maps = []; this.hills(a.local).catch(() => {});
    // Use the same shaders from take-off, even if neither picture has arrived.
    this.landWas = [p.terrainMat.map, p.terrainMat.vertexColors];
    p.terrainMat.map ||= this.plain;
    p.terrainMat.vertexColors = false; p.terrainMat.needsUpdate = true;
    p.sceneMeshes?.setSatMap(p.satMode && p.sat ? p.sat.texture : this.plain);
    this.homePicture().catch(() => {});
    this.look(0, 0);
    this.readIndex(new URL('worlds.json', a.root), (data) => { a.list(data); this.look(...this.at); this.joinUp(); });
    return true;
  }

  // Everything within a few hundred metres is standing: time to take off without seeing the world arrive
  get settled() { return this.ready || (this.ready = this.allHere(this.eye.x, this.eye.z, 260)); }

  getIndex(url, why) { return within(this.stopIndex.signal, 10000, (signal) => json(url, signal, 'no-cache')).catch((e) => { why?.(e); return null; }); }

  readIndex(url, take) { return persist((why) => this.getIndex(url, why), take, () => this.dead); }

  neighbour(r) { return this.readIndex(r.url + 'index.json' + r.rev, (index) => this.join(r, index)); }

  join(r, index) {
    if (this.atlas.install(r, index)) {
      this.away?.again();
      this.ready = false; this.mills.add(index.wind, this.atlas.home, this.drop);
      this.paintSea(...this.at);
      this.hills(r).catch(() => {});
    }
    this.look(...this.at); this.joinUp();
  }

  /** How much of the country round here is standing, 0..1; `all`: as far as you can see, not just close by */
  progress(all = true) {
    let n = this.atlas.waiting(...this.at, all ? this.reach : 260) ? 1 : 0, up = 0;
    for (const t of this.order || []) if (all || t.d < 260) { n++; if (t.shown || t.bad) up++; }
    return n ? up / n : 0;
  }

  ask(msg) { return this.pool.ask(msg); }

  // ---------- what things are made of

  materials() {
    const std = (o) => new THREE.MeshStandardMaterial(o), box = this.edge + COLLAR, none = { uFadeIds: { value: new Float32Array(8).fill(-1) }, uFadeAlphas: { value: new Float32Array(8).fill(1) }, uHasFades: { value: 0 }, uSatMode: { value: 1 } };
    this.uHole = { value: box };
    this.mid = { uMid: { value: null }, uMidAt: { value: new THREE.Vector4(0, 0, 1, 0) }, uMidU: { value: new THREE.Vector3() }, uMidV: { value: new THREE.Vector3() } };
    this.uDetail = this.p.detailU || { value: 1 };
    this.fades = none;
    this.uClose = { value: new THREE.Vector3(0, 0, 0) };          // the cars in here are drawn by carbody.js
    this.m = {
      wall: std({ vertexColors: true, roughness: 0.88, metalness: 0.04 }),
      stone: patchBarrierMaterial(std({ vertexColors: true, roughness: 0.92, metalness: 0.02 }), false),
      fence: std({ vertexColors: true, roughness: 0.85, metalness: 0.12 }),
      panel: panelMaterial(),
      hedge: patchBarrierMaterial(std({ vertexColors: true, roughness: 0.9, flatShading: true }), true),
      water: std({ forceSinglePass: true, vertexColors: true, roughness: 0.1, metalness: 0.3, transparent: true, opacity: 0.9, side: THREE.DoubleSide }),
      trunk: bark(std({ roughness: 0.95, side: THREE.DoubleSide })),
      block: std({ roughness: 0.8, color: 0x8f8678 }),
      car: leaveOut(std({ vertexColors: true, roughness: 0.32, metalness: 0.25 }), this.uClose, 'spotter-car-far'),
      carDepth: leaveOut(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), this.uClose, 'spotter-car-far-depth'),
      shade: blob(),
      body: bodyMaterial(skyReflections(this.p.renderer)), sign: signMaterial(),
      wire: new THREE.LineBasicMaterial({ color: 0x23282c, transparent: true, opacity: 0.7 }),
      pole: std({ roughness: 0.65, metalness: 0.3, color: 0x6b737b }),
      ...Object.fromEntries(Object.entries(BRIDGE_LOOK).filter(([k]) => k !== 'deck').map(([k, look]) => [`br_${k}`, patchBridgeMaterial(std({ side: THREE.DoubleSide, ...look }), k)])),
    };
    patchWallMaterial(this.m.wall, none, false);
    shimmer(this.m.water, (this.waterU = this.p.waterU || { uTime: { value: 0 } }), { sky: this.p.skyUniforms, sea: this.seaMap() });
    this.crowns = SHAPES.map((_, s) => [boughGeometry(s), this.small ? lightCrownGeometry(s) : crownGeometry(s, { cards: 26, rings: 4, segs: 6, cardScale: 1.02, coreScale: 0.94 })]);
    // a tree keeps its size when it changes from one way of drawing to the next: sim-check/treelods.mjs measures it
    if (!this.small) this.crowns.forEach((c, s) => { if (s !== CONIFER) c[1].scale(1.12, 1, 1.12); });
    if (!this.small) { this.crowns[CONIFER][1].dispose(); this.crowns[CONIFER][1] = thinned(this.crowns[CONIFER][0], 1 / 3, 0.74); }          // a solid middle makes a fir a dark cone
    this.spray = sprayTexture(this.small ? 512 : 1024);
    this.m.bough = seasoned(tufted(boughMaterial(this.spray), 1, true)); this.m.bush = seasoned(boughMaterial(this.spray, { bush: true }), 0.45);
    const leaf = () => seasoned(tufted(leafLight(new THREE.MeshStandardMaterial({ map: leafTexture(), vertexColors: true, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.85 })), 0.8, false, [0.02, 0.09]));
    this.m.leaf = leaf();
    if (!this.small) { this.m.tree = dissolve(seasoned(tufted(boughMaterial(this.spray), 1, true)), true); this.m.fir1 = dissolve(seasoned(tufted(boughMaterial(this.spray), 1, true)), false); this.m.tree1 = dissolve(leaf(), false); }
    this.trunks = [trunkGeometry({ round: 10 }), trunkGeometry({ cheap: true })];
    this.nearTrees = new NearTrees(this.crowns.map((c) => c[0]), this.m.tree || this.m.bough, this.trunks[0], this.m.trunk, this.small ? 1 : 420); this.group.add(this.nearTrees.group);
    this.thicket = new Thicket(this.m.bush); this.group.add(this.thicket.group);
    this.bushGeo = [this.thicket.geos[0], crownGeometry(0, { cards: 5, seed: 5, rings: 3, segs: 5, cardScale: 1.6, coreScale: 0.9 })];
    this.carGeos = [0, 1, 2].map(carGeometry);
    this.nearCars = new NearCars(this.m.body, this.uClose, this.m.shade); this.group.add(this.nearCars.group);
    this.hedges = new NearHedges(this.m.bough); this.group.add(this.hedges.mesh);
    this.blockGeo = new THREE.BoxGeometry(1.8, 1, 1.8).translate(0, 0.5, 0);
    this.poleGeo = new THREE.CylinderGeometry(0.1, 0.13, 1, 6).translate(0, 0.5, 0);
    this.lampGeo = lampPost();
    this.flatTrees();
    this.swatch();
  }

  // One small thing of every material and make, kept out of sight, so that every shader is ready before take-off and none is
  // made in mid-air when the first bridge or river comes along
  swatch() {
    const g = (this.sample = new THREE.Group()), { m } = this, px = new THREE.DataTexture(new Uint8Array([90, 100, 80, 255]), 1, 1); this.plain = this.mid.uMid.value = px; px.needsUpdate = true; px.colorSpace = THREE.SRGBColorSpace;
    const bits = [], bit = (names) => { const o = new THREE.BufferGeometry(); bits.push(o); const size = { uv: 2, aRoofKind: 1, aRibCoord: 1, aWallUV: 4, aWallStyle: 4 }; for (const k of ['position', 'normal', ...names]) o.setAttribute(k, new THREE.BufferAttribute(new Float32Array(3 * (size[k] || 3)), size[k] || 3)); return o; };
    const put = (names, mat) => { const o = new THREE.Mesh(bit(names), mat); o.receiveShadow = true; g.add(o); }, many = (geo, mat, tint) => { const o = new THREE.InstancedMesh(geo, mat, 1); if (tint) o.setColorAt(0, new THREE.Color(1, 1, 1)); o.receiveShadow = true; g.add(o); };
    const roof = new THREE.MeshStandardMaterial({ roughness: 0.84, metalness: 0.04, map: px }), deck = patchBridgeMaterial(new THREE.MeshStandardMaterial({ ...BRIDGE_LOOK.deck, side: THREE.DoubleSide, map: px })), land = this.ground(false), cut = this.ground();
    const hills = this.hillMaterial(px, new THREE.Vector3());
    land.side = THREE.DoubleSide;
    patchRoofMaterial(roof, this.fades, false);
    put(['uv'], hills); put(['uv'], m.sign);
    put(['uv'], land); put(['uv'], cut); put(['uv', 'aRoofKind', 'aRibCoord'], roof); put(['uv'], deck); put(['color', 'aWallUV', 'aWallStyle'], m.wall);
    for (const k of ['stone', 'fence', 'hedge', 'panel', 'water']) put(['color'], m[k]);
    for (const k of Object.keys(m)) if (k.startsWith('br_')) put([], m[k]);
    many(this.crowns[0][0], m.bough, true); many(this.bushGeo[0], m.bush, true); many(this.crowns[0][1], m.leaf, true); if (m.tree) { many(this.crowns[0][0], m.tree, true); many(this.crowns[CONIFER][1], m.fir1, true); many(this.crowns[0][1], m.tree1, true); } many(this.crowns[0][2], m.flat, true); many(this.trunks[1], m.trunk, true); many(this.carGeos[0], m.car, true); for (const o of this.nearCars.meshes) many(o.geometry, m.body, true); many(this.nearCars.under.geometry, m.shade); many(this.blockGeo, m.block); many(this.poleGeo, m.pole);
    g.add(new THREE.LineSegments(bit([]), m.wire));
    if (!this.small) { this.away = new Away(this); this.group.add(this.away.group); for (const o of this.away.samples()) { g.add(o); bits.push(o.geometry); } }
    g.visible = false; g.userData.own = [roof, deck, land, cut, px, hills, ...bits];
    this.p.scene.add(g);
    for (const o of g.children) this.upload(o);
    // every make of tree is there before the first one changes from one to another
    for (const geo of this.crowns.flat().concat(this.trunks, this.bushGeo, this.thicket.geos.slice(1), this.carGeos)) this.upload(new THREE.Mesh(geo, this.m.leaf));
  }

  ground(hole = true) {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0, map: this.plain });
    nearDetail(m, this.uDetail, hole ? { uHole: this.uHole } : null);
    return m;
  }

  // Where there's surf: spotfinder/shore.py's map as a tiny picture, a dot a square
  seaMap() {
    const { size } = this.atlas;
    this.seaPic = new THREE.DataTexture(new Uint8Array(MASK * MASK), MASK, MASK, THREE.RedFormat);
    this.seaPic.magFilter = this.seaPic.minFilter = THREE.LinearFilter;
    this.paintSea(0, 0);
    const cast = new THREE.DataTexture(new Uint8Array(CASTS * CASTS * 4), CASTS, CASTS); cast.wrapS = cast.wrapT = THREE.RepeatWrapping; cast.magFilter = cast.minFilter = THREE.LinearFilter;
    this.casts = new Casts(cast, this.atlas.home, size, { uCast, uCastAt, uCastFar });
    return { map: uSea, at: uSeaAt, tide: uTide };
  }

  paintSea(x, z) {
    const a = this.atlas, [hx, hy] = a.home, size = a.size;
    const x0 = Math.floor((hx + x) / size) - MASK / 2, y0 = Math.floor((hy - z) / size) - MASK / 2;
    this.seaAt = [x, z];
    for (let k = 0; k < MASK * MASK; k++) this.seaPic.image.data[k] = a.seaAt(x0 + k % MASK, y0 + Math.floor(k / MASK)) * 28;
    this.seaPic.needsUpdate = true;
    uSea.value = this.seaPic;
    if (a.sea || a.coasts.length) uTide.value = this.drop + TIDE;
    uSeaAt.value.set((hx / size - x0) / MASK, (hy / size - y0) / MASK, 1 / (size * MASK), 1 / (size * MASK));
  }

  // Beach the tide covers: no grass there, whatever colour the picture is
  tidal(x, z) { return this.world.groundAt(x, z) <= this.drop + TIDE + 0.3 && this.atlas.seaAt(...this.atlas.keyAt(x, z).split('_').map(Number)) > 1; }

  // The spot's own trees in the same leaves
  dress() {
    this.wore = [];
    this.p.scene.traverse((o) => { if (o.isMesh && o.material?.customProgramCacheKey?.() === 'spotter-water-shimmer') this.wore.push([o, o.geometry, o.material]); });
    for (const [o] of this.wore) o.material = this.m.water;
    for (const o of this.p.crownInsts || []) {
      const shape = SHAPES.findIndex((s) => o.name.endsWith(s));
      if (shape < 0 || this.small) continue;
      this.wore.push([o, o.geometry, o.material]);
      (this.own ||= []).push([o, shape]);
    }
    for (const o of this.p.trunkInsts || []) if (!this.small) { this.wore.push([o, o.geometry, o.material]); o.geometry = this.trunks[1]; o.material = this.m.trunk; }
    this.leaves();
  }

  leaves() {
    for (const [o, shape] of this.own || []) { o.geometry = this.crowns[shape][1]; o.material = this.light1(shape); }
    this.nearTrees.again();
  }

  light1(shape) { return this.small ? this.m.leaf : shape === CONIFER ? this.m.fir1 : this.m.tree1; }

  /** On a slow machine: trees 1 = lighter ones, near 1 = less of the country at a time */
  ease({ trees, near, pixels = 0 }) {
    this.shadowSize(this.small || pixels > 1 ? 2048 : 4096);
    this.fewer = pixels > 0;
    const light = this.small || trees > 0, reach = this.small || near > 0 ? NEAR : REACH;
    if (light === this.light && reach === this.reach) return;
    if (light !== this.light) { this.light = light; this.leaves(); this.p.markShadowsDirty(); }
    this.reach = reach;
    this.look(...this.at);
  }

  // Lumps in the breaking waves inside the spot aren't bushes. Once, when the squares round it have come in.
  // Is the land all round the spot there, as far as its shores matter to it?
  ringed() {
    const e = this.edge + 25;
    if (this.atlas.waiting(0, 0, e * Math.SQRT2)) return false;
    const gone = (x, z) => { const k = this.atlas.keyAt(x, z); return !this.world.known(x, z) && this.atlas.tiles.has(k) && !this.tiles.get(k)?.bad; };          // the edge of the world is never coming
    for (let v = -e; v <= e; v += 2 * e / 8) if (gone(v, e) || gone(v, -e) || gone(e, v) || gone(-e, v)) return false;
    return true;
  }

  combSurf() {
    this.homeLumps(this.roadsNear(0, 0, 340)); this.nearCars.again();
    const { bushes, cells, keep } = this.surf, { p } = this, E = this.edge, none = new THREE.Matrix4().makeScale(0, 0, 0), b = this.world.base?.bushes, soft = b?.length === cells.length * 5 ? b : null, seen = (x, z) => p.sat.sampleRGB((x + p.half) / (2 * p.half), (p.half - z) / (2 * p.half)), gone = this.surf.clutter || [];
    this.surf = null; const stay = [], greens = this.fieldsNear(0, 0, E * 1.5);          // nothing grows on a pitch: goals and nets of the day it was flown
    const [parked, cars] = this.homeCars || [];           // nobody parks on the railway, or in the river
    if (parked) {
      const where = { wet: (x, z) => !Number.isNaN(this.world.water(x, z)), room: carRoom(this.roadsNear(0, 0, 340), 2 * E), ground: (x, z) => this.world.groundAt(x, z),
        under: (x, z) => Boolean(p.spans?.has(Math.floor((z + p.half) / p.res) * p.n + Math.floor((x + p.half) / p.res))) };
      const hit = [], { padX = 1e9, padZ = 1e9 } = p.sim || {};
      cars.forEach((c, i) => {
        if (Math.hypot(c[0] - padX, c[1] - padZ) < 4 || this.hard(c[0], c[1]) === RAILS || !realCar(c, where) || greens.some((f) => onPitch(f, c[0], c[1])) || astride(c, p.sceneData?.bar || []) || astride(c, p.sceneData?.garden || [])) { parked.setMatrixAt(i, none); return; }
        if (!where.room(c[0], c[1]) && cleared(c[0], c[1], seen, p.half)) { for (const q of cells) if (Math.hypot(q[0] - c[0], q[1] - c[1]) < c[3] / 2 + 0.5) gone.push(q); parked.setMatrixAt(i, none); return; }
        stay.push(c);
        const [x, z, yaw] = c, W = this.world, u = Math.cos(yaw) * 1.4, v = Math.sin(yaw) * 1.4;
        carShell(c, W.groundAt(x, z) - this.drop, Math.atan2(W.groundAt(x + u, z + v) - W.groundAt(x - u, z - v), 2.8), hit);
      });
      this.world.extra('cars at home', [], hit); parked.instanceMatrix.needsUpdate = true; this.nearCars.again(); p.markShadowsDirty();
      this.layDrives(stay);
    }
    const wet = byWater((u, v) => !Number.isNaN(this.world.water(u, v)));
    cells.forEach(([x, z], i) => {
      if (!keep.has(i) || !(isSurf(x, z, this.world.groundAt(x, z) - this.drop, seen(x, z), wet) || cleared(x, z, seen, p.half) || greens.some((f) => onPitch(f, x, z, 1.5)))) return;
      gone.push(cells[i]);
      bushes.setMatrixAt(i, none); if (soft) soft[i * 5 + 3] = 1e-3;
    });
    this.radio.forget(gone, p.res);
    bushes.instanceMatrix.needsUpdate = true;
    this.thicket.again(); p.markShadowsDirty();
  }

  atHome(x, z, reach) { return Math.max(Math.abs(x), Math.abs(z)) < reach + this.edge; }

  homeWalls() { return (this.shutHome ||= { x: 0, z: 0, ...blockers(this.p.sceneData || { b: [], trees: [] }) }); }

  // What they stand on, by the buildings
  layDrives(cars) {
    this.homeStay = cars;
    const walls = [...this.homeWalls().walls], E = this.edge + 25;
    for (const t of this.tiles.values()) if (t.shut && Math.abs(t.x) < E + this.atlas.size / 2 && Math.abs(t.z) < E + this.atlas.size / 2) for (let q = 0; q + 4 < t.shut.walls.length; q += 5) { const w = t.shut.walls; walls.push(w[q] + t.x, w[q + 1] + t.z, w[q + 2] + t.x, w[q + 3] + t.z, w[q + 4]); }
    this.homeDrives = drives(cars, walls, (x, z) => this.hard(x, z, 'bare'));
    for (const t of this.tiles.values()) if (t.hard) this.markHome(t);
    this.roadsNew = true;
  }

  markHome(t) { const h = (this.edge + this.atlas.size) / 2 + this.edge; if (Math.abs(t.x) < h && Math.abs(t.z) < h) markDrives(t.hard = t.bare.slice(), this.homeDrives, this.atlas.size, t.x, t.z); }

  // ... its lumps on tarmac as cars, and its wires as wires (dashes and thick lines are for the hazard view)
  parkHome(bushes) {
    this.homeBush = bushes; if (bushes) bushes.visible = false;          // drawn by the thicket
    this.thicket.again(); this.leaves();
    const { p } = this, src = p.bushInst;
    if (src?.count && p.sat?.sampleRGB && bushes) {
      const M = new THREE.Matrix4(), at = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), cells = [], E = this.edge;
      for (let i = 0; i < src.count; i++) { src.getMatrixAt(i, M); M.decompose(at, q, s); cells.push([(Math.floor(at.x / p.res) + 0.5) * p.res, (Math.floor(at.z / p.res) + 0.5) * p.res, s.y]); }
      this.surf = { bushes, cells, keep: null };          // looked at again once the squares round it are in
      this.homeLumps([]);
    }
    this.wires = [];
    p.sceneMeshes?.group.traverse((o) => { if (!o.material?.isLineMaterial || !o.visible) return; const m = o.material; this.wires.push([m, m.dashed, m.linewidth]); m.dashed = false; m.linewidth = 1; m.needsUpdate = true; });
  }

  // Which of the spot's lumps are cars. roads: the map's, once they're there: then the picture's cast is known, and the bays of the car parks
  homeLumps(roads) {
    const { p } = this, { bushes, cells } = this.surf, E = this.edge, M = new THREE.Matrix4();
    let rgb = (x, z) => p.sat.sampleRGB((x + E) / (2 * E), (E - z) / (2 * E));
    const cars = [], done = new Set();
    if (roads.length) {
      const lit = new Set(cells.map(([x, z]) => `${Math.floor(x / 2)},${Math.floor(z / 2)}`)), tar = [];
      for (let z = -E + 1; z < E; z += 4) for (let x = -E + 1; x < E; x += 4) if (this.hard(x, z) === 1 && !lit.has(`${Math.floor(x / 2)},${Math.floor(z / 2)}`)) tar.push([x, z]);
      rgb = balance(rgb, tar);
      for (const r of roads) if (r.bays?.length) {
        const { cars: got, used } = fillBays(r.bays, cells, carLumps(r.p, cells, p.res, rgb).filter((k) => !done.has(k)), p.res);
        cars.push(...got.filter((c) => Math.max(Math.abs(c[0]), Math.abs(c[1])) <= E && !p.sceneData?.byTank?.(c[0], c[1]))); for (const k of used) done.add(k);          // the rest are the next square's
      }
    }
    const fence = fenceLumps(cells, p.sceneData?.garden), left = [...cells.keys()].filter((k) => !done.has(k) && !fence.has(k)), where = roads.length ? carPlace({ room: carRoom(roads, 2 * E), near: carRoom(roads, 2 * E, 5), reach: carRoom(roads, 2 * E, 25), walls: this.homeWalls().walls, bars: p.sceneData?.bar || [], paths: roads.filter((r) => r.kind === RAIL || r.kind === WALK) }) : null, found = findCars(left.map((k) => cells[k]), p.res, rgb, where), keep = new Set([...found.rest].map((k) => left[k]));
    cars.push(...found.cars.filter((c) => !p.sceneData?.byTank?.(c[0], c[1])));
    this.surf.keep = keep; this.surf.clutter = found.clutter.map((k) => cells[left[k]]);
    const none = new THREE.Matrix4().makeScale(0, 0, 0), b = this.world.base?.bushes, soft = b?.length === cells.length * 5 ? b : null;       // nor leaves in the way of the radio
    const was = (this.surf.was ||= { at: bushes.instanceMatrix.array.slice(), soft: soft?.slice() });
    const kept = [...keep], place = new Map(behindKerb(roads, kept.map((i) => cells[i]), roads.length ? this.homeWalls().walls : []).map((at, q) => [kept[q], at]));
    for (let i = 0; i < cells.length; i++) {
      const to = keep.has(i) ? place.get(i) : null; let lift = 0; if (to) { const e = M.fromArray(was.at, i * 16).elements, [x, z] = cells[i]; if (to[0] !== x || to[1] !== z) { e[12] += to[0] - x; e[14] += to[1] - z; const up = this.world.groundAt(...to) - this.world.groundAt(x, z); if (Number.isFinite(up)) e[13] += lift = up; } }
      bushes.setMatrixAt(i, to ? M : none);
      if (soft) for (const [k, v] of [[0, to ? to[0] - cells[i][0] : 0], [1, lift], [2, to ? to[1] - cells[i][1] : 0]]) soft[i * 5 + k] = was.soft[i * 5 + k] + v;
      if (soft) soft[i * 5 + 3] = to ? was.soft[i * 5 + 3] : 1e-3;
    }
    bushes.instanceMatrix.needsUpdate = true; if (soft) this.world.base.bushesMoved();
    if (this.homeCars?.[0]) { this.homeCars[0].removeFromParent(); this.homeCars[0].dispose(); }
    const g = (a, b) => this.world.groundAt(a, b);
    this.homeStone?.removeFromParent(); this.homeStone?.geometry.dispose(); this.homeStone = null;
    const stone = buildBarrierArrays(found.walls.map((w) => ({ k: 'wall', ...w })), g).stone, hit = [];          // walls the map doesn't have
    if (stone?.vertexCount) {
      const geo = new THREE.BufferGeometry();
      for (const k of ['position', 'normal', 'color']) geo.setAttribute(k, new THREE.BufferAttribute(stone[k], 3));
      this.group.add(this.homeStone = new THREE.Mesh(geo, this.m.stone)); this.homeStone.castShadow = this.homeStone.receiveShadow = true;
    }
    for (const { p: w, h } of found.walls) for (let k = 0; k + 3 < w.length; k += 2) { const [a, b, c, d] = w.slice(k, k + 4), n = Math.ceil(Math.hypot(c - a, d - b) / 0.5); for (let q = 0; q <= n; q++) { const x = a + ((c - a) * q) / n, z = b + ((d - b) * q) / n, y = g(x, z) - this.drop; hit.push(x - 0.25, y, z - 0.25, x + 0.25, y + h, z + 0.25); } }
    this.world.extra('walls at home', hit);
    this.homeCars = [this.park(new Float32Array(cars.flatMap(([x, z, yaw, l, w, h]) => { const c = Math.cos(yaw) * 1.4, d = Math.sin(yaw) * 1.4; return [x, g(x, z), z, yaw, l, w, h, Math.atan2(g(x + c, z + d) - g(x - c, z - d), 2.8)]; })), this.group), cars];
  }

  // Trees too far off to show a leaf: three crossed pictures of the real crown, lit as if it were round
  flatTrees() {
    const r = this.p.renderer, S = 256, rt = new THREE.WebGLRenderTarget(S * SHAPES.length, S, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, colorSpace: THREE.NoColorSpace });
    const stage = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1.12, 1.12, 1.04, -0.04, -3, 3), mat = new THREE.MeshBasicMaterial({ map: leafTexture(), vertexColors: true, alphaTest: 0.35, side: THREE.DoubleSide, fog: false, toneMapped: false });
    const clear = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha();
    r.setRenderTarget(rt); r.setClearColor(0x5c7a3c, 0); r.clear();
    SHAPES.map((_, s) => crownGeometry(s, { cards: 46 })).forEach((geo, s) => { const mesh = new THREE.Mesh(geo, mat); stage.add(mesh); rt.viewport.set(s * S, 0, S, S); rt.scissor.set(s * S, 0, S, S); rt.scissorTest = true; r.setRenderTarget(rt); r.render(stage, cam); stage.remove(mesh); geo.dispose(); });
    r.setRenderTarget(null); r.setClearColor(clear, alpha);
    mat.dispose();
    this.flatRT = rt;
    this.m.flat = new THREE.MeshStandardMaterial({ map: rt.texture, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.9 });
    rt.texture.image = { width: S * SHAPES.length, height: S };
    seasoned(oneForAll(tufted(leafLight(this.m.flat), 0.77), SHAPES.length));
    SHAPES.forEach((_, s) => {
      const pos = [], nor = [], uv = [], ix = [], wide = s === CONIFER ? 0.84 : 1.07;
      for (let k = 0; k < 3; k++) {
        const a = (k * Math.PI) / 3, c = Math.cos(a), d = Math.sin(a), o = k * 4;
        for (const [x, y] of [[-1.12, -0.04], [1.12, -0.04], [1.12, 1.04], [-1.12, 1.04]]) {
          pos.push(x * c * wide, y, x * d * wide);
          const n = new THREE.Vector3(x * c, (y - 0.35) * 1.5 + 0.35, x * d).normalize();
          nor.push(n.x, n.y, n.z);
          uv.push((s + (x + 1.12) / 2.24) / SHAPES.length, (y + 0.04) / 1.08);
        }
        ix.push(o, o + 1, o + 2, o, o + 2, o + 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(ix);
      this.crowns[s].push(g);
    });
  }

  // ---------- pictures

  texture(im) {
    const t = new THREE.Texture(im);
    t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = this.small ? 2 : 8; t.needsUpdate = true;
    t.onUpdate = () => { im.close(); t.onUpdate = null; this.loose.delete(t); };
    // three.js's one material for shadows remembers the last picture it saw, and sends it again after it's gone: a blank dot, then
    t.addEventListener('dispose', () => { if (t.onUpdate) im.close(); t.onUpdate = null; t.image = (this.dotPic ||= Object.assign(document.createElement('canvas'), { width: 1, height: 1 })); this.loose.delete(t); });
    this.loose.add(t);
    return t;
  }

  // Sharp satellite picture for the spot's own ground and roofs, turned to fit the national grid, and the collar with it
  async homePicture() {
    const { p, edge } = this, { box, uv } = this.atlas.picture(0, 0, 2 * (edge + COLLAR + 1));
    const shot = await this.ask({ job: 'picture', box, z: 19, px: this.small ? 1024 : 2048, py: this.small ? 1024 : 2048 }).catch(() => null);
    if (this.dead || !shot?.whole) {
      shot?.im.close();
      if (!this.dead) this.homeRetry = setTimeout(() => this.homePicture(), 12000);
      return;
    }
    const { im } = shot;
    const t = (this.homeTex = this.texture(im));
    // the spot's ground counts u, v from the middle of its first cell to the middle of its last
    t.matrixAutoUpdate = false;
    t.matrix.set(2 * edge * uv[1], -2 * edge * uv[2], uv[0] - edge * uv[1] + edge * uv[2], 2 * edge * uv[4], -2 * edge * uv[5], uv[3] - edge * uv[4] + edge * uv[5], 0, 0, 1);
    p.terrainMat.map = t;
    p.sceneMeshes?.setSatMap(t);
    if (this.collar) this.collar.material.map = t;
  }

  // The collar needs every square it touches: there, or known not to be coming
  joinUp() {
    if (this.collar) return;
    const m = this.edge + COLLAR + 2, { atlas: a } = this;
    if (a.waiting(0, 0, m * Math.SQRT2)) return;
    for (let q = -m; q <= m; q += m / 4) for (const [x, z] of [[q, -m], [q, m], [-m, q], [m, q]]) { const k = a.keyAt(x, z), t = this.tiles.get(k); if (a.tiles.has(k) && !t?.shown && !t?.bad) return; }
    this.buildCollar();
  }

  // Ten metres round the spot that lead from its ground to the country's, tucked under both so that no sky shows in the seams. Needs the squares it crosses.
  buildCollar() {
    if (this.collar) return;
    const { edge: E, world } = this, R = [-2, 0.02, 1.5, 4, 7, COLLAR, COLLAR + 2], step = 2, pts = [];
    for (let a = -E; a < E; a += step) pts.push([a, -E, 0, -1]);
    for (let a = -E; a < E; a += step) pts.push([E, a, 1, 0]);
    for (let a = E; a > -E; a -= step) pts.push([a, E, 0, 1]);
    for (let a = E; a > -E; a -= step) pts.push([-E, a, -1, 0]);
    const pos = [], tex = [], ix = [], n = pts.length;
    for (const r of R) for (const [x, z] of pts) { const k = (E + r) / E, X = x * k, Z = z * k; pos.push(X, world.height(X, Z) - (r < 0 || r > COLLAR ? 0.35 : 0), Z); tex.push((X + E) / (2 * E), (E - Z) / (2 * E)); }
    for (let q = 0; q + 1 < R.length; q++) for (let i = 0; i < n; i++) { const j = (i + 1) % n, a = q * n + i, b = q * n + j; ix.push(a, b, a + n, b, b + n, a + n); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(tex, 2)); geo.setIndex(ix); geo.computeVertexNormals();
    const mat = this.ground(false); mat.side = THREE.DoubleSide; mat.map = this.homeTex || this.plain;
    this.collar = new THREE.Mesh(geo, mat); this.collar.receiveShadow = true;
    this.group.add(this.collar);
  }

  async hills(source) {
    const f = source.atlas.far;
    if (!f || f.step <= 0 || f.w < 2 || f.h < 2) return;
    const res = await fetch(source.url + f.file + source.rev, { signal: this.stopIndex.signal });
    if (this.dead || !res.ok) return;
    const blob = await res.blob();
    if (this.dead) return;
    const im = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    let g;
    try {
      if (this.dead) return;
      g = new OffscreenCanvas(f.w, f.h).getContext('2d', { willReadFrequently: true });
      g.drawImage(im, 0, 0);
    } finally { im.close(); }
    this.maps.push({ f, px: g.getImageData(0, 0, f.w, f.h).data }); this.away?.again();
    await this.drawHills(...(this.hillAt || this.at));
  }

  /** Is there time for what stands past the squares? The first thing a slow machine does without: it needs its pixels and trees more */
  get seesAway() { return !!this.away && !!this.awayOn && !this.light && this.reach === REACH && !this.fewer && this.maps.length > 0; }

  hillHeight(x, z, sea) { const [hx, hy] = this.atlas.home, q = hill(this.maps, hx + x, hy - z, FAR_SEA); return sea && q.wet ? null : q.h - FAR_DROP; }

  hillMaterial(mask, at) {
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.95, map: this.plain });
    nearDetail(mat, { value: 0 }, { uHole: this.uHole, uMask: { value: mask }, uMaskAt: { value: at }, ...this.mid }); mat.userData.maskAt = at;
    return mat;
  }

  async drawHills(cx, cz) {
    const a = this.atlas, [hx, hy] = a.home, f = a.far || this.maps[0].f, n = Math.floor(FAR_SPAN / f.step) + 1;
    const fit = a.source(a.keyAt(cx, cz)).atlas, span = (n - 1) * f.step, { box, uv } = fit.picture(cx, cz, span);
    const pos = new Float32Array(n * n * 3), tex = new Float32Array(n * n * 2), ix = [], sea = [];
    const ocean = a.sea || a.coasts.length;
    const wet = new Uint8Array(n * n);          // the open sea, all at one height (spotfinder/tide.py): water, not a photo of it on a hill
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x = j * f.step - span / 2, z = i * f.step - span / 2, k = i * n + j;
      const sample = hill(this.maps, hx + cx + x, hy - cz - z, FAR_SEA);
      wet[k] = sample.wet;
      pos[k * 3] = cx + x; pos[k * 3 + 2] = cz + z;
      pos[k * 3 + 1] = sample.h - FAR_DROP;
      tex[k * 2] = uv[0] + uv[1] * x + uv[2] * z; tex[k * 2 + 1] = uv[3] + uv[4] * x + uv[5] * z;
    }
    for (let i = 0; i < n - 1; i++) for (let j = 0; j < n - 1; j++) {
      const k = i * n + j, cell = [k, k + n, k + 1, k + 1, k + n, k + n + 1];
      ix.push(...cell);          // also under the sea, or there'd be a slit along the coast
      if (ocean && wet[k] && wet[k + 1] && wet[k + n] && wet[k + n + 1]) sea.push(...cell);
    }
    if (this.dead) return;
    const geo = new THREE.BufferGeometry();
    attr(attr(geo, 'position', pos, 3), 'uv', tex, 2).setIndex(ix); geo.computeVertexNormals();
    const same = this.hillAt && cx === this.hillAt[0] && cz === this.hillAt[1] && fit === this.hillFit;
    if (!same) { this.hillAt = [cx, cz]; this.hillFit = fit; }
    this.farSea?.removeFromParent(); this.farSea?.geometry.dispose(); this.farSea = null;
    this.far?.removeFromParent(); this.far?.geometry.dispose(); this.far?.material.dispose(); this.mask?.dispose();
    // a square that's standing hides the hills under it
    this.mask = new THREE.DataTexture(new Uint8Array(MASK * MASK), MASK, MASK, THREE.RedFormat); this.mask.needsUpdate = true;
    const [mx, my] = [Math.floor((hx + cx) / a.size) - MASK / 2, Math.floor((hy - cz) / a.size) - MASK / 2]; this.maskAt = [mx, my];
    const mat = this.hillMaterial(this.mask, new THREE.Vector3(hx / a.size - mx, hy / a.size - my, a.size));
    this.far = new THREE.Mesh(geo, mat); this.far.position.y = this.drop; this.far.frustumCulled = false;
    this.group.add(this.far);
    if (sea.length) {
      const w = new THREE.BufferGeometry(), up = new Float32Array(n * n * 3); for (let k = 1; k < up.length; k += 3) up[k] = 1;
      attr(attr(attr(w, 'position', pos, 3), 'normal', up, 3), 'color', new Float32Array(n * n * 3), 3).setIndex(sea);
      attr(w, 'aShore', new Float32Array(n * n).fill(24), 1);
      this.farSea = new THREE.Mesh(w, this.m.water); this.farSea.position.y = this.drop + FAR_DROP; this.farSea.frustumCulled = false;
      this.group.add(this.farSea);
    }
    this.tiles.forEach((t) => { if (t.shown) this.cover(t, 1); });
    // Keep the last picture in place while its replacement is on the way.
    if (this.farTex) {
      const [l, b, r, t] = this.farBox;
      this.farTex.offset.set((box[0] - l) / (r - l), (t - box[3]) / (t - b));
      this.farTex.repeat.set((box[2] - box[0]) / (r - l), (box[3] - box[1]) / (t - b));
      mat.map = this.farTex;
    }
    this.away?.hills(uv, cx, cz, this.mask, mat.userData.maskAt); this.away?.picture(this.farTex);
    if (same) return;
    clearTimeout(this.farRetry);
    await this.farPicture(box, this.hillAt);
  }

  async farPicture(box, at) {
    const got = await this.ask({ job: 'picture', box, z: this.small ? 13 : 14, px: 2048, py: 2048 }).catch(() => null);
    if (this.dead || this.hillAt !== at || !got?.whole) {
      got?.im.close();
      if (!this.dead && this.hillAt === at) this.farRetry = setTimeout(() => this.farPicture(box, at), 12000);
      return;
    }
    this.farTex?.dispose(); this.farBox = box;
    const current = this.far.material;
    current.map = this.farTex = this.texture(got.im); this.away?.picture(this.farTex);
  }

  /** The sharper picture of the hills. The first one waits until all that's near has its own, or it would hold that up */
  async midPicture(x, z) {
    const { span, px, step } = this.small ? MID_SMALL : MID;
    if (this.midBusy || !this.farTex || (this.midAt ? Math.hypot(x - this.midAt[0], z - this.midAt[1]) < step : !this.allHere(x, z, this.reach))) return;
    this.midBusy = true;
    const { box, uv } = this.atlas.picture(x, z, span), got = await this.ask({ job: 'picture', box, z: 15, px, py: px }).catch(() => null);
    this.midBusy = false;
    if (this.dead || !got?.whole) { got?.im.close(); this.midDue = performance.now() + 12000; return; }
    this.midTex?.dispose(); this.midAt = [x, z];
    this.mid.uMid.value = this.midTex = this.texture(got.im); this.mid.uMidAt.value.set(x, z, span / 2, 1);
    this.mid.uMidU.value.set(uv[0], uv[1], uv[2]); this.mid.uMidV.value.set(uv[3], uv[4], uv[5]);
  }

  cover(t, on) { if (!this.mask) return; const x = t.tx - this.maskAt[0], y = t.ty - this.maskAt[1]; if (x < 0 || y < 0 || x >= MASK || y >= MASK) return; this.mask.image.data[y * MASK + x] = on ? 255 : 0; this.mask.needsUpdate = true; }

  // ---------- squares coming and going

  look(x, z) {
    this.at = [x, z];
    for (const r of this.atlas.discover(x, z, this.seesAway ? AWAY : this.reach)) this.neighbour(r);
    if (Math.hypot(x - this.seaAt[0], z - this.seaAt[1]) > 2000) this.paintSea(x, z);
    if (this.hillAt && Math.hypot(x - this.hillAt[0], z - this.hillAt[1]) > 2560) this.drawHills(x, z).catch(() => {});
    const near = this.atlas.near(x, z, this.reach);
    for (const t of near) if (!this.tiles.has(t.key)) this.tiles.set(t.key, { ...t, source: this.atlas.source(t.key), pics: {}, state: 'wait' });
    for (const [key, t] of this.tiles) {
      const h = this.atlas.size / 2;
      t.d = Math.hypot(Math.max(0, Math.abs(x - t.x) - h), Math.max(0, Math.abs(z - t.z) - h));
      if (t.d > this.reach + KEEP) { this.drop_(t); this.tiles.delete(key); }
    }
    this.order = [...this.tiles.values()].sort((a, b) => a.d - b.d);
    for (const t of this.order) if (t.shown) this.detail(t);
  }

  feed() {
    const now = performance.now();
    let build = 0, pics = 0, bare = 0;
    for (const t of this.order) {
      if ((t.state === 'wait' || t.state === 'build') && now >= t.until) {
        failed(t, null, now); t.job?.stop(); t.pic?.stop(); this.queue.push(() => this.joinUp());
      }
      if (t.state === 'build') build++;
      if (t.fetching) pics++;
      if (!t.shown && !t.bad) bare++;
    }
    // a sharp picture is a hundred small files: nobody gets one before everybody has something
    const sharp = !this.rush || !bare;
    for (const t of this.order) {
      if (build < this.pool.size * 2 && t.state === 'wait' && now >= (t.retry || 0)) { this.build(t); build++; }
      if (pics < 4 && !t.fetching && t.state !== 'bad') { const w = this.wantPic(t); if (w && (sharp || w.z <= 17)) { this.fetchPic(t, w); pics++; } }
      if (build >= this.pool.size * 2 && pics >= 4) break;
    }
  }

  async build(t) {
    t.state = 'build'; t.until ??= performance.now() + 45000;
    const E = this.edge + 1, s = this.atlas.size / 2, out = Math.abs(t.x) > s + E + COLLAR || Math.abs(t.z) > s + E + COLLAR;
    try {
      t.uv ||= t.source.atlas.picture(t.x, t.z, this.atlas.size);
      t.job = this.ask({ job: 'tile', url: t.source.url + t.key + '.json' + t.source.rev, box: t.uv.box, uv: t.uv.uv, hole: out ? null : [-E - t.x, -E - t.z, E - t.x, E - t.z] });
      const data = await t.job;
      if (this.tiles.get(t.key) !== t || this.dead || t.bad) return;
      t.data = data; t.state = 'built'; t.land = data.land; t.marks = data.marks; t.roads = data.roads; t.tight = data.tight; t.feet = data.feet; t.fields = data.fields; if (data.fields?.length) this.goalNew = true; t.lampAt = data.lamps; t.names = data.names; t.decks = data.decks; t.over = data.over; t.sta = data.sta; if (data.sta?.length) this.staNew = true; t.hard = data.hard; t.shut = data.shut; t.bare = data.hard;
      this.casts.add(t.tx, t.ty, data.cast); if (this.casts.paint(this.tiles.values(), this.atlas.keyAt(...(this.at || [0, 0])).split('_').map(Number))) this.p.sim?.grass?.again();          // the grass is coloured again with them
      if (this.homeDrives && this.atHome(t.x, t.z, this.atlas.size / 2 + 25)) this.layDrives(this.homeStay);          // it came late: they may reach a road now
      this.queue.push(() => this.stand(t));
      // walls and trees shade the ground too, roads or not; what's further off gets its turn as you move
      if (t.d < 200) this.roadsNew = true;
      if (t.d < 360 && (data.roads.length || data.over.length)) { this.lanesNew = true; this.lanesN = (this.lanesN || 0) + 1; }
    } catch (e) {
      if (!this.dead && !t.bad && this.tiles.get(t.key) === t) {
        if (!e.status && !/stopped|abort|fetch|time|network/i.test(String(e))) console.warn('square', t.key, e);          // ours, not the network's
        failed(t, e.status, performance.now());
        if (t.bad) { t.pic?.stop(); this.joinUp(); }
      }
    }
    t.job = null;             // it would hold on to everything it brought
  }

  wantPic(t) {
    const [, z, px] = PICS.find(([d]) => t.d < d), has = Math.max(t.due || 0, ...Object.keys(t.pics));         // due: come in, not on the card yet
    const pick = z > 17 && !has ? { z: 17, px: 512 }       // something to look at first
      : this.small && z === 19 ? { z: 18, px: 1024 } : { z, px };
    if (performance.now() < (t.again || 0)) return null;
    if (t.partial && !t.due) return { z: 17, px: 512 };
    return pick.z > has ? pick : null;
  }

  async fetchPic(t, { z, px }) {
    t.fetching = true;
    try {
      const { im, whole } = await (t.pic = this.ask({ job: 'picture', box: (t.uv ||= t.source.atlas.picture(t.x, t.z, this.atlas.size)).box, z, px, py: px }));
      if (this.tiles.get(t.key) !== t || this.dead || t.bad) { im.close(); return; }
      if (!whole) t.again = performance.now() + Math.min(120000, 8000 * 2 ** (t.gappy = (t.gappy || 0) + 1));          // some places have no sharper one
      if (!usable(whole, z, !t.due && !Object.keys(t.pics).length)) { im.close(); return; }
      t.partial = !whole;
      const tex = this.texture(im);
      t.due = z;
      this.queue.push(() => { t.due = 0; if (this.tiles.get(t.key) !== t || t.bad) { tex.dispose(); return; } this.p.renderer.initTexture(tex); t.pics[z]?.dispose(); t.pics[z] = tex; this.wear(t); });
    } catch { t.again = performance.now() + Math.min(120000, 4000 * 2 ** (t.gappy = (t.gappy || 0) + 1)); }
    finally { t.fetching = false; t.pic = null; }
  }

  // The sharpest picture it has; ones much sharper than its distance needs are let go
  wear(t) {
    const want = PICS.find(([d]) => t.d * 0.6 < d)[1];
    for (const z of Object.keys(t.pics).map(Number)) if (z > want && z > 17) { t.pics[z].dispose(); delete t.pics[z]; }
    const best = t.pics[Math.max(...Object.keys(t.pics))];
    if (!t.skin || !best || t.skin.ground.map === best) return;
    for (const m of Object.values(t.skin)) m.map = best;
  }

  // To the graphics card before it's shown, one thing at a time: three.js would send a whole square at once in the first
  // picture it's in. Drawn as a single triangle on a target of one dot.
  upload(o) {
    const r = this.p.renderer, { material: mat, frustumCulled: cull, geometry: geo } = o, { start, count } = geo.drawRange, was = r.getRenderTarget();
    const size = (a) => a?.array.byteLength || 0;
    for (const a of [...Object.values(geo.attributes), geo.index]) if (a && !this.sentTo.has(a)) { this.sentTo.add(a); this.sent += size(a); }
    this.sent += size(o.instanceMatrix) + size(o.instanceColor);
    this.dot ||= { rt: new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false }), mat: new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false }), cam: new THREE.Camera() };
    try {
      o.material = this.dot.mat; o.frustumCulled = false; geo.setDrawRange(0, 3);
      r.setRenderTarget(this.dot.rt);
      r.render(o, this.dot.cam);
    } finally {
      o.material = mat; o.frustumCulled = cull; geo.setDrawRange(start, count);
      r.setRenderTarget(was);
    }
  }

  // In small steps, one a frame's spare time: a whole square at once is a stutter
  stand(t) {
    if (this.tiles.get(t.key) !== t) return;
    const todo = [], step = (f) => todo.push(f);
    const d = t.data, g = (t.group = new THREE.Group()), { m } = this;
    g.position.set(t.x, this.drop, t.z);
    const mesh = (arrays, mat, extra = {}, cast = true) => {
      if (!arrays || !(arrays.position?.length)) return null;
      const geo = new THREE.BufferGeometry();
      attr(attr(attr(attr(geo, 'position', arrays.position, 3), 'normal', arrays.normal, 3), 'color', extra.color ? arrays.color : null, 3), 'uv', extra.uv ? arrays.uv : null, 2);
      for (const [k, n] of Object.entries(extra.more || {})) attr(geo, k, arrays[k], n);
      if (arrays.index) geo.setIndex(new THREE.BufferAttribute(arrays.index, 1));
      geo.computeBoundingSphere();
      for (const a of Object.values(geo.attributes)) (a.data || a).onUpload(freed);
      const o = new THREE.Mesh(geo, mat);
      o.castShadow = cast; o.receiveShadow = true;
      if (arrays.steps) (t.steps ||= []).push([geo, arrays.steps]);
      g.add(o);
      return o;
    };
    t.skin = { ground: this.ground(), roof: new THREE.MeshStandardMaterial({ roughness: 0.84, metalness: 0.04, map: this.plain }) };
    patchRoofMaterial(t.skin.roof, this.fades, false);
    step(() => mesh(d.ground, t.skin.ground, { uv: true }, false));
    step(() => mesh(d.roofs, t.skin.roof, { uv: true, color: true, more: { aRoofKind: 1, aRibCoord: 1 } }));
    step(() => mesh(d.walls, m.wall, { color: true, more: { aWallUV: 4, aWallStyle: 4 } }));
    t.leafy = d.bars.leafy?.length ? d.bars.leafy : null;
    t.thin = [];          // nothing wider than a pixel from THIN metres on
    for (const k of ['stone', 'fence', 'hedge', 'panel']) step(() => { const o = mesh(d.bars[k], m[k], { color: true }, k !== 'panel'); if (o && (k === 'fence' || k === 'panel')) t.thin.push(o); });
    for (const [k, a] of Object.entries(d.bridges)) { if (k === 'deck') t.skin.deck = patchBridgeMaterial(new THREE.MeshStandardMaterial({ ...BRIDGE_LOOK.deck, color: 0xffffff, side: THREE.DoubleSide, map: this.plain })); step(() => mesh(a, k === 'deck' ? t.skin.deck : m[`br_${k}`], { uv: k === 'deck' })); }
    step(() => { const w = mesh(d.water, m.water, { color: true, more: { aShore: 1 } }, false); if (w) w.renderOrder = 1; });
    if (d.power.towers.length || d.power.cables.length) step(() => {
      const s = (t.power = buildSceneMeshes({ hasPower: true, power: { towers: d.power.towers, cables: [] }, b: [], bar: [], br: [], poles: [] }, { n: 160, res: 2, half: 160, groundAt: () => 0, groundMinAlongWall: () => 0, resolution: { x: 1000, y: 750 } }));
      s.setHazards(false); g.add(s.group);
      const v = []; for (const { p } of d.power.cables) for (let q = 0; q + 5 < p.length; q += 3) v.push(p[q], p[q + 1], p[q + 2], p[q + 3], p[q + 4], p[q + 5]);
      if (v.length) { const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.add(new THREE.LineSegments(geo, m.wire)); }
    });
    const M = new THREE.Matrix4();
    const many = (geo, mat, n, set) => { if (!n) return; const o = new THREE.InstancedMesh(geo, mat, n); for (let i = 0; i < n; i++) { set(i); o.setMatrixAt(i, M); } o.castShadow = o.receiveShadow = true; o.computeBoundingSphere(); g.add(o); return o; };
    step(() => many(this.blockGeo, m.block, d.boxes.length / 4, (i) => { const [x, y, z, h] = d.boxes.subarray(i * 4, i * 4 + 4); M.makeScale(1, h, 1).setPosition(x, y, z); }));
    step(() => { const o = many(this.poleGeo, m.pole, d.poles.length, (i) => { const q = d.poles[i]; M.makeScale(1, q.h, 1).setPosition(q.x, q.y, q.z); }); if (o) t.thin.push(o); });
    step(() => {
      t.posts = many(this.lampGeo, m.pole, d.lamps.length, (i) => this.lampMatrix(M, d.lamps[i], d.lamps[i].y));
      if (d.lamps.some((l) => l.home)) this.homeLamps();
    });
    step(() => this.park(d.cars, g, t));
    this.plant(t, g, step);
    step(() => {
      g.updateMatrixWorld(true);          // its place and that of all in it, before they stop working it out for themselves
      const up = []; stay(g);
      g.traverse((o) => { o.matrixAutoUpdate = false; if (o.geometry) up.push(() => this.upload(o)); });
      todo.unshift(...up);
      t.data = null; t.box = extent(g, this.atlas.size / 2);
      this.wear(t);
    });
    // Keep the collision world in step with what the pilot can see.
    step(() => {
      this.world.add(t.key, { x: t.x, z: t.z, ...d });
      if (t.fields?.length) this.goalNew = true;          // and for a goal to stand on
      if (t.d < 360) { this.lanesNew = true; this.lanesN = (this.lanesN || 0) + 1; }          // only now is there something for a road to be blocked by
      if ([...(t.roads || []), ...(t.over || [])].some((r) => r.kind === RAIL)) this.railsNew = true;          // the tracks wait for this too: now there's ground for them to lie on
      this.show(t);
    });
    step(() => this.radio.add(t.x, t.z, this.atlas.size, d.radio));
    const run = () => { if (this.tiles.get(t.key) !== t) return; todo.shift()(); if (todo.length) this.queue.unshift(run); };
    this.queue.unshift(run);
  }

  /** The street lamps and the cars' lights, on or off */
  nightfall(on) {
    this.bodyShine ??= this.m.body.envMapIntensity;
    this.m.body.envMapIntensity = on ? 0.05 : this.bodyShine;
    if (!on) { this.tiles.forEach((t) => { if (t.lamps) t.lamps.visible = false; }); if (this.night?.lights) this.night.lights.visible = this.night.beams.visible = false; if (this.night?.trainLights) this.night.trainLights.visible = false; this.dark = false; return; }
    this.dark = true;
    this.night ||= new Nightfall({ groundAt: (x, z) => (this.world.known(x, z) ? this.world.groundAt(x, z) : NaN), drop: this.drop, dense: this.p.scene.fog.density || 2.3e-4 });
    if (this.night.lights) this.night.lights.visible = this.night.beams.visible = Boolean(this.moving?.visible);
    if (this.night.trainLights) this.night.trainLights.visible = Boolean(this.moving?.visible);
    this.tiles.forEach((t) => { if (t.lamps) t.lamps.visible = true; else if (t.group) this.queue.push(() => { if (this.tiles.get(t.key) === t) this.lamps(t); }); });
  }

  /** { street, area } at a place, as far as the map says */
  called(x, z) {
    const t = this.tiles.get(this.atlas.keyAt(x, z));
    return t?.names ? { street: streetAt(t.names, x - t.x, z - t.z), area: t.names.in } : { street: '', area: '' };
  }

  lampMatrix(M, l, y) { const k = l.h / 8; return M.set(l.dx * k, 0, -l.dz * k, l.x, 0, k, 0, y, l.dz * k, 0, l.dx * k, l.z, 0, 0, 0, 1); }

  /** The lamp posts inside the spot: on its own ground, and none where its line goes */
  homeLamps() {
    const path = [this.p.takeoff || { x: 0, z: 0 }, ...(this.p.flightPath?.positions || [])], hit = [], M = new THREE.Matrix4();
    for (const t of this.tiles.values()) if (t.posts && t.lampAt.some((l) => l.home)) {
      t.lampAt.forEach((l, i) => {
        if (!l.home) return;
        const x = t.x + l.x, z = t.z + l.z, y = this.world.groundAt(x, z) - this.drop, off = inTheWay({ x, z }, path);
        l.y = y; l.off = off; if (off) M.makeScale(0, 0, 0); else { this.lampMatrix(M, l, y); hit.push(...lampBoxes({ ...l, x, z }, y)); }
        t.posts.setMatrixAt(i, M);
      });
      t.posts.instanceMatrix.needsUpdate = true; t.posts.computeBoundingSphere();
      if (t.lamps) { this.night.drop_(t.lamps); t.lamps = null; this.lamps(t); }
    }
    this.world.extra('lamps at home', hit);
  }

  lamps(t) {
    const at = !t.lamps && this.dark && t.group && t.lampAt?.filter((l) => !l.off);
    if (!at?.length) return;
    t.lamps = this.night.street(at, t.x, t.z);
    if (t.lamps) t.group.add(t.lamps);
  }

  park(cars, g, t) {
    const n = cars.length / 8;
    if (!n) return;
    const o = new THREE.InstancedMesh(this.carGeos[0], this.m.car, n), M = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(0, 0, 0, 'YZX'), c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const [x, y, z, yaw, l, w, h, slope] = cars.subarray(i * 8, i * 8 + 8), R = carDice(x, z), turn = R() < 0.5;
      o.setMatrixAt(i, M.compose(new THREE.Vector3(x, y, z), q.setFromEuler(e.set(0, -yaw + (turn ? Math.PI : 0), turn ? -slope : slope)), new THREE.Vector3(l, h, w)));
      o.setColorAt(i, c.set(PAINT[Math.floor(R() ** 1.3 * PAINT.length)]));
    }
    o.castShadow = o.receiveShadow = true; o.customDepthMaterial = this.m.carDepth; o.computeBoundingSphere(); g.add(o);
    if (t) t.cars = o;
    return o;
  }

  show(t) {
    if (this.tiles.get(t.key) !== t) return;
    this.lamps(t);
    this.group.add(t.group);
    t.shown = true; t.state = 'shown';
    this.cover(t, 1);
    this.detail(t);
    if (t.cars && t.d < CARS + 30) this.nearCars.again();
    if (t.crowns.length && t.d < LEAFY) this.nearTrees.again();
    if (t.leafy && t.d < HEDGES + 10) this.hedges.again();
    if (t.d < SUN_REACH) this.shadowDue = Math.min(this.shadowDue, performance.now() + 150);          // squares come in bunches: one new set of shadows for all
    this.joinUp();
    this.onNews();
  }

  plant(t, g, step) {
    const T = t.data.trees, n = T.length / 7, by = SHAPES.map(() => []), M = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), p = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const [x, y, z, h, r, c, kind] = T.subarray(i * 7, i * 7 + 7), R = rng(Math.round(x * 10) * 73856093 ^ Math.round(z * 10) * 19349663);
      by[shapeOf({ h, r, c }, kind, R())].push({ x, y, z, h, r, c, R });
    }
    t.crowns = []; t.trunks = null;
    const trunks = n ? new THREE.InstancedMesh(this.trunks[1], this.m.trunk, n) : null;
    let k = 0;
    // a wood in quarters: what's behind you isn't drawn, and only the quarter you're in needs every leaf
    const cut = (list) => (list.length < 90 ? [list] : [0, 1, 2, 3].map((c) => list.filter((a) => (a.x > 0) + 2 * (a.z > 0) === c)).filter((l) => l.length));
    by.forEach((all, shape) => cut(all).forEach((list) => list.length && step(() => {
      const o = new THREE.InstancedMesh(this.crowns[shape][1], this.light1(shape), list.length);
      list.forEach((a, i) => {
        const { R } = a, yaw = R() * 6.283, squash = 0.93 + R() * 0.07;
        o.setMatrixAt(i, M.compose(p.set(a.x, a.y + a.c, a.z), q.setFromEuler(e.set(0, yaw, 0)), s.set(a.r, a.h - a.c, a.r * squash)));
        o.setColorAt(i, crownColour(shape, a.h, t.x + a.x, t.z + a.z, R));
        const thick = Math.max(0.07, a.h / 56) * (shape === 2 ? 0.8 : 1), top = shape === CONIFER ? 0.8 : 0.55;
        trunks.setMatrixAt(k, M.compose(p.set(a.x, a.y - 0.4, a.z), q, s.set(thick, a.c + (a.h - a.c) * top + 0.4, thick)));
        trunks.setColorAt(k++, (shape === CONIFER ? PINE : shape === 2 ? PALE : BARK).clone().offsetHSL(0, 0, (R() - 0.5) * 0.06));
      });
      o.receiveShadow = true; o.computeBoundingSphere(); o.boundingSphere.radius += 3;          // leaves reach further out close to, and the wind moves them
      o.userData.shape = shape; o.userData.lod = 1;
      const xs = list.map((a) => a.x), zs = list.map((a) => a.z); o.userData.box = [Math.min(...xs) + t.x, Math.max(...xs) + t.x, Math.min(...zs) + t.z, Math.max(...zs) + t.z];
      g.add(o); t.crowns.push(o);
    })));
    if (n) step(() => {          // the whole square's trees once more, for when it is far off
      const o = (t.woods = new THREE.InstancedMesh(this.crowns[0][2], this.m.flat, n)), tint = o.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
      let at = 0;
      for (const c of t.crowns) {
        o.instanceMatrix.array.set(c.instanceMatrix.array, at * 16); tint.array.set(c.instanceColor.array, at * 3);
        for (let i = 0; i < c.count; i++) tint.array[(at + i) * 3] += 4 * c.userData.shape;
        at += c.count;
      }
      o.receiveShadow = true; o.computeBoundingSphere(); o.visible = false; g.add(o);
    });
    if (trunks) step(() => { trunks.receiveShadow = true; trunks.computeBoundingSphere(); g.add(trunks); t.trunks = trunks; });
    const B = t.data.bushes, nb = B.length / 4, skip = Math.max(1, nb / BUSH_MOST), m = Math.floor(nb / skip);
    if (m) step(() => {
      const o = (t.bushes = new THREE.InstancedMesh(this.bushGeo[1], this.m.leaf, m));
      for (let i = 0; i < m; i++) {
        const a = Math.floor(i * skip) * 4, R = rng(Math.round(B[a] * 10) * 73856093 ^ Math.round(B[a + 2] * 10) * 19349663), h = Math.max(0.9, B[a + 3]), w = (1.3 + R() * 0.55) * Math.min(1.5, Math.sqrt(skip));
        o.setMatrixAt(i, M.compose(p.set(B[a], B[a + 1] - 0.15 - h * 0.1, B[a + 2]), q.setFromEuler(e.set(0, R() * 6.28, 0)), s.set(w, h * 1.12, w * (0.9 + R() * 0.2))));
        o.setColorAt(i, bushColour(t.x + B[a], t.z + B[a + 2], R(), R()));
      }
      o.receiveShadow = true; o.computeBoundingSphere(); g.add(o);
    });
  }

  // How closely a square's trees are drawn, by how far off it is
  detail(t) {
    const at = (d) => (d < LIGHT ? 1 : 2), lod = at(t.d), thick = t.d < THICK && !this.light, near = t.d < SUN_REACH + 40, [x, z] = this.at;
    for (const o of t.crowns) {
      const b = o.userData.box, lod = at(Math.hypot(Math.max(0, b[0] - x, x - b[1]), Math.max(0, b[2] - z, z - b[3])));
      o.castShadow = near;
      if (o.userData.lod !== lod) { o.userData.lod = lod; o.geometry = this.crowns[o.userData.shape][lod]; o.material = lod === 1 ? this.light1(o.userData.shape) : this.m.flat; }
    }
    for (const o of t.thin || []) o.visible = t.d < (this.light ? THIN / 2 : THIN);
    const far = levelAt(t.d, this.light ? 1 : 0);
    if (t.steps && t.far !== far) { t.far = far; for (const [geo, steps] of t.steps) geo.setDrawRange(...steps[far]); }
    if (t.woods) { const all = t.crowns.every((o) => o.userData.lod === 2); t.woods.visible = all; for (const o of t.crowns) o.visible = !all; }          // all of it far off: drawn in one go
    if (t.cars) t.cars.geometry = this.carGeos[t.d < CAR_PLAIN ? 0 : t.d < CAR_BOX ? 1 : 2];
    if (t.posts) { t.posts.visible = t.d < (this.light ? 240 : 480); t.posts.castShadow = near; }
    if (t.trunks) { t.trunks.visible = lod < 2; t.trunks.castShadow = near; }
    if (t.bushes) { const was = t.thick; t.thick = thick; t.bushes.visible = !t.thick && t.d < BUSH_FAR; t.bushes.castShadow = false; if (was !== t.thick && (was || t.thick)) this.thicket.again(); }
  }

  drop_(t) {
    for (const o of [...(t.crowns || []), t.trunks]) if (o) this.nearTrees.whole(o, true);
    t.job?.stop?.();
    t.pic?.stop?.();
    this.world.remove(t.key);
    this.casts.remove(t.tx, t.ty);
    this.radio.remove(t.x, t.z);
    if (t.shown) this.cover(t, 0);
    for (const x of Object.values(t.pics)) x.dispose();
    if (!t.group) return;
    t.group.removeFromParent();
    const shared = new Set([...this.crowns.flat(), ...this.trunks, ...this.bushGeo, this.blockGeo, this.poleGeo, this.lampGeo, ...(this.carGeos || [])]);
    if (t.lamps) { this.night.drop_(t.lamps); t.lamps = null; }
    t.group.traverse((o) => { if (o.isInstancedMesh) o.dispose(); if (o.geometry && !shared.has(o.geometry)) o.geometry.dispose(); });
    for (const m of Object.values(t.skin)) m?.dispose();
    t.power?.dispose?.();
  }

  /** Everything worth flying to within r of (x, z), or null while squares are still coming */
  marksNear(x, z, r) {
    if (this.atlas.waiting(x, z, r)) return null;
    const list = this.atlas.near(x, z, r).map((t) => this.tiles.get(t.key));
    if (list.some((t) => !t || (!t.marks && !t.bad))) return null;
    return list.flatMap((t) => (t.marks || []).map((m) => ({ ...m, x: m.x + t.x, z: m.z + t.z, y: m.y + this.drop })));
  }

  /** Colour of the open ground at (x, z) outside the spot, null on water, undefined while it's on its way */
  colour(x, z) {
    const t = this.tiles.get(this.atlas.keyAt(x, z));
    if (!t?.land) return t && t.state !== 'bad' && !t.shown ? undefined : null;
    if (!Number.isNaN(this.world.water(x, z))) return null;
    const c = (v) => Math.max(0, Math.min(159, Math.floor((v + 160) / 2))), k = (c(z - t.z) * 160 + c(x - t.x)) * 3;
    return [t.land[k] / 255, t.land[k + 1] / 255, t.land[k + 2] / 255];
  }

  /** 0 = open ground; 1 = a road, a pavement or a car park; 2 = a railway */
  hard(x, z, which = 'hard') {          // 'bare': without the spot's drives
    const t = this.tiles.get(this.atlas.keyAt(x, z)), h = t?.[which];
    if (!h) return 0;
    const n = Math.round(Math.sqrt(h.length)), s = this.atlas.size, c = (v) => Math.max(0, Math.min(n - 1, Math.floor(((v + s / 2) / s) * n)));
    return h[c(z - t.z) * n + c(x - t.x)];
  }

  /** How closed the canopy is over a place, 0..1 (woodfloor.js); undefined: not known yet */
  wood(x, z) {
    const o = this.over; if (!o) { this.overAsked = true; return undefined; }          // whoever asked is told when it's there
    const c = (v) => Math.floor(((v + SHUT_SPAN / 2) * SHUT_PX) / SHUT_SPAN), i = c(z - o.z), j = c(x - o.x);
    if (i < 0 || j < 0 || i >= SHUT_PX || j >= SHUT_PX) { this.overAsked = true; return undefined; }
    return o.data[(i * SHUT_PX + j) * 4 + 2] / 255;
  }

  // Cars on the move. Shadows are drawn once for a whole patch, so these bring a soft one of their own
  drive(dt, eye) {
    if (!this.settled) return;
    if (!this.traffic) this.traffic = new Traffic({ groundAt: (x, z) => (this.world.known(x, z) ? this.world.groundAt(x, z) : NaN), max: this.small ? 24 : 60 });
    if (!this.moving) {
      const n = this.small ? 24 : 60;
      this.moving = trafficMesh(n, this.m.body);
      this.under = new THREE.InstancedMesh(new THREE.PlaneGeometry(5.6, 3.0).rotateX(-Math.PI / 2), this.m.shade, n);
      this.under.frustumCulled = false; this.under.count = 0; this.under.renderOrder = 1;
      this.group.add(this.moving, this.under);
    }
    const now = performance.now(), due = this.lanesNew && now - (this.lanesT || 0) > 700;          // squares arrive in bunches
    if (!this.probing && (due || !this.laneAt || Math.hypot(eye.x - this.laneAt[0], eye.z - this.laneAt[1]) > 60)) {
      this.lanesNew = false; this.lanesT = now; this.laneAt = [eye.x, eye.z];
      const low = dryRoads(this.roadsNear(eye.x, eye.z, 340, 'roads', (r) => r.kind < 3 && !r.shut), (x, z) => !Number.isNaN(this.world.water(x, z)));
      const W = this.world, solid = (x, z, y = W.groundAt(x, z)) => { for (let k = 0, n = W.touch(x, y + 1.25, z, 0.5); k < n; k++) if (W.pool[k].kind === 'building') return true; return false; };
      this.probing = probeRoads([...low, ...joinDecks(low, this.roadsNear(eye.x, eye.z, 340, 'over', (r) => r.kind < 3), (x, z) => W.groundAt(x, z))], solid);
    }
    if (this.probing) for (const t = performance.now(); performance.now() - t < 0.7;) { const r = this.probing.next(); if (r.done) { this.probing = null; this.traffic.setRoads(r.value); break; } }
    this.traffic.folk = this.folk && !this.nobody ? this.folk.all : null; this.traffic.step(dt, eye.x, eye.z);
    place(this.moving, this.traffic);
    const { n, pos, dir } = this.traffic, M = this.blobM ||= new THREE.Matrix4(), p = this.blobP ||= new THREE.Vector3(), q = this.blobQ ||= new THREE.Quaternion();
    this.under.count = n;
    for (let i = 0; i < n; i++) this.under.setMatrixAt(i, M.compose(p.set(pos[i * 3], pos[i * 3 + 1] + 0.05, pos[i * 3 + 2]), q.fromArray(dir, i * 4), ONE));
    this.under.instanceMatrix.needsUpdate = true;
    if (this.dark) this.night.cars(this.traffic, this.group, this.small ? 24 : 60);
    this.runTrains(dt, eye);
  }

  /** What there is besides cars and trains: rails and sleepers, people, and birds by day. quad: where it is, if it's in the air or on the ground out there */
  wildlife(dt, eye, quad = null) {
    if (!this.settled) return;
    this.stations(eye); this.goals(eye); this.people(dt, eye, quad);
    const net = this.railways(eye);
    if (!this.tracks) { this.tracks = new Tracks(this.m.body, this.small); this.group.add(this.tracks.group); }
    this.tracks.step(net, eye.x, eye.y, eye.z, (x, z) => (this.world.known(x, z) ? this.world.groundAt(x, z) : NaN), this.levels(eye, net));
    if (!this.birds) {
      const W = this.world;
      this.birds = new Birds({ flocks: this.small ? 1 : 3, world: { ground: (x, z) => (W.known(x, z) ? W.groundAt(x, z) : NaN), wet: (x, z) => !Number.isNaN(W.water(x, z)), free: (x, y, z, r) => !W.touch(x, y, z, r) && !(W.foliage(x, y, z) > 0) } });
      this.flock = new BirdMeshes(this.m.body, this.birds.max); this.group.add(this.flock.group);
    }
    this.flock.group.visible = !this.dark; if (this.dark) return;
    this.birds.step(dt, [eye.x, eye.y, eye.z]); this.flock.put(this.birds.flocks);
  }

  // People on the pavements, footpaths and platforms round you, fewer at night
  people(dt, eye, quad) {
    if (this.nobody) return;
    if (!this.folk) {
      const W = this.world;
      this.folk = new Walkers({ most: this.small ? 12 : 64, cars: () => this.traffic, world: { ground: (x, z) => (W.known(x, z) ? W.groundAt(x, z) : NaN), wet: (x, z) => !Number.isNaN(W.water(x, z)), free: (x, y, z, r) => !W.touch(x, y, z, r) } });
      this.bodies = new WalkerMeshes(this.m.body, this.m.shade, this.folk.max); this.group.add(this.bodies.group);
    }
    const now = performance.now(), f = this.folk;
    if (!this.folkAt || Math.hypot(eye.x - this.folkAt[0], eye.z - this.folkAt[1]) > 40 || (this.folkN !== this.lanesN && now - this.folkAt[2] > 1000)) {
      this.folkAt = [eye.x, eye.z, now]; this.folkN = this.lanesN;
      const near = this.roadsNear(eye.x, eye.z, 340, 'roads', (r) => r.kind === WALK || r.kind < 2).filter((r) => comesNear(r.p, eye.x, eye.z, 170));
      f.setWays(ways(near.filter((r) => comesNear(r.p, eye.x, eye.z, 160)), { WALK, MAJOR, MINOR }), near.filter((r) => r.kind < 2 && !r.shut));
    }
    if (this.folkSta !== this.staAt) { this.folkSta = this.staAt; f.setPlatforms(this.benches || []); }
    f.few = this.dark; f.max = this.small ? 12 : this.light ? 20 : 64; f.step(dt, [eye.x, eye.y, eye.z], quad);
    // further off nobody sees them move twenty times a second instead of sixty
    this.folkT = (this.folkT || 0) + 1; if (this.folkT % 3 && !f.all.some((a) => Math.abs(a.x - eye.x) < 45 && Math.abs(a.z - eye.z) < 45 && Math.abs(a.y - eye.y) < 45)) return;
    this.bodies.put(f.all);
  }

  /** The pitches that come within `reach` of (x, z), each once, in the simulator's metres */
  fieldsNear(x, z, reach) {
    const seen = new Set(), out = [];
    for (const t of this.tiles.values()) for (const p of t.fields || []) {
      const X = p.x + t.x, Z = p.z + t.z, k = `${Math.round(X)},${Math.round(Z)}`;
      if (Math.hypot(X - x, Z - z) > reach + p.l / 2 || seen.has(k)) continue;
      seen.add(k); out.push({ ...p, x: X, z: Z });
    }
    return out;
  }

  /** The pitch (x, z) is on, if any. Asked for every blade of grass near you: the few pitches near are kept */
  fieldAt(x, z) {
    const f = this.fieldList;
    if (f) for (const p of f) if (onPitch(p, x, z)) return p;
    return null;
  }

  // The goals on the pitches round you, but none where the spot's line goes
  goals(eye) {
    if (!this.goalNew && this.goalAt && Math.hypot(eye.x - this.goalAt[0], eye.z - this.goalAt[1]) < 150) return;
    if (this.goalNew && this.goalWhen && performance.now() - this.goalWhen < 1500) return;          // squares come in one after the other
    this.goalNew = false; this.goalAt = [eye.x, eye.z]; this.goalWhen = performance.now();
    const near = this.fieldList = this.fieldsNear(eye.x, eye.z, 750), path = [this.p.takeoff || { x: 0, z: 0 }, ...(this.p.flightPath?.positions || [])], list = [];
    for (const p of near) for (const o of goals(p)) {
      if (!this.world.known(o.x, o.z) || inTheWay(o, path, o.wide / 2 + 2.5)) continue;
      list.push({ ...o, y: this.world.groundAt(o.x, o.z) });
    }
    const lawns = near.filter((p) => p.grand && this.world.known(p.x, p.z)), all = [...list.map((o) => `${o.x.toFixed(1)},${o.z.toFixed(1)},${o.y.toFixed(1)}`), ...lawns.map((p) => `${p.x.toFixed()} ${p.z.toFixed()} ${[-1, 1].map((a) => this.world.groundAt(p.x + a * p.c * p.l / 2, p.z + a * p.s * p.l / 2).toFixed(1))}`)].sort().join();
    if (all === (this.goalAll || '')) return;
    this.goalAll = all;
    this.posts.clear(); for (const p of lawns) this.posts.lay(p, (x, z) => this.world.groundAt(x, z));
    this.posts.put(list); this.world.extra('goals', hits(list, this.drop)); this.p.markShadowsDirty();
  }

  // What stands on the platforms round you, and where trains stop
  stations(eye) {
    if (!this.staNew && this.staAt && Math.hypot(eye.x - this.staAt[0], eye.z - this.staAt[1]) < 150) return;
    this.staNew = false; this.staAt = [eye.x, eye.z];
    const near = [], stops = [], home = [], E = this.edge + 1, path = [this.p.takeoff || { x: 0, z: 0 }, ...(this.p.flightPath?.positions || [])];
    for (const t of this.tiles.values()) if (t.sta?.length && t.state !== 'gone') for (const o of t.sta) {
      const p = { ...o, x: o.x + t.x, z: o.z + t.z, y: o.y + this.drop }, own = Math.abs(p.x) < E && Math.abs(p.z) < E;
      if (o.street && own) { if (inTheWay(p, path, o.what === SHELTER ? 4.2 : 2.6)) continue; o.y = this.world.groundAt(p.x, p.z) - this.drop; p.y = o.y + this.drop; }
      if (o.what === STOP) { stops.push(p); continue; }
      if (own) home.push({ ...p, y: o.y });
      p.d = Math.hypot(p.x - eye.x, p.z - eye.z); if (p.d < (o.street ? (o.what === SHELTER ? 550 : 350) : 700)) near.push(p);
    }
    this.stops = stops; this.benches = near; this.world.extra('stations at home', stationBoxes(home));
    // made even where there is nothing yet, or its glass would be a new shader in the air
    if (!this.platforms) { this.platforms = new StationMeshes(this.m.body, this.m.sign); this.group.add(this.platforms.group); }
    this.platforms.put(near.sort((a, b) => a.d - b.d)); this.p.markShadowsDirty();
  }

  // The railways round you, looked up again when squares come in or you've moved on
  railways(eye) {
    const now = performance.now();
    if ((this.railsNew && now - (this.railsT || 0) > 1500) || !this.railAt || Math.hypot(eye.x - this.railAt[0], eye.z - this.railAt[1]) > 200) {
      this.railsNew = false; this.railsT = now; this.railAt = [eye.x, eye.z];
      const low = this.roadsNear(eye.x, eye.z, 1300, 'roads', (r) => r.kind === RAIL);
      this.railNet = new Rails([...low, ...joinDecks(low, this.roadsNear(eye.x, eye.z, 1300, 'over', (r) => r.kind === RAIL), (x, z) => (this.world.known(x, z) ? this.world.groundAt(x, z) : NaN))], this.tightNear(eye.x, eye.z, 1300));
    }
    return this.railNet;
  }

  // Where they cross a road on the level, with cars about or not
  levels(eye, net) {
    const now = performance.now(), was = this.levelAt;
    if (!was || was.rails !== net || ((was.roads !== this.lanesN || Math.hypot(eye.x - was.x, eye.z - was.z) > 60) && now - was.t > 1500)) {
      this.levelAt = { x: eye.x, z: eye.z, t: now, rails: net, roads: this.lanesN };
      this.levelList = findCrossings(this.roadsNear(eye.x, eye.z, 420, 'roads', (r) => r.kind < 2 && r.w >= 4.5), net, (x, z) => (this.world.known(x, z) ? this.world.groundAt(x, z) : NaN));
    }
    return this.levelList;
  }

  /** The wind turbines, turning in the wind of the day (or idling: none) */
  turnMills(dt, eye, wind) { if (this.mills) { this.mills.blow(wind ? wind.from : 240, wind ? wind.mean : 0); this.mills.step(dt); this.millMeshes.put(this.mills, eye); } }

  // Trains on the railways there are, out to where you'd still see one. They run on through a replay
  runTrains(dt, eye) {
    if (!this.trains) {
      this.trains = new Trains({ ground: (x, z) => (this.world.known(x, z) ? this.world.groundAt(x, z) : NaN), most: this.small ? 1 : 2 });
      this.coaches = new TrainMeshes(this.m.body, this.m.shade, this.trains.max); this.group.add(this.coaches.group);
    }
    const net = this.railways(eye);
    if (this.trains.rails !== net) this.trains.setRails(net);
    this.trains.stops = this.stops || [];
    this.trains.step(dt, eye.x, eye.z);
    this.coaches.put(this.trains);
    const g = this.trains.ground;
    if (!this.crossings) { this.crossings = new Crossings(); this.barriers = new CrossingMeshes(this.m.body); this.group.add(this.barriers.group); }
    const found = this.levels(eye, net);
    if (this.crossF !== found || this.gated !== this.traffic) { this.crossF = found; this.gated = this.traffic; this.traffic.setGates(this.crossings.set(found, eye.x, eye.z)); }
    this.crossings.step(dt, this.trains.under()); this.barriers.put(this.crossings, g);
    if (this.dark) this.night.trains(this.trains, this.group);
  }

  // A replay has cars of its own: the real ones wait where they were
  filmCars(on, eye) {
    if (on) { this.realCars = { traffic: this.traffic }; this.traffic = null; this.laneAt = null; return; }
    if (!this.realCars) return;
    this.traffic = this.realCars.traffic; this.realCars = this.laneAt = null;
    if (this.traffic && this.moving) this.drive(0, eye);
  }

  noCars(off) { this.nobody = off; if (this.bodies) this.bodies.group.visible = !off; if (this.coaches) { this.coaches.group.visible = !off; if (this.barriers) this.barriers.group.visible = !off; if (this.night?.trainLights) this.night.trainLights.visible = !off && this.dark; } if (this.moving) this.moving.visible = this.under.visible = !off; if (this.night?.lights) this.night.lights.visible = this.night.beams.visible = !off && this.dark; }

  tightNear(x, z, reach) { return [...this.tiles.values()].filter((t) => t.tight?.length && Math.abs(t.x - x) < reach && Math.abs(t.z - z) < reach).flatMap((t) => t.tight.map(([a, b, m, h]) => [a + t.x, b + t.z, m, h + this.drop])); }

  roadsNear(x, z, reach, kind = 'roads', want = null) {
    const list = [];
    for (const t of this.tiles.values()) if (t[kind]?.length && Math.abs(t.x - x) < reach && Math.abs(t.z - z) < reach)
      for (const r of t[kind]) { if (want && !want(r)) continue; const p = r.p.slice(); for (let q = 0; q < p.length; q += 2) { p[q] += t.x; p[q + 1] += t.z; } const bays = r.bays && r.bays.map((v, q) => (q % 3 === 2 ? v : q % 3 ? v + t.z : v + t.x)); list.push(r.y ? { ...r, p, y: r.y.map((v) => v + this.drop) } : bays ? { ...r, p, bays } : { ...r, p }); }
    if (kind === 'roads' && this.homeDrives && this.atHome(x, z, reach)) list.push(...(want ? this.homeDrives.filter(want) : this.homeDrives));
    return list;
  }

  // The picture of the roads round you: painted anew when you've moved on, or when a square with roads has come in
  async pave(eye) {
    const far = !this.roadAt || Math.hypot(eye.x - this.roadAt[0], eye.z - this.roadAt[1]) > ROAD_STEP;
    if (this.paving || !(far || this.roadsNew)) return;
    this.paving = true;
    const fresh = this.roadsNew; this.roadsNew = false; this.roadRound = (this.roadRound || 0) + 1;
    const x = eye.x, z = eye.z, reach = ROAD_SPAN / 2 + this.atlas.size / 2 + 8, list = [...this.roadsNear(x, z, reach), ...this.roadsNear(x, z, reach, 'feet')], decks = this.roadsNear(x, z, reach, 'decks').filter(({ p, w }) => overlaps(p, x, z, ROAD_SPAN / 2 + w));
    const wide = SHUT_SPAN / 2 + this.atlas.size / 2, shut = this.atHome(x, z, SHUT_SPAN / 2 + 10) ? [this.homeWalls()] : [];          // the squares leave out what's in the spot
    for (const t of this.tiles.values()) if (t.shut && Math.abs(t.x - x) < wide && Math.abs(t.z - z) < wide) shut.push({ x: t.x, z: t.z, ...t.shut });
    try {
      const { im, sh, up, yard } = await this.ask({ job: 'roads', list, fields: this.fieldsNear(x, z, ROAD_SPAN * 0.75), decks, shut, x, z, span: ROAD_SPAN, px: this.small ? 1024 : 2048, deckPx: this.small ? 1024 : 1536 });
      if (this.dead) { im.close(); sh.close(); up?.close(); return; }
      const [tex, dim, over] = [im, sh, up].map((i) => { if (!i) return null; const q = this.texture(i); q.colorSpace = THREE.NoColorSpace; q.wrapS = q.wrapT = THREE.ClampToEdgeWrapping; return q; });
      this.queue.push(() => {
        if (this.dead) { tex.dispose(); dim.dispose(); return; }
        this.p.renderer.initTexture(tex); this.p.renderer.initTexture(dim);
        const was = this.roadTex; this.roadTex = tex;
        uRoad.value = tex; uRoadAt.value.set(x, z, ROAD_SPAN, 1);
        was?.dispose();
        this.dimTex?.dispose(); this.dimTex = dim;
        const lay = new THREE.DataTexture(yard, SHUT_PX, SHUT_PX, THREE.RGBAFormat); lay.minFilter = lay.magFilter = THREE.LinearFilter; lay.needsUpdate = true;
        this.p.renderer.initTexture(lay); this.yardTex?.dispose(); this.yardTex = lay; uYard.value = lay;
        uShut.value = dim; uShutAt.value.set(x, z, SHUT_SPAN, 1);
        this.over = { data: yard, x, z }; if (fresh || this.overAsked) { this.overAsked = false; this.p.sim?.grass?.again(); }
      });
      this.queue.push(() => {          // its own turn: two big pictures in one frame would show
        const was = this.deckTex;
        if (this.dead) { over?.dispose(); return; }
        if (over) { this.p.renderer.initTexture(over); uDeck.value = over; uDeckAt.value.set(x, z, ROAD_SPAN, 1); } else noDecks();
        this.deckTex = over; was?.dispose();
      });
    } catch { if (fresh) this.p.sim?.grass?.again(); /* the satellite picture is still there */ }
    this.roadAt = [x, z]; this.paving = false;
  }

  // The coarse one, to 400 m: roads ahead look like the ones under you. Again when you've moved on, or a while after more squares with roads came in
  async paveWide(eye) {
    const now = performance.now(), n = this.roadRound || 0, was = this.wideAt, { x, z } = eye;
    if (this.widening || !this.roadAt || (was && !(Math.hypot(x - was.x, z - was.z) > WIDE_STEP || (n !== was.n && this.wideDue && now - was.t > 1500)))) return;
    this.widening = true; this.wideDue = false; this.wideAt = { x, z, n, t: now };
    const reach = WIDE_SPAN / 2 + this.atlas.size / 2, decks = this.roadsNear(x, z, reach, 'decks');
    try {
      const { im } = await this.ask({ job: 'near', up: false, list: [...this.roadsNear(x, z, reach), ...this.roadsNear(x, z, reach, 'feet')], fields: this.fieldsNear(x, z, WIDE_SPAN * 0.6), x, z, span: WIDE_SPAN, px: this.small ? 1024 : 2048, wide: true });
      if (this.dead) { im.close(); return; }
      const tex = this.texture(im); tex.colorSpace = THREE.NoColorSpace; tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      this.queue.push(() => {
        if (this.dead) { tex.dispose(); return; }
        this.p.renderer.initTexture(tex);
        const old = this.wideTex; this.wideTex = tex; uWide.value = tex; uWideAt.value.set(x, z, WIDE_SPAN, 1); old?.dispose();
      });
      const up = decks.length ? await this.ask({ job: 'near', up: true, list: decks, fields: [], x, z, span: WIDE_SPAN, px: this.small ? 1024 : 2048, wide: true }) : null;
      if (this.dead) { up?.im.close(); return; }
      const over = up && this.texture(up.im); if (over) { over.colorSpace = THREE.NoColorSpace; over.wrapS = over.wrapT = THREE.ClampToEdgeWrapping; }
      this.queue.push(() => {
        if (this.dead) { over?.dispose(); return; }
        if (over) this.p.renderer.initTexture(over);
        const old = this.deckWide; this.deckWide = over; uDeckWide.value = over || this.plain; uDeckWideAt.value.set(x, z, WIDE_SPAN, over ? 1 : 0); old?.dispose();
      });
    } catch { this.wideDue = true; /* the satellite picture is still there */ }
    this.widening = false;
  }

  // The sharper picture under you, while you're low: of the roads on a bridge if you're over one, otherwise of the ground's
  async paveNear(eye) {
    if (this.small || this.nearing || !this.roadAt) return;
    const now = performance.now(), { x, z } = eye, was = this.nearAt;
    if (was && now - was.t < 350) return;
    const g = this.world.groundAt(x, z), floor = floorAt(this.world, () => g, x, eye.y, z);
    if (!(eye.y - floor < 28)) return;
    const reach = NEAR_SPAN / 2 + this.atlas.size / 2 + 8, near = (k) => this.roadsNear(x, z, reach, k).filter(({ p, w }) => overlaps(p, x, z, NEAR_SPAN / 2 + w + 2));
    const high = floor > g + 2.5;
    if (was && was.high === high && was.round === this.roadRound && Math.hypot(x - was.x, z - was.z) < 7) return;
    let up = high, list = up ? near('decks') : null;
    if (!list?.length) { up = false; list = [...near('roads'), ...near('feet')]; }          // a roof, then
    const mine = this.nearAt = { x, z, high, t: now, round: this.roadRound };
    const fields = up ? [] : this.fieldsNear(x, z, NEAR_SPAN * 0.75);
    if (!list.length && !fields.length) { noNear(); this.nearTex?.dispose(); this.nearTex = null; return; }
    this.nearing = true;
    try {
      const { im } = await this.ask({ job: 'near', up, list, fields, x, z, span: NEAR_SPAN, px: 1024 });
      if (this.dead) { im.close(); return; }
      const tex = this.texture(im); tex.colorSpace = THREE.NoColorSpace; tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      this.queue.push(() => {
        if (this.dead || this.nearAt !== mine) { tex.dispose(); return; }          // there's a later answer already
        this.p.renderer.initTexture(tex);
        const old = this.nearTex; this.nearTex = tex;
        uNear.value = tex; uNearAt.value.set(x, z, NEAR_SPAN, up ? 2 : 1);
        old?.dispose();
      });
    } catch { mine.round = -1; /* the wider one is still there; try again in a moment */ }
    this.nearing = false;
  }

  /** 'here', 'coming' or 'none': can you fly over (x, z)? */
  footing(x, z) {
    if (this.world.known(x, z)) return 'here';
    const k = this.atlas.keyAt(x, z);
    return (this.atlas.tiles.has(k) || this.atlas.waiting(x, z, 0)) && !this.tiles.get(k)?.bad ? 'coming' : 'none';
  }

  /** Is everything near here drawn, so nothing pops up in a film? */
  allHere(x, z, reach = 420) { return !this.atlas.waiting(x, z, reach) && !this.atlas.near(x, z, reach).some((t) => !this.tiles.get(t.key)?.shown && !this.tiles.get(t.key)?.bad); }

  // ---------- every frame

  update(eye) {
    if (this.surf && this.settled) this.combSurf();
    if (this.settled && !this.carried && this.ringed()) { this.carried = true; this.p.carryShore((x, z) => !this.world.known(x, z) || !Number.isNaN(this.world.water(x, z))); }
    this.eye.copy(eye);
    if (Math.hypot(eye.x - this.at[0], eye.z - this.at[1]) > 25) this.look(eye.x, eye.z);
    this.feed();
    const t0 = performance.now(), most = this.rush ? 1e8 : 1.2e6;          // bytes: the card takes them in its own time, which no clock here sees
    this.sent = 0;
    while (this.queue.length && this.sent < most && performance.now() - t0 < (this.rush ? 45 : 3)) this.queue.shift()();
    if (performance.now() > this.shadowDue) this.p.markShadowsDirty(), this.shadowDue = Infinity;
    this.cars(eye); this.trees(eye);
    if (this.hedges.due(eye.x, eye.z, this.light)) {
      const rows = this.p.sceneMeshes?.leafy?.length ? [[this.p.sceneMeshes.leafy, 0, 0, 0]] : [];
      for (const t of this.tiles.values()) if (t.shown && t.leafy && t.d < HEDGES + 10) rows.push([t.leafy, t.x, this.drop, t.z]);
      this.hedges.gather(rows, eye.x, eye.z, this.light);
    }
    this.shade(eye);
    if (performance.now() > (this.midDue || 0)) { this.midDue = performance.now() + 500; this.midPicture(eye.x, eye.z).catch(() => {}); }
    if (this.away) {          // from the first time everything stands: after that squares are only missing for a moment, at the far edge
      if (!this.awayOn && this.farTex && this.allHere(eye.x, eye.z, this.reach)) this.awayOn = true;
      const on = this.seesAway;
      if (on && !this.wasAway) for (const r of this.atlas.discover(eye.x, eye.z, AWAY)) this.neighbour(r);
      this.wasAway = on; this.away.update(eye, on);
    }
    if (this.roadsNew) this.wideDue = true;
    this.pave(eye); this.paveWide(eye);
    this.paveNear(eye);
  }

  /** Whole squares the camera can't see are passed over at one go instead of thing by thing. null: all back. Not while the shadows are drawn anew: they fall in from outside the picture */
  cull(cam) {
    const all = !cam || this.p.renderer?.shadowMap.needsUpdate;
    if (!all) { cam.updateMatrixWorld(); (this.sight ||= new THREE.Frustum()).setFromProjectionMatrix((this.sightM ||= new THREE.Matrix4()).multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); }
    for (const t of this.tiles.values()) if (t.shown && t.box) t.group.visible = all || this.sight.intersectsBox(t.box);
  }

  /** Right before a picture: bushes are thinned out by how far they are from the camera, which may be nowhere near the quad */
  before({ x, z }) {
    if (!this.thicket.due(x, z, this.light)) return;
    const rows = this.homeBush ? [[this.homeBush, 0, 0, 0]] : [];
    for (const t of this.tiles.values()) if (t.shown && t.thick) rows.push([t.bushes, t.x, this.drop, t.z]);
    this.thicket.gather(rows, x, z, this.light);
  }

  // The cars round you, properly. After the queue: a square that came in just now has cars too
  cars(eye) {
    const dir = this.p.skyUniforms.uSunDir.value;
    if (this.carSun !== dir.x) { this.carSun = dir.x; this.nearCars.again(); }
    if (!this.nearCars.due(eye.x, eye.z, this.light)) return;
    const lots = this.homeCars?.[0] ? [[this.homeCars[0], 0, 0, 0]] : [], k = 0.4 / Math.max(0.4, dir.y);          // what the shadow map leaves out so low down
    for (const t of this.tiles.values()) if (t.shown && t.cars && t.d < CARS + 30) lots.push([t.cars, t.x, this.drop, t.z]);
    this.nearCars.gather(lots, eye.x, eye.z, this.light, [-dir.x * k, -dir.z * k]);
  }

  // The trees round you likewise
  trees(eye) {
    const reach = this.small ? 0 : this.light ? LEAFY_SLOW : LEAFY;
    this.nearTrees.melt(eye.x, eye.z);
    if (!this.nearTrees.due(eye.x, eye.z, reach)) return;
    const lots = this.small ? [] : [...(this.own || []).map(([o, shape]) => [o, shape, 0, 0, 0]), ...(this.p.trunkInsts || []).map((o) => [o, TRUNK, 0, 0, 0])];
    for (const t of this.tiles.values()) if (t.shown && t.d < reach + 25 && !this.small) { for (const o of t.crowns) lots.push([o, o.userData.shape, t.x, this.drop, t.z]); if (t.trunks) lots.push([t.trunks, TRUNK, t.x, this.drop, t.z]); }
    this.nearTrees.gather(lots, eye.x, eye.z, reach); this.nearTrees.melt(eye.x, eye.z);
  }

  shadowSize(px) { const s = this.p.sun.shadow; if (s.mapSize.x === px && s.map) return; s.mapSize.set(px, px); s.map?.dispose(); s.map = null; this.p.markShadowsDirty(); }

  // The sun's shadows are drawn once for a patch around you, and again when you've moved on
  shade(eye) {
    const { p } = this, x = Math.round(eye.x / SUN_STEP) * SUN_STEP, z = Math.round(eye.z / SUN_STEP) * SUN_STEP;
    if (this.sunAt?.[0] === x && this.sunAt[1] === z) return;
    this.sunAt = [x, z]; this.shadowDue = Infinity;
    const y = this.world.groundAt(x, z), dir = p.skyUniforms.uSunDir.value;
    p.sun.target.position.set(x, y, z);
    p.sun.position.copy(p.sun.target.position).addScaledVector(dir, 500);
    p.sun.target.updateMatrixWorld();
    p.markShadowsDirty();
  }

  dispose() {
    if (this.gone) return;
    this.dead = this.gone = true;
    this.stopIndex?.abort();
    const { p } = this;
    this.pool?.dispose();
    clearTimeout(this.homeRetry); clearTimeout(this.farRetry);
    this.tiles.forEach((t) => this.drop_(t));
    this.tiles.clear();
    this.night?.dispose();
    this.queue.length = 0;
    [...this.loose].forEach((x) => x.dispose());
    this.roadTex?.dispose(); this.dimTex?.dispose(); this.yardTex?.dispose(); this.deckTex?.dispose(); this.nearTex?.dispose(); this.wideTex?.dispose(); this.deckWide?.dispose(); noRoads(); this.moving?.children.forEach((o) => o.dispose()); this.coaches?.dispose(); this.barriers?.dispose(); this.platforms?.dispose(); this.posts?.dispose(); this.m?.sign.map.dispose(); this.flock?.dispose(); this.bodies?.dispose(); this.tracks?.dispose(); this.nearCars?.dispose(); this.hedges?.dispose(); this.thicket?.dispose(); this.homeCars?.[0]?.dispose(); this.homeStone?.geometry.dispose(); this.under?.geometry.dispose(); this.m?.shade.map.dispose(); this.under?.dispose(); this.dot?.rt.dispose(); this.dot?.mat.dispose();
    this.group.removeFromParent();
    for (const [m, d, w] of this.wires || []) { m.dashed = d; m.linewidth = w; m.needsUpdate = true; }
    this.nearTrees?.dispose();
    for (const [o, g, m] of this.wore || []) {
      if (o === p.waterMesh && o.geometry !== g) o.geometry.dispose();
      o.geometry = g; o.material = m;
    }
    if (!this.atlas) return;
    this.sample?.removeFromParent(); this.sample?.userData.own.forEach((x) => x.dispose()); this.sample?.children.forEach((o) => { if (o.isInstancedMesh) o.dispose(); }); this.away?.dispose();
    this.millMeshes?.dispose(); this.farSea?.geometry.dispose(); this.far?.geometry.dispose(); this.far?.material.dispose(); this.farTex?.dispose(); this.midTex?.dispose(); this.mask?.dispose();
    this.collar?.geometry.dispose(); this.collar?.material.dispose(); this.homeTex?.dispose(); this.flatRT?.dispose(); this.spray?.dispose(); this.seaPic?.dispose(); noCast(); this.casts?.tex.dispose();
    for (const m of Object.values(this.m || {})) m.dispose();
    for (const g of [...(this.crowns || []).flat(), ...(this.trunks || []), ...(this.bushGeo || []), this.blockGeo, this.poleGeo, this.lampGeo, ...(this.carGeos || [])]) g?.dispose();
    if (p.disposed || !p.scene) return;
    if (this.fogWas) { this.fogWas.color.copy(p.scene.fog.color); p.scene.fog = this.fogWas; }
    this.baseMesh?.forEach((o) => { o.visible = true; });
    p.sun.target.position.set(0, 0, 0); p.sun.target.updateMatrixWorld();
    if (this.sunWas) { this.shadowSize(this.sunWas.size); p.sun.shadow.normalBias = this.sunWas.bias; p.sun.shadow.bias = this.sunWas.depth; p.hemi.groundColor.copy(this.sunWas.under); }
    if (!this.landWas) return;
    this.homeTex = null;
    if (p.sat) { p.setSatMode(p.satMode); return; }
    p.sceneMeshes?.setSatMode(null, false);           // the 3D view never got a picture of its own
    [p.terrainMat.map, p.terrainMat.vertexColors] = p.groundTex ? [p.groundTex, false] : this.landWas; p.terrainMat.needsUpdate = true;
  }
}
