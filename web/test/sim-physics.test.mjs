import test from 'node:test';
import assert from 'node:assert/strict';
import { stickRate, throttleCurve, parseBetaflight } from '../src/sim/rates.js';
import { QUADS, QUAD_KEYS } from '../src/sim/quads.js';
import { Quad, STEP } from '../src/sim/physics.js';
import { SimWorld } from '../src/sim/world.js';

const flat = (extra = {}) => new SimWorld({ half: 160, groundAt: () => 0, ...extra });
const run = (q, w, secs, each) => { for (let i = 0, n = Math.round(secs / STEP); i < n; i++) { each?.(i * STEP); q.step(w); } };
const fly = (key, y = 50) => { const q = new Quad(QUADS[key], { infiniteBattery: true }); q.reset(0, y, 0, 0); q.armed = true; q.n.fill(0.4); return q; };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} ±${tol}`);

test('rates match Betaflight', () => {
  const a = { rc: 7, srate: 67, expo: 0 };
  near(stickRate('actual', a, 1), 670, 1e-9);
  near(stickRate('actual', a, 0.5), 0.5 * 70 + 600 * 0.25, 1e-9);
  near(stickRate('actual', a, -1), -670, 1e-9);
  near(stickRate('betaflight', { rc: 100, srate: 70, expo: 0 }, 1), 200 / 0.3, 1e-6);
  near(stickRate('quick', { rc: 100, srate: 67, expo: 0 }, 1), 670, 1e-6);
  near(throttleCurve(0.5), 0.5, 1e-9);
  near(throttleCurve(1, { mid: 40, expo: 50 }), 1, 1e-9);
  near(throttleCurve(0, { mid: 40, expo: 50 }), 0, 1e-9);
});

test('reads a Betaflight dump: selected profile, and says no to unsupported rates', () => {
  const r = parseBetaflight('rateprofile 0\nset roll_srate = 50\nrateprofile 1\nset rates_type = BETAFLIGHT\nset roll_rc_rate = 120\nset roll_srate = 74\nset thr_mid = 40\n# restore\nrateprofile 1');
  assert.equal(r.rates.type, 'betaflight');
  assert.equal(r.rates.roll.srate, 74);
  assert.equal(r.rates.thrMid, 40);
  assert.equal(parseBetaflight('hello'), null);
  assert.match(parseBetaflight('set rates_type = WOBBLY').error, /WOBBLY/);
  const other = parseBetaflight('rateprofile 0\nset roll_srate = 80\nrateprofile 1\nset rates_type = WOBBLY\nrateprofile 0');
  assert.equal(other.rates.roll.srate, 80, 'an unused odd profile is no reason to refuse');
  assert.equal(parseBetaflight('rateprofile 0\nrateprofile 1\nset roll_srate = 99\nrateprofile 0').rates.roll.srate, 67, 'the untouched profile in use is the default one');
  const lim = parseBetaflight('set roll_rate_limit = 500\nset rates_type = QUICK\nset quickrates_rc_expo = ON\nset roll_expo = 50').rates;
  near(stickRate(lim.type, { ...lim.roll, srate: 90 }, 1), 500, 1e-9);
  assert.ok(stickRate('quick', { rc: 100, srate: 67, expo: 50, rcExpo: true }, 0.5) < stickRate('quick', { rc: 100, srate: 67, expo: 50 }, 0.5));
});

test('throttle expo is the firmware\u2019s: whole-number points joined up', () => {
  near(throttleCurve(0.05, { mid: 50, expo: 100 }), 0.122, 1e-9);
  for (const mid of [0, 30, 100]) { near(throttleCurve(0, { mid, expo: 40 }), 0, 1e-9); near(throttleCurve(1, { mid, expo: 40 }), 1, 1e-9); }
});

test('an empty battery ends the flight, and one duct at 45 m/s does not slip through a wall', () => {
  const q = fly('whoop85', 5); q.infiniteBattery = false; q.used = q.spec.mah * 1.03; q.cmd.throttle = q.hoverStick;
  run(q, flat(), 60);
  assert.equal(q.crashed?.how, 'empty');
  const w = flat({ tris: new Float32Array([0.03, 0, -20, 9, 0, -20, 9, 40, -20, 0.03, 0, -20, 9, 40, -20, 0.03, 40, -20]) });
  for (let i = 0; i < 12; i++) {
    const k = fly('whoop85', 5); k.v[2] = -45; k.p[2] = -19 - i * 0.004;
    run(k, w, 0.06);
    assert.ok(k.crashed, `start ${i}`);
  }
});

test('a triangle squashed flat cannot turn the world into NaN', () => {
  const w = flat({ tris: new Float32Array([0, 5, -3, 0, 5, -3, 0, 7, -3]) }), q = fly('freestyle5', 5.5);
  q.v[2] = -4; q.cmd.throttle = q.hoverStick;
  run(q, w, 1.5);
  assert.ok(q.p.every(Number.isFinite) && q.w.every(Number.isFinite));
});

for (const key of QUAD_KEYS) {
  test(`${key}: hovers, turns the right way, stops turning`, () => {
    const w = flat();
    let q = fly(key);
    run(q, w, 2, () => { q.cmd.throttle = q.hoverStick; });
    assert.ok(Math.abs(q.v[1]) < 1.6, `hover drift ${q.v[1]}`);
    assert.ok(q.hoverStick > 0.2 && q.hoverStick < 0.5, `hover stick ${q.hoverStick}`);

    q = fly(key); q.cmd.throttle = 0.4; q.cmd.roll = 1;
    run(q, w, 0.35);
    const want = stickRate(q.rates.type, q.rates.roll, 1) * Math.PI / 180;
    near(-q.w[2], want, want * 0.08, 'roll rate');
    q.cmd.roll = 0;
    run(q, w, 0.3);
    assert.ok(Math.abs(q.w[2]) < 0.25, `still rolling ${q.w[2]}`);

    q = fly(key); q.cmd.throttle = 0.4; q.cmd.pitch = 0.3;
    run(q, w, 0.4);
    assert.ok(q.back[1] > 0.05 && q.v[2] < 0, 'stick forward: nose down, goes forward (north)');
    q = fly(key); q.cmd.throttle = 0.4; q.cmd.yaw = 0.4;
    run(q, w, 0.4);
    assert.ok(-q.back[0] > 0.1, 'yaw right turns the nose east');
    q = fly(key); q.cmd.throttle = 0.4; q.cmd.roll = 0.2;
    run(q, w, 0.5);
    assert.ok(q.v[0] > 0, 'roll right goes east');
  });

  test(`${key}: rests on the ground without jitter or sinking`, () => {
    const w = flat(), q = new Quad(QUADS[key]);
    q.reset(0, 0.3, 0, 30);
    run(q, w, 2);
    assert.ok(q.p[1] > 0.005 && q.p[1] < 0.08, `y ${q.p[1]}`);
    assert.ok(q.speed < 0.02 && Math.hypot(...q.w) < 0.1, `v ${q.speed} w ${Math.hypot(...q.w)}`);
    assert.ok(q.up[1] > 0.99);
    assert.equal(q.crashed, null);
  });
}

const topSpeed = (key) => {
  const q = fly(key, 60), w = flat();
  let best = 0;
  q.mode = 'acro'; q.cmd.throttle = 1;
  run(q, w, 7, () => {                                  // lean as far as it can and still hold height
    const want = Math.min(1.45, Math.max(0.3, 1.2 + q.v[1] * 0.12 + (q.p[1] - 60) * 0.02));
    q.cmd.pitch = Math.max(-1, Math.min(1, (want - q.tilt()[0]) * 1.2));
    q.p[2] = 0; best = Math.max(best, Math.hypot(q.v[0], q.v[2]));
  });
  return best;
};
test('speeds are in the range of the real quads', () => {
  const v = Object.fromEntries(QUAD_KEYS.map((k) => [k, topSpeed(k) * 3.6]));
  console.log('top speed km/h', Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Math.round(x)])));
  assert.ok(v.freestyle5 > 130 && v.freestyle5 < 185, `5" ${v.freestyle5}`);
  assert.ok(v.cine5 < v.freestyle5);
  assert.ok(v.cinewhoop35 > 60 && v.cinewhoop35 < 115, `cinewhoop ${v.cinewhoop35}`);
  assert.ok(v.whoop85 > 40 && v.whoop85 < 85, `whoop ${v.whoop85}`);
});

