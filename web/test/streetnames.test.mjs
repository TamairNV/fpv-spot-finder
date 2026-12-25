import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readNames, streetAt, Caption } from '../src/sim/streetnames.js';

const nm = readNames({ in: 'Byker', st: [['Dean Street', [-160, 0, 0, 0], [0, 0, 160, 40]], ['Side', [0, 60, 100, 60]], ['Broken', [1, 2], 'x', [0, 0, null, 4]]] });

test('the nearest street, and none in the middle of a field', () => {
  assert.equal(nm.st.length, 3);
  assert.equal(streetAt(nm, -80, 9), 'Dean Street'); assert.equal(streetAt(nm, 50, 50), 'Side'); assert.equal(streetAt(nm, -80, 90), '');
  assert.equal(streetAt(null, 0, 0), ''); assert.equal(readNames({}), null); assert.equal(readNames(undefined), null); assert.equal(readNames({ st: 'no', in: 4 }), null);
});

const run = (c, secs, at) => { const got = []; for (let t = 0; t < secs; t += 0.1) { const o = c.step(0.1, at); if (o !== null) got.push(o); } return got; };

test('a street is named once you are on it, then the caption goes', () => {
  const c = new Caption();
  assert.deepEqual(run(c, 0.4, { street: 'Side', area: 'Byker', up: 5 }), []);          // only crossing it
  assert.deepEqual(run(c, 8, { street: 'Dean Street', area: 'Byker', up: 5 }), [{ street: 'Dean Street', area: 'Byker' }, '']);
  assert.deepEqual(run(c, 2, { area: 'Byker', up: 5 }), []);
  assert.deepEqual(run(c, 5, { street: 'Dean Street', area: 'Byker', up: 5 }), []);     // back on it: we know
  assert.equal(run(c, 2, { street: 'Side', area: 'Byker', up: 5 })[0].street, 'Side');
  assert.deepEqual(run(c, 6, { street: 'Dean Street', area: 'Byker', up: 5 }), ['']);   // too soon to say it again
});

test('high up only the district counts', () => {
  const c = new Caption();
  assert.deepEqual(run(c, 5, { street: 'Side', area: 'Byker', up: 200 }), [{ street: '', area: 'Byker' }, '']);
  assert.deepEqual(run(c, 5, { street: 'Side', area: 'Byker', up: 200 }), []);
});
