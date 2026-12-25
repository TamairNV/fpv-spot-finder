import test from 'node:test';
import assert from 'node:assert/strict';
import { Birds } from '../src/sim/birds.js';

const flat = { ground: () => 5, wet: () => false, free: (x, y) => y > 5 }, all = (b) => b.flocks.flatMap((f) => f.birds);
const go = (b, secs, eye) => { for (let i = 0; i < secs * 60; i++) b.step(1 / 60, typeof eye === 'function' ? eye(i / 60) : eye); };

test('birds come, near enough to see and not in your face', () => {
  for (const seed of [1, 2, 3, 4]) { const b = new Birds({ world: flat, seed }); go(b, 6, [0, 8, 0]); assert.equal(b.flocks.length, 3); assert.ok(all(b).length >= 12 && all(b).length <= b.max); for (const f of b.flocks) assert.ok(Math.hypot(f.at[0], f.at[2]) > 30); }
});

test('standing birds take off when you come close, and none is ever hit', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const b = new Birds({ world: flat, seed }); go(b, 3, [0, 30, 0]); let nearest = Infinity;
    const f = b.flocks.find((q) => !q.up); if (!f) continue;
    const [x, , z] = f.at, d = Math.hypot(x, z), eye = (t) => [(x / d) * t * 14, 6.5, (z / d) * t * 14];
    for (let i = 0; i < ((d + 40) / 14) * 60; i++) { const e = eye(i / 60); b.step(1 / 60, e); for (const q of all(b)) nearest = Math.min(nearest, Math.hypot(q.p[0] - e[0], q.p[1] - e[1], q.p[2] - e[2])); }
    assert.ok(f.up && f.birds.every((q) => !q.sit)); assert.ok(nearest > 1, `seed ${seed}: ${nearest}`);
  }
});

test('they fly smoothly, stay above ground and come down again', () => {
  const b = new Birds({ world: flat, seed: 7 }); let sat = 0, flew = 0; const was = new Map();
  for (let i = 0; i < 60 * 300; i++) {
    b.step(1 / 60, [0, 40, 0]);
    for (const q of all(b)) {
      assert.ok(q.p.every(Number.isFinite) && q.p[1] > 4.4 && q.p[1] < 60, `${q.p}`); const o = was.get(q); if (o) assert.ok(Math.hypot(q.p[0] - o[0], q.p[1] - o[1], q.p[2] - o[2]) < 0.9, `${o} ${q.p}`); was.set(q, [...q.p]);
      if (q.sit) sat++; else flew++;
    }
  }
  assert.ok(sat > 5000 && flew > 5000, `${sat} ${flew}`);
});

test('nowhere to stand, no birds', () => { const b = new Birds({ world: { ...flat, wet: () => true } }); go(b, 5, [0, 9, 0]); assert.equal(b.flocks.length, 0); });
test('left behind, they are gone', () => { const b = new Birds({ world: flat }); go(b, 5, [0, 9, 0]); const f = b.flocks[0]; go(b, 1, [900, 9, 0]); assert.ok(!b.flocks.includes(f)); });
