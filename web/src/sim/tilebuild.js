// One square of the world (docs/world-contract.md) -> everything the page needs, as plain arrays: ground, roofs, walls,
// fences, bridges, water, trees and what the quad hits. Runs in tile.worker.js so flying never waits for it. Pure.
// Axes: metres from the square's middle, y above sea level.
import { TANK_PARTS } from '../tanks.js';
import { blockers } from './shadeground.js';
import { astride, carPlace, carShell, cleared, findCars, isSurf, byWater, realCar } from './cars.js';
import { marks } from './tour.js';
import { radioCells } from './wideradio.js';
import { rooted, PYLON_LEVELS, powerArms, parseScene, buildRoofArrays, buildWallArrays, buildBarrierArrays, fenceLumps, buildBridgeArrays, buildCableSegments, sceneTreeDimensions, buildingCentroid, buildingAnchors } from '../scene3d.js';
import { bridgeSpans, pokes } from '../spans.js';
import { quayFloor, quayTops } from '../quayfloor.js';
import { stationBoxes, stationThings } from './stations.js';
import { waterLevels, waterArrays } from '../waterarrays.js';
import { LEVELS, coarser, sorted } from './meshlod.js';
import { SimWorld } from './world.js';
import { heightOn } from './atlas.js';
import { flat } from './flat.js';
import { outside, facesOutside, cablesOutside } from './cutout.js';
import { balance, carLumps, fillBays, layBays } from './bays.js';
import { drives, markDrives } from './drives.js';
import { lowWalls } from '../lowwalls.js';
import { offRails, deckTops, overDecks, liftRoads, stayUp, lowDecks } from './deckroads.js';
import { lampBoxes, lampsAlong, withRoom } from './lamps.js';
import { streetThings } from './streetthings.js';
import { readNames } from './streetnames.js';
import { grassy, hardCourt, pitches, within } from './pitches.js';
import { forecourts, shopping, squares } from '../shopfronts.js';
import { behindKerb, strokes, hardCells, greenPark, carRoom, DRIVE, FLOOR, PARK, RAIL, RAILS, WALK } from './roads.js';

const RES = 2, HIGH_DECK_M = 10, LUMP_W = 1.8;

/** The ground (g, metres, changed in place) lowered under and beside the water, as far as this square knows of any.
 *  Next door may have a river where this one has none: scripts/water_borders.mjs finds what the border needs (key `dip`).
 *  @returns {{cls: Uint8Array, cg: Float32Array, level: Float32Array|null, step: number}} water cells, ground per cell before, water level, metres between the points of g */
export function dipped(g, gn, size, water) {
  const half = size / 2, n = Math.round(size / RES);
  const cls = new Uint8Array(n * n), cg = new Float32Array(n * n);
  for (let q = 0; q + 2 < (water?.length || 0); q += 3) cls.fill(1, water[q] * n + water[q + 1], water[q] * n + water[q + 1] + water[q + 2]);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) cg[i * n + j] = heightOn(g, gn, size, (j + 0.5) * RES - half, (i + 0.5) * RES - half);
  const level = waterLevels(cls, cg, n), step = size / (gn - 1), cells = step / RES;
  if (level) for (let i = 0; i < gn; i++) for (let j = 0; j < gn; j++) {
    let lo = Infinity;
    for (let a = Math.max(0, Math.floor((i - 0.7) * cells)); a < Math.min(n, (i + 0.7) * cells); a++) for (let b = Math.max(0, Math.floor((j - 0.7) * cells)); b < Math.min(n, (j + 0.7) * cells); b++) if (level[a * n + b] < lo) lo = level[a * n + b];
    if (lo < Infinity) g[i * gn + j] = Math.min(g[i * gn + j], lo - (cls[Math.min(n - 1, Math.floor(i * cells)) * n + Math.min(n - 1, Math.floor(j * cells))] ? 0.45 : 0.15));
  }
  return { cls, cg, level, step };
}

/**
 * raw: the square's file; uv: Atlas.picture().uv; hole: the spot's own square in this one's axes [x0, z0, x1, z1] or
 * null: what stands in there is drawn from the spot's scene.
 */
