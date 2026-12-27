// Pure scene3d validator, cm->m decoder, geometry array builders, tree selector, footprint mask,
// and building raycaster (no THREE.js import, unit-testable in Node).
// Contract: docs/scene3d-contract.md. Coordinates in metres after decode: x east, z south, y up.

import { SHOP_H, drawShop, shopping, shopsAlong } from './shopfronts.js';
import { calmRoof } from './calmroof.js';
import { TANK_PARTS, besideTanks, tankParts, tankWalls } from './tanks.js';

/** Trees the laser made of a pylon's own steel: no trunk stands between its legs, and none beside it is just as tall as it is.
 *  Within 2 m of a pylon there were three times as many tall trees as further off (three regions, 3,000 pylons). Wooden poles showed little of it. */
export function offPylons(trees, towers) {
  const big = towers.filter((t) => t.k === 'tower'); if (!big.length) return trees;
  return trees.filter((t) => !big.some((p) => {
    const d = Math.hypot(t.x - p.x, t.z - p.z), k = t.h / p.h;
    return d < Math.max(2.5, 0.11 * p.h) || (d < Math.max(4, 0.2 * p.h) && k > 0.85 && k < 1.12);
  }));
}

const LOW_BLOCK_M = 3, FEW_BLOCKS = 3;

/** Blocks (2 m columns the laser saw and nobody could name, [x, z, height]) -> [real ones, low ones]. One to three together, all under 3 m, are the
 *  tallest bit of a bush, a hedge, a van or a garden's clutter: of 56 such places looked at on satellite pictures hardly one was a block, and most
 *  stand beside a lower lump. They're sorted like the lumps under 2.5 m. In bigger groups about one in four is a container, a shed or the like. */
export function lowBlocks(list) {
  const key = (i, j) => i * 100003 + j, at = new Map(), seen = new Set(), out = [[], []];
  for (const b of list) { const k = key(Math.floor(b[0] / 2), Math.floor(b[1] / 2)); at.set(k, [...(at.get(k) || []), b]); }
  for (const k of at.keys()) if (!seen.has(k)) {
    const todo = [k], group = []; seen.add(k);
    while (todo.length) { const q = todo.pop(); group.push(q); for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) { const o = q + key(i, j); if (at.has(o) && !seen.has(o)) { seen.add(o); todo.push(o); } } }
    const all = group.flatMap((q) => at.get(q)); out[group.length <= FEW_BLOCKS && all.every((b) => b[2] < LOW_BLOCK_M) ? 1 : 0].push(...all);
  }
  return out;
}

const CM = 0.01;

export const ROOF_KIND = { NORMAL: 0, METAL: 1, RUIN: 2, ROCK: 3 };
export const WIN_MODE = { NORMAL: 0, METAL: 1, GLASS: 2, RUIN: 3, NONE: 4, STADIUM: 5, ROCK: 6, CHURCH: 7, SHOP: 8 };
const RIDGED = new Set(['brick', 'stone', 'render', 'concrete']);          // walls of buildings whose sloping roofs are of slates or tiles
const CHURCHES = /^(church|cathedral|chapel|abbey|priory|minster|monastery)$/;

// Convert a preview PNG URL to its matching scene JSON URL, only for `previews/` paths when enabled.
export function sceneUrlFor(previewUrl, enabled) {
  if (!enabled || typeof previewUrl !== 'string') return null;
  if (!previewUrl.includes('previews/')) return null;
  if (!/\.png($|\?)/i.test(previewUrl)) return null;
  return previewUrl.replace('previews/', 'scene/').replace(/\.png(?=$|\?)/i, '.json');
}

// Convert sRGB [0..1] to linear [0..1] (Three.js r152+ interprets vertex color attributes as linear).
// previews/500-262.png -> ground/500-262.webp: the ground painted from the laser's brightness (spotfinder/groundtex.py)
// version: the scene's `ground`, counted up when a picture is painted again, as browsers keep them for a week
export function groundUrlFor(previewUrl, version = 1) {
  const url = previewUrl.replace(/previews\/([^/?]+)\.png(?=$|\?)/, 'ground/$1.webp');
  return version > 1 ? `${url}${url.includes('?') ? '&' : '?'}g=${version}` : url;
}

