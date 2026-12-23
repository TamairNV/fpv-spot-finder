// Leaves and grass in the wind: one set of uniforms, one bit of shader. The trunks stand still, so the crowns only lean a little.
import * as THREE from 'three';

/** Where it blows to (x, z), how strong 0..1, seconds */
export const uWind = { value: new THREE.Vector4(1, 0, 0, 0) };
const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** wind: a Wind, or null for none */
export function windNow(wind, t) {
  const k = wind && !still ? Math.min(1, 0.12 + wind.mean / 12) : 0;
  uWind.value.set(wind?.dir[0] ?? 1, wind?.dir[1] ?? 0, k, t % 3600);
}

/** For an instanced material's vertex shader: `move` is GLSL giving metres downwind, from `gust` (0..1), at (where it stands) and t */
export function sway(sh, move, extra = '') {
  sh.uniforms.uWind = uWind;
  sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform vec4 uWind;')
    .replace('#include <project_vertex>', `
      vec4 mvPosition = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        mvPosition = instanceMatrix * mvPosition;
        if (uWind.z > 0.0) {
          vec3 at = instanceMatrix[3].xyz; float t = uWind.w, along = dot(at.xz, uWind.xy);
          // gusts roll downwind, a few tens of metres from one to the next
          float gust = 0.5 + 0.28 * sin(t * 0.9 - along * 0.07) + 0.22 * sin(t * 2.3 - along * 0.19 + at.x * 0.11);
          float m = uWind.z * (${move});
          mvPosition.xz += uWind.xy * m;${extra}
        }
      #endif
      mvPosition = modelViewMatrix * mvPosition;
      gl_Position = projectionMatrix * mvPosition;`);
}
