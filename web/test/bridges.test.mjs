import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScene, buildBridgeArrays } from '../src/scene3d.js';
import { bridgeSpans, topFor } from '../src/spans.js';
import { gridLink, linkMargin, pathSamples } from '../src/signal.js';
import { previewObjectFilter } from '../src/previewcls.js';

const deck = { k: 'deck', v: [-1000, 900, -400, 1000, 900, -400, 1000, 900, 400, -1000, 900, 400], f: [0, 2, 1, 0, 3, 2] };
const raw = (br) => ({ v: 1, size: 8000, src: 'laz', b: [], br });

test('a bridge is read, faces up, and takes the ground picture', () => {
  const s = parseScene(raw([deck])).scene;
  assert.ok(s.hasBridges);
  const a = buildBridgeArrays(s.br, { n: 40, res: 2, half: 40 });
  assert.equal(a.vertexCount, 6);
  for (let i = 0; i < 6; i++) { assert.ok(a.normal[i * 3 + 1] > 0.99); assert.ok(Math.abs(a.position[i * 3 + 1] - 9) < 1e-5); assert.ok(a.uv[i * 2] > 0.3 && a.uv[i * 2] < 0.7); }
});

test('a broken part is left out, the rest stays', () => {
  const s = parseScene(raw([{ k: 'deck', v: [0, 0, 0], f: [0, 1, 2] }, { ...deck, f: [0, 1, 9] }, { ...deck, k: 'spire' }, null, deck])).scene;
  assert.equal(s.br.length, 1);
  assert.ok(!parseScene(raw(undefined)).scene.hasBridges);
});

test('the old deck blocks go where a bridge is drawn, and only there', () => {
  const s = parseScene(raw([deck])).scene, keep = previewObjectFilter(s, 40, 2, 40), at = (x, z) => Math.floor((z + 40) / 2) * 40 + Math.floor((x + 40) / 2);
  assert.equal(keep(at(0, 0), 6, 9), false);
  assert.equal(keep(at(30, 30), 6, 9), true);
  assert.equal(keep(at(0, 9), 6, 9), true);         // a deck running alongside stays
});

// a deck at 9 m, 1 m thick, a pier under its middle and a beam over it
const low = { ...deck, k: 'side', v: deck.v.map((q, i) => (i % 3 === 1 ? 800 : q)), f: [0, 1, 2, 0, 2, 3] };
const box = (k, x, z, r, lo, hi) => ({ k, v: [-r, r].flatMap((a) => [-r, r].flatMap((b) => [lo, hi].flatMap((y) => [x + a, y, z + b]))), f: [1, 3, 7, 1, 7, 5, 0, 4, 6, 0, 6, 2] });
const full = parseScene(raw([deck, low, box('pier', 0, 0, 100, 0, 810), box('steel', 500, 0, 100, 1500, 1600)])).scene;
const N = 40, at = (x, z) => Math.floor((z + 40) / 2) * N + Math.floor((x + 40) / 2);
const world = (cls = 6) => {
  const g = new Float32Array(N * N), h = new Float32Array(N * N), c = new Uint8Array(N * N);
  for (let x = -10; x < 10; x++) for (let z = -4; z < 4; z++) { h[at(x + 0.5, z + 0.5)] = 9; c[at(x + 0.5, z + 0.5)] = cls; }
  return { g, h, cls: c, n: N, w: N, res: 2, half: 40, spans: bridgeSpans(full, N, 2, 40) };
};

test('open air under a deck, but not through its pier or its arch', () => {
  for (const cls of [6, 7]) {                                   // mapped as a deck, or just as something tall
    const w = world(cls);
    assert.ok(Math.abs(topFor(w, at(-6, 1)) - 9) < 0.01);
    assert.equal(topFor(w, at(-6, 1), 5), 0);
    assert.ok(Math.abs(topFor(w, at(-6, 1), 8.5) - 9) < 0.01);  // inside the slab
    assert.ok(topFor(w, at(0.5, 0.5), 5) > 8);                  // the pier
    assert.ok(Math.abs(topFor(w, at(5, 0.5), 15.5, true) - 16) < 0.01);
    assert.ok(Math.abs(topFor(w, at(5, 0.5), 15.5) - 9) < 0.01);        // radio goes through a truss
  }
});

test('old scene files keep the thick deck rule', () => {
  const w = { ...world(), spans: null };
  assert.equal(topFor(w, at(-6, 1), 5), 0);
  assert.equal(topFor(w, at(-6, 1), 7), 9);
});

test('planner and samples agree: clear under the bridge, blocked behind its pier', () => {
  const w = world(), set = { powerMw: 25, antenna: 'omni', system: 'analog' };
  const under = [{ x: -6.5, y: 4, z: -20, heading: 180 }, { x: -6.5, y: 4, z: 20 }], pier = [{ x: 0.5, y: 4, z: -20, heading: 180 }, { x: 0.5, y: 4, z: 20 }];
  const m = ([a, b]) => { const s = linkMargin(set, a, b, pathSamples(w, a, b.x, b.z)).margin, g = gridLink(w, set, a, b); assert.ok(Math.abs(s - g.margin) < 0.5, `${s} ${g.margin}`); return g; };
  assert.equal(m(under).blocked, false);
  assert.equal(m(pier).blocked, true);
});