test('5": punch-out, dead drop and battery feel right', () => {
  const w = flat();
  let q = fly('freestyle5', 5); q.cmd.throttle = 1;
  run(q, w, 1);
  assert.ok(q.p[1] > 20 && q.p[1] < 40, `1 s punch ${q.p[1] - 5} m`);
  q = fly('freestyle5', 1000); q.armed = false;
  run(q, w, 12);
  assert.ok(-q.v[1] > 15 && -q.v[1] < 32, `terminal ${q.v[1]}`);
  q = new Quad(QUADS.freestyle5); q.reset(0, 50, 0); q.armed = true;
  let t = 0;
  while (q.cell > 3.5 && t < 1200) { q.cmd.throttle = q.hoverStick; q.p[1] = 50; q.v[1] = 0; for (let i = 0; i < 1000; i++) q.step(w); t++; }
  assert.ok(t > 240 && t < 720, `hover time ${t} s`);
});

test('5": idling props brake a climb after a throttle cut', () => {
  const w = flat(), climb = (brake) => { const q = new Quad({ ...QUADS.freestyle5, brake }); q.reset(0, 50, 0); q.armed = true; q.v = [0, 18, 0]; let t = 0; while (q.v[1] > 0 && t++ < 5000) q.step(w); return t; };
  const on = climb(QUADS.freestyle5.brake), off = climb(0);
  assert.ok(on < off * 0.97 && on > off * 0.8, `${on} ms, ${off} without`);
});

