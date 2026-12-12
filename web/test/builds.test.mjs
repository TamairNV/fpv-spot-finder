import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  builds, waitText, creditsText, regionAt, stepStates, builtFeature, lowReasons, bestDrone, STEP_LABELS,
} from '../src/builds.js';

test('step labels are the five from the spec, in order', () => {
  assert.deepEqual(STEP_LABELS, ['Reading the laser scan', 'Finding trees, walls and gaps', 'Checking the rules', 'Scoring it', 'Planning a line']);
});

test('wait text', () => {
  assert.equal(waitText(5 * 3600 + 12 * 60), 'in 5 h 12 min');
  assert.equal(waitText(40 * 60), 'in 40 min');
  assert.equal(waitText(20), 'in 1 min');
  assert.equal(waitText(3 * 3600), 'in 3 h');
  assert.equal(waitText(null), 'soon');
  assert.equal(creditsText({ left: 4, daily: 2, next_in_s: 100 }), '4 left');
  assert.equal(creditsText({ left: 0, daily: 2, next_in_s: 7200 }), '2 more in 2 h');
});

test('region boxes', () => {
  const regions = [{ key: 'newcastle', name: 'Newcastle', bbox_lonlat: [-2, 54.8, -1.3, 55.2] }];
  assert.equal(regionAt(regions, 55, -1.6)?.key, 'newcastle');
  assert.equal(regionAt(regions, 51.5, -0.1), null);
  assert.equal(regionAt(null, 55, -1.6), null);
});

test('step states follow status and step', () => {
  assert.deepEqual(stepStates({ status: 'queued', step: 0 }), ['next', 'next', 'next', 'next', 'next']);
  assert.deepEqual(stepStates({ status: 'building', step: 2 }), ['done', 'done', 'now', 'next', 'next']);
  assert.deepEqual(stepStates({ status: 'ready', step: 4 }), ['done', 'done', 'done', 'done', 'done']);
  assert.deepEqual(stepStates({ status: 'failed', step: 3 }), ['done', 'done', 'done', 'failed', 'next']);
});

const BUILD = {
  id: 'b7', status: 'ready', name: 'Heaton Park', share: null,
  spots: {
    freestyle5: {
      feature: { type: 'Feature', geometry: { type: 'Point', coordinates: [-1.58, 54.99] }, properties: { id: 'b7', built: true, score: 61, title: 'Heaton Park' } },
      detail: { gaps_list: [[1, 2]], why: [{ key: 'public', text: 'Public open space', pts: 20 }] },
      model: { preview: { file: 'api/builds/b7/preview.png?t=abc', size: 160, res: 2, center: [-1.58, 54.99] }, lines: [{ v: 2, style: 'flowy', moves: [['skim', 0, 0, 1, 2]] }] },
    },
  },
};

test('a build becomes a spot feature with its details and model', () => {
  const f = builtFeature(BUILD, 'freestyle5');
  assert.equal(f.properties.id, 'b7');
  assert.equal(f.properties.built, true);
  assert.deepEqual(f.properties.gaps_list, [[1, 2]]);
  assert.match(f.properties.preview.url, /\/api\/builds\/b7\/preview\.png\?t=abc$/, 'the address is used as given, secret and all');
  assert.equal(f.properties.line.style, 'flowy');
  assert.equal(f.properties.build.id, 'b7');
  assert.equal(BUILD.spots.freestyle5.feature.properties.gaps_list, undefined, 'the build is not changed');
  assert.equal(builtFeature(BUILD, 'cine85'), null);
  const shared = builtFeature({ ...BUILD, shared: true, share: 'tok123', by: 'Skyler' }, 'freestyle5');
  assert.equal(shared.properties.id, 'stok123');
  assert.equal(shared.properties.build.by, 'Skyler');
});

test('a poor spot says why', () => {
  const r = lowReasons({ stats: { water_pct: 80, open_pct: 5, gaps: 0, lone_trees: 0, edge_m: 20 }, legal: { a3_clear_pct: 40, flags: [] } });
  assert.ok(r.some((t) => /Mostly water/.test(t)), r.join(' | '));
  assert.ok(r.some((t) => /Nothing to fly round/.test(t)));
  assert.ok(r.length <= 4);
  assert.deepEqual(lowReasons({ reasons: ['On the river'] }), ['On the river']);
  assert.deepEqual(lowReasons({ built_notes: ['Mostly water'], stats: { tree_pct: 90 } }), ['Mostly water']);
});

test('a shared build opens on its best drone', () => {
  const sc = (n) => ({ feature: { properties: { score: n } } });
  assert.equal(bestDrone({ spots: { freestyle5: sc(40), cine5: sc(71), cine85: sc(55) } }), 'cine5');
  assert.equal(bestDrone({}), null);
});

function fakeDoc() {
  const ls = new Set();
  return { hidden: false, addEventListener: (_, f) => ls.add(f), removeEventListener: (_, f) => ls.delete(f), fire() { ls.forEach((f) => f()); }, ls };
}

test('watch polls until ready, then stops', async () => {
  const seq = [{ id: 'b1', status: 'queued', step: 0, ahead: 1 }, { id: 'b1', status: 'building', step: 2 }, { id: 'b1', status: 'ready', step: 4 }];
  let calls = 0;
  globalThis.fetch = async () => ({ status: 200, json: async () => seq[Math.min(calls++, seq.length - 1)] });
  const seen = [];
  const doc = fakeDoc();
  await new Promise((done) => {
    builds.watch('b1', (b) => { seen.push(b.status); if (b.status === 'ready') setTimeout(done, 30); }, { every: 5, doc });
  });
  assert.deepEqual(seen, ['queued', 'building', 'ready']);
  assert.equal(calls, 3);
  assert.equal(doc.ls.size, 0, 'listener removed');
});

test('watch: stop() ends polling, and it waits while the page is hidden', async () => {
  let calls = 0;
  globalThis.fetch = async () => ({ status: 200, json: async () => { calls++; return { id: 'b2', status: 'building', step: 1 }; } });
  const doc = fakeDoc();
  const stop = builds.watch('b2', () => {}, { every: 5, doc });
  await new Promise((r) => setTimeout(r, 30));
  doc.hidden = true;
  await new Promise((r) => setTimeout(r, 20));
  const whileHidden = calls;
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(calls <= whileHidden + 1, `${calls} vs ${whileHidden}`);
  doc.hidden = false;
  doc.fire();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(calls > whileHidden, 'resumes when visible');
  stop();
  const at = calls;
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(calls <= at + 1);
});

test('create returns the status with the body', async () => {
  globalThis.fetch = async () => ({ status: 409, json: async () => ({ detail: { existing: { region: 'newcastle', id: '500-262', drone: 'freestyle5' } } }) });
  const r = await builds.create(55, -1.6);
  assert.equal(r.status, 409);
  assert.equal(r.existing.id, '500-262');
  globalThis.fetch = async () => ({ status: 201, json: async () => ({ id: 'b9', status: 'queued' }) });
  const r2 = await builds.create(55, -1.6);
  assert.equal(r2.build.id, 'b9');
});
