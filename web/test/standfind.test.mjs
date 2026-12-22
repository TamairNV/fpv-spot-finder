import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pickLabel, standable, findStands, standScore, nearScore, marginTo, cellIndex, EYE,
} from '../src/standfind.js';
import { linkMargin, pathSamples, DEFAULTS } from '../src/signal.js';

// A square preview grid like preview3d.js decodes: n x n cells of `res` metres, x = east, z = -north,
// cell (i, j) centred at x = (j + 0.5) * res - half, z = (i + 0.5) * res - half.
function makeGrid(n = 80, res = 2, fill = () => ({})) {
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
  return { w: n, res, cls, h, g };
}

// stations every `step` metres on a straight line from a to b, `alt` metres up
function lineStations(a, b, alt = 5, step = 8) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const k = Math.max(1, Math.ceil(len / step));
  return Array.from({ length: k + 1 }, (_, i) => ({ x: a[0] + ((b[0] - a[0]) * i) / k, y: alt, z: a[1] + ((b[1] - a[1]) * i) / k }));
}

const S = { ...DEFAULTS };

test('water, trees, buildings and hard things are never standable', () => {
  for (const cls of [1, 4, 5, 7]) {
    const grid = makeGrid(20, 2, () => ({ cls, h: cls === 1 ? 0 : 8 }));
    assert.equal(standable(grid, 0, 0), false, `class ${cls}`);
  }
  for (const cls of [0, 3, 6]) {
    const grid = makeGrid(20, 2, () => ({ cls, h: cls === 6 ? 7 : 0 }));
    assert.equal(standable(grid, 0, 0), true, `class ${cls}`);
  }
});

test('a bush or wall on open ground is not standable, the open ground next to it is', () => {
  const grid = makeGrid(20, 2, (x) => (x > 0 && x < 2 ? { cls: 0, h: 1.5 } : {}));
  assert.equal(standable(grid, 1, 0), false);
  assert.equal(standable(grid, -3, 0), true);
});

test('a road is standable only near its edge', () => {
  // road from x = -10 to 10, grass either side
  const grid = makeGrid(40, 2, (x) => (Math.abs(x) < 10 ? { cls: 2 } : {}));
  assert.equal(standable(grid, 0, 0), false, 'middle of the road');
  assert.equal(standable(grid, 9, 0), true, 'kerb side');
});

test('a no-go legal zone is not standable', () => {
  const grid = makeGrid(20, 2);
  assert.equal(standable(grid, 0, 0, () => true), false);
  assert.equal(standable(grid, 0, 0, () => false), true);
});

test('the fast margin matches linkMargin with pathSamples', () => {
  // hilly ground with a wood and a wall, so knife edges and foliage both count
  const grid = makeGrid(60, 2, (x, z) => {
    const g = 3 * Math.sin(x / 13) + 2 * Math.cos(z / 9);
    if (x > 5 && x < 15 && z > -20 && z < 20) return { cls: 4, h: 12, g };
    if (x > -12 && x < -10) return { cls: 7, h: 4, g };
    return { g };
  });
  const env = { res: grid.res, g: grid.g, h: grid.h, cls: grid.cls, idx: (x, z) => cellIndex(grid, x, z) };
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let t = 0; t < 40; t++) {
    const px = rnd() * 100 - 50, pz = rnd() * 100 - 50;
    const pilot = { x: px, z: pz, y: env.g[env.idx(px, pz)] + EYE, heading: rnd() * 360 };
    const target = { x: rnd() * 110 - 55, y: 2 + rnd() * 10, z: rnd() * 110 - 55 };
    const settings = { ...S, antenna: t % 2 ? 'patch' : 'pagoda', powerMw: 200 };
    const want = linkMargin(settings, pilot, target, pathSamples(env, pilot, target.x, target.z)).margin;
    const got = marginTo(grid, settings, pilot, target).margin;
    assert.ok(Math.abs(got - want) < 1e-6, `${got} vs ${want}`);
  }
});

