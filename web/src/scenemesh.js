// Three.js mesh & material builder for scene3d files:
// - Merged buildings (one roof mesh + one wall mesh, plus shared-geometry transparent ghosts for fading)
// - Procedural antialiased windows shader (onBeforeCompile) + metal roof ribs + ruin weathering
// - Satellite texture mapping on roofs (shared texture, no copy) + roof-tinted walls
// - Instanced lattice pylons, wood power poles, fat LineSegments2 wires with hazard glow & dashed est
// - Ground-following stone walls, post+rail fences, lumpy flat-shaded hedges, and instanced poles
import { lowWalls } from './lowwalls.js';
import * as THREE from 'three';
import { uSat, uSatNear, uLift, uCast, uCastAt, uCastFar, SAT_ROOF } from './satmix.js';
import { ROAD_TOP, uGlassLow, uGlassHigh, uDeck, uDeckAt, uDeckWide, uDeckWideAt, uGrain, uNear, uNearAt, uRoad, uRoadAt, uWide, uWideAt } from './terraindetail.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import {
  buildRoofArrays,
  buildWallArrays,
  buildBarrierArrays,
  buildBridgeArrays,
  buildCableSegments, powerArms, PYLON_LEVELS,
  buildBuildingCollider,
  rayHitsBuildings,
  srgbToLinear,
} from './scene3d.js';
import { signPicture } from './shopfronts.js';
import { occluderFadeStep } from './linemotion.js';

// Warning amber from Spotter design tokens (--partly dark: #f0a830)
export const HAZARD_HEX = 0xf0a830;
const NATURAL_WIRE_HEX = 0x2c3238;
const NATURAL_PYLON_HEX = 0x7b858e;
const NATURAL_WOOD_HEX = 0x5c4432;
const MAX_BLD_FADES = 8;
const PLAIN_DECK_M = 10;
export const BRIDGE_LOOK = {
  deck: { color: 0x66666a, roughness: 0.92, metalness: 0 },
  plain: { color: 0x66666a, roughness: 0.92, metalness: 0 },
  side: { color: 0xaaa499, roughness: 0.88, metalness: 0.02 },
  stone: { color: 0x8f8069, roughness: 0.95, metalness: 0 },
  pier: { color: 0x9b958a, roughness: 0.92, metalness: 0 },
  steel: { color: 0x6f8580, roughness: 0.6, metalness: 0.25 },
  canopy: { color: 0xa9afb5, roughness: 0.55, metalness: 0.15, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 },          // its rim hangs in the plane of the wall behind it: the rim wins
  jetty: { color: 0x75695a, roughness: 0.95, metalness: 0 },
  hull: { color: 0xe4e6e4, roughness: 0.35, metalness: 0 },
  cabin: { color: 0x39444d, roughness: 0.25, metalness: 0.1 },
  seats: { color: 0x59606a, roughness: 0.9, metalness: 0 },
  // landmarks (spotfinder/landmarks.py)
  green: { color: 0x4a7f62, roughness: 0.55, metalness: 0.1 },
  blue: { color: 0x2f6496, roughness: 0.5, metalness: 0.1 },
  white: { color: 0xe9e9e4, roughness: 0.5, metalness: 0 },
  red: { color: 0xa62a20, roughness: 0.5, metalness: 0 },
  rust: { color: 0x7d4a30, roughness: 0.9, metalness: 0.1 },
  ashlar: { color: 0x6b6457, roughness: 0.95, metalness: 0 },
  timber: { color: 0x6b6156, roughness: 0.95, metalness: 0 },
  quay: { color: 0xa19b90, roughness: 0.92, metalness: 0 },
  platform: { color: 0x8b8984, roughness: 0.93, metalness: 0 },          // railway stations (spotfinder/stations.py)
  cover: { color: 0xb4b8ba, roughness: 0.6, metalness: 0.1 },            // roofs you can go under (spotfinder/openroofs.py)
  edge: { color: 0xdedcd2, roughness: 0.8, metalness: 0 },
  granite: { color: 0xa39d90, roughness: 0.9, metalness: 0 },
  shell: { color: 0xc2ced6, roughness: 0.25, metalness: 0.35 },
  // round things (tanks.js)
  // closed shapes with their faces outwards: seen from far off the inside of a thin shell would show through
  tank: { color: 0xdad9d1, roughness: 0.55, metalness: 0.05, side: THREE.FrontSide },
  tin: { color: 0xa9adae, roughness: 0.45, metalness: 0.3, side: THREE.FrontSide },
  vat: { color: 0x4f6a55, roughness: 0.55, metalness: 0.05, side: THREE.FrontSide },
  concrete: { color: 0xa59f93, roughness: 0.94, metalness: 0, side: THREE.FrontSide },
  gantry: { color: 0x8c9192, roughness: 0.6, metalness: 0.2 },
};

const POLE_STYLE = {
  lamp: { r: 0.11, hex: 0x4b525a },
  floodlight: { r: 0.14, hex: 0x505860 },
  mast: { r: 0.17, hex: 0x9aa4ad },
  chimney: { r: 0.55, hex: 0x8b5c4a },
};

// ---------- shader helpers

const FADE_PARS = `
uniform float uFadeIds[${MAX_BLD_FADES}];
uniform float uFadeAlphas[${MAX_BLD_FADES}];
uniform float uHasFades;
varying float vBldId;
float spotBldFade(float id) {
  if (uHasFades < 0.5) return 1.0;
  for (int i = 0; i < ${MAX_BLD_FADES}; i++) {
    if (abs(id - uFadeIds[i]) < 0.25) return uFadeAlphas[i];
  }
  return 1.0;
}
`;

/** 1 in the simulator: slates, ribs and felt on roofs near you, where the satellite picture is a blur (0: the picture as it is) */
export const uRoofNear = { value: 0 };
/** The sky's colours low down and overhead, as the sky shader has them: what windows mirror */
export { uGlassLow, uGlassHigh };
/** 0 by day, 1 at night: lights in the windows (simulator only) */
export const uNight = { value: 0 };
// the names over the shops: one picture for every wall there is, made when the first is drawn, never thrown away
const uSigns = { value: null };
function signs() {
  if (!uSigns.value) {
    const c = signPicture(), t = c ? new THREE.CanvasTexture(c) : new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat);
    t.format = THREE.RedFormat; t.generateMipmaps = !!c; t.minFilter = c ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 4; t.needsUpdate = true; uSigns.value = t;
  }
  return uSigns;
}
const NOISE = /* glsl */`
float rfHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float rfNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(rfHash(i), rfHash(i + vec2(1.0, 0.0)), f.x), mix(rfHash(i + vec2(0.0, 1.0)), rfHash(i + 1.0), f.x), f.y); }
`;
const ROCK = /* glsl */`
// beds of stone seen from the side, as on steep ground (terraindetail.js)
vec3 rockFace(vec3 p, vec3 n, float lum) {
  vec2 side = abs(n.xz) / max(0.001, abs(n.x) + abs(n.z));
  float crag = side.y * rfNoise(p.xy * vec2(0.5, 0.9) + 90.0) + side.x * rfNoise(p.zy * vec2(0.5, 0.9) + 95.0);
  float bed = rfNoise(vec2(dot(p.xz, vec2(0.11, 0.09)) + 50.0, p.y * 2.6 + crag * 1.6 + 50.0)) * 0.6 + (side.y * rfNoise(p.xy * vec2(2.1, 4.3) + 70.0) + side.x * rfNoise(p.zy * vec2(2.1, 4.3) + 70.0)) * 0.4;
  return mix(vec3(0.120, 0.098, 0.072), vec3(0.400, 0.345, 0.262), smoothstep(0.22, 0.72, bed)) * clamp(0.55 + lum * 2.6, 0.75, 1.35);
}
`;
const ROOF_NEAR = NOISE + ROCK + /* glsl */`
// photo: the picture here, near and wide: averaged over about a metre and about five
vec3 roofNear(vec3 photo, vec3 near, vec3 wide, vec3 far, vec3 p, vec3 n, float kind, float d, vec2 wx, vec2 wy) {
  float k = 1.0 - smoothstep(50.0, 130.0, d);
  if (k <= 0.0) return photo;
  if (n.y < 0.0) n = -n;
  if (kind > 2.5) return photo * mix(1.0, 0.82 + 0.36 * (0.6 * rfNoise(p.xz * 1.3) + 0.4 * rfNoise(p.xz * 5.1)), k);
  float lum = dot(near, vec3(0.3, 0.55, 0.15)), broad = dot(wide, vec3(0.3, 0.55, 0.15)), slope = length(n.xz);
  // the picture leans: a tree or a lawn next door ends up on the roof. No roof is green
  vec3 hue = wide / max(0.02, broad); float lh = dot(far, vec3(0.3, 0.55, 0.15)); hue = mix(far / max(0.02, lh), hue, 0.35);          // rusty smears: the chimney's or the wall's, not the slates'
  hue = mix(hue, vec3(1.04, 1.0, 0.95), smoothstep(-0.02, 0.10, hue.g - max(hue.r, hue.b)));
  vec3 base = hue * clamp(mix(broad, lum, 0.55), 0.045, 0.55);
  float shade = 0.9 + 0.2 * rfNoise(p.xz * 0.7 + p.y);
  if (kind > 1.5) shade *= 0.75 + 0.5 * rfNoise(p.xz * 2.3 + p.y * 1.7);                          // a ruin: rubble and stain
  else if (slope < (kind > 0.5 ? 0.03 : fract(kind) > 0.1996 ? 0.8 : 0.12)) {          // flat: sheets of felt laid along the building, or chippings; rain stands on it and leaves its rings
    float lie = mod(floor(fract(kind) * 1250.0 + 0.5), 250.0) / 250.0, turn = lie * 3.14159265, fw = max(length(wx), length(wy));
    vec2 along = vec2(cos(turn), sin(turn)), q = vec2(dot(p.xz, along), dot(p.xz, vec2(-along.y, along.x)));
    float seen = 1.0 - smoothstep(0.02, 0.09, fw), fairly = 1.0 - smoothstep(0.25, 0.8, fw), stone = step(0.68, rfHash(vec2(floor(lie * 997.0), 3.0)));
    float row = floor(q.y), at = q.x / 8.0 + rfHash(vec2(row, 5.0)), sheet = rfHash(vec2(floor(at), row));
    float side = min(fract(q.y), 1.0 - fract(q.y)), end = min(fract(at), 1.0 - fract(at)) * 8.0, lap = min(side, end);
    float felt = mix(1.0, 0.92 + 0.16 * sheet, fairly) * (1.0 - (0.08 + 0.26 * smoothstep(0.35, 0.7, rfNoise(q * vec2(0.7, 1.0) + 40.0))) * (1.0 - smoothstep(0.012, 0.03 + fw, lap)) * seen) * (1.0 + 0.10 * smoothstep(0.03, 0.05, lap) * (1.0 - smoothstep(0.05, 0.11, lap)) * seen);
    felt *= sheet > 0.955 ? 0.74 : 1.0;                    // mended
    float grit = mix(1.0, 0.84 + 0.32 * rfNoise(p.xz * 23.0), 1.0 - smoothstep(0.012, 0.04, fw)), chips = mix(1.0, 0.62 + 0.76 * rfNoise(p.xz * 17.0), seen) * (0.94 + 0.12 * rfNoise(p.xz * 1.1));
    float wet = rfNoise(p.xz * 0.16 + lie * 50.0) * 0.72 + rfNoise(p.xz * 0.61) * 0.28, pool = smoothstep(0.60, 0.64, wet), ring = pool * (1.0 - smoothstep(0.64, 0.675, wet));
    shade *= mix(felt * grit, chips, stone) * (1.0 - 0.20 * pool * (1.0 - 0.6 * stone)) * (1.0 + 0.16 * ring * (1.0 - stone));
    float moss = smoothstep(0.56, 0.78, rfNoise(p.xz * 0.37 + 11.0) * 0.6 + rfNoise(p.xz * 3.3) * 0.4) * (0.35 + 0.65 * (1.0 - smoothstep(0.0, 0.2, lap)));
    base = mix(base, vec3(0.62, 0.74, 0.40) * dot(base, vec3(0.3, 0.55, 0.15)), 0.5 * moss);
  }
  else {
    vec2 down = n.xz / slope, side = vec2(-down.y, down.x);
    float u = dot(p.xz, side), v = dot(p.xz, down) / max(0.2, n.y), fu = abs(dot(wx, side)) + abs(dot(wy, side)), fv = (abs(dot(wx, down)) + abs(dot(wy, down))) / max(0.2, n.y);
    if (kind > 0.5) {          // ribbed metal, ribs down the slope
      float rib = abs(fract(u / 0.33) - 0.5) * 2.0;
      shade *= mix(1.0, 0.84 + 0.26 * smoothstep(0.25, 0.75, rib), 1.0 - smoothstep(0.08, 0.2, fu));
    } else {                   // slates or tiles: rows down the slope, every other one half a tile along
      float row = floor(v / 0.24), a = u / 0.3 + 0.5 * mod(row, 2.0), col = floor(a), fine = 1.0 - smoothstep(0.05, 0.16, max(fu, fv));
      float lip = smoothstep(0.0, 0.12 + fv * 4.0, fract(v / 0.24)), gap = smoothstep(0.0, 0.05 + fu * 3.0, min(fract(a), 1.0 - fract(a)));
      shade *= mix(1.0, (0.92 + 0.16 * rfHash(vec2(col, row))) * (0.62 + 0.38 * lip) * (0.8 + 0.2 * gap), fine);
      shade *= mix(1.0, 0.95 + 0.1 * rfHash(vec2(row, 7.0)), 1.0 - smoothstep(0.12, 0.3, fv));
    }
  }
  return mix(photo, base * shade, k);
}
`;

