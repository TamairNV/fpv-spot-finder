import test from 'node:test';
import assert from 'node:assert/strict';
import SunCalc from 'suncalc';
import { viewTime } from '../src/viewtime.js';

const at = (iso, lat = 54.97, lon = -1.6) => { const n = new Date(iso), v = viewTime(n, n, lat, lon); return { same: +v === +n, up: SunCalc.getPosition(v, lat, lon).altitude * 57.3 }; };

test('a 3D view never opens in the dark, and opens at the real time when there is light', () => {
  for (const day of ['2026-12-24', '2026-03-20', '2026-06-21', '2026-09-30']) for (let h = 0; h < 24; h++) {
    const r = at(`${day}T${String(h).padStart(2, '0')}:36:00Z`);
    assert.ok(r.up > 5.5, `${day} ${h}: ${r.up}`);
  }
  assert.equal(at('2026-06-21T12:00:00Z').same, true);
  assert.equal(at('2026-12-24T12:00:00Z').same, true);
  assert.equal(at('2026-12-24T08:36:00Z').same, false);
  assert.ok(at('2026-12-24T20:00:00Z').up > 11);          // midday, not the low winter evening sun
});

test('and it knows what to do where the sun never gets up or never gets low', () => {
  assert.ok(Number.isFinite(at('2026-12-24T12:00:00Z', 78).up));
  assert.equal(at('2026-06-21T23:00:00Z', 80).same, true);
});
