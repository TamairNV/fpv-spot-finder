// The light you fly in, beyond the sun's own place at some hour: what the sun, the sky, the haze and the clouds do together.
// Colours go to the sky shader as they are, which makes them stronger than they look here. Pure but for wear().
import * as THREE from 'three';
import { uNight } from '../scenemesh.js';

/** up: the sun's height, from: where it stands (degrees, clockwise from north). sun, fill: strength. glow: the sky round a low sun.
 * cover: 0 fair-weather clouds, 1 nothing but. haze: how thick the air is (the usual summer day has 1).
 * night: 1 = the moon in the sun's place, stars, and the lights are on (nightfall.js) */
export const SKIES = {
  golden: { name: 'Golden hour', up: 15, from: 282, sun: 0xffc98a, power: 2.75, disc: 0xffd9a0, zenith: 0x6a9acb, horizon: 0xe9cfa9, glow: 0xff9a3c, shine: 0.55, fill: 2.0, sky: 0xbfd4ee, ground: 0x9c8a66, cloud: 0xfff0dc, cover: 0.12, haze: 1.5 },
  sunset: { name: 'Sunset', up: 5.5, from: 306, sun: 0xff8a45, power: 2.5, disc: 0xffb36a, zenith: 0x6488ae, horizon: 0xcdb19c, glow: 0xff6a24, shine: 0.9, fill: 2.1, sky: 0xc2c3d6, ground: 0x9a8474, cloud: 0xdcbcaa, cover: 0.3, haze: 1.7 },
  mist: { name: 'Misty morning', up: 13, from: 82, sun: 0xffdcae, power: 2.0, disc: 0xffe6c4, zenith: 0x7fa3c4, horizon: 0xd9dcd6, glow: 0xffd9a4, shine: 0.45, fill: 2.1, sky: 0xd4dfe8, ground: 0x8f917f, cloud: 0xf3f1ea, cover: 0.0, haze: 9 },
  grey: { name: 'Overcast', up: 48, from: 200, sun: 0xe6ebf0, power: 0.55, disc: 0x000000, zenith: 0x8c97a3, horizon: 0xb9c1c8, glow: 0x000000, shine: 0, fill: 2.7, sky: 0xdfe6ec, ground: 0x868a80, cloud: 0xc3c9cf, cover: 1, haze: 2.6 },
  night: { name: 'Night', up: 38, from: 152, sun: 0x9fb6e6, power: 0.85, disc: 0xdfe6f2, zenith: 0x1c2a4c, horizon: 0x4a4c62, glow: 0x000000, shine: 0, fill: 1.25, sky: 0x6f86bd, ground: 0x34353f, cloud: 0x4d5670, cover: 0.06, haze: 1.3, night: 1 },
};

/** Unit vector to the sun: x east, y up, z south */
export function sunAt(up, from, out = new THREE.Vector3()) {
  const a = (up * Math.PI) / 180, b = (from * Math.PI) / 180;
  return out.set(Math.sin(b) * Math.cos(a), Math.sin(a), -Math.cos(b) * Math.cos(a));
}

export const HAZE = 2.3e-4;
const plain = new WeakMap();          // a spot on its own has the other sort of fog, from here to there
function haze(fog, k) {
  if (!fog) return;
  if (fog.isFogExp2) { fog.density = HAZE * k; return; }
  if (!plain.has(fog)) plain.set(fog, [fog.near, fog.far]);
  const [near, far] = plain.get(fog);
  fog.near = near / k; fog.far = far / Math.sqrt(k);
}

/** p: Preview3D. What it changes that p.setTime() doesn't put right by itself, bare() does */
export function wear(p, k) {
  const { sun, hemi, scene, skyUniforms: u } = p;
  sunAt(k.up, k.from, u.uSunDir.value);
  sun.position.copy(u.uSunDir.value).multiplyScalar(500);
  sun.color.set(k.sun); sun.intensity = k.power;
  u.uZenith.value.set(k.zenith); u.uHorizon.value.set(k.horizon);
  u.uSunColor.value.set(k.disc); u.uGlow.value.set(k.glow).multiplyScalar(k.shine);
  u.uCloudLit.value.set(k.cloud); u.uCover.value = k.cover; u.uThick.value = Math.min(1, (k.haze - 1) / 6);
  hemi.color.set(k.sky); hemi.intensity = k.fill; hemi.groundColor.set(k.ground);
  haze(scene.fog, k.haze);
  uNight.value = u.uStars.value = k.night || 0;
}

/** Back to the plain sky, before p.setTime() */
export function bare(p, ground = null) {
  const u = p.skyUniforms;
  u.uGlow.value.set(0, 0, 0); u.uCloudLit.value.setRGB(0.97, 0.97, 0.97); u.uCover.value = 0; u.uThick.value = 0;
  p.hemi.color.set(0xcfe6ff);
  if (ground !== null) p.hemi.groundColor.set(ground);
  haze(p.scene.fog, 1);
  uNight.value = u.uStars.value = 0;
}