export function srgbToLinear(c) {
  const x = Math.max(0, Math.min(1, c));
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

export function hexToSrgb(hex) {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

export function srgbTripletToLinear(rgb) {
  return [srgbToLinear(rgb[0]), srgbToLinear(rgb[1]), srgbToLinear(rgb[2])];
}

// Deterministic [0, 1) hash from two numbers.
export function hash2(a, b) {
  let h = (Math.imul(Math.round(a * 10) | 0, 374761393) + Math.imul(Math.round(b * 10) | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Exact match to buildTerrain() UVs in preview3d.js:
// terrain vertex (i, j) sits at x = (j + 0.5) * res - half, z = (i + 0.5) * res - half
// with u = j / max(1, n - 1), v = 1 - i / max(1, n - 1).
export function worldToTerrainUv(x, z, n, res, half) {
  const denom = Math.max(1, n - 1);
  const u = ((x + half) / res - 0.5) / denom;
  const v = 1 - ((z + half) / res - 0.5) / denom;
  return [Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, v))];
}

// ---------- validation & decoding

export const BRIDGE_PARTS = ['deck', 'side', 'stone', 'steel', 'pier', 'canopy', 'seats', 'jetty', 'hull', 'cabin', 'green', 'blue', 'white', 'red', 'rust', 'ashlar', 'granite', 'shell', 'quay', 'timber', 'platform', 'edge', 'cover'];      // canopy, seats: stadiums (stands.py); the last three: afloat.py

function isFin(x) {
  return typeof x === 'number' && Number.isFinite(x);
}

function checkNumArray(arr, multiple, minLen = 0) {
  if (!Array.isArray(arr)) return false;
  if (arr.length < minLen || arr.length % multiple !== 0) return false;
  for (let i = 0; i < arr.length; i++) if (!isFin(arr[i])) return false;
  return true;
}

// What the laser found standing on a roof: stacks, dormers, plant (spotfinder/rooftops.py)
export const TOP = { CHIMNEY: 0, BOX: 1, DORMER: 2 };
function roofTops(o) {
  if (!Array.isArray(o)) return [];
  return o.filter((r) => Array.isArray(r) && r.length >= 8 && r.every(isFin) && r[4] > 0 && r[5] > 0 && r[7] > r[6])
    .map(([kind, x, z, deg, l, w, y0, y1, front, sill]) => ({ kind: kind === TOP.DORMER && front === undefined ? TOP.BOX : kind, x: x * CM, z: z * CM, yaw: deg * Math.PI / 180, l: l * CM, w: w * CM, y0: y0 * CM, y1: y1 * CM, front: (front || 0) * Math.PI / 180, sill: (sill || 0) * CM }));
}

export function parseScene(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'root is not an object' };
  }
  if (raw.v !== 1) {
    return { ok: false, error: `unsupported version v=${String(raw.v)}` };
  }
  if (!isFin(raw.size) || raw.size <= 0 || raw.size > 200000) {
    return { ok: false, error: `invalid size=${String(raw.size)}` };
  }
  if (raw.year != null && !isFin(raw.year)) console.warn('scene3d: ignored invalid year');

  const scene = {
    v: 1,
    sizeM: raw.size * CM,
    src: typeof raw.src === 'string' ? raw.src : 'none',
    year: isFin(raw.year) ? raw.year : null,
    hasBuildings: false,
    hasPower: false,
    hasBarriers: false,
    hasTrees: false,
    hasPoles: false,
    hasBridges: false,
    hasGround: Number.isInteger(raw.ground) && raw.ground > 0, groundVersion: raw.ground,   // a painted ground picture exists (groundUrlFor)
    b: [],
    power: { towers: [], cables: [] },
    bar: [],
    trees: [],
    poles: [],
    br: [],
  };

  const warn = (section, index, reason = 'invalid record') => {
    console.warn(`scene3d: ignored ${section}${index === undefined ? '' : `[${index}]`} (${reason})`);
  };
  const records = (value, section) => {
    if (Array.isArray(value)) return value;
    if (value !== undefined) warn(section);
    return [];
  };

  // Bridges: parts { k: deck | side | stone | steel | pier, v: x, y, z cm, f: corners }
  for (const [i, r] of records(raw.br, 'br').entries()) {
    const n = Array.isArray(r?.v) ? r.v.length / 3 : 0;
    if (!BRIDGE_PARTS.includes(r?.k) || !checkNumArray(r.v, 3, 9) || !checkNumArray(r.f, 3, 3) || r.f.some((q) => !Number.isInteger(q) || q < 0 || q >= n)) { warn('br', i); continue; }
    scene.br.push({ k: r.k, v: r.v.map((q) => q * CM), f: r.f });
  }
  if (raw.tn) { scene.tanks = tankParts(raw.tn, scene.sizeM / 2); scene.br.push(...scene.tanks); scene.round = tankWalls(raw.tn); scene.byTank = besideTanks(raw.tn); }          // tanks, silos, cooling towers
  scene.hasBridges = scene.br.length > 0;

  // Buildings
  if (Array.isArray(raw.b)) {
    buildings: for (let bi = 0; bi < raw.b.length; bi++) {
      const rb = raw.b[bi];
      if (!rb || !isFin(rb.base) || !isFin(rb.eave) || !isFin(rb.ridge)) {
        warn('b', bi, 'invalid base/eave/ridge');
        continue;
      }
      if (rb.err !== undefined && rb.err !== null && !isFin(rb.err)) {
        warn('b', bi, 'invalid err');
        continue;
      }
      if (!checkNumArray(rb.v, 3) || !Array.isArray(rb.f) || rb.f.length % 3 || !Array.isArray(rb.w)) {
        warn('b', bi, 'invalid geometry arrays');
        continue;
      }
      const vCount = rb.v.length / 3;
      for (let fi = 0; fi < rb.f.length; fi++) {
        const idx = rb.f[fi];
        if (!Number.isInteger(idx) || idx < 0 || idx >= vCount) {
          warn('b', bi, 'face index out of range');
          continue buildings;
        }
      }
      const rings = [];
      for (let ri = 0; ri < rb.w.length; ri++) {
        const ring = rb.w[ri];
        if (!checkNumArray(ring, 3) || (ring.length > 0 && ring.length < 9)) {
          warn('b', bi, 'invalid wall ring');
          continue buildings;
        }
        if (ring.length >= 9) {
          const out = new Float32Array(ring.length);
          for (let q = 0; q < ring.length; q++) out[q] = ring[q] * CM;
          rings.push(out);
        }
      }
      const verts = new Float32Array(rb.v.length);
      for (let q = 0; q < rb.v.length; q++) verts[q] = rb.v[q] * CM;
      const faces = new Uint32Array(rb.f.length);
      for (let q = 0; q < rb.f.length; q++) faces[q] = rb.f[q];
      const eased = calmRoof({ v: verts, f: faces, w: rings, k: typeof rb.k === 'string' ? rb.k : '', base: rb.base * CM });
      scene.b.push({
        id: bi,
        t: typeof rb.t === 'string' ? rb.t : 'flat',
        k: typeof rb.k === 'string' ? rb.k : '',
        m: typeof rb.m === 'string' ? rb.m : 'brick',
        base: rb.base * CM,
        eave: rb.eave * CM,
        ridge: rb.ridge * CM,
        err: rb.err != null ? rb.err * CM : null,
        est: Boolean(rb.est),
        eased,
        v: verts,
        f: faces,
        w: rings,
        tops: rb.k === 'stadium' ? [] : roofTops(rb.o),          // floodlights and vents there, never chimneys
        ...(checkNumArray(rb.s, 3, 3) ? { seed: rb.s.map((q) => q * CM), piece: rb.x === 1 || rb.x === 2, walled: rb.x === 2 } : {}),      // a piece of a building cut at a square's border: what the whole is coloured by
      });
    }
    scene.hasBuildings = raw.b.length === 0 || scene.b.length > 0;
  } else if (raw.b !== undefined) warn('b');

  // Power
  if (raw.power && typeof raw.power === 'object' && !Array.isArray(raw.power)) {
    const rt = records(raw.power.towers, 'power.towers');
    const rc = records(raw.power.cables, 'power.cables');
    for (let i = 0; i < rt.length; i++) {
      const t = rt[i];
      if (!t || !isFin(t.x) || !isFin(t.z) || !isFin(t.y) || !isFin(t.h) || !isFin(t.a) || t.h <= 0) {
        warn('power.towers', i);
        continue;
      }
      scene.power.towers.push({
        k: t.k === 'pole' ? 'pole' : 'tower',
        x: t.x * CM,
        z: t.z * CM,
        y: t.y * CM,
        h: t.h * CM,
        a: t.a,
        ...(Array.isArray(t.arms) && t.arms.length && t.arms.every((r) =>
          checkNumArray(r, 2, 2) && r.length === 2 && r[0] > 0 && r[0] <= t.h && r[1] >= 0)
          ? { arms: t.arms.map(([h, w]) => [h * CM, w * CM]) } : {}),
      });
    }
    for (let i = 0; i < rc.length; i++) {
      const c = rc[i];
      if (!c || typeof c !== 'object' || !checkNumArray(c.p, 3, 6)) {
        warn('power.cables', i);
        continue;
      }
      const p = new Float32Array(c.p.length);
      for (let q = 0; q < c.p.length; q++) p[q] = c.p[q] * CM;
      scene.power.cables.push({
        k: c.k === 'minor_line' ? 'minor_line' : 'line',
        p,
        est: Boolean(c.est),
      });
    }
    scene.hasPower = scene.power.towers.length > 0 || scene.power.cables.length > 0;
  } else if (raw.power !== undefined) warn('power');

  // Barriers
  if (Array.isArray(raw.bar)) {
    scene.hasBarriers = true;
    for (let i = 0; i < raw.bar.length; i++) {
      const br = raw.bar[i];
      if (!br || typeof br !== 'object' || !isFin(br.h) || br.h <= 0 || !checkNumArray(br.p, 2, 4)) {
        warn('bar', i);
        continue;
      }
      const p = new Float32Array(br.p.length);
      for (let q = 0; q < br.p.length; q++) p[q] = br.p[q] * CM;
      const k = br.k === 'fence' || br.k === 'hedge' || br.k === 'crash' ? br.k : 'wall';
      scene.bar.push({ k, h: br.h * CM, p });
    }
  } else if (raw.bar !== undefined) warn('bar');
  scene.garden = gardens(raw.gd);

  // Trees retain the original tuple index so tk still matches after a skipped tree.
  if (Array.isArray(raw.trees)) {
    for (let i = 0; i < raw.trees.length; i += 5) {
      const record = raw.trees.slice(i, i + 5);
      if (!checkNumArray(record, 5, 5) || record[2] <= 0 || record[3] <= 0 || record[4] < 0) {
        warn('trees', i / 5);
        continue;
      }
      const [x, z, h, r, c] = record.map((v) => v * CM);
      scene.trees.push({
        x, z, h, r,
        kind: Array.isArray(raw.tk) && raw.tk[i / 5] === 1 ? 1 : 0,
        c: Math.min(c, Math.max(0, h - 0.3)),
      });
    }
    const some = scene.trees.length > 0;
    scene.trees = offPylons(outdoors(scene.trees, scene.b), scene.power.towers);
    lowerCrowns(scene.trees, (raw.size * CM) / 2 || undefined);
    scene.hasTrees = raw.trees.length === 0 || some;          // none left is an answer too
  } else if (raw.trees !== undefined) warn('trees');

  // Solid lumps; the small low ones apart, in scene.low
  if (Array.isArray(raw.blk)) {
    const all = [];
    for (let i = 0; i < raw.blk.length; i += 3) {
      const record = raw.blk.slice(i, i + 3);
      if (!checkNumArray(record, 3, 3) || record[2] <= 0) {
        warn('blk', i / 3);
        continue;
      }
      all.push(record.map((v) => v * CM));
    }
    const [lumps, low] = lowBlocks(all);
    if (low.length) scene.low = Float32Array.from(low.flat());
    if (raw.blk.length === 0 || all.length) scene.blk = Float32Array.from(lumps.flat());
  } else if (raw.blk !== undefined) warn('blk');

  // The map's whole water, also under decks and crowns (previewcls.js fillWater)
  if (checkNumArray(raw.water, 3, 3) && raw.water.every((v) => Number.isInteger(v) && v >= 0)) scene.water = raw.water;

  // Where the sea stands in it, and what the preview has as water but is beach at that level (spotfinder/tide.py)
  const whole = (a) => a.every((v) => Number.isInteger(v) && v >= 0);
  if (Array.isArray(raw.tide) && raw.tide.every((r) => Array.isArray(r) && Number.isFinite(r[0]) && checkNumArray(r.slice(1), 3, 3) && whole(r.slice(1)))) scene.tide = raw.tide.map(([v, ...r]) => [v / 100, ...r]);
  if (checkNumArray(raw.dry, 3, 3) && whole(raw.dry)) scene.dry = raw.dry;

  // Poles
  if (Array.isArray(raw.poles)) {
    scene.hasPoles = true;
    for (let i = 0; i < raw.poles.length; i++) {
      const pl = raw.poles[i];
      if (!pl || typeof pl !== 'object' || !isFin(pl.x) || !isFin(pl.z) || !isFin(pl.h) || pl.h <= 0) {
        warn('poles', i);
        continue;
      }
      scene.poles.push({
        k: typeof pl.k === 'string' ? pl.k : 'lamp',
        x: pl.x * CM,
        z: pl.z * CM,
        h: pl.h * CM,
      });
    }
  } else if (raw.poles !== undefined) warn('poles');

  return { ok: true, scene };
}

// ---------- colours (sRGB -> linear)

function shiftSrgb(rgb, dl, dr = 0, db = 0) {
  return [
    Math.max(0, Math.min(1, rgb[0] + dl + dr)),
    Math.max(0, Math.min(1, rgb[1] + dl)),
    Math.max(0, Math.min(1, rgb[2] + dl + db)),
  ];
}

function lerpRgb(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

const EST_PALE = hexToSrgb(0xe2dfd8);

const SLATE_TONES = [0x4a525e, 0x565e6b, 0x454c57, 0x5e6570, 0x4d545c].map(hexToSrgb);
const TILE_TONES = [0x8b503b, 0x995a42, 0x7d4939, 0x8f5944, 0x72463a].map(hexToSrgb);
const FLAT_TONES = [0x6e7378, 0x797d82, 0x676b70, 0x808488].map(hexToSrgb);
const METAL_ROOF_TONES = [0xa8b1b8, 0xb5bec5, 0x9ea8b0, 0xbbc3c9].map(hexToSrgb);
const RUIN_ROOF_TONES = [0x767164, 0x827b6d, 0x6b675c].map(hexToSrgb);

const ROCK_TONE = hexToSrgb(0x9a8f7e);
const WALL_PALETTE = {
  brick: [0x9e624b, 0xaa6c52, 0x8f5844, 0xb0755b].map(hexToSrgb),
  stone: [0xb9ac95, 0xc4b79f, 0xab9e87, 0xbfb39d].map(hexToSrgb),
  render: [0xddd6c9, 0xe6e0d4, 0xd4ccbe, 0xe2dbd0].map(hexToSrgb),
  // 'concrete' is what a block gets when nobody has said what it's made of: a British mix
  concrete: [0xadaaa2, 0x8e6450, 0xb39f7e, 0x9f9d96, 0x9b5f49, 0xc9c1b2, 0x7d5748, 0xbda988].map(hexToSrgb),
  metal: [0xb2bac1, 0xc0c8ce, 0xa5aeb6, 0xd2d1c8, 0x8c99a4, 0xb9bfc1, 0x64788a, 0x6f7f72, 0x5d646b, 0xc6cbcd].map(hexToSrgb),
  // the frames and panels between the glass (the panes are drawn in scenemesh.js): silver, dark grey, white, slate, bronze, stone
  glass: [0x8d969b, 0x3f464b, 0xcfd2d1, 0x5f6a72, 0x6b5c50, 0xaba89f, 0x7b848a].map(hexToSrgb),
  ruin: [0x9f9583, 0x93634f, 0xaba08c, 0x968d80, 0x875a49].map(hexToSrgb),
};

// Brick as it comes in the North East: mostly red, whole streets of dark or brown, buff on newer estates
const BRICKS = [
  [0x9e624b, 0xaa6c52, 0x96593f, 0xa8715a], [0x9e624b, 0x8f5844, 0xa5674c, 0xb0755b],
  [0x7e4d40, 0x874f40, 0x744539, 0x8b5a4a], [0x80604e, 0x8d6a55, 0x765746, 0x937360], [0xb3936f, 0xa98a68, 0xbd9f7c, 0xa48463],
].map((l) => l.map(hexToSrgb));

/** A building the laser cut into several roofs is one building: for each part, [x, z, tallest wall] with
 * the middle of the first part it hangs together with. */
export function buildingAnchors(buildings) {
  const out = [], boxes = []; let box = null, last = null, at = null;
  for (const b of buildings) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (let q = 0; q + 2 < b.v.length; q += 3) { x0 = Math.min(x0, b.v[q]); x1 = Math.max(x1, b.v[q]); z0 = Math.min(z0, b.v[q + 2]); z1 = Math.max(z1, b.v[q + 2]); }
    [x0, z0, x1, z1] = [x0, z0, x1, z1].map((v) => Math.round(v * 100));          // whole centimetres, as in borders.py: the two must agree
    boxes.push([x0, z0, x1, z1]);
    if (b.seed) { box = null; out.push(b.seed); continue; }
    const same = box && b.m === last.m && b.k === last.k && x0 < box[2] + TOUCH_CM && x1 > box[0] - TOUCH_CM && z0 < box[3] + TOUCH_CM && z1 > box[1] - TOUCH_CM;
    if (same) box = [Math.min(x0, box[0]), Math.min(z0, box[1]), Math.max(x1, box[2]), Math.max(z1, box[3])];
    else { box = [x0, z0, x1, z1]; at = [...buildingCentroid(b), 0]; }
    at[2] = Math.max(at[2], b.eave - b.base);
    last = b; out.push(at);
  }
  return towers(buildings, boxes, out);
}

const TOWER_CM = 2000, CORNER_CM2 = 600000, TOUCH_CM = 30;

/** A big building comes in dozens of parts, and not one after the other: tall ones that touch are one, with the turrets and corners on them. Named after its largest part. */
function towers(buildings, boxes, out) {
  const tall = [], area = (k) => (boxes[k][2] - boxes[k][0]) * (boxes[k][3] - boxes[k][1]), near = (p, q, m) => boxes[p][0] < boxes[q][2] + m && boxes[p][2] > boxes[q][0] - m && boxes[p][1] < boxes[q][3] + m && boxes[p][3] > boxes[q][1] - m;
  const like = (p, q) => buildings[p].m === buildings[q].m && buildings[p].k === buildings[q].k;
  buildings.forEach((b, k) => { if (Math.round((b.eave - b.base) * 100) > TOWER_CM) tall.push(k); });
  if (tall.length < 2) return out;
  const top = new Map(tall.map((k) => [k, k])), root = (k) => { while (top.get(k) !== k) k = top.get(k); return k; };
  for (let i = 0; i < tall.length; i++) for (let j = 0; j < i; j++) {
    const p = tall[i], q = tall[j];
    if (!like(p, q) || !near(p, q, TOUCH_CM)) continue;
    const a = root(p), b = root(q);
    if (a !== b) area(a) > area(b) || (area(a) === area(b) && a < b) ? top.set(b, a) : top.set(a, b);
  }
  const groups = new Map();
  for (const k of tall) { const r = root(k); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(k); }
  const at = new Map(), parts = [];
  for (const [r, ks] of groups) {
    if (ks.length < 2) continue;
    const cut = ks.find((k) => buildings[k].seed);          // the rest is in the next square, which goes by the same name
    const a = cut !== undefined ? buildings[cut].seed : [...buildingCentroid(buildings[r]), Math.max(...ks.map((k) => buildings[k].eave - buildings[k].base))];
    for (const k of ks) { at.set(k, a); if (!buildings[k].seed) parts.push([k, a]); }
  }
  buildings.forEach((b, k) => {
    if (b.seed || top.has(k) || area(k) > CORNER_CM2) return;
    const on = tall.find((q) => at.has(q) && like(q, k) && near(q, k, TOUCH_CM));
    if (on !== undefined) parts.push([k, at.get(on)]);
  });
  for (const [k, a] of parts) out[k] = a;
  return out;
}

export function buildingCentroid(b) {
  if (b.w.length && b.w[0].length >= 9) {
    const r = b.w[0];
    let sx = 0, sz = 0;
    const m = r.length / 3;
    for (let i = 0; i < r.length; i += 3) { sx += r[i]; sz += r[i + 1]; }
    return [sx / m, sz / m];
  }
  if (b.v.length >= 3) {
    let sx = 0, sz = 0;
    const m = b.v.length / 3;
    for (let i = 0; i < b.v.length; i += 3) { sx += b.v[i]; sz += b.v[i + 2]; }
    return [sx / m, sz / m];
  }
  return [0, 0];
}

export function roofColorSrgb(b, h0, h1) {
  let c;
  if (b.k === 'rock') return ROCK_TONE;          // cliffs and stacks the maps know nothing of (spotfinder/cliffs.py)
  if (b.m === 'ruin') {
    c = RUIN_ROOF_TONES[Math.floor(h0 * RUIN_ROOF_TONES.length)];
  } else if (b.m === 'metal') {
    c = METAL_ROOF_TONES[Math.floor(h0 * METAL_ROOF_TONES.length)];
  } else if (b.t === 'flat') {
    c = FLAT_TONES[Math.floor(h0 * FLAT_TONES.length)];
  } else if (b.m === 'glass') {
    c = hexToSrgb(0x7c97aa);
  } else if (b.m === 'concrete') {
    c = hexToSrgb(0x8a8780);
  } else {
    // Stable UK mix: stone prefers slate, brick/render splits slate & clay tiles
    const tileProb = b.m === 'stone' ? 0.15 : 0.45;
    const list = h1 < tileProb ? TILE_TONES : SLATE_TONES;
    c = list[Math.floor(h0 * list.length)];
  }
  c = shiftSrgb(c, (h1 - 0.5) * 0.05);
  if (b.est) c = lerpRgb(c, EST_PALE, 0.24);
  return c;
}

/** Garages, garden sheds and huts: what is low and small and nobody calls a house. An extension (named after its house) isn't one. */
export function isShed(b, wall) {
  const k = b.k || '', cm = Math.round(wall * 100);
  if (cm < 160 || cm > 360 || !['brick', 'render', 'concrete'].includes(b.m)) return false;
  if (/garage|carport|^shed$|^hut$|allotment|outbuilding/.test(k)) return true;
  if (k || b.seed) return false;          // named: an extension, or cut at a square's border, where both pieces must agree
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < b.v.length; i += 3) { x0 = Math.min(x0, b.v[i]); x1 = Math.max(x1, b.v[i]); z0 = Math.min(z0, b.v[i + 2]); z1 = Math.max(z1, b.v[i + 2]); }
  return (x1 - x0) * (z1 - z0) < 110;          // the box round it, up to twice its floor when it stands askew
}

/** h0, h1: 0..1, the building's own; street: 0..1, shared by the houses round it; tall: its tallest wall */
export function wallColorSrgb(b, h0, h1, street = 0, tall = 99) {
  if (b.k === 'stadium') return hexToSrgb(0xd3d7da);          // one ground, one colour, however many pieces it's in
  if (b.k === 'rock') return ROCK_TONE;
  if (b.k === 'pier') return shiftSrgb(hexToSrgb(0x9c978c), (h1 - 0.5) * 0.04);
  if (b.k === 'ship') return hexToSrgb([0x23384f, 0x6d2f2a, 0x4a5157, 0x2e4a45][Math.floor(street * 4) % 4]);
  let list = WALL_PALETTE[b.m] || WALL_PALETTE.brick;
  if (list === WALL_PALETTE.brick) {
    list = BRICKS[Math.min(4, Math.floor(street * 5))];
    if (h1 > 0.88 && tall < 8) list = WALL_PALETTE.render;        // one house in eight is rendered or painted
  }
  let c = list[Math.floor(h0 * list.length)];
  c = shiftSrgb(c, (h1 - 0.5) * 0.05);
  if (b.est) c = lerpRgb(c, EST_PALE, 0.24);
  return c;
}

// ---------- footprint mask (drop grid class 5 and clutter/bushes within 2 m of buildings or barriers)

function pointSegDistSq2D(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const l2 = dx * dx + dz * dz;
  if (l2 <= 1e-10) return (px - ax) ** 2 + (pz - az) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  const qx = ax + t * dx, qz = az + t * dz;
  return (px - qx) ** 2 + (pz - qz) ** 2;
}

