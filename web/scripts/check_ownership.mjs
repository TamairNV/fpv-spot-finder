#!/usr/bin/env node
// Measure published spots whose region is not the owner under:
//   (a) the old web/src/national.js rule (nearest centre in lon/lat boxes)
//   (b) the new web/src/national.js ownerOf rule (seams.owner: hand-made before grid, nearest BNG centre)
// Also verifies zero projection drift between JS lonlatToBng and exact preview.bng across all spots.
//
// Usage: node web/scripts/check_ownership.mjs [path/to/web/public/data]

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lonlatToBng, ownerOf } from '../src/national.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(process.argv[2] || join(HERE, '..', 'public', 'data'));
const GRID_KEY = /^g[a-z]{2}\d{2}$/;

function legacyOwnerOf(regions, lon, lat) {
  let best = null, bestD = Infinity;
  const k = Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    const [w, s, e, n] = r.bbox;
    if (lon < w || lon > e || lat < s || lat > n) continue;
    const d = ((lon - r.center[0]) * k) ** 2 + (lat - r.center[1]) ** 2;
    if (d < bestD) { best = i; bestD = d; }
  }
  return best;
}

function exactBngOwnerOf(regions, x, y) {
  let best = null, bestTier = Infinity, bestD = Infinity;
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i], [xmin, ymin, xmax, ymax] = r.bbox_bng;
    if (!(x >= xmin && x < xmax && y >= ymin && y < ymax)) continue;
    const tier = r.hand ? 0 : 1;
    const cx = (xmin + xmax) / 2, cy = (ymin + ymax) / 2;
    const d = (x - cx) ** 2 + (y - cy) ** 2;
    if (tier < bestTier || (tier === bestTier && d < bestD)) {
      best = i;
      bestTier = tier;
      bestD = d;
    }
  }
  return best;
}

const rawRegions = JSON.parse(readFileSync(join(DATA_DIR, 'regions.json'), 'utf8'));
const hasNativeBng = rawRegions.every((r) => Array.isArray(r.bbox_bng) && r.bbox_bng.length === 4);

// Enrich regions from <region>/meta.json when regions.json has not been regenerated yet.
const bngRegions = rawRegions.map((r) => {
  const metaPath = join(DATA_DIR, r.key, 'meta.json');
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  return {
    ...r,
    bbox_bng: r.bbox_bng || meta.region.bbox_bng,
    hand: typeof r.hand === 'boolean' ? r.hand : !GRID_KEY.test(r.key),
  };
});

const drones = new Set();
const byDrone = new Map();
const byRegion = new Map();
let totalSpots = 0;
let oldWrong = 0;
let newWrong = 0;
let fallbackWrong = 0;
let projFlips = 0;
let maxProjErr = 0;
let handOverGridRestored = 0;
let tiltedEdgeRestored = 0;

function bump(map, key) {
  let v = map.get(key);
  if (!v) { v = { total: 0, oldWrong: 0, newWrong: 0, byDrone: new Map() }; map.set(key, v); }
  return v;
}

