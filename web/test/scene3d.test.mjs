import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rooted, lowerCrowns, outdoors,
  sceneUrlFor,
  parseScene,
  srgbToLinear,
  worldToTerrainUv,
  buildFootprintMask,
  buildRoofArrays, mostlyFlat,
  broughtIn, buildWallArrays, ridgeLines,
  storeyHeight,
  buildRingFacadeSpans,
  selectTrees,
  buildBarrierArrays,
  buildCableSegments,
  buildBuildingCollider,
  rayHitsBuildings,
  WIN_MODE,
  ROOF_KIND,
  lowBlocks,
  offPylons,
} from '../src/scene3d.js';

// Helper: simple 10x10m square flat building centred at (cx, cz), base=10m, eave=16m
function makeFlatBuilding(cx = 0, cz = 0, hw = 5, baseM = 10, hM = 6, opts = {}) {
  const b = Math.round(baseM * 100);
  const e = Math.round((baseM + hM) * 100);
  const x0 = Math.round((cx - hw) * 100), x1 = Math.round((cx + hw) * 100);
  const z0 = Math.round((cz - hw) * 100), z1 = Math.round((cz + hw) * 100);
  // Roof CCW from above (+x east, -z north): NW(0), SW(1), SE(2), NE(3)
  // (v1-v0)x(v2-v0) = (0,0,+2hw)x(+2hw,0,+2hw) -> +Y!
  const v = [x0, e, z0, x0, e, z1, x1, e, z1, x1, e, z0];
  const f = [0, 1, 2, 0, 2, 3];
  // Outer wall ring CCW from above (outside on right): SW -> SE -> NE -> NW
  const w = [[x0, z1, e, x1, z1, e, x1, z0, e, x0, z0, e]];
  return { t: 'flat', k: 'house', m: 'brick', base: b, eave: e, ridge: e, v, f, w, ...opts };
}

// Helper: gable building 5m wide (east-west along x) x 10m long (north-south along z)
// South & north ends are gable walls split at ridge midpoint (2.5m + 2.5m = 5m total).
function makeGableBuilding(cx = 0, cz = 0, halfW = 2.5, halfL = 5, baseM = 0, eaveM = 6, ridgeM = 9) {
  const b = Math.round(baseM * 100), e = Math.round(eaveM * 100), r = Math.round(ridgeM * 100);
  const x0 = Math.round((cx - halfW) * 100), xm = Math.round(cx * 100), x1 = Math.round((cx + halfW) * 100);
  const z0 = Math.round((cz - halfL) * 100), z1 = Math.round((cz + halfL) * 100);
  // Vertices: 0 NW, 1 SW, 2 SE, 3 NE, 4 ridgeN, 5 ridgeS
  const v = [x0, e, z0, x0, e, z1, x1, e, z1, x1, e, z0, xm, r, z0, xm, r, z1];
  // West slope: NW(0)->SW(1)->ridgeS(5), NW(0)->ridgeS(5)->ridgeN(4)
  // East slope: ridgeN(4)->ridgeS(5)->SE(2), ridgeN(4)->SE(2)->NE(3)
  const f = [0, 1, 5, 0, 5, 4, 4, 5, 2, 4, 2, 3];
  // Outer wall ring CCW from above, including ridge points on south and north gable walls
  const w = [[x0, z1, e, xm, z1, r, x1, z1, e, x1, z0, e, xm, z0, r, x0, z0, e]];
  return { t: 'gable', k: 'house', m: 'brick', base: b, eave: e, ridge: r, v, f, w };
}

test('sceneUrlFor converts preview urls only when enabled and under previews/', () => {
  assert.equal(sceneUrlFor('data/newcastle/previews/440-264.png', true), 'data/newcastle/scene/440-264.json');
  assert.equal(sceneUrlFor('/data/newcastle/previews/b-w1243199594.png?v=1', true), '/data/newcastle/scene/b-w1243199594.json?v=1');
  assert.equal(sceneUrlFor('data/newcastle/previews/440-264.png', false), null);
  assert.equal(sceneUrlFor('/api/builds/abc123/preview.png', true), null);
  assert.equal(sceneUrlFor('data/newcastle/previews/440-264.jpg', true), null);
  assert.equal(sceneUrlFor(null, true), null);
});

