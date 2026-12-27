import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lesson, STEPS, lessonText, openWay } from '../src/sim/lesson.js';

const S = (o) => ({ h: 3, speed: 0, yaw: 0, off: 40, down: false, ...o });
const run = (l, f, s) => { for (let t = 0; t < s; t += 0.02) { const r = l.tick(f(t), 0.02); if (r) return r; } return null; };

test('five steps, each done by doing it', () => {
  const l = new Lesson();
  assert.equal(run(l, () => S({ h: 0, down: true }), 5), null); assert.equal(l.going, false);
  assert.equal(run(l, (t) => S({ h: t }), 5), 'next'); assert.equal(l.step, 'hover');
  assert.equal(run(l, () => S({ speed: 6 }), 5), null, 'racing about isn\u2019t hovering');
  assert.equal(run(l, () => S(), 3), 'next'); assert.equal(l.step, 'turn');
  assert.equal(run(l, (t) => S({ yaw: Math.sin(t * 3) * 0.5 }), 10), null, 'wagging isn\u2019t turning');
  assert.equal(run(l, (t) => S({ yaw: Math.atan2(Math.sin(3 + t), Math.cos(3 + t)) }), 5), 'next');          // through 180 degrees, either way round
  assert.equal(run(l, (t) => S({ off: 40 - t * 8 }), 8), 'next'); assert.equal(l.step, 'land');
  assert.equal(run(l, () => S({ off: 30, down: true, h: 0 }), 3), null, 'landed somewhere else');
  assert.equal(run(l, () => S({ off: 3, down: true, h: 0 }), 3), 'done'); assert.equal(l.tick(S(), 0.02), null);
});

test('after a crash it goes on where it was', () => {
  const l = new Lesson(); l.at = 2; l.again(); assert.equal(l.step, 'turn');
  l.at = 4; l.again(); assert.equal(l.step, 'go'); l.done = true; l.again(); assert.equal(l.step, 'climb');
});

test('says what to press, or which stick', () => {
  for (const s of STEPS) for (const k of [null, () => 'left']) { const t = lessonText(s, k, 20); assert.equal(t.length, 2); assert.ok(t.every((x) => x && !/undefined|null/.test(x))); assert.equal(/stick/.test(t[1]), Boolean(k)); }
});

test('which way to turn', () => {
  assert.match(lessonText('go', null, 40, 1)[1], /right: hold D/); assert.match(lessonText('go', null, 40, -1)[1], /left: hold A/); assert.match(lessonText('land', null, 40, 3)[1], /behind/); assert.match(lessonText('go', null, 40, 0.1)[1], /ahead/);
});

test('the light stands where the way is free', () => {
  assert.deepEqual(openWay([0, 0], 0, () => true).map(Math.round), [0, -42, 4]);
  const p = openWay([0, 0], 0, (x, z) => z > -10); assert.ok(p[1] > -10 && p[2] === 4); assert.equal(openWay([0, 0], 0, (x, z, up) => up > 10)[2], 16); assert.equal(openWay([0, 0], 0, () => false), null);
});
