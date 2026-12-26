import test from 'node:test';
import assert from 'node:assert/strict';
import { AXES, BF_DEFAULT, RATE_FIELDS, RATE_TYPES, convertRates, parseBetaflight, stickRate, throttleLimit, toBetaflight } from '../src/sim/rates.js';
import { cleanRates, cleanSettings } from '../src/sim/settings.js';
import { Quad } from '../src/sim/physics.js';
import { QUADS } from '../src/sim/quads.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`);
const all = (type, q) => ({ type, roll: { ...q }, pitch: { ...q }, yaw: { ...q }, thrMid: 50, thrExpo: 0, limit: 'off', limitPct: 100 });

// worked out by hand from src/main/fc/rc.c, Betaflight 4.5
test('KISS and RaceFlight rates are the firmware\u2019s', () => {
  near(stickRate('kiss', { rc: 100, srate: 70, expo: 0 }, 1), 200 / 0.3, 1e-6);
  near(stickRate('kiss', { rc: 100, srate: 70, expo: 40 }, 0.5), 200 * (0.125 * 0.4 + 0.5 * 0.6) / 0.65);
  near(stickRate('raceflight', { rc: 37, srate: 80, expo: 50 }, 1), 370 * 1.8);
  near(stickRate('raceflight', { rc: 37, srate: 80, expo: 50 }, -0.5), -370 * (1 + 0.5 * -0.75) * 0.5 * 1.4);
});

test('every type starts somewhere sane: centre still, more stick is more turn, both ways the same', () => {
  for (const type of RATE_TYPES) {
    const r = RATE_FIELDS[type].start; near(stickRate(type, r, 0), 0);
    for (let x = 0; x < 1; x += 0.05) { assert.ok(stickRate(type, r, x + 0.05) > stickRate(type, r, x)); near(stickRate(type, r, -x), -stickRate(type, r, x)); }
    const top = stickRate(type, r, 1); assert.ok(top > 650 && top < 680, `${type} ${top}`);
  }
});

test('changing the type keeps the feel', () => {
  const from = all('betaflight', { rc: 120, srate: 74, expo: 10 }), worst = {};
  for (const type of RATE_TYPES) {
    const to = convertRates(from, type), top = stickRate(from.type, from.roll, 1); worst[type] = 0;
    for (let x = 0.1; x <= 1.001; x += 0.1) worst[type] = Math.max(worst[type], Math.abs(stickRate(type, to.roll, x) - stickRate(from.type, from.roll, x)) / top);
    for (const f of ['rc', 'srate', 'expo']) assert.ok(to.roll[f] >= RATE_FIELDS[type][f].lo && to.roll[f] <= RATE_FIELDS[type][f].hi && Number.isInteger(to.roll[f]));
  }
  for (const type of RATE_TYPES) assert.ok(worst[type] < 0.09, JSON.stringify(worst));
  near(worst.betaflight, 0);
});

test('out to Betaflight and back in is the same', () => {
  for (const type of RATE_TYPES) {
    const r = cleanRates({ ...all(type, RATE_FIELDS[type].start), thrMid: 40, thrExpo: 20, limit: 'scale', limitPct: 75 }); r.pitch.limit = 500;
    const text = toBetaflight(r); assert.ok(!/save|rateprofile/.test(text));
    const back = cleanRates(parseBetaflight(text).rates); for (const a of AXES) for (const x of [0.2, 0.6, 1]) near(stickRate(back.type, back[a], x), stickRate(r.type, r[a], x));
    assert.deepEqual([back.type, back.thrMid, back.thrExpo, back.limit, back.limitPct], [type, 40, 20, 'scale', 75]);
  }
});

test('a whole diff brings every rate profile', () => {
  const got = parseBetaflight('rateprofile 0\nset rateprofile_name = RACE\nset roll_srate = 80\nrateprofile 1\nset rates_type = KISS\nset roll_rc_rate = 90\nrateprofile 2\n# restore original rateprofile selection\nrateprofile 1');
  assert.equal(got.selected, 1); assert.deepEqual(Object.keys(got.profiles), ['0', '1']);
  assert.equal(got.profiles[0].name, 'RACE'); assert.equal(got.profiles[0].roll.srate, 80); assert.equal(got.profiles[1].type, 'kiss'); assert.equal(got.rates.roll.rc, 90);
  assert.equal(parseBetaflight('set roll_srate = 80').profiles, null, 'a few lines go into the profile in use');
});

test('four profiles a quad, and saves from before keep their rates in the first', () => {
  const old = cleanSettings({ tune: { freestyle5: { rates: { ...all('actual', { rc: 9, srate: 90, expo: 5 }) } } } }).tune.freestyle5;
  assert.equal(old.profiles.length, 4); assert.equal(old.profile, 0); assert.equal(old.rates.roll.srate, 90); assert.equal(old.rates, old.profiles[0]);
  assert.deepEqual(old.profiles[1], cleanRates(QUADS.freestyle5.rates));
  old.profile = 2; old.profiles[2].roll.srate = 44; const back = cleanSettings(JSON.parse(JSON.stringify({ tune: { freestyle5: old } }))).tune.freestyle5;
  assert.equal(back.profile, 2); assert.equal(back.rates.roll.srate, 44); assert.equal(back.profiles[0].roll.srate, 90);
  assert.equal(cleanSettings({ tune: { freestyle5: { profiles: 'x', profile: 99, rates: 5 } } }).tune.freestyle5.rates.type, 'actual');
  assert.equal(cleanRates({ type: 'kiss', roll: { srate: 200 } }).roll.srate, 99); assert.equal(cleanRates({ type: 'kiss' }).yaw.rc, 100, 'numbers of one type mean nothing in another');
});

test('throttle limit: scale turns it down, clip cuts it off', () => {
  near(throttleLimit(0.5, { limit: 'scale', limitPct: 80 }), 0.4); near(throttleLimit(0.9, { limit: 'clip', limitPct: 80 }), 0.8); near(throttleLimit(0.5, { limit: 'clip', limitPct: 80 }), 0.5); near(throttleLimit(1, BF_DEFAULT), 1);
  const spec = QUADS.freestyle5, pull = (limit) => { const q = new Quad(spec, { rates: { ...cleanRates(spec.rates), limit, limitPct: 60 } }); q.cmd.throttle = 1; return q.collective(); };
  near(pull('off'), 1); assert.ok(pull('scale') < 0.6 && pull('scale') === pull('clip'));
});
