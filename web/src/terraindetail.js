import * as THREE from 'three';
import { satUniforms, SAT_GROUND } from './satmix.js';

// Fine grain on the ground close to the camera. The satellite picture is about half a metre per pixel, which is a blur
// from a quad skimming the grass, and with nothing to look at there's no feeling of speed. Off (uDetail 0) outside the sim.
// cut (simulator's country): { uHole: half the side of a square about the middle that isn't drawn, uMask, uMaskAt: a map
// of the squares that aren't either }.
const flat = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
flat.needsUpdate = true;
/** The simulator puts its own picture in here (sim/grain.js) */
export const uGrain = { value: flat };
const none = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
none.needsUpdate = true;
/** What the road picture's colours stand for (red tarmac, green pavement, both ballast, blue paint): on the ground here, on a quay in scenemesh.js */
export const ROAD_TOP = `
  uniform sampler2D uNear; uniform vec4 uNearAt;
  // where there's no tarmac blue is a pitch: its shades of grass stay as they are, only its lines get firm (sim/pitches.js)
  vec3 firm(vec3 c) { return mix(vec3(0.0, 0.0, c.b < 0.52 ? c.b : mix(0.5, 1.0, smoothstep(0.6, 0.9, c.b))), smoothstep(0.22, 0.78, c), smoothstep(0.08, 0.3, c.r + c.g)); }
  // the road picture, and right under you the sharper one. on: is that one of these roads (the ground's, or the decks')
  vec3 roadHere(sampler2D pic, vec4 at, vec2 g, vec2 gx, vec2 gy, float d, float on) {
    vec3 rd = textureGrad(pic, (g - at.xy) / at.z + 0.5, gx / at.z, gy / at.z).rgb;
    rd = mix(rd, firm(rd), 1.0 - smoothstep(12.0, 40.0, d));       // a firm edge where one dot of it fills many on screen
    vec2 nu = (g - uNearAt.xy) / uNearAt.z;
    float k = on * (1.0 - smoothstep(0.30, 0.46, length(nu)));
    if (k > 0.0) { vec3 nr = textureGrad(uNear, nu + 0.5, gx / uNearAt.z, gy / uNearAt.z).rgb; rd = mix(rd, mix(nr, firm(nr), 1.0 - smoothstep(5.0, 18.0, d)), k); }
    return rd;
  }
  float rtHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  // g: the place, d: metres from the camera
  vec3 roadTop(vec3 rd, float hard, float age, float worn, vec2 g, float d) {
    vec3 tar = vec3(0.132, 0.134, 0.126) * age * (0.86 + 0.28 * worn), slab = vec3(0.285, 0.275, 0.255) * age * (0.9 + 0.2 * worn), stone = vec3(0.158, 0.143, 0.126) * (0.75 + 0.5 * worn);
    float both = min(rd.r, rd.g);
    if (both > 0.05 && d < 45.0) {          // ballast: broken stone, each one its own shade
      float shade = 0.0, near = 1.0 - smoothstep(10.0, 24.0, d);
      if (near > 0.0) {
        vec2 q = g / 0.07, c = floor(q); float one = 9.0, two = 9.0;
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          vec2 k = c + vec2(float(i), float(j)), o = k + 0.15 + 0.7 * vec2(rtHash(k), rtHash(k.yx + 7.0)) - q; float e = dot(o, o);
          if (e < one) { two = one; one = e; shade = rtHash(k + 3.0); } else two = min(two, e);
        }
        stone *= mix(1.0, (0.5 + 1.0 * shade) * (0.35 + 0.65 * smoothstep(0.02, 0.22, sqrt(two) - sqrt(one))) * 1.12, near);
      }
      stone *= mix(1.0, 0.82 + 0.36 * rtHash(floor(g / 0.13)), (1.0 - near) * (1.0 - smoothstep(20.0, 45.0, d)));
    }
    vec3 top = (tar * (rd.r - both) + slab * (rd.g - both) + stone * both * 2.0) / max(0.001, rd.r + rd.g);
    return mix(top, mix(vec3(0.62, 0.62, 0.59), vec3(0.27, 0.255, 0.24), smoothstep(0.3, 0.6, both)), clamp(rd.b / hard, 0.0, 1.0) * (0.62 + 0.3 * worn));
  }`;

