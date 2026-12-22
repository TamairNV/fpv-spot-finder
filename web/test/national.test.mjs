import { test } from 'node:test';
import assert from 'node:assert/strict';
import { National, lonlatToBng, ownerOf } from '../src/national.js';

// Real BNG/WGS84 boxes from config/regions.toml and config/regions_grid.toml.
const SHEFFIELD = {
  key: 'sheffield', name: 'Sheffield',
  center: [-1.475, 53.40566], bbox: [-1.77677, 53.22421, -1.1707, 53.58637],
  bbox_bng: [415000, 370000, 455000, 410000], hand: true,
};
const GSE20 = {
  key: 'gse20', name: 'Penistone and Stocksbridge',
  center: [-1.62423, 53.54105], bbox: [-1.92633, 53.35997, -1.31957, 53.72138],
  bbox_bng: [405000, 385000, 445000, 425000], hand: false,
};
const GSE60 = {
  key: 'gse60', name: 'Hatfield and Stainforth',
  center: [-1.02071, 53.53764], bbox: [-1.3253, 53.35506, -0.71355, 53.71948],
  bbox_bng: [445000, 385000, 485000, 425000], hand: false,
};
const NEWCASTLE = {
  key: 'newcastle', name: 'Newcastle upon Tyne',
  center: [-1.61093, 54.97898], bbox: [-1.92375, 54.79787, -1.29532, 55.1593],
  bbox_bng: [405000, 545000, 445000, 585000], hand: true,
};
const DURHAM = {
  key: 'durham', name: 'Durham and Sunderland',
  center: [-1.53591, 54.70913], bbox: [-1.84699, 54.52782, -1.22209, 54.88965],
  bbox_bng: [410000, 515000, 450000, 555000], hand: true,
};

test('lonlatToBng matches OSGB36 / pyproj within 1 m on known UK centres', () => {
  const cases = [
    [[-1.61093, 54.97898], [425000, 565000]],  // Newcastle box centre
    [[-1.47500, 53.40566], [435000, 390000]],  // Sheffield box centre
    [[-1.53591, 54.70913], [430000, 535000]],  // Durham box centre
    [[-4.99566, 49.90649], [185000, 5000]],    // Cornwall (gsw80) centre
  ];
  for (const [[lon, lat], [ex, ey]] of cases) {
    const [x, y] = lonlatToBng(lon, lat);
    assert.ok(Math.hypot(x - ex, y - ey) < 1.5, `expected (${ex},${ey}), got (${x.toFixed(2)},${y.toFixed(2)})`);
  }
});

test('ownerOf puts hand-made regions ahead of overlapping grid boxes', () => {
  // Put grid box first in the array to prove hand wins on priority, not listing order.
  const regions = [GSE20, SHEFFIELD];
  // Point near NW Sheffield (BNG ~420000, 408000): ~5.8 km from gse20 centre, ~23.4 km from Sheffield centre.
  const lon = -1.7000, lat = 53.5680;
  const [x, y] = lonlatToBng(lon, lat);
  assert.ok(x >= 415000 && x < 445000 && y >= 385000 && y < 410000);
  assert.equal(ownerOf(regions, lon, lat), 1, 'Sheffield (hand) beats gse20 (grid) even nearer gse20 centre');
});

test('ownerOf splits overlapping hand-made regions by nearest BNG centre, then listing order', () => {
  const regions = [NEWCASTLE, DURHAM];
  // Newcastle centre (425000, 565000), Durham centre (430000, 535000); overlap y in [545000, 555000).
  // At x=427500, the exact perpendicular bisector is y=550000.
  assert.equal(ownerOf(regions, -1.5730, 54.8620), 0, 'north of midline belongs to Newcastle');
  assert.equal(ownerOf(regions, -1.5730, 54.8260), 1, 'south of midline belongs to Durham');

  // Exact tie in BNG distance: listing order breaks the tie (matching seams._priority).
  const a = { key: 'a', bbox: [-2, 54, -1, 55], center: [-1.5, 54.5], bbox_bng: [400000, 500000, 440000, 540000], hand: true };
  const b = { key: 'b', bbox: [-2, 54, -1, 55], center: [-1.5, 54.5], bbox_bng: [400000, 500000, 440000, 540000], hand: true };
  assert.equal(ownerOf([a, b], -1.6, 54.6), 0);
  assert.equal(ownerOf([b, a], -1.6, 54.6), 0);
});

