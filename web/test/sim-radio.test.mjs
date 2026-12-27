import test from 'node:test';
import assert from 'node:assert/strict';
import { guessMap, readSticks, Teacher, SwitchFinder, switchOn, widen, radioName, radioKey, pickPad, validMap, PAD_MAP } from '../src/sim/radio.js';
import { cleanSettings } from '../src/sim/settings.js';

const BEE = 'JUMPER Bumblebe Joystick (Vendor: 1209 Product: 4f54)';
const pad = (axes, buttons = [], id = BEE, mapping = '') => ({ id, axes, buttons: buttons.map((p) => ({ pressed: Boolean(p) })), mapping, connected: true });
const rest = () => [0, 0, -1, 0, -1, -1, -1, 0];

test('knows the Bumblebee, in Chrome and Firefox wording, and prefers it to a gamepad', () => {
  assert.equal(radioName(BEE), 'Jumper Bumblebee');
  assert.equal(radioName('1209-4f54-JUMPER Bumblebe Joystick'), 'Jumper Bumblebee');
  assert.equal(radioKey(BEE), radioKey('1209-4f54-JUMPER Bumblebe Joystick'));
  const x = pad([0, 0, 0, 0], [], 'Xbox 360 Controller', 'standard');
  assert.equal(pickPad([null, x, pad(rest())]).id, BEE);
  assert.equal(pickPad([null, null]), null);
});

test('guesses AETR and TAER from the resting sticks, and not when it could be wrong', () => {
  const a = guessMap(pad(rest()));
  assert.deepEqual([a.sticks.roll.a, a.sticks.pitch.a, a.sticks.throttle.a, a.sticks.yaw.a], [0, 1, 2, 3]);
  assert.equal(guessMap(pad([-1, 0, 0, 0])).sticks.throttle.a, 0);
  assert.equal(guessMap(pad([0, 0, 0, 0])), null);
  assert.equal(guessMap(pad([0.6, 0, -1, 0])), null);
  const s = readSticks(a, pad([1, -1, 0, 0.5]));
  assert.equal(s.roll, 1); assert.equal(s.pitch, -1); assert.equal(s.throttle, 0.5);
  assert.ok(Math.abs(s.yaw - 0.5) < 0.01);
});

// moves one axis out, holds, and brings it back, at 60 Hz
function teach(moves, start = rest()) {
  const t = new Teacher(), ax = [...start];
  const run = (secs, f) => { for (let i = 0; i < secs * 60; i++) { f?.(i / (secs * 60)); t.feed(pad([...ax]), 1 / 60); } };
  run(1);
  for (const [a, to, back] of moves) {
    const from = ax[a];
    run(0.3, (u) => { ax[a] = from + (to - from) * u; });
    ax[a] = to; run(0.4);
    if (back) { run(0.3, (u) => { ax[a] = to + (from - to) * u; }); ax[a] = from; run(0.3); }
  }
  return t;
}

test('four moves teach any layout, reversed axes and short travel included', () => {
  const t = teach([[0, 1, true], [3, -1, true], [2, 0.8, true], [1, 1, true]], [-1, 0, 0, 0.02, -1, 0, 0, 0]);
  assert.ok(t.done, `stuck at ${t.step}`);
  assert.ok(validMap(t.map));
  const at = (ax) => readSticks(t.map, pad(ax));
  assert.equal(at([1, 0, 0, 0.02]).throttle, 1);
  assert.equal(at([-1, 0, 0, 0.02]).throttle, 0);
  assert.equal(at([-1, 0, 0, -1]).yaw, 1);
  assert.equal(at([-1, 0, 0.8, 0.02]).pitch, 1);
  assert.equal(at([-1, 1, 0, 0.02]).roll, 1);
  const p = pad([-1, 0, 1, 0.02]);
  assert.equal(widen(t.map, p), true);
  assert.ok(at([-1, 0, 0.8, 0.02]).pitch < 0.85, 'the full travel seen later becomes full stick');
  assert.equal(widen(t.map, p), false);
});