test('parseScene decodes valid cm data to metres and flags present keys', () => {
  const raw = {
    v: 1,
    size: 32000,
    src: 'laz',
    year: 2021,
    b: [makeFlatBuilding(10, -20, 5, 12, 6)],
    power: {
      towers: [{ k: 'tower', x: 5000, z: -4000, y: 1200, h: 3000, a: 0.52 }],
      cables: [{ k: 'line', p: [5000, 3800, -4000, 10000, 3600, -4000], est: 1 }],
    },
    bar: [{ k: 'hedge', h: 200, p: [-1000, 0, 1000, 0] }],
    trees: [1500, -1000, 1200, 350, 400],
    poles: [{ k: 'lamp', x: 200, z: 300, h: 800 }],
  };
  const res = parseScene(raw);
  assert.equal(res.ok, true);
  assert.equal(res.scene.sizeM, 320);
  assert.equal(res.scene.hasBuildings, true);
  assert.equal(res.scene.hasPower, true);
  assert.equal(res.scene.hasBarriers, true);
  assert.equal(res.scene.hasTrees, true);
  assert.equal(res.scene.hasPoles, true);
  assert.equal(res.scene.b[0].base, 12);
  assert.equal(res.scene.b[0].eave, 18);
  assert.equal(res.scene.power.towers[0].a, 0.52);
  assert.equal(res.scene.power.towers[0].h, 30);
  assert.equal(res.scene.power.cables[0].est, true);
  assert.deepEqual(res.scene.trees[0], { x: 15, z: -10, kind: 0, h: 12, r: 3.5, c: 4 });
  assert.equal(res.scene.poles[0].h, 8);
});

test('parseScene treats missing keys as absent (old way)', () => {
  const res = parseScene({ v: 1, size: 32000, src: 'none', year: null });
  assert.equal(res.ok, true);
  assert.equal(res.scene.hasBuildings, false);
  assert.equal(res.scene.hasPower, false);
  assert.equal(res.scene.hasBarriers, false);
  assert.equal(res.scene.hasTrees, false);
  assert.equal(res.scene.hasPoles, false);
});

test('parseScene rejects an invalid scene header', () => {
  assert.equal(parseScene({ v: 2, size: 32000 }).ok, false);
  assert.equal(parseScene({ v: 1, size: NaN }).ok, false);
});

test('parseScene warns once per bad record and keeps the valid records in every section', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const good = makeFlatBuilding();
  const badIdx = { ...good, f: [0, 1, 99] };
  const badRing = { ...good, w: [[0, 0, 100, 100, 0, 100]] };
  const tower = { k: 'tower', x: 5000, z: 0, y: 0, h: 1500, a: 0 };
  const wire = { k: 'line', p: [0, 1500, 0, 500, 1400, 0] };
  const { ok, scene } = parseScene({
    v: 1, size: 32000, b: [badIdx, good, badRing],
    power: { towers: [{ ...tower, h: -5 }, tower], cables: [{ p: [0] }, wire] },
    trees: [1, 2, 1000, NaN, 200, 100, 200, 800, 200, 300, 42], tk: [0, 1],
    bar: [null, { k: 'wall', h: 200, p: [0, 0, 0, 500] }],
    poles: [{ h: 0 }, { k: 'chimney', x: 0, z: 800, h: 1000 }],
    blk: [0, 0, null, 100, 100, 300],
  });
  assert.equal(ok, true);
  assert.equal(warn.mock.callCount(), 9);
  assert.equal(scene.b.length, 1);
  assert.equal(scene.power.towers.length, 1);
  assert.equal(scene.power.cables.length, 1);
  assert.equal(scene.hasPower, true);
  assert.equal(scene.trees.length, 1);
  assert.equal(scene.trees[0].kind, 1);
  assert.equal(scene.bar.length, 1);
  assert.equal(scene.poles.length, 1);
  assert.deepEqual([...scene.blk], [1, 1, 3]);
});

test('a malformed section leaves valid power records intact and falls back to preview objects', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { scene } = parseScene({
    v: 1, size: 32000, b: 'bad', trees: [null],
    power: { towers: 'bad', cables: [{ p: [0, 1500, 0, 500, 1400, 0] }] },
  });
  assert.equal(warn.mock.callCount(), 3);
  assert.equal(scene.hasBuildings, false);
  assert.equal(scene.hasTrees, false);
  assert.equal(scene.hasPower, true);
  assert.equal(scene.power.cables.length, 1);
});

test('worldToTerrainUv matches buildTerrain() exact vertex UVs', () => {
  const n = 160, res = 2, half = 160;
  for (const [i, j] of [[0, 0], [0, 159], [159, 0], [159, 159], [80, 80], [37, 112]]) {
    const x = (j + 0.5) * res - half;
    const z = (i + 0.5) * res - half;
    const [u, v] = worldToTerrainUv(x, z, n, res, half);
    assert.ok(Math.abs(u - j / (n - 1)) < 1e-12);
    assert.ok(Math.abs(v - (1 - i / (n - 1))) < 1e-12);
  }
});