// Bridges close to: worn tarmac on top, plates and rivets on steel, courses of stone. Same uniform as the roofs.
const BRIDGE_NEAR = /* glsl */`
// nl: how long n was before (seats in a curved corner: a half, see rake() in scene3d.js); m: square to the face itself (n may be rounded off), any length
vec3 bridgeNear(vec3 c, vec3 p, vec3 n, float nl, vec3 m, float d, float fw, bool mapped) {
#if BRIDGE_KIND == 3
  if (abs(n.y) < 0.2) {                     // the open end of a stand: sheets in a white steel frame, as its back is
    vec2 a = normalize(vec2(n.z, -n.x)); float u = dot(p.xz, a), t = 1.0 - smoothstep(0.3, 1.2, fw), g = max(fw, 0.01);
    vec2 s = vec2(u / 2.4, p.y / 3.0); float rib = min(abs(fract(s.x + 0.5) - 0.5) * 2.4, abs(fract(s.y + 0.5) - 0.5) * 3.0);
    float post = min(abs(fract(u / 7.2 + 0.5) - 0.5) * 7.2, abs(fract(p.y / 9.0 + 0.5) - 0.5) * 9.0);
    vec3 o = mix(vec3(0.17, 0.225, 0.265), vec3(0.25, 0.31, 0.35), mix(0.5, rfHash(floor(s) + 7.0), t));
    o = mix(o, vec3(0.42, 0.46, 0.49), clamp((0.05 - rib) / g + 0.5, 0.0, 1.0) * 0.7 * t);
    o = mix(o, vec3(0.74, 0.76, 0.78), clamp((0.22 - post) / g + 0.5, 0.0, 1.0));
    return o;
  }
#endif
#if BRIDGE_KIND == 2
  { float big = rfNoise(p.xz * 0.23 + p.y * 0.4); vec3 o;                                         // rows of seats on concrete steps, 45 cm up each
    float r = fract(p.y / 0.45), show = 1.0 - smoothstep(0.06, 0.26, fw), seat = smoothstep(0.3, 0.38, r) * (1.0 - smoothstep(0.86, 0.94, r));
    vec3 bare = vec3(0.34, 0.335, 0.32), stand = mix(bare, c * 0.72, seat); vec2 a = n.xz / max(0.001, length(n.xz)); float u = dot(p.xz, vec2(a.y, -a.x)), g = max(fw, 0.01);
    // stairs up between the blocks of seats, now and then a doorway in the rake with a wall round it
    float block = 11.0, off = abs(fract(u / block) - 0.5) * block, stair = clamp((0.6 - off) / g + 0.5, 0.0, 1.0) * (1.0 - smoothstep(1.2, 5.0, fw)) * step(0.75, nl);
    float away = abs(fract(u / block + 0.5) - 0.5) * block, lift = mod(p.y, 15.3) - 7.2, door = clamp((1.3 - away) / g + 0.5, 0.0, 1.0) * clamp((1.15 - abs(lift)) / g + 0.5, 0.0, 1.0), rim = clamp((1.75 - away) / g + 0.5, 0.0, 1.0) * clamp((1.6 - abs(lift)) / g + 0.5, 0.0, 1.0);
    vec3 step_ = bare * (0.86 + 0.28 * step(0.5, fract(p.y / 0.225)) * (1.0 - smoothstep(0.04, 0.14, fw)));
    o = mix(mix(c * 0.86 + 0.012, stand, show), step_, stair);
    float has = step(0.5, rfHash(vec2(floor(u / block + 0.5), 5.0))) * (1.0 - smoothstep(0.8, 3.0, fw)) * step(0.75, nl) * step(0.3, abs(n.y));
    o = mix(o, mix(bare * 1.15, vec3(0.02), door), rim * has) * (0.9 + 0.16 * big);
    return o;
  }
#endif
  float k = 1.0 - smoothstep(50.0, 130.0, d);
  if (k <= 0.0) return c;
  float fine = 1.0 - smoothstep(0.008, 0.05, fw), big = rfNoise(p.xz * 0.23 + p.y * 0.4), mid = rfNoise(p.xz * 1.9 + p.y * 1.3);
  vec3 o = c;
#if BRIDGE_KIND == 3
  o *= 0.93 + 0.12 * big;                   // sheet roofing: ribs along the slope's lie
  { float q = abs(fract((p.x + p.z) * 0.7) - 0.5); o *= 1.0 - 0.16 * (1.0 - smoothstep(0.03, 0.03 + fw, q)) * fine;
    float g = abs(fract((p.x - p.z) / 9.0) - 0.5) * 9.0, a = 1.0 - smoothstep(0.3, 1.2, fw);          // girders: a line on top, dark steel underneath
    o *= 1.0 + (n.y < -0.5 ? -0.5 : 0.2) * (1.0 - smoothstep(0.22, 0.22 + fw * 1.5, g)) * a;
    if (n.y > 0.5) { float s = abs(fract((p.x - p.z - 0.75) / 9.0) - 0.5) * 9.0; o *= 0.9 * (1.0 - 0.34 * (1.0 - smoothstep(0.35, 0.5 + fw * 1.5, s)) * a) + 0.1 * (1.0 - a); }          // and its shadow beside it
    if (n.y > 0.5) o *= 0.9 + 0.16 * mid * fine + 0.08 * big; if (n.y < -0.5) o *= 0.62; return mix(c, o, k); }
#endif
#if BRIDGE_KIND == 4
  {                                         // timber: planks with gaps on top, grain down the posts
    float a = fract(p.x / 0.16), row = floor(p.x / 0.16), show = 1.0 - smoothstep(0.02, 0.09, fw);
    if (abs(n.y) > 0.75) o *= mix(1.0, (0.8 + 0.36 * rfHash(vec2(row, floor(p.z / 3.1 + rfHash(vec2(row, 3.0)))))) * (0.45 + 0.55 * smoothstep(0.0, 0.1, min(a, 1.0 - a))), show);
    else o *= 0.72 + 0.4 * rfNoise(vec2((p.x + p.z) * 14.0, p.y * 0.7));
    o *= (0.86 + 0.24 * big) * (n.y < -0.5 ? 0.6 : 1.0); return mix(c, o, k);
  }
#endif
#if BRIDGE_KIND == 5
  return c * (0.95 + 0.07 * mid);
#endif
#if BRIDGE_KIND == 6
  {                                         // a shell of steel panels; where it stands upright, glass between bars
    // bars run straight in each of 16 directions: following the bend exactly would smear them
    float turn = floor(atan(m.z, m.x + 1e-9) / 0.3927 + 0.5) * 0.3927, u = dot(p.xz, vec2(-sin(turn), cos(turn))), show = 1.0 - smoothstep(0.05, 0.4, fw), up = abs(m.y) / max(1e-9, length(m));
    vec2 g = abs(fract(vec2(p.x * 0.89 + p.z * 0.45, p.x * -0.45 + p.z * 0.89) / vec2(1.3, 2.9)) - 0.5) * vec2(1.3, 2.9);
    vec2 cell = floor(vec2(p.x * 0.89 + p.z * 0.45, p.x * -0.45 + p.z * 0.89) / vec2(1.3, 2.9));
    float seam = max(1.0 - smoothstep(0.02, 0.02 + fw * 1.5, 0.65 - g.x), 1.0 - smoothstep(0.02, 0.02 + fw * 1.5, 1.45 - g.y));
    vec3 roof = c * (0.92 + 0.14 * rfHash(cell)) * (1.0 - 0.4 * seam);
    vec2 w = abs(fract(vec2(u / 1.5, p.y / 2.4)) - 0.5) * vec2(1.5, 2.4);
    float bar = max(1.0 - smoothstep(0.05, 0.05 + fw * 1.5, 0.75 - w.x), 1.0 - smoothstep(0.05, 0.05 + fw * 1.5, 1.2 - w.y));
    vec3 glass = mix(vec3(0.045, 0.07, 0.085) * (0.8 + 0.5 * rfHash(floor(vec2(u / 1.5, p.y / 2.4)))), vec3(0.34, 0.36, 0.38), bar);
    float over = smoothstep(0.2, 0.34, up);
    return mix(mix(vec3(0.10, 0.125, 0.14), c, over), mix(glass, roof, over), k * show);          // from afar it's still glass
  }
#endif
#if BRIDGE_KIND == 8
  {                                         // a quay: paving on top, big blocks with a dark, weedy foot down the wall
    float show = 1.0 - smoothstep(0.06, 0.3, fw);
    if (abs(n.y) > 0.6) {
      vec2 q = vec2(p.x * 0.8 + p.z * 0.6, p.z * 0.8 - p.x * 0.6) / vec2(0.9, 0.6); q.x += 0.5 * mod(floor(q.y), 2.0);
      vec2 f = (0.5 - abs(fract(q) - 0.5)) * vec2(0.9, 0.6); float joint = 1.0 - smoothstep(0.008, 0.008 + fw * 1.5, min(f.x, f.y));
      o = c * (0.88 + 0.2 * big) * mix(1.0, (0.92 + 0.16 * rfHash(floor(q))) * (1.0 - 0.4 * joint), show) * (0.94 + 0.12 * mid);
    } else {
      vec2 h = normalize(n.xz + vec2(1e-5, 0.0)); float u = dot(p.xz, vec2(-h.y, h.x)); vec2 b = vec2(1.3, 0.5), q = vec2(u, p.y) / b; q.x += 0.5 * mod(floor(q.y), 2.0);
      vec2 f = (0.5 - abs(fract(q) - 0.5)) * b; float joint = 1.0 - smoothstep(0.015, 0.015 + fw * 1.5, min(f.x, f.y)), drip = rfNoise(vec2(u * 1.1, p.y * 0.25));
      o = c * 0.72 * mix(1.0, (0.84 + 0.3 * rfHash(floor(q))) * (1.0 - 0.45 * joint), show) * (0.9 + 0.2 * mid) * (1.0 - 0.4 * smoothstep(0.45, 0.9, drip));
      return o;
    }
    return mix(c * (0.88 + 0.2 * big), o, k);
  }
#endif
#if BRIDGE_KIND == 10
  {                                         // sheet metal on top; underneath pale panels with strip lights between them, and a dark band round the edge
    if (n.y > 0.5) { float q = abs(fract((p.x * 0.8 + p.z * 0.6) * 1.4) - 0.5); o *= (0.86 + 0.16 * mid + 0.08 * big) * (1.0 - 0.14 * (1.0 - smoothstep(0.04, 0.04 + fw, q)) * fine); }
    else if (n.y < -0.5) { vec2 q = abs(fract(p.xz / vec2(3.0, 1.5)) - 0.5) * vec2(3.0, 1.5); float line = smoothstep(0.72, 0.72 + fw * 1.5, q.y) + smoothstep(1.47, 1.47 + fw * 1.5, q.x); o = c * 0.8 * (1.0 - 0.25 * min(1.0, line) * (1.0 - smoothstep(0.1, 0.5, fw))); }
    return mix(c, o, k);
  }
#endif
#if BRIDGE_KIND == 9
  {                                         // a railway platform: tarmac with flags along the edge would need to know where that is; so slabs, and brick down to the track
    float show = 1.0 - smoothstep(0.04, 0.2, fw);
    if (abs(n.y) > 0.6) {
      vec2 q = p.xz / 0.6, f = (0.5 - abs(fract(q) - 0.5)) * 0.6; float joint = 1.0 - smoothstep(0.005, 0.005 + fw * 1.5, min(f.x, f.y));
      o = c * (0.9 + 0.16 * big) * mix(1.0, (0.93 + 0.14 * rfHash(floor(q))) * (1.0 - 0.35 * joint), show) * (0.93 + 0.14 * mid);
    } else {
      vec2 h = normalize(n.xz + vec2(1e-5, 0.0)); vec2 b = vec2(0.225, 0.075), q = vec2(dot(p.xz, vec2(-h.y, h.x)), p.y) / b; q.x += 0.5 * mod(floor(q.y), 2.0);
      vec2 f = (0.5 - abs(fract(q) - 0.5)) * b; float joint = 1.0 - smoothstep(0.005, 0.005 + fw * 1.5, min(f.x, f.y));
      o = c * vec3(0.62, 0.52, 0.46) * mix(1.0, (0.8 + 0.4 * rfHash(floor(q))) * (1.0 - 0.3 * joint), show) * (0.85 + 0.3 * mid);
      return o;
    }
    return mix(c * (0.9 + 0.16 * big), o, k);
  }
#endif
#if BRIDGE_KIND == 11
  {                                         // a tank: steel plates in courses, seams out to the edge of its roof, dirt where the rain runs
    float turn = atan(n.z, n.x + 1e-6) / 6.28318, show = 1.0 - smoothstep(0.04, 0.22, fw), seam;
    if (abs(n.y) < 0.12) {
      float row = floor(p.y / 2.4), a = 0.5 - abs(fract(turn * 9.0 + 0.5 * mod(row, 2.0)) - 0.5), b = (0.5 - abs(fract(p.y / 2.4) - 0.5)) * 2.4;
      seam = max(1.0 - smoothstep(0.02, 0.02 + fw * 1.5, b), 1.0 - smoothstep(0.003, 0.003 + fw * 0.25, a));
      float run = rfNoise(n.xz * 13.0 + p.y * vec2(0.05, 0.03)), rust = rfNoise(n.xz * 31.0 + p.y * 0.09);
      o *= (0.96 + 0.07 * rfHash(vec2(row, floor(turn * 9.0 + 0.5 * mod(row, 2.0))))) * (1.0 - 0.17 * smoothstep(0.45, 0.9, run));
      o = mix(o, vec3(0.2, 0.1, 0.05), 0.3 * smoothstep(0.76, 0.95, rust));
    } else {
      seam = 1.0 - smoothstep(0.006, 0.006 + fw * 0.3, 0.5 - abs(fract(turn * 24.0) - 0.5));
      o *= 0.86 + 0.16 * mid + 0.06 * big;
    }
    return mix(c, o * (1.0 - 0.2 * seam * show), k);
  }
#endif
#if BRIDGE_KIND == 12
  {                                         // bare concrete, poured in rings; dark runs down it
    float ring = 1.0 - smoothstep(0.025, 0.025 + fw * 1.5, (0.5 - abs(fract(p.y / 1.8) - 0.5)) * 1.8), run = rfNoise(n.xz * 17.0 + p.y * vec2(0.021, 0.017)), thin = rfNoise(n.xz * 53.0 + p.y * 0.05);
    o = c * (0.9 + 0.1 * rfHash(vec2(floor(p.y / 1.8), 3.0))) * (1.0 - 0.16 * ring * (1.0 - smoothstep(0.05, 0.3, fw))) * (0.94 + 0.12 * mid);
    o *= 1.0 - 0.3 * smoothstep(0.4, 0.85, run) - 0.1 * smoothstep(0.5, 0.9, thin);
    return mix(c * (1.0 - 0.2 * smoothstep(0.4, 0.85, run)), o, k);
  }
#endif
#if BRIDGE_KIND == 7
  {                                         // weathering steel: brown and orange, darker where the rain runs
    vec2 h = normalize(n.xz + vec2(1e-5, 0.0)); float u = dot(p.xz, vec2(-h.y, h.x));
    float run = rfNoise(vec2(u * 3.7, p.y * 0.35)), spot = rfNoise(vec2(u, p.y) * 9.0);
    o = c * mix(vec3(0.72, 0.66, 0.62), vec3(1.22, 1.08, 0.92), 0.6 * run + 0.4 * mid) * (0.93 + 0.14 * spot * fine);
    return mix(c, o, k);
  }
#endif
  if (abs(n.y) > 0.75) {                    // tarmac, or the walkway on a girder
    float l = dot(c, vec3(0.3, 0.55, 0.15));
    if (n.y < 0.0) { if (mapped) o = vec3(0.26, 0.25, 0.23); }          // from below: concrete, not the picture of the road on top
    else if (mapped) o = mix(c, vec3(l) * vec3(0.98, 1.0, 1.03), 0.45);
    o *= (0.86 + 0.2 * big) * (0.93 + 0.14 * mid) * mix(1.0, 0.78 + 0.44 * rfNoise(p.xz * 27.0), fine);
  } else {
    vec2 h = normalize(n.xz + vec2(1e-5, 0.0)); float u = dot(p.xz, vec2(-h.y, h.x)), v = p.y;
    float drip = rfNoise(vec2(u * 2.3, v * 0.22));
#if BRIDGE_KIND == 1
    vec2 q = vec2(u / 2.4, v / 1.2), f = abs(fract(q) - 0.5) * vec2(2.4, 1.2);          // plates, and a row of rivets inside each seam
    float e = min(1.2 - f.x, 0.6 - f.y), seam = 1.0 - smoothstep(0.012, 0.012 + fw * 1.5, e);
    vec2 r = fract(vec2(u, v) / 0.12) - 0.5; float rivet = step(0.05, e) * (1.0 - step(0.13, e)) * (1.0 - smoothstep(0.2, 0.3, length(r)));
    o *= (0.92 + 0.16 * mid) * (1.0 - 0.45 * seam * (1.0 - smoothstep(0.02, 0.12, fw))) * (1.0 + 0.3 * rivet * fine);
    o = mix(o, vec3(0.16, 0.075, 0.035), smoothstep(0.62, 0.92, drip) * 0.55);          // rust runs
#else
    vec2 b = vec2(0.9, 0.38); vec2 q = vec2(u, v) / b; q.x += 0.5 * mod(floor(q.y), 2.0);
    vec2 f = (0.5 - abs(fract(q) - 0.5)) * b; float joint = 1.0 - smoothstep(0.012, 0.012 + fw * 1.5, min(f.x, f.y)), show = 1.0 - smoothstep(0.03, 0.16, fw);
    o *= mix(1.0, (0.86 + 0.28 * rfHash(floor(q))) * (1.0 - 0.35 * joint), show) * (0.94 + 0.12 * mid);
    o *= 1.0 - 0.32 * smoothstep(0.5, 0.9, drip);          // soot and damp
#endif
  }
  return mix(c, o, k);
}
`;

