import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4, Raycaster, Vector3 } from 'three';
import { treeTriangleBudget } from '../src/detailbudget.js';
import { buildTrees, cheapCrownGeometry, crownGeometry, CROWN_RINGS, trunkGeometry, shapeOf, SHAPES, leafLight } from '../src/trees3d.js';

// The atlas needs a canvas during mesh construction. These tests inspect the meshes on the CPU.
const originalDocument = globalThis.document;
test.before(() => {
  const ctx = { getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) };
  for (const method of ['save', 'restore', 'translate', 'rotate', 'beginPath', 'moveTo',
    'quadraticCurveTo', 'fill', 'rect', 'clip', 'lineTo', 'stroke', 'fillRect']) ctx[method] = () => {};
  globalThis.document = { createElement: () => ({ getContext: () => ctx }) };
});
test.after(() => {
  if (originalDocument === undefined) delete globalThis.document;
  else globalThis.document = originalDocument;
});

test('every crown fills the measured size', () => {
  for (let s = 0; s < SHAPES.length; s++) {
    for (const cards of [26, 46]) {
      const g = crownGeometry(s, { cards }), p = g.attributes.position;
      let r = 0, lo = 9, hi = -9;
      for (let i = 0; i < p.count; i++) { r = Math.max(r, Math.hypot(p.getX(i), p.getZ(i))); lo = Math.min(lo, p.getY(i)); hi = Math.max(hi, p.getY(i)); }
      // only the clear corners of the leaf cards may pass the measured edge
      assert.ok(r > 0.9 && r < 1.25 && lo > -0.16 && lo < 0.05 && hi > 0.95 && hi < 1.16, `${SHAPES[s]} ${r} ${lo} ${hi}`);
      assert.ok(g.index.count / 3 < 320, 'cheap enough for 1500 of them');
      for (const a of ['position', 'normal', 'uv', 'color']) assert.ok(g.attributes[a].array.every(Number.isFinite), a);
      assert.ok(Math.max(...g.index.array) < p.count);
    }
  }
});

test('the same tree looks the same twice', () => {
  assert.deepEqual(crownGeometry(1).attributes.position.array, crownGeometry(1).attributes.position.array);
});

test('conifers only when the data says so; narrow broadleaves are tall ones', () => {
  assert.equal(SHAPES[shapeOf({ h: 20, r: 2, c: 3 }, 1, 0.2)], 'conifer');
  assert.equal(SHAPES[shapeOf({ h: 20, r: 2, c: 3 }, undefined, 0.2)], 'tall');
  assert.notEqual(SHAPES[shapeOf({ h: 12, r: 5, c: 4 }, 0, 0.9)], 'conifer');
});

test('the core faces outwards', () => {
  for (let s = 0; s < SHAPES.length; s++) {
    const g = crownGeometry(s, { cards: 0 }), p = g.attributes.position, ix = g.index.array;
    let v = 0;
    for (let i = 0; i < ix.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => [p.getX(ix[i + k]), p.getY(ix[i + k]), p.getZ(ix[i + k])]);
      v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    assert.ok(v > 0, `${SHAPES[s]} volume ${v}`);
  }
});

test('trunk is finite and starts at the ground', () => {
  const p = trunkGeometry().attributes.position;
  assert.ok(p.array.every(Number.isFinite));
  assert.ok(Math.abs(Math.min(...[...Array(p.count).keys()].map((i) => p.getY(i)))) < 0.05);
});

const treeAt = (i) => ({
  x: (i % 90) * 3, z: Math.floor(i / 90) * 3, g: i % 3,
  h: 12 + i % 17, r: i % 4 === 2 ? 1 : 5, c: 5, kind: i % 4 === 3 ? 1 : 0,
});

test('render meshes fit phone budgets and contain one crown and one trunk for every tree', () => {
  const matrix = new Matrix4();
  for (const count of [0, 1, 500, 2000, 5000]) {
    const trees = Array.from({ length: count }, (_, i) => treeAt(i));
    for (const memory of [4, 8]) {
      const triangleBudget = treeTriangleBudget({ coarse: true, deviceMemory: memory });
      const { crowns, trunks, ref } = buildTrees(trees, { coarse: true, triangleBudget });
      let triangles = 0;
      for (const mesh of [...crowns, ...trunks]) triangles += mesh.count * mesh.geometry.index.count / 3;
      for (const mesh of crowns) triangles += Math.min(mesh.count, 32) * mesh.geometry.index.count / 3;
      assert.ok(triangles <= triangleBudget, `${count} trees used ${triangles} of ${triangleBudget}`);
      assert.ok(crowns.length * 2 + trunks.length <= 12);
      assert.equal(crowns.reduce((n, mesh) => n + mesh.count, 0), count);
      const crownSlots = crowns.map(() => new Set());
      ref.forEach(({ mesh, i }, index) => {
        const slots = crownSlots[crowns.indexOf(mesh)];
        assert.ok(!slots.has(i));
        slots.add(i);
        mesh.getMatrixAt(i, matrix);
        assert.equal(matrix.elements[12], trees[index].x);
        assert.equal(matrix.elements[14], trees[index].z);
      });
      assert.equal(ref.length, count);
      const trunkPositions = new Set(trees.map(({ x, z }) => `${x},${z}`));
      for (const mesh of trunks) {
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, matrix);
          assert.ok(trunkPositions.delete(`${matrix.elements[12]},${matrix.elements[14]}`));
        }
      }
      assert.equal(trunkPositions.size, 0);
    }
  }
});

