// The ground at the borders between squares, equally deep on both sides where there is water: each square only lowers it under its
// own (dipped() in src/sim/tilebuild.js), which left steps of up to 5 m in river banks. Writes key `dip` ([point, cm, ...],
// docs/world-contract.md) into the squares that need it. The last step for a region; safe to run again.
//   node web/scripts/water_borders.mjs <world dir> [--beside <world dir of a region next door>]... [--check]
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { dipped } from '../src/sim/tilebuild.js';

const LEAST_M = 0.03;

/** The squares that share point (i, j) of the ground: [dx, dy, i, j] each, dy to the north, row 0 is the north side */
export function sharing(i, j, gn) {
  const e = gn - 1, X = j === 0 ? [[0, 0], [-1, e]] : j === e ? [[0, e], [1, 0]] : [[0, j]], Y = i === 0 ? [[0, 0], [1, e]] : i === e ? [[0, e], [-1, 0]] : [[0, i]];
  return Y.flatMap(([dy, a]) => X.map(([dx, b]) => [dx, dy, a, b]));
}

/** The points of square key's border that a neighbour has lower. edge(key) -> its own lowered ground (metres), or null */
export function needs(key, gn, edge) {
  const own = edge(key), [x, y] = key.split('_').map(Number), out = [], e = gn - 1;
  for (let i = 0; i < gn; i++) for (let j = 0; j < gn; j += i === 0 || i === e ? 1 : e) {
    let lo = Infinity;
    for (const [dx, dy, a, b] of sharing(i, j, gn)) { const o = dx || dy ? edge(`${x + dx}_${y + dy}`) : null; if (o) lo = Math.min(lo, o[a * gn + b]); }
    if (lo < own[i * gn + j] - LEAST_M) out.push(i * gn + j, Math.round(lo * 100));
  }
  return out;
}

function main(argv) {
  const dirs = [argv[0]], check = argv.includes('--check');
  argv.forEach((a, i) => { if (a === '--beside') dirs.push(argv[i + 1]); });
  const { size, gn, tiles } = JSON.parse(fs.readFileSync(`${dirs[0]}/index.json`)), S = size > 1000 ? size / 100 : size, known = new Map();
  const edge = (k) => {          // only the border is kept: a region has 10,000 squares
    if (!known.has(k)) {
      const d = dirs.find((q) => fs.existsSync(`${q}/${k}.json`));
      let g = null;
      if (d) { const raw = JSON.parse(fs.readFileSync(`${d}/${k}.json`)); g = Float32Array.from(raw.g, (v) => v / 100); dipped(g, gn, S, raw.water); const only = {}; for (let i = 0; i < gn; i++) for (const q of [i, (gn - 1) * gn + i, i * gn, i * gn + gn - 1]) only[q] = g[q]; g = only; }
      known.set(k, g);
    }
    return known.get(k);
  };
  let changed = 0, points = 0, deepest = 0, wrote = 0;
  for (const k of tiles) {
    const list = needs(k, gn, edge), f = `${dirs[0]}/${k}.json`;
    if (list.length) { changed++; points += list.length / 2; for (let q = 0; q < list.length; q += 2) deepest = Math.max(deepest, edge(k)[list[q]] - list[q + 1] / 100); }
    if (check) continue;
    const text = fs.readFileSync(f, 'utf8');
    if (!list.length && !text.includes('"dip"')) continue;
    const raw = JSON.parse(text);
    if (JSON.stringify(raw.dip || []) === JSON.stringify(list)) continue;
    if (list.length) raw.dip = list; else delete raw.dip;
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(raw)); fs.renameSync(`${f}.tmp`, f); wrote++;          // a new file: folders share theirs by hard links
  }
  console.log(`${tiles.length} squares, ${changed} lower at a border than they knew (${points} points, by ${deepest.toFixed(2)} m at most), ${wrote} written`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