test('a throttle left up waits for it to come down', () => {
  assert.equal(teach([[2, 1, false]]).step, 'throttle');
  assert.equal(teach([[2, 1, true]]).step, 'yaw');
});

test('throttle halfway up when set-up starts: half is never learned as off', () => {
  const start = [0, 0, 0, 0, -1, -1, -1, 0], t = new Teacher(), ax = [...start];
  const run = (secs, f) => { for (let i = 0; i < secs * 60; i++) { f?.(i / (secs * 60)); t.feed(pad([...ax]), 1 / 60); } };
  run(1); run(0.3, (u) => { ax[2] = u; }); ax[2] = 1; run(0.4);
  run(0.3, (u) => { ax[2] = 1 - u; }); ax[2] = 0; run(0.5);
  assert.equal(t.step, 'throttle', 'back to half is not down');
  run(0.3, (u) => { ax[2] = -u; }); ax[2] = -1; run(0.4);
  assert.equal(t.step, 'yaw');
  assert.deepEqual(t.map.sticks.throttle, { a: 2, lo: -1, hi: 1 });
});

test('a three-way switch thrown to the end does not count in the middle', () => {
  const f = new SwitchFinder(guessMap(pad(rest())), pad(rest())), at = (v) => pad([0, 0, -1, 0, v]);
  let sw = null;
  for (const v of [-0.6, -0.2, 0, 0.4, 1, 1]) sw ||= f.feed(at(v));
  for (let i = 0; i < 20; i++) sw ||= f.feed(at(1));
  assert.equal(switchOn(sw, at(1)), true);
  assert.equal(switchOn(sw, at(0)), false);
});

test('switches: a channel, a button, and the sticks never count', () => {
  const map = guessMap(pad(rest()));
  const f = new SwitchFinder(map, pad(rest(), [0, 0, 0]));
  assert.equal(f.feed(pad([1, 1, 1, 1, -1, -1, -1, 0], [0, 0, 0])), null);
  let sw = null;
  for (let i = 0; i < 20; i++) sw ||= f.feed(pad([0, 0, -1, 0, 1, -1, -1, 0], [0, 0, 0]));
  assert.equal(sw.a, 4);
  assert.equal(switchOn(sw, pad([0, 0, -1, 0, 1])), true);
  assert.equal(switchOn(sw, pad([0, 0, -1, 0, -1])), false);
  const b = f.feed(pad(rest(), [0, 1, 0]));
  assert.deepEqual(b, { b: 1, on: 1 });
  assert.equal(switchOn(b, pad(rest(), [0, 0, 0])), false);
});

test('gamepads: left stick up climbs, right stick up is nose down', () => {
  const s = readSticks(PAD_MAP, pad([0, -1, 0, -1], [], 'Xbox', 'standard'));
  assert.equal(s.throttle, 1); assert.equal(s.pitch, 1); assert.equal(s.roll, 0);
});

test('rubbish from storage is refused', () => {
  for (const m of [null, {}, { sticks: {} }, { sticks: { throttle: { a: 0, lo: -1, hi: 1 }, yaw: { a: 0, lo: -1, mid: 0, hi: 1 }, pitch: { a: 1, lo: -1, mid: 0, hi: 1 }, roll: { a: 2, lo: -1, mid: 0, hi: 1 } } }]) assert.equal(validMap(m), false);
});

test('yaw and roll can trade sticks, and that survives a save', () => {
  const pad = { id: 'x', axes: [0.5, 0, -1, -0.25], buttons: [], mapping: '' };
  const map = guessMap({ ...pad, axes: [0, 0, -1, 0] }), a = readSticks(map, pad);
  map.swap = true;
  const b = readSticks(map, pad);
  assert.ok(a.roll > 0.4 && a.yaw < -0.2);
  assert.deepEqual([b.yaw, b.roll, b.pitch, b.throttle], [a.roll, a.yaw, a.pitch, a.throttle]);
  assert.equal(cleanSettings({ radios: { r: { name: 'r', map } } }).radios.r.map.swap, true);
});
