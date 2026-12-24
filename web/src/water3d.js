// 3D spot preview water as three.js geometry (used by preview3d.js)
import * as THREE from 'three';
import { waterArrays } from './waterarrays.js';

export { waterLevels, tideLevels, shoreBeyond, SURF_M } from './waterarrays.js';

export function waterGeometry(...a) {
  const w = waterArrays(...a);
  if (!w) return null;
  const geo = new THREE.BufferGeometry();
  for (const k of ['position', 'color', 'normal']) geo.setAttribute(k, new THREE.BufferAttribute(w[k], 3));
  geo.setAttribute('aShore', new THREE.BufferAttribute(w.aShore, 1));
  return geo;
}