test('roof normals point upward and wall normals point outward (outer + courtyard)', () => {
  // Flat building 20x20 with an 8x8 courtyard (CW seen from above: NW -> NE -> SE -> SW)
  const b = makeFlatBuilding(0, 0, 10, 0, 8);
  b.w.push([-400, -400, 800, 400, -400, 800, 400, 400, 800, -400, 400, 800]);
  const parsed = parseScene({ v: 1, size: 32000, b: [b] });
  const roof = buildRoofArrays(parsed.scene.b, { n: 160, res: 2, half: 160 });
  assert.equal(roof.vertexCount, 6);
  for (let i = 0; i < roof.vertexCount; i++) {
    assert.ok(roof.normal[i * 3 + 1] > 0.99, `roof normal y=${roof.normal[i * 3 + 1]}`);
  }

  // Test walls on a slope (ground drops to -3m on east side)
  const groundMinAt = (x0, z0, x1, z1) => Math.min(x0 > 0 || x1 > 0 ? -3 : 0, 0);
  const walls = buildWallArrays(parsed.scene.b, groundMinAt, { n: 160, res: 2, half: 160 });

  // Verify every quad normal points outward (for outer ring away from 0,0; for courtyard toward 0,0)
  // Check the south outer wall (z = +10): normal must be (0, 0, +1)
  // Check the north courtyard wall (z = -4): normal must be (0, 0, +1) (into courtyard)
  let foundOuterSouth = false, foundCourtNorth = false, foundEastDeep = false;
  for (let i = 0; i < walls.vertexCount; i += 6) {
    const px = (walls.position[i * 3] + walls.position[(i + 1) * 3]) * 0.5;
    const pz = (walls.position[i * 3 + 2] + walls.position[(i + 1) * 3 + 2]) * 0.5;
    const nx = walls.normal[i * 3], ny = walls.normal[i * 3 + 1], nz = walls.normal[i * 3 + 2];
    const yBot = walls.position[i * 3 + 1];
    if (Math.abs(ny) > 0.5) continue; // parapet top face
    if (Math.abs(pz - 10) < 0.05 && Math.abs(px) < 1) {
      assert.ok(nz > 0.99, `outer south wall normal nz=${nz}`);
      foundOuterSouth = true;
    }
    if (Math.abs(pz + 4) < 0.05 && Math.abs(px) < 1) {
      assert.ok(nz > 0.99, `courtyard north wall normal nz=${nz}`);
      foundCourtNorth = true;
    }
    if (Math.abs(px - 10) < 0.05 && Math.abs(pz) < 1) {
      assert.ok(nx > 0.99, `outer east wall normal nx=${nx}`);
      assert.ok(yBot <= -3.5 + 1e-5, `east wall dropped below slope: yBot=${yBot}`);
      foundEastDeep = true;
    }
  }
  assert.ok(foundOuterSouth && foundCourtNorth && foundEastDeep);
});

test('gable colinear split merges into full wallWidth and continuous u', () => {
  const b = makeGableBuilding(0, 0, 2.5, 5, 0, 6, 9);
  const parsed = parseScene({ v: 1, size: 32000, b: [b] });
  const spans = buildRingFacadeSpans(parsed.scene.b[0].w[0]);
  // South gable has two 2.5m edges along +x -> merged spanWidth must be 5.0m with u0 = 0 and 2.5
  const southEdges = spans.filter((e) => Math.abs(e.z0 - 5) < 0.01 && Math.abs(e.z1 - 5) < 0.01);
  assert.equal(southEdges.length, 2);
  assert.ok(Math.abs(southEdges[0].spanWidth - 5) < 1e-5);
  assert.ok(Math.abs(southEdges[1].spanWidth - 5) < 1e-5);
  assert.ok(Math.abs(southEdges[0].u0 - 0) < 1e-5);
  assert.ok(Math.abs(southEdges[1].u0 - 2.5) < 1e-5);
});

test('a church gets pointed windows, and its end walls know how far the gable rises', () => {
  const b = { ...makeGableBuilding(0, 0, 2.5, 5, 0, 6, 9), k: 'church', m: 'stone' }, parsed = parseScene({ v: 1, size: 32000, b: [b] }), one = parsed.scene.b[0];
  const ends = buildRingFacadeSpans(one.w[0]).filter((e) => e.gable > 0);
  assert.equal(ends.length, 4); for (const e of ends) assert.ok(Math.abs(e.gable - 3) < 1e-5);
  const w = buildWallArrays([one], () => 0, { n: 160, res: 2, half: 160 }), rises = new Set();
  for (let i = 0; i < w.aWallStyle.length; i += 4) { if (!(w.aWallUV[i + 1] > 0)) continue; /* a ridge tile */ assert.equal(w.aWallStyle[i], WIN_MODE.CHURCH); rises.add(Math.round(w.aWallStyle[i + 1])); }
  assert.deepEqual([...rises].sort(), [0, 3]);
  const t = parseScene({ v: 1, size: 32000, b: [makeFlatBuilding(0, 0, 2.5, 0, 14, { k: 'church', m: 'stone' }), makeFlatBuilding(40, 0, 2.5, 0, 6, { k: 'church', m: 'stone' })] }).scene.b, q = buildWallArrays(t, () => 0, { n: 160, res: 2, half: 160 });
  const top = (at) => { let y = 0; for (let i = 0; i < q.position.length; i += 3) if (Math.abs(q.position[i] - at) < 9) y = Math.max(y, q.position[i + 1]); return y; };
  assert.ok(top(0) > 14.8 && top(40) < 6.5);          // battlements on the tower only
});

