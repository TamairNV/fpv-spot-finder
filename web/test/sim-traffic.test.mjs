import test from 'node:test';
import assert from 'node:assert/strict';
import { Roads, Traffic, trafficMesh, place } from '../src/sim/traffic.js';
import { MAJOR, MINOR, SERVICE } from '../src/sim/roads.js';

const road = (...p) => ({ kind: MAJOR, w: 7, p });
function town(n, size) {
  const list = [];
  for (let i = 0; i <= n; i++) for (let j = 0; j < n; j++) {
    const x = (i - n / 2) * size, z = (j - n / 2) * size;
    list.push(road(x, z, x, z + size), road(z, x, z + size, x));
  }
  return list;
}
function start(list, groundAt = () => 0) {
  const t = new Traffic({ groundAt });
  t.setRoads(list); t.step(0, 0, 0);
  return t;
}

test('ends join the middle, service roads stay out, bends leading to loose ends count', () => {
  const { lanes } = new Roads([road(-100, 0, 100, 0), road(0, 1.4, 0, 30, 10, 50), { ...road(0, 0, 0, -100), kind: SERVICE }]);
  assert.equal(lanes.length, 8);
  assert.equal(lanes[0].b.out.length, 3);
  assert.ok(lanes[0].b.out.every(l => l.loose));
});

test('left of the line, nose uphill, height held over missing ground, hits and paint', () => {
  let missing = false;
  const t = start([road(-500, 0, 500, 0)], x => missing ? NaN : 20 + x / 10);
  assert.equal(t.n, 7);
  for (let i = 0; i < t.n; i++) {
    const q = i * 4, dx = 1 - 2 * (t.dir[q + 1] ** 2 + t.dir[q + 2] ** 2);
    assert.equal(t.pos[i * 3 + 2], -Math.sign(dx) * 1.75);
    assert.ok(Math.abs(dx) > 0.99 && Math.abs(dx) < 1);
  }
  const [x, y, z] = t.pos;
  assert.equal(t.hit(x, y + 1, z, 0), 0);
  assert.equal(t.hit(x, y + 1, z + 1.1, 0.22), 0);
  assert.equal(t.hit(x, y + 1, z + 1.1, 0.05), -1);
  assert.equal(t.hit(x, y + 2.4, z, 0.2), -1);
  const mesh = trafficMesh(60);
  place(mesh, t);
  const all = mesh.children, version = all.map((o) => o.instanceColor?.version);
  missing = true; t.step(1 / 60, 0, 0); place(mesh, t);
  assert.equal(t.pos[1], y); assert.equal(all.reduce((s, o) => s + o.count, 0), t.n);
  assert.deepEqual(all.map((o) => o.instanceColor?.version), version);
});

test('opposing lanes have clearance even on the narrowest eligible roads', () => {
  const narrow = start([{ ...road(-200, 0, 200, 0), w: 4, kind: MINOR }]);
  assert.equal(narrow.lanes.length, 0);
  for (const w of [4.5, 5, 6, 6.5, 7]) {
    const { lanes: [a, b] } = new Roads([{ ...road(-100, 0, 100, 0), w }]);
    assert.equal(b.z - a.z, 2 * Math.max(0.95, w * (w < 6.5 ? 0.18 : 0.25)));
  }
});

function run(t, frames, fly = false) {
  const before = new Map();
  let arrivals = 0, distance = 0;
  for (let k = 0; k < frames; k++) {
    const eye = fly ? k / 6 : 0;
    t.step(1 / 60, eye, 0);
    for (let i = 0; i < t.n; i++) {
      const c = t.cars[i], q = i * 4;
      let p = before.get(c);
      if (!p) { p = {}; before.set(c, p); }
      const d = Math.hypot(c.x - p.x, c.y - p.y, c.z - p.z);
      if (k && (p.frame !== k - 1 || p.pace !== c.pace)) {
        assert.ok(Math.hypot(c.x - eye, c.z) >= 190); arrivals++;
      } else if (k) {
        assert.ok(d < 0.5, 'jump ' + d);
        distance += d;
        const dot = p.a * t.dir[q] + p.b * t.dir[q + 1] + p.c * t.dir[q + 2] + p.d * t.dir[q + 3];
        assert.ok(Math.abs(dot) > Math.cos(Math.PI / 60));
      }
      p.frame = k; p.x = c.x; p.y = c.y; p.z = c.z; p.pace = c.pace;
      p.a = t.dir[q]; p.b = t.dir[q + 1]; p.c = t.dir[q + 2]; p.d = t.dir[q + 3];
      for (let j = 0; j < i; j++) {
        const b = t.cars[j], dx = b.x - c.x, dz = b.z - c.z;
        if (dx * dx + dz * dz > 25 || Math.cos(c.yaw - b.yaw) < 0.9) continue;
        const u = Math.cos(c.yaw), v = Math.sin(c.yaw);
        if (Math.abs(dx * v - dz * u) < 1.78 && Math.abs(dx * u + dz * v) < 4.34) assert.fail('overlap at ' + [k, i, j, c.x, c.z, b.x, b.z]);
      }
    }
  }
  if (fly) assert.ok(arrivals > 10);
  return distance;
}

