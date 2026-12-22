// Fine grain on the ground close to the camera. The satellite picture is about half a metre per pixel, which is a blur
// from a quad skimming the grass, and with nothing to look at there's no feeling of speed. Off (uDetail 0) outside the sim.
// cut (simulator's country): { uHole: half the side of a square about the middle that isn't drawn, uMask, uMaskAt: a map
// of the squares that aren't either }.
export function nearDetail(mat, uDetail, cut = null) {
  mat.customProgramCacheKey = () => `spotter-ground-detail${cut ? (cut.uMask ? '-hills' : '-hole') : ''}`;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uDetail = uDetail;
    Object.assign(sh.uniforms, cut);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvGPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vGPos;
        uniform float uDetail;${cut ? ' uniform float uHole;' : ''}${cut?.uMask ? ' uniform sampler2D uMask; uniform vec3 uMaskAt;' : ''}
        float gHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        float gNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x), mix(gHash(i + vec2(0.0, 1.0)), gHash(i + 1.0), f.x), f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${cut ? 'if (max(abs(vGPos.x), abs(vGPos.z)) < uHole) discard;' : ''}
        ${cut?.uMask ? 'if (texture2D(uMask, (uMaskAt.xy + vec2(vGPos.x, -vGPos.z) / uMaskAt.z) / 64.0).r > 0.5) discard;' : ''}
        if (uDetail > 0.0) {
          float gd = length(vGPos - cameraPosition);
          vec2 gp = vGPos.xz;
          float grassy = smoothstep(-0.02, 0.06, diffuseColor.g - max(diffuseColor.r, diffuseColor.b) * 0.92);
          float n = (gNoise(gp * 0.9) - 0.5) * 0.35 * (1.0 - smoothstep(60.0, 140.0, gd))
            + (gNoise(gp * 4.7) - 0.5) * 0.55 * (1.0 - smoothstep(18.0, 45.0, gd))
            + (gNoise(gp * vec2(23.0, 19.0)) - 0.5) * 0.8 * (1.0 - smoothstep(4.0, 12.0, gd));
          diffuseColor.rgb *= 1.0 + n * uDetail * mix(0.45, 1.0, grassy);
        }`);
  };
}