// Hedges and stone walls, near and far: clumps and leaves, courses of rough stone
const BARRIER = /* glsl */`
// Leaves lying over each other, about s metres long: how bright (0 = the dark between them) and which way the top one leans
vec3 hedgeFace(vec3 p) { vec3 n = cross(dFdx(p), dFdy(p)); float l = length(n); return l > 1e-12 ? n / l : vec3(0.0, 1.0, 0.0); }
float hedgeLeaves(vec2 q, float s, out vec2 lean) {
  vec2 c = floor(q / s), f = fract(q / s); float top = -1.0, o = 0.0; lean = vec2(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y)); float r = rfHash(c + g), r2 = rfHash(c + g + 41.0), a = r * 6.283;
    vec2 d = f - g - vec2(0.15 + 0.7 * r2, 0.15 + 0.7 * rfHash(c + g + 83.0)), e = vec2(cos(a), sin(a)), l = vec2(dot(d, e), dot(d, vec2(-e.y, e.x)));
    float w = 0.4 * (1.0 - l.x * l.x / 0.5), high = fract(r2 * 7.31);
    if (w > 0.0 && abs(l.y) < w && high > top) { top = high; o = 0.55 + 0.55 * high - 0.16 * (1.0 - smoothstep(0.0, 0.05, abs(l.y))); lean = e * (r2 - 0.5) + vec2(-e.y, e.x) * sign(l.y) * 0.3; }
  }
  return o;
}
vec3 barrier(vec3 c, vec3 p, vec3 n, float fw, out vec3 bump) {
  vec2 h = normalize(n.xz + vec2(1e-5, 0.0)); vec2 q = abs(n.y) > 0.8 ? p.xz : vec2(dot(p.xz, vec2(-h.y, h.x)), p.y);
  bump = vec3(0.0);
#ifdef HEDGE
  vec3 t1 = vec3(-h.y, 0.0, h.x), t2 = cross(n, t1); q = vec2(dot(p, t1), dot(p, t2));          // along the face, whatever its slope
  float clump = rfNoise(q * 1.7 + 31.0), mid = rfNoise(q * 5.0 + 7.0), a = 1.0 - smoothstep(0.08, 0.3, fw), b = 1.0 - smoothstep(0.016, 0.055, fw);
  bump = (vec3(rfNoise(q * 6.0 + 3.0), rfNoise(q * 6.0 + 40.0), rfNoise(q * 6.0 + 80.0)) - 0.5) * 1.3 * a;
  float leaf = 0.78;
  if (b > 0.0) { vec2 lean; leaf = mix(leaf, max(0.2, hedgeLeaves(q + rfNoise(q * 3.0) * 0.05, 0.075, lean)), b); bump += (t1 * lean.x + t2 * lean.y) * 0.9 * b; }
  return c * mix(vec3(0.86, 0.9, 0.8), vec3(1.16, 1.1, 0.95), clump) * mix(1.0, 0.5 + mid, 0.8 * a) * leaf * 1.15;
#else
  float warm = c.r / max(c.b, 1e-4);          // what it's made of travels in its colour: scene3d.js, BOARDS
  if (warm > 1.8 && warm < 4.0) {          // a garden fence: upright boards lapped over each other, a post every 1.83 m, a rail along the top
    if (abs(n.y) > 0.8) return c * 0.9;
    float seen = 1.0 - smoothstep(0.018, 0.05, fw), near = 1.0 - smoothstep(0.004, 0.02, fw), board = q.x / 0.125, lap = fract(board), own = rfHash(vec2(floor(board), 3.0)), bay = fract(q.x / 1.83) * 1.83;
    float post = 1.0 - smoothstep(0.045, 0.05 + fw, min(bay, 1.83 - bay)), grain = rfNoise(vec2(q.x * 60.0, q.y * 2.5));
    vec3 o = c * mix(0.93 * (0.86 + 0.28 * mix(0.5, rfNoise(vec2(q.x / 0.42, 3.0)), 1.0 - smoothstep(0.1, 0.3, fw))), (0.78 + 0.4 * own) * (1.0 - 0.6 * (1.0 - smoothstep(0.0, 0.10 + fw * 4.0, lap))), seen * (1.0 - post)) * mix(1.0, 0.8 + 0.4 * grain, near);
    bump = vec3(-h.y, 0.0, h.x) * (lap - 0.5) * 0.5 * seen * (1.0 - post);
    o = mix(o, vec3(dot(o, vec3(0.33))) * vec3(1.06, 1.0, 0.92), 0.25 + 0.45 * rfNoise(vec2(q.x * 0.45, 9.0)));          // greyed by the weather
    return mix(o, vec3(dot(c, vec3(0.33))) * vec3(1.25, 1.22, 1.15), post * 0.75 * (1.0 - smoothstep(0.05, 0.3, fw)));
  }
  if (warm > 4.0) {          // a low brick wall, with a course on edge along the top
    float seen = 1.0 - smoothstep(0.012, 0.04, fw); vec2 b = abs(n.y) > 0.8 ? vec2((q.x + q.y) / 0.075, 0.5) : vec2(q.x / 0.225, q.y / 0.075); b.x += 0.5 * mod(floor(b.y), 2.0);
    vec2 e = min(fract(b), 1.0 - fract(b)) * vec2(0.225, 0.075); float own = rfHash(floor(b));
    vec3 o = c * mix(1.0, 0.72 + 0.55 * own, seen);
    o = mix(o, vec3(0.36, 0.33, 0.29), abs(n.y) > 0.8 ? 0.0 : mix(0.18, 1.0 - smoothstep(0.003, 0.007 + fw, min(e.x, e.y)), seen));
    o *= 1.0 + 0.26 * (1.0 - seen) * (1.0 - smoothstep(0.05, 0.14, fw)) * (rfNoise(q / vec2(0.6, 0.15)) - 0.5);
    return o * (0.88 + 0.2 * rfNoise(q * 0.9));
  }
  float show = 1.0 - smoothstep(0.03, 0.16, fw), fine = 1.0 - smoothstep(0.008, 0.05, fw), row, along;
  vec2 f;
  if (abs(n.y) > 0.8) { row = 3.0; along = (q.x + q.y) / 0.3; f = vec2(min(fract(along), 1.0 - fract(along)) * 0.3, 0.1); }          // coping stones
  else { float v = q.y / 0.17 + 0.35 * rfNoise(q * vec2(0.8, 0.5)); row = floor(v); float w = 0.26 + 0.22 * rfHash(vec2(row, 5.0)); along = q.x / w + rfHash(vec2(row, 1.0)) * 7.0; f = vec2(min(fract(along), 1.0 - fract(along)) * w, min(fract(v), 1.0 - fract(v)) * 0.17); }
  float own = rfHash(vec2(floor(along), row)), gap = smoothstep(0.006, 0.026 + fw, min(f.x, f.y));
  bump = (vec3(rfHash(vec2(floor(along), row + 20.0)), 0.5, rfHash(vec2(floor(along), row + 50.0))) - 0.5) * 0.4 * show;
  vec3 o = c * mix(vec3(0.95, 1.0, 1.05), vec3(1.07, 1.0, 0.88), rfHash(vec2(row, floor(along) + 3.0))) * mix(1.0, (0.72 + 0.5 * own) * (0.35 + 0.65 * gap), show);
  o *= (0.86 + 0.24 * rfNoise(q * 0.9)) * mix(1.0, 0.85 + 0.3 * rfNoise(q * 38.0), fine);
  return mix(o, vec3(0.2, 0.22, 0.12), 0.35 * smoothstep(0.6, 0.85, rfNoise(q * 1.3 + 60.0)));          // moss
#endif
}
`;

/** Fence panels: pales with sky between them, or wire. Far off they thin out to the share they cover */
export function panelMaterial() {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35, side: THREE.DoubleSide, alphaToCoverage: true });
  mat.customProgramCacheKey = () => 'spotter-panel';
  const uDots = { value: 0 };          // where the picture has one sample a pixel, half there = every other pixel
  mat.onBeforeRender = (r) => { const t = r.getRenderTarget(); uDots.value = (t ? t.samples > 0 : r.getContextAttributes()?.antialias) ? 0 : 1; };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uDots = uDots;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos, vWNor;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vWNor = mat3(modelMatrix) * normal;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
        varying vec3 vWPos, vWNor; uniform float uDots;
        float wire(float q, float pitch, float w) { float f = max(fwidth(q), 1e-5), d = abs(fract(q / pitch) - 0.5) * pitch; return mix(clamp((w * 0.5 - d) / f + 0.5, 0.0, 1.0) * min(1.0, w / f + 0.35), w / pitch, smoothstep(0.35, 0.9, f / pitch)); }`)
      .replace('#include <alphatest_fragment>', `{ vec2 h = normalize(vWNor.xz + vec2(1e-5, 0.0)); float u = dot(vWPos.xz, vec2(-h.y, h.x));
          diffuseColor.a = vColor.r < 0.1 ? max(wire(u, 0.05, 0.007), wire(vWPos.y, 0.2, 0.009)) : wire(u, 0.155, 0.07);          // dark paint: welded mesh
          if (uDots > 0.5) { if (diffuseColor.a <= fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))))) discard; diffuseColor.a = 1.0; }
          else if (diffuseColor.a < 0.04) discard; }`);
  };
  return mat;
}

export function patchBarrierMaterial(mat, hedge) {
  if (hedge) mat.defines = { ...mat.defines, HEDGE: 1 };
  mat.customProgramCacheKey = () => (hedge ? 'spotter-hedge' : 'spotter-barrier');
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos, vWNor;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vWNor = mat3(modelMatrix) * normal;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vWPos, vWNor;\n${NOISE}${BARRIER}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 barrierBump; diffuseColor.rgb = barrier(diffuseColor.rgb, vWPos, ${hedge ? 'hedgeFace(vWPos)' : 'normalize(vWNor)'}, ${hedge ? 'sqrt(length(dFdx(vWPos)) * length(dFdy(vWPos)))' : 'max(length(dFdx(vWPos)), length(dFdy(vWPos)))'}, barrierBump);`)
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(normal + mat3(viewMatrix) * barrierBump);');
  };
  return mat;
}

