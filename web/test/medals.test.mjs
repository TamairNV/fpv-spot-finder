import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parTimes, medalFor, lineOfTheDay, today } from '../src/sim/medals.js';
import { cleanLog, mergeLog } from '../src/sim/logbook.js';

const course = { length: 300, laps: 1, rings: [{ gap: true }, { gap: false }, { gap: true }] };

test('three times, gold the quickest, a slower quad gets longer', () => {
  const par = parTimes(course, 10, 'freestyle5');
  assert.ok(par[0] > par[1] && par[1] > par[2] && par[2] > 300 / 13);
  assert.ok(parTimes(course, 10, 'whoop85')[2] > par[2]);
  assert.ok(parTimes(course, 60, 'freestyle5')[2] > par[2], 'a line full of tricks takes longer than its length says');
  assert.deepEqual([par[2], par[2] + 0.1, par[1] + 0.1, par[0] + 0.1, 0, undefined].map((t) => medalFor(t, par)), [3, 2, 1, 0, 0, 0]);
});

test('one line a day, the same whatever order the spots come in', () => {
  const f = Array.from({ length: 60 }, (_, i) => ({ properties: { id: `${i}-1`, score: i, title: `S${i}`, preview: i % 7 ? { file: 'x' } : null, stats: { line_moves: i % 3 ? 4 : 1 } }, geometry: { coordinates: [i, 0] } }));
  const a = lineOfTheDay(f, '2026-12-25'); assert.deepEqual(lineOfTheDay([...f].reverse(), '2026-12-25'), a); assert.equal(a.at[0], Number(a.id.split('-')[0]));
  assert.ok(new Set(Array.from({ length: 20 }, (_, d) => lineOfTheDay(f, `2027-01-${d + 10}`).id)).size > 8);
  assert.equal(lineOfTheDay([], '2026-12-25'), null);
  assert.equal(today(new Date('2026-07-01T23:30:00Z')), '2026-07-02');
});

test('medals stay in the logbook, the better one counts', () => {
  const l = cleanLog({ medals: { a: 2, b: 9, c: 'x', d: 1.5, e: 3 } }); assert.deepEqual(l.medals, { a: 2, e: 3 });
  assert.deepEqual(mergeLog({ medals: { a: 3, z: 1 } }, l, l).medals, { a: 3, e: 3, z: 1 });
});