test('angle mode levels itself; climb assist holds height', () => {
  const w = flat(), q = fly('freestyle5');
  q.mode = 'angle'; q.cmd.climb = 0; q.cmd.roll = 0.6;
  run(q, w, 1);
  near(q.tilt()[1], 0.6 * 55 * Math.PI / 180, 0.06, 'lean');
  near(q.p[1], 50, 1.5, 'height');
  q.cmd.roll = 0; run(q, w, 1);
  near(q.tilt()[1], 0, 0.04, 'level');
});

// a wall across the way at z = -20, two triangles, 30 m wide and 10 high
const WALL = new Float32Array([-15, 0, -20, 15, 0, -20, 15, 10, -20, -15, 0, -20, 15, 10, -20, -15, 10, -20]);
test('never goes through a wall, at any speed; hard hits crash and soft ones do not', () => {
  const w = flat({ tris: WALL });
  for (const key of QUAD_KEYS) {
    for (const speed of [2, 10, 25, 45]) {
      const q = fly(key, 5); q.v[2] = -speed; q.p[2] = -17; q.cmd.throttle = q.hoverStick;
      run(q, w, 0.8, () => assert.ok(q.p[2] > -20.001, `${key} went through at ${speed} m/s`));
      if (speed !== 10) assert.equal(Boolean(q.crashed), speed > QUADS[key].crash, `${key} at ${speed}`);   // 10 is near the limit for some
    }
  }
});

test('boxes, trunks, wires, leaves and water', () => {
  const tree = { x: 0, z: -10, g: 0, y0: 4, y1: 14, r: 4, thick: 0.25 };
  const w = flat({ boxes: new Float32Array([-2, 0, 8, 2, 6, 12]), trees: [tree], wires: new Float32Array([-30, 20, -30, 30, 20, -30]), waterAt: (x) => (x > 60 ? 0.5 : NaN) });
  const shot = (p, v) => { const q = fly('freestyle5', p[1]); q.p = [...p]; q.v = [...v]; q.cmd.throttle = q.hoverStick; run(q, w, 1.2); return q; };
  assert.equal(shot([0, 3, 4], [0, 0, 20]).crashed?.kind, 'building');
  assert.equal(shot([0, 2, -5], [0, 0, -20]).crashed?.kind, 'tree');
  assert.equal(shot([5, 20, -25], [0, 0, -15]).crashed?.kind, 'wire');
  assert.equal(shot([80, 2, 0], [0, -4, 0]).crashed?.kind, 'water');
  assert.ok(w.foliage(0, 9, -10) > 0.9 && w.foliage(0, 2, -10) === 0);
  const q = shot([0, 9, -2], [0, 0, -18]);
  assert.ok(q.speed < 12, `leaves slow it ${q.speed}`);
});