// Even-odd point-in-polygon across outer ring + courtyard holes (ring layout: [x, z, y, ...]).
export function pointInWallRings(px, pz, rings) {
  let inside = false;
  for (let ri = 0; ri < rings.length; ri++) {
    const r = rings[ri];
    const m = r.length / 3;
    for (let i = 0, j = m - 1; i < m; j = i++) {
      const xi = r[i * 3], zi = r[i * 3 + 1];
      const xj = r[j * 3], zj = r[j * 3 + 1];
      if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

const INDOORS_M = 0.5, OVER_ROOF_M = 2;
/** A trunk inside a house: the laser took its roof for leaves. One that stands well over the roof is a real tree next to it, measured a little off; trees do grow in ruins */
export function outdoors(trees, buildings) {
  const solid = [];
  for (const b of buildings || []) {
    if (!b.w?.length || b.m === 'ruin' || b.k === 'rock') continue;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    const r = b.w[0];
    for (let i = 0; i < r.length; i += 3) { x0 = Math.min(x0, r[i]); x1 = Math.max(x1, r[i]); z0 = Math.min(z0, r[i + 1]); z1 = Math.max(z1, r[i + 1]); }
    solid.push({ b, x0, x1, z0, z1 });
  }
  const atWall = (t, b) => b.w.some((r) => { for (let i = 0, m = r.length; i < m; i += 3) { const j = (i + 3) % m; if (pointSegDistSq2D(t.x, t.z, r[i], r[i + 1], r[j], r[j + 1]) < INDOORS_M ** 2) return true; } return false; });
  return trees.filter((t) => !solid.some(({ b, x0, x1, z0, z1 }) => t.x > x0 && t.x < x1 && t.z > z0 && t.z < z1 && b.base + t.h < b.ridge + OVER_ROOF_M && pointInWallRings(t.x, t.z, b.w) && !atWall(t, b)));
}

const WOOD_M = 8, WOOD_N = 3;
/** half: the scene's own; next to its edge the wood may go on out of sight. The laser flew in winter and often caught only the top of a crown: a tuft on a bare pole. A tree on its own has
 *  leaves much further down than that; one among others of its height is bare for longer. Changes c, never upwards. */
export function lowerCrowns(trees, half = Infinity) {
  const at = new Map(), key = (i, j) => i * 4099 + j, cell = (v) => Math.floor(v / WOOD_M);
  trees.forEach((t) => { const k = key(cell(t.x), cell(t.z)); if (at.has(k)) at.get(k).push(t); else at.set(k, [t]); });
  for (const t of trees) {
    const lone = Math.max(Math.min(5, t.h * 0.5), t.h * 0.38);
    if (t.c <= lone) continue;
    let n = 0;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const o of at.get(key(cell(t.x) + i, cell(t.z) + j)) || []) {
      if (o !== t && o.h > t.h * 0.6 && Math.hypot(o.x - t.x, o.z - t.z) < WOOD_M) n++;
    }
    t.c = Math.min(t.c, n >= (Math.max(Math.abs(t.x), Math.abs(t.z)) > half - WOOD_M ? 1 : WOOD_N) ? t.h * 0.6 : lone);
  }
  return trees;
}

const LINE_ROOM_M = 6;
/** A small tree in the middle of brush is part of a hedge or a thicket: leaves from the ground up, no bare stem (the laser only saw its top). Street trees, with
 *  nothing round their foot, keep theirs. brush(x, z): is there low growth in that 2 m cell. lines: the spot's own, a tree one of them may go under keeps its stem. Changes c, never upwards. */
export function rooted(trees, brush, bars = [], lines = []) {
  const ways = (lines || []).map((l) => (l?.moves || []).flatMap((m) => [[m[3], m[4]], ...(Array.isArray(m[5]) ? [[m[5][2], m[5][3]]] : [])]).filter((q) => q.every(Number.isFinite)));
  const flown = (t) => ways.some((w) => w.some((a, i) => { const b = w[i + 1] || a; return pointSegDistSq2D(t.x, t.z, a[0], -a[1], b[0], -b[1]) < (t.r + LINE_ROOM_M) ** 2; }));
  const hedges = bars.filter((b) => b.k === 'hedge'), inHedge = (t) => hedges.some(({ p }) => { for (let q = 0; q + 3 < p.length; q += 2) if (pointSegDistSq2D(t.x, t.z, p[q], p[q + 1], p[q + 2], p[q + 3]) < 2.6) return true; return false; });
  for (const t of trees) {
    const low = t.h * Math.min(0.42, Math.max(0.05, (t.h - 2) * 0.06)); if (t.h > 9 || t.c <= low) continue;
    let n = 0; for (let i = -1; i <= 1 && n < 2; i++) for (let j = -1; j <= 1 && n < 2; j++) if (brush(t.x + i * 2, t.z + j * 2)) n++;
    if ((n > (t.h < 6 ? 0 : 1) || inHedge(t)) && !flown(t)) t.c = low;
  }
  return trees;
}

export function sceneTreeDimensions(tree) {
  const h = Math.max(1.2, tree.h);
  return { h, r: Math.max(0.6, Math.min(18, tree.r)), c: Math.max(0, Math.min(h - 0.5, tree.c)) };
}

export const WALL_ECHO_M = 4;   // tall grid cells this close to a drawn wall are the same wall, out of register

export function buildFootprintMask(scene, n, res, half, marginM = 2.0) {
  const mask = new Uint8Array(n * n);
  const m2 = marginM * marginM;

  const markSeg = (ax, az, bx, bz) => {
    const minX = Math.min(ax, bx) - marginM, maxX = Math.max(ax, bx) + marginM;
    const minZ = Math.min(az, bz) - marginM, maxZ = Math.max(az, bz) + marginM;
    const j0 = Math.max(0, Math.floor((minX + half) / res));
    const j1 = Math.min(n - 1, Math.floor((maxX + half) / res));
    const i0 = Math.max(0, Math.floor((minZ + half) / res));
    const i1 = Math.min(n - 1, Math.floor((maxZ + half) / res));
    for (let i = i0; i <= i1; i++) {
      const cz = (i + 0.5) * res - half;
      for (let j = j0; j <= j1; j++) {
        const k = i * n + j;
        if (mask[k]) continue;
        const cx = (j + 0.5) * res - half;
        if (pointSegDistSq2D(cx, cz, ax, az, bx, bz) <= m2) mask[k] = 1;
      }
    }
  };

  if (scene?.b?.length) {
    for (const b of scene.b) {
      if (b.w.length) {
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
        for (const r of b.w) {
          const m = r.length / 3;
          for (let q = 0; q < m; q++) {
            const x0 = r[q * 3], z0 = r[q * 3 + 1];
            const nq = (q + 1) % m;
            const x1 = r[nq * 3], z1 = r[nq * 3 + 1];
            if (x0 < minX) minX = x0;
            if (x0 > maxX) maxX = x0;
            if (z0 < minZ) minZ = z0;
            if (z0 > maxZ) maxZ = z0;
            markSeg(x0, z0, x1, z1);
          }
        }
        const j0 = Math.max(0, Math.floor((minX + half) / res));
        const j1 = Math.min(n - 1, Math.floor((maxX + half) / res));
        const i0 = Math.max(0, Math.floor((minZ + half) / res));
        const i1 = Math.min(n - 1, Math.floor((maxZ + half) / res));
        for (let i = i0; i <= i1; i++) {
          const cz = (i + 0.5) * res - half;
          for (let j = j0; j <= j1; j++) {
            const k = i * n + j;
            if (mask[k]) continue;
            const cx = (j + 0.5) * res - half;
            if (pointInWallRings(cx, cz, b.w)) mask[k] = 1;
          }
        }
      } else if (b.v.length >= 9 && b.f.length >= 3) {
        for (let fi = 0; fi < b.f.length; fi += 3) {
          const i0 = b.f[fi] * 3, i1 = b.f[fi + 1] * 3, i2 = b.f[fi + 2] * 3;
          markSeg(b.v[i0], b.v[i0 + 2], b.v[i1], b.v[i1 + 2]);
          markSeg(b.v[i1], b.v[i1 + 2], b.v[i2], b.v[i2 + 2]);
          markSeg(b.v[i2], b.v[i2 + 2], b.v[i0], b.v[i0 + 2]);
        }
      }
    }
  }

  if (scene?.bar?.length) {
    for (const br of scene.bar) {
      const p = br.p;
      for (let q = 0; q + 3 < p.length; q += 2) {
        markSeg(p[q], p[q + 1], p[q + 2], p[q + 3]);
      }
    }
  }
  return mask;
}

// ---------- roof geometry arrays (merged, non-indexed for crisp roof facets)

/** Is at least FLAT_SHARE of this roof, seen from above, as good as level? */
const FLAT_SHARE = 0.6;
export function mostlyFlat({ v, f }) {
  let all = 0, flat = 0;
  for (let i = 0; i < f.length; i += 3) {
    const a = f[i] * 3, b = f[i + 1] * 3, c = f[i + 2] * 3, ax = v[b] - v[a], ay = v[b + 1] - v[a + 1], az = v[b + 2] - v[a + 2], bx = v[c] - v[a], by = v[c + 1] - v[a + 1], bz = v[c + 2] - v[a + 2];
    const x = ay * bz - az * by, y = Math.abs(az * bx - ax * bz), z = ax * by - ay * bx;
    all += y;
    if (Math.hypot(x, z) < 0.12 * Math.hypot(x, y, z)) flat += y;
  }
  return all > 0 && flat >= FLAT_SHARE * all;
}

export function buildRoofArrays(buildings, { n, res, half }) {
  let totalTris = 0;
  for (const b of buildings) totalTris += b.f.length / 3;
  const maxVerts = totalTris * 3;

  const pos = new Float32Array(maxVerts * 3);
  const norm = new Float32Array(maxVerts * 3);
  const col = new Float32Array(maxVerts * 3);
  const uv = new Float32Array(maxVerts * 2);
  const bldId = new Float32Array(maxVerts);
  const roofKind = new Float32Array(maxVerts);
  const ribCoord = new Float32Array(maxVerts);
  const bBoxes = new Array(buildings.length);
  const triRanges = new Int32Array(buildings.length * 2);

  let vc = 0;
  const anchors = buildingAnchors(buildings);
  for (let bi = 0; bi < buildings.length; bi++) {
    const b = buildings[bi];
    const [cx, cz] = anchors[bi];
    const h0 = hash2(cx, cz);
    const h1 = hash2(cz + 17.3, cx - 9.1);
    const lin = srgbTripletToLinear(roofColorSrgb(b, h0, h1));
    const kind = b.k === 'rock' ? ROOF_KIND.ROCK : b.m === 'metal' ? ROOF_KIND.METAL : b.m === 'ruin' ? ROOF_KIND.RUIN : ROOF_KIND.NORMAL;

    // Pick a stable horizontal axis perpendicular to roof slope (or longest edge) for metal ribs
    let ribDx = 1, ribDz = 0;
    if (b.w.length && b.w[0].length >= 6) {
      const r = b.w[0];
      const m = r.length / 3;
      let bestL = 0;
      for (let q = 0; q < m; q++) {
        const nq = (q + 1) % m;
        const dx = r[nq * 3] - r[q * 3], dz = r[nq * 3 + 1] - r[q * 3 + 1];
        const l = Math.hypot(dx, dz), cut = (e) => Math.abs(Math.abs(e) - half) < 0.03;
        if (l > bestL && !(cut(r[q * 3]) && Math.abs(dx) < 0.03) && !(cut(r[q * 3 + 1]) && Math.abs(dz) < 0.03)) { bestL = l; ribDx = dx / l; ribDz = dz / l; }          // not where a square ends
      }
    }
    // Which way the building lies travels in the kind's decimals (0 to 0.2 for half a turn): roofNear() lays its sheets by it. 0.2 more: a
    // roof that is flat but for a few tilted bits, which are no tiled gables then. In 250 whole steps, so that rounding on the card can't tip it
    // over. (The two halves of a building cut by a square's border may choose differently.)
    const lie = (Math.round(((Math.atan2(ribDz, ribDx) / Math.PI) % 1 + 1) % 1 * 250) % 250) / 1250 + (kind === ROOF_KIND.NORMAL && mostlyFlat(b) ? 0.2 : 0);

    const startTri = vc / 3;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    const v = b.v, f = b.f;
    for (let fi = 0; fi < f.length; fi += 3) {
      const ia = f[fi] * 3, ib = f[fi + 1] * 3, ic = f[fi + 2] * 3;
      const ax = v[ia], ay = v[ia + 1], az = v[ia + 2];
      const bx = v[ib], by = v[ib + 1], bz = v[ib + 2];
      const cxp = v[ic], cyp = v[ic + 1], czp = v[ic + 2];

      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cxp - ax, e2y = cyp - ay, e2z = czp - az;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-7) continue;
      nx /= nl; ny /= nl; nz /= nl;

      const pts = [[ax, ay, az], [bx, by, bz], [cxp, cyp, czp]];
      for (let p = 0; p < 3; p++) {
        const [px, py, pz] = pts[p];
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (pz < minZ) minZ = pz;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
        if (pz > maxZ) maxZ = pz;

        pos[vc * 3] = px; pos[vc * 3 + 1] = py; pos[vc * 3 + 2] = pz;
        norm[vc * 3] = nx; norm[vc * 3 + 1] = ny; norm[vc * 3 + 2] = nz;
        col[vc * 3] = lin[0]; col[vc * 3 + 1] = lin[1]; col[vc * 3 + 2] = lin[2];
        const [uu, vv] = worldToTerrainUv(px, pz, n, res, half);
        uv[vc * 2] = uu; uv[vc * 2 + 1] = vv;
        bldId[vc] = bi;
        roofKind[vc] = kind + lie;
        ribCoord[vc] = px * ribDx + pz * ribDz;
        vc++;
      }
    }
    triRanges[bi * 2] = startTri;
    triRanges[bi * 2 + 1] = vc / 3;
    bBoxes[bi] = minX <= maxX ? [minX, minY, minZ, maxX, maxY, maxZ] : null;
  }

  return {
    vertexCount: vc,
    position: pos.subarray(0, vc * 3),
    normal: norm.subarray(0, vc * 3),
    color: col.subarray(0, vc * 3),
    uv: uv.subarray(0, vc * 2),
    aBldId: bldId.subarray(0, vc),
    aRoofKind: roofKind.subarray(0, vc),
    aRibCoord: ribCoord.subarray(0, vc),
    bBoxes,
    triRanges,
  };
}

// ---------- wall geometry arrays (merged, colinear facade spans, drop below slope, flat parapet)

// Safe miter-inset of a wall ring (x, z, y tuples) for flat-roof parapets.
// Outward normal of edge (dx, dz) is (-dz, dx)/L, so inward normal is (dz, -dx)/L.
// Returns inset [x, z, ...] or null if ring is too small or inset would flip any edge.
function computeParapetInset(ring, widthM = 0.28) {
  const m = ring.length / 3;
  if (m < 3) return null;
  const ex = new Float64Array(m), ez = new Float64Array(m), elen = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    const dx = ring[j * 3] - ring[i * 3];
    const dz = ring[j * 3 + 1] - ring[i * 3 + 1];
    const l = Math.hypot(dx, dz);
    if (l < 0.75) return null;
    ex[i] = dx / l; ez[i] = dz / l; elen[i] = l;
  }
  const out = new Float64Array(m * 2);
  for (let i = 0; i < m; i++) {
    const prev = (i + m - 1) % m;
    // inward normals
    const n1x = ez[prev], n1z = -ex[prev];
    const n2x = ez[i], n2z = -ex[i];
    const bx = n1x + n2x, bz = n1z + n2z;
    const bl = Math.hypot(bx, bz);
    let ox, oz;
    if (bl < 1e-4) {
      ox = n2x * widthM; oz = n2z * widthM;
    } else {
      const ux = bx / bl, uz = bz / bl;
      const cosHalf = ux * n2x + uz * n2z;
      const scale = Math.min(1.6, widthM / Math.max(0.35, cosHalf));
      ox = ux * scale; oz = uz * scale;
    }
    out[i * 2] = ring[i * 3] + ox;
    out[i * 2 + 1] = ring[i * 3 + 1] + oz;
  }
  // Reject if any inset edge reversed or shrank below 0.2 m
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    const dx = out[j * 2] - out[i * 2];
    const dz = out[j * 2 + 1] - out[i * 2 + 1];
    if (dx * ex[i] + dz * ez[i] < 0.2) return null;
  }
  return out;
}