export function patchBridgeMaterial(mat, kind) {
  const over = kind === 'deck' || kind === 'plain', painted = over || kind === 'quay';          // roads run over it
  mat.defines = { ...mat.defines, BRIDGE_KIND: { steel: 1, seats: 2, canopy: 3, jetty: 4, hull: 5, cabin: 5, tank: 11, tin: 11, vat: 11, concrete: 12, gantry: 5, green: 1, white: 5, red: 5, shell: 6, rust: 7, quay: 8, timber: 4, platform: 9, cover: 10 }[kind] || 0, ...(painted ? { PAINTED: 1 } : {}) };
  mat.customProgramCacheKey = () => 'spotter-bridge';
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uSat = uSat; sh.uniforms.uSatNear = uSatNear; sh.uniforms.uRoofNear = uRoofNear;
    if (painted) { sh.uniforms.uRoad = over ? uDeck : uRoad; sh.uniforms.uRoadAt = over ? uDeckAt : uRoadAt; sh.uniforms.uWide = over ? uDeckWide : uWide; sh.uniforms.uWideAt = over ? uDeckWideAt : uWideAt; sh.uniforms.uNear = uNear; sh.uniforms.uNearAt = uNearAt; sh.uniforms.uGrain = uGrain; }
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos, vWNor;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vWNor = mat3(modelMatrix) * normal;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
        varying vec3 vWPos, vWNor;
        uniform float uRoofNear, uSat, uSatNear;
        ${painted ? `uniform sampler2D uRoad; uniform vec4 uRoadAt; uniform sampler2D uWide; uniform vec4 uWideAt; uniform sampler2D uGrain;${ROAD_TOP}` : ''}
        ${NOISE}${BRIDGE_NEAR}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        { vec3 bx = dFdx(vWPos), by = dFdy(vWPos), bn = vWNor; float bl = length(bn);
          if (dot(bn, cross(bx, by)) < 0.0) bn = -bn;          // towards us
          #ifdef USE_MAP
            diffuseColor.rgb = mix(vec3(0.17, 0.17, 0.173), diffuseColor.rgb, uSat * mix(uSatNear, 1.0, smoothstep(14.0, 120.0, distance(vWPos, cameraPosition))));
          #endif
          if (uRoofNear > 0.5 && bl > 1e-6) {
            #ifdef USE_MAP
              bool mapped = true;
            #else
              bool mapped = false;
            #endif
            diffuseColor.rgb = bridgeNear(diffuseColor.rgb, vWPos, bn / bl, bl, cross(bx, by), distance(vWPos, cameraPosition), max(length(bx), length(by)), mapped);
            #ifdef PAINTED
              vec2 ru = (vWPos.xz - uRoadAt.xy) / uRoadAt.z;          // a road along a quay runs over its paving, as it does over the ground; the ones on bridges have a picture of their own
              vec2 wu = (vWPos.xz - uWideAt.xy) / uWideAt.z;
              float kr = uRoadAt.w * (1.0 - smoothstep(0.27, 0.42, length(ru))), kw = uWideAt.w * (1.0 - smoothstep(0.34, 0.47, length(wu)));
              float rk = max(kr, kw) * smoothstep(0.88, 0.935, bn.y / bl);
              if (rk > 0.0) {
                float rgd = distance(vWPos, cameraPosition);
                vec3 rd = kr > 0.0 ? roadHere(uRoad, uRoadAt, vWPos.xz, bx.xz, by.xz, rgd, uNearAt.w == ${over ? '2.0' : '1.0'} ? 1.0 : 0.0) : vec3(0.0);
                if (kw > 0.0 && kr < 1.0) rd = mix(textureGrad(uWide, wu + 0.5, bx.xz / uWideAt.z, by.xz / uWideAt.z).rgb, rd, kr);
                float hard = min(1.0, rd.r + rd.g), grit = (textureGrad(uGrain, vWPos.xz * 0.42, bx.xz * 0.42, by.xz * 0.42).g - 0.5) * (1.0 - smoothstep(20.0, 60.0, rgd));
                if (hard > 0.002) diffuseColor.rgb = mix(diffuseColor.rgb, roadTop(rd, hard, 1.0, rfNoise(vWPos.xz * 0.31) * 0.6 + rfNoise(vWPos.xz * 1.7) * 0.4, vWPos.xz, rgd) * (1.0 + 0.55 * grit), hard * rk);
              }
            #endif
          } }`);
  };
  return mat;
}

export function patchRoofMaterial(mat, uniforms, ghost) {
  mat.customProgramCacheKey = () => (ghost ? 'spotter-roof-ghost' : 'spotter-roof-opaque');
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uFadeIds = uniforms.uFadeIds;
    sh.uniforms.uFadeAlphas = uniforms.uFadeAlphas;
    sh.uniforms.uHasFades = uniforms.uHasFades;
    sh.uniforms.uSatMode = uniforms.uSatMode;
    sh.uniforms.uSat = uSat;
    sh.uniforms.uSatNear = uSatNear; sh.uniforms.uLift = uLift; Object.assign(sh.uniforms, { uCast, uCastAt, uCastFar });
    sh.uniforms.uRoofNear = uRoofNear;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aBldId;
        attribute float aRoofKind;
        attribute float aRibCoord;
        varying float vBldId;
        varying float vRoofKind;
        varying float vRibCoord;
        varying vec3 vWPos, vWNor;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vBldId = aBldId;
        vRoofKind = aRoofKind;
        vRibCoord = aRibCoord;
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vWNor = mat3(modelMatrix) * normal;`);

    const fadeCheck = ghost
      ? 'float spotFa = spotBldFade(vBldId); if (spotFa >= 0.995) discard; diffuseColor.a *= spotFa;'
      : 'if (spotBldFade(vBldId) < 0.995) discard;';

    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        ${FADE_PARS}
        uniform float uSatMode;
        varying float vRoofKind;
        varying float vRibCoord;
        varying vec3 vWPos, vWNor;
        uniform float uRoofNear;
        ${SAT_ROOF}
        ${ROOF_NEAR}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float spotRibPh = vRibCoord / 0.60;
        float spotRibFw = fwidth(spotRibPh);
        // every derivative before the discard: after it they may be anything
        #ifdef USE_MAP
          vec3 rwx = dFdx(vWPos), rwy = dFdy(vWPos); vec2 rmx = dFdx(vMapUv), rmy = dFdy(vMapUv);
          vec3 plain = vec3(0.0);
          float shown = uSat * mix(0.4 + 0.6 * uSatNear, 1.0, smoothstep(90.0, 320.0, distance(vWPos, cameraPosition)));
          if (shown < 0.995 || uLift > 0.0) {
            float pl = length(vWNor);
            vec3 wide = satWide(map, vMapUv, rmx, rmy, rwx, rwy, 6.0); vec2 lost = castAt(vWPos.xz); wide = satCast(wide, lost); float wl = dot(wide, vec3(0.3, 0.55, 0.15));
            diffuseColor.rgb = satLift(satCast(diffuseColor.rgb, lost), wl);
            plain = satRoof(satLift(wide, wl), vRoofKind, pl > 1e-6 && !(vRoofKind < 0.5 && vRoofKind > 0.1996) ? length(vWNor.xz) / pl : 0.0);
            diffuseColor.rgb = mix(plain, diffuseColor.rgb, shown);
            // as in roofNear: green has leaked in from the trees and lawns next door, or is the picture's own tint
            float gl = dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15));
            if (vRoofKind < 2.5) diffuseColor.rgb = mix(diffuseColor.rgb, gl * vec3(1.05, 1.0, 0.94), uLift * smoothstep(-0.02, 0.12, (diffuseColor.g - max(diffuseColor.r, diffuseColor.b)) / max(0.02, gl)));
          }
          if (uRoofNear > 0.5) {
            vec3 rn = vWNor; float rl = length(rn), far = distance(vWPos, cameraPosition);
            if (rl > 1e-6 && far < 130.0) {
              // about a metre and about five, whatever the angle and distance: the picture's own scale over the ground
              vec2 tex = vec2(textureSize(map, 0)); float per = max(length(rwx), length(rwy)), grow = max(length(rmx * tex), length(rmy * tex)) / max(1e-5, per);       // dots a metre
              vec2 one = vec2(grow, 0.0) / tex.x, two = vec2(0.0, grow) / tex.y;
              diffuseColor.rgb = roofNear(diffuseColor.rgb, mix(plain, textureGrad(map, vMapUv, one, two).rgb, shown), mix(plain, textureGrad(map, vMapUv, one * 5.0, two * 5.0).rgb, shown), mix(plain, textureGrad(map, vMapUv, one * 14.0, two * 14.0).rgb, shown), vWPos, rn / rl, vRoofKind, far, rwx.xz, rwy.xz);
            }
          }
        #endif
        ${fadeCheck}
        if (vRoofKind > 2.5) {
          vec3 kn = vWNor / max(1e-6, length(vWNor));
          diffuseColor.rgb = mix(diffuseColor.rgb, rockFace(vWPos, kn, dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15))), 1.0 - smoothstep(0.55, 0.8, abs(kn.y)));
        } else if (uSatMode < 0.5) {
          if (vRoofKind > 0.5 && vRoofKind < 1.5) {
            float ribFade = 1.0 - smoothstep(0.28, 0.78, spotRibFw);
            float rib = sin(spotRibPh * 6.2831853) * 0.09 * ribFade;
            diffuseColor.rgb *= (1.0 + rib);
          } else if (vRoofKind > 1.5) {
            float rw = sin(vWPos.x * 0.43 + vWPos.z * 0.31) * cos(vWPos.z * 0.57 - vWPos.x * 0.23);
            diffuseColor.rgb *= (0.93 + 0.14 * rw);
          }
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        if (uSatMode < 0.5 && vRoofKind > 0.5 && vRoofKind < 1.5) {
          roughnessFactor = 0.44;
        }`);
  };
}

export function patchWallMaterial(mat, uniforms, ghost) {
  mat.customProgramCacheKey = () => (ghost ? 'spotter-wall-ghost' : 'spotter-wall-opaque');
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uFadeIds = uniforms.uFadeIds;
    sh.uniforms.uFadeAlphas = uniforms.uFadeAlphas;
    sh.uniforms.uHasFades = uniforms.uHasFades;
    sh.uniforms.uSigns = signs(); sh.uniforms.uRoofNear = uRoofNear; sh.uniforms.uNight = uNight; sh.uniforms.uGlassLow = uGlassLow; sh.uniforms.uGlassHigh = uGlassHigh;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aBldId;
        attribute vec4 aWallUV;
        attribute vec4 aWallStyle;
        varying float vBldId;
        varying vec4 vWallUV;
        varying vec4 vWallStyle;
        varying vec3 vWPos, vWNor;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vBldId = aBldId;
        vWallUV = aWallUV;
        vWallStyle = aWallStyle;
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vWNor = mat3(modelMatrix) * normal;`);

    const fadeCheck = ghost
      ? 'float spotFa = spotBldFade(vBldId); if (spotFa >= 0.995) discard; diffuseColor.a *= spotFa;'
      : 'if (spotBldFade(vBldId) < 0.995) discard;';

    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        ${FADE_PARS}
        varying vec4 vWallUV;
        varying vec4 vWallStyle;
        varying vec3 vWPos, vWNor;
        uniform float uRoofNear, uNight; uniform vec3 uGlassLow, uGlassHigh; uniform sampler2D uSigns;
        ${NOISE}${ROCK}
        float spotWinHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }`)
      // a street sees less of the sky at the bottom than at the top
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\nif (uRoofNear > 0.5) reflectedLight.indirectDiffuse *= 0.6 + 0.4 * smoothstep(-0.5, 7.0, vWallUV.z);')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 wallN = vWNor;          // not from dFdx(vWPos): close up its rounding shows as dots in the glass
        ${fadeCheck}
        float spotWinGlass = 0.0, spotMirror = 1.0; vec3 spotLamp = vec3(0.0); vec2 spotPane = vec2(0.5);
        {
          float u = vWallUV.x;
          float wallW = vWallUV.y;
          float h = vWallUV.z;
          float eaveH = vWallUV.w;
          float wMode = vWallStyle.x;
          float doors = step(wMode, 0.5) * floor(vWallStyle.y * 0.1 + 0.001), spacing = max(2.2, vWallStyle.y - 10.0 * doors);          // doors: 0 every third window, 1 none, 2 one in five, 3 every other
          float seed = floor(vWallStyle.z + 0.5);

          // Compute screen-space derivatives outside branches so 2x2 quads never artefact
          float fwU = max(fwidth(u), 0.004);
          float fwH = max(fwidth(h), 0.004);
          // the way you look, along the wall and up it, for every metre into it: what stands back in an opening shifts by that
          vec3 wV = vWPos - cameraPosition, wN = wallN / max(1e-9, length(wallN)); if (dot(wN, wV) > 0.0) wN = -wN;
          vec3 wT = vec3(-wN.z, 0.0, wN.x) / max(1e-4, length(wN.xz)); if (dFdx(u) * dot(dFdx(vWPos), wT) + dFdy(u) * dot(dFdy(vWPos), wT) < 0.0) wT = -wT;
          vec2 into = clamp(vec2(dot(wV, wT), wV.y) / max(1e-3, -dot(wV, wN)), -5.0, 5.0) * 0.1 * step(0.5, uRoofNear) * (1.0 - smoothstep(0.014, 0.04, max(fwU, fwH)));

          vec2 signX = vec2(dFdx(u) / 7.4, dFdx(h) / 7.4), signY = vec2(dFdy(u) / 7.4, dFdy(h) / 7.4);
          // Subtle ground contact AO & eave shadow
          float gAo = mix(0.84, 1.0, smoothstep(-0.1, 0.65, h));
          float eaveAo = 1.0 - 0.11 * smoothstep(eaveH - 0.5, eaveH, h) * step(h, eaveH + 0.06);
          diffuseColor.rgb *= gAo * eaveAo;

          // Ruin weathered masonry mottling
          if (wMode > 2.5 && wMode < 3.5) {
            float m1 = sin(vWPos.x * 0.65 + vWPos.z * 0.51 + vWPos.y * 0.37);
            float m2 = cos(vWPos.z * 0.93 - vWPos.x * 0.42 + vWPos.y * 0.81);
            diffuseColor.rgb *= (0.90 + 0.14 * m1 * m2);
          }

          // What the wall is made of, close to: brick courses where it's brick-coloured, blocks and stains elsewhere
          float wallNear = 1.0 - smoothstep(0.012, 0.045, max(fwU, fwH));
          float reddish = smoothstep(1.2, 1.34, diffuseColor.r / max(diffuseColor.g, 0.001));          // buff brick is 1.33 at the least, stone 1.18 at the most
          if (wMode < 0.5 || (wMode > 2.5 && wMode < 4.5) || (wMode > 6.5 && wMode < 7.5)) {
            float isBrick = step(0.5, reddish); vec2 bs = mix(vec2(0.45, 0.225), vec2(0.225, 0.075), isBrick);
            // rows and uprights go out of sight each at its own distance: along a wall you still see the rows
            float rows = 1.0 - smoothstep(0.16, 0.6, fwH / bs.y), ups = rows * (1.0 - smoothstep(0.16, 0.6, fwU / bs.x));
            vec2 bq = vec2(u, h) / bs; bq.x += 0.5 * mod(floor(bq.y), 2.0);
            vec2 bf = fract(bq) * bs; float bh = spotWinHash(floor(bq) + seed);
            float flat1 = 1.0 - smoothstep(0.004, 0.004 + fwH * 1.2, min(bf.y, bs.y - bf.y)), up1 = 1.0 - smoothstep(0.004, 0.004 + fwU * 1.2, min(bf.x, bs.x - bf.x));
            vec3 laid = diffuseColor.rgb * (1.0 + (bh - 0.5) * mix(0.14, 0.6, reddish) * ups);
            // further off bricks run together: courses a little lighter or darker for a stretch, then pairs and fours of them. Soft, or it looks like big blocks
            if (ups < 1.0) {
              vec3 tall = bs.y * vec3(1.0, 2.0, 4.0), far = 1.0 - smoothstep(vec3(0.3), vec3(0.9), max(fwH / tall, fwU / (bs.x * vec3(1.3, 3.0, 6.0))));
              float grain = far.x * 0.30 * (rfNoise(vec2(u / (bs.x * 1.3) + 31.0 * mod(floor(bq.y), 7.0), floor(bq.y) + 0.5 + seed)) - 0.5) * rows
                + far.y * 0.26 * (rfNoise(vec2(u / (bs.x * 3.0) + seed * 3.1, h / tall.y)) - 0.5) + far.z * 0.17 * (rfNoise(vec2(u / (bs.x * 6.0) + seed * 1.3, h / tall.z + 40.0)) - 0.5);
              laid *= 1.0 + mix(0.5, 1.0, isBrick) * (1.0 - ups) * grain;
            }
            float joint = max(mix(0.012 / bs.y, flat1, rows), up1 * ups);          // too far to see: their share of the colour stays
            float plaster = (1.0 - reddish) * smoothstep(0.55, 0.6, diffuseColor.g / (gAo * eaveAo)); laid = mix(laid, diffuseColor.rgb, plaster); joint *= 1.0 - plaster;          // render and paint have no blocks
            diffuseColor.rgb = mix(laid, mix(diffuseColor.rgb * 0.8, vec3(0.36, 0.33, 0.29), reddish), joint * mix(0.35, 0.7, reddish));
          } else if (wMode < 1.5) {          // profiled metal sheet
            float ribs = 1.0 + 0.13 * sin(u * 25.1) * (1.0 - smoothstep(0.03, 0.12, fwU));
            diffuseColor.rgb *= ribs;
            if (wMode > 1.1) {          // a unit on an estate: brick foot, trim in the firm's colour, roller doors. Typical ones, nobody measured them
              float sort = fract(seed * 0.377), sort2 = fract(seed * 0.713), fine = 1.0 - smoothstep(0.25, 1.0, max(fwU, fwH));
              vec3 trim = sort < 0.3 ? vec3(0.035, 0.10, 0.24) : sort < 0.45 ? vec3(0.03, 0.13, 0.08) : sort < 0.58 ? vec3(0.30, 0.03, 0.025) : sort < 0.8 ? vec3(0.07, 0.08, 0.09) : vec3(0.62, 0.64, 0.65);
              if (sort2 < 0.6 && eaveH > 4.5) {
                float foot = 1.0 - smoothstep(2.1, 2.1 + fwH, h);
                vec2 bq = vec2(u / 0.225, h / 0.075); bq.x += 0.5 * mod(floor(bq.y), 2.0); vec2 bf = fract(bq);
                float joint = max(step(bf.x, 0.045), step(bf.y, 0.13)), bh = spotWinHash(floor(bq) + seed);
                vec3 brick = sort2 < 0.35 ? vec3(0.27, 0.105, 0.065) : vec3(0.36, 0.25, 0.15);
                brick *= mix(1.0, mix(0.75 + 0.5 * bh, 1.25, joint * 0.8), wallNear);
                diffuseColor.rgb = mix(diffuseColor.rgb, brick * gAo, foot * mix(0.6, 1.0, fine));
                diffuseColor.rgb = mix(diffuseColor.rgb, trim, (1.0 - smoothstep(0.05, 0.05 + fwH, abs(h - 2.15))) * fine);
              }
              float edge = max(1.0 - smoothstep(0.42, 0.42 + fwH, eaveH - h), (1.0 - smoothstep(0.16, 0.16 + fwU, min(u, wallW - u))) * step(6.0, wallW) * step(wMode, 1.35));
              diffuseColor.rgb = mix(diffuseColor.rgb, trim, edge * mix(0.35, 0.92, fine) * step(h, eaveH + 0.05));
              if (wallW > 11.0) {
                float n = floor((wallW - 1.5) / 7.0), at = (u - 0.5 * (wallW - n * 7.0)) / 7.0, bay = floor(at), luck = spotWinHash(vec2(bay + 0.5, seed + floor(wallW * 3.0)));
                float x = abs(fract(at) - 0.5) * 7.0, top = min(4.6, eaveH - 1.7), inside = step(0.0, at) * step(at, n) * fine;
                if (luck < 0.36 && top > 2.4) {          // a roller door and its frame
                  float frame = (1.0 - smoothstep(2.12, 2.12 + fwU, x)) * (1.0 - smoothstep(top + 0.14, top + 0.14 + fwH, h)), leaf = (1.0 - smoothstep(1.95, 1.95 + fwU, x)) * (1.0 - smoothstep(top, top + fwH, h));
                  vec3 slats = (luck < 0.12 ? trim * 1.15 + 0.02 : luck < 0.28 ? vec3(0.42, 0.44, 0.45) : vec3(0.60, 0.61, 0.59)) * (1.0 + 0.16 * sin(h * 62.8) * (1.0 - smoothstep(0.02, 0.06, fwH)));
                  slats *= 1.0 - 0.25 * smoothstep(top - 0.5, top, h);
                  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.10), frame * inside);
                  diffuseColor.rgb = mix(diffuseColor.rgb, slats * gAo, leaf * inside);
                } else if (luck > 0.8) {          // a door for people
                  float frame = (1.0 - smoothstep(0.56, 0.56 + fwU, x)) * (1.0 - smoothstep(2.18, 2.18 + fwH, h)), leaf = (1.0 - smoothstep(0.47, 0.47 + fwU, x)) * (1.0 - smoothstep(2.08, 2.08 + fwH, h));
                  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55), frame * inside);
                  diffuseColor.rgb = mix(diffuseColor.rgb, trim * 0.8 + 0.02, leaf * inside);
                }
              }
            }
          }
          if (wMode < 0.5 || (wMode > 2.5 && wMode < 4.5) || (wMode > 6.5 && wMode < 7.5)) {          // no wall is one colour: patches of other bricks, streaks down from the top. Seen from further off than the bricks
            float patchy = rfNoise(vec2(u * 0.55 + seed, h * 0.8)) * 0.6 + rfNoise(vec2(u * 2.1, h * 2.9 + seed)) * 0.4, streak = rfNoise(vec2(u * 3.3 + seed * 1.7, h * 0.22));
            diffuseColor.rgb *= 1.0 + (mix(0.13, 0.24, reddish) * (patchy - 0.5) - 0.10 * streak * smoothstep(0.3, 1.0, h / max(eaveH, 1.0))) * (1.0 - smoothstep(0.35, 1.2, max(fwU, fwH)));
          }
          { float st = rfNoise(vec2(u * 1.7, seed + 0.5)) * 0.6 + sin(u * 0.9 + seed) * 0.4;          // rain stains, damp at the foot
            diffuseColor.rgb *= 1.0 - 0.10 * st * smoothstep(0.35, 1.0, h / max(eaveH, 1.0)) - 0.14 * (1.0 - smoothstep(0.0, 1.1, h + 0.25 * st)); }

          if (wMode > 4.1 && wMode < 4.45) {          // a garden shed (4.2, boards) or a garage (4.3): typical doors, nobody measured them
            float sort = fract(seed * 0.377), fine = 1.0 - smoothstep(0.15, 0.6, max(fwU, fwH)), row = step(7.0, wallW), garage = step(4.25, wMode);
            if (garage < 0.5) {
              vec3 wood = sort < 0.3 ? vec3(0.33, 0.19, 0.095) : sort < 0.5 ? vec3(0.15, 0.19, 0.105) : sort < 0.78 ? vec3(0.34, 0.31, 0.265) : sort < 0.9 ? vec3(0.17, 0.11, 0.075) : vec3(0.15, 0.22, 0.27);
              float b = h / 0.14, lap = fract(b);
              wood *= 0.86 + 0.28 * rfNoise(vec2(u * 0.9 + floor(b) * 7.3, floor(b) + seed)) - 0.34 * (1.0 - smoothstep(0.0, 0.16, lap)) * (1.0 - smoothstep(0.03, 0.09, fwH));
              diffuseColor.rgb = wood * gAo * eaveAo;
            }
            float sp = garage > 0.5 ? 2.75 : 40.0, n = row > 0.5 ? floor((wallW - 0.4) / sp) : 1.0, wide = n > 1.5 ? sp : wallW, at = (u - 0.5 * (wallW - max(n, 1.0) * wide)) / wide;
            float x = abs(fract(at) - 0.5) * wide, inside = step(0.0, at) * step(at, max(n, 1.0)) * fine;
            float half_ = garage > 0.5 ? 1.08 : 0.42, top = min(garage > 0.5 ? 2.05 : 1.85, eaveH - 0.12), front = step(garage > 0.5 ? 2.5 : 1.5, wallW) * step(spotWinHash(vec2(floor(wallW * 7.0), seed)), garage > 0.5 ? 0.62 : 0.5);
            if (garage > 0.5 && row > 0.5) front = (dot(wallN, vec3(0.83, 0.0, 0.56)) > 0.0) == (fract(seed * 0.29) > 0.5) ? 1.0 : 0.0;          // a row has its doors along one side
            float frame = (1.0 - smoothstep(half_ + 0.07, half_ + 0.07 + fwU, x)) * (1.0 - smoothstep(top + 0.07, top + 0.07 + fwH, h)), leaf = (1.0 - smoothstep(half_, half_ + fwU, x)) * (1.0 - smoothstep(top, top + fwH, h));
            float pick = spotWinHash(vec2(floor(at) + 0.5, seed));
            vec3 door = garage > 0.5 ? (pick < 0.35 ? vec3(0.58, 0.58, 0.55) : pick < 0.55 ? vec3(0.10, 0.045, 0.03) : pick < 0.7 ? vec3(0.03, 0.09, 0.06) : pick < 0.85 ? vec3(0.035, 0.07, 0.16) : vec3(0.27, 0.28, 0.28)) : diffuseColor.rgb * 0.8;
            float rib = garage > 0.5 ? smoothstep(0.0, 0.03, abs(fract(u / 0.16) - 0.5) * 0.16) : 1.0;
            door *= 1.0 - 0.3 * (1.0 - rib) * (1.0 - smoothstep(0.02, 0.06, fwU));
            diffuseColor.rgb = mix(diffuseColor.rgb, garage > 0.5 ? vec3(0.36) : diffuseColor.rgb * 0.45, frame * inside * front);
            diffuseColor.rgb = mix(diffuseColor.rgb, door * gAo, leaf * inside * front);
          }
          if (wMode > 7.5) {          // a shop (shopfronts.js): h from its floor, u from its left edge, painted in the wall's colour
            vec3 paint = diffuseColor.rgb / (gAo * eaveAo); float px = max(fwU, fwH), clear = 1.0 - smoothstep(0.03, 0.12, px), board = step(eaveH - 0.62, h), pale = step(0.2, dot(paint, vec3(0.33)));
            float side = fract(seed * 0.619), dW = 1.0, dAt = wallW < 4.4 || side < 0.4 ? 0.26 : side < 0.8 ? wallW - 0.26 - dW : 0.5 * (wallW - dW);
            // the sign: one of 32 names (shopfronts.js), looked up outside any branch
            float name = floor(fract(seed * 0.271) * 31.99); vec2 sg = vec2((u - 0.5 * wallW) / 3.7 + 0.5, (h - (eaveH - 0.56)) / 0.4625), so = clamp(sg, vec2(0.01, 0.03), vec2(0.99, 0.97)), sq = vec2((floor(name / 16.0) + so.x) * 0.5, 1.0 - (mod(name, 16.0) + 1.0 - so.y) / 16.0);
            float ink = textureGrad(uSigns, sq, signX, signY).r * step(abs(sg.x - 0.5), 0.5) * step(abs(sg.y - 0.5), 0.5);
            if (board > 0.5) {
              vec3 letters = pale > 0.5 ? vec3(0.02, 0.022, 0.03) : side < 0.3 ? vec3(0.62, 0.45, 0.16) : vec3(0.74, 0.73, 0.69);
              float rim = clear * (1.0 - smoothstep(0.03, 0.03 + fwH, min(h - eaveH + 0.62, eaveH - h)));
              diffuseColor.rgb = mix(paint * (1.0 - 0.25 * rim), letters, ink * 0.95);
              if (uNight > 0.0) { spotLamp = letters * 0.9 * step(0.35, fract(seed * 0.83)); spotWinGlass = ink * uNight * 0.6; }
            } else {
              vec3 frameCol = mix(paint * 1.1 + 0.012, vec3(0.6, 0.59, 0.56), step(0.75, fract(seed * 0.457)));
              float post = 1.0 - smoothstep(0.2, 0.2 + fwU, min(u, wallW - u)), du = u - dAt, inDoor = step(0.0, du) * step(du, dW), foot = mix(0.44, 0.09, inDoor), head = eaveH - 0.7;
              // panes: the door's own, the rest shared out between the door and the ends
              float l0 = du > dW ? dAt + dW : 0.2, l1 = du < 0.0 ? dAt : wallW - 0.2, n = max(1.0, floor((l1 - l0) / 1.75 + 0.5)), pw = (l1 - l0) / n, pu = inDoor > 0.5 ? min(du, dW - du) : min(mod(u - l0, pw), pw - mod(u - l0, pw)), pane = inDoor > 0.5 ? 50.0 : floor((u - l0) / pw) + (du > dW ? 20.0 : 0.0);
              float bar = max(1.0 - smoothstep(0.045, 0.045 + fwU, pu), max(1.0 - smoothstep(foot, foot + fwH, h), smoothstep(head - fwH, head, h)));
              bar = max(bar, (1.0 - smoothstep(0.03, 0.03 + fwH, abs(h - 2.12))) * step(0.3, fract(seed * 0.721) + inDoor));
              float glass = (1.0 - max(post, bar)), shut = step(0.9, fract(seed * 0.941));          // about one in ten is closed, its shutter down
              vec3 wood = frameCol * mix(1.0, 0.72, clear * step(h, foot - 0.08) * step(0.09, h) * step(0.14, pu) * (1.0 - inDoor)) * (0.72 + 0.28 * smoothstep(0.0, 0.5, h));
              // behind the glass, half a metre further in: things on show, shelves, lamps in rows on the ceiling
              vec2 q = vec2(u, h) + into * 5.0; float r3 = spotWinHash(vec2(floor(q.x / 0.23) + seed * 3.0, floor(q.y / 0.3))), low = (1.0 - smoothstep(0.55, 1.5, q.y)), depth = clear;
              vec3 room = mix(vec3(0.085, 0.075, 0.06), vec3(0.13, 0.13, 0.125), fract(seed * 0.377)) * (0.55 + 0.45 * smoothstep(0.4, 2.4, q.y));
              vec3 goods = 0.02 + 0.24 * r3 * r3 + 0.13 * vec3(fract(r3 * 7.7), fract(r3 * 13.1), fract(r3 * 5.9)) * fract(r3 * 3.7);
              float thing = low * step(0.35, fract(r3 * 5.3)) * smoothstep(0.02, 0.06, min(fract(q.x / 0.23), 1.0 - fract(q.x / 0.23))) * step(fract(q.y / 0.3), 0.5 + 0.45 * fract(r3 * 3.1));
              room = mix(room, goods, mix(low * 0.5, thing, depth) * (1.0 - inDoor));
              room += vec3(0.5, 0.47, 0.4) * depth * step(abs(q.y - 2.32), 0.035) * step(0.55, fract(q.x / 1.3));
              float poster = step(0.8, spotWinHash(vec2(pane, seed + 3.0))) * (1.0 - inDoor) * step(abs(h - 1.35), 0.42) * step(0.42, pu); room = mix(room, mix(vec3(0.55, 0.54, 0.5), paint * 0.9 + 0.02, step(abs(h - 1.5), 0.17)), poster * 0.85);
              diffuseColor.rgb = mix(wood, room, glass) * mix(1.0, gAo, 0.5);
              if (shut > 0.5) { float slat = 0.86 + 0.14 * sin(h * 62.0) * (1.0 - smoothstep(0.01, 0.04, fwH)); diffuseColor.rgb = mix(wood, vec3(0.25, 0.26, 0.26) * slat, 1.0 - post); glass = 0.0; }
              diffuseColor.rgb *= 1.0 - 0.35 * smoothstep(eaveH - 1.1, eaveH - 0.62, h);          // the board's shade
              spotPane = vec2(fract(pane * 0.37 + side), fract(pane * 0.71)); spotWinGlass = glass * (1.0 - 0.7 * poster);
              if (uNight > 0.0) spotLamp = (room * 3.2 + vec3(0.10, 0.085, 0.06)) * step(0.3, fract(seed * 0.557));
            }
          } else if (wMode > 6.5) {          // a church: tall pointed windows between buttresses, one row for every nine metres of wall, louvres at the top of a tower. Typical ones, nobody measured them
            float px = max(fwU, fwH), tiers = max(1.0, floor((eaveH + 2.0) / 9.0)), th = eaveH / tiers, tier = clamp(floor(h / th), 0.0, tiers - 1.0), y = h - tier * th, under = step(h, eaveH);
            float thin = 1.0 - smoothstep(0.1, 0.5, px);
            diffuseColor.rgb *= 1.0 + 0.10 * (1.0 - smoothstep(0.7 - fwH, 0.7 + fwH, h)) * thin;          // the foot of the wall stands out a little
            float ledge = (1.0 - smoothstep(0.11, 0.11 + fwH, abs(y - th + 0.3))) * under * step(4.0, eaveH), below = smoothstep(th - 0.75, th - 0.42, y) * step(y, th - 0.4) * under * step(4.0, eaveH);
            diffuseColor.rgb *= (1.0 + 0.16 * ledge * thin) * (1.0 - 0.3 * below * thin);
            float gable = tiers - tier < 1.5 && vWallStyle.y > 1.2 ? vWallStyle.y : 0.0, cols = wallW < 9.5 ? 1.0 : max(2.0, floor(wallW / 4.6));
            if (vWallStyle.y > 1.2 && cols > 1.5) cols = 3.0;          // an end wall: its biggest window in the middle, up into the gable
            float bay = wallW / cols, col = floor(clamp(u / bay, 0.0, cols - 1.0)), cx = u - (col + 0.5) * bay, ax = abs(cx);
            gable *= step(abs(col - 0.5 * (cols - 1.0)), 0.1); under = step(h, eaveH + gable);
            if (cols > 1.5) {          // buttresses
              float at = 0.5 * bay - ax, post = (1.0 - smoothstep(0.34 - fwU, 0.34 + fwU, at)) * step(h, eaveH - 0.9), shade = (1.0 - smoothstep(0.34, 0.62, at)) * step(0.34, at) * step(0.0, cx) * step(h, eaveH - 0.9);
              diffuseColor.rgb *= (1.0 + 0.09 * post * thin) * (1.0 - 0.32 * shade * thin);
            }
            float y0 = tier < 0.5 ? min(2.3, th * 0.3) : 1.1, y1 = gable > 0.0 ? th + gable * 0.42 : th - min(1.0, th * 0.25), a = min(clamp(bay * 0.18, 0.3, gable > 0.0 ? 1.8 : cols < 1.5 ? 1.5 : 0.95), (y1 - y0) * 0.26);
            if (wallW > 2.2 && y1 - y0 > 0.85 && under > 0.5) {
              float spring = y1 - a * 1.732, over = y - spring, d = max(over < 0.0 ? ax - a : length(vec2(ax + a, over)) - 2.0 * a, y0 - y);          // how far outside the opening
              float far = 1.0 - smoothstep(0.5, 1.6, px / a), hole = (1.0 - smoothstep(-px, px, d)) * far, trim = (1.0 - smoothstep(0.24 - px * 0.5, 0.24 + px, d)) * (1.0 - hole) * far;
              float belfry = step(vWallStyle.y, -0.5) * step(12.0, eaveH) * step(tiers - 1.5, tier) * step(1.5, tiers), id = spotWinHash(vec2(floor(u / bay) + seed, tier + 3.0));
              diffuseColor.rgb *= 1.0 + 0.17 * trim * step(0.12, d) - 0.22 * trim * step(d, 0.12);
              // stone bars: one up the middle, two in a wide one, that part into arches at the top
              float lights = a > 1.1 ? 3.0 : a > 0.5 ? 2.0 : 1.0, lw = 2.0 * a / lights, lx = abs(mod(cx + a, lw) - 0.5 * lw), la = 0.5 * lw;
              float small = over < 0.0 ? lx - la : length(vec2(lx + la, over)) - 2.0 * la, bars = lights > 1.5 ? smoothstep(-0.06 - px * 0.6, -0.06 + px * 0.6, small) * step(over, la * 1.9) : 0.0;
              float near = 1.0 - smoothstep(0.012, 0.05, px), lead = max(1.0 - smoothstep(0.012, 0.012 + fwU, abs(fract((cx + y) * 3.2) - 0.5) / 3.2), 1.0 - smoothstep(0.012, 0.012 + fwU, abs(fract((cx - y) * 3.2) - 0.5) / 3.2)) * near;
              vec3 stone = diffuseColor.rgb * 0.92, pane = mix(vec3(0.028, 0.034, 0.042), 0.03 + 0.06 * vec3(fract(id * 13.1), fract(id * 7.7) * 0.6, fract(id * 29.3)), 0.6) * (1.0 - 0.45 * smoothstep(y1 - 0.9, y1, y));
              vec3 slats = mix(vec3(0.03), stone * 0.55, (0.25 + 0.75 * smoothstep(0.1, 0.9, fract(y * 2.6))) * (1.0 - smoothstep(0.3, 1.0, fwH * 2.6)) + 0.4 * smoothstep(0.3, 1.0, fwH * 2.6));
              vec3 inside = mix(mix(pane, vec3(0.05), lead * 0.6), slats, belfry);
              bars *= 1.0 - smoothstep(0.06, 0.3, px);
              diffuseColor.rgb = mix(diffuseColor.rgb, mix(inside, stone, bars), hole);
              spotPane = vec2(fract(id * 31.3), fract(id * 17.9)); spotWinGlass = hole * (1.0 - bars) * (1.0 - belfry) * (1.0 - 0.5 * lead) * 0.7;
              if (uNight > 0.0) spotLamp = vec3(1.0, 0.62, 0.3) * 0.5 * step(0.72, spotWinHash(vec2(seed, 9.0)));
            }
          } else if (wMode > 5.5) {
            diffuseColor.rgb = rockFace(vWPos, wallN / max(1e-9, length(wallN)), 0.17);
          } else if (wMode > 4.5) {          // a football ground: concourse behind glass at the foot, cladding above it between steel columns, bands of glazing
            float fu = 1.0 - smoothstep(0.15, 0.7, fwU), fh = 1.0 - smoothstep(0.2, 0.9, fwH);
            float cu = abs(fract(u / 7.2 + 0.5) - 0.5) * 7.2, column = mix(0.1, clamp((0.34 - cu) / max(fwU, 0.01) + 0.5, 0.0, 1.0), 1.0 - smoothstep(1.2, 3.6, fwU));
            float foot = 1.0 - smoothstep(4.0, 4.0 + fwH, h), fascia = (1.0 - foot) * (1.0 - smoothstep(5.0, 5.0 + fwH, h));
            float band = 0.0;
            if (eaveH > 13.0) band = smoothstep(8.6, 8.6 + fwH, h) * (1.0 - smoothstep(11.2, 11.2 + fwH, h));
            vec2 pq = vec2(u / 2.4, h / 0.9), pf = abs(fract(pq) - 0.5); float panel = spotWinHash(floor(pq) + 3.0);
            float seam = max(1.0 - smoothstep(0.02, 0.02 + fwU * 1.5, (0.5 - pf.x) * 2.4), 1.0 - smoothstep(0.02, 0.02 + fwH * 1.5, (0.5 - pf.y) * 0.9)) * (1.0 - smoothstep(0.05, 0.22, max(fwU, fwH)));
            diffuseColor.rgb *= (0.95 + 0.09 * panel * fu) * (1.0 - 0.3 * seam);
            float mull = max(1.0 - smoothstep(0.04, 0.04 + fwU, abs(fract(u / 1.2) - 0.5) * 1.2), 1.0 - smoothstep(0.04, 0.04 + fwH, abs(fract(h / 1.3) - 0.5) * 1.3)) * (1.0 - smoothstep(0.08, 0.4, max(fwU, fwH)));
            float bay = floor(u / 7.2 + 0.5), shut = step(0.62, spotWinHash(vec2(bay, seed)));          // some bays are roller shutters
            vec3 glass = mix(vec3(0.030, 0.045, 0.060), vec3(0.10, 0.12, 0.14), spotWinHash(floor(vec2(u / 1.2, h / 1.3))) * 0.5);
            vec3 low = mix(glass, vec3(0.20, 0.22, 0.24) * (0.9 + 0.12 * sin(h * 42.0) * (1.0 - smoothstep(0.03, 0.1, fwH))), shut);
            low = mix(low, vec3(0.30), step(h, 0.35));
            float glazed = max(foot * (1.0 - shut) * step(0.35, h), band) * (1.0 - column);
            // the back of a tall stand: see-through sheeting between white steel, rails across it, a cross brace here and there, and a solid edge under the roof
            float skin = step(19.0, eaveH) * smoothstep(12.6, 12.6 + fwH, h) * (1.0 - smoothstep(eaveH - 3.0, eaveH - 3.0 + fwH, h)), rise = clamp((h - 12.6) / max(1.0, eaveH - 15.6), 0.0, 1.0);
            vec2 sq = vec2(u / 2.4, (h - 12.6) / 3.0); float sheet = mix(0.5, spotWinHash(floor(sq) + 7.0), 1.0 - smoothstep(0.6, 2.4, max(fwU, fwH)));
            vec3 clear = mix(vec3(0.135, 0.185, 0.225), vec3(0.27, 0.33, 0.37), 0.55 * rise + 0.45 * sheet);
            float ribU = abs(fract(sq.x + 0.5) - 0.5) * 2.4, ribH = abs(fract(sq.y + 0.5) - 0.5) * 3.0, thin = 1.0 - smoothstep(0.25, 0.9, max(fwU, fwH));
            clear = mix(clear, vec3(0.42, 0.46, 0.49), max(clamp((0.05 - ribU) / max(fwU, 0.01) + 0.5, 0.0, 1.0), clamp((0.05 - ribH) / max(fwH, 0.01) + 0.5, 0.0, 1.0)) * 0.7 * thin);
            float rail = abs(fract((h - 12.6) / 9.0 + 0.5) - 0.5) * 9.0; rail = clamp((0.24 - rail) / max(fwH, 0.01) + 0.5, 0.0, 1.0);
            vec2 br = vec2(fract(u / 7.2), fract((h - 12.6) / 9.0)); float cross = min(abs(br.x - br.y), abs(br.x + br.y - 1.0)) * 5.6;
            cross = clamp((0.15 - cross) / max(max(fwU, fwH), 0.01) + 0.5, 0.0, 1.0) * step(0.7, spotWinHash(vec2(floor(u / 7.2), 11.0)));
            diffuseColor.rgb = mix(diffuseColor.rgb, clear, skin);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.74, 0.76, 0.78), max(rail, cross) * skin);
            diffuseColor.rgb = mix(diffuseColor.rgb, low, foot);
            diffuseColor.rgb = mix(diffuseColor.rgb, glass, band);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.40, 0.42, 0.44), mull * glazed * 0.8);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045, 0.05, 0.055), fascia);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.76, 0.78, 0.80), column);
            spotWinGlass = max(glazed * (1.0 - mull), 0.3 * skin * (1.0 - max(rail, cross)) * (1.0 - column));
          }
          if (wMode > 1.5 && wMode < 2.5) {          // an office block or hotel of glass: a curtain wall, bands of glass, or glass in a grid of frames. Typical ones, nobody measured them
            float sort = fract(seed * 0.377), H = 3.5, mod1 = sort < 0.42 ? 1.5 : sort < 0.7 ? 3.0 : 3.6, nU = max(1.0, floor(wallW / mod1 + 0.3)), P = wMode > 2.1 ? mod1 : wallW / nU, gu = wMode > 2.25 ? u - wallW : u;          // half a building, cut at a square's border: panes of one size, counted from the cut
            float q = (h - 0.15) / H, row = floor(q), rm = fract(q) * H, col = floor(gu / P), cm = fract(gu / P) * P, side = min(cm, P - cm), whole = step(0.0, row) * step((row + 1.0) * H, eaveH + 0.1) * step(wMode > 2.1 ? 0.0 : 1.2, wallW);
            float farU = smoothstep(0.35 * P, 0.9 * P, fwU), farH = smoothstep(0.35 * H, 0.9 * H, fwH), far = max(farU, farH);
            float lobby = step(row, 0.5) * step(12.0, eaveH);
            float half1 = sort < 0.42 ? 0.045 : sort < 0.7 ? 0.05 : 0.3, foot1 = sort < 0.42 ? 0.95 : sort < 0.7 ? 0.98 : 0.3, top1 = sort < 0.42 ? H - 0.07 : sort < 0.7 ? 2.85 : H - 0.22;
            foot1 = mix(foot1, 0.25, lobby); top1 = mix(top1, H - 0.35, lobby);
            float inU = mix(clamp((side - half1) / fwU + 0.5, 0.0, 1.0), 1.0 - 2.0 * half1 / P, farU), inH = mix(clamp((rm - foot1) / fwH + 0.5, 0.0, 1.0) * clamp((top1 - rm) / fwH + 0.5, 0.0, 1.0), (top1 - foot1) / H, farH);
            float pane = inU * inH * whole, apron = sort < 0.42 ? inU * whole * (1.0 - lobby) * mix(clamp((foot1 - 0.07 - rm) / fwH + 0.5, 0.0, 1.0), 0.25, farH) : 0.0;
            float mid = sort < 0.42 ? 9.0 : abs(cm - 0.5 * P), thin = 1.0 - smoothstep(0.05, 0.25, max(fwU, fwH)); pane *= 1.0 - 0.85 * thin * clamp((0.035 - mid) / fwU + 0.5, 0.0, 1.0);          // a bar down the middle of wide ones
            vec2 id = vec2(col + seed * 3.1, row + seed * 7.3); float r1 = mix(spotWinHash(id), 0.5, far), r2 = mix(spotWinHash(id + 5.0), 0.5, far), tone = fract(seed * 0.719);
            vec3 body = tone < 0.4 ? vec3(0.036, 0.047, 0.056) : tone < 0.7 ? vec3(0.030, 0.034, 0.037) : tone < 0.88 ? vec3(0.034, 0.052, 0.050) : vec3(0.052, 0.044, 0.035);
            vec3 inside1 = body * (0.7 + 0.9 * r1); float drop = mix(step(0.72, r2) * step(top1 - (0.4 + 1.6 * r1), rm), 0.12, far);          // some blinds are down, some half
            inside1 = mix(inside1, vec3(0.30, 0.30, 0.285), 0.7 * drop * (1.0 - lobby));
            inside1 += vec3(0.05, 0.047, 0.04) * smoothstep(top1 - 0.5, top1, rm) * thin * (1.0 - drop);          // ceilings, a little lighter
            float seam = (1.0 - smoothstep(0.012, 0.012 + fwU * 1.5, side)) * (1.0 - smoothstep(0.04, 0.2, fwU));
            diffuseColor.rgb *= 1.0 - 0.3 * seam * step(0.42, sort);
            diffuseColor.rgb = mix(diffuseColor.rgb, body * 1.9 + diffuseColor.rgb * 0.16, apron * 0.92);
            diffuseColor.rgb = mix(diffuseColor.rgb, inside1, pane);
            spotWinGlass = max(pane * (1.0 - 0.5 * drop), apron * 0.7); spotMirror = 1.7; spotPane = mix(vec2(r1, r2), vec2(0.5), far);
            if (uNight > 0.0) spotLamp = mix(vec3(1.0, 0.86, 0.66), vec3(0.88, 0.95, 1.0), step(0.4, fract(seed * 0.53))) * mix(mix(0.17, 0.42, lobby), step(1.0 - mix(0.33, 0.9, lobby), spotWinHash(vec2(floor(col / 2.0) + seed, row * 1.7 + seed))) * (0.28 + 0.5 * r2 * r2), 1.0 - far) * step(apron, 0.5);
          }
          if (wMode < 0.5 && eaveH > 9.0 && wallW > 9.0) {          // floor lines, panel joints and a coping on big blocks
            float far = 1.0 - smoothstep(0.10, 0.5, fwH), sh = max(2.2, wMode * 10.0), fl = fract((h - 0.15) / sh) * sh;
            float lineH = 1.0 - smoothstep(0.05, 0.05 + fwH * 1.5, min(fl, sh - fl)), jx = fract(u / 6.0) * 6.0, lineU = 1.0 - smoothstep(0.02, 0.02 + fwU * 1.5, min(jx, 6.0 - jx));
            diffuseColor.rgb *= 1.0 - 0.22 * lineH * far - 0.16 * lineU * (1.0 - smoothstep(0.05, 0.25, fwU));
            diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.16 + 0.03, smoothstep(eaveH - 0.55, eaveH - 0.55 + fwH, h) * (1.0 - smoothstep(0.2, 0.8, fwH)));
          } else if (wMode < 0.5 && wallW > 4.0) {          // a drainpipe by the corner of a house
            float pipe = 1.0 - smoothstep(0.045, 0.045 + fwU * 1.2, abs(u - 0.35 - 0.2 * fract(seed * 0.71)));
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.03), pipe * 0.8 * (1.0 - smoothstep(0.04, 0.15, fwU)) * step(h, eaveH - 0.1));
          }
          if (fract(vWallStyle.z) > 0.1 && fract(vWallStyle.z) < 0.4) {          // fascia board, gutter and the shade under them
            float at = eaveH + (fract(vWallStyle.z) - 0.25) / 0.3 - h, board = (1.0 - smoothstep(0.23 - fwH * 0.5, 0.23 + fwH * 0.5, at)) * step(-0.05, at), pipe = (1.0 - smoothstep(0.10 - fwH * 0.5, 0.10 + fwH * 0.5, at)) * step(-0.05, at);
            float under = smoothstep(0.2, 0.24, at) * (1.0 - smoothstep(0.24, 0.6, at)), sort = fract(seed * 0.613);
            vec3 wood = sort < 0.68 ? vec3(0.62, 0.62, 0.59) : sort < 0.86 ? vec3(0.035) : vec3(0.10, 0.055, 0.035);
            diffuseColor.rgb = mix(diffuseColor.rgb * (1.0 - 0.38 * under * (1.0 - smoothstep(0.2, 0.7, fwH))), wood, board * (1.0 - smoothstep(0.25, 0.8, fwH)));
            diffuseColor.rgb = mix(diffuseColor.rgb, sort < 0.3 ? wood * 0.75 : vec3(0.03), pipe * 0.9 * (1.0 - smoothstep(0.08, 0.35, fwH)));
          }
          vec3 winTint = vec3(0.0); float winFan = 0.0, winFrame = 0.0, winShade = 0.0, winDoor = 0.0, winPanel = 0.0, winY = 0.0, winSide = 0.0, winSideLit = 1.0, winClose = step(0.5, uRoofNear) * (1.0 - smoothstep(0.014, 0.04, max(fwU, fwH))); vec3 winRoom = vec3(0.0);
          // Front doors reach down to 0.13 m. Windows: none on walls < 1.7 m wide (a bay's front is about 2), none above the eave (gable triangles stay plain)
          if (wMode < 3.5 && abs(wMode - 2.0) > 0.5 && wallW >= (wMode < 0.5 ? 1.7 : 3.0) && eaveH >= (wMode < 0.5 ? 1.69 : 2.2) && h >= (wMode < 0.5 ? 0.1 : 0.65) && h <= eaveH - (eaveH < 9.0 ? 0.3 : 0.1)) {
            float winMask = 0.0;
            float frameMask = 0.0;
            float wSeed = 0.5, litShare = 0.2, seen = 1.0; vec3 lampTint = vec3(0.86, 0.95, 1.0);
            float isRuin = step(2.5, wMode);

            if (wMode > 0.5 && wMode < 1.5) {
              // Metal shed: sparse high clerestory strip near eave only
              if (eaveH >= 3.2 && wallW >= 6.0) {
                float sp = 5.8;
                float nCols = max(1.0, floor((wallW - 2.0) / sp));
                float colSpan = nCols * sp;
                float uc = u - 0.5 * (wallW - colSpan);
                if (uc >= 0.0 && uc <= colSpan) {
                  float colM = fract(uc / sp) * sp;
                  float dx = abs(colM - sp * 0.5) - 0.95;
                  float dy = abs(h - (eaveH - 0.95)) - 0.30;
                  float distFade = (1.0 - smoothstep(0.28, 0.72, fwU / sp)) * (1.0 - smoothstep(0.28, 0.72, fwH / 2.8));
                  winMask = (1.0 - smoothstep(-fwU, fwU, dx)) * (1.0 - smoothstep(-fwH, fwH, dy)) * distFade * 0.78;
                }
              }
            } else {
              // Storey rows (~2.8 m) from base to eave
              // big blocks: taller floors, and one of four sorts of front for the whole building
              float storeyH = wMode < 0.5 ? wMode * 10.0 : 2.8;          // the building's own (storeyHeight in scene3d.js)
              float tallOne = step(9.0, eaveH) * step(wMode, 0.5) * step(2.94, storeyH), narrow = step(wallW, 3.0), fit = eaveH < 1.9 * storeyH ? min(1.0, (eaveH - 0.21) / 2.30) : mix(storeyH / 2.8, 1.0, tallOne);          // a low wall has its one row whatever the rest of the building has
              float big = tallOne * step(9.0, wallW), sort = fract(seed * 0.377) * 4.0;
              float rowF = (h - 0.15) / storeyH;
              float rowIdx = floor(rowF);
              float rowM = fract(rowF) * storeyH;
              if (rowIdx >= 0.0 && rowIdx * storeyH + mix(2.30 * fit, 2.93, tallOne) <= eaveH - mix(0.20, 0.05, step(4.6, eaveH) * step(wMode, 0.5))) {          // 2.93: the highest sort of window, a bay
                float marginX = 0.65;
                float nCols = max(1.0, floor((wallW - marginX * 2.0) / spacing));
                float colSpan = nCols * spacing;
                float uc = u - 0.5 * (wallW - colSpan);
                if (uc >= 0.0 && uc <= colSpan) {
                  float colIdx = floor(uc / spacing);
                  float colM = fract(uc / spacing) * spacing;
                  wSeed = spotWinHash(vec2(colIdx + seed * 3.1, rowIdx + seed * 7.3));

                  float wW = min(1.18, spacing * 0.42);
                  float winCY = 1.52 * fit + 0.2 * tallOne;
                  float winHH = 0.66 * min(1.0, fit);
                  wW = min(wW, wallW - 0.6);
                  float shop = big * step(rowIdx, 0.5) * step(1.0, sort);          // glazed ground floor
                  if (big > 0.5) {
                    if (sort < 1.0) { wW = min(1.5, spacing * 0.5); winHH = 0.8; }                 // flats: tall windows
                    else if (sort < 2.0) { wW = spacing * 0.66; winHH = 0.78; winCY = 1.75; }     // offices: wide ones
                    else if (sort < 3.0) { wW = spacing * 1.02; winHH = 0.7; winCY = 1.8; }       // bands of glass right along
                    else { wW = spacing * 0.8; winHH = 1.12; winCY = 1.66; }                      // bays, floor to ceiling
                    if (shop > 0.5) { wW = spacing * 0.9; winHH = 1.2; winCY = 1.45; }
                  }

                  // Ruin: broken/dark irregular openings, ~35% missing/walled-up
                  float keep = 1.0 - narrow * step(eaveH, 9.0) * step(spotWinHash(vec2(seed, floor(wallW * 10.0))), 0.3);          // some narrow bits of a house are blank
                  if (isRuin > 0.5) {
                    keep = step(0.35, wSeed);
                    winHH *= (0.72 + 0.35 * fract(wSeed * 13.7));
                    winCY += (fract(wSeed * 7.1) - 0.5) * 0.14;
                  }

                  // a front door in the ground floor of the front, in place of a window
                  float door = step(rowIdx, 0.5) * step(eaveH, 9.5) * (1.0 - isRuin) * step(1.5, nCols) * (1.0 - step(abs(doors - 1.0), 0.5)) * step(mod(colIdx + floor(seed), min(nCols, doors > 2.5 ? 2.0 : doors > 1.5 ? 5.0 : 3.0)), 0.5);          // doorsAlong() in scene3d.js: keep them the same
                  wW = mix(wW, 0.95, door); winHH = mix(winHH, min(1.02, 0.5 * eaveH - 0.16), door); winCY = mix(winCY, winHH - 0.02, door);
                  // homes: each has one sort of window all round (sash, casement, picture window, small panes, modern), a wide one for the living room, small ones for bathrooms
                  float home = step(wMode, 0.5) * (1.0 - tallOne) * (1.0 - door) * (1.0 - narrow), sortW = floor(fract(seed * 0.713 + 0.11) * 6.0), sash = home * step(sortW, 0.5), panes = home * step(abs(sortW - 1.0), 0.5), picture = home * step(abs(sortW - 2.5), 1.0), modern = home * step(4.5, sortW);
                  float lounge = home * step(rowIdx, 0.5) * step(1.5, floor(eaveH / storeyH + 0.45)) * (1.0 - sash) * step(0.45, fract(wSeed * 3.3)), bath = home * step(0.5, rowIdx) * step(0.84, fract(wSeed * 9.1));
                  wW = mix(wW, min(1.95, spacing * 0.64), lounge); wW = mix(wW, 0.98, sash); wW = mix(wW, 0.56, bath); winCY += bath * 0.24 * fit; winHH = mix(winHH, 0.42 * min(1.0, fit), bath); winHH += 0.1 * sash * (1.0 - bath) * step(0.99, fit);
                  float cx = colM - spacing * 0.5;
                  float dx = abs(cx) - wW * 0.5;
                  float dy = abs(rowM - winCY) - winHH;
                  float mx = 1.0 - smoothstep(-fwU, fwU, dx);
                  float my = 1.0 - smoothstep(-fwH, fwH, dy);
                  // the window itself stands a brick's width back: its place in there, and the sides of the opening round it
                  if (wW > spacing * 0.97) into.x = 0.0;          // glass right along has no sides
                  into *= 1.0 - isRuin; cx += into.x; rowM += into.y; dx = abs(cx) - wW * 0.5; dy = abs(rowM - winCY) - winHH;
                  if (into.x != 0.0 || into.y != 0.0) {
                    winSide = 1.0 - (1.0 - smoothstep(-fwU, fwU, dx)) * (1.0 - smoothstep(-fwH, fwH, dy));
                    winSideLit = dy > dx ? (rowM > winCY ? 0.38 : 1.12) : 0.66;
                  }
                  float distFade = (1.0 - smoothstep(0.26, 0.72, fwU / spacing)) * (1.0 - smoothstep(0.26, 0.72, fwH / storeyH));
                  float areaFrac = (wW / spacing) * (winHH * 2.0 / storeyH);
                  winMask = mix(areaFrac * 0.42, mx * my, distFade) * keep;
                  seen = distFade;
                  float office = big * step(1.0, sort);
                  litShare = mix(mix(0.4, 0.3, office), 0.75, shop) * mix(1.0, step(0.16, spotWinHash(vec2(seed, 4.0))), 1.0 - shop);          // some houses are dark altogether
                  lampTint = mix(mix(vec3(1.0, 0.52, 0.2), vec3(1.0, 0.74, 0.44), fract(wSeed * 23.7)), vec3(0.86, 0.95, 1.0), max(office, shop) * 0.8);
                  float nearBy = distFade * (1.0 - smoothstep(0.03, 0.12, max(fwU, fwH)));

                  // frame, glazing bars, the lintel's shade on the top of the glass, sill and lintel
                  float bar = max(1.0 - smoothstep(0.022, 0.022 + fwU * 1.5, abs(cx)) * step(0.85, wW), 1.0 - smoothstep(0.022, 0.022 + fwH * 1.5, abs(rowM - winCY - winHH * 0.34)));
                  if (home > 0.5) {
                    float across = abs(rowM - winCY - winHH * (sash > 0.5 ? 0.0 : 0.34)), up = abs(cx);
                    if (sash > 0.5) up = 9.0;
                    else if (panes > 0.5) { up = abs(fract(cx / 0.3 + 0.5) - 0.5) * 0.3; across = abs(fract((rowM - winCY) / 0.36) - 0.5) * 0.36; }
                    else if (picture > 0.5) { float side = wW * 0.5 - (wW > 1.5 ? 0.5 : 0.42); up = abs(abs(cx) - side); if (abs(cx) < side) across = 9.0; }
                    else if (modern > 0.5) { up = abs(cx - wW * 0.18); across = 9.0; }
                    if (bath > 0.5) { up = 9.0; across = abs(rowM - winCY - winHH * 0.3); }
                    float thin = panes > 0.5 && bath < 0.5 ? 0.011 : 0.026;
                    bar = max(1.0 - smoothstep(thin, thin + fwU * 1.5, up), 1.0 - smoothstep(thin, thin + fwH * 1.5, across)) * (panes > 0.5 ? 1.0 - smoothstep(0.03, 0.09, max(fwU, fwH)) : 1.0);
                  }
                  float rim = clamp(0.55 * max(fwU, fwH), 0.065, 0.13);          // white frames are what you see of a British window from afar: never thinner than half a dot
                  float frame = max(smoothstep(-rim - fwU, -rim + fwU, dx), smoothstep(-rim - fwH, -rim + fwH, dy));
                  frame = max(frame, bar);
                  winFrame = mix(0.26, frame, 1.0 - smoothstep(0.1, 0.34, max(fwU, fwH))) * distFade * (1.0 - isRuin) * (1.0 - door);
                  winShade = smoothstep(winCY + winHH - 0.3, winCY + winHH - 0.05, rowM) * nearBy;
                  winDoor = door * nearBy;
                  winPanel = nearBy * door * (step(abs(abs(cx) - 0.19), 0.13) * step(abs(abs(rowM - 0.95) - 0.42), 0.3));
                  winRoom = vec3(fract(wSeed * 31.3), fract(wSeed * 17.9), fract(wSeed * 11.1));
                  winTint = home + door < 0.5 ? step(0.86, winRoom.z) * vec3(-0.518, -0.518, -0.504) : modern > 0.5 || sortW > 4.5 ? vec3(-0.66, -0.655, -0.63) : fract(seed * 0.531) > 0.9 ? vec3(-0.56, -0.64, -0.67) : vec3(0.0);          // frames: white, dark grey or brown, the same all round a house
                  if (door > 0.5) { winRoom.x = fract(seed * 0.619); winFan = nearBy * (1.0 - smoothstep(-fwH, fwH, abs(rowM - winCY - winHH + 0.2) - 0.13)) * (1.0 - smoothstep(-fwU, fwU, abs(cx) - 0.34)); }
                  winY = (rowM - winCY) / winHH;
                  cx -= into.x; rowM -= into.y; dx = abs(cx) - wW * 0.5;          // back on the face of the wall
                  if (door < 0.5) diffuseColor.rgb *= 1.0 - 0.45 * nearBy * (1.0 - smoothstep(-fwU, fwU, dx - 0.09)) * smoothstep(-0.26, -0.12, rowM - (winCY - winHH)) * step(rowM, winCY - winHH - 0.11) * step(0.5, uRoofNear);          // the shade under the sill
                  float sill = (1.0 - smoothstep(-fwU, fwU, dx - 0.09)) * (1.0 - smoothstep(-fwH, fwH, abs(rowM - (winCY - winHH - 0.06)) - 0.055));
                  float lintel = (1.0 - smoothstep(-fwU, fwU, dx - 0.13)) * (1.0 - smoothstep(-fwH, fwH, abs(rowM - (winCY + winHH + 0.1)) - 0.09));
                  frameMask = max(sill * (1.0 - door), lintel * step(0.4, seed / 98.0)) * distFade * (1.0 - isRuin) * keep;
                }
              }
            }

            if (winMask > 0.001) {
              vec3 glassCol = isRuin > 0.5
                ? vec3(0.014, 0.014, 0.015)
                : mix(vec3(0.03, 0.04, 0.052), vec3(0.075, 0.085, 0.09), wSeed);
              // curtains or a blind in about half of them
              if (isRuin < 0.5) glassCol = mix(glassCol, mix(vec3(0.34, 0.31, 0.27), vec3(0.46, 0.45, 0.42), winRoom.y), step(0.5, winRoom.x) * step(winRoom.z * 1.6 - 0.7, winY) * 0.75);
              glassCol *= 1.0 - 0.55 * winShade;
              glassCol = mix(glassCol, vec3(0.72, 0.72, 0.7) + winTint, winFrame);
              vec3 paint = winRoom.x < 0.3 ? vec3(0.3, 0.028, 0.03) : winRoom.x < 0.55 ? vec3(0.02, 0.05, 0.11) : winRoom.x < 0.75 ? vec3(0.02, 0.085, 0.05) : vec3(0.62, 0.62, 0.6);
              glassCol = mix(glassCol, mix(paint * (1.0 - 0.3 * winPanel), vec3(0.05, 0.055, 0.06), winFan), winDoor);
              glassCol = mix(glassCol, diffuseColor.rgb * winSideLit, winSide);
              diffuseColor.rgb = mix(diffuseColor.rgb, glassCol, winMask * mix(0.94, 1.0, winClose));
              if (uNight > 0.0) spotLamp = lampTint * mix(litShare * 1.6, step(1.0 - litShare, fract(wSeed * 47.3)) * (0.45 + 0.8 * fract(wSeed * 71.9)) * (0.75 + 0.25 * winY), seen);
              spotPane = winRoom.yz; spotWinGlass = winMask * (1.0 - isRuin) * (1.0 - winFrame) * (1.0 - winDoor * (1.0 - winFan)) * (1.0 - winSide); spotLamp *= 1.0 - winSide;
            }
            if (frameMask > 0.001) {
              diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.48, 0.43) * mix(1.0, gAo * eaveAo * (0.88 + 0.24 * rfNoise(vec2(u, h) * 9.0)), winClose), frameMask * mix(0.6, 0.94, winClose));
            }
          }
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.22, spotWinGlass * 0.85);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (spotWinGlass > 0.01) {          // glass shows the sky, more of it the flatter you look along it
          vec3 V = normalize(vWPos - cameraPosition), N = wallN / max(1e-9, length(wallN));
          float near = step(0.5, uRoofNear) * (1.0 - smoothstep(60.0, 220.0, distance(vWPos, cameraPosition))), f = 0.12 * spotMirror + 0.75 * pow(clamp(1.0 - abs(dot(V, N)), 0.0, 1.0), 4.0);
          if (near > 0.0) {          // no two panes hang quite alike, and old glass ripples
            vec2 off = spotPane - 0.5 + (vec2(rfNoise(vWallUV.xz * 2.3 + spotPane * 40.0), rfNoise(vWallUV.xz * 1.9 + 9.0)) - 0.5) * 0.35;
            N = normalize(N + vec3(-N.z * off.x, off.y, N.x * off.x) * 0.07 * near);
          }
          vec3 r = reflect(V, N), low = pow(uGlassLow, vec3(2.2)) * 1.15, high = pow(uGlassHigh, vec3(2.2)) * 1.15;
          vec3 sky = mix(low, high, pow(clamp(r.y, 0.0, 1.0), 0.55));
          // houses and trees over the way stand in front of the lower sky, the ground below them
          vec2 way = r.xz / max(1e-4, length(r.xz)) * 9.0 + vWPos.xz * 0.02; float roofs = 0.13 - 0.006 * vWallUV.z; vec3 town = vec3(0.045, 0.047, 0.032);
          if (near > 0.0) {
            vec2 cl = r.xz / (0.12 + abs(r.y)); float cloud = smoothstep(0.52, 0.72, rfNoise(cl * 1.3 + 5.0) * 0.65 + rfNoise(cl * 3.1) * 0.35) * smoothstep(0.02, 0.2, r.y);
            sky = mix(sky, vec3(0.72, 0.74, 0.76) * max(0.25, dot(low, vec3(0.34)) * 1.6), cloud * 0.75 * near);
            float row = atan(r.z, r.x) * 6.5 + dot(vWPos.xz, vec2(0.02, 0.013)), plot = floor(row), part = abs(fract(row) * 2.0 - 1.0), sort = rfNoise(vec2(plot * 3.7, 2.3));
            float crown = 0.085 * sqrt(max(0.0, 1.0 - part * part)) + 0.035 * rfNoise(vec2(row * 14.0, 7.0)), gable = 0.045 * min(1.0, (1.0 - part) * 1.6);
            roofs = mix(roofs, 0.045 + 0.075 * rfNoise(vec2(plot * 5.1, 9.7)) + (sort > 0.52 ? crown : gable), near);          // a row of roofs and trees, no hills
            town = mix(town, mix(vec3(0.060, 0.050, 0.040), vec3(0.030, 0.045, 0.022), step(0.52, sort)) * (0.7 + 0.6 * rfNoise(way * 5.0 + r.y * 30.0)), near);
          }
          sky = mix(sky, mix(vec3(0.075, 0.078, 0.07), town, smoothstep(-0.12, -0.02, r.y)), 1.0 - smoothstep(roofs - 0.012, roofs + 0.012, r.y));
          totalEmissiveRadiance += (sky * f * (1.0 - 0.96 * uNight) + spotLamp * 0.7 * uNight) * spotWinGlass;
        }`);
  };
}