test('props wash shakes it on the way down, not in clean air', () => {
  const w = flat(), shake = (vy) => {
    const q = fly('freestyle5', 100); let m = 0;
    run(q, w, 1, () => { q.cmd.throttle = q.hoverStick; q.v[1] = vy; q.p[1] = 100; m = Math.max(m, Math.abs(q.w[0]), Math.abs(q.w[2])); });
    return m;
  };
  assert.ok(shake(-8) > 0.25 && shake(0) < 0.05, `${shake(-8)} ${shake(0)}`);
});

test('a minute of wild flying stays finite', () => {
  const w = flat({ tris: WALL }), q = fly('freestyle5', 10);
  run(q, w, 60, (t) => {
    q.cmd.roll = Math.sin(t * 3.1); q.cmd.pitch = Math.sin(t * 2.3); q.cmd.yaw = Math.sin(t * 1.7); q.cmd.throttle = 0.5 + 0.5 * Math.sin(t * 1.1);
    if (q.crashed) { q.reset(0, 10, 0); q.armed = true; }
    if (Math.abs(q.p[0]) > 150 || Math.abs(q.p[2]) > 150) { q.p[0] = q.p[2] = 0; }
  });
  assert.ok([...q.p, ...q.v, ...q.q, ...q.w].every(Number.isFinite));
  assert.ok(q.p[1] > -0.2);
});

test('fast enough: a 60 Hz frame of physics is well under a millisecond or two', () => {
  const w = flat({ tris: WALL }), q = fly('freestyle5');
  run(q, w, 1);
  const t0 = performance.now(); run(q, w, 2); const ms = (performance.now() - t0) / 120;
  console.log('physics per frame ms', ms.toFixed(2));
  assert.ok(ms < 3);
});

test('another quad takes the place of the one you had', async () => {
  const { Quad } = await import('../src/sim/physics.js'), { QUADS } = await import('../src/sim/quads.js').catch(() => import('../src/sim/settings.js'));
  const [a, b] = Object.values(QUADS), flat = new SimWorld({ half: 200, groundAt: () => 10 });
  const old = new Quad(a, { seed: 1 }); old.reset(20, 40, -30, 90); old.v = [5, 0, 0]; old.armed = true;
  const air = new Quad(b, { seed: 1 }); assert.equal(air.takeOver(old, flat), true); assert.deepEqual([air.p, air.v, air.armed], [[20, 40, -30], [5, 0, 0], true]);
  old.reset(20, 10.2, -30, 90); old.q = [1, 0, 0, 0]; old.updateBasis(); old.crash('ground', a.crash * 1.2);           // on its back
  const ground = new Quad(b, { seed: 1 }); assert.equal(ground.takeOver(old, flat), true);
  assert.ok(ground.up[1] > 0.95 && !ground.crashed && !ground.armed && Math.hypot(ground.p[0] - 20, ground.p[2] + 30) < 0.5);
  old.crash('water', 3); assert.equal(new Quad(b, { seed: 1 }).takeOver(old, flat), false);
});

test('knocked into the river it is lost', () => {
  const river = new SimWorld({ half: 200, groundAt: () => 0, waterAt: () => 2 }), q = new Quad(QUADS.freestyle5, { seed: 1 });
  q.reset(0, 6, 0, 0); q.crash('building', 3); assert.ok(q.canGoOn);
  for (let i = 0; i < 3000; i++) q.step(river);
  assert.equal(q.crashed.kind, 'water'); assert.ok(!q.canGoOn);
});