test('five minutes in town, with queues, crossings and turns', () => {
  const list = town(12, 50), t = start(list);
  assert.equal(t.n, 60);
  assert.ok(run(t, 18000) > 40000);
  const pos = t.pos.slice(), dir = t.dir.slice();
  t.setRoads(list); t.step(0, 0, 0);
  assert.deepEqual(t.pos, pos); assert.deepEqual(t.dir, dir);
});

test('new cars stay out of sight as the eye moves', () => run(start(town(30, 55)), 3600, true));

test('cars turn back at loose ends', () => {
  const t = start([road(-70, 0, 70, 0)]);
  assert.ok(run(t, 3600) > 700);
});

test('60 cars and 600 strokes, with room for a busy machine', t => {
  const list = town(17, 45).slice(0, 600), traffic = start(list);
  assert.equal(traffic.n, 60);
  const time = (n, f) => {
    for (let i = 0; i < 20; i++) f();
    const a = performance.now();
    for (let i = 0; i < n; i++) f();
    return (performance.now() - a) / n;
  };
  const build = time(100, () => traffic.setRoads(list)), step = time(3000, () => traffic.step(1 / 60, 0, 0));
  t.diagnostic('setRoads ' + build.toFixed(3) + ' ms, step ' + step.toFixed(3) + ' ms');
  assert.ok(build < 20 && step < 0.75);
});

test('shared square edges do not add lanes and drivers avoid the spur off a loop', () => {
  const loop = road(-90, -90, 90, -90, 90, 90, -90, 90, -90, -90);
  const list = [loop, road(0, -90, 0, -160), road(0, -160, 0, -90)];
  const t = start(list);
  assert.equal(t.lanes.length, 12);
  for (let k = 0; k < 3600; k++) {
    t.step(1 / 60, 0, 0);
    for (let i = 0; i < t.n; i++) assert.ok(!t.cars[i].next.loose);
  }
});

test('reloading the town preserves routes as well as positions', () => {
  const list = town(8, 40), a = start(list), b = start(list);
  for (let k = 0; k < 1200; k++) {
    if (k % 180 === 0) b.setRoads(list);
    a.step(1 / 60, 0, 0); b.step(1 / 60, 0, 0);
    assert.deepEqual(b.pos, a.pos);
    assert.deepEqual(b.dir, a.dir);
  }
});

test('interior vertices join across grid boundaries within 1.5 m', () => {
  for (const delta of [0, 1.5, 1.51]) {
    const { lanes } = new Roads([road(-50, 0, -1, 0, 50, 0), road(-1, -50, -1 + delta, 0, -1, 50)]);
    assert.equal(lanes.length, 8);
    assert.equal(lanes[0].b.out.length, delta <= 1.5 ? 4 : 2);
  }
});

test('first fill leaves 30 m clear', () => {
  const t = start([road(-500, 0, 500, 0)]);
  assert.equal(t.n, 7);
  for (const c of t.cars.slice(0, t.n)) assert.ok(Math.hypot(c.x, c.z) >= 30);
});

test('a jump between consecutive steps fills the new area immediately', () => {
  const t = start(town(40, 50));
  t.step(0, 9, 0);
  const before = t.cars[0].pace;
  t.step(0, 129, 0);
  assert.equal(t.cars[0].pace, before);
  for (const x of [250, 850]) {
    t.step(0, x, 0);
    assert.equal(t.n, 60);
    const distances = t.cars.map(c => Math.hypot(c.x - x, c.z));
    assert.ok(Math.min(...distances) >= 30 && Math.min(...distances) < 200);
  }
});

test('rematching 60 cars after lanes split only inspects local candidates', () => {
  const list = town(17, 45).slice(0, 600), t = start(list);
  assert.equal(t.n, 60);
  let reads = 0;
  for (const c of t.cars) {
    const old = c.l;
    c.l = { ...old, get dx() { reads++; return old.dx; } };
  }
  t.setRoads(list.map(({ p: [x, z, u, v] }) => road(x, z, (x + u) / 2, (z + v) / 2, u, v)));
  assert.ok(t.cars.every(c => !c.withdrawn && c.l.len === 22.5));
  assert.ok(reads < 60 * 100, reads + ' direction reads');
});