// ---------- lattice pylon & wood pole geometry builders

function addStrut(pos, norm, a, b, r) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) return;
  const ux = dx / len, uy = dy / len, uz = dz / len;
  // Pick an orthonormal basis (p, q) perpendicular to u
  let px, py, pz;
  if (Math.abs(uy) < 0.9) {
    px = uz; py = 0; pz = -ux;
  } else {
    px = 1; py = 0; pz = 0;
  }
  const pl = Math.hypot(px, py, pz) || 1;
  px = (px / pl) * r; py = (py / pl) * r; pz = (pz / pl) * r;
  const qx = (uy * pz - uz * py) / r * r;
  const qy = (uz * px - ux * pz) / r * r;
  const qz = (ux * py - uy * px) / r * r;

  const corners = [
    [px + qx, py + qy, pz + qz],
    [-px + qx, -py + qy, -pz + qz],
    [-px - qx, -py - qy, -pz - qz],
    [px - qx, py - qy, pz - qz],
  ];
  const faceN = [
    [qx / r, qy / r, qz / r],
    [-px / r, -py / r, -pz / r],
    [-qx / r, -qy / r, -qz / r],
    [px / r, py / r, pz / r],
  ];

  for (let f = 0; f < 4; f++) {
    const c0 = corners[f], c1 = corners[(f + 1) % 4], fn = faceN[f];
    const a0 = [a[0] + c0[0], a[1] + c0[1], a[2] + c0[2]];
    const a1 = [a[0] + c1[0], a[1] + c1[1], a[2] + c1[2]];
    const b1 = [b[0] + c1[0], b[1] + c1[1], b[2] + c1[2]];
    const b0 = [b[0] + c0[0], b[1] + c0[1], b[2] + c0[2]];
    pos.push(
      a0[0], a0[1], a0[2], a1[0], a1[1], a1[2], b1[0], b1[1], b1[2],
      a0[0], a0[1], a0[2], b1[0], b1[1], b1[2], b0[0], b0[1], b0[2],
    );
    for (let k = 0; k < 6; k++) norm.push(fn[0], fn[1], fn[2]);
  }
}

