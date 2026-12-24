import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSettings, mergeSettings, cleanRates } from '../src/sim/settings.js';
import { QUADS } from '../src/sim/quads.js';

test('settings: nothing saved, or rubbish saved, gives a flyable default', () => {
  for (const raw of [undefined, null, 7, 'x', [], { quad: 'ufo', tune: 4, radios: { a: null, b: { map: {} } }, volume: 'loud', tilt: NaN }]) {
    const s = cleanSettings(raw);
    assert.equal(s.quad, null);
    assert.equal(s.mode, 'acro');
    assert.deepEqual(s.radios, {});
    assert.deepEqual(s.tune.freestyle5.rates, cleanRates(QUADS.freestyle5.rates));
    assert.equal(s.volume, 0.5);
  }
});

test('settings: survive a save and load unchanged', () => {
  const c = (a) => ({ a, lo: -1, mid: 0, hi: 1 });
  const s = cleanSettings({ quad: 'whoop85', mode: 'angle', analog: false, powerMw: 600, antenna: 'patch', volume: 0, light: 'now', stickMode: 1,
    tune: { whoop85: { tilt: 12, hfov: 100, rates: { type: 'betaflight', roll: { rc: 120, srate: 70, expo: 10 } } } },
    radios: { r: { name: 'Jumper Bumblebee', map: { sticks: { roll: c(0), pitch: c(1), throttle: { a: 2, lo: -1, hi: 1 }, yaw: c(3) }, switches: { arm: { b: 1, on: 1 } } } } } });
  assert.deepEqual(cleanSettings(JSON.parse(JSON.stringify(s))), s);
  assert.equal(s.tune.whoop85.rates.roll.rc, 120);
  assert.equal(s.radios.r.map.switches.arm.b, 1);
  assert.equal(s.volume, 0);
});

test('settings: the antenna and power chosen in Signal are the starting point', () => {
  const s = cleanSettings({}, { antenna: 'patch', powerMw: 200 });
  assert.equal(s.antenna, 'patch');
  assert.equal(s.powerMw, 200);
});

test('every sky can be chosen and saved, a made-up one cannot', async () => {
  const { SKIES, sunAt } = await import('../src/sim/skies.js');
  for (const k of [...Object.keys(SKIES), 'summer', 'now']) assert.equal(cleanSettings({ light: k }).light, k);
  assert.equal(cleanSettings({ light: 'moon' }).light, 'summer');
  const v = sunAt(0, 90);
  assert.ok(Math.abs(v.x - 1) < 1e-9 && Math.abs(v.z) < 1e-9);          // east is x
  assert.ok(sunAt(10, 0).z < -0.98);                                      // north is -z
});

test('two tabs: a setting changed here leaves the radio set up over there alone', () => {
  const was = cleanSettings({}), here = structuredClone(was), there = { ...structuredClone(was), radios: { 'a|b': { name: 'B', map: { sticks: {} } } }, volume: 0.9 };
  here.wind = 'none'; here.tune.cine5.tilt = 11;
  const out = mergeSettings(there, was, here);
  assert.equal(out.wind, 'none'); assert.equal(out.volume, 0.9); assert.equal(out.radios['a|b'].name, 'B'); assert.equal(out.tune.cine5.tilt, 11);
  assert.deepEqual(mergeSettings(null, was, here).wind, 'none');
  assert.equal(cleanSettings({ quad: 'constructor' }).quad, null);
});
