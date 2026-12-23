import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScene } from '../src/scene3d.js';
import { buildSignalGrid } from '../src/signalgrid.js';
import { pathSamples, linkMargin, DEFAULTS } from '../src/signal.js';
import { marginTo, findStands, standable, EYE } from '../src/standfind.js';

function makePngGrid(n = 80, res = 2, fill = () => ({})) {
  const cls = new Uint8Array(n * n), h = new Float32Array(n * n), g = new Float32Array(n * n);
  const half = (n * res) / 2;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const k = i * n + j;
      const v = fill((j + 0.5) * res - half, (i + 0.5) * res - half) || {};
      cls[k] = v.cls ?? 0;
      h[k] = v.h ?? 0;
      g[k] = v.g ?? 0;
    }
  }
  return { w: n, n, res, half, cls, h, g };
}

test('signalgrid rasterises pitched gable roof accurately at 1m', () => {
  const png = makePngGrid(40, 2, () => ({ g: 10 })); // 80x80m square
  // Gable roof from x=-10..10, z=-5..5; eave at y=16 (6m above g=10), ridge along x=0 at y=22 (12m above g=10)
  const raw = {
    v: 1,
    size: 8000,
    b: [{
      t: 'gable', k: 'house', m: 'brick',
      base: 1000, eave: 1600, ridge: 2200,
      v: [-1000, 1600, -500, -1000, 1600, 500, 1000, 1600, 500, 1000, 1600, -500, 0, 2200, -500, 0, 2200, 500],
      f: [0, 1, 5, 0, 5, 4, 4, 5, 2, 4, 2, 3],
      w: [[-1000, 500, 1600, 0, 500, 2200, 1000, 500, 1600, 1000, -500, 1600, 0, -500, 2200, -1000, -500, 1600]],
    }],
  };
  const { scene } = parseScene(raw);
  const grid = buildSignalGrid(png, scene, { res: 1 });
  assert.equal(grid.w, 80);
  assert.equal(grid.res, 1);

  // At ridge (x = 0.5, z = 0.5): height should be near 12 - 0.5*0.6 = 11.7m
  const kRidge = grid.idx(0.5, 0.5);
  assert.equal(grid.cls[kRidge], 5);
  assert.ok(Math.abs(grid.h[kRidge] - 11.7) < 0.15, `ridge h=${grid.h[kRidge]}`);

  // Halfway down east slope (x = 5.5, z = 0.5): expected 12 - 5.5*0.6 = 8.7m
  const kMid = grid.idx(5.5, 0.5);
  assert.equal(grid.cls[kMid], 5);
  assert.ok(Math.abs(grid.h[kMid] - 8.7) < 0.15, `mid h=${grid.h[kMid]}`);

  // Outside roof
  const kOut = grid.idx(15, 0);
  assert.equal(grid.cls[kOut], 0);
  assert.equal(grid.h[kOut], 0);
});

test('signalgrid tree crown underside lets low rays pass underneath without foliage loss', () => {
  const png = makePngGrid(40, 2, () => ({ g: 0 }));
  // Tall umbrella tree at (0, 0): top 26m, radius 6m, crown underside 10m (about as high as one on its own is drawn)
  const { scene } = parseScene({
    v: 1,
    size: 8000,
    trees: [0, 0, 2600, 600, 1000],
  });
  const grid = buildSignalGrid(png, scene, { res: 1 });
  const k = grid.idx(0.5, 0.5);
  assert.equal(grid.cls[k], 4);
  assert.ok(grid.h[k] > 25 && grid.h[k] <= 26.1, `top=${grid.h[k]}`);
  assert.ok(grid.cb[k] >= 9.8 && grid.cb[k] < 11, `underside=${grid.cb[k]}`);

  const s = { ...DEFAULTS };
  const pilotLow = { x: -20, y: 2, z: 0, heading: 90 };
  const targetLow = { x: 20, y: 2, z: 0 };
  const pilotHigh = { x: -20, y: 14, z: 0, heading: 90 };
  const targetHigh = { x: 20, y: 14, z: 0 };

  const lowLink = linkMargin(s, pilotLow, targetLow, pathSamples(grid, pilotLow, targetLow.x, targetLow.z));
  const highLink = linkMargin(s, pilotHigh, targetHigh, pathSamples(grid, pilotHigh, targetHigh.x, targetHigh.z));
  const lowFast = marginTo(grid, s, pilotLow, targetLow);
  const highFast = marginTo(grid, s, pilotHigh, targetHigh);

  // Low ray under the crown has NO foliage loss; high ray through crown DOES!
  assert.ok(lowLink.margin > highLink.margin + 3, `low=${lowLink.margin} high=${highLink.margin}`);
  assert.equal(lowFast.trees, 0, 'low ray passes under crown');
  assert.ok(highFast.trees > 0, 'high ray passes through crown');
  assert.ok(Math.abs(lowFast.margin - lowLink.margin) < 1e-6);
  assert.ok(Math.abs(highFast.margin - highLink.margin) < 1e-6);
});