test('roof and wall colours: est is paler, metal/ruin modes set properly, linearised', () => {
  const bNorm = makeFlatBuilding(0, 0, 5, 0, 6, { m: 'brick' });
  const bEst = makeFlatBuilding(0, 0, 5, 0, 6, { m: 'brick', est: 1 });
  const bMetal = makeFlatBuilding(20, 0, 5, 0, 6, { m: 'metal', t: 'shed' });
  const bRuin = makeFlatBuilding(-20, 0, 5, 0, 6, { m: 'ruin' });
  const parsed = parseScene({ v: 1, size: 32000, b: [bNorm, bEst, bMetal, bRuin] });
  const roof = buildRoofArrays(parsed.scene.b, { n: 160, res: 2, half: 160 });
  const walls = buildWallArrays(parsed.scene.b, () => 0, { n: 160, res: 2, half: 160 });

  // Est roof is brighter (paler) than measured identical roof
  const lum = (arr, vIdx) => arr[vIdx * 3] + arr[vIdx * 3 + 1] + arr[vIdx * 3 + 2];
  assert.ok(lum(roof.color, 6) > lum(roof.color, 0), 'est roof should be paler');
  assert.equal(Math.floor(roof.aRoofKind[12]), ROOF_KIND.METAL);
  assert.equal(Math.floor(roof.aRoofKind[18]), ROOF_KIND.RUIN);
  assert.ok(srgbToLinear(0.5) < 0.25 && srgbToLinear(0.5) > 0.2);

  const metalVert = walls.wallMeta.find((m) => m.bldId === 2).startVert;
  const ruinVert = walls.wallMeta.find((m) => m.bldId === 3).startVert;
  assert.ok(Math.abs(walls.aWallStyle[metalVert * 4] - WIN_MODE.METAL - 0.3) < 1e-6, 'doors and a brick foot');
  assert.equal(walls.aWallStyle[ruinVert * 4], WIN_MODE.RUIN);
});

test('sheds and garages have no house windows, extensions keep them', () => {
  const at = (extra, y = 2.6) => { const p = parseScene({ v: 1, size: 32000, b: [makeFlatBuilding(0, 0, 3, 0, y, { m: 'brick', k: '', ...extra })] }); return buildWallArrays(p.scene.b, () => 0, { n: 160, res: 2, half: 160 }).aWallStyle[0]; };
  assert.ok([4.2, 4.3].some((q) => Math.abs(at({}) - q) < 1e-6));
  assert.ok(Math.abs(at({ k: 'garage' }) - 4.3) < 1e-6);
  assert.ok(Math.abs(at({ k: 'shed' }) - 4.2) < 1e-6);
  assert.ok(at({ s: [0, 0, 500] }) < 0.5 && at({ s: [0, 0, 500], x: 1 }) < 0.5, 'an extension, whole and cut');
  for (const base of [1000, 1002, 1204]) assert.ok(Math.abs(at({ k: 'garage', base, eave: base + 360 }) - 4.3) < 1e-6);
  assert.ok(at({ k: 'house' }) < 0.5 && at({}, 6) < 0.5);
});

test('buildFootprintMask marks buildings, 2m buffer, barriers, leaves courtyard centre clear', () => {
  const b = makeFlatBuilding(0, 0, 12, 0, 8);
  // Large 14x14m courtyard (half=7 -> inner walls at +-7; centre (0,0) is 7m from walls!)
  b.w.push([-700, -700, 800, 700, -700, 800, 700, 700, 800, -700, 700, 800]);
  const parsed = parseScene({
    v: 1,
    size: 16000,
    b: [b],
    bar: [{ k: 'wall', h: 180, p: [3000, -1000, 3000, 1000] }],
  });
  const n = 80, res = 2, half = 80;
  const mask = buildFootprintMask(parsed.scene, n, res, half, 2.0);
  const at = (x, z) => mask[Math.floor((z + half) / res) * n + Math.floor((x + half) / res)];

  assert.equal(at(9, 0), 1, 'inside solid wing');
  assert.equal(at(13, 0), 1, '1m outside outer wall (within 2m)');
  assert.equal(at(17, 0), 0, '5m outside outer wall');
  assert.equal(at(0, 0), 0, 'courtyard centre > 2m from walls');
  assert.equal(at(31, 0), 1, '1m from barrier wall');
  assert.equal(at(35, 0), 0, '5m from barrier wall');
});