// Group consecutive colinear horizontal edges in a closed wall ring into continuous facade spans
// so a gable end split at its ridge point keeps its full wallWidth and continuous horizontal u.
/** How far above its `base` the ground stands along most of a building's walls (0 where it hardly matters). wall: how high they are */
export function footing(b, fronts, groundMinAt, wall) {
  const at = [];
  let all = 0;
  for (const edges of fronts) for (const e of edges) {
    const n = Math.max(1, Math.min(6, Math.round(e.len / 3)));
    for (let q = 0; q < n; q++) { const x = e.x0 + (e.x1 - e.x0) * (q + 0.5) / n, z = e.z0 + (e.z1 - e.z0) * (q + 0.5) / n; at.push([groundMinAt(x, z, x, z) - b.base, e.len / n]); }
    all += e.len;
  }
  at.sort((a, c) => a[0] - c[0]);
  let sum = 0, rise = 0;
  for (const [g, len] of at) if ((sum += len) >= all / 2) { rise = g; break; }
  rise = Math.min(rise, wall - 2.3);
  return rise > 0.2 ? rise : 0;
}

const DIP_M = 1.2;

/** The height that all but an eighth of a front's length reaches */
function mostReach(edges, total) {
  const cuts = edges.flatMap((e) => Array.from({ length: 8 }, (_, q) => [e.y0 + (e.y1 - e.y0) * (q + 0.5) / 8, e.len / 8])).sort((a, b) => a[0] - b[0]);
  let gone = 0;
  for (const [y, len] of cuts) if ((gone += len) > total / 8) return y;
  return cuts[cuts.length - 1][0];
}

/** bend: how straight on two edges must run to share one front (cosine) */
export function buildRingFacadeSpans(ring, bend = 0.995) {
  const m = ring.length / 3;
  const edges = [];
  for (let i = 0; i < m; i++) {
    const j = (i + 1) % m;
    const x0 = ring[i * 3], z0 = ring[i * 3 + 1], y0 = ring[i * 3 + 2];
    const x1 = ring[j * 3], z1 = ring[j * 3 + 1], y1 = ring[j * 3 + 2];
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.05) continue;
    edges.push({ i, j, x0, z0, y0, x1, z1, y1, dx: dx / len, dz: dz / len, len, u0: 0, spanWidth: len });
  }
  if (!edges.length) return edges;

  // Assign group IDs to consecutive edges with nearly identical horizontal direction
  const E = edges.length;
  // the short pieces of a rounded front are one front, though each turns a little
  const colinear = (a, b) => a.dx * b.dx + a.dz * b.dz > (Math.min(a.len, b.len) < 3.2 && Math.max(a.len, b.len) < 6 ? Math.min(bend, 0.93) : bend);

  // Find a non-colinear boundary to start from (so wrap-around at index 0 stays in one span)
  let start = 0;
  for (let k = 0; k < E; k++) {
    if (!colinear(edges[(k + E - 1) % E], edges[k])) { start = k; break; }
  }

  let k = 0;
  while (k < E) {
    let end = k + 1;
    while (end < E && colinear(edges[(start + end - 1) % E], edges[(start + end) % E])) end++;
    let total = 0, low = Infinity, high = -Infinity, at = 0;
    for (let q = k; q < end; q++) { const e = edges[(start + q) % E]; if (e.y0 > high) { high = e.y0; at = total; } total += e.len; if (e.y1 > high) { high = e.y1; at = total; } low = Math.min(low, e.y0, e.y1); }
    const gable = Math.abs(at / total - 0.5) < 0.16 ? high - low : 0;          // the end wall of a pitched roof: how far its point is above the gutter
    // one corner measured far too low says nothing about the wall: go by what seven eighths of it reach
    if (high - low > DIP_M) { const usual = mostReach(Array.from({ length: end - k }, (_, q) => edges[(start + k + q) % E]), total); if (usual - low > DIP_M) low = usual; }
    let acc = 0; const first = edges[(start + k) % E], last = edges[(start + end - 1) % E];
    for (let q = k; q < end; q++) {
      const e = edges[(start + q) % E];
      e.ends = [first.x0, first.z0, last.x1, last.z1];          // where the whole front begins and ends
      e.u0 = acc;
      e.spanWidth = total;
      e.low = low;          // the lowest its top gets, all along this front
      e.front = k;
      e.gable = gable;
      acc += e.len;
    }
    k = end;
  }
  return edges;
}

/** Does a front begin or end where the building is cut (b.rim: the square's border, walls drawn there or not)? Its pattern then counts from there, so that both halves agree. */
const atCut = (cut, x, z) => cut.x.some((c) => Math.abs(x - c) < 1e-4) || cut.z.some((c) => Math.abs(z - c) < 1e-4);
/** Is this stretch of outline a cut through a building (b.cut: lines in x and z), not a wall? */
export const isCut = (cut, ax, az, bx, bz) => !!cut && (cut.x.some((c) => Math.abs(ax - c) < 1e-4 && Math.abs(bx - c) < 1e-4) || cut.z.some((c) => Math.abs(az - c) < 1e-4 && Math.abs(bz - c) < 1e-4));

/** Lowest wall with two floors. Of 61,861 fronts of houses in the three regions most measure 2.2 to 2.8 m or 4.6 to 5.8, and fewest 3.6 */
/** From what height of wall a home has windows, and a door: a bungalow's gutter is often measured at 2 m or so */
const WINDOWS_HOME = 1.7, DOOR_HOME = 2.15;
const TWO_FLOORS = 4.6, TWO_FLOORS_HOUSE = 3.8, HOUSE = /(^|[^a-z])house|terrace|detached|residential|bungalow/;

/** How high a floor is in a wall of h metres: as many as fit, evenly up to the gutter. two: from what height on there are two */
export function storeyHeight(h, two = TWO_FLOORS) {
  if (h < two) return 2.8;
  if (h < 4.6) return (h - 0.1) / 2;
  return h < 9 ? Math.min(3.2, (h - 0.1) / Math.floor((h + 0.2) / 2.4)) : Math.min(3.5, (h - 0.1) / Math.floor((h + 0.2) / 3.05));
}

/** Where two slopes of a roof meet and fall away from each other, its ridge and its hips: [[ax, ay, az, bx, by, bz, one side down: x, y, z, the other: x, y, z], ...],
 *  the sides a metre long. Corners in v (metres), faces in f */
export function ridgeLines({ v, f }) {
  const at = new Map(), key = (k) => `${Math.round(v[k * 3] * 50)},${Math.round(v[k * 3 + 1] * 50)},${Math.round(v[k * 3 + 2] * 50)}`, out = [];
  for (let t = 0; t + 2 < f.length; t += 3) {
    const [p, q, r] = [0, 1, 2].map((k) => [0, 1, 2].map((c) => v[f[t + k] * 3 + c])), a = q.map((c, k) => c - p[k]), b = r.map((c, k) => c - p[k]);
    let n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; const l = Math.hypot(...n); if (!(l > 1e-6)) continue;
    n = n.map((c) => (c / l) * (n[1] < 0 ? -1 : 1)); if (n[1] < 0.5 || n[1] > 0.975) continue;          // slopes of about 13 to 60 degrees
    for (let k = 0; k < 3; k++) {
      const i = f[t + k], j = f[t + (k + 1) % 3], o = f[t + (k + 2) % 3], [ka, kb] = [key(i), key(j)], id = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const P = [0, 1, 2].map((c) => v[i * 3 + c]), Q = [0, 1, 2].map((c) => v[j * 3 + c]), d = Q.map((c, m) => c - P[m]), len = Math.hypot(...d); if (len < 1) continue;
      const e = d.map((c) => c / len); let s = [n[1] * e[2] - n[2] * e[1], n[2] * e[0] - n[0] * e[2], n[0] * e[1] - n[1] * e[0]];
      if (s[0] * (v[o * 3] - P[0]) + s[1] * (v[o * 3 + 1] - P[1]) + s[2] * (v[o * 3 + 2] - P[2]) < 0) s = s.map((c) => -c);
      const was = at.get(id);
      if (!was) at.set(id, { n, s }); else if (was.s && was.s[1] < -0.08 && s[1] < -0.08 && was.n[0] * n[0] + was.n[1] * n[1] + was.n[2] * n[2] < 0.93) { out.push([...P, ...Q, ...was.s, ...s]); was.s = null; }
    }
  }
  return out;
}

/** Something on a roof, { x, z, yaw, l, w }, that hangs over the edge by up to 1.2 m, moved in until it is flush with the wall: the laser places it to
 *  within a foot or two. edges: [[x0, z0, x1, z1, outward x, z], ...] */
export function broughtIn(t, edges) {
  const c = Math.cos(t.yaw), d = Math.sin(t.yaw); let { x, z } = t;
  for (let go = 0; go < 2; go++) for (const [x0, z0, x1, z1, nx, nz] of edges) {
    const len = Math.hypot(x1 - x0, z1 - z0); let over = 0;
    for (const [a, e] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) { const px = x + (a * t.l * c - e * t.w * d) / 2 - x0, pz = z + (a * t.l * d + e * t.w * c) / 2 - z0, s = (px * (x1 - x0) + pz * (z1 - z0)) / len; if (s > -0.05 && s < len + 0.05) over = Math.max(over, px * nx + pz * nz); }
    if (over > 0 && over < 1.2 && (x - x0) * nx + (z - z0) * nz < 0.6) { x -= nx * (over + 0.02); z -= nz * (over + 0.02); }
  }
  return x === t.x && z === t.z ? t : { ...t, x, z };
}

const PORCH = [[0.62, 0.62, 0.59], [0.20, 0.21, 0.22], [0.10, 0.055, 0.035]], DISH = [0.574, 0.819];          // satellites stand to the south-south-east
/** What a British house has on its outside: a small roof and a step at the front door, a satellite dish, an aerial on the chimney. All typical, nobody measured them */
function dressUp(b, { doors, sides, seed, foot, eaveH, bi, spacing, pushQuad, growBox }) {
  const plain = (P, n, c) => { const l = Math.hypot(...n) || 1; pushQuad(...P, n[0] / l, n[1] / l, n[2] / l, ...c, 0, 0, 0, foot, eaveH, WIN_MODE.METAL, spacing, seed, bi); };
  const sort = (seed * 0.437) % 1, trim = PORCH[(seed * 7) % 3], tile = srgbTripletToLinear((seed * 0.151) % 1 < 0.5 ? [0.36, 0.37, 0.39] : [0.47, 0.30, 0.24]), stone = [0.30, 0.29, 0.27];
  let dish = (seed * 0.829) % 1 < 0.32;
  for (const [e, nx, nz, high, at] of doors) {
    const P = (l, out, y) => [e.x0 + e.dx * l + nx * out, foot + y, e.z0 + e.dz * l + nz * out], n = [nx, 0, nz], left = [-e.dx, 0, -e.dz], right = [e.dx, 0, e.dz], up = [0, 1, 0], down = [0, -1, 0];
    for (const m of at) {
      const a = m - 0.6, z = m + 0.6;
      plain([P(a, 0.5, -0.5), P(z, 0.5, -0.5), P(z, 0.5, 0.12), P(a, 0.5, 0.12)], n, stone); plain([P(a, 0, -0.5), P(a, 0.5, -0.5), P(a, 0.5, 0.12), P(a, 0, 0.12)], left, stone);
      plain([P(z, 0.5, -0.5), P(z, 0, -0.5), P(z, 0, 0.12), P(z, 0.5, 0.12)], right, stone); plain([P(a, 0.5, 0.12), P(z, 0.5, 0.12), P(z, 0, 0.12), P(a, 0, 0.12)], up, stone);
      if (sort > 0.78 || high < 3.1) continue;
      const l = m - 0.8, r = m + 0.8, o = 0.8, lo = 2.24, hi = sort < 0.3 ? lo : lo + 0.10, top = sort < 0.3 ? lo + 0.13 : Math.min(high - 0.35, hi + 0.42);
      plain([P(l, 0, lo), P(r, 0, lo), P(r, o, lo), P(l, o, lo)], down, trim);
      if (sort < 0.3) {          // a slab
        plain([P(l, o, lo), P(r, o, lo), P(r, o, top), P(l, o, top)], n, trim); plain([P(l, 0, lo), P(l, o, lo), P(l, o, top), P(l, 0, top)], left, trim); plain([P(r, o, lo), P(r, 0, lo), P(r, 0, top), P(r, o, top)], right, trim);
        plain([P(l, o, top), P(r, o, top), P(r, 0, top), P(l, 0, top)], up, trim.map((q) => q * 0.8));
      } else if (sort < 0.56) {          // tiles leaning on the wall
        const s = (top - hi) / o; plain([P(l, o, lo), P(r, o, lo), P(r, o, hi), P(l, o, hi)], n, trim); plain([P(l, 0, lo), P(l, o, lo), P(l, o, hi), P(l, 0, top)], left, trim); plain([P(r, o, lo), P(r, 0, lo), P(r, 0, top), P(r, o, hi)], right, trim);
        plain([P(l, o, hi), P(r, o, hi), P(r, 0, top), P(l, 0, top)], [nx * s, 1, nz * s], tile);
      } else {          // a little gable
        const s = (top - lo) / 0.8; plain([P(l, o, lo), P(r, o, lo), P(m, o, top), P(m, o, top)], n, trim);
        plain([P(l, 0, lo), P(l, o, lo), P(m, o, top), P(m, 0, top)], [-e.dx * s, 1, -e.dz * s], tile); plain([P(r, o, lo), P(r, 0, lo), P(m, 0, top), P(m, o, top)], [e.dx * s, 1, e.dz * s], tile);
      }
      for (const q of [P(l, o, lo), P(r, o, top)]) growBox(...q);
    }
    if (dish && e.len > 2.5 && high > 4.3 && nx * DISH[0] + nz * DISH[1] > 0.35) {
      dish = false; const [cx, cy, cz] = P(seed % 2 ? 0.55 : e.len - 0.55, 0.42, high - 0.8), d = [DISH[0] * 0.91, 0.42, DISH[1] * 0.91], w = [DISH[1], 0, -DISH[0]], v = [d[1] * w[2] - d[2] * w[1], d[2] * w[0] - d[0] * w[2], d[0] * w[1] - d[1] * w[0]], grey = seed % 3 ? [0.10, 0.10, 0.11] : [0.50, 0.50, 0.49];
      const rim = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => { const A = Math.cos(k * Math.PI / 4) * 0.27, B = Math.sin(k * Math.PI / 4) * 0.31; return [cx + w[0] * A + v[0] * B, cy + w[1] * A + v[1] * B, cz + w[2] * A + v[2] * B]; });
      for (const [i, j, k, h] of [[0, 1, 2, 3], [0, 3, 4, 7], [4, 5, 6, 7]]) { plain([rim[i], rim[j], rim[k], rim[h]], d, grey); plain([rim[h], rim[k], rim[j], rim[i]], d.map((q) => -q), grey); }
      const by = seed % 2 ? 0.55 : e.len - 0.55, y = high - 0.86; plain([P(by - 0.02, 0, y), P(by - 0.02, 0.42, y), P(by - 0.02, 0.42, y + 0.05), P(by - 0.02, 0, y + 0.05)], left, grey); plain([P(by + 0.02, 0.42, y), P(by + 0.02, 0, y), P(by + 0.02, 0, y + 0.05), P(by + 0.02, 0.42, y + 0.05)], right, grey);
    }
  }
  const stack = (seed * 0.291) % 1 < 0.45 && (b.tops || []).find((t) => t.kind === TOP.CHIMNEY && t.y1 - t.y0 > 0.8);
  if (stack) {          // all pointing the same way, to the transmitter
    const t = broughtIn(stack, sides), metal = [0.42, 0.43, 0.44], x = t.x + 0.2, z = t.z + t.w / 2 + 0.03, y0 = t.y1 - 0.9, y1 = t.y1 + 1.15, k = [-0.64, 0.77], c = [0.77, 0.64], q = 0.017;
    const at = (l, w, y) => [x + k[0] * l + c[0] * w, y, z + k[1] * l + c[1] * w], flat = (A, B, C, D) => {          // seen from both sides
      const [u, v] = [0, 1].map((k) => [0, 1, 2].map((i) => [B, C][k][i] - A[i])), n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      plain([A, B, C, D], n, metal); plain([D, C, B, A], n.map((o) => -o), metal);
    };
    flat(at(-q, 0, y0), at(q, 0, y0), at(q, 0, y1), at(-q, 0, y1)); flat(at(0, -q, y0), at(0, q, y0), at(0, q, y1), at(0, -q, y1));
    flat(at(-0.35, 0, y1 - 0.12), at(0.85, 0, y1 - 0.12), at(0.85, 0, y1 - 0.09), at(-0.35, 0, y1 - 0.09)); flat(at(-0.35, -q, y1 - 0.1), at(0.85, -q, y1 - 0.1), at(0.85, q, y1 - 0.1), at(-0.35, q, y1 - 0.1));
    for (let i = 0; i < 7; i++) { const l = -0.32 + i * 0.19, w = i ? 0.2 - i * 0.012 : 0.3; flat(at(l - 0.01, -w, y1 - 0.09), at(l + 0.01, -w, y1 - 0.09), at(l + 0.01, w, y1 - 0.09), at(l - 0.01, w, y1 - 0.09)); }
    growBox(x, y1, z);
  }
}