for (let i = 0; i < rawRegions.length; i++) {
  const key = rawRegions[i].key;
  const meta = JSON.parse(readFileSync(join(DATA_DIR, key, 'meta.json'), 'utf8'));
  const profiles = Object.keys(meta.profiles || {});
  const regStat = bump(byRegion, key);

  for (const prof of profiles) {
    const spotsPath = join(DATA_DIR, key, `spots_${prof}.geojson`);
    if (!existsSync(spotsPath)) continue;
    drones.add(prof);
    const dStat = bump(byDrone, prof);
    let rd = regStat.byDrone.get(prof);
    if (!rd) { rd = { total: 0, oldWrong: 0, newWrong: 0 }; regStat.byDrone.set(prof, rd); }

    const { features } = JSON.parse(readFileSync(spotsPath, 'utf8'));
    for (const f of features) {
      const [lon, lat] = f.geometry.coordinates;
      const oOld = legacyOwnerOf(rawRegions, lon, lat);
      const oNew = ownerOf(bngRegions, lon, lat);
      const oFb = hasNativeBng ? oNew : ownerOf(rawRegions, lon, lat);

      totalSpots++;
      dStat.total++;
      regStat.total++;
      rd.total++;

      if (oOld !== i) {
        oldWrong++;
        dStat.oldWrong++;
        regStat.oldWrong++;
        rd.oldWrong++;
        if (oNew === i) {
          if (bngRegions[i].hand && oOld != null && !bngRegions[oOld].hand) handOverGridRestored++;
          else tiltedEdgeRestored++;
        }
      }
      if (oNew !== i) {
        newWrong++;
        dStat.newWrong++;
        regStat.newWrong++;
        rd.newWrong++;
      }
      if (oFb !== i) fallbackWrong++;

      const bng = f.properties?.preview?.bng;
      if (Array.isArray(bng) && bng.length === 2) {
        const [ex, ey] = lonlatToBng(lon, lat);
        const err = Math.hypot(ex - bng[0], ey - bng[1]);
        if (err > maxProjErr) maxProjErr = err;
        const oExact = exactBngOwnerOf(bngRegions, bng[0], bng[1]);
        if (oExact !== oNew) projFlips++;
      }
    }
  }
}

const pct = (n, t) => (t ? `${((100 * n) / t).toFixed(2)}%` : '0.00%');
const pad = (s, n) => String(s).padEnd(n);
const rpad = (s, n) => String(s).padStart(n);

console.log(`Data dir: ${DATA_DIR} (${rawRegions.length} regions, regions.json has bbox_bng: ${hasNativeBng})`);
console.log(`Total published spots: ${totalSpots}`);
console.log(`  (a) Old national.js rule (lon/lat nearest): ${oldWrong} / ${totalSpots} (${pct(oldWrong, totalSpots)})`);
console.log(`  (b) New national.js rule (BNG seams.owner): ${newWrong} / ${totalSpots} (${pct(newWrong, totalSpots)})`);
if (!hasNativeBng) {
  console.log(`  (b-fallback) New rule without bbox_bng:     ${fallbackWrong} / ${totalSpots} (${pct(fallbackWrong, totalSpots)})`);
}
console.log(`  Restored by new rule: ${oldWrong - newWrong} (${handOverGridRestored} hand-over-grid + ${tiltedEdgeRestored} tilted-box edge)`);
console.log(`  Projection check vs preview.bng: max error ${maxProjErr.toFixed(3)} m, owner flips: ${projFlips}`);

console.log('\nPer drone:');
for (const prof of drones) {
  const s = byDrone.get(prof);
  console.log(
    `  ${pad(prof, 12)} total=${rpad(s.total, 6)}  old=${rpad(s.oldWrong, 4)} (${rpad(pct(s.oldWrong, s.total), 6)})  new=${rpad(s.newWrong, 4)} (${rpad(pct(s.newWrong, s.total), 6)})`
  );
}

function printTop10(label, field) {
  console.log(`\n10 worst regions — ${label}:`);
  const rows = [...byRegion.entries()]
    .filter(([, s]) => s[field] > 0)
    .sort((a, b) => b[1][field] - a[1][field] || a[0].localeCompare(b[0]))
    .slice(0, 10);
  if (!rows.length) {
    console.log('  (none)');
    return;
  }
  for (const [key, s] of rows) {
    const perD = [...drones]
      .map((p) => {
        const d = s.byDrone.get(p);
        return d ? `${p}:${d[field]}` : `${p}:0`;
      })
      .join(' ');
    console.log(
      `  ${pad(key, 16)} ${rpad(s[field], 4)}/${rpad(s.total, 4)} (${rpad(pct(s[field], s.total), 6)})  [${perD}]`
    );
  }
}

printTop10('(a) old national.js rule', 'oldWrong');
printTop10('(b) new national.js rule (BNG seams.owner)', 'newWrong');