test('selectTrees caps count while keeping tallest and loneliest trees', () => {
  const trees = [];
  // 1000 dense forest trees packed at 2.5m spacing, heights 5..15m, plus 10 giant 30m trees
  for (let i = 0; i < 1000; i++) {
    const x = -100 + (i % 32) * 2.5;
    const z = -100 + Math.floor(i / 32) * 2.5;
    const h = i < 10 ? 30 + i * 0.1 : 5 + (i % 10);
    trees.push({ x, z, h, r: 2.5, c: 2 });
  }
  // 20 truly lone trees far from the forest (20m apart), modest height 6m
  const loneSet = new Set();
  for (let i = 0; i < 20; i++) {
    const t = { x: 40 + (i % 4) * 25, z: -80 + Math.floor(i / 4) * 25, h: 6, r: 3, c: 2 };
    trees.push(t);
    loneSet.add(t);
  }
  const kept = selectTrees(trees, 200);
  assert.equal(kept.length, 200);
  // All 20 lone trees must survive
  const keptLone = kept.filter((t) => loneSet.has(t)).length;
  assert.equal(keptLone, 20, `kept ${keptLone}/20 lone trees`);
  // All 10 giant trees must survive
  const keptGiant = kept.filter((t) => t.h >= 30).length;
  assert.equal(keptGiant, 10, `kept ${keptGiant}/10 tallest trees`);
});

test('buildBarrierArrays follows sloping ground every ~2m for walls, fences, hedges', () => {
  const parsed = parseScene({
    v: 1,
    size: 16000,
    bar: [
      { k: 'wall', h: 180, p: [0, 0, 1000, 0] },
      { k: 'fence', h: 160, p: [0, 500, 1000, 500] },
      { k: 'hedge', h: 220, p: [0, 1000, 1000, 1000] },
    ],
  });
  const groundAt = (x) => 2 + x * 0.3; // 30% slope
  const res = buildBarrierArrays(parsed.scene.bar, groundAt);
  assert.ok(res.stone.vertexCount > 60);
  assert.ok(res.fence.vertexCount > 100);
  assert.ok(res.hedge.vertexCount > 80);
  // Check top of stone wall rises with slope (at x=10, ground=5, top=6.8)
  let maxY = -Infinity;
  for (let i = 1; i < res.stone.position.length; i += 3) maxY = Math.max(maxY, res.stone.position[i]);
  assert.ok(Math.abs(maxY - 6.8) < 0.05, `stone wall maxY=${maxY}`);
});

test('buildCableSegments splits measured vs est and accumulates polyline distance', () => {
  const parsed = parseScene({
    v: 1,
    size: 32000,
    power: {
      towers: [],
      cables: [
        { k: 'line', p: [0, 2000, 0, 1000, 1800, 0, 2000, 2000, 0] },
        { k: 'minor_line', p: [0, 1000, 1000, 1000, 1000, 1000, 2000, 1000, 1000], est: 1 },
      ],
    },
  });
  const segs = buildCableSegments(parsed.scene.power.cables);
  assert.equal(segs.solidPositions.length, 12); // 2 segments * 6 floats
  assert.equal(segs.estPositions.length, 12);
  assert.deepEqual(Array.from(segs.estDistances), [0, 10, 10, 20]);
});

test('rayHitsBuildings hits the building between camera and drone and misses beside it', () => {
  const parsed = parseScene({
    v: 1,
    size: 32000,
    b: [makeFlatBuilding(0, 0, 5, 0, 10), makeFlatBuilding(30, 0, 5, 0, 10)],
  });
  const roof = buildRoofArrays(parsed.scene.b, { n: 160, res: 2, half: 160 });
  const walls = buildWallArrays(parsed.scene.b, () => 0, { n: 160, res: 2, half: 160 });
  const col = buildBuildingCollider(roof, walls, 2);

  // Ray through building 0 along +x at y=5
  const hit0 = rayHitsBuildings({ x: -20, y: 5, z: 0 }, { x: 1, y: 0, z: 0 }, 0.1, 40, col);
  assert.deepEqual(hit0, [0]);

  // Ray passing over the roof of building 0 at y=15
  const over = rayHitsBuildings({ x: -20, y: 15, z: 0 }, { x: 1, y: 0, z: 0 }, 0.1, 40, col);
  assert.deepEqual(over, []);

  // Ray passing beside building 0 at z=8
  const side = rayHitsBuildings({ x: -20, y: 5, z: 8 }, { x: 1, y: 0, z: 0 }, 0.1, 40, col);
  assert.deepEqual(side, []);

  // Ray stopping BEFORE building 0 (drone is in front of building!)
  const inFront = rayHitsBuildings({ x: -20, y: 5, z: 0 }, { x: 1, y: 0, z: 0 }, 0.1, 10, col);
  assert.deepEqual(inFront, []);
});