/** Where the shader puts a front's doors (patchWallMaterial): metres along it to the middle of each. every: one door in so many windows, and at least one */
export function doorsAlong(width, spacing, seed, every) {
  const n = Math.max(1, Math.floor((width - 1.3) / spacing)), out = [];
  if (n > 1) for (let q = 0; q < n; q++) if ((q + seed) % Math.min(every, n) === 0) out.push(0.5 * (width - n * spacing) + (q + 0.5) * spacing);
  return out;
}

/** The one side of a building that has its front doors: where you come to a road first, straight out from it; without one its longest or the one
 *  across from that. Gives back which fronts are on it. piece: cut at a square's border, where both halves must come to the same. street(x, z): is that road? */
export function frontSide(edges, spacing, luck, piece, street = null) {
  const wide = new Map();
  for (const e of edges) if (e.spanWidth >= 2 * spacing + 1.3 && !(wide.get(e.front)?.[3].len >= e.len)) wide.set(e.front, [-e.dz, e.dx, e.spanWidth, e]);
  const L = [...wide.values()]; if (!L.length) return new Set();
  let [nx, nz] = piece ? [0.83, 0.56] : L.reduce((a, b) => (b[2] > a[2] + 0.01 ? b : a));
  if (!piece) {
    let best = Infinity, to = null;
    if (street) for (const [x, z, , e] of L) for (let out = 2; out < Math.min(36, best); out += 2) if (street((e.x0 + e.x1) / 2 + x * out, (e.z0 + e.z1) / 2 + z * out)) { best = out; to = [x, z]; }
    if (to) [nx, nz] = to; else if (luck < 0.5 && L.some(([x, z]) => x * nx + z * nz < -0.8)) { nx = -nx; nz = -nz; }
  }
  return new Set([...wide].filter(([, [x, z]]) => x * nx + z * nz > (piece ? 0 : 0.8)).map(([k]) => k));
}