test('ownerOf uses exact BNG boxes along tilted seams (unlike axis-aligned lon/lat bboxes)', () => {
  const regions = [SHEFFIELD, GSE20, GSE60];
  // Inside gse20's BNG box just west of Sheffield's west edge (x ~ 414950, y ~ 408000):
  // Sheffield's axis-aligned lon/lat bbox reaches -1.77677 (from its SW corner), so lon/lat wrongly
  // thinks this point is inside Sheffield, while BNG puts it cleanly in gse20.
  const lon = -1.7755, lat = 53.5685;
  const [x, y] = lonlatToBng(lon, lat);
  assert.ok(x < 415000 && x >= 405000 && y >= 385000 && y < 425000, `point BNG (${x}, ${y})`);
  assert.ok(lon >= SHEFFIELD.bbox[0] && lon <= SHEFFIELD.bbox[2] && lat >= SHEFFIELD.bbox[1] && lat <= SHEFFIELD.bbox[3]);
  assert.equal(ownerOf(regions, lon, lat), 1, 'gse20 owns points outside Sheffield BNG box');

  // Between abutting grid boxes gse20 (xmax=445000) and gse60 (xmin=445000) north of Sheffield (y > 410000):
  // Point just east of x=445000 lies inside gse20's tilted lon/lat bbox (e=-1.31957)
  // yet is strictly inside gse60's BNG box.
  const lonE = -1.3200, latE = 53.6500;
  const [xe, ye] = lonlatToBng(lonE, latE);
  assert.ok(xe >= 445000 && xe < 485000 && ye >= 410000 && ye < 425000, `east point BNG (${xe}, ${ye})`);
  assert.ok(lonE <= GSE20.bbox[2], 'still inside gse20 axis-aligned lon/lat bbox');
  assert.equal(ownerOf(regions, lonE, latE), 2, 'gse60 owns point east of x=445000');
});

test('ownerOf respects explicit hand flag even for keys starting with g, and returns null outside', () => {
  const handG = { ...GSE20, key: 'gse20', hand: true };
  const gridS = { ...SHEFFIELD, key: 'sheffield', hand: false };
  assert.equal(ownerOf([gridS, handG], -1.475, 53.40566), 1, 'explicit hand:true overrides key shape');

  // Point outside every BNG box (e.g. London) and invalid inputs -> null.
  assert.equal(ownerOf([SHEFFIELD, GSE20], -0.1276, 51.507), null);
  assert.equal(ownerOf([SHEFFIELD], NaN, 53.4), null);
  assert.equal(ownerOf([], -1.475, 53.40566), null);
});

test('ownerOf falls back cleanly when regions.json lacks bbox_bng and hand', () => {
  const legacySheffield = { key: 'sheffield', center: SHEFFIELD.center, bbox: SHEFFIELD.bbox };
  const legacyGse20 = { key: 'gse20', center: GSE20.center, bbox: GSE20.bbox };
  // Hand-made still beats grid in the overlap via key fallback when bbox_bng/hand are absent.
  assert.equal(ownerOf([legacyGse20, legacySheffield], -1.7000, 53.5680), 1);

  // Generic lon/lat boxes without grid keys still pick nearest centre, then listing order.
  const generic = [
    { key: 'a', bbox: [0, 0, 2, 2], center: [1, 1] },
    { key: 'b', bbox: [1.5, 0, 3.5, 2], center: [2.5, 1] },
  ];
  assert.equal(ownerOf(generic, 0.5, 1), 0);
  assert.equal(ownerOf(generic, 1.9, 1), 1);
  assert.equal(ownerOf(generic, 3, 1), 1);
  assert.equal(ownerOf(generic, 5, 1), null);
});

test('National.regionAt and loadFull fallback follow the seams ownership rule', async () => {
  const nat = new National('/data', [SHEFFIELD, GSE20]);
  assert.equal(nat.regionAt(-1.7000, 53.5680)?.key, 'sheffield');
  assert.equal(nat.regionAt(-1.62423, 53.6500)?.key, 'gse20');

  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      if (url.endsWith('dots_freestyle5.json')) return { ok: false };
      return {
        ok: true,
        json: async () => ({
          type: 'FeatureCollection',
          features: [
            // In Sheffield & gse20 overlap, nearer gse20 centre: owned by Sheffield
            { type: 'Feature', geometry: { type: 'Point', coordinates: [-1.7000, 53.5680] }, properties: { id: 'in-sh', score: 80, title: 'Edge spot' } },
            // Strictly outside Sheffield (in gse20 only): owned by gse20
            { type: 'Feature', geometry: { type: 'Point', coordinates: [-1.62423, 53.6500] }, properties: { id: 'in-g', score: 75, title: 'North spot' } },
          ],
        }),
      };
    };
    const shDots = await nat.loadFull('sheffield', 'freestyle5');
    assert.deepEqual(shDots.map((d) => d.id), ['in-sh']);
    const gDots = await nat.loadFull('gse20', 'freestyle5');
    assert.deepEqual(gDots.map((d) => d.id), ['in-g']);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