/** The sky's two colours, for whatever mirrors it: wet sand here, windows in scenemesh.js */
export const uGlassLow = { value: new THREE.Color(0xaed3ee) }, uGlassHigh = { value: new THREE.Color(0x2d6aa6) };

/** The roads round you (sim/roads.js, painted by sim/country.js): the picture, its middle [x, z], its width; how much of it shows */
export const uRoad = { value: none }, uRoadAt = { value: new THREE.Vector4(0, 0, 1, 0) };
/** And the wide one, for all that's further off: coarse, but the roads don't turn into a photo as you look ahead */
export const uWide = { value: none }, uWideAt = { value: new THREE.Vector4(0, 0, 1, 0) };
/** The same two for the roads on bridges, drawn on their decks (scenemesh.js) */
export const uDeck = { value: none }, uDeckAt = { value: new THREE.Vector4(0, 0, 1, 0) };
export const uDeckWide = { value: none }, uDeckWideAt = { value: new THREE.Vector4(0, 0, 1, 0) };
/** The sharper one: w is 1 for the ground's roads, 2 for the decks', 0 for none */
export const uNear = { value: none }, uNearAt = { value: new THREE.Vector4(0, 0, 1, 0) };
/** What's open to the sky round you (sim/shadeground.js): dark along walls and under trees. Same layout */
/** Yards and which way they're laid (yards() there), on the same square */
export const uYard = { value: none };
export const uShut = { value: none }, uShutAt = { value: new THREE.Vector4(0, 0, 1, 0) };
/** The open sea round you (spotfinder/shore.py, set by sim/country.js): the map, where it lies, and how high the tide comes */
export const uSea = { value: none }, uSeaAt = { value: new THREE.Vector4() }, uTide = { value: -1e6 };
export function noDecks() { uDeck.value = none; uDeckAt.value.w = 0; }
export function noNear() { uNear.value = none; uNearAt.value.w = 0; }
export function noRoads() { noNear(); uWide.value = uDeckWide.value = none; uWideAt.value.w = uDeckWideAt.value.w = 0; uRoad.value = uDeck.value = uShut.value = uYard.value = uSea.value = none; uDeckAt.value.w = uRoadAt.value.w = uShutAt.value.w = 0; uTide.value = -1e6; }