/** street(x, z, walk): whether there's a road (walk: or a path), for the side with the front door and for shops */
export function buildWallArrays(buildings, groundMinAt, { n, res, half, street = null }) {
  const pos = [];
  const norm = [];
  const col = [];
  const wallUV = [];    // (u, wallWidth, y - base, eave - base)
  const wallStyle = []; // (winMode, spacing (+10: no front door here) (a church: how far the gable rises here, -1 = a tower), seed, bldId)
  const bldId = [];
  const bBoxes = new Array(buildings.length);
  const triRanges = new Int32Array(buildings.length * 2);
  const wallMeta = [];

  const pushVert = (px, py, pz, nx, ny, nz, lr, lg, lb, u, wW, hBase, eaveH, wMode, spacing, seed, bi) => {
    pos.push(px, py, pz);
    norm.push(nx, ny, nz);
    col.push(lr, lg, lb);
    wallUV.push(u, wW, hBase, eaveH);
    wallStyle.push(wMode, spacing, seed, bi);
    bldId.push(bi);
  };

  // eave1: the height at the other end, where the wall's top isn't level (stadiums)
  const pushQuad = (b0, b1, t1, t0, nx, ny, nz, lr, lg, lb, u0, u1, wW, base, eaveH, wMode, spacing, seed, bi, eave1 = eaveH) => {
    // CCW from outside: (b0, b1, t1) and (b0, t1, t0)
    pushVert(b0[0], b0[1], b0[2], nx, ny, nz, lr, lg, lb, u0, wW, b0[1] - base, eaveH, wMode, spacing, seed, bi);
    pushVert(b1[0], b1[1], b1[2], nx, ny, nz, lr, lg, lb, u1, wW, b1[1] - base, eave1, wMode, spacing, seed, bi);
    pushVert(t1[0], t1[1], t1[2], nx, ny, nz, lr, lg, lb, u1, wW, t1[1] - base, eave1, wMode, spacing, seed, bi);

    pushVert(b0[0], b0[1], b0[2], nx, ny, nz, lr, lg, lb, u0, wW, b0[1] - base, eaveH, wMode, spacing, seed, bi);
    pushVert(t1[0], t1[1], t1[2], nx, ny, nz, lr, lg, lb, u1, wW, t1[1] - base, eave1, wMode, spacing, seed, bi);
    pushVert(t0[0], t0[1], t0[2], nx, ny, nz, lr, lg, lb, u0, wW, t0[1] - base, eaveH, wMode, spacing, seed, bi);
  };

  const PARAPET_H = 0.32;
  const PARAPET_W = 0.28;

  const anchors = buildingAnchors(buildings), busy = shopping(buildings);
  for (let bi = 0; bi < buildings.length; bi++) {
    const b = buildings[bi];
    const startVert = pos.length / 3;
    const startTri = startVert / 3;
    const gutters = [], sides = [], doors = [], shops = [];
    const [cx, cz, tall] = anchors[bi];
    const h0 = hash2(cx + 3.7, cz - 5.1);
    const h1 = hash2(cz - 11.2, cx + 8.4);
    const baseSrgb = wallColorSrgb(b, h0, h1, hash2(Math.floor(cx / 110) + 0.37, Math.floor(cz / 110) - 0.61), tall);
    const [lr, lg, lb] = srgbTripletToLinear(baseSrgb);
    // Slightly darker coping colour for flat roof parapet top
    const [cr, cg, cb] = srgbTripletToLinear(shiftSrgb(baseSrgb, -0.09));

    const lowest = Math.max(0, b.eave - b.base);
    const fronts = b.w.map((ring) => buildRingFacadeSpans(ring, b.k === 'stadium' ? 0.9 : undefined));
    // is it as low as its lowest corner says? Not if half of its walls are a storey higher
    let around = 0, high = 0, fair = 0;
    for (const edges of fronts) for (const e of edges) { around += e.len; if (e.low - b.base > Math.max(3.2, lowest + 1)) high += e.len; if (e.low - b.base > 2.3) fair += e.len; }
    // nobody says what most houses are: without a name one of that size is taken for a home
    const homely = HOUSE.test(b.k || '') || (!b.k && around < 64);
    const dipped = high > around * 0.45, usual = dipped ? Math.max(lowest, 3.7) : lowest;
    let wMode = WIN_MODE.NORMAL;
    if (b.k === 'stadium') wMode = WIN_MODE.STADIUM;
    else if (b.k === 'rock') wMode = WIN_MODE.ROCK;
    else if (b.k === 'pier' || b.k === 'ship') wMode = WIN_MODE.NONE;
    else if (b.m === 'metal') wMode = WIN_MODE.METAL;
    else if (b.m === 'glass') wMode = WIN_MODE.GLASS;
    else if (b.m === 'ruin') wMode = WIN_MODE.RUIN;
    else if (CHURCHES.test(b.k || '') && usual >= 2.2) wMode = WIN_MODE.CHURCH;
    else if (isShed(b, usual)) wMode = WIN_MODE.NONE;
    else if (usual < (!b.k || HOUSE.test(b.k) ? WINDOWS_HOME : 2.2) && !((homely || !b.k) && around > 24 && fair > around * 0.2)) wMode = WIN_MODE.NONE;          // a lean-to's low edge says nothing about the rest

    const spacing = wMode === WIN_MODE.METAL ? 5.5 : wMode === WIN_MODE.GLASS ? 2.8 : 2.5 + h0 * 1.0;
    const seed = b.k === 'stadium' ? 7 : Math.floor(h1 * 97) + 1;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const growBox = (x, y, z) => {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    };

    // floors are counted from the ground along its walls: `base` is the lowest ground anywhere near, and on a slope the ground floor would be buried. Pieces cut at a border must agree, so they keep it
    const rise = b.piece || ![WIN_MODE.NORMAL, WIN_MODE.GLASS, WIN_MODE.CHURCH].includes(wMode) ? 0 : footing(b, fronts, groundMinAt, dipped ? 3.7 : lowest);
    const foot = b.base + rise, least = Math.max(0, lowest - rise);
    // `eave` is the building's lowest, often a lean-to's: a front that is higher all along has windows up to its own top
    const topOf = (e) => ((wMode === WIN_MODE.NORMAL || wMode === WIN_MODE.CHURCH) && e.low - foot > least + 0.6 ? e.low - foot : least);
    // one height of floor for the whole building, or they'd jump at its corners; told to the shader in the mode's fraction (tenths)
    let main = least;
    const two = HOUSE.test(b.k || '') || (homely && !b.piece) ? TWO_FLOORS_HOUSE : TWO_FLOORS;
    if (least < two) for (const edges of fronts) for (const e of edges) { const h = topOf(e); if (h >= two && (main < two || h < main)) main = h; }
    const mode = wMode === WIN_MODE.NORMAL ? storeyHeight(main, two) / 10
      : wMode === WIN_MODE.METAL && Math.round(lowest * 100) >= 400 && !/tank|silo|tower|chimney|gasometer|cooling/.test(b.k || '') ? wMode + (b.piece ? 0.4 : 0.3)          // doors and a brick foot; no trim down the corners of a piece cut at a square's border
      : wMode === WIN_MODE.NONE && isShed(b, usual) ? (/garage|carport/.test(b.k || '') || (b.k !== 'shed' && h0 > 0.55) ? 4.3 : 4.2)          // garage doors, or boards
      : wMode;

    const tower = wMode === WIN_MODE.CHURCH && b.t === 'flat' && lowest > 9 && fronts[0].length > 0 && fronts[0].reduce((o, e) => o + e.len, 0) < 48;
    for (let ri = 0; ri < b.w.length; ri++) {
      const ring = b.w[ri];
      const edges = fronts[ri];
      if (!edges.length) continue;

      // a front door only where the ground meets the floor: on a slope it would hang in the air, or be buried. Told to the shader by 10 on the spacing
      const off = new Set();
      if (wMode === WIN_MODE.NORMAL) for (const e of edges) for (const t of e.len < 3 ? [0.5] : [0.1, 0.5, 0.9]) {
        const x = e.x0 + (e.x1 - e.x0) * t, z = e.z0 + (e.z1 - e.z0) * t;
        if (Math.abs(groundMinAt(x, z, x, z) - foot) > 0.45) off.add(e.front);
      }

      // homes: a door every third window (terraces: every other), on one side; bigger places: one in five. Told to the shader by tens on the spacing: 0 third, 1 none, 2 fifth, 3 second
      const home = wMode === WIN_MODE.NORMAL && least < 7.5 && homely, row = /terrace/.test(b.k || ''), every = !home ? 5 : row ? 2 : 3, side1 = wMode === WIN_MODE.NORMAL ? frontSide(edges, spacing, (seed * 0.917) % 1, b.piece, street) : null;
      const own = wMode === WIN_MODE.NORMAL ? shopsAlong(b, edges.filter((e) => !isCut(b.cut, e.x0, e.z0, e.x1, e.z1)), { street, busy: busy(cx, cz, Math.min(19.9, lowest)), ground: groundMinAt, top: (e) => b.base + (e.low - b.base), seed }) : [], trade = new Set(own.map((s) => s.e.front)); shops.push(...own);
      const tens = (e) => (trade.has(e.front) || off.has(e.front) || topOf(e) < DOOR_HOME || (side1 && !side1.has(e.front)) ? 10 : !home ? 20 : row ? 30 : 0);

      const wantParapet = ri === 0 && b.t === 'flat' && b.m !== 'ruin' && b.k !== 'rock' && lowest >= 2.2 && !isShed(b, usual);
      const inset = wantParapet ? computeParapetInset(ring, PARAPET_W) : null;
      const topLift = inset ? PARAPET_H : 0;

      for (const e of edges) {
        if (isCut(b.cut, e.x0, e.z0, e.x1, e.z1)) continue;       // the rest of the building is on the other side
        const gLow = groundMinAt(e.x0, e.z0, e.x1, e.z1);
        const yTop0 = e.y0 + topLift;
        const yTop1 = e.y1 + topLift;
        const yBot = Math.min(gLow - 0.5, yTop0 - 0.1, yTop1 - 0.1);

        // Outward normal: right of travel (dx, dz) is (-dz, 0, dx)
        const nx = -e.dz, nz = e.dx;
        const eaveH = wMode === WIN_MODE.STADIUM ? e.y0 - foot : topOf(e);
        // a pitched roof ends level along this wall: a gutter runs here (told to the shader in the seed's fraction: 0.25, and 0.3 for each metre it is above the eave)
        const top = e.y0 - foot, gutter = wMode === WIN_MODE.NORMAL && b.t !== 'flat' && eaveH < 9.5 && Math.abs(e.y0 - e.y1) < 0.12 && Math.abs(top - eaveH) < 0.4;
        growBox(e.x0, yBot, e.z0); growBox(e.x0, yTop0, e.z0);
        growBox(e.x1, yBot, e.z1); growBox(e.x1, yTop1, e.z1);

        pushQuad(
          [e.x0, yBot, e.z0],
          [e.x1, yBot, e.z1],
          [e.x1, yTop1, e.z1],
          [e.x0, yTop0, e.z0],
          nx, 0, nz,
          lr, lg, lb,
          e.u0, e.u0 + e.len, e.spanWidth, foot, eaveH, wMode === WIN_MODE.GLASS && b.rim ? 2 + (atCut(b.rim, e.ends[0], e.ends[1]) ? 0.2 : atCut(b.rim, e.ends[2], e.ends[3]) ? 0.3 : 0) : mode, wMode === WIN_MODE.CHURCH ? (tower ? -1 : e.gable) : wMode === WIN_MODE.NORMAL ? spacing + tens(e) : spacing, gutter ? seed + 0.25 + (top - eaveH) * 0.3 : seed, bi, wMode === WIN_MODE.STADIUM ? e.y1 - foot : eaveH,
        );
        sides.push([e.x0, e.z0, e.x1, e.z1, nx, nz]);
        if (gutter && e.len > 0.8) gutters.push([e, nx, nz, gLow, eaveH]);
        if (home) doors.push([e, nx, nz, eaveH, tens(e) === 10 ? [] : doorsAlong(e.spanWidth, spacing, seed, every).map((at) => at - e.u0).filter((at) => at > 0.85 && at < e.len - 0.85)]);

        if (inset) {
          const ix0 = inset[e.i * 2], iz0 = inset[e.i * 2 + 1];
          const ix1 = inset[e.j * 2], iz1 = inset[e.j * 2 + 1];
          // Coping top face (upward normal +Y): outer edge (t0 -> t1) to inner edge (it1 -> it0)
          pushQuad(
            [e.x0, yTop0, e.z0],
            [e.x1, yTop1, e.z1],
            [ix1, yTop1, iz1],
            [ix0, yTop0, iz0],
            0, 1, 0,
            cr, cg, cb,
            0, 0, 0, foot, eaveH, WIN_MODE.NONE, spacing, seed, bi,
          );
          // Inner parapet face (inward normal -nx, -nz): from inner roof down to inner top
          pushQuad(
            [ix1, e.y1, iz1],
            [ix0, e.y0, iz0],
            [ix0, yTop0, iz0],
            [ix1, yTop1, iz1],
            -nx, 0, -nz,
            cr, cg, cb,
            0, 0, 0, foot, eaveH, WIN_MODE.NONE, spacing, seed, bi,
          );
        }
      }
    }

    const eaveH = lowest;
    const endVert = pos.length / 3;          // (what follows keeps its own colours: not part of wallMeta)
    if (b.t !== 'flat' && RIDGED.has(b.m) && wMode !== WIN_MODE.ROCK && wMode !== WIN_MODE.STADIUM && b.k !== 'pier' && b.k !== 'ship' && b.f) {          // ridge tiles, of clay or slate
      const c = srgbTripletToLinear(hash2(cz + 1.3, cx) < 0.45 ? [0.50, 0.33, 0.27] : [0.36, 0.37, 0.39]);
      for (const [ax, ay, az, bx, by, bz, ...s] of ridgeLines(b)) for (const q of [0, 3]) {
        const [sx, sy, sz] = [s[q] * 0.15, s[q + 1] * 0.15, s[q + 2] * 0.15], up = 0.055, lo = 0.02, dx = bx - ax, dy = by - ay, dz = bz - az;
        let n = [sy * dz - sz * dy, sz * dx - sx * dz, sx * dy - sy * dx]; const l = Math.hypot(...n) || 1, turn = n[1] < 0 ? -1 : 1; n = n.map((k) => (k / l) * turn);
        const A = [ax, ay + up, az], B = [bx, by + up, bz], C = [bx + sx, by + sy + lo, bz + sz], D = [ax + sx, ay + sy + lo, az + sz], P = turn > 0 ? [D, C, B, A] : [C, D, A, B];
        pushQuad(...P, ...n, ...c, 0, 0, 0, foot, eaveH, WIN_MODE.METAL, spacing, seed, bi);
      }
    }
    // gutters and downpipes that stand out from the wall, in the colours the shader paints behind them
    if (gutters.length) {
      const sort = (seed * 0.613) % 1, white = sort < 0.68 ? [0.62, 0.62, 0.59] : sort < 0.86 ? [0.035, 0.035, 0.035] : [0.10, 0.055, 0.035], c = sort < 0.3 ? white.map((q) => q * 0.75) : [0.03, 0.03, 0.03];
      const plain = (a, d, e, f, n) => pushQuad(a, d, e, f, ...n, ...c, 0, 0, 0, foot, eaveH, WIN_MODE.METAL, spacing, seed, bi);
      for (const [e, nx, nz, foot] of gutters) {
        const P = (t, out, y) => [e.x0 + (e.x1 - e.x0) * t + nx * out, y, e.z0 + (e.z1 - e.z0) * t + nz * out], y = Math.min(e.y0, e.y1) - 0.02, [dx, dz] = [e.dx, e.dz];
        plain(P(0, 0.13, y - 0.07), P(1, 0.13, y - 0.07), P(1, 0.13, y), P(0, 0.13, y), [nx, 0, nz]);
        plain(P(0, 0.04, y - 0.13), P(1, 0.04, y - 0.13), P(1, 0.13, y - 0.07), P(0, 0.13, y - 0.07), [nx * 0.55, -0.835, nz * 0.55]);
        plain(P(0, 0.13, y - 0.02), P(1, 0.13, y - 0.02), P(1, 0, y - 0.02), P(0, 0, y - 0.02), [0, 1, 0]);
        plain(P(0, 0, y - 0.13), P(0, 0.13, y - 0.07), P(0, 0.13, y), P(0, 0, y), [-dx, 0, -dz]); plain(P(1, 0.13, y - 0.07), P(1, 0, y - 0.13), P(1, 0, y), P(1, 0.13, y), [dx, 0, dz]);
        const at = 0.35 + 0.2 * ((seed * 0.71) % 1), t = (at - e.u0) / e.len;          // where the shader has it
        if (e.spanWidth <= 4 || t < 0.02 || t > 0.98) continue;
        const w = 0.036 / e.len, lo = foot - 0.1, hi = y - 0.1;
        plain(P(t - w, 0.09, lo), P(t + w, 0.09, lo), P(t + w, 0.09, hi), P(t - w, 0.09, hi), [nx, 0, nz]);
        plain(P(t - w, 0, lo), P(t - w, 0.09, lo), P(t - w, 0.09, hi), P(t - w, 0, hi), [-dx, 0, -dz]); plain(P(t + w, 0.09, lo), P(t + w, 0, lo), P(t + w, 0, hi), P(t + w, 0.09, hi), [dx, 0, dz]);
      }
    }
    for (const s of shops) drawShop(s, (P, n, c, [u0, u1], y, shop) => { const l = Math.hypot(...n); pushQuad(...P, n[0] / l, n[1] / l, n[2] / l, ...c, u0, u1, shop ? s.to - s.from : 0, y, shop ? SHOP_H : eaveH, shop ? WIN_MODE.SHOP : WIN_MODE.METAL, spacing, shop ? shop.seed : seed, bi); });
    if (doors.length) dressUp(b, { doors, sides, seed, foot, eaveH, bi, spacing, pushQuad, growBox });
    const side = (P, y0, y1, c, seedAt) => {        // a prism with a lid; P runs so that the outside is to its right
      let u = 0;
      for (let q = 0; q < P.length; q++) {
        const [ax, az] = P[q], [bx, bz] = P[(q + 1) % P.length], len = Math.hypot(bx - ax, bz - az) || 1e-6;
        pushQuad([ax, y0, az], [bx, y0, bz], [bx, y1, bz], [ax, y1, az], -(bz - az) / len, 0, (bx - ax) / len, ...c, u, u + len, 0, foot, eaveH, WIN_MODE.NONE, spacing, seedAt, bi);
        growBox(ax, y0, az); growBox(ax, y1, az); u += len;
      }
      for (let q = 1; q + 1 < P.length; q++) for (const [x, z] of [P[0], P[q], P[q + 1]]) pushVert(x, y1, z, 0, 1, 0, ...c, 0, 0, y1 - foot, eaveH, WIN_MODE.NONE, spacing, seedAt, bi);
    };
    // battlements on a church's tower: nearly every one here has them, though nobody measured these
    if (tower) {
      for (const e of fronts[0]) {
        if (e.len < 2.2 || isCut(b.cut, e.x0, e.z0, e.x1, e.z1)) continue;
        const many = Math.max(2, Math.round((e.len + 0.7) / 1.4)), w = e.len / (2 * many - 1), top = e.y0 + PARAPET_H;          // a tooth on each corner
        for (let q = 0; q < many; q++) {
          const at = (l, d) => [e.x0 + e.dx * l + e.dz * d, e.z0 + e.dz * l - e.dx * d], l0 = 2 * q * w, l1 = l0 + w;          // d: metres in from the wall's face
          side([at(l0, 0), at(l1, 0), at(l1, 0.3), at(l0, 0.3)], top - 0.05, top + 0.6, [lr, lg, lb], seed);
        }
      }
    }
    if (b.tops?.length) {
      const brick = BRICKS[Math.min(4, Math.floor(hash2(Math.floor(cx / 110) + 0.37, Math.floor(cz / 110) - 0.61) * 5))], stack = srgbTripletToLinear(b.m === 'stone' ? baseSrgb : shiftSrgb(brick[Math.floor(h0 * brick.length)], -0.03));
      for (const raw of b.tops) {
        const t = broughtIn(raw, sides);
        const c = Math.cos(t.yaw), d = Math.sin(t.yaw), at = (a, e) => [t.x + a * c - e * d, t.z + a * d + e * c];
        const box = (l, w) => [at(-l / 2, w / 2), at(l / 2, w / 2), at(l / 2, -w / 2), at(-l / 2, -w / 2)];
        if (t.kind === TOP.CHIMNEY) {
          const pots = t.y1 - t.y0 > 1.3 && wMode !== WIN_MODE.CHURCH ? 0.32 : 0, top = t.y1 - pots;          // the laser's highest hit is a pot's
          side(box(t.l, t.w), t.y0, top - 0.16, stack, seed); side(box(t.l + 0.1, t.w + 0.1), top - 0.16, top, stack.map((q) => q * 0.8), seed);
          if (pots) {
            const n = Math.max(1, Math.min(6, Math.round(t.l / 0.55))), clay = srgbTripletToLinear(hash2(t.x, t.z) < 0.7 ? [0.66, 0.40, 0.28] : [0.76, 0.67, 0.50]);
            for (let q = 0; q < n; q++) { const [x, z] = at((q + 0.5 - n / 2) * t.l / n, 0); side([0, 1, 2, 3, 4, 5].map((k) => [x + 0.13 * Math.cos(k * Math.PI / 3), z - 0.13 * Math.sin(k * Math.PI / 3)]), top, t.y1, clay, seed); }
          }
        } else {
          const lead = srgbTripletToLinear(t.kind === TOP.DORMER ? [0.40, 0.41, 0.43] : [0.58, 0.59, 0.60]);
          side(box(t.l, t.w), t.y0, t.y1 - 0.12, lead, seed); side(box(t.l + 0.16, t.w + 0.16), t.y1 - 0.12, t.y1, lead.map((q) => q * 0.75), seed);
          if (t.kind === TOP.DORMER) {          // windows down the slope
            const fx = Math.cos(t.front), fz = Math.sin(t.front), along = Math.abs(fx * c + fz * d) > 0.7, deep = (along ? t.l : t.w) / 2, wide = along ? t.w : t.l;
            const hi = t.y1 - 0.22, lo = Math.max(t.sill + 0.12, hi - 1.25), n = Math.max(1, Math.min(8, Math.round((wide - 0.3) / 1.1))), step = (wide - 0.3) / n;
            if (hi - lo > 0.35) for (let q = 0; q < n; q++) for (const [edge, out, col] of [[0.05, 0.02, [0.82, 0.82, 0.80]], [0.13, 0.035, [0.035, 0.045, 0.055]]]) {
              const m = (q + 0.5 - n / 2) * step, r = step / 2 - edge, p = (s) => [t.x + fx * (deep + out) - fz * (m + s), t.z + fz * (deep + out) + fx * (m + s)], [ax, az] = p(r), [bx, bz] = p(-r);
              if (r > 0.1) pushQuad([ax, lo + edge, az], [bx, lo + edge, bz], [bx, hi - edge, bz], [ax, hi - edge, az], fx, 0, fz, ...col, 0, 0, 0, foot, eaveH, WIN_MODE.METAL, spacing, seed, bi);
            }
          }
        }
      }
    }
    triRanges[bi * 2] = startTri;
    triRanges[bi * 2 + 1] = pos.length / 9;
    bBoxes[bi] = minX <= maxX ? [minX, minY, minZ, maxX, maxY, maxZ] : null;
    if (endVert > startVert) {
      const [u, v] = worldToTerrainUv(cx, cz, n, res, half);
      wallMeta.push({
        bldId: bi,
        startVert,
        endVert,
        u,
        v,
        baseSrgb,
      });
    }
  }

  return {
    vertexCount: pos.length / 3,
    position: new Float32Array(pos),
    normal: new Float32Array(norm),
    color: new Float32Array(col),
    aWallUV: new Float32Array(wallUV),
    aWallStyle: new Float32Array(wallStyle),
    aBldId: new Float32Array(bldId),
    bBoxes,
    triRanges,
    wallMeta,
  };
}

// ---------- tree capping (keep the tallest and the loneliest)

// One kind of bridge part as plain triangles with flat normals and the ground picture's coordinates
// Round things with shared corners look round: lighthouses, the glass shell (landmarks.py). Edges sharper than about 40 degrees stay
function roundOff({ v, f }) {
  const face = [], at = new Map();
  for (let t = 0; t < f.length; t += 3) {
    const [a, b, c] = [f[t] * 3, f[t + 1] * 3, f[t + 2] * 3];
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2], wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const m = [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx], l = Math.hypot(...m) || 1;
    face.push([m[0] / l, m[1] / l, m[2] / l, l]);
    for (const k of [a, b, c]) { const key = `${Math.round(v[k] * 50)},${Math.round(v[k + 1] * 50)},${Math.round(v[k + 2] * 50)}`; if (at.has(key)) at.get(key).push(t / 3); else at.set(key, [t / 3]); }
  }
  return (t, k) => {
    const n = face[t / 3], out = [0, 0, 0];
    for (const q of at.get(`${Math.round(v[k] * 50)},${Math.round(v[k + 1] * 50)},${Math.round(v[k + 2] * 50)}`)) { const m = face[q]; if (m[0] * n[0] + m[1] * n[1] + m[2] * n[2] > 0.77) for (const i of [0, 1, 2]) out[i] += m[i] * m[3]; }
    const l = Math.hypot(...out) || 1;
    return [out[0] / l, out[1] / l, out[2] / l];
  };
}
const ROUND = new Set([...TANK_PARTS, 'white', 'red', 'ashlar', 'granite', 'rust', 'shell']);