test('signalgrid barriers: stone wall blocks LOS, hedge attenuates, neither standable', () => {
  const png = makePngGrid(40, 2, () => ({ g: 0 }));
  const { scene } = parseScene({
    v: 1,
    size: 8000,
    bar: [
      { k: 'wall', h: 500, p: [0, -1500, 0, 1500] },
      { k: 'hedge', h: 400, p: [1500, -1500, 1500, 1500] },
    ],
  });
  const grid = buildSignalGrid(png, scene, { res: 1 });
  assert.equal(standable(grid, 0.5, 0.5), false, 'wall not standable');
  assert.equal(standable(grid, 15.5, 0.5), false, 'hedge not standable');
  assert.equal(standable(grid, -10, 0), true, 'open ground standable');

  const pilot = { x: -10, y: EYE, z: 0, heading: 90 };
  const acrossWall = marginTo(grid, DEFAULTS, pilot, { x: 10, y: 2, z: 0 });
  assert.equal(acrossWall.blocked, true, '5m stone wall blocks sight');

  const pilot2 = { x: 5, y: EYE, z: 0, heading: 90 };
  const acrossHedge = marginTo(grid, DEFAULTS, pilot2, { x: 25, y: 2, z: 0 });
  assert.equal(acrossHedge.blocked, false, 'hedge weakens, does not solidly block');
  assert.ok(acrossHedge.trees > 0, 'hedge counts as foliage');
});

test('signalgrid works end-to-end with findStands', () => {
  const png = makePngGrid(40, 2, (x) => (Math.abs(x + 20) < 2 ? { cls: 3 } : {}));
  const { scene } = parseScene({
    v: 1,
    size: 8000,
    b: [{
      t: 'flat', k: 'house', m: 'brick', base: 0, eave: 1200, ridge: 1200,
      v: [-500, 1200, -500, -500, 1200, 500, 500, 1200, 500, 500, 1200, -500],
      f: [0, 1, 2, 0, 2, 3],
      w: [[-500, 500, 1200, 500, 500, 1200, 500, -500, 1200, -500, -500, 1200]],
    }],
    trees: [1800, 0, 1400, 400, 500],
  });
  const grid = buildSignalGrid(png, scene, { res: 1 });
  const stations = Array.from({ length: 12 }, (_, i) => ({ x: -25 + i * 4.5, y: 6, z: -20 }));
  const res = findStands(grid, stations, DEFAULTS, { step: 4 });
  assert.ok(res.picks.length >= 1, 'findStands finds picks on 1m signal grid');
});

test('long scene rays hit a single cell, including a diagonal cell clipped at the corner', () => {
  const grid = buildSignalGrid(makePngGrid(160, 2), {});
  const pilot = { x: -151.5, y: 2, z: -151.4 };
  const target = { x: 151.5, y: 2, z: 151.6 };
  // The ray crosses each z boundary just before the x boundary, entering this cell for only 0.1 m in x.
  const k = grid.idx(-0.5, 0.5);
  grid.cls[k] = 5;
  grid.h[k] = 14;
  const samples = pathSamples(grid, pilot, target.x, target.z);
  assert.equal(samples.filter(({ top }) => top === 14).length, 1);
  const result = marginTo(grid, DEFAULTS, pilot, target);
  assert.equal(result.blocked, true);
  assert.equal(result.margin, linkMargin(DEFAULTS, pilot, target, samples).margin);
});

test('ground below a wooded hill blocks before canopy is considered', () => {
  const grid = buildSignalGrid(makePngGrid(), {});
  const k = grid.idx(0.5, 0.5);
  grid.cls[k] = 4;
  grid.g[k] = 4;
  grid.h[k] = 8;
  grid.cb[k] = 3;
  const result = marginTo(grid, DEFAULTS, { x: -12, y: 2, z: 0.5 }, { x: 12, y: 2, z: 0.5 });
  assert.equal(result.blocked, true);
  assert.equal(result.trees, 0);
});

test('scene lumps occupy 2 m, replace tall clutter and preserve preview buildings and decks', () => {
  const png = makePngGrid(20, 2, (x, z) => {
    if (z !== 1) return {};
    if (x === 5) return { cls: 5, h: 8 };
    if (x === 9) return { cls: 6, h: 5 };
    if (x === 13) return { cls: 7, h: 5 };
    return { h: 3 };
  });
  const { scene } = parseScene({
    v: 1, size: 4000, blk: [100, 100, 700, 500, 100, 200, 900, 100, 900],
    bar: [{ k: 'wall', h: 100, p: [500, -500, 500, 500] }],
  });
  const grid = buildSignalGrid(png, scene);
  for (const x of [0.5, 1.5]) {
    for (const z of [0.5, 1.5]) {
      assert.equal(grid.h[grid.idx(x, z)], 7);
      assert.equal(grid.cls[grid.idx(x, z)], 7);
      assert.equal(standable(grid, x, z), false);
    }
  }
  assert.equal(grid.h[grid.idx(2.5, 0.5)], 0);
  assert.equal(grid.h[grid.idx(5.5, 0.5)], 8);
  assert.equal(grid.cls[grid.idx(5.5, 0.5)], 5);
  assert.equal(grid.h[grid.idx(9.5, 0.5)], 5);
  assert.equal(grid.cls[grid.idx(9.5, 0.5)], 6);
  assert.equal(standable(grid, 13.5, 0.5), true);
});

test('grid trees use the same minimum and maximum radius as drawn crowns', () => {
  const png = makePngGrid(40, 2);
  const { scene } = parseScene({
    v: 1, size: 8000, trees: [-2000, 50, 900, 10, 300, 1000, 50, 900, 2500, 300],
  });
  const grid = buildSignalGrid(png, scene);
  assert.equal(grid.cls[grid.idx(-20.5, 0.5)], 4);
  assert.equal(grid.cls[grid.idx(-19.5, 0.5)], 4);
  assert.equal(grid.cls[grid.idx(27.5, 0.5)], 4);
  assert.equal(grid.cls[grid.idx(28.5, 0.5)], 0);
});