// parts that aren't cut into small faces: cut along the spot's edge instead of face by face
const WHOLE = new Set([...TANK_PARTS, 'canopy', 'seats', 'jetty', 'hull', 'cabin', 'green', 'blue', 'white', 'red', 'rust', 'ashlar', 'granite', 'shell', 'quay', 'timber', 'platform', 'edge', 'cover']);

/** Is there a road for cars here (walk: or a path)? To the nearest 3 m or so, for the side of a house that has the front door, and for shops */
export function streets(rd) {
  const on = new Set(), paths = new Set(), cell = (x, z) => Math.floor(x / 3) * 4096 + Math.floor(z / 3);
  for (const [kind, , , ...p] of rd || []) if (kind === 0 || kind === 1 || kind === 3) for (let q = 0; q + 3 < p.length; q += 2) {
    const [x0, z0, x1, z1] = [p[q] / 10, p[q + 1] / 10, p[q + 2] / 10, p[q + 3] / 10], n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 2));
    for (let k = 0; k <= n; k++) (kind === 3 ? paths : on).add(cell(x0 + ((x1 - x0) * k) / n, z0 + ((z1 - z0) * k) / n));
  }
  return on.size + paths.size ? (x, z, walk) => on.has(cell(x, z)) || (walk === true && paths.has(cell(x, z))) : null;
}

