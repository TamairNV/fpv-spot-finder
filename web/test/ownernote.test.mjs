import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownerNote } from '../src/ownernote.js';

test('no owner rule, no note', () => {
  assert.equal(ownerNote([]), null);
  assert.equal(ownerNote(undefined), null);
  assert.equal(ownerNote(['Railway within 30 m: stay well clear of the line', 'Power lines within 30 m']), null);
});

test('a council ban is said up front', () => {
  const n = ownerNote(["North Tyneside open space: the council bans drones on its land, and that's most parks and beaches here"]);
  assert.match(n.text, /council bans drones/);
  assert.equal(n.more, 0);
});

test('the strictest owner comes first, the rest are counted', () => {
  const n = ownerNote(['Golf course: private land, and flying golf balls', 'Railway within 30 m: stay well clear of the line',
    "County Durham open space: if it's council land, you need a drone licence from the council first",
    'National Trust land: they ban drone take-off without a permit']);
  assert.match(n.text, /^National Trust/);
  assert.equal(n.more, 2);
});