test('border walls follow groundMinAt along each wall rather than dropping to tile floor', () => {
  const b = makeFlatBuilding(0, 155, 5, 41, 6); // south edge at z=+160 (+half), ground at y=41m
  const parsed = parseScene({ v: 1, size: 32000, b: [b] });
  const walls = buildWallArrays(parsed.scene.b, () => 41, { n: 160, res: 2, half: 160 });
  let minY = Infinity;
  for (let i = 1; i < walls.position.length; i += 3) minY = Math.min(minY, walls.position[i]);
  assert.ok(Math.abs(minY - 40.5) < 1e-5, `expected yBot=40.5, got ${minY}`);
});

test('a tuft on a pole gets its lower branches back: alone further down than in a wood, and never higher', () => {
  const T = (x, z, h, c) => ({ x, z, h, r: 2, c });
  const [alone, street, low, ...wood] = lowerCrowns([T(0, 0, 20, 16), T(60, 0, 9, 7), T(90, 0, 20, 3), T(-60, 0, 20, 16), T(-56, 0, 18, 9), T(-60, 4, 21, 9), T(-64, 0, 19, 9), T(-60, -4, 5, 1)]);
  assert.equal(alone.c, 20 * 0.38);
  assert.equal(street.c, 4.5, 'cars pass under a street tree');
  assert.equal(low.c, 3);
  assert.equal(wood[0].c, 12);
  assert.equal(lowerCrowns([T(159, 0, 20, 16), T(155, 3, 20, 9)], 160)[0].c, 12, 'the rest of the wood is in the next square');
  const { scene } = parseScene({ v: 1, size: 32000, trees: [0, 0, 2000, 200, 1600] });
  assert.equal(scene.trees[0].c, 7.6, 'done for everyone who reads a scene');
});

test('no tree grows inside a house', () => {
  const house = { base: 2, ridge: 9, m: 'brick', w: [[0, 0, 7, 10, 0, 7, 10, 10, 7, 0, 10, 7]] }, T = (x, z, h) => ({ x, z, h });
  const left = (b, ...t) => outdoors(t, [b]).length;
  assert.equal(left(house, T(5, 5, 7)), 0); assert.equal(left(house, T(12, 5, 7)), 1, 'beside it');
  assert.equal(left(house, T(0.3, 5, 7)), 1, 'at the wall'); assert.equal(left(house, T(5, 5, 14)), 1, 'far over the roof');
  assert.equal(left({ ...house, m: 'ruin' }, T(5, 5, 7)), 1);
});

test('a front higher than the building’s lean-to has its floors up to its own top, a gable only up to its feet', () => {
  // corners (x, z, top): a back wall at 2.5 m, a front 5 m high all along, and gable ends rising between them
  const ring = [0, 0, 5, 10, 0, 5, 10, 8, 2.5, 0, 8, 2.5];
  const w = buildWallArrays([{ m: 'brick', k: 'house', t: 'complex', base: 0, eave: 2.5, w: [ring], v: [0, 5, 0, 10, 5, 0, 10, 2.5, 8, 0, 2.5, 8], f: [0, 2, 1, 0, 3, 2] }], () => 0, { n: 160, res: 2, half: 160 });
  const top = new Map();
  const wall = (i) => w.aWallUV[i * 4 + 1] > 0;          // not the gutters
  for (let i = 0; i < w.position.length / 3; i++) if (wall(i)) { const n = `${Math.round(w.normal[i * 3])},${Math.round(w.normal[i * 3 + 2])}`; top.set(n, w.aWallUV[i * 4 + 3]); }
  assert.deepEqual([...top.values()].sort(), [2.5, 2.5, 2.5, 5]);
  const modes = new Set(Array.from({ length: w.aWallStyle.length / 4 }, (_, i) => (wall(i) ? w.aWallStyle[i * 4] : -1)).filter((m) => m >= 0));
  assert.equal(modes.size, 1);          // one height of floor all round
  assert.ok(Math.abs([...modes][0] - storeyHeight(5) / 10) < 1e-6);
});