export function buildTile(raw, { uv, hole = null, rgb = null }) {
  const got = parseScene(raw);
  if (!got.ok) throw new Error(got.error);
  const s = got.scene, size = s.sizeM, half = size / 2, n = Math.round(size / RES), gn = Math.round(Math.sqrt(raw.g.length));
  const g = Float32Array.from(raw.g, (v) => v / 100);
  if (gn < 2 || gn * gn !== g.length || !g.every(Number.isFinite)) throw new Error('broken ground');      // never into the physics
  const inHole = (x, z, m = 0) => hole && x > hole[0] - m && x < hole[2] + m && z > hole[1] - m && z < hole[3] + m;
  const U = (x, z) => uv[0] + uv[1] * x + uv[2] * z, V = (x, z) => uv[3] + uv[4] * x + uv[5] * z;

  // water first: the ground dips under it, along the border as deep as it does next door
  const { cls, cg, level, step } = dipped(g, gn, size, raw.water);
  for (let q = 0; q + 1 < (raw.dip?.length || 0); q += 2) if (raw.dip[q] < g.length) g[raw.dip[q]] = Math.min(g[raw.dip[q]], raw.dip[q + 1] / 100);
  // what stands here stands on the quay where there is one; houses reach down to the ground under it
  const quay = quayTops(s.br), paved = quayFloor(quay), earthAt = (x, z) => heightOn(g, gn, size, x, z), groundAt = (x, z) => Math.max(earthAt(x, z), paved(x, z));
  const lowAlong = (x0, z0, x1, z1) => { let lo = Infinity; const k = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / step)); for (let q = 0; q <= k; q++) lo = Math.min(lo, earthAt(x0 + ((x1 - x0) * q) / k, z0 + ((z1 - z0) * q) / k)); return lo; };

  // ground, with a skirt down its sides: a neighbour that isn't there yet, or is coarser, never shows as a crack
  const N = gn * gn, rim = 4 * (gn - 1), position = new Float32Array((N + rim * 2) * 3), normal = new Float32Array((N + rim * 2) * 3), tuv = new Float32Array((N + rim * 2) * 2);
  const put = (k, x, y, z, nx, ny, nz) => { position.set([x, y, z], k * 3); normal.set([nx, ny, nz], k * 3); tuv[k * 2] = U(x, z); tuv[k * 2 + 1] = V(x, z); };
  const slope = (i, j) => { const a = g[i * gn + Math.max(0, j - 1)], b = g[i * gn + Math.min(gn - 1, j + 1)], c = g[Math.max(0, i - 1) * gn + j], d = g[Math.min(gn - 1, i + 1) * gn + j], sx = j && j < gn - 1 ? 2 : 1, sz = i && i < gn - 1 ? 2 : 1, x = (a - b) / (sx * step), z = (c - d) / (sz * step), l = Math.hypot(x, 1, z); return [x / l, 1 / l, z / l]; };
  for (let i = 0; i < gn; i++) for (let j = 0; j < gn; j++) put(i * gn + j, j * step - half, g[i * gn + j], i * step - half, ...slope(i, j));
  const index = [];
  for (let i = 0; i < gn - 1; i++) for (let j = 0; j < gn - 1; j++) {
    const a = i * gn + j, x = j * step - half, z = i * step - half;
    if (hole && x >= hole[0] && x + step <= hole[2] && z >= hole[1] && z + step <= hole[3]) continue;
    index.push(a, a + gn, a + 1, a + 1, a + gn, a + gn + 1);
  }
  const edge = [];
  for (let j = 0; j < gn - 1; j++) edge.push([0, j]);
  for (let i = 0; i < gn - 1; i++) edge.push([i, gn - 1]);
  for (let j = gn - 1; j > 0; j--) edge.push([gn - 1, j]);
  for (let i = gn - 1; i > 0; i--) edge.push([i, 0]);
  edge.forEach(([i, j], q) => {
    const k = i * gn + j, x = j * step - half, z = i * step - half, t = N + q * 2, u = N + ((q + 1) % rim) * 2;
    put(t, x, g[k], z, 0, 1, 0); put(t + 1, x, g[k] - 25, z, 0, 1, 0);
    index.push(t, u, t + 1, u, u + 1, t + 1);
  });
  // the same land in bigger triangles for further off. Not where a shore must stay where it is, nor round the spot
  const ground = { position, normal, uv: tuv, index: new Uint32Array(index), steps: null }, less = !hole && !level && gn > 5 && coarser(g, gn, LEVELS.slice(1).map((l) => l[2]));
  if (less) {
    const lists = [index], skirt = [];
    for (let q = 0; q < rim; q += 4) { const t = N + q * 2, u = N + ((q + 4) % rim) * 2; skirt.push(t, u, t + 1, u, u + 1, t + 1); }
    LEVELS.slice(1).forEach((l, k) => lists.push(l[2] ? [...less[k], ...skirt] : null));
    let at = 0; ground.steps = []; const all = []; for (const l of lists) { if (l) { all.push(l); ground.steps.push([at, l.length]); at += l.length; } else ground.steps.push(ground.steps[0]); }
    ground.index = new Uint32Array(at); at = 0; for (const l of all) { ground.index.set(l, at); at += l.length; }
  }

  // buildings: the spot draws what stands in its square, this one the rest
  const reaches = (b) => { let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity; for (let q = 0; q < b.v.length; q += 3) { x0 = Math.min(x0, b.v[q]); x1 = Math.max(x1, b.v[q]); z0 = Math.min(z0, b.v[q + 2]); z1 = Math.max(z1, b.v[q + 2]); } return x1 > hole[0] && x0 < hole[2] && z1 > hole[1] && z0 < hole[3]; };
  for (const b of s.b) if (b.piece) { b.rim = { x: [-half, half], z: [-half, half] }; if (!b.walled) b.cut = b.rim; }       // the neighbours have the other pieces
  const street = streets(raw.rd), town = shopping(s.b), paving = forecourts(s.b, street, town);          // before the spot's own go: it has no ground pictures of its own
  if (hole) { const all = buildingAnchors(s.b).map((a) => [...a]); s.b.forEach((b, k) => { b.seed = all[k]; }); }      // what's cut off keeps its colours
  if (hole) s.b = s.b.flatMap((b) => (reaches(b) ? outside(b, hole) : [b]));
  const at = { n, res: RES, half }, roofs = buildRoofArrays(s.b, at), walls = buildWallArrays(s.b, lowAlong, { ...at, street });
  for (let k = 0; k < roofs.vertexCount; k++) { const x = roofs.position[k * 3], z = roofs.position[k * 3 + 2]; roofs.uv[k * 2] = U(x, z); roofs.uv[k * 2 + 1] = V(x, z); }

  // fences and walls, broken where they run into the spot's square
  const bar = [];
  for (const b of s.bar) { let p = []; const end = () => { if (p.length > 2) bar.push({ ...b, p }); p = []; }; for (let q = 0; q < b.p.length; q += 2) if (inHole(b.p[q], b.p[q + 1])) end(); else p.push(b.p[q], b.p[q + 1]); end(); }
  // the gardens' fences are long straight pieces: cut to the metre where the spot begins
  for (const b of s.garden) { let p = []; const end = () => { if (p.length > 2) bar.push({ ...b, p: [...p.slice(0, 2), ...p.slice(-2)] }); p = []; }; for (let q = 0; q + 3 < b.p.length; q += 2) { const [x, z, u, v] = b.p.slice(q, q + 4), l = Math.max(1, Math.ceil(Math.hypot(u - x, v - z))); for (let i = 0; i <= l; i++) { const c = x + ((u - x) * i) / l, d = z + ((v - z) * i) / l; if (inHole(c, d)) end(); else p.push(c, d); } end(); } }

  const bridges = {}, kinds = {};
  for (const r of s.br) {
    if (hole && WHOLE.has(r.k)) { const d = facesOutside(r, hole); d.k = r.k; if (d.f.length) (kinds[r.k] ||= []).push(d); continue; }
    const keep = [];
    for (let q = 0; q < r.f.length; q += 3) { const c = [0, 2].map((o) => (r.v[r.f[q] * 3 + o] + r.v[r.f[q + 1] * 3 + o] + r.v[r.f[q + 2] * 3 + o]) / 3); if (!inHole(...c)) keep.push(r.f[q], r.f[q + 1], r.f[q + 2]); }
    if (!keep.length) continue;
    const up = []; for (let q = 0; q < r.v.length; q += 3) up.push(r.v[q + 1] - groundAt(r.v[q], r.v[q + 2]));
    const k = r.k === 'deck' && up.sort((a, b) => a - b)[up.length >> 1] > HIGH_DECK_M ? 'plain' : r.k;
    (kinds[k] ||= []).push({ k: r.k, v: r.v, f: keep });
  }
  for (const [k, parts] of Object.entries(kinds)) { const d = (bridges[k] = buildBridgeArrays(parts, at)); for (let q = 0; q < d.vertexCount; q++) { const x = d.position[q * 3], z = d.position[q * 3 + 2]; d.uv[q * 2] = U(x, z); d.uv[q * 2 + 1] = V(x, z); } }

  const wl = level && level.slice();
  const cut = wl && hole ? new Uint8Array(n * n) : null;          // the spot draws that part. Not a shore: the water goes on there
  if (cut) for (let k = 0; k < n * n; k++) if (inHole((k % n + 0.5) * RES - half, (Math.floor(k / n) + 0.5) * RES - half, -1)) cut[k] = 1;
  const water = wl ? waterArrays(cls, wl, n, RES, half, { cut, beyond: raw.sb, land: (x, z) => heightOn(g, gn, size, x, z) }) : null;
  if (cut) for (let k = 0; k < n * n; k++) if (cut[k]) { cls[k] = 0; wl[k] = NaN; }

  const brush = new Set(); for (let q = 0; q + 2 < (raw.bush?.length || 0); q += 3) if (raw.bush[q + 2] > 6 && raw.bush[q + 2] < 50) brush.add(raw.bush[q + 1] * n + raw.bush[q]);
  rooted(s.trees, (x, z) => { const i = Math.floor((x + half) / RES); return i >= 0 && i < n && brush.has(Math.floor((z + half) / RES) * n + i); }, s.bar);
  const spans = bridgeSpans(s, n, RES, half), poke = (x, z, h) => { const i = Math.floor((z + half) / RES), j = Math.floor((x + half) / RES); return spans && i >= 0 && j >= 0 && i < n && j < n && pokes(spans, i * n + j, groundAt(x, z), h); };
  const trees = [], hits = [];
  for (const t of s.trees) {
    if (inHole(t.x, t.z) || poke(t.x, t.z, t.h)) continue;
    const { h, r, c } = sceneTreeDimensions(t), y = groundAt(t.x, t.z), under = Math.min(c, h - 1);
    trees.push(t.x, y, t.z, h, r, under, t.kind ? 1 : 0);
    hits.push({ x: t.x, z: t.z, g: y, r, y0: y + under, y1: y + h, thick: Math.max(0.07, h / 56), fir: Boolean(t.kind) });
  }
  const bushes = [], boxes = [], lumps = [], parked = [], spots = [], own = [];
  for (let q = 0; q + 2 < (raw.bush?.length || 0); q += 3) {
    const x = (raw.bush[q] + 0.5) * RES - half, z = (raw.bush[q + 1] + 0.5) * RES - half;
    if (poke(x, z, raw.bush[q + 2] / 10)) continue;
    if (!inHole(x, z)) { lumps.push([x, z, raw.bush[q + 2] / 10]); own.push(spots.length); }
    spots.push([x, z, raw.bush[q + 2] / 10]);          // with the ones in the hole: the bays of a car park on its edge must fit them too
  }
  const low = new Set();
  for (let q = 0; q + 2 < (s.low?.length || 0); q += 3) {
    const j = Math.floor((s.low[q] + half) / RES), i = Math.floor((s.low[q + 1] + half) / RES), x = (j + 0.5) * RES - half, z = (i + 0.5) * RES - half;
    if (low.has(i * n + j)) continue; low.add(i * n + j);
    if (poke(x, z, s.low[q + 2])) continue;
    if (!inHole(x, z)) { lumps.push([x, z, s.low[q + 2]]); own.push(spots.length); }
    spots.push([x, z, s.low[q + 2]]);
  }
  const cars = [];
  const top = deckTops(s.br.some((r) => r.k === 'deck') ? s.br : null), every = strokes(raw.rd);
  // the picture with the mapped roads in it made grey
  const greyed = rgb && every.some((r) => r.kind === PARK) && balance((x, z) => rgb(U(x, z), V(x, z)), onRoads(every, n, size));
  const all = every.filter((r) => r.kind !== PARK || !greyed || !greenPark(r, size, greyed));
  const drive = (r) => r.kind < 3, track = (r) => r.kind === RAIL, decky = s.br.some((r) => r.k === 'deck'), mapped_ = decky ? offRails(strokes(raw.bd), RAIL) : [];
  const [upRoad, upRail] = [drive, track].map((sort) => (decky ? stayUp(all.filter(sort), mapped_.filter(sort), top, groundAt) : { low: all.filter(sort), over: [], feet: [] }));
  if (decky && upRail.low.length) { const more = liftRoads(upRail.low, top, groundAt, size, 0.8); upRail.low = more.low; upRail.over.push(...more.over); upRail.feet.push(...more.feet); }          // onto the foot of a bridge that is mapped in the next square
  const tight = decky ? lowDecks(upRail.low, top, groundAt) : [];
  const lift = decky ? liftRoads(upRoad.low, top, groundAt, size) : { low: upRoad.low, over: [], feet: [] }, roads = [...lift.low, ...upRail.low, ...all.filter((r) => !drive(r) && !track(r))], hard = hardCells(roads, n, size), fields = pitches(raw.pt).filter((p) => !hardCourt(p) || !rgb || !grassy(p, size, (x, z) => rgb(U(x, z), V(x, z))));
  const courts = fields.filter(hardCourt);
  if (courts.length) for (let k = 0; k < n * n; k++) if (!hard[k]) { const x = (k % n + 0.5) * RES - half, z = (Math.floor(k / n) + 0.5) * RES - half; if (courts.some((p) => within(p, x, z))) hard[k] = 1; }
  // the picture, with the tarmac in it made grey
  const lit = new Set(spots.map(([x, z]) => Math.floor((z + half) / RES) * n + Math.floor((x + half) / RES))), tar = [];
  const central = rgb && s.b.length > 30 && [-120, -40, 40, 120].some((x) => [-120, -40, 40, 120].some((z) => town(x, z) || town(x + 39, z) || town(x, z + 39) || town(x + 39, z + 39)));
  if (rgb && (spots.length || central)) for (let k = 0; k < n * n; k += 3) if (hard[k] === 1 && !lit.has(k)) tar.push([(k % n + 0.5) * RES - half, (Math.floor(k / n) + 0.5) * RES - half]);
  const shade = rgb && balance((x, z) => rgb(U(x, z), V(x, z)), tar);
  const done = new Set(), stood = [];
  for (const r of roads) if (r.kind === PARK) {
    const fit = shade ? carLumps(r.p, spots, RES, shade).filter((k) => !done.has(k)) : [];
    r.bays = layBays(r.p, fit.map((k) => spots[k]), roads);
    if (!shade || !r.bays.length) continue;
    const { cars: got, used } = fillBays(r.bays, spots, fit, RES);
    // on the edge of the spot: the side the car's middle is on draws it (homeLumps in country.js), if it can see any of it
    stood.push(...got.filter((c) => !inHole(c[0], c[1]) || !c.from.some((k) => inHole(spots[k][0], spots[k][1])))); for (const k of used) done.add(k);
  }
  const shut = blockers(s), fence = fenceLumps(lumps, s.garden), left = [...lumps.keys()].filter((k) => !fence.has(k) && !done.has(own[k]) && !fields.some((f) => within(f, lumps[k][0], lumps[k][1], 1.5))), mapped = roads.some((r) => r.kind !== DRIVE) && carPlace({ room: carRoom(roads, size), near: carRoom(roads, size, 5), reach: carRoom(roads, size, 25), walls: shut.walls, bars: s.bar, paths: roads.filter((r) => r.kind === RAIL || r.kind === WALK) }), found = shade ? findCars(left.map((k) => lumps[k]), RES, shade, mapped || null) : { cars: [], rest: left.keys(), walls: [] };
  found.rest = [...found.rest].map((k) => left[k]);
  const bars = buildBarrierArrays([...lowWalls(bar, s.br, groundAt), ...found.walls.map((w) => ({ k: 'wall', ...w }))], groundAt);          // with the walls the map doesn't have
  found.cars = [...found.cars, ...stood].filter(([x, z]) => hard[Math.min(n - 1, Math.max(0, Math.floor((z + half) / RES))) * n + Math.min(n - 1, Math.max(0, Math.floor((x + half) / RES)))] !== RAILS);       // nobody parks on the railway
  if (s.bar.length || s.garden.length) found.cars = found.cars.filter((c) => !astride(c, s.bar) && !astride(c, s.garden));
  const cell = (x, z) => { const i = Math.floor((z + half) / RES), j = Math.floor((x + half) / RES); return i >= 0 && j >= 0 && i < n && j < n ? i * n + j : -1; };
  const inWater = (x, z) => { const k = level ? cell(x, z) : -1; return k >= 0 && level[k] === level[k]; }, wet = byWater(inWater);
  const decks = offRails([...strokes(raw.bd), ...upRoad.over, ...upRail.over, ...lift.over], RAIL), over = decks.length ? overDecks(decks.filter((r) => r.kind < 3 || r.kind === RAIL), top, (x, z) => (inWater(x, z) ? NaN : groundAt(x, z)), size / 2) : [];
  const seen = rgb && ((x, z) => rgb(U(x, z), V(x, z)));
  if (found.cars.length) {
    const at = { wet: inWater, under: (x, z) => Boolean(spans?.has(cell(x, z))), low: decks.length ? (x, z) => top(x, z) - groundAt(x, z) < 3.5 : null, room: carRoom(roads, size), ground: groundAt };
    found.cars = found.cars.filter((c) => realCar(c, at) && !s.byTank?.(c[0], c[1]) && !(seen && !at.room(c[0], c[1]) && cleared(c[0], c[1], seen, half)));
  }
  const shrubs = []; for (const k of found.rest) { const [x, z, h] = lumps[k]; if (rgb && level && isSurf(x, z, groundAt(x, z), rgb(U(x, z), V(x, z)), wet)) continue; if (seen && cleared(x, z, seen, half)) continue; shrubs.push([x, z, h]); }
  behindKerb(roads, shrubs, shut.walls).forEach((at, i) => { if (at) bushes.push(at[0], groundAt(...at), at[1], shrubs[i][2]); });
  for (const [x, z, yaw, l, w, h] of found.cars) { const y = groundAt(x, z), c = Math.cos(yaw), d = Math.sin(yaw), slope = Math.atan2(groundAt(x + c * 1.4, z + d * 1.4) - groundAt(x - c * 1.4, z - d * 1.4), 2.8); cars.push(x, y, z, yaw, l, w, h, slope); carShell([x, z, yaw, l, w, h], y, slope, parked); }
  for (let q = 0; q + 2 < (s.blk?.length || 0); q += 3) {
    const [x, z, h] = [s.blk[q], s.blk[q + 1], s.blk[q + 2]];
    if (!inHole(x, z)) boxes.push(x, groundAt(x, z), z, h);
  }
  const out3 = (p) => !inHole(p.x, p.z);
  const power = { towers: s.power.towers.filter(out3), cables: cablesOutside(s.power.cables, hole) };
  // Water and quay adjustments move the foot only. Keep the survey heights.
  for (const t of power.towers) if (t.arms) {
    const y = groundAt(t.x, t.z), shift = t.y - y;
    t.y = y;
    t.h += shift;
    t.arms = t.arms.map(([h, w]) => [h + shift, w]);
  }
  const poles = s.poles.filter(out3).map((p) => ({ ...p, y: groundAt(p.x, p.z) }));

  const sta = stationThings(raw.sta);
  const radio = radioCells({ roofs, trees, size, heightAt: groundAt, tanks: (s.tanks || []).filter((r) => r.k !== 'gantry') });
  const yards = drives(found.cars, shut.walls, (x, z) => { const k = cell(x, z); return k >= 0 ? hard[k] : 0; });
  for (const r of Array.isArray(raw.fl) ? raw.fl : []) if (Array.isArray(r) && r.length > 5 && r.every(Number.isFinite)) yards.push({ kind: FLOOR, w: 0, pave: false, p: Float32Array.from(r, (v) => v / 10) });
  if (central) paving.push(...squares(town, shade, half));
  for (const p of paving) yards.push({ kind: FLOOR, w: 0, pave: false, p: Float32Array.from(p) });
  markDrives(hard, yards, size);
  for (const r of roads) if (r.kind < 2 && r.pave) { const m = (r.p.length >> 2) * 2; r.busy = town(r.p[m], r.p[m + 1]); }
  const lamps = withRoom(lampsAlong(roads, size), { walls: shut.walls, trees: s.trees, bad: (x, z) => { const k = cell(x, z); return k < 0 || hard[k] === RAILS || inWater(x, z); } }).map((l) => ({ ...l, y: groundAt(l.x, l.z), home: inHole(l.x, l.z) ? 1 : 0 }));
  const drives_ = yards.filter((r) => r.kind === DRIVE), along = streetThings(roads, size, { town, walls: shut.walls, trees: s.trees, lamps, round: [...found.cars.map(([x, z, , l]) => ({ x, z, r: l / 2 })), ...found.rest.map((k) => ({ x: lumps[k][0], z: lumps[k][1], r: 1.1 }))], lines: [...s.bar, ...s.garden, ...drives_], bad: (x, z) => { const k = cell(x, z); return k < 0 || hard[k] === RAILS || inWater(x, z) || fields.some((f) => within(f, x, z, 2)); }, ground: groundAt });
  sta.push(...along.things); const slabs = along.slabs.map((p) => ({ kind: FLOOR, w: 0, pave: false, p: Float32Array.from(p) })); markDrives(hard, slabs, size); yards.push(...slabs);
  return { ground, g, gn, quay, size, marks: marks({ radio, trees, power, bridges, size, groundAt, level: wl, n, cars: found.cars }), roofs: sorted(roofs, { position: 3, normal: 3, color: 3, uv: 2, aRoofKind: 1, aRibCoord: 1 }), walls: sorted(walls, { position: 3, normal: 3, color: 3, aWallUV: 4, aWallStyle: 4 }),
    bars: { ...bars, ...Object.fromEntries(['stone', 'fence', 'panel'].filter((k) => bars[k]?.vertexCount).map((k) => [k, sorted(bars[k], { position: 3, normal: 3, color: 3 })])) }, bridges, water, trees: new Float32Array(trees), bushes: new Float32Array(bushes), boxes: new Float32Array(boxes), cars: new Float32Array(cars), power, poles, lamps, names: readNames(raw.nm),
    radio, roads: [...roads, ...yards], feet: [...lift.feet, ...upRoad.feet, ...upRail.feet], fields, decks, over, tight, sta, hard, shut,
    hit: solids({ roofs, walls, bars, bridges, power, poles, hits, bushes, boxes, parked, more: [...stationBoxes(sta.filter(out3)), ...lamps.filter((l) => !l.home).flatMap((l) => lampBoxes(l, l.y))], half }), level: level ? { n, wl: level } : null };
}