/** A stadium's seats: the straight stands look exactly along or across the ground, so that stairs drawn on them (bridgeNear in
 * scenemesh.js) run true; the curved corners get directions half as long, which means no stairs. -> (x, y, z) => direction */
export function rake({ v, f }) {
  let c = 0, s = 0;
  const face = (t) => {
    const [a, b, d] = [f[t] * 3, f[t + 1] * 3, f[t + 2] * 3], ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2], wx = v[d] - v[a], wy = v[d + 1] - v[a + 1], wz = v[d + 2] - v[a + 2];
    return [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
  };
  for (let t = 0; t < f.length; t += 3) {
    const [x, , z] = face(t), l = Math.hypot(x, z), q = 4 * Math.atan2(z, x);
    c += l * Math.cos(q); s += l * Math.sin(q);
  }
  const main = Math.atan2(s, c) / 4, turn = Math.PI / 2;
  return (x, y, z) => {
    const l = Math.hypot(x, z), at = Math.atan2(z, x), to = main + Math.round((at - main) / turn) * turn;
    return l < 0.1 || Math.abs(at - to) > 0.14 ? [x / 2, y / 2, z / 2] : [l * Math.cos(to), y, l * Math.sin(to)];
  };
}

export function buildBridgeArrays(parts, { n, res, half }) {
  const count = parts.reduce((a, r) => a + r.f.length, 0);
  const position = new Float32Array(count * 3), normal = new Float32Array(count * 3), uv = new Float32Array(count * 2);
  let q = 0;
  for (const part of parts) {
    const { v, f } = part, soft = ROUND.has(part.k) ? roundOff(part) : null, lie = part.k === 'seats' ? rake(part) : null;
    for (let t = 0; t < f.length; t += 3) {
      const [a, b, c] = [f[t] * 3, f[t + 1] * 3, f[t + 2] * 3];
      const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2], wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz) || 1;
      const flat = lie ? lie(nx / l, ny / l, nz / l) : [nx / l, ny / l, nz / l];
      for (const k of [a, b, c]) {
        position.set([v[k], v[k + 1], v[k + 2]], q * 3);
        normal.set(soft ? soft(t, k) : flat, q * 3);
        uv.set(worldToTerrainUv(v[k], v[k + 2], n, res, half), q * 2);
        q++;
      }
    }
  }
  return { position, normal, uv, vertexCount: count };
}

export function selectTrees(trees, maxCount) {
  if (!trees?.length || trees.length <= maxCount) return trees ? trees.slice() : [];
  const N = trees.length;

  // Spatial hash grid (cell 12 m) to measure nearest-neighbour distance in O(N)
  const cell = 12;
  const buckets = new Map();
  const keyOf = (ix, iz) => ((ix + 32768) << 16) | ((iz + 32768) & 0xffff);
  for (let i = 0; i < N; i++) {
    const ix = Math.floor(trees[i].x / cell), iz = Math.floor(trees[i].z / cell);
    const k = keyOf(ix, iz);
    let b = buckets.get(k);
    if (!b) buckets.set(k, (b = []));
    b.push(i);
  }

  const nnDist = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const tx = trees[i].x, tz = trees[i].z;
    const ix = Math.floor(tx / cell), iz = Math.floor(tz / cell);
    let best2 = Infinity;
    for (let rad = 1; rad <= 2 && best2 === Infinity; rad++) {
      for (let dz = -rad; dz <= rad; dz++) {
        for (let dx = -rad; dx <= rad; dx++) {
          if (rad === 2 && Math.abs(dx) < 2 && Math.abs(dz) < 2) continue;
          const list = buckets.get(keyOf(ix + dx, iz + dz));
          if (!list) continue;
          for (let q = 0; q < list.length; q++) {
            const j = list[q];
            if (j === i) continue;
            const d2 = (trees[j].x - tx) ** 2 + (trees[j].z - tz) ** 2;
            if (d2 < best2) best2 = d2;
          }
        }
      }
    }
    nnDist[i] = best2 === Infinity ? 40 : Math.sqrt(best2);
  }

  const byLonely = Array.from({ length: N }, (_, i) => i)
    .sort((a, b) => nnDist[b] - nnDist[a] || trees[b].h - trees[a].h);
  const byTall = Array.from({ length: N }, (_, i) => i)
    .sort((a, b) => trees[b].h - trees[a].h || nnDist[b] - nnDist[a]);

  const kept = new Uint8Array(N);
  const out = [];
  const lonelyQuota = Math.floor(maxCount * 0.35);

  for (let i = 0; i < N && out.length < lonelyQuota; i++) {
    const idx = byLonely[i];
    if (nnDist[idx] < 5.0 && out.length >= Math.floor(maxCount * 0.15)) break;
    kept[idx] = 1;
    out.push(trees[idx]);
  }
  for (let i = 0; i < N && out.length < maxCount; i++) {
    const idx = byTall[i];
    if (kept[idx]) continue;
    kept[idx] = 1;
    out.push(trees[idx]);
  }
  return out;
}

// ---------- barriers (walls = stone, fences = posts+rails, hedges = lumpy green strip; ~2 m ground sampling)

export function samplePolyline2D(p, stepM = 2.0) {
  const pts = [];
  for (let q = 0; q + 3 < p.length; q += 2) {
    const ax = p[q], az = p[q + 1], bx = p[q + 2], bz = p[q + 3];
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 0.05) continue;
    const segs = Math.max(1, Math.ceil(len / stepM));
    for (let s = 0; s < segs; s++) {
      if (pts.length && s === 0) continue;
      const t = s / segs;
      pts.push([ax + (bx - ax) * t, az + (bz - az) * t]);
    }
    pts.push([bx, bz]);
  }
  return pts;
}

function pushTri(pos, norm, col, a, b, c, lin) {
  const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
  const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  const nl = Math.hypot(nx, ny, nz);
  if (nl < 1e-7) return;
  nx /= nl; ny /= nl; nz /= nl;
  pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  col.push(lin[0], lin[1], lin[2], lin[0], lin[1], lin[2], lin[0], lin[1], lin[2]);
}

function pushBoxPrism(pos, norm, col, a, b, c, d, lin) {
  pushTri(pos, norm, col, a, b, c, lin);
  pushTri(pos, norm, col, a, c, d, lin);
}

// Compute unit right-hand normals at each vertex of a sampled polyline.
function polylineNormals(pts) {
  const M = pts.length;
  const nx = new Float64Array(M), nz = new Float64Array(M);
  for (let i = 0; i < M; i++) {
    let sx = 0, sz = 0;
    if (i > 0) {
      const dx = pts[i][0] - pts[i - 1][0], dz = pts[i][1] - pts[i - 1][1];
      const l = Math.hypot(dx, dz) || 1;
      sx += -dz / l; sz += dx / l;
    }
    if (i + 1 < M) {
      const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1];
      const l = Math.hypot(dx, dz) || 1;
      sx += -dz / l; sz += dx / l;
    }
    const l = Math.hypot(sx, sz) || 1;
    nx[i] = sx / l; nz[i] = sz / l;
  }
  return { nx, nz };
}

function addPostBox(pos, norm, col, cx, yBot, yTop, cz, halfW, lin) {
  const x0 = cx - halfW, x1 = cx + halfW, z0 = cz - halfW, z1 = cz + halfW;
  const p00 = [x0, yBot, z0], p10 = [x1, yBot, z0], p11 = [x1, yBot, z1], p01 = [x0, yBot, z1];
  const t00 = [x0, yTop, z0], t10 = [x1, yTop, z0], t11 = [x1, yTop, z1], t01 = [x0, yTop, z1];
  pushBoxPrism(pos, norm, col, p01, p11, t11, t01, lin);
  pushBoxPrism(pos, norm, col, p10, p00, t00, t10, lin);
  pushBoxPrism(pos, norm, col, p11, p10, t10, t11, lin);
  pushBoxPrism(pos, norm, col, p00, p01, t01, t00, lin);
  pushBoxPrism(pos, norm, col, t01, t11, t10, t00, lin);
}

/** The ground along a wall, samples 2 m apart, with dips shorter than ~16 m filled: a wall runs level over a gully, but down a hill. */
export function overDips(g, r = 4) {
  const n = g.length, hi = new Float64Array(n), out = new Float64Array(n);
  for (let i = 0; i < n; i++) { let m = -Infinity; for (let k = Math.max(0, i - r); k <= Math.min(n - 1, i + r); k++) m = Math.max(m, g[k]); hi[i] = m; }
  for (let i = 0; i < n; i++) { let m = Infinity; for (let k = Math.max(0, i - r); k <= Math.min(n - 1, i + r); k++) m = Math.min(m, hi[k]); out[i] = Math.min(m, g[i] + 2.5); }
  return out;
}

const GARDEN = ['board', 'brick', 'hedge'];
/** Garden fences (docs/world-contract.md, "Gardens"): [[kind, height cm, x, z, x, z in dm], ...] -> [{ k, h, p }] in metres */
export function gardens(gd) {
  if (!Array.isArray(gd)) return [];
  return gd.filter((r) => Array.isArray(r) && r.length >= 6 && r.length % 2 === 0 && r.every(Number.isFinite) && GARDEN[r[0]] && r[1] > 0).map((r) => ({ k: GARDEN[r[0]], h: r[1] / 100, p: Float32Array.from(r.slice(2), (v) => v / 10) }));
}

/** Which lumps are part of a garden's fence: the laser's grid saw it as a row of bushes. lumps: [x, z, height][] in metres */
export function fenceLumps(lumps, garden) {
  const gone = new Set(), NEAR = 1.3;
  for (const { p, h } of garden || []) for (let q = 0; q + 3 < p.length; q += 2) {
    const x = p[q], z = p[q + 1], dx = p[q + 2] - x, dz = p[q + 3] - z, l = dx * dx + dz * dz || 1e-6;
    for (let i = 0; i < lumps.length; i++) {
      const a = lumps[i][0] - x, b = lumps[i][1] - z, t = Math.max(0, Math.min(1, (a * dx + b * dz) / l));
      if (Math.abs(a - t * dx) < NEAR && Math.abs(b - t * dz) < NEAR && lumps[i][2] < h + 0.5 && Math.hypot(a - t * dx, b - t * dz) < NEAR) gone.add(i);
    }
  }
  return gone;
}

// What a garden's fence is made of is a guess. The shader tells board, brick and stone apart by red against blue (BARRIER in scenemesh.js):
// stone under 1.8 (linear), board up to 4, brick over that
export const BOARDS = [0x8a6f50, 0x7f6a4e, 0x8c6f50, 0x766449, 0x86684a], GARDEN_BRICK = [0x84513c, 0x8a5641, 0x764535];

