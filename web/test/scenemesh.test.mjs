import test from 'node:test';
import assert from 'node:assert/strict';
import { Raycaster, Vector3 } from 'three';
import { parseScene } from '../src/scene3d.js';
import { buildSceneMeshes } from '../src/scenemesh.js';

const options = { n: 40, res: 2, half: 40, groundAt: () => 0 };

test('pilot sight rays intersect the drawn wall, hedge, pylon and chimney', () => {
  const { scene } = parseScene({
    v: 1, size: 8000,
    power: { towers: [{ k: 'tower', x: 0, z: 1000, y: 0, h: 1000, a: 0 }] },
    bar: [
      { k: 'wall', h: 300, p: [0, -1800, 0, -1400] },
      { k: 'hedge', h: 300, p: [0, -1000, 0, -600] },
    ],
    poles: [{ k: 'chimney', x: 0, z: 2000, h: 800 }],
  });
  const { group, losMeshes } = buildSceneMeshes(scene, options);
  group.updateMatrixWorld(true);
  assert.equal(losMeshes.length, 4);
  // The ray through the pylon runs across its first bay at an intermediate height.
  for (const [z, y] of [[-16, 1.5], [-8, 1.5], [9.28, 1.0], [20, 1.5]]) {
    const ray = new Raycaster(new Vector3(-5, y, z), new Vector3(1, 0, 0), 0.05, 9.4);
    assert.ok(ray.intersectObjects(losMeshes, false).length, `obstacle at z=${z}`);
  }
});

test('estimated cables stay dashed when hazard styling is switched off and on', () => {
  const { scene } = parseScene({
    v: 1, size: 8000, power: { cables: [
      { p: [0, 1500, 0, 500, 1400, 0], est: 1 },
      { p: [0, 2000, 0, 500, 1900, 0] },
    ] },
  });
  const { group, setHazards } = buildSceneMeshes(scene, options);
  const [solidHalo, solidCore, estHalo, estCore] = group.children;
  for (const on of [true, false, true]) {
    setHazards(on);
    assert.equal(solidHalo.visible, on);
    assert.equal(estHalo.visible, on);
    assert.equal(solidCore.material.dashed, false);
    assert.equal(estCore.material.dashed, true);
  }
});

test('fitted insulators reach the wire and share a mesh across pylons', () => {
  const t = { k: 'tower', x: 0, z: 0, y: 100, h: 3000, a: Math.PI / 2, arms: [[1800, 800]] };
  const { scene } = parseScene({ v: 1, size: 8000, power: { towers: [t, { ...t, z: 2000 }] } });
  assert.deepEqual(scene.power.towers[0].arms, [[18, 8]]);
  const { group, losMeshes } = buildSceneMeshes(scene, options);
  group.updateMatrixWorld(true);
  assert.equal(losMeshes.length, 2);
  for (const z of [0, 20]) {
    const ray = new Raycaster(new Vector3(8, 19.1, z - 1), new Vector3(0, 0, 1), 0, 2);
    assert.ok(ray.intersectObjects(losMeshes, false).length);
  }
});
