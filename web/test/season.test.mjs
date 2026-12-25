import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { SHAPES, crownColour, rng } from '../src/trees3d.js';
import { seasoned, uAutumn } from '../src/sim/season.js';
import { cleanSettings } from '../src/sim/settings.js';

test('the shader tells firs from the rest by their colour, so no fir may look like a broadleaf', () => {
  const fir = SHAPES.indexOf('conifer');
  for (let shape = 0; shape < SHAPES.length; shape++) for (let i = 0; i < 3000; i++) {
    const c = crownColour(shape, 3 + (i % 25), i * 7.3, i * -3.1, rng(i * 991 + shape));
    if (shape === fir) assert.ok(c.b >= c.r, `fir ${i} would turn: ${c.r} ${c.b}`);
    else assert.ok(c.b < c.r, `broadleaf ${i} would never turn`);
  }
});

test('sits on top of what a material had, and is a shader of its own', () => {
  const mat = new THREE.MeshStandardMaterial(); let was = 0; mat.onBeforeCompile = () => { was++; };
  seasoned(mat, 0.45); const sh = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader }; mat.onBeforeCompile(sh);
  assert.equal(was, 1); assert.equal(sh.uniforms.uAutumn, uAutumn); assert.match(sh.vertexShader, /vTurn = vec4\(0\.0\)/); assert.match(sh.fragmentShader, /vTurn\.rgb/);
  assert.notEqual(mat.customProgramCacheKey(), seasoned(new THREE.MeshStandardMaterial()).customProgramCacheKey());
  assert.equal(cleanSettings({ season: 'spring' }).season, 'summer');
});