test('a path next to the line is picked as "Nearest the path"', () => {
  // open ground, a footpath running north-south at x = -20, the line runs north-south at x = 0
  const grid = makeGrid(80, 2, (x) => (x > -22 && x < -18 ? { cls: 3 } : {}));
  const st = lineStations([0, -50], [0, 50]);
  const res = findStands(grid, st, S, { step: 4 });
  const pick = res.picks.find((p) => p.kind === 'path' || p.also.includes('path'));
  assert.ok(pick, JSON.stringify(res.picks));
  assert.ok(pick.walkM <= 2, `walk ${pick.walkM}`);
  assert.ok(Math.abs(pick.x + 20) <= 3, `x ${pick.x}`);
});

test('a wall between a cell and the line lowers its sight', () => {
  // line along z = -40 (north); two cells 30 m south of it, one behind a tall wall
  const grid = makeGrid(80, 2, (x, z) => (x < 0 && z > -20 && z < -16 ? { cls: 5, h: 12 } : {}));
  const st = lineStations([-30, -40], [30, -40]);
  const res = findStands(grid, st, S, { step: 4 });
  const at = (x, z) => res.details(x, z);
  const behind = at(-14, -10), open = at(14, -10);
  assert.ok(behind && open);
  assert.ok(behind.sightPct < open.sightPct, `${behind.sightPct} vs ${open.sightPct}`);
});

test('beyond 300 m scores below near with equal signal and sight', () => {
  assert.ok(nearScore(420) < nearScore(80));
  assert.ok(standScore({ signal: 0.9, sight: 1, distM: 420 }) < standScore({ signal: 0.9, sight: 1, distM: 80 }));
  assert.ok(nearScore(80) === 1);
});

test('a far cell on a big tile scores below a near one', () => {
  const grid = makeGrid(200, 4);
  const st = lineStations([-30, -360], [30, -360], 5);
  const res = findStands(grid, st, { ...S, powerMw: 1000, system: 'digital' }, { step: 8 });
  const near = res.details(0, -330), far = res.details(0, 360);
  assert.ok(near && far);
  assert.ok(far.score < near.score, `${far.score} vs ${near.score}`);
});

test('cells on the line itself are left out', () => {
  const grid = makeGrid(80, 2);
  const st = lineStations([0, -50], [0, 50]);
  const res = findStands(grid, st, S, { step: 4 });
  assert.equal(res.details(2, 10), null);
  assert.ok(res.details(20, 10));
});

test('an all-tree tile gives no picks', () => {
  const grid = makeGrid(80, 2, () => ({ cls: 4, h: 15 }));
  const res = findStands(grid, lineStations([0, -50], [0, 50], 20), S, { step: 4 });
  assert.equal(res.picks.length, 0);
  assert.ok(Number.isNaN(res.cells[0]));
});

test('picks are at least 15 m apart', () => {
  const grid = makeGrid(80, 2, (x) => (x > -22 && x < -18 ? { cls: 3 } : {}));
  const res = findStands(grid, lineStations([0, -50], [0, 50]), S, { step: 4 });
  assert.ok(res.picks.length >= 1);
  for (let a = 0; a < res.picks.length; a++) {
    for (let b = a + 1; b < res.picks.length; b++) {
      const d = Math.hypot(res.picks[a].x - res.picks[b].x, res.picks[a].z - res.picks[b].z);
      assert.ok(d >= 15, `${d}`);
    }
  }
  for (const p of res.picks) {
    assert.ok(p.signalPct >= 0 && p.signalPct <= 100);
    assert.ok(p.sightPct >= 0 && p.sightPct <= 100);
  }
});

