// Autumn: every broadleaf tree turns in its own colour and its own time, neighbours much alike; conifers stay as they are. In the shader,
// so changing the season takes no time. Which tree turns how is made up.
export const uAutumn = { value: 0 };

/** share: how far they turn (bushes less than trees). On top of whatever the material has already. It needs instance colours (crownColour(), bushColour()): firs are the ones with more blue than red */
export function seasoned(mat, share = 1) {
  const prev = mat.onBeforeCompile, key = mat.customProgramCacheKey?.() ?? '';
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    sh.uniforms.uAutumn = uAutumn;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uAutumn; varying vec4 vTurn;')
      .replace('#include <fog_vertex>', `#include <fog_vertex>
        vTurn = vec4(0.0);
        #if defined(USE_INSTANCING) && defined(USE_INSTANCING_COLOR)
        if (uAutumn > 0.0 && instanceColor.r < 12.0 && instanceColor.b < mod(instanceColor.r, 4.0)) {          // 4 x the shape rides on the red of far woods (country.js)
          vec2 at = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xz, cell = floor(at * 2.0);
          float own = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453), two = fract(own * 57.31);
          float stand = 0.5 + 0.5 * sin(at.x / 43.0 + 1.6 * sin(at.y / 57.0)) * cos(at.y / 49.0);
          float hue = clamp(stand * 0.6 + own * 0.55 - 0.08, 0.0, 1.0);
          vec3 c = mix(vec3(0.50, 0.40, 0.07), vec3(0.50, 0.225, 0.045), smoothstep(0.25, 0.65, hue));          // gold, orange, rust
          vTurn = vec4(mix(c, vec3(0.29, 0.11, 0.04), smoothstep(0.68, 0.98, hue)), uAutumn * ${share.toFixed(2)} * smoothstep(0.12, 0.7, two * 0.75 + stand * 0.35) * (0.7 + 0.25 * own));
        }
        #endif`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vTurn;')
      .replace('#include <roughnessmap_fragment>', `diffuseColor.rgb = mix(diffuseColor.rgb, vTurn.rgb * min(dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1)) * 4.6, 1.6), vTurn.a);
        #include <roughnessmap_fragment>`);
  };
  mat.customProgramCacheKey = () => `${key}|season${share}`;
  mat.needsUpdate = true;
  return mat;
}
