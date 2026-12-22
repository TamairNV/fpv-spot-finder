// Three.js mesh & material builder for scene3d files:
// - Merged buildings (one roof mesh + one wall mesh, plus shared-geometry transparent ghosts for fading)
// - Procedural antialiased windows shader (onBeforeCompile) + metal roof ribs + ruin weathering
// - Satellite texture mapping on roofs (shared texture, no copy) + roof-tinted walls
// - Instanced lattice pylons, wood power poles, fat LineSegments2 wires with hazard glow & dashed est
// - Ground-following stone walls, post+rail fences, lumpy flat-shaded hedges, and instanced poles
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import {
  buildRoofArrays,
  buildWallArrays,
  buildBarrierArrays,
  buildBridgeArrays,
  buildCableSegments,
  buildBuildingCollider,
  rayHitsBuildings,
  srgbToLinear,
} from './scene3d.js';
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

export function patchRoofMaterial(mat, uniforms, ghost) {
  mat.customProgramCacheKey = () => (ghost ? 'spotter-roof-ghost' : 'spotter-roof-opaque');
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uFadeIds = uniforms.uFadeIds;
    sh.uniforms.uFadeAlphas = uniforms.uFadeAlphas;
    sh.uniforms.uHasFades = uniforms.uHasFades;
    sh.uniforms.uSatMode = uniforms.uSatMode;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aBldId;
        attribute float aRoofKind;
        attribute float aRibCoord;
        varying float vBldId;
        varying float vRoofKind;
        varying float vRibCoord;
        varying vec3 vWPos;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vBldId = aBldId;
        vRoofKind = aRoofKind;
        vRibCoord = aRibCoord;
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);

    const fadeCheck = ghost
      ? 'float spotFa = spotBldFade(vBldId); if (spotFa >= 0.995) discard; diffuseColor.a *= spotFa;'
      : 'if (spotBldFade(vBldId) < 0.995) discard;';

    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        ${FADE_PARS}
        uniform float uSatMode;
        varying float vRoofKind;
        varying float vRibCoord;
        varying vec3 vWPos;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${fadeCheck}
        float spotRibPh = vRibCoord / 0.60;
        float spotRibFw = fwidth(spotRibPh);
        if (uSatMode < 0.5) {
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
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aBldId;
        attribute vec4 aWallUV;
        attribute vec4 aWallStyle;
        varying float vBldId;
        varying vec4 vWallUV;
        varying vec4 vWallStyle;
        varying vec3 vWPos;`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vBldId = aBldId;
        vWallUV = aWallUV;
        vWallStyle = aWallStyle;
        vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);

    const fadeCheck = ghost
      ? 'float spotFa = spotBldFade(vBldId); if (spotFa >= 0.995) discard; diffuseColor.a *= spotFa;'
      : 'if (spotBldFade(vBldId) < 0.995) discard;';

    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        ${FADE_PARS}
        varying vec4 vWallUV;
        varying vec4 vWallStyle;
        varying vec3 vWPos;
        float spotWinHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${fadeCheck}
        float spotWinGlass = 0.0;
        {
          float u = vWallUV.x;
          float wallW = vWallUV.y;
          float h = vWallUV.z;
          float eaveH = vWallUV.w;
          float wMode = vWallStyle.x;
          float spacing = max(2.2, vWallStyle.y);
          float seed = floor(vWallStyle.z + 0.5);

          // Compute screen-space derivatives outside branches so 2x2 quads never artefact
          float fwU = max(fwidth(u), 0.004);
          float fwH = max(fwidth(h), 0.004);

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

          // Windows: none on walls < 3 m wide, none above the eave (gable triangles stay plain)
          if (wMode < 3.5 && wallW >= 3.0 && eaveH >= 2.2 && h >= 0.65 && h <= eaveH - 0.3) {
            float winMask = 0.0;
            float frameMask = 0.0;
            float wSeed = 0.5;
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
              float storeyH = 2.8;
              float rowF = (h - 0.15) / storeyH;
              float rowIdx = floor(rowF);
              float rowM = fract(rowF) * storeyH;
              if (rowIdx >= 0.0 && (rowIdx * storeyH + 2.30) <= eaveH - 0.20) {
                float isGlass = step(1.5, wMode) * (1.0 - isRuin);
                float marginX = mix(0.65, 0.40, isGlass);
                float nCols = max(1.0, floor((wallW - marginX * 2.0) / spacing));
                float colSpan = nCols * spacing;
                float uc = u - 0.5 * (wallW - colSpan);
                if (uc >= 0.0 && uc <= colSpan) {
                  float colIdx = floor(uc / spacing);
                  float colM = fract(uc / spacing) * spacing;
                  wSeed = spotWinHash(vec2(colIdx + seed * 3.1, rowIdx + seed * 7.3));

                  float wW = mix(min(1.18, spacing * 0.42), spacing * 0.76, isGlass);
                  float winCY = mix(1.52, 1.44, isGlass);
                  float winHH = mix(0.66, 0.88, isGlass);

                  // Ruin: broken/dark irregular openings, ~35% missing/walled-up
                  float keep = 1.0;
                  if (isRuin > 0.5) {
                    keep = step(0.35, wSeed);
                    winHH *= (0.72 + 0.35 * fract(wSeed * 13.7));
                    winCY += (fract(wSeed * 7.1) - 0.5) * 0.14;
                  }

                  float dx = abs(colM - spacing * 0.5) - wW * 0.5;
                  float dy = abs(rowM - winCY) - winHH;
                  float mx = 1.0 - smoothstep(-fwU, fwU, dx);
                  float my = 1.0 - smoothstep(-fwH, fwH, dy);
                  float distFade = (1.0 - smoothstep(0.26, 0.72, fwU / spacing)) * (1.0 - smoothstep(0.26, 0.72, fwH / storeyH));
                  float areaFrac = (wW / spacing) * (winHH * 2.0 / storeyH);
                  winMask = mix(areaFrac * 0.42, mx * my, distFade) * keep;

                  // Subtle sill trim up close on non-ruin windows
                  float sill = (1.0 - smoothstep(-fwU, fwU, dx - 0.07))
                    * (1.0 - smoothstep(-fwH, fwH, abs(rowM - (winCY - winHH - 0.055)) - 0.05)) * distFade;
                  frameMask = sill * (1.0 - isRuin) * (1.0 - isGlass) * keep;
                }
              }
            }

            if (winMask > 0.001) {
              vec3 glassCol = isRuin > 0.5
                ? vec3(0.014, 0.014, 0.015)
                : mix(vec3(0.045, 0.068, 0.098), vec3(0.085, 0.115, 0.145), wSeed);
              diffuseColor.rgb = mix(diffuseColor.rgb, glassCol, winMask * 0.88);
              spotWinGlass = winMask * (1.0 - isRuin);
            }
            if (frameMask > 0.001) {
              diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 1.18 + vec3(0.03), frameMask * 0.45);
            }
          }
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.22, spotWinGlass * 0.85);`);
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
function makePylonGeometry() {
  const pos = [], norm = [];
  const levels = [
    { y: -0.05, w: 0.165 },
    { y: 0.08, w: 0.145 },
    { y: 0.28, w: 0.105 },
    { y: 0.48, w: 0.078 },
    { y: 0.64, w: 0.058 },
    { y: 0.78, w: 0.045 },
    { y: 0.91, w: 0.032 },
  ];
  const ringPts = (lv) => [
    [-lv.w, lv.y, -lv.w],
    [lv.w, lv.y, -lv.w],
    [lv.w, lv.y, lv.w],
    [-lv.w, lv.y, lv.w],
  ];

  const rings = levels.map(ringPts);
  const peak = [0, 1.0, 0];

  // 4 corner legs + bay rings + X-bracing
  for (let li = 0; li < rings.length - 1; li++) {
    const r0 = rings[li], r1 = rings[li + 1];
    const legR = li < 2 ? 0.015 : 0.012;
    const brR = 0.0085;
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
    addStrut(pos, norm, topR[c], topR[(c + 1) % 4], 0.0085);
    addStrut(pos, norm, topR[c], peak, 0.011);
  }

  // 3 pairs of cross-arms sticking out along +-Z (perpendicular to +X wire travel)
  const arms = [
    { y: 0.64, w: 0.058, span: 0.24, tieY: 0.72 },
    { y: 0.78, w: 0.045, span: 0.28, tieY: 0.85 },
    { y: 0.91, w: 0.032, span: 0.20, tieY: 0.96 },
  ];
  for (const arm of arms) {
    for (const s of [-1, 1]) {
      const tip = [0, arm.y, s * arm.span];
      addStrut(pos, norm, [-arm.w, arm.y, s * arm.w], tip, 0.011);
      addStrut(pos, norm, [arm.w, arm.y, s * arm.w], tip, 0.011);
      addStrut(pos, norm, [0, arm.tieY, s * arm.w * 0.85], tip, 0.0095);
      // Hanging insulator string at tip
      addStrut(pos, norm, tip, [0, arm.y - 0.045, s * arm.span], 0.008);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.computeBoundingSphere();
  return geo;
}

// Unit-height wood power pole (scaled X/Z by ~max(0.8, h*0.1), Y by h): cross-arm along +-Z.
function makeWoodPoleGeometry() {
  const pos = [], norm = [];
  // Main upright timber pole
  addStrut(pos, norm, [0, -0.06, 0], [0, 1.0, 0], 0.14);
  // Horizontal cross-arm along +-Z
  addStrut(pos, norm, [0, 0.93, -1.6], [0, 0.93, 1.6], 0.09);
  // Two diagonal braces
  addStrut(pos, norm, [0, 0.83, 0], [0, 0.93, 0.85], 0.05);
  addStrut(pos, norm, [0, 0.83, 0], [0, 0.93, -0.85], 0.05);
  // Three insulator pins
  for (const z of [-1.4, 0, 1.4]) {
    addStrut(pos, norm, [0, 0.93, z], [0, 0.985, z], 0.06);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.computeBoundingSphere();
  return geo;
}

// ---------- main scene mesh builder

export function buildSceneMeshes(sceneData, { n, res, half, groundAt, groundMinAlongWall, resolution }) {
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
    const wallData = buildWallArrays(sceneData.b, groundMinAlongWall, { n, res, half });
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

    if (towers.length) {
      const geo = makePylonGeometry();
      pylonMat = new THREE.MeshStandardMaterial({
        color: HAZARD_HEX,
        emissive: HAZARD_HEX,
        emissiveIntensity: 0.45,
        roughness: 0.55,
        metalness: 0.35,
      });
      const inst = new THREE.InstancedMesh(geo, pylonMat, towers.length);
      towers.forEach((t, idx) => {
        pos.set(t.x, t.y, t.z);
        eul.set(0, -t.a, 0);
        q.setFromEuler(eul);
        sc.set(t.h, t.h, t.h);
        m.compose(pos, q, sc);
        inst.setMatrixAt(idx, m);
      });
      inst.castShadow = true;
      inst.computeBoundingSphere();
      group.add(inst);
      losMeshes.push(inst);
    }

    if (woodPoles.length) {
      const geo = makeWoodPoleGeometry();
      woodPoleMat = new THREE.MeshStandardMaterial({
        color: HAZARD_HEX,
        emissive: HAZARD_HEX,
        emissiveIntensity: 0.38,
        roughness: 0.85,
        metalness: 0.05,
      });
      const inst = new THREE.InstancedMesh(geo, woodPoleMat, woodPoles.length);
      woodPoles.forEach((t, idx) => {
        pos.set(t.x, t.y, t.z);
        eul.set(0, -t.a, 0);
        q.setFromEuler(eul);
        const xz = Math.max(0.8, t.h * 0.1);
        sc.set(xz, t.h, xz);
        m.compose(pos, q, sc);
        inst.setMatrixAt(idx, m);
      });
      inst.castShadow = true;
      inst.computeBoundingSphere();
      group.add(inst);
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

  // 3. Barriers (walls stone, fences posts+rails, hedges lumpy green strip)
  if (sceneData.hasBarriers && sceneData.bar.length) {
    const bars = buildBarrierArrays(sceneData.bar, groundAt);
    const addBarMesh = (data, matOpts) => {
      if (!data.vertexCount) return;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(data.position, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(data.normal, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(data.color, 3));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, ...matOpts }));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      losMeshes.push(mesh);
    };
    addBarMesh(bars.stone, { roughness: 0.92, metalness: 0.02 });
    addBarMesh(bars.fence, { roughness: 0.85, metalness: 0.12 });
    addBarMesh(bars.hedge, { roughness: 0.9, metalness: 0.0, flatShading: true });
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
    const mat = new THREE.MeshStandardMaterial({ ...look, side: THREE.DoubleSide });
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

  function setSatMode(sat, on) {
    if (deckMat) {
      deckMat.map = on && sat ? sat.texture : null;
      deckMat.color.set(deckMat.map ? 0xffffff : BRIDGE_LOOK.deck.color);
      deckMat.needsUpdate = true;
    }
    fadeUniforms.uSatMode.value = on && sat ? 1 : 0;
    if (roofMat) {
      roofMat.map = on && sat ? sat.texture : null;
      roofMat.vertexColors = !(on && sat);
      roofMat.needsUpdate = true;
    }
    if (roofGhostMat) {
      roofGhostMat.map = on && sat ? sat.texture : null;
      roofGhostMat.vertexColors = !(on && sat);
      roofGhostMat.needsUpdate = true;
    }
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
    losMeshes,
    roofMesh,
    roofGhostMesh,
    wallMesh,
    wallGhostMesh,
    hasPower: sceneData.hasPower,
    setSatMode,
    setHazards,
    setResolution,
    updateBuildingFades,
    resetBuildingFades,
  };
}
