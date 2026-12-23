// Bark: ridges up the trunk, moss low down, worked out on the card where you're near enough to see it. A trunk is one tube stretched
// to each tree, so the pattern goes by metres, not by the tube.
import * as THREE from 'three';

const NOISE = /* glsl */`
  varying vec3 vBark; varying float vAway;
  float bHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
  float bNoise(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(bHash(i), bHash(i + vec3(1, 0, 0)), f.x), mix(bHash(i + vec3(0, 1, 0)), bHash(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(bHash(i + vec3(0, 0, 1)), bHash(i + vec3(1, 0, 1)), f.x), mix(bHash(i + vec3(0, 1, 1)), bHash(i + 1.0), f.x), f.y), f.z); }
  // 0 in the cracks, 1 on the ridges
  float ridges(vec3 p) { float w = bNoise(p * vec3(5.0, 1.6, 5.0)); return 1.0 - pow(1.0 - abs(2.0 * bNoise(p * vec3(19.0, 3.1, 19.0) + w * 2.2) - 1.0), 2.6); }`;

/** mat: a MeshStandardMaterial for instanced trunks */
export function bark(mat) {
  mat.customProgramCacheKey = () => 'spotter-bark';
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vBark; varying float vAway;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        #ifdef USE_INSTANCING
          vBark = position * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)) + fract(instanceMatrix[3].xyz * 0.137) * 40.0;
        #else
          vBark = position;
        #endif
        vAway = -mvPosition.z;`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>${NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float bNear = 1.0 - smoothstep(14.0, 34.0, vAway), bRidge = 0.62;
        if (bNear > 0.0) {
          bRidge = mix(0.62, ridges(vBark), bNear * (1.0 - smoothstep(0.02, 0.09, length(fwidth(vBark)))));
          float moss = smoothstep(0.52, 0.8, bNoise(vBark * vec3(1.7, 0.8, 1.7) + 9.0)) * bNear;
          diffuseColor.rgb *= 0.5 + 1.02 * bRidge * mix(0.82, 1.2, bNoise(vBark * 2.3));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.085, 0.115, 0.036) * (0.5 + bRidge), moss * 0.5);
        }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (bNear > 0.0) {      // the ridges catch the light
          vec3 bx = dFdx(-vViewPosition), by = dFdy(-vViewPosition), r1 = cross(by, normal), r2 = cross(normal, bx);
          float bd = dot(bx, r1), hx = dFdx(bRidge) * 0.012, hy = dFdy(bRidge) * 0.012;
          normal = normalize(abs(bd) * normal - sign(bd) * (hx * r1 + hy * r2) * bNear);
        }`);
  };
  return mat;
}
