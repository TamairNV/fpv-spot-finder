import test from 'node:test';
import assert from 'node:assert/strict';
import { slim } from '../src/sim/slim.js';

test('directions and colours take a third to two thirds of the room and stay what they were', () => {
  const normal = new Float32Array([0, 1, 0, 0.6, -0.8, 0, -1, 0, 0]), color = new Float32Array([0, 0.004, 1, 0.25, 0.5, 0.75, 1, 1, 1]);
  const m = slim({ normal, color }), g = slim({ normal }, true);
  assert.ok(m.normal instanceof Int8Array && m.normal.byteLength === 12 && g.normal instanceof Int16Array && g.normal.byteLength === 24 && m.color.byteLength === 24);
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(m.normal[i * 4 + k] / 127 - normal[i * 3 + k]) < 0.004);
    assert.ok(Math.abs(g.normal[i * 4 + k] / 32767 - normal[i * 3 + k]) < 2e-5);
    assert.ok(Math.abs(m.color[i * 4 + k] / 65535 - color[i * 3 + k]) < 1e-5);
  }
});

test('a colour brighter than white, or nothing at all, is left as it is', () => {
  const color = new Float32Array([1.2, 0, 0]);
  assert.equal(slim({ color }).color, color);
  assert.equal(slim(null), null);
  assert.equal(slim({ normal: new Float32Array([NaN, 0, 0]) }).normal.length, 3);
});
