import test from 'node:test';
import assert from 'node:assert/strict';
import { BARK, PALE, PINE } from '../src/trees3d.js';

test('a fir is told from the rest by its red bark, whatever the shade', () => {
  for (const l of [-0.03, 0, 0.03]) {
    const red = (c) => { const k = c.clone().offsetHSL(0, 0, l); return k.r > 3.2 * k.b; };
    assert.ok(red(PINE)); assert.ok(!red(BARK)); assert.ok(!red(PALE));
  }
});
