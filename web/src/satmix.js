// How much of the satellite picture shows, over a painted version of the same place: the dial in the 3D view and in the
// simulator. One set of uniforms for everything the picture is laid on (terraindetail.js, scenemesh.js).
// Painted: inside a spot the ground made from the laser's brightness where there is one (ground/<preview>.webp);
// everywhere else clean grass, tarmac and earth, told apart by the picture's own colour. Roofs: slate, tile, felt, metal.
import * as THREE from 'three';

const KEY = 'fpvspots:satmix';
const none = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
none.needsUpdate = true;

export const uSat = { value: 1 };
/** Simulator only: how much of it is left right in front of you (the rest is painted), and how far the photo's own shadows are lifted */
export const uSatNear = { value: 1 };
export const uLift = { value: 0 };
/** Red the picture has lost, a dot a square (sim/cast.js); far: the hills behind all squares have one value */
const even = new THREE.DataTexture(new Uint8Array(4), 1, 1); even.needsUpdate = true;
export const uCast = { value: even }, uCastAt = { value: new THREE.Vector3() }, uCastFar = { value: new THREE.Vector2() };
export const noCast = () => { uCast.value = even; uCastFar.value.set(0, 0); };
export function simPicture(on, near = true) { uSatNear.value = on && near ? 0.15 : 1; uLift.value = on ? 1 : 0; }
let made = none;          // handed to the card only once some of it shows
export const uPaint = { get value() { return uSat.value * uSatNear.value < 0.995 ? made : none; } };
export const uPaintAt = { value: new THREE.Vector2(0, 0) };      // half the painted square's side; 1 = there is one

export const cleanMix = (v) => (v === null || v === '' || !Number.isFinite(Number(v)) ? 1 : Math.min(1, Math.max(0, Number(v))));
export function setSatMix(v) {
  uSat.value = cleanMix(v);
  try { localStorage.setItem(KEY, String(uSat.value)); } catch { /* not remembered */ }
  return uSat.value;
}
try { uSat.value = cleanMix(localStorage.getItem(KEY)); } catch { /* all of it */ }

export function setPaint(tex, half) { made = tex || none; uPaintAt.value.set(half || 0, tex ? 1 : 0); }
export function dropPaint(tex) { if (made === tex) setPaint(null); }
/** For the ground: where the material wears the painted picture itself (the plain view), the dial has no say */
export const satUniforms = (sh, mat) => Object.assign(sh.uniforms, { uSat: { get value() { return mat.map?.userData?.painted ? 1 : uSat.value; } }, uSatNear, uLift, uCast, uCastAt, uCastFar, uPaint, uPaintAt });

