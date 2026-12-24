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
  float ridges(vec3 p) { float w = bNoise(p * vec3(5.0, 1.6, 5.0)); return 1.0 - pow(1.0 - abs(2.0 * bNoise(p * vec3(19.0, 3.1, 19.0) + w * 2.2) - 1.0), 2.6); }
  // right up against it: the ridges are split into plates, with cross cracks and a grain
  float plates(vec3 p, float away) {
    float w = bNoise(p * vec3(9.0, 4.0, 9.0)), a = abs(2.0 * bNoise(p * vec3(46.0, 9.0, 46.0) + w * 3.0) - 1.0), c = abs(2.0 * bNoise(p * vec3(15.0, 34.0, 15.0) - w * 2.0) - 1.0);
    return (0.42 + 0.58 * smoothstep(0.0, 0.34, a)) * (0.7 + 0.3 * smoothstep(0.0, 0.2, c)) * mix(0.8 + 0.4 * bNoise(p * vec3(150.0, 48.0, 150.0)), 1.0, smoothstep(0.7, 2.0, away));
  }`;

/** mat: a MeshStandardMaterial for instanced trunks */
export function bark(mat) {
  mat.customProgramCacheKey = () => 'spotter-bark';
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vBark; varying float vAway;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING_COLOR          // a fir has no limbs like an oak's: they'd stick out of its narrow crown. Its bark is the red one (PINE in trees3d.js)
          if (position.y > 0.5 && length(position.xz) > 1.2 && instanceColor.r > 3.2 * instanceColor.b) transformed.xz *= 0.02;
        #endif`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        #ifdef USE_INSTANCING
          vBark = position * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)) + fract(instanceMatrix[3].xyz * 0.137) * 40.0;
        #else
          vBark = position;
        #endif
        vAway = -mvPosition.z;`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>${NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        // slopes are asked for outside every if: next to one they're anybody's guess
        float bNear = 1.0 - smoothstep(14.0, 34.0, vAway), bFine = bNear * (1.0 - smoothstep(0.02, 0.09, length(fwidth(vBark))));
        float bClose = 1.0 - smoothstep(1.5, 4.5, vAway);          // by distance: slopes are taken of what comes out, and a slope of a slope is anybody's guess
        float bRaw = (bNear > 0.0 ? ridges(vBark) : 0.62) * mix(1.0, bClose > 0.0 ? 1.3 * plates(vBark, vAway) : 1.0, bClose), bHx = clamp(dFdx(bRaw), -0.6, 0.6), bHy = clamp(dFdy(bRaw), -0.6, 0.6), bRidge = mix(0.62, bRaw, bFine);
        if (bNear > 0.0) {
          float moss = smoothstep(0.52, 0.8, bNoise(vBark * vec3(1.7, 0.8, 1.7) + 9.0)) * bNear;
          diffuseColor.rgb *= mix(1.0, 0.5 + 1.02 * bRidge * mix(0.82, 1.2, bNoise(vBark * 2.3)), bNear);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.085, 0.115, 0.036) * (0.5 + bRidge), moss * 0.5);
        }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {      // the ridges catch the light
          vec3 bx = dFdx(-vViewPosition), by = dFdy(-vViewPosition), r1 = cross(by, normal), r2 = cross(normal, bx);
          float bd = dot(bx, r1); vec3 bent = abs(bd) * normal - sign(bd) * (bHx * r1 + bHy * r2) * 0.012 * bFine;
          if (dot(bent, bent) > 1e-24) normal = normalize(bent);
        }`);
  };
  return mat;
}