// What the quad can touch, indexed here so that the page only has to take delivery
const onRoads = (list, n, size) => {
  const out = [];
  hardCells(list.filter((r) => r.kind < WALK).map((r) => ({ ...r, pave: false })), n, size).forEach((v, k) => { if (v) out.push([(k % n + 0.5) * size / n - size / 2, (Math.floor(k / n) + 0.5) * size / n - size / 2]); });
  return out;
};

function solids({ roofs, walls, bars, bridges, power, poles, hits, bushes, boxes, parked, more, half }) {
  const tris = [];
  let far = half;
  for (let q = 0; q < parked.length; q++) { tris.push(parked[q]); if (q % 3 !== 1) far = Math.max(far, Math.abs(parked[q])); }
  for (const m of [roofs, walls, ...Object.values(bars), ...Object.values(bridges)]) for (let k = 0; k + 8 < (m.vertexCount || 0) * 3; k += 9) {
    for (let q = 0; q < 9; q++) tris.push(m.position[k + q]);
    if (flat(tris, tris.length - 9)) tris.length -= 9; else for (let q = 0; q < 9; q += 3) far = Math.max(far, Math.abs(m.position[k + q]), Math.abs(m.position[k + q + 2]));
  }
  const bx = [...more], leaf = [], wires = [];
  for (let q = 0; q < boxes.length; q += 4) bx.push(boxes[q] - LUMP_W / 2, boxes[q + 1], boxes[q + 2] - LUMP_W / 2, boxes[q] + LUMP_W / 2, boxes[q + 1] + boxes[q + 3], boxes[q + 2] + LUMP_W / 2);
  for (const t of power.towers) { if (t.k !== 'tower') { bx.push(t.x - 0.15, t.y, t.z - 0.15, t.x + 0.15, t.y + t.h, t.z + 0.15); continue; } for (let q = 0; q < PYLON_LEVELS.length; q++) { const a = PYLON_LEVELS[q], b = PYLON_LEVELS[q + 1] || { y: 1, w: 0.004 }, w = ((a.w + b.w) / 2) * t.h; bx.push(t.x - w, t.y + a.y * t.h, t.z - w, t.x + w, t.y + b.y * t.h, t.z + w); } }
  for (const p of poles) bx.push(p.x - 0.12, p.y, p.z - 0.12, p.x + 0.12, p.y + p.h, p.z + 0.12);
  for (let q = 0; q < bushes.length; q += 4) { const h = Math.max(0.9, bushes[q + 3]); leaf.push(bushes[q], bushes[q + 1] + h * 0.42, bushes[q + 2], 1.35, h * 0.52); }
  for (const t of power.towers) for (const [a, b] of powerArms(t)) wires.push(...a, ...b);
  for (const c of power.cables) for (let q = 0; q + 5 < c.p.length; q += 3) wires.push(...c.p.slice(q, q + 6));
  for (const l of [wires, bx]) for (let q = 0; q < l.length; q += 3) far = Math.max(far, Math.abs(l[q]), Math.abs(l[q + 2]));
  for (const t of hits) far = Math.max(far, Math.abs(t.x) + t.r, Math.abs(t.z) + t.r);
  const w = new SimWorld({ half: Math.min(far, half + 90) + 1, groundAt: null, tris: Float32Array.from(tris), boxes: Float32Array.from(bx), trees: hits, bushes: Float32Array.from(leaf), wires: Float32Array.from(wires) });
  return { half: w.half, nc: w.nc, tris: w.tris, boxes: w.boxes, trees: w.trees, bushes: w.bushes, wires: w.wires, lists: w.lists };
}

// Every buffer in there, for handing over without copying
export function buffersOf(o, out = new Set()) {
  if (ArrayBuffer.isView(o)) out.add(o.buffer);
  else if (o && typeof o === 'object') for (const v of Object.values(o)) if (typeof v === 'object') buffersOf(v, out);
  return out;
}