test('cheap crowns use the same measured height, radius, transform and instance colour', () => {
  for (const [lowerY, lowerR, upperY, upperR] of CROWN_RINGS) {
    const p = cheapCrownGeometry().attributes.position;
    let ymin = Infinity, ymax = -Infinity, radius = 0;
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      const [height, scale] = y === 0 || y === 1 ? [y, 1] : y < 0.5 ? [lowerY, lowerR] : [upperY, upperR];
      ymin = Math.min(ymin, height);
      ymax = Math.max(ymax, height);
      radius = Math.max(radius, Math.hypot(p.getX(i), p.getZ(i)) * scale);
    }
    // Full crowns are fitted to these same measured unit bounds before instance scaling.
    assert.ok(Math.abs(ymin) < 0.03 && Math.abs(ymax - 1) < 0.03 && Math.abs(radius - 1) < 0.03);
  }
  const trees = Array.from({ length: 40 }, (_, i) => treeAt(i));
  const [full, cheap] = [buildTrees(trees), buildTrees(trees, { triangleBudget: 20 * trees.length })];
  const fullMatrix = new Matrix4(), cheapMatrix = new Matrix4();
  cheap.ref.forEach(({ mesh, i, col }, n) => {
    assert.equal(mesh.name, 'crowns-cheap');
    const original = full.ref[n];
    original.mesh.getMatrixAt(original.i, fullMatrix);
    mesh.getMatrixAt(i, cheapMatrix);
    assert.deepEqual(cheapMatrix.elements, fullMatrix.elements);
    assert.deepEqual(col, original.col);
  });
});

test('desktop still uses the original geometries and crown batches', () => {
  const trees = Array.from({ length: 100 }, (_, i) => treeAt(i));
  const { crowns, trunks } = buildTrees(trees, { triangleBudget: treeTriangleBudget({ screenWidth: 1920 }) });
  assert.deepEqual(crowns.map((mesh) => mesh.name), SHAPES.map((name) => `crowns-${name}`));
  assert.equal(trunks.length, 1);
  assert.equal(trunks[0].count, trees.length);
  assert.equal(trunks[0].castShadow, true);
  const batches = [...crowns.map((mesh, i) => [mesh, crownGeometry(i)]), [trunks[0], trunkGeometry()]];
  for (const [mesh, original] of batches) {
    assert.deepEqual(mesh.geometry.index.array, original.index.array);
    for (const [name, attr] of Object.entries(original.attributes)) {
      assert.deepEqual(mesh.geometry.attributes[name].array, attr.array);
    }
  }
});

test('cheap trees return the same line-of-sight intersections as the original meshes', () => {
  const trees = [{ x: 0, z: 0, g: 0, h: 20, r: 4, c: 5, kind: 1 }];
  const meshes = [buildTrees(trees), buildTrees(trees, { triangleBudget: 36 })].map(({ crowns, trunks }) => {
    const roots = [...crowns, ...trunks];
    for (const mesh of roots) mesh.updateMatrixWorld(true);
    return roots;
  });
  const ray = new Raycaster();
  let totalHits = 0;
  for (const y of [1, 6, 10, 15, 19, 21]) {
    ray.set(new Vector3(0, y, -10), new Vector3(0, 0, 1));
    const [full, cheap] = meshes.map((roots) => ray.intersectObjects(roots, false));
    assert.deepEqual(cheap.map(({ distance }) => distance), full.map(({ distance }) => distance));
    assert.ok(cheap.every(({ object, instanceId }) => meshes[1].includes(object) && instanceId === 0));
    totalHits += full.length;
  }
  assert.ok(totalHits > 0);
});


test('leaf lighting uses the atlas dimensions and leaves instance alpha after the cutout', () => {
  const fade = 'diffuseColor.a *= vOccAlpha;';
  for (const size of [256, 512]) {
    const mat = {
      map: { image: { width: size, height: size } },
      onBeforeCompile(shader) {
        shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>', `#include <alphatest_fragment>\n${fade}`);
      },
    };
    leafLight(mat);
    const shader = { fragmentShader: '#include <normal_fragment_begin>\n#include <alphatest_fragment>' };
    mat.onBeforeCompile(shader);
    assert.ok(shader.fragmentShader.includes(`vec2(${size}.0, ${size}.0)`));
    assert.ok(shader.fragmentShader.includes('log2(max(1.0, max(px.x, px.y)))'));
    assert.ok(shader.fragmentShader.indexOf('discard;') < shader.fragmentShader.indexOf('diffuseColor.a = opacity;'));
    assert.ok(shader.fragmentShader.indexOf('diffuseColor.a = opacity;') < shader.fragmentShader.indexOf(fade));
  }
});