test('a house with a level eave has a gutter that stands out from the wall, and one downpipe', () => {
  const ring = [0, 8, 5, 10, 8, 5, 10, 0, 5, 0, 0, 5], b = { m: 'brick', k: 'office', t: 'hip', base: 0, eave: 5, w: [ring], v: [0, 5, 0, 10, 5, 0, 10, 5, 8, 0, 5, 8], f: [0, 2, 1, 0, 3, 2] };
  const w = buildWallArrays([b], () => 0, { n: 160, res: 2, half: 160 }), out = [];
  for (let i = 0; i < w.position.length / 3; i++) if (!(w.aWallUV[i * 4 + 1] > 0)) out.push([w.position[i * 3], w.position[i * 3 + 1], w.position[i * 3 + 2]]);
  assert.equal(out.length / 3, 4 * (10 + 6));
  assert.ok(out.every(([x, y, z]) => x > -0.2 && x < 10.2 && z > -0.2 && z < 8.2 && y <= 5));
  assert.ok(Math.min(...out.map((p) => p[2])) < -0.12);
  // every face is seen from outside: its corners run the way its normal says
  for (let t = 0; t < w.position.length / 9; t++) { const p = (k) => Array.from(w.position.slice((t * 3 + k) * 3, (t * 3 + k) * 3 + 3)), [a, c, d] = [p(0), p(1), p(2)], u = c.map((v, i) => v - a[i]), v = d.map((q, i) => q - a[i]), n = w.normal.slice(t * 9, t * 9 + 3); assert.ok((u[1] * v[2] - u[2] * v[1]) * n[0] + (u[2] * v[0] - u[0] * v[2]) * n[1] + (u[0] * v[1] - u[1] * v[0]) * n[2] > 0, `face ${t}`); }
  assert.equal(buildWallArrays([{ ...b, t: 'flat', k: 'garage', eave: 2 }], () => 0, { n: 160, res: 2, half: 160 }).position.length % 9, 0);
});

test('a stack that hangs over the edge is brought in, one on the roof stays where it was measured', () => {
  const sides = [[0, 8, 10, 8, 0, 1], [10, 8, 10, 0, 1, 0], [10, 0, 0, 0, 0, -1], [0, 0, 0, 8, -1, 0]], t = { x: 9.8, z: 4, yaw: 0, l: 1, w: 0.8 };
  assert.ok(Math.abs(broughtIn(t, sides).x - 9.48) < 1e-9); assert.equal(broughtIn(t, sides).z, 4);
  const corner = broughtIn({ ...t, z: 0.1, yaw: Math.PI / 4 }, sides); assert.ok(corner.x < 9.5 && corner.z > 0.5);
  const fine = { ...t, x: 5 }, far = { ...t, x: 14 }; assert.equal(broughtIn(fine, sides), fine); assert.equal(broughtIn(far, sides), far);
});

test('ridge tiles run along ridges and hips, not along eaves, valleys or folds in one slope', () => {
  const hip = { v: [0, 5, 0, 10, 5, 0, 10, 5, 8, 0, 5, 8, 4, 8, 4, 6, 8, 4], f: [0, 4, 5, 0, 5, 1, 1, 5, 2, 2, 5, 4, 2, 4, 3, 3, 4, 0] }, lines = ridgeLines(hip);
  assert.equal(lines.length, 5); assert.ok(lines.every((l) => l[7] < 0 && l[10] < 0));
  assert.deepEqual(lines.filter((l) => l[1] === 8 && l[4] === 8).map((l) => [l[0], l[3]].sort()), [[4, 6]]);
  assert.equal(ridgeLines({ v: hip.v.map((q, i) => (i % 3 === 1 ? 13 - q : q)), f: hip.f }).length, 0, 'a valley');
  const w = buildWallArrays([{ m: 'brick', k: 'house', t: 'hip', base: 0, eave: 5, w: [], ...hip }], () => 0, { n: 160, res: 2, half: 160 });
  assert.equal(w.position.length / 9, 20);
  for (let t = 0; t < 20; t++) { const p = (k) => Array.from(w.position.slice((t * 3 + k) * 3, (t * 3 + k) * 3 + 3)), [a, c, d] = [p(0), p(1), p(2)], u = c.map((v, i) => v - a[i]), v = d.map((q, i) => q - a[i]), n = w.normal.slice(t * 9, t * 9 + 3); assert.ok(n[1] > 0 && (u[1] * v[2] - u[2] * v[1]) * n[0] + (u[2] * v[0] - u[0] * v[2]) * n[1] + (u[0] * v[1] - u[1] * v[0]) * n[2] > 0, `face ${t}`); }
});

test('floors fill a wall up to its gutter', () => {
  for (let h = 4.6; h < 40; h += 0.05) {
    const s = storeyHeight(h), n = Math.floor((h - 0.1) / s + 1e-6), window = h < 9 ? 2.3 * s / 2.8 : 2.93;
    assert.ok(s >= 2.2 && s <= 3.5, `${h}: ${s}`);
    assert.ok(h - n * s < 1.5, `${h}: ${h - n * s} m of blank wall on top`);
    assert.ok(window <= s + 0.01, `${h}: windows higher than the floor`);
    assert.ok(h >= 5.3 || n === 2, `${h}: ${n} floors`);
  }
});