test('a 160 x 160 tile with a long line finishes in under 1.5 s', () => {
  const grid = makeGrid(160, 2, (x, z) => {
    const g = 4 * Math.sin(x / 30) * Math.cos(z / 25);
    if ((Math.floor(x / 24) + Math.floor(z / 24)) % 5 === 0) return { cls: 4, h: 14, g };
    if ((Math.floor(x / 40) * 7 + Math.floor(z / 40)) % 9 === 0) return { cls: 5, h: 9, g };
    return { g, cls: Math.abs(x - z) < 3 ? 3 : 0 };
  });
  // a 600 m wiggly line
  const st = [];
  for (let s = 0; s <= 600; s += 8) st.push({ x: 100 * Math.sin(s / 60), y: 6 + 3 * Math.sin(s / 40), z: -140 + (s / 600) * 280 });
  const t0 = performance.now();
  const res = findStands(grid, st, S, { step: 4 });
  const ms = performance.now() - t0;
  assert.ok(ms < 1500, `${ms.toFixed(0)} ms`);
  assert.ok(!res.timedOut);
  assert.ok(res.picks.length >= 1);
});

test('time-boxed: stops early and still returns what it has', () => {
  const grid = makeGrid(160, 2);
  const st = lineStations([0, -100], [0, 100]);
  let t = 0;
  const res = findStands(grid, st, S, { step: 4, maxMs: 10, now: () => (t += 1) });
  assert.ok(res.timedOut);
  assert.ok(res.evaluated > 0);
});

test('progress is reported with partial cells', () => {
  const grid = makeGrid(80, 2);
  const seen = [];
  findStands(grid, lineStations([0, -50], [0, 50]), S, { step: 4, onProgress: (cells, frac) => seen.push(frac) });
  assert.ok(seen.length >= 2);
  assert.ok(seen.every((f, i) => f > 0 && f <= 1 && (i === 0 || f >= seen[i - 1])));
});

test('the worker job posts progress, then done with picks', async () => {
  const { runStandJob } = await import('../src/standfind.js');
  const grid = makeGrid(80, 2, (x) => (x > -22 && x < -18 ? { cls: 3 } : {}));
  const legal = new Uint8Array(80 * 80);
  for (let k = 0; k < legal.length; k++) if (k % 80 > 60) legal[k] = 1;   // east side is a no-go zone
  const msgs = [];
  runStandJob({ grid, stations: lineStations([0, -50], [0, 50]), settings: S, legal }, (m) => msgs.push(m));
  const done = msgs.at(-1);
  assert.ok(msgs.slice(0, -1).every((m) => m.progress > 0 && m.cells instanceof Float32Array));
  assert.equal(done.done, true);
  assert.ok(done.picks.length >= 1);
  for (const p of done.picks) assert.ok(p.x < 42, `pick in the no-go zone at x ${p.x}`);
  assert.ok(typeof done.picks[0].signalPct === 'number' && !('details' in done));
});

test('a pick only claims the whole line when it really sees it', () => {
  assert.equal(pickLabel({ kind: 'sight', sightPct: 97 }), 'Sees the whole line');
  assert.equal(pickLabel({ kind: 'sight', sightPct: 95 }), 'Sees the whole line');
  assert.equal(pickLabel({ kind: 'sight', sightPct: 60 }), 'Best view of the line');
  assert.equal(pickLabel({ kind: 'signal', also: ['sight'], sightPct: 60 }), 'Best signal · Best view');
  assert.equal(pickLabel({ kind: 'signal', also: ['sight'], sightPct: 99 }), 'Best signal · Sees the whole line');
  assert.equal(pickLabel({ kind: 'path', also: [], sightPct: 30 }), 'Nearest the path');
  assert.equal(pickLabel({ kind: 'signal', also: ['sight', 'path'], sightPct: 70 }), 'Best signal · Best view · Nearest the path');
});

test('2 m tiles keep short legacy samples and check cells skipped on long rays', () => {
  const grid = makeGrid(160, 2, (x) => x === 1 ? { cls: 7, h: 9 } : {});
  const pilot = { x: -149, y: EYE, z: 1 };
  const short = { x: -49, y: 2, z: 1 };
  const samples = pathSamples(grid, pilot, short.x, short.z);
  assert.deepEqual(samples.map(({ u }) => u), Array.from({ length: 49 }, (_, i) => (i + 1) / 50));
  assert.equal(marginTo(grid, S, pilot, short).blocked, false);
  const long = { x: 149, y: 2, z: 1 };
  assert.equal(marginTo(grid, S, pilot, long).blocked, true);
});