test('a road is closed where something stands in it, and only there', async () => {
  const { clearRoads } = await import('../src/sim/traffic.js'), { MINOR, WALK } = await import('../src/sim/roads.js');
  const r = { kind: MINOR, w: 6, p: Float32Array.from([-50, 0, 0, 0, 50, 0]) }, walk = { kind: WALK, w: 2, p: Float32Array.from([-50, 5, 50, 5]) };
  assert.deepEqual(clearRoads([r, walk], () => false), [r, walk]);
  const cut = clearRoads([r], (x) => Math.abs(x - 20) < 2);
  assert.equal(cut.length, 2); assert.equal(cut[0].p[0], -50); assert.ok(cut[0].p.at(-2) < 18); assert.ok(cut[1].p[0] > 22); assert.equal(cut[1].p.at(-2), 50);
  assert.equal(clearRoads([r], (x) => Math.abs(x - 20) < 1 || Math.abs(x - 30) < 1).length, 2);          // no lane of a few metres between two obstacles
  const up = clearRoads([{ ...r, up: true, on: [true, true], y: Float32Array.from([1, 5, 1]) }], (x, z, y) => y > 4.7);
  assert.equal(up.length, 2); assert.deepEqual(up[0].on, [true, false]); assert.equal(up[0].y.length, up[0].p.length / 2);
});

test('a narrow pier beside the middle of a road is seen', async () => {
  const { clearRoads } = await import('../src/sim/traffic.js'), { MINOR } = await import('../src/sim/roads.js');
  assert.notEqual(clearRoads([{ kind: MINOR, w: 8, p: Float32Array.from([0, 0, 12, 0]) }], (x, z) => Math.hypot(x - 4.5, z - 2) < 0.8).length, 1);
});

test('on one-way roads everything runs the way they are drawn, round a roundabout too, and leaves where they end', () => {
  const ring = Float32Array.from([...Array(17).keys()].flatMap((k) => { const a = (k / 16) * 2 * Math.PI; return [Math.cos(a) * 22, Math.sin(a) * 22]; }));          // clockwise seen from above: x east, z south
  const one = (...p) => ({ kind: MAJOR, w: 7.3, one: true, fast: true, p: Float32Array.from(p) });
  const list = [{ kind: MAJOR, w: 7.3, one: true, p: ring }, one(-240, -4, -22, 0), one(22, 0, 240, 4)], { lanes } = new Roads(list);
  assert.equal(lanes.filter((l) => l.no).length * 2, lanes.length); const t = new Traffic({ groundAt: () => 0, seed: 3 }); t.setRoads(list);
  let seen = 0, fast = 0;
  for (let i = 0; i < 60 * 60; i++) {
    t.step(1 / 60, 0, 0); if (i === 1800) t.setRoads(list);
    for (let k = 0; k < t.n; k++) { const c = t.cars[k]; seen++; assert.ok(!c.l.no); fast = Math.max(fast, c.v); if (Math.abs(c.x) > 60) assert.ok(Math.cos(c.yaw) > 0.9, `${c.x} ${c.yaw}`); }
  }
  assert.ok(seen > 1000 && fast > 14, `${seen} ${fast}`);
});

test('two lanes one way: cars keep left, and nobody waits where a slip road leaves', () => {
  const list = [{ kind: MAJOR, w: 7.3, one: true, fast: true, p: Float32Array.of(-200, 0, 0, 0) }, { kind: MAJOR, w: 7.3, one: true, fast: true, p: Float32Array.of(0, 0, 200, 0) }, { kind: MAJOR, w: 5, one: true, p: Float32Array.of(0, 0, 150, -60) }];
  const { lanes } = new Roads(list), l = lanes.find((q) => !q.no); assert.ok(l.z < -1.5, 'left of someone who drives east is north'); assert.ok(!l.b.meet); assert.equal(l.wait, 0);
  const merge = new Roads([...list.slice(0, 2), { kind: MAJOR, w: 5, one: true, p: Float32Array.of(-150, -60, 0, 0) }]).lanes.find((q) => !q.no); assert.ok(merge.b.meet, 'they take turns where one joins');
});

test('a car on a fast road sees a taken junction in time: none stops dead', () => {
  const road = (one, ...p) => ({ kind: 0, w: 7.3, pave: false, ...(one ? { one: true, fast: true } : null), p: Float32Array.from(p) });
  const net = [road(true, -400, 0, 0, 0), road(true, 0, 0, 400, 0), road(false, 0, -400, 0, 0), road(false, 0, 0, 0, 400)], dt = 1 / 60;
  let worst = 0, quick = 0;
  for (let seed = 1; seed <= 4; seed++) {
    const t = new Traffic({ groundAt: () => 0, seed, max: 60 }), last = new Map(); t.setRoads(net);
    for (let k = 0; k < 150 * 60; k++) {
      t.step(dt, 0, 0);
      const now = new Set(t.cars.slice(0, t.n)); for (const c of last.keys()) if (!now.has(c)) last.delete(c);
      for (const c of now) {
        const was = last.get(c), v = Math.min(c.v, c.advance / dt); quick = Math.max(quick, v);
        if (was?.age > 300 && Math.hypot(c.x, c.z) < 150) worst = Math.max(worst, was.v - v);          // the far edge, where cars come and go, doesn't count
        last.set(c, { v, age: (was?.age || 0) + 1 });
      }
    }
  }
  assert.ok(quick > 22, String(quick)); assert.ok(worst < 1.5, `${(worst * 3.6).toFixed(0)} km/h gone in one picture`);
});
