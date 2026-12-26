import test from 'node:test';
import assert from 'node:assert/strict';
import { rake } from '../src/scene3d.js';

test('straight stands look square to the ground, a corner is marked', () => {
  const turn = 0.5, d = (a) => [Math.cos(a) * 0.5, 0.866, Math.sin(a) * 0.5];
  // three faces, each square to its direction: two stands a right angle apart (one 3 degrees off) and a small corner between them
  const v = [], f = [];
  for (const [a, size] of [[turn, 20], [turn + Math.PI / 2 + 0.05, 12], [turn + 0.7, 3]]) {
    const n = d(a), u = [-Math.sin(a), 0, Math.cos(a)], w = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]], k = v.length / 3;
    v.push(0, 0, 0, ...u.map((e) => e * size), ...w.map((e) => e * size)); f.push(k, k + 1, k + 2);
  }
  const lie = rake({ v, f }), len = (a) => Math.hypot(...a), at = (a) => Math.atan2(a[2], a[0]);
  const [p, q, r] = [lie(...d(turn)), lie(...d(turn + Math.PI / 2 + 0.05)), lie(...d(turn + 0.7))];
  assert.ok(Math.abs(at(q) - at(p) - Math.PI / 2) < 1e-6);
  assert.ok(Math.abs(at(p) - turn) < 0.03);
  assert.ok(Math.abs(len(p) - 1) < 1e-3 && Math.abs(len(q) - 1) < 1e-3 && Math.abs(len(r) - 0.5) < 1e-3);
});