// Unit-height lattice transmission pylon (y = -0.05..1.0): wire travel along +X, cross-arms along +-Z.
function makePylonGeometry(legacy) {
  const pos = [], norm = [];
  const ringPts = (lv) => [
    [-lv.w, lv.y, -lv.w],
    [lv.w, lv.y, -lv.w],
    [lv.w, lv.y, lv.w],
    [-lv.w, lv.y, lv.w],
  ];

  const rings = PYLON_LEVELS.map(ringPts);
  const peak = [0, 1.0, 0];

  // 4 corner legs + bay rings + X-bracing
  for (let li = 0; li < rings.length - 1; li++) {
    const r0 = rings[li], r1 = rings[li + 1];
    const legR = li < 4 ? 0.0056 : 0.0044;
    const brR = 0.0026;
    for (let c = 0; c < 4; c++) {
      const nc = (c + 1) % 4;
      addStrut(pos, norm, r0[c], r1[c], legR);
      if (li > 0) {
        addStrut(pos, norm, r0[c], r0[nc], brR);
        addStrut(pos, norm, r0[c], r1[nc], brR);
        addStrut(pos, norm, r0[nc], r1[c], brR);
      }
    }
  }
  // Top ring + spire to earth-wire peak
  const topR = rings[rings.length - 1];
  for (let c = 0; c < 4; c++) {
    addStrut(pos, norm, topR[c], topR[(c + 1) % 4], 0.0026);
    addStrut(pos, norm, topR[c], peak, 0.0044);
  }

  // 3 pairs of cross-arms sticking out along +-Z (perpendicular to +X wire travel)
  const arms = [
    { y: 0.64, w: 0.023, span: 0.12, tieY: 0.69 },
    { y: 0.77, w: 0.020, span: 0.15, tieY: 0.82 },
    { y: 0.89, w: 0.016, span: 0.12, tieY: 0.94 },
  ];
  for (const arm of legacy ? arms : []) {
    for (const s of [-1, 1]) {
      const tip = [0, arm.y, s * arm.span];
      addStrut(pos, norm, [-arm.w, arm.y, s * arm.w], tip, 0.004);
      addStrut(pos, norm, [arm.w, arm.y, s * arm.w], tip, 0.004);
      addStrut(pos, norm, [0, arm.tieY, s * arm.w * 0.85], tip, 0.0035);
      // Hanging insulator string at tip
      addStrut(pos, norm, tip, [0, arm.y - 0.045, s * arm.span], 0.004);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.computeBoundingSphere();
  return geo;
}

// Unit-height wood power pole (scaled X/Z by ~max(0.8, h*0.1), Y by h): cross-arm along +-Z.
function makeWoodPoleGeometry(legacy) {
  const pos = [], norm = [];
  // Main upright timber pole
  addStrut(pos, norm, [0, -0.06, 0], [0, 1.0, 0], 0.14);
  if (legacy) {
    // Horizontal cross-arm along +-Z
    addStrut(pos, norm, [0, 0.93, -1.6], [0, 0.93, 1.6], 0.09);
    // Two diagonal braces
    addStrut(pos, norm, [0, 0.83, 0], [0, 0.93, 0.85], 0.05);
    addStrut(pos, norm, [0, 0.83, 0], [0, 0.93, -0.85], 0.05);
    // Three insulator pins
    for (const z of [-1.4, 0, 1.4]) {
      addStrut(pos, norm, [0, 0.93, z], [0, 0.985, z], 0.06);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.computeBoundingSphere();
  return geo;
}

// ---------- main scene mesh builder

export function buildSceneMeshes(sceneData, { n, res, half, groundAt, groundMinAlongWall, resolution, street = null }) {
  const group = new THREE.Group();
  const losMeshes = [];
  const fadeUniforms = {
    uFadeIds: { value: new Float32Array(MAX_BLD_FADES).fill(-1) },
    uFadeAlphas: { value: new Float32Array(MAX_BLD_FADES).fill(1) },
    uHasFades: { value: 0 },
    uSatMode: { value: 0 },
  };

  let roofMesh = null, roofGhostMesh = null, roofMat = null, roofGhostMat = null;
  let wallMesh = null, wallGhostMesh = null, wallMat = null, wallGhostMat = null;
  let wallGeo = null, wallMeta = [];
  let collider = null;

  // 1. Buildings (merged roofs + merged walls + shared-geometry transparent fade ghosts)
  if (sceneData.hasBuildings && sceneData.b.length) {
    const roofData = buildRoofArrays(sceneData.b, { n, res, half });
    const wallData = buildWallArrays(sceneData.b, groundMinAlongWall, { n, res, half, street });
    wallMeta = wallData.wallMeta;
    collider = buildBuildingCollider(roofData, wallData, sceneData.b.length);

    if (roofData.vertexCount > 0) {
      const rGeo = new THREE.BufferGeometry();
      rGeo.setAttribute('position', new THREE.BufferAttribute(roofData.position, 3));
      rGeo.setAttribute('normal', new THREE.BufferAttribute(roofData.normal, 3));
      rGeo.setAttribute('color', new THREE.BufferAttribute(roofData.color, 3));
      rGeo.setAttribute('uv', new THREE.BufferAttribute(roofData.uv, 2));
      rGeo.setAttribute('aBldId', new THREE.BufferAttribute(roofData.aBldId, 1));
      rGeo.setAttribute('aRoofKind', new THREE.BufferAttribute(roofData.aRoofKind, 1));
      rGeo.setAttribute('aRibCoord', new THREE.BufferAttribute(roofData.aRibCoord, 1));
      rGeo.computeBoundingSphere();

      roofMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.84, metalness: 0.04 });
      patchRoofMaterial(roofMat, fadeUniforms, false);
      roofMesh = new THREE.Mesh(rGeo, roofMat);
      roofMesh.castShadow = true;
      roofMesh.receiveShadow = true;
      group.add(roofMesh);

      roofGhostMat = new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.84, metalness: 0.04, transparent: true, depthWrite: false,
      });
      patchRoofMaterial(roofGhostMat, fadeUniforms, true);
      roofGhostMesh = new THREE.Mesh(rGeo, roofGhostMat);
      roofGhostMesh.visible = false;
      roofGhostMesh.renderOrder = 2;
      group.add(roofGhostMesh);
    }

    if (wallData.vertexCount > 0) {
      wallGeo = new THREE.BufferGeometry();
      wallGeo.setAttribute('position', new THREE.BufferAttribute(wallData.position, 3));
      wallGeo.setAttribute('normal', new THREE.BufferAttribute(wallData.normal, 3));
      wallGeo.setAttribute('color', new THREE.BufferAttribute(wallData.color, 3));
      wallGeo.setAttribute('aWallUV', new THREE.BufferAttribute(wallData.aWallUV, 4));
      wallGeo.setAttribute('aWallStyle', new THREE.BufferAttribute(wallData.aWallStyle, 4));
      wallGeo.setAttribute('aBldId', new THREE.BufferAttribute(wallData.aBldId, 1));
      wallGeo.computeBoundingSphere();

      wallMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.04 });
      patchWallMaterial(wallMat, fadeUniforms, false);
      wallMesh = new THREE.Mesh(wallGeo, wallMat);
      wallMesh.castShadow = true;
      wallMesh.receiveShadow = true;
      group.add(wallMesh);

      wallGhostMat = new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.88, metalness: 0.04, transparent: true, depthWrite: false,
      });
      patchWallMaterial(wallGhostMat, fadeUniforms, true);
      wallGhostMesh = new THREE.Mesh(wallGeo, wallGhostMat);
      wallGhostMesh.visible = false;
      wallGhostMesh.renderOrder = 2;
      group.add(wallGhostMesh);
    }
  }

  // 2. Power (pylons, wood poles, fat LineSegments2 wires + hazard halo)
  const lineMats = [];
  let pylonMat = null, woodPoleMat = null;
  let solidCoreMat = null, solidHalo = null;
  let estCoreMat = null, estHalo = null;
  const resVec = new THREE.Vector2(resolution?.x || 800, resolution?.y || 600);

  if (sceneData.hasPower) {
    const towers = sceneData.power.towers.filter((t) => t.k === 'tower');
    const woodPoles = sceneData.power.towers.filter((t) => t.k === 'pole');
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), eul = new THREE.Euler();
    const pos = new THREE.Vector3(), sc = new THREE.Vector3();

    // One batch of uprights per shape and one mesh for all fitted arms.
    function supports(items, material, lattice) {
      for (const legacy of [true, false]) {
        const batch = items.filter((t) => Boolean(t.arms) !== legacy);
        if (!batch.length) continue;
        const geo = lattice ? makePylonGeometry(legacy) : makeWoodPoleGeometry(legacy);
        const inst = new THREE.InstancedMesh(geo, material, batch.length);
        batch.forEach((t, idx) => {
          pos.set(t.x, t.y, t.z);
          eul.set(0, -t.a, 0);
          q.setFromEuler(eul);
          const xz = lattice ? t.h : Math.max(0.8, t.h * 0.1);
          sc.set(xz, t.h, xz);
          inst.setMatrixAt(idx, m.compose(pos, q, sc));
        });
        inst.castShadow = true;
        inst.computeBoundingSphere();
        group.add(inst);
        if (lattice) losMeshes.push(inst);
      }
      const vertices = [], normals = [];
      for (const t of items) for (const [a, b] of powerArms(t)) {
        addStrut(vertices, normals, a, b, lattice ? Math.max(0.05, t.h * 0.0022) : 0.06);
      }
      if (vertices.length) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
        geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
        const mesh = new THREE.Mesh(geo, material);
        mesh.castShadow = true;
        group.add(mesh);
        if (lattice) losMeshes.push(mesh);
      }
    }

    if (towers.length) {
      pylonMat = new THREE.MeshStandardMaterial({
        color: HAZARD_HEX, emissive: HAZARD_HEX, emissiveIntensity: 0.45, roughness: 0.55, metalness: 0.35,
      });
      supports(towers, pylonMat, true);
    }
    if (woodPoles.length) {
      woodPoleMat = new THREE.MeshStandardMaterial({
        color: HAZARD_HEX, emissive: HAZARD_HEX, emissiveIntensity: 0.38, roughness: 0.85, metalness: 0.05,
      });
      supports(woodPoles, woodPoleMat, false);
    }

    const segs = buildCableSegments(sceneData.power.cables);
    if (segs.solidPositions.length) {
      const geo = new LineSegmentsGeometry().setPositions(segs.solidPositions);
      solidCoreMat = new LineMaterial({
        color: HAZARD_HEX, linewidth: 2.4, worldUnits: false, resolution: resVec.clone(),
      });
      const haloMat = new LineMaterial({
        color: HAZARD_HEX, linewidth: 7.5, worldUnits: false, transparent: true, opacity: 0.34,
        depthWrite: false, resolution: resVec.clone(),
      });
      lineMats.push(solidCoreMat, haloMat);
      const core = new LineSegments2(geo, solidCoreMat);
      solidHalo = new LineSegments2(geo, haloMat);
      solidHalo.renderOrder = 1;
      group.add(solidHalo, core);
    }

    if (segs.estPositions.length) {
      const geo = new LineSegmentsGeometry().setPositions(segs.estPositions);
      const distBuf = new THREE.InstancedInterleavedBuffer(segs.estDistances, 2, 1);
      geo.setAttribute('instanceDistanceStart', new THREE.InterleavedBufferAttribute(distBuf, 1, 0));
      geo.setAttribute('instanceDistanceEnd', new THREE.InterleavedBufferAttribute(distBuf, 1, 1));

      estCoreMat = new LineMaterial({
        color: HAZARD_HEX, linewidth: 2.4, worldUnits: false, dashed: true,
        dashSize: 4.5, gapSize: 3.0, dashScale: 1, resolution: resVec.clone(),
      });
      const haloMat = new LineMaterial({
        color: HAZARD_HEX, linewidth: 7.5, worldUnits: false, dashed: true,
        dashSize: 4.5, gapSize: 3.0, dashScale: 1, transparent: true, opacity: 0.32,
        depthWrite: false, resolution: resVec.clone(),
      });
      lineMats.push(estCoreMat, haloMat);
      const core = new LineSegments2(geo, estCoreMat);
      estHalo = new LineSegments2(geo, haloMat);
      estHalo.renderOrder = 1;
      group.add(estHalo, core);
    }
  }

  let leafy = null;
  // 3. Barriers (walls stone, fences posts+rails, hedges lumpy green strip)
  if ((sceneData.hasBarriers && sceneData.bar.length) || sceneData.garden?.length) {
    const bars = buildBarrierArrays(lowWalls([...sceneData.bar, ...sceneData.garden], sceneData.br, groundAt), groundAt);
    leafy = bars.leafy;
    const addBarMesh = (data, matOpts, dress = (m) => m) => {
      if (!data.vertexCount) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(data.position, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(data.normal, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(data.color, 3));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, dress(new THREE.MeshStandardMaterial({ vertexColors: true, ...matOpts })));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      losMeshes.push(mesh);
    };
    addBarMesh(bars.stone, { roughness: 0.92, metalness: 0.02 }, (m) => patchBarrierMaterial(m, false));
    addBarMesh(bars.fence, { roughness: 0.85, metalness: 0.12 });
    if (bars.panel.vertexCount) {          // see-through: neither shadow nor line of sight stops at it
      const geo = new THREE.BufferGeometry();
      for (const k of ['position', 'normal', 'color']) geo.setAttribute(k, new THREE.BufferAttribute(bars.panel[k], 3));
      const o = new THREE.Mesh(geo, panelMaterial()); o.receiveShadow = true; group.add(o);
    }
    addBarMesh(bars.hedge, { roughness: 0.9, metalness: 0.0, flatShading: true }, (m) => patchBarrierMaterial(m, true));
  }

  // 3b. Bridges: smooth decks (satellite picture on top), sides and parapets, arches, piers
  let deckMat = null;
  // satellite pictures lean: what they show at a high deck's place is the river beside it, so those stay plain
  const high = (r) => {
    const up = [];
    for (let q = 0; q < r.v.length; q += 3) up.push(r.v[q + 1] - groundAt(r.v[q], r.v[q + 2]));
    return up.sort((a, b) => a - b)[up.length >> 1] > PLAIN_DECK_M;
  };
  const kind = (r) => (r.k === 'deck' && high(r) ? 'plain' : r.k);
  for (const [k, look] of Object.entries(BRIDGE_LOOK)) {
    const parts = (sceneData.br || []).filter((r) => kind(r) === k);
    if (!parts.length) continue;
    const data = buildBridgeArrays(parts, { n, res, half }), geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.position, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(data.normal, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(data.uv, 2));
    geo.computeBoundingSphere();
    const mat = patchBridgeMaterial(new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, ...look }), k);
    if (k === 'deck') deckMat = mat;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    losMeshes.push(mesh);
  }

  // 4. Poles (thin instanced cylinders)
  if (sceneData.hasPoles && sceneData.poles.length) {
    const poleGeo = new THREE.CylinderGeometry(0.85, 1.0, 1, 6);
    poleGeo.translate(0, 0.5, 0);
    const poleMat = new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0.3 });
    const inst = new THREE.InstancedMesh(poleGeo, poleMat, sceneData.poles.length);
    const m = new THREE.Matrix4(), c = new THREE.Color();
    sceneData.poles.forEach((pl, idx) => {
      const st = POLE_STYLE[pl.k] || POLE_STYLE.lamp;
      const g = groundAt(pl.x, pl.z);
      m.makeScale(st.r, pl.h + 0.4, st.r);
      m.setPosition(pl.x, g - 0.4, pl.z);
      inst.setMatrixAt(idx, m);
      inst.setColorAt(idx, c.setHex(st.hex));
    });
    inst.castShadow = sceneData.poles.length <= 200;
    inst.computeBoundingSphere();
    group.add(inst);
    losMeshes.push(inst);
  }

  // ---------- runtime controls

  // Per-building fade tracking for see-through occluders
  const activeFades = []; // [{ id, alpha, seen }]
  const _dir = new THREE.Vector3();

  const syncFadeUniforms = () => {
    const ids = fadeUniforms.uFadeIds.value;
    const alphas = fadeUniforms.uFadeAlphas.value;
    let anyGhost = false;
    for (let i = 0; i < MAX_BLD_FADES; i++) {
      if (i < activeFades.length) {
        ids[i] = activeFades[i].id;
        alphas[i] = activeFades[i].alpha;
        if (activeFades[i].alpha < 0.995) anyGhost = true;
      } else {
        ids[i] = -1;
        alphas[i] = 1;
      }
    }
    fadeUniforms.uHasFades.value = anyGhost ? 1 : 0;
    if (roofGhostMesh) roofGhostMesh.visible = anyGhost;
    if (wallGhostMesh) wallGhostMesh.visible = anyGhost;
  };

  function updateBuildingFades(camPos, quadPos, dt, near = 0.05) {
    if (!collider || !collider.count) return false;
    _dir.subVectors(quadPos, camPos);
    const dist = _dir.length();
    const far = dist - 0.6;
    for (let i = 0; i < activeFades.length; i++) activeFades[i].seen = false;

    let hitAny = false;
    if (far > near) {
      _dir.divideScalar(dist);
      const hitIds = rayHitsBuildings(camPos, _dir, near, far, collider);
      if (hitIds.length) {
        hitAny = true;
        for (const id of hitIds) {
          let entry = activeFades.find((e) => e.id === id);
          if (entry) {
            entry.seen = true;
          } else if (activeFades.length < MAX_BLD_FADES) {
            activeFades.push({ id, alpha: 1, seen: true });
          }
        }
      }
    }

    if (!activeFades.length) return hitAny;
    for (let i = activeFades.length - 1; i >= 0; i--) {
      const e = activeFades[i];
      e.alpha = occluderFadeStep(e.alpha, e.seen, dt);
      if (!e.seen && e.alpha >= 0.995) activeFades.splice(i, 1);
    }
    syncFadeUniforms();
    return hitAny;
  }

  function resetBuildingFades() {
    if (!activeFades.length && fadeUniforms.uHasFades.value === 0) return;
    activeFades.length = 0;
    syncFadeUniforms();
  }

  // A sharper picture need not recolour every wall.
  function setSatMap(map) {
    fadeUniforms.uSatMode.value = map ? 1 : 0;
    for (const m of [deckMat, roofMat, roofGhostMat]) if (m) {
      if (!!m.map !== !!map) m.needsUpdate = true;
      m.map = map;
      if (m === deckMat) m.color.set(map ? 0xffffff : BRIDGE_LOOK.deck.color);
      else m.vertexColors = !map;
    }
  }

  function setSatMode(sat, on) {
    setSatMap(on && sat ? sat.texture : null);
    // Walls keep their material tinted subtly by the satellite roof colour
    if (wallGeo && wallMeta.length) {
      const colAttr = wallGeo.attributes.color;
      const arr = colAttr.array;
      for (const wm of wallMeta) {
        let [sr, sg, sb] = wm.baseSrgb;
        if (on && sat) {
          const [rr, rg, rb] = sat.sampleRGB(wm.u, wm.v);
          sr = sr * 0.72 + rr * 0.28;
          sg = sg * 0.72 + rg * 0.28;
          sb = sb * 0.72 + rb * 0.28;
        }
        const lr = srgbToLinear(sr), lg = srgbToLinear(sg), lb = srgbToLinear(sb);
        for (let v = wm.startVert; v < wm.endVert; v++) {
          arr[v * 3] = lr;
          arr[v * 3 + 1] = lg;
          arr[v * 3 + 2] = lb;
        }
      }
      colAttr.needsUpdate = true;
    }
  }

  function setHazards(on) {
    if (pylonMat) {
      pylonMat.color.setHex(on ? HAZARD_HEX : NATURAL_PYLON_HEX);
      pylonMat.emissive.setHex(on ? HAZARD_HEX : 0x000000);
      pylonMat.emissiveIntensity = on ? 0.45 : 0;
    }
    if (woodPoleMat) {
      woodPoleMat.color.setHex(on ? HAZARD_HEX : NATURAL_WOOD_HEX);
      woodPoleMat.emissive.setHex(on ? HAZARD_HEX : 0x000000);
      woodPoleMat.emissiveIntensity = on ? 0.38 : 0;
    }
    if (solidCoreMat) {
      solidCoreMat.color.setHex(on ? HAZARD_HEX : NATURAL_WIRE_HEX);
      solidCoreMat.linewidth = on ? 2.4 : 1.8;
    }
    if (solidHalo) solidHalo.visible = Boolean(on);
    if (estCoreMat) {
      estCoreMat.color.setHex(on ? HAZARD_HEX : NATURAL_WIRE_HEX);
      estCoreMat.linewidth = on ? 2.4 : 1.8;
    }
    if (estHalo) estHalo.visible = Boolean(on);
  }

  function setResolution(w, h) {
    if (!(w > 0 && h > 0)) return;
    for (const mat of lineMats) mat.resolution.set(w, h);
  }

  return {
    group,
    leafy,          // rows of hedge (buildBarrierArrays)
    losMeshes,
    roofMesh,
    roofGhostMesh,
    wallMesh,
    wallGhostMesh,
    hasPower: sceneData.hasPower,
    setSatMode, setSatMap,
    setHazards,
    setResolution,
    updateBuildingFades,
    resetBuildingFades,
  };
}