export function buildBarrierArrays(barriers, groundAt) {
  const stone = { pos: [], norm: [], col: [] };
  const fence = { pos: [], norm: [], col: [] };
  const panel = { pos: [], norm: [], col: [] };          // what fills a tall fence: upright steel pales, or (dark) welded mesh. Drawn by patchPanelMaterial
  const hedge = { pos: [], norm: [], col: [] }, leafy = [];          // leafy: a row per ~2 m of hedge, for the simulator's leaves (sim/hedgerow.js)

  const STONE_BASE = hexToSrgb(0x9b9487);
  const FENCE_WOOD = hexToSrgb(0x7c6a55);
  const FENCE_METAL = hexToSrgb(0x6c757d), MESH_GREEN = hexToSrgb(0x2c4a3a);
  const HEDGE_BASE = hexToSrgb(0x52703a);

  for (let bi = 0; bi < (barriers?.length || 0); bi++) {
    const br = barriers[bi];
    const yard = br.k === 'board' || br.k === 'brick' || br.k === 'crash', pts = samplePolyline2D(br.p, yard ? 3.2 : 2.0);
    if (pts.length < 2) continue;
    const M = pts.length;
    const gs = new Float64Array(M);
    for (let i = 0; i < M; i++) gs[i] = groundAt(pts[i][0], pts[i][1]);
    const ts = yard || br.tight ? gs : overDips(gs);          // what its top follows
    const { nx, nz } = polylineNormals(pts);
    const h = Math.max(0.4, br.h);

    if (br.k === 'crash') {          // steel posts with a beam on either side
      const lin = srgbTripletToLinear(hexToSrgb(0xa3a8aa)), post = srgbTripletToLinear(hexToSrgb(0x7d8385));
      for (let i = 0; i < M; i++) addPostBox(fence.pos, fence.norm, fence.col, pts[i][0], gs[i] - 0.3, gs[i] + h - 0.06, pts[i][1], 0.06, post);
      for (let i = 0; i < M - 1; i++) for (const s of [1, -1]) {
        const [x0, z0, x1, z1] = [...pts[i], ...pts[i + 1]], at = (k, out, up) => (k ? [x1 + nx[i + 1] * out * s, gs[i + 1] + h * up, z1 + nz[i + 1] * out * s] : [x0 + nx[i] * out * s, gs[i] + h * up, z0 + nz[i] * out * s]);
        // outside in the shape of a flat W, top, back
        for (const [a, b] of [[[0.2, 0.6], [0.27, 0.68]], [[0.27, 0.68], [0.2, 0.8]], [[0.2, 0.8], [0.27, 0.92]], [[0.27, 0.92], [0.2, 1]], [[0.2, 1], [0.13, 1]], [[0.13, 1], [0.13, 0.6]], [[0.13, 0.6], [0.2, 0.6]]]) {
          const q = [at(0, ...a), at(1, ...a), at(1, ...b), at(0, ...b)]; if (s < 0) q.reverse(); pushBoxPrism(fence.pos, fence.norm, fence.col, ...q, lin);
        }
      }
    } else if (br.k === 'wall' || yard) {
      const hw = br.k === 'wall' ? 0.2 : br.k === 'brick' ? 0.11 : 0.035, one = yard && (br.k === 'board' ? BOARDS : GARDEN_BRICK), own = one && hexToSrgb(one[Math.floor(hash2(Math.round(pts[0][0]), Math.round(pts[0][1])) * one.length) % one.length]);
      const hVar = hash2(pts[0][0], pts[0][1]);
      for (let i = 0; i < M - 1; i++) {
        const shade = (hash2(pts[i][0] * 0.7, pts[i][1] * 0.7) - 0.5) * 0.06 + (hVar - 0.5) * 0.04;
        const lin = srgbTripletToLinear(own ? own : shiftSrgb(STONE_BASE, shade));
        const x0 = pts[i][0], z0 = pts[i][1], g0 = gs[i], t0 = ts[i];
        const x1 = pts[i + 1][0], z1 = pts[i + 1][1], g1 = gs[i + 1], t1 = ts[i + 1];
        const r0x = nx[i] * hw, r0z = nz[i] * hw, r1x = nx[i + 1] * hw, r1z = nz[i + 1] * hw;

        const br0 = [x0 + r0x, g0 - 0.35, z0 + r0z];
        const br1 = [x1 + r1x, g1 - 0.35, z1 + r1z];
        const tr1 = [x1 + r1x, t1 + h, z1 + r1z];
        const tr0 = [x0 + r0x, t0 + h, z0 + r0z];
        const bl0 = [x0 - r0x, g0 - 0.35, z0 - r0z];
        const bl1 = [x1 - r1x, g1 - 0.35, z1 - r1z];
        const tl1 = [x1 - r1x, t1 + h, z1 - r1z];
        const tl0 = [x0 - r0x, t0 + h, z0 - r0z];

        // Right face, left face, top face
        pushBoxPrism(stone.pos, stone.norm, stone.col, br0, br1, tr1, tr0, lin);
        pushBoxPrism(stone.pos, stone.norm, stone.col, bl1, bl0, tl0, tl1, lin);
        pushBoxPrism(stone.pos, stone.norm, stone.col, tr0, tr1, tl1, tl0, lin);
        if (i === 0) pushBoxPrism(stone.pos, stone.norm, stone.col, bl0, br0, tr0, tl0, lin);
        if (i === M - 2) pushBoxPrism(stone.pos, stone.norm, stone.col, br1, bl1, tl1, tr1, lin);
      }
    } else if (br.k === 'fence') {
      const tall = h >= 1.8, meshed = tall && (h < 2.15 || h >= 2.6), base = !tall ? FENCE_WOOD : meshed ? MESH_GREEN : FENCE_METAL;          // which of the two is a guess, by height alone so a fence stays the same past the spot's edge
      const linPost = srgbTripletToLinear(shiftSrgb(base, -0.04));
      const linRail = srgbTripletToLinear(shiftSrgb(base, 0.03));
      for (let i = 0; i < M; i++) {
        addPostBox(fence.pos, fence.norm, fence.col, pts[i][0], gs[i] - 0.3, ts[i] + h, pts[i][1], 0.055, linPost);
      }
      const railFracs = meshed ? [0.03, 0.98] : tall ? [0.14, 0.86] : h >= 1.5 ? [0.28, 0.6, 0.9] : [0.45, 0.88];
      const rh = 0.045, rw = 0.035;
      for (let i = 0; i < M - 1; i++) {
        const x0 = pts[i][0], z0 = pts[i][1], g0 = gs[i], t0 = ts[i];
        const x1 = pts[i + 1][0], z1 = pts[i + 1][1], g1 = gs[i + 1], t1 = ts[i + 1];
        const rx = nx[i] * rw, rz = nz[i] * rw;
        if (tall) {
          const lin = srgbTripletToLinear(meshed ? MESH_GREEN : hexToSrgb(0x8f979c)), top = meshed ? 0.98 : 1.02;
          pushBoxPrism(panel.pos, panel.norm, panel.col, [x0, g0 + 0.04, z0], [x1, g1 + 0.04, z1], [x1, t1 + h * top, z1], [x0, t0 + h * top, z0], lin);
        }
        for (const f of railFracs) {
          const y0 = t0 + h * f, y1 = t1 + h * f;
          const br0 = [x0 + rx, y0 - rh, z0 + rz], br1 = [x1 + rx, y1 - rh, z1 + rz];
          const tr1 = [x1 + rx, y1 + rh, z1 + rz], tr0 = [x0 + rx, y0 + rh, z0 + rz];
          const bl0 = [x0 - rx, y0 - rh, z0 - rz], bl1 = [x1 - rx, y1 - rh, z1 - rz];
          const tl1 = [x1 - rx, y1 + rh, z1 - rz], tl0 = [x0 - rx, y0 + rh, z0 - rz];
          pushBoxPrism(fence.pos, fence.norm, fence.col, br0, br1, tr1, tr0, linRail);
          pushBoxPrism(fence.pos, fence.norm, fence.col, bl1, bl0, tl0, tl1, linRail);
          pushBoxPrism(fence.pos, fence.norm, fence.col, tr0, tr1, tl1, tl0, linRail);
        }
      }
    } else {
      // Hedge: lumpy organic flat-shaded 5-point profile strip following ground every ~2 m
      const hw = Math.max(0.4, Math.min(0.85, h * 0.35));
      const lump = (px, py, pz) => 1 + 0.14 * Math.sin(px * 1.9 + pz * 1.5) * Math.cos(py * 2.3 + px * 0.8);
      const prof = new Array(M);
      for (let i = 0; i < M; i++) {
        const x = pts[i][0], z = pts[i][1], g = gs[i];
        const rx = nx[i] * hw, rz = nz[i] * hw;
        const lpR = lump(x + rx, g + h * 0.7, z + rz);
        const lpT = lump(x, g + h, z);
        const lpL = lump(x - rx, g + h * 0.7, z - rz);
        prof[i] = [
          [x + rx * 0.9, g - 0.3, z + rz * 0.9],                                   // 0: bottom-right
          [x + rx * lpR, g + h * 0.74 * (0.92 + 0.08 * lpR), z + rz * lpR],       // 1: shoulder-right
          [x + rx * 0.12 * (lpT - 1), g + h * lpT, z + rz * 0.12 * (lpT - 1)],    // 2: crown ridge
          [x - rx * lpL, g + h * 0.74 * (0.92 + 0.08 * lpL), z - rz * lpL],       // 3: shoulder-left
          [x - rx * 0.9, g - 0.3, z - rz * 0.9],                                   // 4: bottom-left
        ];
      }
      for (let i = 0; i < M - 1; i++) {
        const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1];
        leafy.push((pts[i][0] + pts[i + 1][0]) / 2, (gs[i] + gs[i + 1]) / 2, (pts[i][1] + pts[i + 1][1]) / 2, Math.atan2(dx, dz), Math.hypot(dx, dz), hw, h);
        const shade = (hash2(pts[i][0], pts[i][1]) - 0.5) * 0.08;
        const lin = srgbTripletToLinear(shiftSrgb(HEDGE_BASE, shade, 0, -0.01));
        const a = prof[i], b = prof[i + 1];
        for (let s = 0; s < 4; s++) {
          pushBoxPrism(hedge.pos, hedge.norm, hedge.col, a[s], b[s], b[s + 1], a[s + 1], lin);
        }
        if (i === 0) {
          pushTri(hedge.pos, hedge.norm, hedge.col, a[4], a[0], a[2], lin);
          pushTri(hedge.pos, hedge.norm, hedge.col, a[0], a[1], a[2], lin);
          pushTri(hedge.pos, hedge.norm, hedge.col, a[4], a[2], a[3], lin);
        }
        if (i === M - 2) {
          pushTri(hedge.pos, hedge.norm, hedge.col, b[0], b[4], b[2], lin);
          pushTri(hedge.pos, hedge.norm, hedge.col, b[1], b[0], b[2], lin);
          pushTri(hedge.pos, hedge.norm, hedge.col, b[2], b[4], b[3], lin);
        }
      }
    }
  }

  const pack = (o) => ({
    vertexCount: o.pos.length / 3,
    position: new Float32Array(o.pos),
    normal: new Float32Array(o.norm),
    color: new Float32Array(o.col),
  });
  return { stone: pack(stone), fence: pack(fence), panel: pack(panel), hedge: pack(hedge), leafy: new Float32Array(leafy) };
}

export const PYLON_LEVELS = [          // a British double-circuit pylon: splayed feet, a slim body from half way up
  { y: -0.02, w: 0.084 },
  { y: 0.13, w: 0.066 },
  { y: 0.26, w: 0.051 },
  { y: 0.37, w: 0.040 },
  { y: 0.46, w: 0.0315 },
  { y: 0.54, w: 0.026 },
  { y: 0.62, w: 0.0235 },
  { y: 0.70, w: 0.0215 },
  { y: 0.78, w: 0.0195 },
  { y: 0.86, w: 0.0175 },
  { y: 0.93, w: 0.0145 },
];
const pylonWidth = (y) => { let k = 0; while (k < PYLON_LEVELS.length - 2 && PYLON_LEVELS[k + 1].y < y) k++; const a = PYLON_LEVELS[k], b = PYLON_LEVELS[k + 1]; return Math.max(0.008, a.w + ((b.w - a.w) * (y - a.y)) / (b.y - a.y)); };

// Both the mesh and the flight model use the ends of these struts.
export function powerArms(t) {
  const c = Math.cos(t.a), s = Math.sin(t.a);
  const point = (w, h, along = 0) => [t.x - s * w + c * along, t.y + h, t.z + c * w + s * along];
  const parts = [];
  for (const [h, w] of t.arms || []) {
    const lattice = t.k === 'tower', y = Math.min(t.h * 0.985, h + (lattice ? Math.max(1.2, Math.min(3, t.h * 0.055)) : 0.25));
    if (!lattice || !w) {
      if (w) parts.push([point(-w, y), point(w, y)]);
      for (const d of w ? [-w, w] : [0]) { const tip = point(d, y); parts.push([tip, point(d, h)]); if (w) parts.push([point(0, y - w * 0.3), tip]); }
      continue;
    }
    // each arm a long pyramid lying on its side: two chords level with its tip, two coming down to it, struts between; the insulator hangs from the tip
    const r = pylonWidth(y / t.h) * t.h, rise = Math.min(w * 0.36, t.h * 0.995 - y), R = pylonWidth((y + rise) / t.h) * t.h;
    for (const s of [-1, 1]) {
      const tip = point(s * w, y), low = (k, x) => point(s * (r + (w - r) * k), y, x * r * (1 - k)), top = (k, x) => point(s * (R + (w - R) * k), y + rise * (1 - k), x * R * (1 - k));
      parts.push([tip, point(s * w, h)]);
      for (const x of [-1, 1]) parts.push([low(0, x), tip], [top(0, x), tip], [low(0, x), top(0.33, x)], [low(0.33, x), top(0.33, x)], [low(0.33, x), top(0.66, x)]);
      parts.push([low(0.33, -1), low(0.33, 1)], [low(0, -1), low(0.33, 1)]);
    }
  }
  return parts;
}

// ---------- power cables preparation (measured vs est, segment endpoints + cumulative polyline distances)

export function buildCableSegments(cables) {
  const solidPos = [];
  const estPos = [];
  const estDist = [];

  for (const c of cables || []) {
    const p = c.p;
    let dist = 0;
    const dst = c.est ? estPos : solidPos;
    for (let i = 0; i + 5 < p.length; i += 3) {
      const ax = p[i], ay = p[i + 1], az = p[i + 2];
      const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
      const segLen = Math.hypot(bx - ax, by - ay, bz - az);
      if (segLen < 1e-4) continue;
      dst.push(ax, ay, az, bx, by, bz);
      if (c.est) {
        estDist.push(dist, dist + segLen);
        dist += segLen;
      }
    }
  }
  return {
    solidPositions: new Float32Array(solidPos),
    estPositions: new Float32Array(estPos),
    estDistances: new Float32Array(estDist),
  };
}

// ---------- fast building raycaster (per-building AABB + exact Möller–Trumbore triangle hit)

function rayIntersectsBox(ox, oy, oz, invDx, invDy, invDz, near, far, box) {
  let t1 = (box[0] - ox) * invDx, t2 = (box[3] - ox) * invDx;
  let tmin = Math.min(t1, t2), tmax = Math.max(t1, t2);
  t1 = (box[1] - oy) * invDy; t2 = (box[4] - oy) * invDy;
  tmin = Math.max(tmin, Math.min(t1, t2));
  tmax = Math.min(tmax, Math.max(t1, t2));
  t1 = (box[2] - oz) * invDz; t2 = (box[5] - oz) * invDz;
  tmin = Math.max(tmin, Math.min(t1, t2));
  tmax = Math.min(tmax, Math.max(t1, t2));
  return tmax >= Math.max(near, tmin) && tmin <= far;
}

function rayHitsTriRange(ox, oy, oz, dx, dy, dz, near, far, pos, triStart, triEnd) {
  const EPS = 1e-7;
  for (let t = triStart; t < triEnd; t++) {
    const i = t * 9;
    const v0x = pos[i], v0y = pos[i + 1], v0z = pos[i + 2];
    const e1x = pos[i + 3] - v0x, e1y = pos[i + 4] - v0y, e1z = pos[i + 5] - v0z;
    const e2x = pos[i + 6] - v0x, e2y = pos[i + 7] - v0y, e2z = pos[i + 8] - v0z;
    const px = dy * e2z - dz * e2y;
    const py = dz * e2x - dx * e2z;
    const pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < EPS) continue;
    const invDet = 1 / det;
    const tx = ox - v0x, ty = oy - v0y, tz = oz - v0z;
    const u = (tx * px + ty * py + tz * pz) * invDet;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * invDet;
    if (v < 0 || u + v > 1) continue;
    const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (dist >= near && dist <= far) return true;
  }
  return false;
}

// Returns array of building IDs intersected by ray (origin + t * dir, t in [near, far]).
export function rayHitsBuildings(origin, dir, near, far, collider) {
  if (!collider || !collider.count || far <= near) return [];
  const ox = origin.x, oy = origin.y, oz = origin.z;
  const dx = dir.x, dy = dir.y, dz = dir.z;
  const invDx = dx === 0 ? 1e30 : 1 / dx;
  const invDy = dy === 0 ? 1e30 : 1 / dy;
  const invDz = dz === 0 ? 1e30 : 1 / dz;
  const { count, boxes, roofPos, roofRanges, wallPos, wallRanges } = collider;
  const hits = [];
  for (let bi = 0; bi < count; bi++) {
    const box = boxes[bi];
    if (!box) continue;
    if (!rayIntersectsBox(ox, oy, oz, invDx, invDy, invDz, near, far, box)) continue;
    const hitRoof = roofPos && rayHitsTriRange(ox, oy, oz, dx, dy, dz, near, far, roofPos, roofRanges[bi * 2], roofRanges[bi * 2 + 1]);
    if (hitRoof) { hits.push(bi); continue; }
    const hitWall = wallPos && rayHitsTriRange(ox, oy, oz, dx, dy, dz, near, far, wallPos, wallRanges[bi * 2], wallRanges[bi * 2 + 1]);
    if (hitWall) hits.push(bi);
  }
  return hits;
}

export function buildBuildingCollider(roofArrays, wallArrays, count) {
  const boxes = new Array(count);
  for (let i = 0; i < count; i++) {
    const rb = roofArrays?.bBoxes?.[i];
    const wb = wallArrays?.bBoxes?.[i];
    if (rb && wb) {
      boxes[i] = [
        Math.min(rb[0], wb[0]), Math.min(rb[1], wb[1]), Math.min(rb[2], wb[2]),
        Math.max(rb[3], wb[3]), Math.max(rb[4], wb[4]), Math.max(rb[5], wb[5]),
      ];
    } else {
      boxes[i] = rb || wb || null;
    }
  }
  return {
    count,
    boxes,
    roofPos: roofArrays?.position || null,
    roofRanges: roofArrays?.triRanges || null,
    wallPos: wallArrays?.position || null,
    wallRanges: wallArrays?.triRanges || null,
  };
}