/** The picture averaged over some metres, whatever the angle and distance. mapUv, pos: a varying each, with their derivatives. */
const WIDE = /* glsl */`
vec3 satWide(sampler2D m, vec2 uv, vec2 ux, vec2 uy, vec3 px, vec3 py, float metres) {
  vec2 tex = vec2(textureSize(m, 0));
  float grow = metres * max(length(ux * tex), length(uy * tex)) / max(1e-5, max(length(px), length(py)));
  return textureGrad(m, uv, vec2(grow / tex.x, 0.0), vec2(0.0, grow / tex.y)).rgb;
}
`;
export const LIFT = /* glsl */`
uniform sampler2D uCast; uniform vec3 uCastAt; uniform vec2 uCastFar;
vec2 castAt(vec2 p) { return textureLod(uCast, uCastAt.xy + vec2(p.x, -p.y) * uCastAt.z, 0.0).rg * 0.2; }
// Some pictures are short of red, most of all in the dark. k: by how much there (redMissing in sim/cast.js)
vec3 satCast(vec3 c, vec2 k) {
  float g = pow(max(c.g, 0.0), 0.4545), add = (g < 0.45 ? mix(k.x, k.y, max(0.0, (g - 0.2) / 0.25)) : k.y * max(0.0, 1.0 - (g - 0.45) / 0.3)) * min(1.0, g / 0.12) * uLift;
  return add > 0.0005 ? vec3(pow(pow(max(c.r, 0.0), 0.4545) + add, 2.2), c.gb) : c;
}
// Where there are few roads to measure that by (harbours, dunes) it still shows: no turf, mud or stone has less red than green AND blue.
// A strong blue is paint, and stays. unTeal in sim/cast.js does the same
vec3 satTeal(vec3 c) {
  float lo = min(c.g, c.b), k = uLift * smoothstep(0.04, 0.25, (lo - c.r) / (dot(c, vec3(0.3, 0.55, 0.15)) + 0.01)) * (1.0 - smoothstep(1.45, 1.9, c.b / max(c.g, 0.001)));
  return mix(c, vec3(lo * 1.1, c.g, lo * 0.85), k);
}
// The photo has its own shadows, cast by another sun at another hour, and ours fall on top of them: bring its darkest
// parts back up and take the sky's blue out. l: how dark it is over a metre or two, so that what's drawn there stays sharp
vec3 satLift(vec3 c, float l) {
  float dark = (1.0 - smoothstep(0.028, 0.085, l)) * uLift;
  c *= mix(vec3(1.0), vec3(1.10, 1.03, 0.80) * clamp(0.082 / max(l, 0.01), 1.0, 3.4), dark);
  return c / (1.0 + uLift * 1.5 * max(0.0, l - 0.26));          // and the burnt-out parts back down
}
`;
export const SAT_GROUND = /* glsl */`
uniform float uSat, uSatNear, uLift; uniform sampler2D uPaint; uniform vec2 uPaintAt;
${WIDE}${LIFT}
float gPave = 0.0, gYard = 0.0;          // how much of it is paving, for the joints; how much a yard
// yard: how near a building it is. Bare ground there is paved, not earth
vec3 satGround(vec3 a, vec2 p, vec2 px, vec2 py, float yard) {
  float l = max(0.004, dot(a, vec3(0.3, 0.55, 0.15))), hi = max(a.r, max(a.g, a.b)), lo = min(a.r, min(a.g, a.b));
  float green = smoothstep(0.03, 0.2, (a.g - max(a.r, a.b) * 0.92) / l), dry = smoothstep(0.2, 0.45, (hi - lo) / (hi + 0.01)) * (1.0 - green);
  vec3 c = mix(vec3(0.122, 0.127, 0.134), vec3(0.300, 0.232, 0.120), dry);
  c = mix(c, vec3(0.168, 0.268, 0.078), green) * clamp(pow(l / 0.14, 0.35), 0.62, 1.35);
  if (uPaintAt.y > 0.5) {
    vec2 u = vec2(p.x, -p.y) / (2.0 * uPaintAt.x);
    vec3 made = textureGrad(uPaint, u + 0.5, vec2(px.x, -px.y) / (2.0 * uPaintAt.x), vec2(py.x, -py.y) / (2.0 * uPaintAt.x)).rgb;
    // water in the painting: the real water has a surface of its own over it, and where it hasn't the tide is out
    made = mix(made, vec3(0.150, 0.131, 0.098) * (0.72 + 2.2 * made.g), smoothstep(1.5, 1.9, made.g / max(made.r, 0.004)) * smoothstep(1.0, 1.15, made.b / max(made.g, 0.004)));
    float in1 = 1.0 - smoothstep(uPaintAt.x - 6.0, uPaintAt.x - 0.5, max(abs(p.x), abs(p.y)));      // no line where the painting stops
    // the painting takes everything the map is silent about for grass: a paved yard in full light says otherwise
    float lawn = smoothstep(0.05, 0.15, (made.g - max(made.r, made.b) * 0.92) / max(0.004, dot(made, vec3(0.3, 0.55, 0.15))));
    c = mix(c, made, in1 * (1.0 - lawn * (1.0 - green) * smoothstep(0.035, 0.09, l)));
  }
  gYard = yard; gPave = yard * (1.0 - green) * max(dry * smoothstep(0.05, 0.10, l), smoothstep(0.17, 0.27, l));
  c = mix(c, vec3(0.262, 0.252, 0.232) * mix(vec3(1.0), a / l, 0.35) * clamp(pow(l / 0.17, 0.4), 0.7, 1.3), gPave);
  // grass is as lush or as dry as the picture has it, and keeps more of its light and dark: one green for all is a carpet
  float leaf = uLift * green * smoothstep(0.05, 0.15, (c.g - max(c.r, c.b) * 0.92) / max(0.004, dot(c, vec3(0.3, 0.55, 0.15))));
  float straw = smoothstep(0.78, 1.06, a.r / max(0.004, a.g));
  c *= mix(vec3(1.0), mix(vec3(0.80, 0.90, 0.86), vec3(1.42, 1.06, 1.10), straw) * clamp(pow(l / 0.13, 0.3), 0.75, 1.25), leaf);
  return c;
}
`;
export const SAT_ROOF = /* glsl */`
uniform float uSat, uSatNear, uLift;
${WIDE}${LIFT}
vec3 satRoof(vec3 a, float kind, float slope) {
  float l = max(0.004, dot(a, vec3(0.3, 0.55, 0.15))), warm = smoothstep(1.2, 1.7, a.r / max(0.004, a.b));
  vec3 c = slope < 0.12 ? vec3(0.225, 0.225, 0.22) : mix(vec3(0.105, 0.112, 0.124), vec3(0.215, 0.095, 0.062), warm);
  if (kind > 2.5) return a;          // a rock: grass and stone, as the picture has it
  if (kind > 0.5 && kind < 1.5) c = vec3(0.30, 0.32, 0.335);
  return c * clamp(pow(l / 0.16, 0.35), 0.65, 1.35);
}
`;

const step = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** What the ground right in front of you is drawn in where the photo has [r, g, b] (screen values): as satGround and satLift above, for
 * grass standing on it. Linear light into `out`; null where it isn't grass */
export function grassColour([r, g, b], out) {
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), k = uLift.value;
  let R = lin(r), G = lin(g), B = lin(b);
  const l0 = 0.3 * R + 0.55 * G + 0.15 * B, dark = (1 - step(0.028, 0.085, l0)) * k, up = Math.min(3.4, Math.max(1, 0.082 / Math.max(l0, 0.01)));
  R *= 1 + dark * (1.1 * up - 1); G *= 1 + dark * (1.03 * up - 1); B *= 1 + dark * (0.8 * up - 1);
  const l = Math.max(0.004, 0.3 * R + 0.55 * G + 0.15 * B), green = step(0.03, 0.2, (G - Math.max(R, B) * 0.92) / l);
  if (green < 0.3) return null;
  const lit = Math.min(1.35, Math.max(0.62, (l / 0.14) ** 0.35)), straw = step(0.78, 1.06, R / G), deep = Math.min(1.25, Math.max(0.75, (l / 0.13) ** 0.3));
  const of = (p, q, s) => p * lit * (1 + k * ((q + (s - q) * straw) * deep - 1)), m = uSat.value * uSatNear.value;
  return out.setRGB(R * m + of(0.168, 0.8, 1.42) * (1 - m), G * m + of(0.268, 0.9, 1.06) * (1 - m), B * m + of(0.078, 0.86, 1.1) * (1 - m), THREE.LinearSRGBColorSpace);
}