test('a house of 3.8 m and up has two floors, another building from 4.6 m', () => {
  for (let h = 3.8; h < 4.6; h += 0.05) { const s = storeyHeight(h, 3.8); assert.ok(h >= 1.9 * s, 'the shader makes its windows smaller'); assert.ok(s + 2.3 * s / 2.8 <= h - 0.2, `${h}: the upper window fits`); assert.equal(storeyHeight(h), 2.8); }
  const floor = (k, h) => { const q = [0, 0, h, 0, 9, h, 12, 9, h, 12, 0, h], w = buildWallArrays([{ m: 'brick', k, t: 'hip', base: 0, eave: h, ridge: 8, v: [], f: [], w: [q] }], () => 0, { n: 160, res: 2, half: 160 }); return Math.round(w.aWallStyle[0] * 1000) / 100; };
  assert.equal(floor('semidetached_house', 4.1), 2); assert.equal(floor('house', 3), 2.8); assert.equal(floor('retail', 4.1), 2.8);
});

test('roofs: the way a building lies and "flat but for a few bits" travel in the decimals of its kind', () => {
  const box = (y, turn = 0) => [[-10, -4], [10, -4], [10, 4], [-10, 4]].flatMap(([x, z]) => [x * Math.cos(turn) - z * Math.sin(turn), y, x * Math.sin(turn) + z * Math.cos(turn)]);
  const make = (turn, v, f) => ({ k: 'yes', m: 'brick', base: 0, eave: 5, ridge: 5, v, f, w: [box(0, turn).filter((_, i) => i % 3 !== 1).flatMap((e, i) => (i % 2 ? [e, 5] : [e]))] });
  const flat = make(0.5, box(5, 0.5), [0, 2, 1, 0, 3, 2]), pitched = make(0, [-10, 5, -4, 10, 5, -4, 10, 8, 0, -10, 8, 0, 10, 5, 4, -10, 5, 4], [0, 2, 1, 0, 3, 2, 3, 4, 2, 3, 5, 4]);
  assert.equal(mostlyFlat(flat), true); assert.equal(mostlyFlat(pitched), false);
  const r = buildRoofArrays([flat, pitched], { n: 160, res: 2, half: 160 }), a = r.aRoofKind[0], b = r.aRoofKind[r.vertexCount - 1];
  assert.ok(Math.abs(a - (0.2 + 40 / 1250)) < 1e-6, String(a)); assert.equal(b, 0);
});

test('one to three low blocks are the top of a bush or a van, bigger groups and high ones stay blocks', () => {
  const [solid, low] = lowBlocks([[1, 1, 2.7], [3, 1, 2.9], [21, 1, 2.6], [23, 1, 3.4], [41, 1, 2.6], [43, 1, 2.6], [45, 1, 2.6], [47, 3, 2.6], [-59, -59, 2.5], [-59, -59, 2.8], [61, 61, 5]]);
  assert.deepEqual(low.map((b) => b[0]).sort((a, b) => a - b), [-59, -59, 1, 3]); assert.equal(solid.length, 7); assert.ok(solid.some((b) => b[2] === 2.6 && b[0] === 47));
});

test('no tree grows inside a pylon, nor right beside it at its own height', () => {
  const t = (x, h) => ({ x, z: 0, h, r: 2, c: 1 }), pylon = [{ k: 'tower', x: 0, z: 0, h: 21 }];
  assert.deepEqual(offPylons([t(1, 6), t(3.5, 20), t(3.5, 9), t(9, 21)], pylon).map((q) => [q.x, q.h]), [[3.5, 9], [9, 21]]);
  assert.equal(offPylons([t(1, 9)], [{ k: 'pole', x: 0, z: 0, h: 9 }]).length, 1);
});

test('small trees in brush or in a hedge are leafy from the ground up, street trees keep their stem', () => {
  const T = (x, h, c) => ({ x, z: 0, h, r: 1.5, c, kind: 0 }), brush = (x) => Math.abs(x) < 6;
  const [bush, street, hedge, tall] = rooted([T(0, 4, 2), T(40, 4, 2), T(80, 4, 2), T(2, 14, 5)], brush, [{ k: 'hedge', h: 1, p: Float32Array.from([70, 1, 90, 1]) }, { k: 'wall', h: 1, p: Float32Array.from([30, 0, 50, 0]) }]);
  const [under] = rooted([T(0, 4, 2)], brush, [], [undefined, { moves: [['gap', 0, 0, -20, 3, null], ['skim', 0, 0, 20, 3, null]] }]); assert.equal(under.c, 2, 'the line goes under it');
  assert.ok(bush.c < 0.6 && hedge.c < 0.6); assert.equal(street.c, 2); assert.equal(tall.c, 5);
});