export function nearDetail(mat, uDetail, cut = null) {
  mat.customProgramCacheKey = () => `spotter-ground-detail${cut ? (cut.uMask ? '-hills' : '-hole') : ''}`;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uDetail = uDetail;
    sh.uniforms.uGrain = uGrain; sh.uniforms.uRoad = uRoad; sh.uniforms.uRoadAt = uRoadAt; sh.uniforms.uWide = uWide; sh.uniforms.uWideAt = uWideAt; sh.uniforms.uNear = uNear; sh.uniforms.uNearAt = uNearAt; sh.uniforms.uShut = uShut; sh.uniforms.uShutAt = uShutAt; sh.uniforms.uYard = uYard; sh.uniforms.uSea = uSea; sh.uniforms.uSeaAt = uSeaAt; sh.uniforms.uTide = uTide; sh.uniforms.uGlassLow = uGlassLow; sh.uniforms.uGlassHigh = uGlassHigh;
    satUniforms(sh, mat); Object.assign(sh.uniforms, cut);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGPos; varying vec3 vGN;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvGPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vGN = mat3(modelMatrix) * normal;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vGPos; varying vec3 vGN;
        uniform float uDetail; uniform sampler2D uGrain; uniform sampler2D uRoad; uniform vec4 uRoadAt; ${cut?.uMask ? '' : 'uniform sampler2D uWide; uniform vec4 uWideAt; '}uniform sampler2D uShut; uniform vec4 uShutAt; uniform sampler2D uYard; uniform sampler2D uSea; uniform vec4 uSeaAt; uniform float uTide; float gMown = 0.0; vec3 gFine = vec3(0.5), gFineK = vec3(0.0), gWide = vec3(0.0), gWideK = vec3(0.0); float gSand = 0.0, gWet = 0.0; uniform vec3 uGlassLow, uGlassHigh;${ROAD_TOP}
        ${cut ? ' uniform float uHole;' : ''}${cut?.uMask ? ' uniform sampler2D uMask; uniform vec3 uMaskAt; uniform sampler2D uMid; uniform vec4 uMidAt; uniform vec3 uMidU; uniform vec3 uMidV;' : ''}
        ${SAT_GROUND}
        float gHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        float gNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x), mix(gHash(i + vec2(0.0, 1.0)), gHash(i + 1.0), f.x), f.y); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 gdx = dFdx(vGPos.xz), gdy = dFdy(vGPos.xz);
        ${/* the hills: a sharper picture of the few km round you */ cut?.uMask ? `if (uMidAt.w > 0.0) {
          vec3 mp = vec3(1.0, vGPos.xz - uMidAt.xy); float me = max(abs(mp.y), abs(mp.z)) / uMidAt.z;
          diffuseColor.rgb = mix(texture2D(uMid, vec2(dot(uMidU, mp), dot(uMidV, mp))).rgb, diffuseColor.rgb, smoothstep(0.8, 0.98, me));
        }` : ''}
        vec3 pic = diffuseColor.rgb;          // before anything is painted over it
        #ifdef USE_MAP
          vec2 mdx = dFdx(vMapUv) * 32.0, mdy = dFdy(vMapUv) * 32.0;
        #endif
        ${/* after the derivatives: past a discard they may be anything */ cut ? 'if (max(abs(vGPos.x), abs(vGPos.z)) < uHole) discard;' : ''}
        ${cut?.uMask ? 'if (texture2D(uMask, (uMaskAt.xy + vec2(vGPos.x, -vGPos.z) / uMaskAt.z) / 64.0).r > 0.5) discard;' : ''}
        #ifdef USE_MAP
          float shown = uSat * mix(uSatNear, 1.0, smoothstep(14.0, 120.0, length(vGPos - cameraPosition)));
          if (shown < 0.995 || uLift > 0.0) {
            vec3 wide = satWide(map, vMapUv, mdx / 32.0, mdy / 32.0, vec3(gdx, 0.0), vec3(gdy, 0.0), 3.0);
            vec2 lost = ${cut?.uMask ? 'uCastFar' : 'castAt(vGPos.xz)'};
            wide = satTeal(satCast(wide, lost));
            float wl = dot(wide, vec3(0.3, 0.55, 0.15));
            diffuseColor.rgb = satLift(satTeal(satCast(diffuseColor.rgb, lost)), wl);
            if (shown < 0.995) {
              vec2 yu = (vGPos.xz - uShutAt.xy) / uShutAt.z;
              float yard = uShutAt.w * (1.0 - smoothstep(0.36, 0.48, length(yu)));
              if (yard > 0.0) yard *= textureLod(uYard, yu + 0.5, 0.0).r;
              diffuseColor.rgb = mix(satGround(satLift(wide, wl), vGPos.xz, gdx, gdy, yard), diffuseColor.rgb, shown);
              gPave *= 1.0 - shown;
            }
          }
        #endif
        if (uDetail > 0.0) {
          float gd = length(vGPos - cameraPosition);
          vec2 gp = vGPos.xz, ru = (gp - uRoadAt.xy) / uRoadAt.z;
          // under a closed canopy (sim/woodfloor.js): dead leaves, moss and ivy, bare earth. The picture only has the crowns from above
          vec2 wo = (gp - uShutAt.xy) / uShutAt.z;
          float wood = uShutAt.w * (1.0 - smoothstep(0.36, 0.48, length(wo)));
          if (wood > 0.0) wood *= textureLod(uYard, wo + 0.5, 0.0).b;
          if (wood > 0.003) {
            float w1 = gNoise(gp * 0.13), w2 = gNoise(gp * 0.61 + 3.0), w3 = gNoise(gp * 2.9 + 8.0), leafy = 1.0 - smoothstep(5.0, 15.0, gd);
            vec3 floor1 = mix(vec3(0.108, 0.073, 0.043), vec3(0.176, 0.124, 0.072), w3 * 0.7 + w1 * 0.3);
            if (leafy > 0.0) {          // each dead leaf its own shade, dark in between
              vec2 q = gp / 0.048, c = floor(q); float one = 9.0, two = 9.0, own = 0.0; vec2 lies = vec2(0.0);
              for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
                vec2 k = c + vec2(float(i), float(j)); float h = gHash(k), t = h * 6.2832; vec2 o = k + 0.15 + 0.7 * vec2(h, gHash(k.yx + 7.0)) - q;
                o = vec2(o.x * cos(t) + o.y * sin(t), (o.y * cos(t) - o.x * sin(t)) * 2.1); float e = dot(o, o);
                if (e < one) { two = one; one = e; own = gHash(k + 3.0); lies = o; } else two = min(two, e);
              }
              vec3 each = mix(vec3(0.62, 0.60, 0.62), vec3(1.75, 1.44, 1.08), own * own) * (0.80 + 0.28 * smoothstep(0.0, 0.16, sqrt(two) - sqrt(one)));
              float rib = 1.0 - smoothstep(1.2, 3.5, gd);          // right under your nose: tilted, with a rib down the middle, lighter towards the tip
              each *= 1.0 + rib * (0.55 * lies.x + (own - 0.5) * 1.1 * lies.y - 0.30 * (1.0 - smoothstep(0.02, 0.09, abs(lies.y))));
              floor1 *= mix(vec3(1.0), each, leafy);
            }
            floor1 = mix(floor1, vec3(0.062, 0.047, 0.035), 0.75 * smoothstep(0.58, 0.80, w2 * 0.7 + w3 * 0.3));
            floor1 = mix(floor1, vec3(0.074, 0.116, 0.034) * (0.62 + 0.76 * w3), smoothstep(0.42, 0.62, w1 * 0.50 + w2 * 0.32 + w3 * 0.18) * 0.86);
            diffuseColor.rgb = mix(diffuseColor.rgb, floor1, wood);
          }
          // a beach: the picture often has the sea over the part below the high-tide mark
          float up = vGPos.y - uTide + 2.08, damp = 0.0, sn1 = 0.0, sn2 = 0.0;          // up: above the water
          if (up < 6.0) {
            float open = smoothstep(0.03, 0.2, textureLod(uSea, uSeaAt.xy + gp * vec2(1.0, -1.0) * uSeaAt.zw, 0.0).r), lum = dot(pic, vec3(0.3, 0.55, 0.15));
            #ifdef USE_MAP
              pic = satWide(map, vMapUv, mdx / 32.0, mdy / 32.0, vec3(gdx, 0.0), vec3(gdy, 0.0), 8.0);          // the photo keeps its colours in squares of 3 m: what it is, is asked of a wider patch
            #endif
            sn1 = gNoise(gp * 0.07); sn2 = gNoise(gp * 0.6 + 4.0);
            float hid = (1.0 - smoothstep(1.6, 3.0, up + (sn1 - 0.5) * 1.2)) * (1.0 - smoothstep(0.02, 0.07, pic.r - pic.b)) * smoothstep(0.62, 0.80, pic.b / (pic.g + 0.001));          // sea or grey, not sand already and not a field
            float seen = smoothstep(0.02, 0.07, pic.r - pic.b) * (1.0 - smoothstep(-0.005, 0.02, pic.g - pic.r)) * smoothstep(0.08, 0.15, lum) * (1.0 - smoothstep(3.6, 6.0, up));
            gSand = open * max(hid, seen) * smoothstep(0.86, 0.95, normalize(vGN).y);
            if (gSand > 0.0) {
              damp = 1.0 - smoothstep(0.35, 1.25, up + (sn1 - 0.5) * 0.7 + (sn2 - 0.5) * 0.25);
              gWet = gSand * (1.0 - smoothstep(0.02, 0.5, up + (sn1 - 0.5) * 0.4 + (sn2 - 0.5) * 0.2));
              vec3 sand = mix(vec3(0.440, 0.365, 0.262), vec3(0.178, 0.143, 0.104), damp) * (0.88 + 0.16 * sn1 + 0.10 * sn2);
              sand = mix(sand, sand * clamp(lum / 0.30, 0.7, 1.2), seen * 0.6);          // paler and darker parts as the picture has them
              diffuseColor.rgb = mix(diffuseColor.rgb, sand, gSand * mix(0.72, 1.0, hid));
            }
          }
          // too steep for a lawn or a road: a quay, a cutting, a sea cliff. Seen from the side, or it would be drawn out into streaks
          vec3 gn = normalize(vGN);
          float steep = gn.y < 0.84 ? 1.0 : 0.0, crag = 0.0, bed = 0.0;
          if (steep > 0.0) {
            vec2 side = abs(gn.xz) / max(0.001, abs(gn.x) + abs(gn.z));
            crag = side.y * gNoise(vGPos.xy * vec2(0.5, 0.9)) + side.x * gNoise(vGPos.zy * vec2(0.5, 0.9) + 5.0);
            bed = gNoise(vec2(dot(gp, vec2(0.11, 0.09)), vGPos.y * 2.6 + crag * 1.6)) * 0.6 + (side.y * gNoise(vGPos.xy * vec2(2.1, 4.3)) + side.x * gNoise(vGPos.zy * vec2(2.1, 4.3))) * 0.4;
            steep = 1.0 - smoothstep(0.6, 0.76, gn.y + (crag - 0.5) * 0.14);
          }
          float kr = uRoadAt.w * (1.0 - smoothstep(0.27, 0.42, length(ru))), kw = 0.0;
          ${/* the hills have no roads of their own */ cut?.uMask ? '' : 'vec2 wu = (gp - uWideAt.xy) / uWideAt.z; kw = uWideAt.w * (1.0 - smoothstep(0.34, 0.47, length(wu)));'}
          float rk = max(kr, kw) * smoothstep(0.88, 0.935, gn.y);
          if (rk > 0.0) {
            vec3 rd = kr > 0.0 ? roadHere(uRoad, uRoadAt, gp, gdx, gdy, gd, uNearAt.w == 1.0 ? 1.0 : 0.0) : vec3(0.0);
            ${cut?.uMask ? '' : 'if (kw > 0.0 && kr < 1.0) rd = mix(textureGrad(uWide, wu + 0.5, gdx / uWideAt.z, gdy / uWideAt.z).rgb, rd, kr);'}
            float hard = min(1.0, rd.r + rd.g), field = smoothstep(0.12, 0.28, rd.b) * (1.0 - smoothstep(0.0, 0.25, hard)) * rk;
            if (field > 0.0) {          // a pitch: mown grass, trodden bare in front of the goals, white lines
              float n1 = gNoise(gp * 0.23), n2 = gNoise(gp * 2.3 + 9.0), n3 = 0.5;
              if (gd < 30.0) n3 = mix(0.5, gNoise(gp * vec2(23.0, 31.0)) * 0.6 + gNoise(gp * 71.0) * 0.4, 1.0 - smoothstep(8.0, 30.0, gd));
              float have = max(0.0, (diffuseColor.g - max(diffuseColor.r, diffuseColor.b)) / (dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15)) + 0.02));
              vec3 turf = vec3(0.105, 0.190, 0.045) * (0.86 + 0.16 * n1 + 0.12 * n2) * (0.72 + 0.56 * n3) * mix(0.80, 1.20, smoothstep(0.38, 0.52, rd.b));
              turf = mix(turf, vec3(0.215, 0.160, 0.095) * (0.7 + 0.3 * n2 + 0.3 * n3), (1.0 - smoothstep(0.31, 0.40, rd.b + (n2 - 0.5) * 0.07)) * smoothstep(0.24, 0.30, rd.b));
              diffuseColor.rgb = mix(diffuseColor.rgb, turf, field * mix(0.96, 0.72, smoothstep(0.15, 0.5, have)));
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.66, 0.69, 0.64), field * clamp((rd.b - 0.53) / 0.45, 0.0, 1.0) * (0.72 + 0.2 * n2) * (0.8 + 0.4 * (n3 - 0.5)));
              gSand *= 1.0 - field; gWet *= 1.0 - field; gMown = field;          // no tussocks on it
            }
            if (hard > 0.002) {
              float tone = 0.17;          // how light or dark it is hereabouts, parked cars averaged away
              #ifdef USE_MAP
                tone = dot(textureGrad(map, vMapUv, mdx, mdy).rgb, vec3(0.3, 0.55, 0.15));
              #endif
              float worn = gNoise(gp * 0.31) * 0.6 + gNoise(gp * 1.7) * 0.4, age = mix(1.0, clamp(tone / 0.17, 0.55, 1.6), 0.45);
              vec3 top = roadTop(rd, hard, age, worn, gp, gd);
              if (gd < 90.0) {          // where tarmac meets a pavement: a dirty gutter, then the pale kerbstone
                vec2 wide = vec2(0.55 / uRoadAt.z, 0.0); vec3 round = textureGrad(uRoad, ru + 0.5, wide, wide.yx).rgb;
                float show = 1.0 - smoothstep(35.0, 90.0, gd), tarmac = smoothstep(0.55, 0.9, rd.r) * (1.0 - smoothstep(0.1, 0.4, rd.g)), paved = smoothstep(0.55, 0.9, rd.g) * (1.0 - smoothstep(0.1, 0.4, rd.r));
                top *= 1.0 - 0.42 * show * tarmac * smoothstep(0.05, 0.4, round.g);
                top = mix(top, vec3(0.40, 0.39, 0.37) * age * (0.85 + 0.3 * worn), 0.75 * show * paved * smoothstep(0.22, 0.42, round.r));
              }
              diffuseColor.rgb = mix(diffuseColor.rgb, top, hard * rk);
              gSand *= 1.0 - hard * rk; gWet *= 1.0 - hard * rk;
              gPave = mix(gPave, gYard * smoothstep(0.6, 0.95, rd.g - rd.r) * (1.0 - smoothstep(0.05, 0.3, rd.b)), smoothstep(0.1, 0.5, hard) * rk);          // pavements too, tarmac not
            }
          }
          if (steep > 0.0) {
            float lum = dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15)), green = smoothstep(0.02, 0.12, (diffuseColor.g - max(diffuseColor.r, diffuseColor.b)) / (lum + 0.02));
            vec3 rock = mix(vec3(0.120, 0.098, 0.072), vec3(0.400, 0.345, 0.262), smoothstep(0.22, 0.72, bed)) * clamp(0.55 + lum * 2.6, 0.75, 1.35);
            float hold = green * smoothstep(0.42, 0.62, crag) * smoothstep(0.35, 0.6, gn.y);          // grass and ivy hold on here and there
            diffuseColor.rgb = mix(diffuseColor.rgb, rock, steep * (1.0 - 0.8 * hold));
          }
          #ifdef USE_MAP
          if (gPave > 0.02 && gd < 45.0) {          // slabs of 60 x 60 cm along the nearest wall, no two quite the same shade
            float turn = texelFetch(uYard, ivec2(((gp - uShutAt.xy) / uShutAt.z + 0.5) * float(textureSize(uYard, 0).x)), 0).g * 255.0 / 60.0 * 1.5707963;
            mat2 lay = mat2(cos(turn), -sin(turn), sin(turn), cos(turn));
            vec2 st = lay * gp / 0.6, sx = lay * gdx / 0.6, sy = lay * gdy / 0.6;
            st.x += 0.5 * mod(floor(st.y), 2.0);
            vec2 px2 = max(vec2(0.012), (abs(sx) + abs(sy)) * 0.75), e = abs(fract(st) - 0.5);
            vec2 gap = smoothstep(0.5 - px2 * 1.6, vec2(0.5) - px2 * 0.4, e) * min(vec2(1.0), 0.03 / px2);
            float show = gPave * (1.0 - smoothstep(18.0, 45.0, gd)) * (1.0 - smoothstep(0.3, 0.9, max(px2.x, px2.y)));
            diffuseColor.rgb *= 1.0 + show * ((gHash(floor(st)) - 0.5) * 0.17 - 0.42 * max(gap.x, gap.y));
          }
          #endif
          // green is grass; of the rest, grey is tarmac or concrete and brown is earth
          float hi = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b)), lo = min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b));
          float grassy = smoothstep(-0.02, 0.06, diffuseColor.g - max(diffuseColor.r, diffuseColor.b) * 0.92);
          float bare = smoothstep(0.16, 0.42, (hi - lo) / (hi + 0.01)) * (1.0 - grassy);
          vec3 kind = vec3(grassy, (1.0 - grassy) * (1.0 - bare), bare) * (1.0 - gSand);
          float a1 = 0.5, a2 = 0.5, a3 = 0.5; vec3 mid = vec3(0.5);
          mat2 t2 = mat2(0.8, -0.6, 0.6, 0.8) * 0.127, t3 = mat2(0.28, 0.96, -0.96, 0.28) * 0.031;
          if (gd < 60.0) a1 = dot(textureGrad(uGrain, gp * 0.42, gdx * 0.42, gdy * 0.42).rgb, kind);
          float nigh = 1.0 - smoothstep(2.0, 8.0, gd);          // right under your nose its dots would fill several on screen: a finer one takes over
          mat2 t0 = mat2(0.6, 0.8, -0.8, 0.6) * 2.1; vec3 tiny = vec3(0.5);
          if (nigh > 0.0) { tiny = textureGrad(uGrain, t0 * gp, t0 * gdx, t0 * gdy).rgb; a1 = mix(a1, 0.5 + (a1 - 0.5) * 0.35 + (dot(tiny, kind) - 0.5) * 0.8, nigh); }
          if (gd < 150.0) { mid = textureGrad(uGrain, t2 * gp, t2 * gdx, t2 * gdy).agb; a2 = dot(mid, kind); }          // alpha: grass without blades
          if (gd < 320.0) a3 = dot(textureGrad(uGrain, t3 * gp, t3 * gdx, t3 * gdy).agb, kind);       // no repeats to be seen from higher up
          float far = (1.0 - smoothstep(90.0, 260.0, gd)) * (1.0 - 0.94 * gMown), tuft = 0.0, lush = (diffuseColor.g - max(diffuseColor.r, diffuseColor.b) * 0.98) / (hi + 0.01), turf = smoothstep(0.03, 0.12, lush);          // green itself, not tarmac that's a shade off grey
          if (lush > -0.04 && far > 0.0) {          // a little past where it shows, so that its shape has no edge there          // tussocks and longer patches: what goes by under you from ten metres up
            float p1 = gNoise(gp * 0.085), p2 = gNoise(gp * 0.27 + 7.3), t1 = gNoise(gp * 0.8 + 3.1), t2 = gNoise(gp * 1.9 + 11.7);
            float rough = smoothstep(0.35, 0.75, p1 * 0.6 + p2 * 0.4);          // some of it long, some of it short
            gWide.x = smoothstep(0.42, 0.9, t1 * 0.62 + t2 * 0.38) * (0.35 + 0.65 * rough);
            tuft = gWide.x * turf * uDetail;
            float show = far * turf * uDetail;
            diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.90, 0.97, 0.90), vec3(1.16, 1.03, 0.98), p2 * 0.6 + p1 * 0.4), show);
            diffuseColor.rgb *= 1.0 + show * (0.30 * tuft - 0.16 * (1.0 - smoothstep(0.2, 0.5, t1)) * (0.4 + 0.6 * rough));
          }
          if (gSand > 0.01 && gd < 120.0) {          // sand: the wind's ripples where it's dry, the tide's broader ones where it's damp, dents, a line of weed, shells
            float px = length(gdx) + length(gdy), bend = 5.0 * gNoise(gp * 0.21) + 2.2 * gNoise(gp * 0.9 + 3.0), patchy = smoothstep(0.35, 0.65, gNoise(gp * 0.13 + 9.0));
            float wind = sin(dot(gp, vec2(38.0, 26.0)) + bend * 3.0) * (1.0 - smoothstep(0.02, 0.06, px)) * (1.0 - damp), tidal = sin(dot(gp, vec2(9.0, 13.0)) + bend * 2.2) * (1.0 - smoothstep(0.06, 0.18, px)) * damp * (1.0 - gWet);
            float dents = (gNoise(gp * 1.6) * 0.6 + gNoise(gp * 4.1 + 7.0) * 0.4) * (1.0 - smoothstep(0.1, 0.35, px));
            gWide.z = (wind * 0.0045 + tidal * 0.010) * patchy + dents * 0.045 * (1.0 - 0.7 * damp);
            gWideK.z = gSand * uDetail * (1.0 - smoothstep(30.0, 80.0, gd));
            float grit = gNoise(gp * 47.0) * (1.0 - smoothstep(0.008, 0.03, px)) + 0.5 * smoothstep(0.008, 0.03, px);
            float line = 1.0 - smoothstep(0.0, 0.16, abs(up - 1.75 - (sn1 - 0.5) * 0.9 - (sn2 - 0.5) * 0.25)), weed = line * smoothstep(0.50, 0.72, gNoise(gp * 5.3) * 0.6 + gNoise(gp * 17.0) * 0.4);
            vec2 sh = floor(gp * 13.0); float shell = step(0.992, gHash(sh)) * (1.0 - smoothstep(0.14, 0.30, length(fract(gp * 13.0) - 0.3 - 0.4 * vec2(gHash(sh + 3.0), gHash(sh + 9.0))))) * (1.0 - smoothstep(0.015, 0.045, px));
            float show = gSand * uDetail * (1.0 - smoothstep(60.0, 120.0, gd));
            diffuseColor.rgb *= 1.0 + show * ((grit - 0.5) * 0.22 + (dents - 0.5) * 0.16 * (1.0 - smoothstep(0.1, 0.35, px)) + (wind * 0.05 + tidal * 0.07) * patchy);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.060, 0.050, 0.030), show * weed * 0.75);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.58, 0.52), show * shell * 0.7);
          }
          float n = (a1 - 0.5) * (1.0 - smoothstep(20.0, 60.0, gd)) + (a2 - 0.5) * (0.8 + 0.25 * grassy * smoothstep(6.0, 22.0, gd)) * (1.0 - smoothstep(60.0, 150.0, gd)) + (a3 - 0.5) * (0.45 + 0.1 * grassy) * (1.0 - smoothstep(150.0, 320.0, gd));
          n *= 1.0 - 0.55 * gMown;
          diffuseColor.rgb *= max(0.2, 1.0 + n * uDetail * dot(kind, vec3(1.25, 0.55, 0.95)));
          // Bumps: shapes, and apart from them how strong each is. Slopes are only taken of the shapes: strengths come from the colours of the
          // picture, which go in steps, and the slope of a step is a black speck. The grain is softened to a few dots on screen for the same reason
          if (gd < 26.0) gFine = textureGrad(uGrain, gp * 0.42, gdx * 1.5, gdy * 1.5).rgb * (1.0 - 0.8 * nigh) + 0.6 * mid + textureGrad(uGrain, t0 * gp, t0 * gdx * 3.0, t0 * gdy * 3.0).rgb * nigh * 0.22;
          gFineK = kind * vec3(0.05, 0.008, 0.035) * uDetail * (1.0 - smoothstep(6.0, 26.0, gd)) * smoothstep(0.2, 0.9, length(gdx) * 215.0);      // not where one dot of the picture fills many on screen
          gWideK.x = turf * uDetail * 0.16 * (1.0 - 0.9 * gMown) * (1.0 - steep) * (1.0 - smoothstep(45.0, 130.0, gd));
          gWide.y = bed; gWideK.y = steep * 0.55 * (1.0 - smoothstep(40.0, 140.0, gd));
        }`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        if (uShutAt.w > 0.0) {          // light from the sky only: the sun casts its own shadows
          vec2 su = (vGPos.xz - uShutAt.xy) / uShutAt.z;
          reflectedLight.indirectDiffuse *= 1.0 - uShutAt.w * (1.0 - smoothstep(0.36, 0.48, length(su))) * textureGrad(uShut, su + 0.5, gdx / uShutAt.z, gdy / uShutAt.z).r;
        }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.22, gWet);')
      .replace('#include <opaque_fragment>', `if (gWet > 0.001) {          // where a wave has just been, the sand holds the sky
          float vy = clamp(normalize(cameraPosition - vGPos).y, 0.0, 1.0);
          outgoingLight = mix(outgoingLight, pow(mix(uGlassLow, uGlassHigh, pow(vy, 0.55)), vec3(2.2)) * 1.6, gWet * (0.03 + 0.72 * pow(1.0 - vy, 4.0)));
        }
        #include <opaque_fragment>`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        {          // light and shade on it
          vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition), r1 = cross(sy, normal), r2 = cross(normal, sx);
          float det = dot(sx, r1), bx = dot(dFdx(gFine), gFineK) + dot(dFdx(gWide), gWideK), by = dot(dFdy(gFine), gFineK) + dot(dFdy(gWide), gWideK);
          vec3 bent = abs(det) * normal - sign(det) * (bx * r1 + by * r2);
          float bl = dot(bent, bent);
          if (bl > 1e-20) normal = bent * inversesqrt(bl);
        }`);
  };
}
