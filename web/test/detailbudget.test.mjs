import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateFullTrees, FrameBudget, treeTriangleBudget } from '../src/detailbudget.js';

test('device detail keeps desktops at full resolution and budgets phones with or without device hints', () => {
  assert.equal(treeTriangleBudget(), Infinity);
  assert.equal(treeTriangleBudget({ screenWidth: 1440, deviceMemory: 2, hardwareConcurrency: 2 }), Infinity);
  assert.equal(treeTriangleBudget({ coarse: true }), 120_000);
  assert.equal(treeTriangleBudget({ screenWidth: 390 }), 120_000);
  assert.equal(treeTriangleBudget({ coarse: true, deviceMemory: 4 }), 105_000);
  assert.equal(treeTriangleBudget({ screenWidth: 390, hardwareConcurrency: 4 }), 105_000);
});

const costs = {
  fullCrowns: [252, 252, 252, 218],
  fullTrunk: 128,
  cheapCrown: 16,
  cheapTrunk: 4,
  ghostSlots: 32,
};

test('phone allocation stays within budget, including ghost triangles', () => {
  for (const count of [0, 1, 500, 2000, 5000]) {
    const trees = Array.from({ length: count }, (_, i) => ({ x: i % 90, z: i / 90, h: 5 + i % 17, shape: i % 4 }));
    for (const budget of [105_000, 120_000]) {
      const full = allocateFullTrees(trees, budget, costs);
      const fullCounts = costs.fullCrowns.map(() => 0);
      let cheapCount = 0;
      trees.forEach(({ shape }, i) => {
        if (full[i]) fullCounts[shape]++;
        else cheapCount++;
      });
      const triangles = fullCounts.reduce((total, n, s) => total + n * costs.fullTrunk
        + (n + Math.min(n, costs.ghostSlots)) * costs.fullCrowns[s],
      cheapCount * costs.cheapTrunk + (cheapCount + Math.min(cheapCount, costs.ghostSlots)) * costs.cheapCrown);
      assert.equal(cheapCount + fullCounts.reduce((total, n) => total + n, 0), count);
      assert.ok(triangles <= budget, `${count} trees used ${triangles} of ${budget}`);
      if (count === 1) assert.equal(full[0], 1);
    }
  }
});

test('full detail goes to nearby trees and taller trees first', () => {
  const trees = [
    { x: 90, z: 90, h: 10, shape: 0 },
    { x: 1, z: 1, h: 9, shape: 0 },
    { x: 25, z: 1, h: 22, shape: 0 },
  ];
  const slots = 1;
  const budget = 2 * 380 + 252 + 20 + 16;
  assert.deepEqual([...allocateFullTrees(trees, budget, { ...costs, ghostSlots: slots })], [0, 1, 1]);
});

test('frame samples need sustained slowness and lower the cap one step at a time', () => {
  const budget = new FrameBudget();
  let now = 0;
  const sample = (ms, ratio) => budget.sample(now += ms, ms, ratio);

  for (let i = 0; i < 180; i++) assert.equal(sample(i % 7 ? 16 : 60, 1.5), false);
  assert.equal(budget.cap, Infinity);
  budget.reset();
  for (let i = 0; i < 39; i++) assert.equal(sample(50, 1.5), false);
  assert.equal(sample(50, 1.5), true);
  assert.equal(budget.cap, 1.25);
  for (let i = 0; i < 39; i++) assert.equal(sample(50, 1.25), false);
  assert.equal(sample(50, 1.25), true);
  assert.equal(budget.cap, 1);
  for (let i = 0; i < 180; i++) assert.equal(sample(16, 1), false);
  assert.equal(budget.cap, 1);
});

test('a pause breaks the slow-frame window while throttled fast draws keep their resolution', () => {
  const budget = new FrameBudget();
  for (let now = 50; now <= 1950; now += 50) assert.equal(budget.sample(now, 50, 1.25), false);
  assert.equal(budget.sample(5000, 3050, 1.25), false);
  for (let now = 5050; now <= 7550; now += 50) assert.equal(budget.sample(now, 16, 1.25), false);
  assert.equal(budget.cap, Infinity);
});
