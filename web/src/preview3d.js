// Photoreal 3D LiDAR spot preview:
// - Live Esri satellite texture draped onto 2 m LiDAR terrain (+ Sat/LiDAR toggle)
// - Stylized organic trees, architectural buildings, viaduct arches, shimmering water
// - Physical sky dome + visible sun disc driven by real SunCalc azimuth/altitude
// - Banking 3D FPV quad with spinning props & glowing race gates
// - Signal planner (signal3d.js): pilot, heading and antennas -> where you keep video; movable take-off pad
// - Watch line flythrough (quad-like attitude, smoothed chase camera), saved as a vertical video (linevideo.js)
//   or, for a cine shot, a WebM clip
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { viewTime } from './viewtime.js';
import SunCalc from 'suncalc';
import { el, SANDBOXED, store, save } from './util.js';
import { svgMarkup } from './icons.js';
import { loadSatelliteTexture } from './sat3d.js';
import { SignalPlanner, ZONE_HEX, savedSignalSettings } from './signal3d.js';
import { moveCards, lineSummary } from './movecards.js';
import { marginJob, runJob, zonesOf, zonesToRuns, worstZoneIn, PILOT_EYE } from './linesignal.js';
import {
  dampFactor,
  CAM_META,
  validCamMode,
  nextCamMode,
  fpvCameraBasis,
  occluderFadeStep,
} from './linemotion.js';
import { buildCameraPath } from './chasecam.js';
import { clampLinePoints, sampleCurveAtStep } from './lineclamp.js';
import { planWaypoints, STYLE_ORDER, STYLE_LABEL, layoutScrubTicks } from './lineplan.js';
import { buildFlightPath } from './flightpath.js';
import { LineEditor } from './lineeditor.js';
import { toCustom, encodeLine } from './lineedit.js';
import { myLine, saveMyLine, forgetSharedLink } from './mylines.js';
import { videoSupport } from './videoplan.js';
import { waterLevels, tideBed, waterGeometry, shoreBeyond, SURF_M } from './water3d.js';
import { sendSpotFlag, hasServer } from './server.js';
import { bridgeSpans, pokes, DECK, DECK_T, topFor } from './spans.js';
import { quayFloor, quayTops } from './quayfloor.js';
import { decodeCls, fillWater, dryBeach, HARD, previewObjectFilter, sceneLumpCells, SCENE_LUMP_WIDTH } from './previewcls.js';
import { rooted,
  sceneUrlFor,
  groundUrlFor,
  sceneTreeDimensions,
  selectTrees,
  worldToTerrainUv,
} from './scene3d.js';
import { buildTrees, leafLight } from './trees3d.js';
import { FrameBudget, treeTriangleBudget } from './detailbudget.js';
import { buildSceneMeshes, uGlassLow, uGlassHigh } from './scenemesh.js';
import { buildSignalGrid } from './signalgrid.js';
import { nearDetail, uYard, uShutAt } from './terraindetail.js';
import { uSat, setSatMix, setPaint, dropPaint } from './satmix.js';
import { loadScene } from './sceneload.js';
import { precompile } from './precompile.js';

export const CLASS_COLOUR = {
  0: new THREE.Color('#6f8a5a'),
  1: new THREE.Color('#1d5e82'),
  2: new THREE.Color('#44484d'),
  3: new THREE.Color('#b8a27a'),
  4: new THREE.Color('#4f7a3f'),
  5: new THREE.Color('#8a8a86'),
};
const BUILDING = new THREE.Color('#ded9ce');
const DECK_COL = new THREE.Color('#b3a99b');
const OTHER = new THREE.Color('#8f8678');
const BUSH = new THREE.Color('#4d7a36');

const LINE_SPEED = { freestyle5: 17, cine5: 11, cine85: 6 };
const CLEAR_RING = [[0, 0], [4, 0], [-4, 0], [0, 4], [0, -4], [3, 3], [-3, 3], [3, -3], [-3, -3]];
const CAM_KEY = 'fpvspots:linecam';
const PLAY_RATES = [0.5, 1, 2];
const LINE_SIG_KEY = 'fpvspots:line-signal';
const LINE_SIG_CACHE_MAX = 12;
const CARD_HANDS_OFF_MS = 2500; // after a swipe on the move cards, playback leaves the strip alone this long
const OCC_MAX_GHOST = 32;
const OCC_MAX_FADES = OCC_MAX_GHOST * 4;
const OCC_MAX_GROUPS = 12; // eight crown groups, vegetation and buildings
const COARSE = matchMedia('(pointer: coarse)');
const PIXEL_CACHE_MAX = 6;
const pixelCache = new Map();

// Pooled WebGLRenderer + canvas so opening many spots never exhausts browser WebGL contexts
let sharedRenderer = null;
let sharedCanvas = null;
let activePreview = null;
let contextLost = false;

function acquireRenderer(owner) {
  if (activePreview && activePreview !== owner) {
    activePreview.dispose();
  }
  if (!sharedCanvas) {
    sharedCanvas = el('canvas', { class: 'p3d' });
    sharedCanvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      contextLost = true;
      activePreview?.onContextLost?.();
    });
    sharedCanvas.addEventListener('webglcontextrestored', () => {
      contextLost = false;
      activePreview?.onContextRestored?.();
    });
  }
  if (!sharedRenderer) {
    const dpr = window.devicePixelRatio || 1;
    sharedRenderer = new THREE.WebGLRenderer({
      canvas: sharedCanvas,
      antialias: !COARSE.matches && dpr < 2,
      powerPreference: 'default',
    });
    sharedRenderer.debug.checkShaderErrors = !!import.meta.env?.DEV;  // asking for the log waits for the compiler
    sharedRenderer.shadowMap.enabled = true;
    sharedRenderer.shadowMap.type = THREE.PCFShadowMap;
    sharedRenderer.shadowMap.autoUpdate = false;
    sharedRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    sharedRenderer.outputColorSpace = THREE.SRGBColorSpace;
    sharedCanvas._renderer = sharedRenderer;
  }
  activePreview = owner;
  sharedRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, COARSE.matches ? 1.25 : 1.5));
  return { renderer: sharedRenderer, canvas: sharedCanvas };
}

async function loadPixels(url) {
  if (pixelCache.has(url)) {
    const cached = pixelCache.get(url);
    pixelCache.delete(url);
    pixelCache.set(url, cached);
    return cached;
  }
  const p = (async () => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    await img.decode();
    const n = img.width;
    const c = document.createElement('canvas');
    c.width = n;
    c.height = img.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, n, img.height).data;
    const cls = new Uint8Array(n * n);
    const h = new Float32Array(n * n);
    const g = new Float32Array(n * n);
    for (let i = 0; i < n * n; i++) {
      cls[i] = decodeCls(data[i * 4]);
      h[i] = data[i * 4 + 1] * 0.25;
      g[i] = data[i * 4 + 2] * 0.5;
    }
    return { w: n, cls, h, g };
  })();
  pixelCache.set(url, p);
  p.catch(() => pixelCache.delete(url));
  if (pixelCache.size > PIXEL_CACHE_MAX) {
    pixelCache.delete(pixelCache.keys().next().value);
  }
  return p;
}

const REDUCED_MOTION = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: true };

// Moving ripples on the water: the normal is tilted by a few travelling sine waves in world space, so the
// sun's highlight glints and drifts across the surface; a faint brightness swell rides along with it.
// sky (simulator): the sky's own uniforms; the water then mirrors it, sun and all
export function shimmer(mat, uniforms, { sky = null, sea = null } = {}) {
  mat.customProgramCacheKey = () => `spotter-water-shimmer${sky ? '-mirror' : ''}`;
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uniforms.uTime;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nuniform float uTime;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        { float sw = sin(vWPos.x * 0.21 + uTime * 0.6) * sin(vWPos.z * 0.17 - uTime * 0.45);
          diffuseColor.rgb *= 1.0 + 0.09 * sw;
          // small travelling sparkles, so it glints even under a low winter sun
          float g1 = sin(vWPos.x * 1.7 + vWPos.z * 0.9 + uTime * 2.1) * sin(vWPos.z * 1.9 - vWPos.x * 0.6 - uTime * 1.6);
          float g2 = sin(vWPos.x * 2.9 - vWPos.z * 1.3 - uTime * 2.6) * sin(vWPos.z * 2.6 + uTime * 1.9);
          // only in slow-drifting patches, so they read as glints and not a regular grid of dots
          float patchA = sin(vWPos.x * 0.093 + vWPos.z * 0.061 + uTime * 0.35) * sin(vWPos.z * 0.117 - vWPos.x * 0.043 - uTime * 0.28);
          float patchB = sin(vWPos.x * 0.151 - vWPos.z * 0.083 - uTime * 0.22);
          float patchM = pow(max(patchA * 0.7 + patchB * 0.3, 0.0), 3.0);
          diffuseColor.rgb += vec3(0.55, 0.75, 0.85) * (pow(max(g1, 0.0), 16.0) + pow(max(g2, 0.0), 20.0)) * patchM * 1.4; }`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        { vec2 p = vWPos.xz; float t = uTime;
          float dx = sin(p.x * 0.55 + t * 1.3) * 0.6 + sin((p.x + p.y) * 1.1 - t * 1.9) * 0.3 + sin(p.y * 2.3 + t * 2.7) * 0.15;
          float dz = cos(p.y * 0.6 - t * 1.1) * 0.6 + cos((p.x - p.y) * 1.3 + t * 1.7) * 0.3 + cos(p.x * 2.1 - t * 2.3) * 0.15;
          normal = normalize(normal + (viewMatrix * vec4(dx * 0.1, 0.0, dz * 0.1, 0.0)).xyz); }`);
    if (!sky) return;
    if (sea) {
      sh.uniforms.uSea = sea.map; sh.uniforms.uSeaAt = sea.at; sh.uniforms.uTide = sea.tide; sh.uniforms.uYard = uYard; sh.uniforms.uShutAt = uShutAt;
      sh.vertexShader = sh.vertexShader.replace('varying vec3 vWPos;', 'varying vec3 vWPos; attribute float aShore; uniform sampler2D uSea; uniform vec4 uSeaAt; uniform float uTide; varying vec2 vSurf;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvSurf = vec2(aShore, smoothstep(0.12, 0.42, texture2D(uSea, uSeaAt.xy + (modelMatrix * vec4(transformed, 1.0)).xz * vec2(1.0, -1.0) * uSeaAt.zw).r) * step((modelMatrix * vec4(transformed, 1.0)).y, uTide - 0.6));          // a lake behind the beach lies higher');
    }
    sh.uniforms.uSunDir = sky.uSunDir; sh.uniforms.uZenith = sky.uZenith; sh.uniforms.uHorizon = sky.uHorizon;
    sh.fragmentShader = sh.fragmentShader
      .replace('uniform float uTime;', `uniform float uTime; uniform vec3 uSunDir, uZenith, uHorizon;
        float wh(vec2 p) { p = fract(p * vec2(0.1031, 0.1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.13 + p.y * 3.7); }
        // slope of smooth noise drifting along v: ripples with no pattern to them
        vec2 wv(vec2 p, float f, vec2 v) {
          p = p * f + v * uTime; vec2 i = mod(floor(p), 1024.0), t = fract(p), u = t * t * (3.0 - 2.0 * t), d = 6.0 * t * (1.0 - t);
          float a = wh(i), b = wh(i + vec2(1.0, 0.0)), c = wh(i + vec2(0.0, 1.0)), e = wh(i + 1.0), k = a - b - c + e;
          return d * vec2(b - a + k * u.y, c - a + k * u.x);
        }
        float wn(vec2 p) { vec2 i = mod(floor(p), 1024.0), t = fract(p); t = t * t * (3.0 - 2.0 * t); return mix(mix(wh(i), wh(i + vec2(1.0, 0.0)), t.x), mix(wh(i + vec2(0.0, 1.0)), wh(i + 1.0), t.x), t.y); }
        ${sea ? 'varying vec2 vSurf; uniform sampler2D uYard; uniform vec4 uShutAt;' : ''}
        float ruffled(vec2 p) { return 0.5 + 0.5 * sin(p.x * 0.013 + uTime * 0.05) * sin(p.y * 0.017 - p.x * 0.006 - uTime * 0.04); }`)
      .replace('#include <normal_fragment_begin>', `{          // river water: brown-green at the edge, nearly black in the middle
          float edge = 0.0;
          #ifdef USE_COLOR
            edge = smoothstep(0.02, 0.3, vColor.g);
          #endif
          diffuseColor.rgb = mix(vec3(0.042, 0.055, 0.038), vec3(0.082, 0.082, 0.047), edge);
          ${sea ? `{          // the North Sea: grey-green, lighter over sand, with wide paler and darker patches
            vec2 q = vWPos.xz; float sand = 1.0 - smoothstep(2.0, 23.0, vSurf.x + (wn(q * 0.06) - 0.5) * 9.0), tone = 0.82 + 0.36 * wn(q * 0.011 + 5.0);
            diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.036, 0.082, 0.088), vec3(0.150, 0.160, 0.104), sand * sand) * tone, vSurf.y);
          }` : ''}
        }
        #include <normal_fragment_begin>`)
      .replace('#include <opaque_fragment>', `{
          vec3 V = normalize(vWPos - cameraPosition); float away = length(vWPos - cameraPosition); vec2 p = vWPos.xz;
          // ripples of several lengths; the short ones melt into a rougher shine further off
          vec2 s = wv(mat2(0.8, 0.6, -0.6, 0.8) * p, 0.35, vec2(0.25, 0.1)) * 0.5;
          if (away < 420.0) s += wv(p.yx, 0.9, vec2(-0.3, 0.42)) * 0.55 * (1.0 - smoothstep(120.0, 420.0, away));
          if (away < 160.0) s += wv(mat2(0.6, -0.8, 0.8, 0.6) * p, 2.3, vec2(0.8, 0.3)) * 0.5 * (1.0 - smoothstep(40.0, 160.0, away));
          if (away < 50.0) s += wv(p, 6.1, vec2(-1.1, 1.4)) * 0.35 * (1.0 - smoothstep(10.0, 50.0, away));
          s *= 0.04 + 0.13 * ruffled(p);
          ${sea ? '// sheltered by the bank: ponds and the edges of rivers lie nearly flat, only wide water is ruffled\n          s *= mix(mix(0.22, 0.72, smoothstep(3.0, 23.0, vSurf.x + (wn(p * 0.05) - 0.5) * 8.0)), 1.0, vSurf.y);' : ''}
          vec3 N = normalize(vec3(-s.x, 1.0, -s.y)), r = reflect(V, N); r.y = abs(r.y);
          float f = 0.03 + 0.97 * pow(1.0 - clamp(dot(-V, N), 0.0, 1.0), 5.0);
          vec3 low = pow(uHorizon, vec3(2.2)) * 1.6, high = pow(uZenith, vec3(2.2)) * 1.6;
          vec3 mirror = mix(low, high, pow(clamp(r.y, 0.0, 1.0), 0.55)) * mix(0.55, 1.0, max(smoothstep(0.02, 0.16, r.y), ${sea ? 'vSurf.y' : '0.0'}));      // banks and trees along the edge of the sky, not out at sea
          mirror = mix(mirror, dot(mirror, vec3(0.25, 0.6, 0.15)) * vec3(1.0, 1.02, 0.98), ${sea ? 'mix(0.6, 0.25, vSurf.y)' : '0.6'});          // rivers carry silt: the sky in them is greyer
          ${sea ? `float roofed = uShutAt.w * (1.0 - smoothstep(0.36, 0.48, length((p - uShutAt.xy) / uShutAt.z)));          // a stream in a wood mirrors the crowns, not the sky
          if (roofed > 0.0) { roofed *= textureLod(uYard, (p - uShutAt.xy) / uShutAt.z + 0.5, 0.0).b; mirror = mix(mirror, mix(vec3(0.030, 0.052, 0.018), mirror, 0.10 + 0.16 * smoothstep(0.45, 0.7, wn(p * 0.7 + s * 6.0))), roofed); }` : ''}
          float glint = pow(max(dot(r, uSunDir), 0.0), mix(900.0, 160.0, smoothstep(20.0, 400.0, away)));
          outgoingLight = mix(outgoingLight * 0.62, mirror, f) + vec3(1.0, 0.9, 0.72) * glint * mix(9.0, 2.2, smoothstep(20.0, 400.0, away)) * step(0.0, uSunDir.y);
          float rim = 0.0;
          #ifdef USE_COLOR
            rim = smoothstep(0.02, 0.3, vColor.g) * (1.0 - smoothstep(25.0, 48.0, away));      // see-through only at the edge and close by
          #endif
          diffuseColor.a = mix(mix(1.0, ${sea ? 'mix(0.96, 0.8, vSurf.y)' : '0.96'}, rim), 1.0, f);          // rivers here are murky
          ${sea ? 'diffuseColor.a *= mix(1.0, smoothstep(0.1, 1.9, vSurf.x), vSurf.y);          // the last of it is a film on the sand' : ''}
          ${sea ? `if (vSurf.y > 0.01 && vSurf.x < 23.5 && away < 700.0) {          // surf: rows of it roll in, break and run out as lace on the sand
            float d = vSurf.x + (wn(p * 0.11) - 0.5) * 6.0, k = fract(d / 9.0 + uTime * 0.12 + wn(p * 0.027) * 1.6);
            float past = 1.0 - smoothstep(60.0, 260.0, away);
            float net = 0.6, lace = 0.5, torn = k, lip = k, tone = 0.6;
            if (past > 0.0) {
              vec2 q = p + (vec2(wn(p * 0.6 + 3.0), wn(p * 0.6 + 31.0)) - 0.5) * 1.3 + vec2(uTime * 0.12, -uTime * 0.09);
              net = 1.0 - abs(2.0 * wn(q * 1.1) - 1.0); float fine = 1.0 - abs(2.0 * wn(q * 3.1 + 7.0) - 1.0);          // foam is a net of thin threads
              lace = mix(0.5, max(net * net * net, 0.9 * fine * fine) * (0.45 + 0.5 * wn(q * 6.0)) + wn(p * 11.0) * 0.22, past);
              vec2 o = mat2(0.8, 0.6, -0.6, 0.8) * q;          // turned and bent: where a wave dies away its edge is all noise, and a straight grid shows as squares
              torn += (0.55 * wn(o * 1.3 + 5.0) + 0.45 * wn(q * 3.3 + 11.0) - 0.5) * 0.14 * past; lip -= 0.05 * wn(o * 2.3) * past; tone = mix(0.6, wn(p * 5.0) * 0.5 + net * 0.5, past);
            }
            float wide = (1.0 - smoothstep(9.0, 20.0, d)) * smoothstep(0.42, 0.68, wn(p * 0.05 + 9.0) * 0.6 + 0.35 + (wn(p * 0.35) - 0.5) * 0.16);
            // the crest is solid and torn at its back; behind it the net thins out until the next one
            float row = wide * smoothstep(0.0, 0.03, lip) * max(1.0 - smoothstep(0.07, 0.16, torn), smoothstep(0.3 + 0.9 * k, 0.62 + 0.9 * k, lace) * (1.0 - smoothstep(0.5, 0.85, k)));
            float wash = (1.0 - smoothstep(0.5, 4.5, d + 1.3 * sin(uTime * 0.75 + wn(p * 0.027) * 10.0)));
            float foam = vSurf.y * clamp(max(row, wash * smoothstep(0.32, 0.6, lace) * 0.85), 0.0, 1.0);
            foam *= smoothstep(0.15, 0.8, vSurf.x - 1.5 * wn(p * 0.9 + 17.0) * wn(p * 2.7));          // its edge is ragged, not the grid's
            outgoingLight *= 1.0 - 0.45 * vSurf.y * wide * smoothstep(0.8, 0.98, k);          // the wave's face, in front of the crest
            outgoingLight = mix(outgoingLight, (mix(low, vec3(dot(low, vec3(0.34))), 0.65) * 0.62 + 0.07) * (0.72 + 0.4 * tone), foam);
            diffuseColor.a = max(diffuseColor.a, foam);
          }` : ''}
        }
        #include <opaque_fragment>`);
  };
}

export class Preview3D {
  constructor(host, { spot, preview, center, profile, radiusM, autoPlay = false, explore = false, onClose, sharedLine = null, shareUrl = null, legalSrc = null, rise = false, onRisen = null, scene3d = false, world = false }) {
    this.host = host;
    this.onClose = onClose;
    this.spot = spot;
    this.preview = preview;
    this.center = center;
    this.profile = profile;
    this.radiusM = radiusM;
    this.autoPlay = autoPlay;
    this.sharedLine = sharedLine;   // someone else's line, from a link
    this.shareUrl = shareUrl;       // (code) -> address that opens this spot with that line
    this.legalSrc = legalSrc;       // { meta, url } of the region's legal lookup, for Where to stand
    this.rise = rise;               // a freshly built spot: the ground grows out of the flat (buildui.js)
    this.onRisen = onRisen;
    this.scene3d = Boolean(scene3d);
    this.world = Boolean(world);        // the region has the country around its spots (docs/world-contract.md)
    this.sceneData = null;
    this.sceneMeshes = null;
    this.sigGrid = null;
    this.sigGridRes = 1;
    this.hazardsOn = true;
    this.terrainVertsY = null;
    this.terrainM = 0;
    this.terrainStep = 1;
    this.stand = null;              // Where to stand (standui.js), loaded on first use
    this.sim = null;                // Fly it (sim/flysim.js) while it's open; it does its own drawing
    this.standPilot = null;         // where Where to stand has the pilot, while it's open
    this.disposed = false;
    this.rec = null;
    this.vid = null;       // filming the line: what to put back afterwards
    this.vidPanel = null;
    this.sat = null;
    this.satMode = false;
    this.movingPad = false;
    this.camMode = this.loadCamMode();
    this.occluders = [];
    this.occMeshes = [];
    this.losMeshes = [];
    this._occRay = new THREE.Raycaster();
    this._occDir = new THREE.Vector3();
    this._occHits = [];
    this._occMat = new THREE.Matrix4();
    this._occCol = new THREE.Color();
    this._occGroupByMesh = new Map();
    this._fadePool = Array.from({ length: OCC_MAX_FADES }, () => ({ gIdx: -1, id: -1, alpha: 1, seen: false }));
    this._fadeCount = 0;
    this._groupFades = new Int32Array(OCC_MAX_GROUPS);
    this._ghostSlots = new Int32Array(OCC_MAX_GROUPS);
    this._alphaDirty = new Uint8Array(OCC_MAX_GROUPS);
    this.frameBudget = new FrameBudget();
    this._pickRay = new THREE.Raycaster();
    this._pickNdc = new THREE.Vector2();
    this._tapDown = null;
    this.gapPop = null;
    this.gapPopTimer = null;
    this.date = new Date();
    this.build();
    // opening a spot lands straight in the full-screen Explore view; Close returns to the spot's details
    if (explore) this.toggleFull(true);
  }

  loadCamMode() {
    try {
      return validCamMode(localStorage.getItem(CAM_KEY));
    } catch {
      return 'chase';
    }
  }

  setCamMode(mode) {
    this.closeGapPop();
    const next = validCamMode(mode);
    try { localStorage.setItem(CAM_KEY, next); } catch { /* private mode */ }
    this.showCamMode(next);
  }

  showCamMode(next) {
    this.camMode = next;
    if (this.camBtn) {
      this.camBtn.innerHTML = `${svgMarkup('camera')}<span>${CAM_META[next].label}</span>`;
      this.camBtn.setAttribute('aria-label', `Camera: ${CAM_META[next].label} (press C to switch)`);
    }
    if (this.play && !this.shotLook) {
      this.camera.fov = CAM_META[next].fov;
      this.camera.updateProjectionMatrix();
      const showLine = next !== 'fpv';
      if (this.quad) this.quad.visible = showLine;
      if (this.tube) this.tube.visible = showLine;
      if (this.poleMesh) this.poleMesh.visible = showLine;
      if (!showLine) this.resetOccluders();
      if (this.losRing && next !== 'pilot') this.losRing.visible = false;
      this.play.camInit = true;
      this.play.step?.(0, true);
    }
  }

  cycleCamMode() {
    this.setCamMode(nextCamMode(this.camMode));
  }

  build() {
    this.wrap = el('div', { class: 'p3d-wrap' });
    this.wrap._p3d = this;
    this.canvas = el('div', { class: 'p3d' });
    this.tag = el('div', { class: 'p3d-tag' }, 'Loading 3D…');
    this.tools = el('div', { class: 'p3d-tools' },
      el('button', {
        class: 'p3d-pill p3d-open',
        html: `${svgMarkup('expand')}<span>Explore</span>`,
        onclick: () => this.toggleFull(true),
      }));
    const close = el('button', {
      class: 'p3d-close',
      html: `${svgMarkup('close')}<span>Spot details</span>`,
      onclick: () => this.toggleFull(false),
    });
    this.stage = el('div', { class: 'p3d-stage' }, this.canvas, this.tag, this.tools);
    if (COARSE.matches) this.stage.append(el('button', { class: 'p3d-tap', 'aria-label': 'Explore in 3D', onclick: () => this.toggleFull(true) }));
    this.wrap.append(this.stage, close);
    this.host.append(this.wrap);
    this.onKey = (e) => {
      if (this.sim) return;         // the simulator has the keyboard
      if (this.vidPanel) {
        if (e.key === 'Escape') this.vidPanel.close();
        return;
      }
      if (e.key === 'Escape') {
        if (this.gapPop) return this.closeGapPop();
        if (this.editor) return this.editor.adding ? this.editor.setAdding(null) : this.stopEdit();
        if (this.stand?.on && !this.play) return this.stand.close();
        if (this.movingPad) return this.toggleMovePad(false);
        if (this.planner?.placing) return this.planner.setPlacing(false);
        if (this.play) this.stopLine();
        else if (this.wrap.classList.contains('full')) this.toggleFull(false);
        return;
      }
      if (this.editor && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.editor.redo(); else this.editor.undo();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.target?.closest?.('input, select, textarea')) return;
      if (this.play && !this.shotLook && (e.key === 'c' || e.key === 'C')) {
        e.preventDefault();
        this.cycleCamMode();
      } else if (this.play && e.key === ' ') {
        e.preventDefault();
        this.togglePlayPause();
      }
    };
    window.addEventListener('keydown', this.onKey);
  }

  applyMode() {
    const full = this.wrap.classList.contains('full');
    if (this.controls) {
      this.controls.enableZoom = full;
      this.controls.enabled = !this.play && (full || !COARSE.matches);
    }
    this.canvas.style.touchAction = full ? 'none' : 'pan-y';
  }

  async load(url) {
    if (this.disposed) return;
    this.sceneRequest?.release();
    this.srcUrl = url;
    this.worldUrl = this.world && url.includes('previews/') ? `${url.slice(0, url.indexOf('previews/'))}world/` : null;
    const sceneUrl = sceneUrlFor(url, this.scene3d);
    const request = this.sceneRequest = sceneUrl ? loadScene(sceneUrl) : { promise: null, release() {} };
    let px, loaded;
    try {
      [px, loaded] = await Promise.all([loadPixels(url), request.promise]);
    } finally {
      request.release();
    }
    if (this.disposed || this.sceneRequest !== request) return;
    if (loaded?.failed) {
      this.stage.append(el('div', { class: 'p3d-haz-tag p3d-scene-note', role: 'status' }, 'Power lines not loaded'));
    }
    const n = px.w, res = this.preview.res, half = (n * res) / 2;
    this.n = n;
    this.res = res;
    this.half = half;
    this.h = px.h;
    this.g = px.g;
    this.sceneData = loaded?.scene ? { ...loaded.scene, trees: loaded.scene.trees?.map((t) => ({ ...t })) } : null;          // our own: the loaded one is kept for the next time
    this.cls = dryBeach(px.cls, this.sceneData, n);
    this.paved = quayFloor(quayTops(this.sceneData?.br));
    if (this.sceneData) rooted(this.sceneData.trees, (x, z) => { const i = Math.floor((x + half) / res), j = Math.floor((z + half) / res), k = j * n + i; return i >= 0 && j >= 0 && i < n && j < n && (this.cls[k] === 0 || this.cls[k] === 3) && this.h[k] > 0.6 && this.h[k] < 5; }, this.sceneData.bar, this.spot.lines?.length ? this.spot.lines : [this.spot.line]);
    this.spans = bridgeSpans(this.sceneData, this.n, this.res, this.half);        // what the bridges fill
    if (this.spans) this.sceneData.trees = this.sceneData.trees.filter((t) => { const i = Math.floor((t.z + half) / res), j = Math.floor((t.x + half) / res); return !(i >= 0 && j >= 0 && i < n && j < n && pokes(this.spans, i * n + j, this.g[i * n + j], t.h)); });
    this.wet = fillWater(this.cls, this.sceneData, n, this.spans);           // for the water and its banks only: what stands there stays in cls
    // In slices, so the page can paint and take taps in between; nothing is drawn until it's all there.
    this.building = true;
    for (const part of [
      () => { this.initThree(); this.buildSky(); this.buildTerrain(); },
      () => { this.buildWater(); this.startShimmer(); this.buildScene(); this.buildObjects(); this.buildMarkers(); },
      () => {
        if (this.sceneData) {
          this.sigGrid = buildSignalGrid({ w: this.n, res: this.res, g: this.g, h: this.h, cls: this.cls }, this.sceneData, { res: this.sigGridRes });
        }
        this.initLines();
        this.buildLine();
      },
      () => { this.buildUI(); this.setTime(this.defaultTime()); this.markShadowsDirty(); this.updateTag(); },
    ]) {
      part();
      await new Promise((r) => setTimeout(r, 0));
      if (this.disposed) return;
    }
    await this.compileShaders();
    if (this.disposed) return;
    if (this.rise) await this.riseUp();
    if (this.disposed) return;

    this.loadGround(url);
    if (!SANDBOXED && navigator.onLine !== false) this.satLoad = this.loadSat();
    if (this.autoPlay && this.line) {
      this.autoPlay = false;
      this.playLine(false);
    }
  }

  // A freshly built spot: everything grows up out of a flat plate over ~1 s (lowest ground stays put).
  async riseUp() {
    this.rise = false;
    const parts = this.scene.children.filter((o) => !o.isLight && o !== this.skyMesh && o !== this.sun?.target);
    if (!REDUCED_MOTION.matches && parts.length) {
      let base = Infinity;
      for (let k = 0; k < this.g.length; k++) if (this.g[k] < base) base = this.g[k];
      const was = parts.map((o) => ({ o, y: o.position.y, s: o.scale.y }));
      const set = (k) => {
        for (const w of was) {
          w.o.scale.y = w.s * Math.max(0.002, k);
          w.o.position.y = base + (w.y - base) * k;
        }
      };
      this.wrap.classList.add('rising');
      await new Promise((done) => {
        const t0 = performance.now(), dur = 1100;
        const tick = (now) => {
          if (this.disposed || !this.renderer || contextLost || activePreview !== this) { set(1); return done(); }
          const t = Math.min(1, (now - t0) / dur);
          // a soft overshoot at the end, like ground settling
          const k = t < 1 ? 1 - (1 - t) ** 3 * Math.cos(t * 2.2) : 1;
          set(Math.min(1.035, k));
          this.renderer.render(this.scene, this.camera);
          if (t < 1) requestAnimationFrame(tick);
          else { set(1); done(); }
        };
        set(0.002);
        requestAnimationFrame(tick);
      });
      this.wrap.classList.remove('rising');
      this.markShadowsDirty();
    }
    this.render();
    this.onRisen?.();
  }

  // Let the graphics driver compile the scene's shaders in the background, then draw. Drawing first would
  // freeze the page until they're done (0.1 s on a fast laptop, most of a second on a phone).
  async compileShaders() {
    this.building = true;
    try {
      const { renderer } = this;
      const waiting = renderer.compile(this.scene, this.camera);
      const until = performance.now() + 4000;
      while (!this.disposed && activePreview === this && !contextLost && performance.now() < until) {
        for (const mat of waiting) {
          const prog = renderer.properties.get(mat).currentProgram;
          if (!prog || prog.isReady()) waiting.delete(mat);
        }
        if (!waiting.size) break;
        await new Promise((r) => setTimeout(r, 12));
      }
    } catch { /* the first draw compiles them instead */ }
    this.building = false;
    this.render();
  }

  updateTag(extra = '') {
    if (!this.tag) return;
    const base = `${this.satMode ? 'Sat + ' : ''}${this.preview.lidar ? `EA LiDAR ${this.res}m` : 'Tree + building model'} · ${this.n * this.res}m`;
    this.tag.textContent = extra ? `${base} · ${extra}` : base;
  }

  // The plain view's ground, painted from the laser's brightness, where a spot has one. Arrives on its own time;
  // until then (or if it fails) the ground keeps its flat colours.
  loadGround(url) {
    if (!this.sceneData?.hasGround) return;
    new THREE.TextureLoader().load(groundUrlFor(url, this.sceneData.groundVersion), async (tex) => {
      while (this.vid && !this.disposed) await this.vid.done;
      if (this.disposed) { tex.dispose(); return; }
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      this.groundTex = tex;
      tex.userData.painted = true;
      setPaint(tex, this.half);
      if (!this.satMode) this.paintGround();
      else if (!this.play && !this.sim) this.render();
    }, undefined, () => {});
  }

  paintGround() {
    if (this.sim?.country?.homeTex) return;
    const map = this.satMode ? this.sat.texture : this.groundTex || null;
    this.terrainMat.map = map;
    this.terrainMat.vertexColors = !map;
    this.terrainMat.needsUpdate = true;
    if (this.play || this.sim) return;        // its loop draws
    this.compileShaders();        // a textured ground is a different shader
  }

  async loadSat() {
    try {
      const sat = await loadSatelliteTexture(this.center, this.half);
      if (!sat || this.disposed) return;
      while (this.vid) await this.vid.done;      // not halfway through a video
      if (this.disposed) return;
      this.sat = sat;
      if (this.satBtn) this.satBtn.hidden = false;
      this.setSatMode(true);
    } catch { /* stay in LiDAR mode */ }
  }

  // How much of the satellite picture shows over the painted version
  syncMix() {
    if (!this.mixRow) return;
    this.mixRow.hidden = !this.satMode;
    this.mix.value = String(Math.round(uSat.value * 100));
    this.mixOut.textContent = `${this.mix.value}%`;
  }

  setSatMode(on) {
    if (!this.sat || !this.terrainMat) return;
    this.satMode = on;
    const country = this.sim?.country;
    if (country && !country.dead) {
      if (!country.homeTex && on) {
        this.terrainMat.map = this.sat.texture;
        this.sceneMeshes?.setSatMap(this.sat.texture);
      }
      return;          // leave the trees and walls for the preview
    }
    this.sceneMeshes?.setSatMode(this.sat, on);
    if (this.crownInsts?.length && this.treeData?.length) {
      const c = new THREE.Color(), satC = new THREE.Color();
      for (const { u, v, ref } of this.treeData) {
        c.copy(ref.col);
        if (on) {
          const [r, g, b] = this.sat.sampleRGB(u, v);
          c.lerp(satC.setRGB(r, g, b), 0.4);
        }
        ref.mesh.setColorAt(ref.i, c);
      }
      for (const m of this.crownInsts) m.instanceColor.needsUpdate = true;
    }
    this.satBtn?.classList.toggle('on', on);
    this.syncMix();
    if (this.satBtn) this.satBtn.innerHTML = `${svgMarkup('sat')}<span>${on ? 'Sat 3D' : 'LiDAR'}</span>`;
    this.updateTag();
    this.paintGround();
  }

  // ---------- scene

  markShadowsDirty() {
    if (this.renderer?.shadowMap) this.renderer.shadowMap.needsUpdate = true;
  }

  setPlayPixelRatio(flying) {
    if (!this.renderer) return;
    this.resetFrameSamples();
    const dpr = window.devicePixelRatio || 1;
    this.renderer.setPixelRatio(Math.min(dpr, this.frameBudget.cap,
      flying ? (COARSE.matches ? 1.0 : 1.25) : (COARSE.matches ? 1.25 : 1.5)));
    this.resize();
  }

  resetFrameSamples() {
    cancelAnimationFrame(this.frameSampleRaf);
    this.frameBudget.reset();
  }

  sampleFrame(now, duration) {
    if (this.disposed || this.building || this.vid || document.hidden || contextLost || activePreview !== this) {
      this.frameBudget.reset();
      return;
    }
    if (this.frameBudget.sample(now, duration, this.renderer.getPixelRatio())) {
      this.renderer.setPixelRatio(this.frameBudget.cap);
    }
  }

  onContextLost() {
    this.sim?.close();
    this.resetFrameSamples();
    this.vid?.end();
    if (this.play) this.stopLine();
    if (this.tag) this.tag.textContent = '3D paused (GPU reset)';
  }

  onContextRestored() {
    this.updateTag();
    this.markShadowsDirty();
    this.resize();
    this.render();
  }

  initThree() {
    const { renderer: r, canvas } = acquireRenderer(this);
    if (this.canvas !== canvas) {
      this.canvas.replaceWith(canvas);
      this.canvas = canvas;
    }
    this.renderer = r;
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x9cc7e8, 360, 1250);
    this.camera = new THREE.PerspectiveCamera(45, 4 / 3, 0.1, 3000);
    this.camera.position.set(170, 190, 230);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.target.set(0, this.groundAt(0, 0), 0);
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 15;
    this.controls.maxDistance = 900;
    this.controls.enableDamping = true;
    this.controls.addEventListener('change', () => this.render());
    this.controls.addEventListener('start', () => this.closeGapPop());
    this.applyMode();
    this.sun = new THREE.DirectionalLight(0xffffff, 2.6);
    this.sun.castShadow = true;
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -230;
    sc.right = sc.top = 230;
    sc.near = 1;
    sc.far = 1400;
    const smSize = COARSE.matches ? 512 : 1024;
    this.sun.shadow.mapSize.set(smSize, smSize);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.7;
    this.scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight(0xcfe6ff, 0x4a5a3a, 0.9);
    this.scene.add(this.hemi);
    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(this.wrap);
    this.resize();
  }

  buildSky() {
    this.skyUniforms = {
      uSunDir: { value: new THREE.Vector3(0.4, 0.5, -0.5).normalize() },
      uZenith: uGlassHigh, uHorizon: uGlassLow,          // one sky at a time, and the windows mirror it
      uSunColor: { value: new THREE.Color(0xfff1c9) },
      uLinear: { value: 0 },        // 1 while the simulator draws into its own linear-light picture
      uClouds: { value: 0 }, uDrift: { value: new THREE.Vector2() }, uStars: { value: 0 },      // uDrift: which part of the sky, moved by the wind
      // the simulator's own light (sim/skies.js): glow round a low sun, what lights the clouds, how much of the sky they fill
      uGlow: { value: new THREE.Color(0, 0, 0) }, uCloudLit: { value: new THREE.Color().setRGB(0.97, 0.97, 0.97) }, uCover: { value: 0 }, uThick: { value: 0 }, uLift: { value: 0 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uSunColor;
        uniform float uLinear, uClouds, uCover, uThick, uLift, uStars;
        uniform vec3 uGlow, uCloudLit;
        uniform vec2 uDrift;
        varying vec3 vDir;
        float cHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        float cNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(cHash(i), cHash(i + vec2(1.0, 0.0)), f.x), mix(cHash(i + vec2(0.0, 1.0)), cHash(i + 1.0), f.x), f.y); }
        float cSum(vec2 q, int k) { float n = 0.0, a = 0.5; for (int i = 0; i < 6; i++) { if (i >= k) break; n += a * cNoise(q); q = mat2(1.6, 1.2, -1.2, 1.6) * q * 1.06 + 17.3; a *= 0.5; } return n; }
        void main() {
          vec3 d = normalize(vDir);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 sky = mix(uHorizon, uZenith, pow(h, 0.55));
          float sdot = max(dot(d, normalize(uSunDir)), 0.0);
          float lowSun = pow(max(dot(normalize(vec3(d.x, 0.0, d.z) + 1e-5), normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + 1e-5)) * 0.5 + 0.5, 1e-4), 4.0);
          sky += uGlow * (lowSun * exp(-h * 5.5) * 0.75 + pow(sdot, 5.0) * 0.5);
          sky += uSunColor * pow(sdot, mix(12.0, 160.0, uStars)) * mix(0.42, 0.16, uStars);
          if (uStars > 0.0 && d.y > 0.0) {          // stars in a grid of cells on the sky, a few of them bright; the glow of the city low down
            vec2 st = vec2(atan(d.z, d.x) * 62.0 * sqrt(max(0.05, 1.0 - d.y * d.y)), asin(d.y) * 62.0), si = floor(st); float sr = cHash(si + 0.5);
            vec2 so = vec2(cHash(si + 11.3), cHash(si + 27.9)) * 0.7 + 0.15; float sd = length(fract(st) - so), wide = 0.055 + 0.05 * step(0.985, sr);
            sky += vec3(0.8, 0.87, 1.0) * uStars * step(0.86, sr) * (1.0 - smoothstep(wide * 0.3, wide, sd)) * (0.25 + 0.75 * cHash(si + 3.1)) * smoothstep(0.03, 0.3, d.y);
            sky += vec3(0.17, 0.11, 0.06) * uStars * exp(-h * 9.0);
          }
          // the sun: a small disc too bright to look at, and the glare round it as a lens sees it; the moon keeps to its disc
          float off = length(d - normalize(uSunDir));
          sky += uSunColor * mix(smoothstep(0.0135, 0.0085, off) * 1.6 + 0.75 * exp(-off * 62.0) + 0.2 * exp(-off * 15.0), smoothstep(0.02, 0.017, off) * 1.45 + 0.1 * exp(-off * 40.0), step(0.001, uStars));
          if (uClouds > 0.0 && d.y > 0.0) {      // fair-weather clouds, simulator only: something to judge the horizon by
            vec2 q = d.xz / (d.y + 0.16) * 1.15 + uDrift;
            // high thin streaks, stretched along the wind
            float ci = smoothstep(0.42, 0.85, cSum(vec2(q.x * 0.35 + q.y * 0.2, q.y * 1.5 - q.x * 0.55) + 40.0, 4)) * (1.0 - uCover);
            sky = mix(sky, uCloudLit, ci * 0.3 * smoothstep(0.02, 0.25, d.y));
            q += (vec2(cNoise(q * 1.7 + 5.0), cNoise(q * 1.7 + 31.0)) - 0.5) * 0.35;
            float where = (cNoise(q * 0.42 + 9.0) - 0.5) * 0.24 * (1.0 - uCover);          // they come in groups, with clear sky between
            float n = cSum(q, 6) + where;
            float c = smoothstep(0.5 - 0.6 * uCover, 0.66 - 0.42 * uCover, n) * uClouds * smoothstep(0.0, 0.14, d.y);
            vec3 lit = uCloudLit + uGlow * pow(sdot, 3.0) * 0.8;
            if (c > 0.004) {
              // thick towards the sun = in its own shade
              float sh = clamp((cSum(q + normalize(uSunDir.xz + 1e-4) * 0.16, 4) + where - n) * 2.6 + smoothstep(0.55, 0.85, n) * 0.55, 0.0, 1.0) * (1.0 - uCover);
              sky = mix(sky, mix(lit, mix(uHorizon, uZenith, uCover * 0.6) * 0.86, max(sh * 0.75, smoothstep(0.6 - 0.35 * uCover, 0.95 - 0.25 * uCover, n) * 0.8)) * mix(0.55 + 0.45 * smoothstep(0.0, 0.3, uSunDir.y), 1.0, step(0.001, uGlow.r)), c * 0.88);
            }
          }
          sky = mix(sky, uHorizon, uThick * (1.0 - smoothstep(0.0, 0.2, h)));      // thick air: far hills end in the colour behind them
          if (uLift > 0.5) sky = pow(max(sky, 0.0), vec3(0.72));
          if (uLinear > 0.5) sky = pow(max(sky, 0.0), vec3(2.2)) * 1.6;
          gl_FragColor = vec4(sky, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(1800, 32, 20), mat);
    this.skyMesh.renderOrder = 1000;          // after everything solid: no clouds worked out behind a hill
    this.scene.add(this.skyMesh);
  }

  resize() {
    if (this.vid) return;      // the canvas has the video's size; endVideo() comes back here
    if (this.disposed || !this.renderer || contextLost || activePreview !== this) return;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.sceneMeshes?.setResolution(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.scrubEl && !this.scrubEl.hidden) {
      this.updateTickLabels();
      this.measureCards();
    }
    this.render();
  }

  idx(x, z) {
    const j = Math.floor((x + this.half) / this.res), i = Math.floor((z + this.half) / this.res);
    if (i < 0 || j < 0 || i >= this.n || j >= this.n) return -1;
    return i * this.n + j;
  }

  groundAt(x, z) {
    const k = this.idx(x, z);
    return k < 0 ? 0 : Math.max(this.g[k], this.paved(x, z));
  }

  /** Where you stand: the drawn ground, or a quay's paving over it */
  drawnGroundAt(x, z) { return Math.max(this.earthAt(x, z), this.paved(x, z)); }

  // Exact height of the drawn terrain triangle at (x, z) (follows downsampled mesh & lowered banks).
  earthAt(x, z) {
    const ys = this.terrainVertsY;
    const idxs = this.meshIdxs;
    if (!ys || !idxs || this.terrainM < 2) { const k = this.idx(x, z); return k < 0 ? 0 : this.g[k]; }
    const m = this.terrainM, step = this.terrainStep;
    const fx = Math.max(0, Math.min(this.n - 1, (x + this.half) / this.res - 0.5));
    const fz = Math.max(0, Math.min(this.n - 1, (z + this.half) / this.res - 0.5));
    const rj = Math.max(0, Math.min(m - 2, Math.floor(fx / step)));
    const ri = Math.max(0, Math.min(m - 2, Math.floor(fz / step)));
    const tx = Math.max(0, Math.min(1, (fx - idxs[rj]) / Math.max(1, idxs[rj + 1] - idxs[rj])));
    const tz = Math.max(0, Math.min(1, (fz - idxs[ri]) / Math.max(1, idxs[ri + 1] - idxs[ri])));
    const a = ri * m + rj, b = a + 1, d = a + m, e = d + 1;
    if (tx + tz <= 1) return ys[a] + tx * (ys[b] - ys[a]) + tz * (ys[d] - ys[a]);
    return ys[e] + (1 - tx) * (ys[d] - ys[e]) + (1 - tz) * (ys[b] - ys[e]);
  }

  drawnGroundMinAlongWall(x0, z0, x1, z1) {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const segs = Math.max(2, Math.ceil(len / 0.75));
    const lim = Math.max(0, this.half - 0.01);
    let lo = Infinity;
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const x = Math.max(-lim, Math.min(lim, x0 + (x1 - x0) * t));
      const z = Math.max(-lim, Math.min(lim, z0 + (z1 - z0) * t));
      const y = Math.min(this.earthAt(x, z), this.g[this.idx(x, z)] ?? Infinity);
      if (y < lo) lo = y;
    }
    return lo < Infinity ? lo : 0;
  }

  getSignalGrid() {
    return this.sigGrid || this;
  }

  buildScene() {
    if (!this.sceneData) return;
    const w = this.canvas?.clientWidth || 800;
    const h = this.canvas?.clientHeight || 600;
    this.sceneMeshes = buildSceneMeshes(this.sceneData, {
      n: this.n,
      res: this.res,
      half: this.half,
      groundAt: (x, z) => this.drawnGroundAt(x, z),
      groundMinAlongWall: (x0, z0, x1, z1) => this.drawnGroundMinAlongWall(x0, z0, x1, z1),
      resolution: { x: w, y: h },
      street: this.cls ? (x, z, walk) => { const j = Math.floor((x + this.half) / this.res), i = Math.floor((z + this.half) / this.res); return i >= 0 && j >= 0 && i < this.n && j < this.n && (this.cls[i * this.n + j] === 2 || (walk === true && this.cls[i * this.n + j] === 3)); } : null,
    });
    this.hazardsOn = this.sceneMeshes.hasPower;
    this.sceneMeshes.setHazards(this.hazardsOn);
    this.scene.add(this.sceneMeshes.group);
  }

  toggleHazards(want) {
    if (!this.sceneMeshes?.hasPower) return;
    this.hazardsOn = want ?? !this.hazardsOn;
    this.sceneMeshes.setHazards(this.hazardsOn);
    this.hazBtn?.classList.toggle('on', this.hazardsOn);
    this.hazBtn?.setAttribute('aria-pressed', String(this.hazardsOn));
    this.render();
  }

  topAt(x, z, y = Infinity) {
    const k = this.idx(x, z);
    if (k < 0) return -Infinity;
    return topFor(this, k, y, true);
  }

  buildTerrain() {
    const { n, res, half } = this;
    // Downsample visual terrain mesh by 2x (approx 81x81 = 12.8k tris) while keeping full n*n ground/collision physics
    const step = n > 100 ? 2 : 1;
    const idxs = [];
    for (let q = 0; q < n - 1; q += step) idxs.push(q);
    idxs.push(n - 1);
    const m = idxs.length;
    this.meshIdxs = idxs;
    this.terrainM = m;
    this.terrainStep = step;
    const vertsY = (this.terrainVertsY = new Float32Array(m * m));

    const pos = new Float32Array(m * m * 3);
    const col = new Float32Array(m * m * 3);
    const uv = new Float32Array(m * m * 2);
    const wl = this.waterLevel = waterLevels(this.wet, tideBed(this.g, this.sceneData?.tide, n), n);
    const c = new THREE.Color();
    for (let ri = 0; ri < m; ri++) {
      const i = idxs[ri];
      for (let rj = 0; rj < m; rj++) {
        const j = idxs[rj];
        const k = i * n + j;
        const vk = ri * m + rj;
        pos[vk * 3] = (j + 0.5) * res - half;
        let y = this.g[k];
        if (wl) {  // banks slope down into the water, and the bed sits under the surface
          let lo = Infinity;
          for (let di = -step; di <= step; di++) {
            for (let dj = -step; dj <= step; dj++) {
              const ii = i + di, jj = j + dj;
              if (ii >= 0 && jj >= 0 && ii < n && jj < n) { const L = wl[ii * n + jj]; if (L < lo) lo = L; }
            }
          }
          if (lo < Infinity) y = Math.min(y, lo - (this.wet[k] === 1 ? 0.45 : 0.15));          // a flat beach only just goes under
        }
        pos[vk * 3 + 1] = y;
        vertsY[vk] = y;
        pos[vk * 3 + 2] = (i + 0.5) * res - half;
        uv[vk * 2] = j / Math.max(1, n - 1);
        uv[vk * 2 + 1] = 1 - i / Math.max(1, n - 1);
        c.copy(CLASS_COLOUR[this.wet[k]] || CLASS_COLOUR[0]);
        c.offsetHSL(0, 0, ((k * 2654435761) % 1000) / 1000 * 0.04 - 0.02);
        col[vk * 3] = c.r;
        col[vk * 3 + 1] = c.g;
        col[vk * 3 + 2] = c.b;
      }
    }
    const index = [];
    for (let ri = 0; ri < m - 1; ri++) {
      for (let rj = 0; rj < m - 1; rj++) {
        const a = ri * m + rj, b = a + 1, d = a + m, e = d + 1;
        index.push(a, d, b, b, d, e);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(index);
    geo.computeVertexNormals();
    this.terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0 });
    nearDetail(this.terrainMat, this.detailU = { value: 0 });
    this.terrainMesh = new THREE.Mesh(geo, this.terrainMat);
    this.terrainMesh.receiveShadow = true;
    this.scene.add(this.terrainMesh);

    this.buildBase(pos, m);
  }

  // A solid block under the terrain: walls that follow the terrain's own edge down to a flat floor,
  // plus the floor itself, so from a low angle there's no gap and no seeing up through the ground.
  buildBase(pos, m) {
    let gmin = Infinity;
    for (const v of this.g) gmin = Math.min(gmin, v);
    const floor = gmin - 4;
    const ring = [];
    for (let rj = 0; rj < m; rj++) ring.push(rj);
    for (let ri = 1; ri < m; ri++) ring.push(ri * m + m - 1);
    for (let rj = m - 2; rj >= 0; rj--) ring.push((m - 1) * m + rj);
    for (let ri = m - 2; ri > 0; ri--) ring.push(ri * m);
    const v = [], index = [];
    ring.forEach((vk) => {
      const x = pos[vk * 3], y = pos[vk * 3 + 1], z = pos[vk * 3 + 2];
      v.push(x, y, z, x, floor, z);
    });
    const L = ring.length;
    for (let q = 0; q < L; q++) {
      const t0 = q * 2, b0 = t0 + 1, t1 = ((q + 1) % L) * 2, b1 = t1 + 1;
      index.push(t0, b0, t1, t1, b0, b1);
    }
    const c0 = L * 2, corners = [0, m - 1, m * m - 1, (m - 1) * m];
    for (const vk of corners) v.push(pos[vk * 3], floor, pos[vk * 3 + 2]);
    index.push(c0, c0 + 1, c0 + 2, c0, c0 + 2, c0 + 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    geo.setIndex(index);
    geo.computeVertexNormals();
    const base = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x1d2328, roughness: 0.95, side: THREE.DoubleSide }));
    base.userData.plinth = true;
    this.scene.add(base);
  }

  // One smooth surface traced round the shore (marching squares on the cell-corner grid), at a water level
  // smoothed along the river (waterLevels), shaded from shallow teal at the bank to deep blue mid-channel.
  buildWater() {
    const { n, res, half } = this;
    const wl = this.waterLevel;
    if (!wl) return;
    const geo = waterGeometry(this.wet, wl, n, res, half, { land: (x, z) => this.earthAt(x, z) });
    if (!geo) return;
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.1, metalness: 0.3, transparent: true, opacity: 0.9, side: THREE.DoubleSide,
    });
    shimmer(mat, this.waterU = { uTime: { value: 0 } });
    const water = new THREE.Mesh(geo, mat);
    water.receiveShadow = true;
    water.renderOrder = 1;
    this.scene.add(this.waterMesh = water);
  }

  // The simulator knows the water next door too: then surf and shallows carry on across the spot's edge. wet(x, z) -> boolean
  carryShore(wet) {
    const { n, res, half } = this;
    if (!this.waterMesh) return;
    const beyond = shoreBeyond((i, j) => (i >= 0 && j >= 0 && i < n && j < n ? this.wet[i * n + j] === 1 : wet((j + 0.5) * res - half, (i + 0.5) * res - half)), n, Math.ceil(SURF_M / res));
    if (!beyond.length) return;
    const geo = waterGeometry(this.wet, this.waterLevel, n, res, half, { beyond, land: (x, z) => this.earthAt(x, z) });
    if (geo) this.waterMesh.geometry = geo;          // the simulator restores the original on close
  }

  buildObjects() {
    const { n, res, half } = this;
    const scData = this.sceneData;
    const triangleBudget = treeTriangleBudget({
      coarse: COARSE.matches,
      screenWidth: Math.min(window.screen?.width ?? Infinity, window.screen?.height ?? Infinity),
      deviceMemory: navigator.deviceMemory,
      hardwareConcurrency: navigator.hardwareConcurrency,
    });
    const budgetedTrees = Number.isFinite(triangleBudget);
    const useSceneTrees = Boolean(scData?.hasTrees);
    const keepObject = previewObjectFilter(scData, n, res, half, this.cls);
    const lumpH = sceneLumpCells(scData, n, res, half, this.cls), lowH = sceneLumpCells(scData, n, res, half, this.cls, 'low');
    for (const k of lumpH.keys()) lowH.delete(k);

    const rawBoxCells = [];
    const peakTrees = [];
    const strideTrees = [];
    const MAX_TREES = COARSE.matches ? 450 : 750;

    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const k = i * n + j;
        const h = this.h[k], cls = this.cls[k];
        if (!keepObject(k, cls, h)) continue;
        if (cls === 4) {
          // Local 3x3 peak check preserves lone trees and prominent canopy tops
          let isPeak = true;
          for (let di = -1; di <= 1 && isPeak; di++) {
            for (let dj = -1; dj <= 1; dj++) {
              if (!di && !dj) continue;
              const ni = i + di, nj = j + dj;
              if (ni >= 0 && ni < n && nj >= 0 && nj < n) {
                const nk = ni * n + nj;
                if (this.cls[nk] === 4 && (this.h[nk] > h || (this.h[nk] === h && nk < k))) isPeak = false;
              }
            }
          }
          if (isPeak) peakTrees.push(k);
          else if ((i % 2 === 0) && (j % 2 === 0)) strideTrees.push(k);
        } else {
          rawBoxCells.push(k);
        }
      }
    }

    let boxCells = rawBoxCells;
    if (rawBoxCells.length > 2800) {
      boxCells = rawBoxCells.filter((k) => {
        const cls = this.cls[k];
        if (cls === DECK) return true;
        const i = Math.floor(k / n), j = k % n;
        if ((i % 2 === 0) && (j % 2 === 0)) return true;
        const h = this.h[k];
        const neighbors = [i > 0 ? k - n : -1, i + 1 < n ? k + n : -1, j > 0 ? k - 1 : -1, j + 1 < n ? k + 1 : -1];
        for (const nk of neighbors) {
          if (nk < 0 || this.cls[nk] !== cls || Math.abs(this.h[nk] - h) > 1.5) return true;
        }
        return false;
      });
    }

    // Low unclassified clutter on open ground (hedges, shrubs, walls, parked cars) used to be 2 m grey cubes
    // that read as rocks. Under 5 m it becomes bushes (lines of them read as hedges); taller stays a slim box.
    const isClutter = (k) => (this.cls[k] === 0 || this.cls[k] === 3);
    if (this.spans) { const free = (k) => !pokes(this.spans, k, this.g[k], lumpH.get(k) ?? lowH.get(k) ?? this.h[k]); boxCells = boxCells.filter(free); for (const m of [lumpH, lowH]) for (const k of [...m.keys()]) if (!free(k)) m.delete(k); }
    const bushCells = boxCells.filter((k) => !lumpH.has(k) && !lowH.has(k) && isClutter(k) && this.h[k] < 5).concat([...lowH.keys()]);
    boxCells = boxCells.filter((k) => !(isClutter(k) && this.h[k] < 5));
    boxCells = boxCells.filter((k) => !lumpH.has(k) && !lowH.has(k)).concat([...lumpH.keys()]);
    if (bushCells.length) {
      const MAX_BUSH = COARSE.matches ? 900 : 1800;
      const stride = Math.max(1, Math.ceil(bushCells.length / MAX_BUSH));
      const cells = stride > 1 ? bushCells.filter((_, q) => q % stride === 0) : bushCells;
      const geo = new THREE.IcosahedronGeometry(1, 0);
      const pa = geo.attributes.position;
      for (let vi = 0; vi < pa.count; vi++) {
        const vx = pa.getX(vi), vy = pa.getY(vi), vz = pa.getZ(vi);
        const lump = 1 + 0.16 * Math.sin(vx * 4.3 + vz * 2.9) * Math.cos(vy * 3.1);
        pa.setXYZ(vi, vx * lump, Math.max(vy, -0.35) * lump, vz * lump);  // flat-ish bottom sits on the ground
      }
      geo.translate(0, 0.35, 0);
      geo.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({ roughness: 0.9, flatShading: true });
      const inst = new THREE.InstancedMesh(geo, mat, cells.length);
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3();
      const eul = new THREE.Euler(), c = new THREE.Color();
      cells.forEach((k, idx) => {
        const i = Math.floor(k / n), j = k % n, h = Math.max(0.9, lowH.get(k) ?? this.h[k]);
        const rnd = ((k * 2654435761) % 1000) / 1000;
        const w = res * (0.62 + rnd * 0.25) * (stride > 1 ? 1.25 : 1);
        eul.set(0, rnd * 6.28, 0);
        q.setFromEuler(eul);
        sc.set(w, h / 1.35, w);
        pos.set((j + 0.5) * res - half, 0, (i + 0.5) * res - half);
        pos.y = this.groundAt(pos.x, pos.z) - 0.15;
        m.compose(pos, q, sc);
        inst.setMatrixAt(idx, m);
        inst.setColorAt(idx, c.copy(BUSH).offsetHSL(rnd * 0.03 - 0.015, 0, rnd * 0.06 - 0.03));
      });
      inst.castShadow = cells.length <= 1500;
      inst.receiveShadow = true;
      this.scene.add(inst);
      this.bushInst = inst;
      this.setupOccluder(inst);
    }

    // Architectural buildings, viaduct decks & miscellaneous structures
    if (boxCells.length) {
      const geo = new THREE.BoxGeometry(1, 1, 1);
      geo.translate(0, 0.5, 0);
      const mat = new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.06 });
      const inst = new THREE.InstancedMesh(geo, mat, boxCells.length);
      const m = new THREE.Matrix4(), c = new THREE.Color();
      boxCells.forEach((k, idx) => {
        const i = Math.floor(k / n), j = k % n, h = lumpH.get(k) ?? this.h[k];
        const slab = this.cls[k] === DECK ? Math.min(h, DECK_T) : h;
        // unclassified clutter: not a full 2 m block; a VOM-known hard thing (wall, van, shed) a bit fuller
        // (with a scene, tall ones are structures nobody mapped: whole blocks, not a clump of pillars)
        const slim = scData?.hasBuildings && h >= 2.5 ? 1 : isClutter(k) ? 0.45 : this.cls[k] === HARD ? 0.7 : 1;
        const width = lumpH.has(k) ? SCENE_LUMP_WIDTH : res * slim;
        m.makeScale(width, slab, width);
        const x = (j + 0.5) * res - half, z = (i + 0.5) * res - half;
        m.setPosition(x, this.groundAt(x, z) + h - slab, z);
        inst.setMatrixAt(idx, m);
        if (this.cls[k] === 5) c.copy(BUILDING).offsetHSL(0, 0, Math.min(h, 30) / 320);
        else if (this.cls[k] === DECK) c.copy(DECK_COL);
        else c.copy(OTHER);
        inst.setColorAt(idx, c);
      });
      inst.castShadow = boxCells.length <= 2500;
      inst.receiveShadow = true;
      this.scene.add(inst);
      this.boxInst = inst;
      this.setupOccluder(inst);
    }

    // Measured scene trees when available, otherwise peaks + stride fill from the preview PNG.
    // The phone budget changes detail, so it can keep the whole measured tree list.
    const treeSpecs = [];
    if (useSceneTrees) {
      const picked = budgetedTrees ? scData.trees : selectTrees(scData.trees, 1500);
      for (const tr of picked) {
        const dims = sceneTreeDimensions(tr);
        const g = this.drawnGroundAt(tr.x, tr.z);
        const [u, v] = worldToTerrainUv(tr.x, tr.z, n, res, half);
        treeSpecs.push({ x: tr.x, z: tr.z, g, ...dims, kind: tr.kind, u, v });
      }
    } else {
      let treeCells = peakTrees.slice(0, MAX_TREES);
      if (treeCells.length < MAX_TREES && strideTrees.length) {
        const need = MAX_TREES - treeCells.length;
        const step = Math.max(1, Math.floor(strideTrees.length / need));
        for (let q = 0; q < strideTrees.length && treeCells.length < MAX_TREES; q += step) treeCells.push(strideTrees[q]);
      }
      for (const k of treeCells) {
        const i = Math.floor(k / n), j = k % n, h = this.h[k];
        const x = (j + 0.5) * res - half, z = (i + 0.5) * res - half, g = this.groundAt(x, z);
        const rnd = ((k * 2654435761) % 1000) / 1000;
        const rad = Math.max(1.8, Math.min(5.2, 1.3 + h * 0.22)) * (0.9 + rnd * 0.2);
        treeSpecs.push({
          x, z, g, h, r: rad, c: Math.min(h * 0.42, h - 1),
          u: j / Math.max(1, n - 1), v: 1 - i / Math.max(1, n - 1),
        });
      }
    }

    this.treeSpecs = treeSpecs;
    if (treeSpecs.length) {
      const built = buildTrees(treeSpecs, { coarse: COARSE.matches, triangleBudget, ghostSlots: OCC_MAX_GHOST });
      this.scene.add(...built.trunks, ...built.crowns);
      this.trunkInsts = built.trunks;
      this.crownInsts = built.crowns;
      this.treeData = treeSpecs.map((t, i) => ({ u: t.u, v: t.v, ref: built.ref[i] }));
      for (const crown of built.crowns) {
        const grp = this.occluders[this.setupOccluder(crown, budgetedTrees)];
        leafLight(crown.material);
        leafLight(grp.ghost.material);
      }
    }
    this.losMeshes = [this.terrainMesh, ...(this.trunkInsts ?? []), ...this.occMeshes,
      ...(this.sceneMeshes?.losMeshes ?? [])].filter(Boolean);
  }

  // Per-instance see-through fading for InstancedMeshes without breaking opaque depth sorting:
  // opaque instances keep normal depthWrite; any instance currently fading (<0.995) discards in the
  // opaque pass and is drawn in a small companion transparent ghost InstancedMesh at its eased alpha.
  setupOccluder(inst, singlePass = false) {
    if (!inst.geometry.boundingSphere) inst.geometry.computeBoundingSphere();
    inst.computeBoundingSphere();
    const ghostGeo = inst.geometry.clone();
    const alphas = new Float32Array(inst.count).fill(1);
    const alphaAttr = new THREE.InstancedBufferAttribute(alphas, 1);
    inst.geometry.setAttribute('aAlpha', alphaAttr);

    if (!inst.material.userData._occOpaque) {
      inst.material.userData._occOpaque = true;
      const originalCompile = inst.material.onBeforeCompile;
      inst.material.customProgramCacheKey = () => 'spotter-occ-opaque';
      inst.material.onBeforeCompile = (sh, renderer) => {
        originalCompile.call(inst.material, sh, renderer);
        sh.vertexShader = sh.vertexShader
          .replace('#include <common>', '#include <common>\nattribute float aAlpha;\nvarying float vOccAlpha;')
          .replace('#include <project_vertex>', '#include <project_vertex>\nvOccAlpha = aAlpha;');
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying float vOccAlpha;')
          .replace('#include <color_fragment>', '#include <color_fragment>\nif (vOccAlpha < 0.995) discard;');
      };
    }

    const ghostAlphas = new Float32Array(OCC_MAX_GHOST).fill(1);
    const ghostAlphaAttr = new THREE.InstancedBufferAttribute(ghostAlphas, 1);
    ghostGeo.setAttribute('aAlpha', ghostAlphaAttr);
    const ghostMat = inst.material.clone();
    ghostMat.transparent = true;
    if (singlePass) ghostMat.forceSinglePass = true;
    ghostMat.depthWrite = false;
    ghostMat.opacity = 1;
    ghostMat.userData = {};
    ghostMat.customProgramCacheKey = () => singlePass ? 'spotter-occ-ghost-tree' : 'spotter-occ-ghost';
    // Apply the instance fade after the material cutout, including the leaf atlas cutout.
    const fadeChunk = '#include <alphatest_fragment>';
    ghostMat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aAlpha;\nvarying float vOccAlpha;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvOccAlpha = aAlpha;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vOccAlpha;')
        .replace(fadeChunk, `${fadeChunk}\ndiffuseColor.a *= vOccAlpha;`);
    };
    const ghost = new THREE.InstancedMesh(ghostGeo, ghostMat, OCC_MAX_GHOST);
    ghost.setMatrixAt(0, this._occMat.identity());
    ghost.setColorAt(0, this._occCol.setHex(0xffffff));
    ghost.count = 0;
    ghost.visible = false;
    ghost.frustumCulled = false;
    ghost.renderOrder = 2;
    this.scene.add(ghost);

    const gIdx = this.occluders.length;
    this.occluders.push({ inst, alphas, alphaAttr, ghost, ghostAlphas, ghostAlphaAttr, maxGhost: OCC_MAX_GHOST });
    this.occMeshes.push(inst);
    this._occGroupByMesh.set(inst, gIdx);
    return gIdx;
  }

  _markOccluderHit(gIdx, id) {
    for (let k = 0; k < this._fadeCount; k++) {
      const e = this._fadePool[k];
      if (e.gIdx === gIdx && e.id === id) {
        e.seen = true;
        return;
      }
    }
    const grp = this.occluders[gIdx];
    if (!grp || this._groupFades[gIdx] >= grp.maxGhost || this._fadeCount >= OCC_MAX_FADES) return;
    const e = this._fadePool[this._fadeCount++];
    this._groupFades[gIdx]++;
    e.gIdx = gIdx;
    e.id = id;
    e.alpha = 1;
    e.seen = true;
  }

  // Single ray camera -> quad: fades hit crowns/bushes/buildings to ~25% opacity (easing back over ~0.4 s)
  // and returns whether line of sight was blocked (including terrain/trunks when checkLos is true).
  updateOccluders(camPos, quadPos, dt, checkLos = false) {
    this._occDir.subVectors(quadPos, camPos);
    const dist = this._occDir.length();
    for (let k = 0; k < this._fadeCount; k++) this._fadePool[k].seen = false;

    let losBlocked = false;
    const targets = checkLos ? this.losMeshes : this.occMeshes;
    const rayNear = this.camera?.near ?? 0.05;
    const rayFar = dist - 0.6;
    if (this.sceneMeshes?.updateBuildingFades(camPos, quadPos, dt, rayNear)) losBlocked = true;
    if (rayFar > rayNear && targets.length) {
      this._occDir.divideScalar(dist);
      this._occRay.set(camPos, this._occDir);
      this._occRay.near = rayNear;
      this._occRay.far = rayFar;
      this._occHits.length = 0;
      this._occRay.intersectObjects(targets, false, this._occHits);
      for (let i = 0; i < this._occHits.length; i++) {
        const hit = this._occHits[i];
        losBlocked = true;
        const gIdx = this._occGroupByMesh.get(hit.object);
        if (gIdx !== undefined && hit.instanceId !== undefined) {
          this._markOccluderHit(gIdx, hit.instanceId);
        }
      }
    }

    if (this._fadeCount === 0) return losBlocked;

    const gCount = this.occluders.length;
    for (let g = 0; g < gCount; g++) {
      this._ghostSlots[g] = 0;
      this._alphaDirty[g] = 0;
    }

    let k = 0;
    while (k < this._fadeCount) {
      const e = this._fadePool[k];
      const grp = this.occluders[e.gIdx];
      e.alpha = occluderFadeStep(e.alpha, e.seen, dt);
      if (!e.seen && e.alpha >= 0.995) {
        if (grp.alphas[e.id] < 0.995) {
          grp.alphas[e.id] = 1;
          this._alphaDirty[e.gIdx] = 1;
        }
        this._groupFades[e.gIdx]--;
        const lastIdx = --this._fadeCount;
        if (k < lastIdx) {
          const tail = this._fadePool[lastIdx];
          this._fadePool[lastIdx] = e;
          this._fadePool[k] = tail;
        }
        continue;
      }
      const slot = this._ghostSlots[e.gIdx];
      if (e.alpha < 0.995 && slot < grp.maxGhost) {
        if (grp.alphas[e.id] >= 0.995) {
          grp.alphas[e.id] = 0;
          this._alphaDirty[e.gIdx] = 1;
        }
        this._ghostSlots[e.gIdx] = slot + 1;
        grp.inst.getMatrixAt(e.id, this._occMat);
        grp.ghost.setMatrixAt(slot, this._occMat);
        if (grp.inst.instanceColor) grp.inst.getColorAt(e.id, this._occCol);
        else this._occCol.setHex(0xffffff);
        grp.ghost.setColorAt(slot, this._occCol);
        grp.ghostAlphas[slot] = e.alpha;
      } else if (grp.alphas[e.id] < 0.995) {
        grp.alphas[e.id] = 1;
        this._alphaDirty[e.gIdx] = 1;
      }
      k++;
    }

    for (let g = 0; g < gCount; g++) {
      const grp = this.occluders[g];
      if (this._alphaDirty[g]) grp.alphaAttr.needsUpdate = true;
      const slot = this._ghostSlots[g];
      if (slot > 0) {
        grp.ghost.count = slot;
        grp.ghost.visible = true;
        grp.ghost.instanceMatrix.needsUpdate = true;
        if (grp.ghost.instanceColor) grp.ghost.instanceColor.needsUpdate = true;
        grp.ghostAlphaAttr.needsUpdate = true;
      } else if (grp.ghost.visible) {
        grp.ghost.count = 0;
        grp.ghost.visible = false;
      }
    }
    return losBlocked;
  }

  resetOccluders() {
    this.sceneMeshes?.resetBuildingFades();
    if (!this.occluders?.length) return;
    for (let k = 0; k < this._fadeCount; k++) {
      const e = this._fadePool[k];
      const grp = this.occluders[e.gIdx];
      if (grp) grp.alphas[e.id] = 1;
    }
    this._fadeCount = 0;
    this._groupFades.fill(0);
    for (const grp of this.occluders) {
      grp.alphaAttr.needsUpdate = true;
      grp.ghost.count = 0;
      grp.ghost.visible = false;
    }
  }

  // Axis joining the two sides of a gap (the hoop faces across it). Each candidate scores how close
  // something tall is on both sides, plus how clear the way through is, so dense woodland, where
  // every direction has trees, still picks the line you'd actually fly.
  gapAxis(x, z, width) {
    let best = 0, bestScore = -Infinity;
    const reach = width / 2 + 5;
    for (let a = 0; a < 180; a += 10) {
      const t = (a * Math.PI) / 180, dx = Math.cos(t), dz = Math.sin(t);
      let score = 0;
      for (const s of [-1, 1]) {
        for (let d = Math.max(0.5, width / 2 - 1); d <= reach; d += 0.5) {
          const k = this.idx(x + s * dx * d, z + s * dz * d);
          if (k >= 0 && this.h[k] >= 3) { score += 1 - d / (reach + 1); break; }
        }
        for (let d = 1; d <= 8; d += 1) {
          const k = this.idx(x - s * dz * d, z + s * dx * d);
          if (k >= 0 && this.h[k] < 1.5) score += 0.08;
        }
      }
      if (score > bestScore) { bestScore = score; best = t; }
    }
    return best;
  }

  // a hoop the line flies through faces along the line there
  alignGatesToLine(gates) {
    if (!this.line || !gates.length) return;
    const p = new THREE.Vector3(), tan = new THREE.Vector3(), look = new THREE.Vector3();
    for (const g of new Set(gates)) {
      let bu = 0, bd = Infinity;
      for (let i = 0; i <= 400; i++) {
        this.line.getPointAt(i / 400, p);
        const d = p.distanceToSquared(g.centre);
        if (d < bd) { bd = d; bu = i / 400; }
      }
      this.line.getTangentAt(bu, tan);
      look.copy(g.centre).add(tan);
      g.ring.lookAt(look);
      g.halo.lookAt(look);
      if (g.hit) g.hit.lookAt(look);
      g.normal.copy(tan);
    }
  }

  buildMarkers() {
    const grp = (this.markers = new THREE.Group());
    this.gates = [];
    this.gateHits = [];
    this.gateRingGeo = new THREE.TorusGeometry(1, 0.06, 6, 24);
    this.gateHaloGeo = new THREE.TorusGeometry(1, 0.12, 6, 24);
    this.gateHitGeo = new THREE.CircleGeometry(1.15, 16);
    this.gateMats = {
      core: new THREE.MeshBasicMaterial({ color: 0xff3b7f, transparent: true, opacity: 0.95 }),
      halo: new THREE.MeshBasicMaterial({ color: 0xff3b7f, transparent: true, opacity: 0.25 }),
      hit: new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }),
    };
    for (const g of this.spot.gaps_list || []) {
      const [, , width, flank, dx, dy, ux, uy] = g;
      const x = dx, z = -dy;
      if (Math.abs(x) > this.half || Math.abs(z) > this.half) continue;
      const r = Math.max(width / 2, 1);
      const hasAxis = Number.isFinite(ux) && Number.isFinite(uy) && Math.hypot(ux, uy) > 1e-3;
      const y = hasAxis
        ? this.groundAt(x, z) + Math.max(1.5, Math.min(4, 0.45 * flank))
        : this.groundAt(x, z) + Math.min(Math.max(r + 0.6, 1.6), Math.max(flank - r, 1.6));
      const ring = new THREE.Mesh(this.gateRingGeo, this.gateMats.core);
      const halo = new THREE.Mesh(this.gateHaloGeo, this.gateMats.halo);
      const hit = new THREE.Mesh(this.gateHitGeo, this.gateMats.hit);
      ring.scale.setScalar(r);
      halo.scale.setScalar(r + 0.22);
      hit.scale.setScalar(r);
      ring.position.set(x, y, z);
      halo.position.set(x, y, z);
      hit.position.set(x, y, z);
      if (hasAxis) {
        const l = Math.hypot(ux, uy);
        const look = new THREE.Vector3(x + ux / l, y, z - uy / l);
        ring.lookAt(look);
        halo.lookAt(look);
        hit.lookAt(look);
      } else {
        const axis = this.gapAxis(x, z, width);
        ring.rotation.y = halo.rotation.y = hit.rotation.y = -axis + Math.PI / 2;
      }
      grp.add(ring, halo, hit);
      const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(ring.quaternion);
      const gate = {
        ring,
        halo,
        hit,
        centre: ring.position.clone(),
        normal,
        basePos: ring.position.clone(),
        baseQuat: ring.quaternion.clone(),
        baseNormal: normal.clone(),
        r,
        dx,
        dy,
        width,
      };
      hit.userData.gate = gate;
      ring.userData.gate = gate;
      halo.userData.gate = gate;
      this.gates.push(gate);
      this.gateHits.push(hit, ring, halo);
    }
    if (this.gateHits.length) this.wireGatePicker();
    const yellow = new THREE.LineBasicMaterial({ color: 0xffb800 });
    const unitPts = [];
    for (let a = 0; a <= 36; a++) unitPts.push(new THREE.Vector3(Math.cos((a / 36) * 2 * Math.PI), 0, Math.sin((a / 36) * 2 * Math.PI)));
    this.loneLoopGeo = new THREE.BufferGeometry().setFromPoints(unitPts);
    for (const t of this.spot.lone_list || []) {
      const [, , h, dx, dy] = t;
      const x = dx, z = -dy;
      if (Math.abs(x) > this.half || Math.abs(z) > this.half) continue;
      const rad = Math.max(5, h * 0.45);
      const loop = new THREE.Line(this.loneLoopGeo, yellow);
      loop.scale.setScalar(rad);
      loop.position.set(x, this.groundAt(x, z) + h * 0.5, z);
      grp.add(loop);
    }

    const to = this.spot.takeoff;
    const tx = to ? to.dx : 0, tz = to ? -to.dy : 0;
    this.padMesh = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 1.8, 0.14, 32), new THREE.MeshBasicMaterial({ color: 0xc6ff33 }));
    this.poleMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 12, 6), new THREE.MeshBasicMaterial({ color: 0xc6ff33 }));
    grp.add(this.padMesh, this.poleMesh);
    this.placeTakeoffPad(tx, tz);

    if (this.radiusM) {
      const pts = [];
      for (let a = 0; a <= 96; a++) {
        const t = (a / 96) * 2 * Math.PI, x = Math.cos(t) * this.radiusM, z = Math.sin(t) * this.radiusM;
        pts.push(new THREE.Vector3(x, this.groundAt(x, z) + 0.6, z));
      }
      grp.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 4, gapSize: 3 })));
      grp.children.at(-1).computeLineDistances();
    }

    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 44px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', 32, 34);
    const north = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    north.scale.set(16, 16, 1);
    north.position.set(0, this.groundAt(0, -this.half + 4) + 12, -this.half - 10);
    grp.add(north);
    this.scene.add(grp);
  }

  placeTakeoffPad(x, z) {
    const g = this.groundAt(x, z);
    this.padMesh.position.set(x, g + 0.08, z);
    this.poleMesh.position.set(x, g + 6, z);
    this.takeoff = new THREE.Vector3(x, g + 0.3, z);
  }

  // ---------- "Real gap?" click-to-flag popover on hoop/gate meshes

  wireGatePicker() {
    if (this.onGateDown || !this.canvas) return;
    this.onGateDown = (e) => {
      if (e.button > 0) return;
      this._tapDown = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
    };
    this.onGateUp = (e) => {
      const down = this._tapDown;
      if (!down || e.pointerId !== down.id) return;
      this._tapDown = null;
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) >= 8 || performance.now() - down.t >= 450) return;
      if (this.editor || this.movingPad || this.planner?.placing || this.planner?.drag) return;
      if (this.play && !this.play.paused) {
        this.closeGapPop();
        return;
      }
      if (!this.gateHits?.length) {
        this.closeGapPop();
        return;
      }
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      this._pickNdc.set(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this._pickRay.setFromCamera(this._pickNdc, this.camera);
      const hit = this._pickRay.intersectObjects(this.gateHits, false)[0];
      if (!hit?.object?.userData?.gate) {
        this.closeGapPop();
        return;
      }
      if (this.terrainMesh) {
        const terr = this._pickRay.intersectObject(this.terrainMesh, false)[0];
        if (terr && terr.distance + 0.6 < hit.distance) {
          this.closeGapPop();
          return;
        }
      }
      this.openGapPop(hit.object.userData.gate, e.clientX, e.clientY);
    };
    this.canvas.addEventListener('pointerdown', this.onGateDown);
    this.canvas.addEventListener('pointerup', this.onGateUp);
  }

  openGapPop(gate, clientX, clientY) {
    this.closeGapPop();
    const pop = el('div', { class: 'p3d-gap-pop', role: 'dialog', 'aria-label': 'Is this gap real?' });
    const stop = (e) => e.stopPropagation();
    pop.addEventListener('pointerdown', stop);
    pop.addEventListener('pointerup', stop);
    pop.addEventListener('click', stop);

    const q = el('span', { class: 'p3d-gap-q' }, 'Is this gap real?');
    const yesBtn = el('button', {
      type: 'button',
      class: `p3d-gap-btn${gate.voted === 'yes' ? ' on' : ''}`,
      'aria-label': 'Yes, real gap',
      onclick: () => vote(true),
    }, '👍');
    const noBtn = el('button', {
      type: 'button',
      class: `p3d-gap-btn${gate.voted === 'no' ? ' on' : ''}`,
      'aria-label': 'No, not a real gap',
      onclick: () => vote(false),
    }, '👎');
    const xBtn = el('button', {
      type: 'button',
      class: 'p3d-gap-x',
      'aria-label': 'Close',
      html: svgMarkup('close'),
      onclick: () => this.closeGapPop(),
    });
    pop.append(q, yesBtn, noBtn, xBtn);

    const vote = async (real) => {
      gate.voted = real ? 'yes' : 'no';
      yesBtn.disabled = noBtn.disabled = true;
      yesBtn.classList.toggle('on', real);
      noBtn.classList.toggle('on', !real);
      const dx = Math.round(gate.dx * 10) / 10;
      const dy = Math.round(gate.dy * 10) / 10;
      const note = `gap dx=${dx} dy=${dy} real=${gate.voted}`;
      q.textContent = 'Saving…';
      let saved = false;
      if (this.spot?.id && hasServer()) {
        try {
          await sendSpotFlag(this.profile, this.spot.id, 'gap', note);
          saved = true;
        } catch { /* offline */ }
      }
      if (this.gapPop !== pop) return;
      q.textContent = saved ? 'Thanks!' : 'Noted';
      this.gapPopTimer = setTimeout(() => {
        if (this.gapPop === pop) this.closeGapPop();
      }, 950);
    };

    this.gapPop = pop;
    this.stage.append(pop);

    // Anchor near the tapped hoop and clamp inside the stage so it never clips on 390px screens
    const sr = this.stage.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const pad = 8;
    const rawLeft = clientX - sr.left - pr.width / 2;
    const rawTop = clientY - sr.top - pr.height - 14;
    const left = Math.max(pad, Math.min(sr.width - pr.width - pad, rawLeft));
    const top = rawTop >= pad
      ? rawTop
      : Math.max(pad, Math.min(sr.height - pr.height - pad, clientY - sr.top + 14));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  closeGapPop() {
    if (this.gapPopTimer) {
      clearTimeout(this.gapPopTimer);
      this.gapPopTimer = null;
    }
    if (this.gapPop) {
      this.gapPop.remove();
      this.gapPop = null;
    }
  }

  // ---------- signal planner (signal3d.js): pilot + antennas -> green / amber / red ground

  // First visits: point at the Signal planner, which is easy to miss in the tool row.
  // Shown on up to 3 spot opens, gone for good once Signal is opened or the tip is closed.
  signalTip() {
    const KEY = 'fpvspots:tip-signal';
    let n = 0;
    try { n = Number(localStorage.getItem(KEY) || 0); } catch { return; }
    if (n >= 3 || !this.signalBtn || this.tipShown) return;
    this.tipShown = true;
    try { localStorage.setItem(KEY, String(n + 1)); } catch { /* private mode */ }
    this.signalBtn.classList.add('p3d-pulse');
    const close = el('span', { class: 'p3d-tip-x', role: 'button', 'aria-label': 'Hide tip', html: svgMarkup('close') });
    const tip = el('button', { class: 'p3d-tip', type: 'button' },
      el('span', { class: 'p3d-tip-ico', html: svgMarkup('vtx') }),
      el('span', {}, el('b', {}, 'Try Signal: '), 'stand anywhere and see where your video holds up'),
      close);
    this.tipDone = (forever = true) => {
      tip.remove();
      this.signalBtn?.classList.remove('p3d-pulse');
      this.tipDone = null;
      if (forever) try { localStorage.setItem(KEY, '9'); } catch { /* ignore */ }
    };
    tip.addEventListener('click', (e) => {
      e.stopPropagation();
      const x = e.target.closest('.p3d-tip-x');
      this.tipDone();
      if (!x) this.toggleSignal();
    });
    this.stage.append(tip);
    setTimeout(() => this.tipDone && tip.isConnected && this.tipDone(false), 14000);
  }

  // Where to stand needs a line; without one the button opens the line editor to draw it
  toggleStand() {
    this.tipDone?.();
    if (!this.flightPath) return this.startEdit();
    if (this.stand?.on) return this.stand.close();
    if (this.standLoading) return;
    this.standLoading = import('./standui.js').then(({ StandFinder }) => {
      this.standLoading = null;
      if (this.disposed) return;
      (this.stand ||= new StandFinder(this)).open();
    }).catch(() => { this.standLoading = null; });
  }

  toggleSignal() {
    this.tipDone?.();
    (this.planner ||= new SignalPlanner(this)).toggle();
  }

  // The simulator (sim/), loaded on tap
  /** look: only to look around, no quad (touch screens) */
  flyIt(look = false) {
    this.tipDone?.();
    if (this.sim || this.simLoading || !this.renderer) return;
    if (this.play) this.stopLine();
    if (this.editor) this.stopEdit();
    if (this.movingPad) this.toggleMovePad(false);
    if (!this.wrap.classList.contains('full')) this.toggleFull(true);
    this.flyBtn?.classList.add('busy');
    this.simLoading = import('./sim/flysim.js').then(async ({ FlySim }) => {
      while (this.building && !this.disposed) await new Promise((r) => setTimeout(r, 50));   // still compiling the view
      if (this.disposed || !this.wrap.classList.contains('full')) return;
      new FlySim(this, { eyes: look }).open();
    }).catch((e) => {
      console.warn('sim:', e);
      this.sim?.close();
      this.updateTag('The simulator didn\u2019t load. Try again.');
    }).finally(() => { this.simLoading = null; this.flyBtn?.classList.remove('busy'); });
  }

  get signalOn() {
    return !!this.planner?.on;
  }

  signalAt(x, y, z) {
    return this.signalOn ? this.planner.signalAt(x, y, z) : null;
  }

  onSignalChanged() {
    this.colourLine?.();
  }

  toggleMovePad(want) {
    this.movingPad = want ?? !this.movingPad;
    this.moveBtn?.classList.toggle('on', this.movingPad);
    this.canvas.style.cursor = this.movingPad ? 'crosshair' : '';
    if (this.movingPad) {
      if (!this.wrap.classList.contains('full')) this.toggleFull(true);
      this.updateTag('Tap ground to move take-off pad');
      if (!this.onPadClick) {
        this.onPadClick = (e) => {
          if (!this.movingPad || !this.terrainMesh) return;
          const rect = this.canvas.getBoundingClientRect();
          const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
          const rc = new THREE.Raycaster();
          rc.setFromCamera(ndc, this.camera);
          const hit = rc.intersectObject(this.terrainMesh)[0];
          if (!hit) return;
          this.placeTakeoffPad(hit.point.x, hit.point.z);
          this.toggleMovePad(false);
          if (this.tube && !this.signalOn) this.colourLine();
        };
        this.canvas.addEventListener('click', this.onPadClick);
      }
    } else {
      if (this.signalOn) this.planner.compute();
      else this.updateTag();
    }
  }

  // ---------- the suggested line + banking 3D FPV quad

  buildQuadMesh() {
    const g = new THREE.Group();
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x161b22, roughness: 0.4, metalness: 0.5 });
    const armGeo = new THREE.BoxGeometry(0.14, 0.05, 1.55);
    const a1 = new THREE.Mesh(armGeo, frameMat);
    a1.rotation.y = Math.PI / 4;
    const a2 = new THREE.Mesh(armGeo, frameMat);
    a2.rotation.y = -Math.PI / 4;
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.16, 0.72), frameMat);
    body.position.y = 0.06;
    const cam = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.2, 0.2), new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3 }));
    cam.position.set(0, 0.16, 0.22);
    const rearLed = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.06, 0.06), new THREE.MeshBasicMaterial({ color: 0xc6ff33 }));
    rearLed.position.set(0, 0.06, -0.37);
    const frontLed = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.05, 0.05), new THREE.MeshBasicMaterial({ color: 0xff3b7f }));
    frontLed.position.set(0, 0.04, 0.37);
    g.add(a1, a2, body, cam, rearLed, frontLed);

    this.props = [];
    const propGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.02, 10);
    const propMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.48 });
    for (const [px, pz] of [[-0.55, 0.55], [0.55, 0.55], [-0.55, -0.55], [0.55, -0.55]]) {
      const p = new THREE.Mesh(propGeo, propMat);
      p.position.set(px, 0.07, pz);
      g.add(p);
      this.props.push(p);
    }
    g.scale.setScalar(1.35);
    this.dressQuad(g);
    return g;
  }

  // The simulator's model of the drone you picked takes the plain one's place once it's here, blown up to the same size
  // (a real one would be a dot from the chase camera)
  async dressQuad(g) {
    try {
      const [{ DroneModel }, { QUADS, quadForProfile }] = await Promise.all([import('./sim/dronemodel.js'), import('./sim/quads.js')]);
      if (this.disposed || this.quad !== g) return;
      const key = quadForProfile(this.profile), spec = QUADS[key], model = new DroneModel(key, spec, this.renderer);
      model.group.rotation.y = Math.PI;          // here the nose is +z
      model.group.scale.setScalar(0.55 / spec.arm[0]);
      model.spin([0.4, 0.4, 0.4, 0.4], 0.1);
      // it has to stand out against dark woods at dusk as well: lit a little from within, props you can't miss
      const { solid, print } = model.mats, bright = { freestyle5: 0xc6ff33, cine5: 0x38bdf8, whoop85: 0x6cc4ff }[key];
      solid.emissive.set(0x39404c); print.emissive.set(0xffffff); print.emissiveMap = print.map; print.emissiveIntensity = 0.45;
      for (const q of model.props) { q.disc.material.color.set(bright); q.disc.material.opacity = 2.4; }
      const plain = [...g.children];
      if (!await precompile(this.renderer, model.group, this.camera, this.scene, () => !this.disposed && this.quad === g)) { model.dispose(); return; }
      g.add(model.group);
      for (const o of plain) { o.removeFromParent(); o.geometry.dispose(); o.material.dispose(); }
      this.quadModel = model;
      this.props = model.props.map((q) => q.disc);
      this.render();
    } catch (e) { console.warn('drone model', e); }
  }

  buildLosRing() {
    const geo = new THREE.RingGeometry(0.92, 1.32, 28);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xff3b5c,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(geo, mat);
    ring.renderOrder = 10;
    ring.visible = false;
    return ring;
  }

  initLines() {
    const raw = Array.isArray(this.spot.lines) && this.spot.lines.length
      ? this.spot.lines
      : (this.spot.line ? [this.spot.line] : []);
    this.availableLines = raw.filter((l) => l?.moves?.length);
    this.padHome = this.takeoff ? { x: this.takeoff.x, z: this.takeoff.z } : null;
    this.editable = !this.spot.shot && Boolean(this.spot.id) && Boolean(this.takeoff);
    const mine = this.editable ? this.sharedLine || myLine(this.profile, this.center) : null;
    if (mine?.moves?.length) this.availableLines.unshift(mine);
    this.activeLineIdx = 0;
    this.lineSigOn = store(LINE_SIG_KEY, true) !== false;
    this.lineSigCache = new Map();
  }

  orderedLineEntries() {
    if (!this.availableLines?.length) return [];
    const seen = new Set();
    const list = [];
    for (let idx = 0; idx < this.availableLines.length; idx++) {
      const line = this.availableLines[idx];
      const style = line.style || `line-${idx}`;
      if (seen.has(style)) continue;
      seen.add(style);
      const order = STYLE_ORDER.indexOf(style);
      list.push({
        idx,
        style,
        label: style === 'custom' && this.sharedLine ? 'Shared' : STYLE_LABEL[style] || `Line ${idx + 1}`,
        order: order >= 0 ? order : 99 + idx,
      });
    }
    list.sort((a, b) => a.order - b.order);
    return list;
  }

  clearLineMeshes() {
    this.lineSigTask?.cancel();
    this.lineSigTask = this.lineSigPendingKey = this.lineSig = null;
    this._sigStripKey = null;
    this.lineCards = [];
    if (this.tube) {
      this.markers?.remove(this.tube);
      this.tube.geometry?.dispose();
      this.tube.material?.dispose();
      this.tube = null;
    }
    for (const sp of this.lineSprites || []) {
      this.markers?.remove(sp);
      sp.material?.map?.dispose();
      sp.material?.dispose();
    }
    for (const g of this.gates || []) {
      if (!g.basePos) continue;
      g.ring.position.copy(g.basePos);
      g.halo.position.copy(g.basePos);
      g.hit.position.copy(g.basePos);
      g.ring.quaternion.copy(g.baseQuat);
      g.halo.quaternion.copy(g.baseQuat);
      g.hit.quaternion.copy(g.baseQuat);
      g.centre.copy(g.basePos);
      g.normal.copy(g.baseNormal);
    }
    this.line = null;
    this.linePlan = null;
    this.flightPath = null;
    this.lineSprites = [];
    this.lineMoves = [];
  }

  buildLine() {
    this.clearLineMeshes();
    const activeLine = this.availableLines?.[this.activeLineIdx] || null;
    if (!activeLine && this.spot.shot) return this.buildShot(this.spot.shot);
    if (!activeLine) return;
    // an edited line brings its own take-off; going back to a suggested one puts the pad back
    if (activeLine.takeoff) {
      this.placeTakeoffPad(activeLine.takeoff[0], -activeLine.takeoff[1]);
      this.padMoved = true;
    } else if (this.padMoved && this.padHome) {
      this.placeTakeoffPad(this.padHome.x, this.padHome.z);
      this.padMoved = false;
    }

    const plan = planWaypoints(activeLine, {
      takeoff: { x: this.takeoff.x, y: this.takeoff.y, z: this.takeoff.z },
      groundAt: (x, z) => this.groundAt(x, z),
      topAt: (x, z, y) => this.topAt(x, z, y),
      deckHeightAt: (x, z) => {
        const k = this.idx(x, z);
        return k >= 0 ? this.h[k] : 12;
      },
      findGate: (x, z, maxD = 6) => {
        let best = null, bd = maxD;
        for (const g of this.gates || []) {
          const d = Math.hypot(g.centre.x - x, g.centre.z - z);
          if (d < bd) { best = g; bd = d; }
        }
        return best;
      },
      findTree: (x, z, maxD = 8) => this.nearest(this.spot.lone_list, x, z, 3, 4, maxD),
      half: this.half,
      profile: this.profile,
    });
    if (plan.points.length < 2) return;

    // Orient v2 hoops explicitly along their BNG flight axis; keep alignGatesToLine only for v1
    const v1Gates = [];
    const look = new THREE.Vector3();
    for (const g of plan.gates) {
      if (!g.gateObj) continue;
      if (g.alignToLine) {
        v1Gates.push(g.gateObj);
      } else if (g.axis) {
        const gt = g.gateObj;
        gt.ring.position.y = gt.halo.position.y = gt.hit.position.y = g.centre.y;
        gt.centre.y = g.centre.y;
        look.set(gt.centre.x + g.axis.x, g.centre.y, gt.centre.z + g.axis.z);
        gt.ring.lookAt(look);
        gt.halo.lookAt(look);
        gt.hit.lookAt(look);
        gt.normal.set(g.axis.x, 0, g.axis.z).normalize();
      }
    }

    const clampGates = plan.gates.map((g) => g.centre);
    const fp = buildFlightPath(plan, {
      profile: this.profile,
      stepM: 0.5,
      clamp: {
        groundAt: (x, z) => this.groundAt(x, z),
        topAt: (x, z, y) => this.topAt(x, z, y),
        gates: clampGates,
      },
    });
    if (fp.positions.length < 2) return;

    this.flightPath = fp;
    this.linePlan = plan;
    if (activeLine.style === 'custom') activeLine.length_m = Math.round(fp.totalLength);

    // Subsample every ~1 m by arc length (fp.s) so tube density stays uniform regardless of fp sample spacing
    const tubePts = [];
    const P = fp.positions;
    const S = fp.s;
    let lastKeptS = -Infinity;
    for (let i = 0; i < P.length; i++) {
      const si = S ? S[i] : i;
      if (i === 0 || i === P.length - 1 || si - lastKeptS >= 1) {
        const p = P[i];
        const prev = tubePts[tubePts.length - 1];
        if (!prev || (prev.x - p.x) ** 2 + (prev.y - p.y) ** 2 + (prev.z - p.z) ** 2 > 0.01) {
          tubePts.push(new THREE.Vector3(p.x, p.y, p.z));
          lastKeptS = si;
        }
      }
    }
    if (tubePts.length < 2) {
      const a = P[0], b = P[P.length - 1];
      tubePts.length = 0;
      tubePts.push(new THREE.Vector3(a.x, a.y, a.z), new THREE.Vector3(b.x, b.y, b.z));
    }
    this.line = new THREE.CatmullRomCurve3(tubePts, false, 'centripetal');
    this.line.arcLengthDivisions = Math.max(200, Math.min(800, tubePts.length));
    const len = this.line.getLength();
    const segs = Math.min(480, Math.max(80, Math.round(len / 1.4)));
    this.tube = new THREE.Mesh(
      new THREE.TubeGeometry(this.line, segs, 0.36, 6, false),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.88 }),
    );
    this.markers.add(this.tube);

    this.lineMoves = fp.moves.map((mv, i) => {
      const ap = fp.positions[mv.anchorIdx] || mv.mark;
      const my = Math.max(mv.mark.y, ap.y + 3);
      const sp = this.numberSprite(i + 1, mv.colour, new THREE.Vector3(mv.mark.x, my, mv.mark.z));
      this.lineSprites.push(sp);
      this.markers.add(sp);
      return {
        kind: mv.kind,
        trick: mv.trick,
        label: mv.name,
        diff: mv.diff,
        u: mv.u,
        tStart: mv.startTime,
        tEnd: mv.endTime,
        tAnchor: mv.anchorTime,
        colour: mv.colour,
      };
    });

    if (v1Gates.length) this.alignGatesToLine(v1Gates);
    this.lineCards = moveCards(activeLine, fp, {
      spot: this.spot,
      groundAt: (x, z) => this.groundAt(x, z),
      topAt: (x, z, y) => this.topAt(x, z, y),
      half: this.half,
    });
    if (this.lineSumEl) this.lineSumEl.textContent = lineSummary(activeLine, this.half);
    this.colourLine();
  }

  // ---------- editing the line

  startEdit() {
    if (this.editor || !this.editable || !this.controls) return;
    this.toggleFull(true);
    this.stand?.close();
    if (this.play) this.stopLine();
    if (this.signalOn) this.toggleSignal();
    if (this.movingPad) this.toggleMovePad(false);
    this.closeGapPop();
    this.tipDone?.(false);
    const active = this.availableLines[this.activeLineIdx] || null;
    const pad = [this.takeoff.x, -this.takeoff.z];
    const suggested = this.availableLines.find((l) => l.style !== 'custom') || null;
    const home = active?.style === 'custom' && this.padHome ? [this.padHome.x, -this.padHome.z] : pad;
    const line = toCustom(active, active?.takeoff || pad, this.half);
    if (active?.style === 'custom') this.availableLines.shift();
    this.availableLines.unshift(line);
    this.activeLineIdx = 0;
    this.wrap.classList.add('editing');
    const { mouseButtons: mb, touches: tc } = this.controls;
    this.dragBefore = { LEFT: mb.LEFT, RIGHT: mb.RIGHT, ONE: tc.ONE };
    mb.LEFT = THREE.MOUSE.PAN;
    mb.RIGHT = THREE.MOUSE.ROTATE;
    tc.ONE = THREE.TOUCH.PAN;
    let touched = false;
    this.editor = new LineEditor(this, {
      line,
      original: active?.style === 'custom' && suggested ? toCustom(suggested, home, this.half) : line,
      onChange: (l) => {
        touched = true;
        if (this.sharedLine) forgetSharedLink();
        this.sharedLine = null;        // changed, so it's yours now
        saveMyLine(this.profile, this.center, l);
      },
      onDone: (l, { watch }) => this.stopEdit({ watch }),
      onShare: (l) => this.shareLine(l),
    });
    if (this.sharedLine && myLine(this.profile, this.center)) this.editor.say('You already have a line here. Changing this one replaces it.');
    this.editor.untouched = () => !touched && active?.style !== 'custom';
  }

  // Where to stand -> "Stand here": the line becomes yours, taking off at (x, z), kept like an edited line.
  standHere(x, z) {
    const active = this.availableLines?.[this.activeLineIdx];
    if (!active || !this.editable) return false;
    const line = toCustom(active, [x, -z], this.half);
    if (active.style === 'custom') this.availableLines.splice(this.activeLineIdx, 1);
    this.availableLines.unshift(line);
    this.activeLineIdx = 0;
    this.sharedLine = null;
    saveMyLine(this.profile, this.center, line);
    this.buildLine();
    this.refreshLineUI();
    this.render();
    return true;
  }

  // Called by the editor on every change: swap the line in, fly it, hand back the solved path.
  showEdited(line) {
    this.availableLines[0] = line;
    this.buildLine();
    for (const sp of this.lineSprites) sp.visible = false;
    if (!this.linePlan && line.takeoff) this.placeTakeoffPad(line.takeoff[0], -line.takeoff[1]);
    return this.linePlan ? { plan: this.linePlan, fp: this.flightPath } : null;
  }

  stopEdit({ watch = false } = {}) {
    const ed = this.editor;
    if (!ed) return;
    // opened and closed without a change, or everything removed: leave the suggested lines as they were
    const drop = ed.untouched() || !ed.line.moves.length;
    ed.dispose();
    this.editor = null;
    this.wrap.classList.remove('editing');
    const { mouseButtons: mb, touches: tc } = this.controls;
    mb.LEFT = this.dragBefore.LEFT;
    mb.RIGHT = this.dragBefore.RIGHT;
    tc.ONE = this.dragBefore.ONE;
    if (drop) this.availableLines.shift();
    this.activeLineIdx = 0;
    this.buildLine();
    this.refreshLineUI();
    if (watch && this.line) this.playLine(false);
    else this.render();
  }

  // the set of lines changed: chips, the play button and the cached scrubber follow
  refreshLineUI() {
    this.styleChipEls = [];
    this.scrubEl?.remove();
    this.scrubEl = null;
    for (const host of [this.rowStyles, this.fullStylesEl]) {
      const chips = this.makeStyleChips();
      host?.replaceChildren(...(chips ? [chips] : []));
      if (host) host.hidden = !chips;
    }
    this.syncLineBtns();
    if (this.editBtn) this.editBtn.lastChild.textContent = this.editLabel();
    if (this.lineSumEl) {
      this.lineSumEl.textContent = this.line ? lineSummary(this.availableLines[this.activeLineIdx], this.half) : '';
    }
  }

  syncLineBtns() {
    for (const b of [this.playBtn, this.clipBtn]) if (b) b.hidden = !this.line;
    if (this.standBtn) {
      this.standBtn.lastChild.textContent = this.flightPath ? 'Where to stand' : 'Draw a line first';
      this.standBtn.title = this.flightPath ? 'Find the best places to stand for this line' : 'Where to stand works out from a line: draw one first';
    }
    if (this.vidBtn) this.vidBtn.hidden = !this.line || !this.canFilm;
  }

  editLabel() {
    return this.availableLines?.length ? 'Edit line' : 'Draw a line';
  }

  async shareLine(line) {
    const url = this.shareUrl?.(encodeLine(line, this.center));
    if (!url) return 'Sharing isn\u2019t available here';
    try {
      if (navigator.share && COARSE.matches) {
        await navigator.share({ title: `My line at ${this.spot.title || 'this spot'} (Spotter)`, url });
        return 'Shared';
      }
      await navigator.clipboard.writeText(url);
      return 'Link copied. Anyone who opens it sees your line.';
    } catch (e) {
      return e?.name === 'AbortError' ? '' : `Copy this link: ${url}`;
    }
  }

  selectLine(idx) {
    if (!this.availableLines?.length || idx < 0 || idx >= this.availableLines.length) return;
    if (idx === this.activeLineIdx) return;
    const wasPlaying = Boolean(this.play);
    const prevRate = this.play?.rate ?? 1;
    if (wasPlaying) this.stopLine();
    this.activeLineIdx = idx;
    this.buildLine();
    this.syncStyleChips();
    if (wasPlaying && this.line) {
      this.playLine(false);
      this.setPlayRate(prevRate);
    } else {
      this.render();
    }
  }

  syncStyleChips() {
    for (const btn of this.styleChipEls || []) {
      const on = Number(btn.dataset.lineIdx) === this.activeLineIdx;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }

  drawLine(pts, lineGates = [], moveAnchors = []) {
    if (pts.length < 2) return;
    // Sample the raw curve every ~1 m and clamp against ground + obstacles (exempting flown-through gates)
    const raw = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    const rawLen = raw.getLength();
    const tmp = new THREE.Vector3();
    const sampled = rawLen > 0.5
      ? sampleCurveAtStep((u) => raw.getPointAt(u, tmp), rawLen, 1)
      : pts.map((p) => ({ x: p.x, y: p.y, z: p.z }));
    const clamped = clampLinePoints(sampled, {
      groundAt: (x, z) => this.groundAt(x, z),
      topAt: (x, z, y) => this.topAt(x, z, y),
      gates: lineGates,
    });
    const finalPts = clamped.map((p) => new THREE.Vector3(p.x, p.y, p.z));
    this.line = new THREE.CatmullRomCurve3(finalPts, false, 'centripetal');
    this.line.arcLengthDivisions = Math.max(200, Math.min(800, finalPts.length));
    const len = this.line.getLength();
    const segs = Math.min(420, Math.max(80, Math.round(len / 1.5)));
    this.tube = new THREE.Mesh(
      new THREE.TubeGeometry(this.line, segs, 0.36, 6, false),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.88 }),
    );
    this.markers.add(this.tube);
    this.colourLine();

    // Resample the clamped curve uniformly by its own arc length so move ticks match getPointAt(u)
    const arcSamples = len > 0.5
      ? sampleCurveAtStep((u) => this.line.getPointAt(u, tmp), len, 1)
      : clamped;

    // Map each move anchor monotonically along the clamped curve's arc length for the scrubber timeline
    if (moveAnchors.length && arcSamples.length > 1) {
      const rawCum = new Float64Array(pts.length);
      for (let i = 1; i < pts.length; i++) rawCum[i] = rawCum[i - 1] + pts[i].distanceTo(pts[i - 1]);
      const rawTotal = rawCum[pts.length - 1] || 1;
      const clampedCum = new Float64Array(clamped.length);
      for (let i = 1; i < clamped.length; i++) {
        const a = clamped[i - 1], b = clamped[i];
        clampedCum[i] = clampedCum[i - 1] + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      }
      const clampedTotal = clampedCum[clamped.length - 1] || 1;
      const lastC = clamped.length - 1;
      const lastA = arcSamples.length - 1;
      let minRawIdx = 0;
      let minArcIdx = 0;
      this.lineMoves = moveAnchors.map((ma, i) => {
        const rawHint = Math.round((rawCum[ma.rawIdx] / rawTotal) * lastC);
        const rLo = Math.max(minRawIdx, rawHint - 30);
        const rHi = Math.min(lastC, rawHint + 30);
        let bestRaw = Math.max(minRawIdx, Math.min(lastC, rawHint));
        let rBd = Infinity;
        for (let s = rLo; s <= rHi; s++) {
          const cp = clamped[s];
          const d = (cp.x - ma.pt.x) ** 2 + (cp.z - ma.pt.z) ** 2;
          if (d < rBd) { rBd = d; bestRaw = s; }
        }
        minRawIdx = bestRaw;

        const arcHint = Math.round((clampedCum[bestRaw] / clampedTotal) * lastA);
        const aLo = Math.max(minArcIdx, arcHint - 24);
        const aHi = Math.min(lastA, arcHint + 24);
        let bestArc = Math.max(minArcIdx, Math.min(lastA, arcHint));
        let aBd = Infinity;
        for (let s = aLo; s <= aHi; s++) {
          const ap = arcSamples[s];
          const d = (ap.x - ma.pt.x) ** 2 + (ap.z - ma.pt.z) ** 2;
          if (d < aBd) { aBd = d; bestArc = s; }
        }
        minArcIdx = bestArc;

        const u = bestArc / lastA;
        const sp = this.lineSprites[i];
        if (sp && sp.position.y < arcSamples[bestArc].y + 2.5) sp.position.y = arcSamples[bestArc].y + 3;
        return { kind: ma.kind, label: ma.kind, u, m: u * len, colour: ma.colour };
      });
    } else {
      this.lineMoves = [];
    }

  }

  // Active signal pilot + kit for the Watch line: follows the Signal planner while open,
  // otherwise stands at the take-off pad (eye height 1.7 m) with saved/planner kit settings.
  lineSigSource() {
    if (!this.flightPath || this.shotLook) return null;
    if (this.standPilot) {
      const p = this.standPilot, st = this.planner?.settings || savedSignalSettings();
      const key = ['stand', this.activeLineIdx, this.profile, p.x.toFixed(1), p.z.toFixed(1), st.antenna, st.powerMw, st.system].join('|');
      return { key, pilot: { ...p }, settings: { ...st } };
    }
    if (this.signalOn && this.planner) {
      const p = this.planner.pilotPos();
      const st = this.planner.settings;
      const key = ['plan', this.activeLineIdx, this.profile, p.x.toFixed(1), p.z.toFixed(1),
        Math.round(p.heading), st.antenna, st.powerMw, st.system].join('|');
      return { key, pilot: p, settings: { ...st } };
    }
    if (!this.takeoff) return null;
    const st = this.planner?.settings || savedSignalSettings();
    const t = this.takeoff;
    const key = ['pad', this.activeLineIdx, this.profile, t.x.toFixed(1), t.z.toFixed(1),
      st.antenna, st.powerMw, st.system].join('|');
    return { key, pilot: { x: t.x, z: t.z, y: this.groundAt(t.x, t.z) + PILOT_EYE }, settings: { ...st } };
  }

  // Whether signal colouring is active on the current Watch line (chip controls playback; outside
  // playback opening the Signal planner also colours the line).
  wantLineSig() {
    if (this.vid) return false;      // the colours mean nothing without the app round them
    if (this.standPilot && !this.play) return true;
    return this.play ? !!this.lineSigOn : (!!this.lineSigOn || this.signalOn);
  }

  // Colour the line green / amber / red by video signal. Watch lines always use the idle-time
  // linesignal.js job (cached per pilot + kit) so tube, scrubber and cards stay in agreement.
  colourLine() {
    if (!this.flightPath) {
      this.syncLineSigUI(null);
      if (!this.tube) return;
      const geo = this.tube.geometry, mat = this.tube.material;
      if (!this.signalOn) {
        mat.vertexColors = false;
        mat.color.set(0x38bdf8);
        mat.needsUpdate = true;
        return;
      }
      const { tubularSegments: segs, radialSegments: rad } = geo.parameters;
      const col = new Float32Array((segs + 1) * (rad + 1) * 3), c = new THREE.Color(), pt = new THREE.Vector3();
      for (let i = 0; i <= segs; i++) {
        this.line.getPointAt(i / segs, pt);
        c.setHex(ZONE_HEX[this.signalAt(pt.x, pt.y, pt.z) ?? 0]);
        for (let j = 0; j <= rad; j++) c.toArray(col, (i * (rad + 1) + j) * 3);
      }
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      mat.vertexColors = true;
      mat.color.set(0xffffff);
      mat.needsUpdate = true;
      return;
    }
    const want = this.wantLineSig();
    if (!want) {
      this.lineSigTask?.cancel();
      this.lineSigTask = this.lineSigPendingKey = null;
    }
    const sig = want ? this.currentLineSig() : null;
    this.syncLineSigUI(sig);
    if (!this.tube) return;
    if (sig) return this.paintLineSig(sig);
    if (!want) {
      const mat = this.tube.material;
      mat.vertexColors = false;
      mat.color.set(0x38bdf8);
      mat.needsUpdate = true;
    }
  }

  // vertex colours on the existing tube from line-signal zones (tube u ~ s / path length)
  paintLineSig(sig) {
    const geo = this.tube.geometry, mat = this.tube.material;
    const { tubularSegments: segs, radialSegments: rad } = geo.parameters;
    const L = this.flightPath?.totalLength || 0, s = sig.s, n = s.length;
    if (!n || !(L > 0)) return;
    const col = new Float32Array((segs + 1) * (rad + 1) * 3), c = new THREE.Color();
    let k = 0;
    for (let i = 0; i <= segs; i++) {
      const si = (i / segs) * L;
      while (k < n - 1 && (s[k] + s[k + 1]) / 2 < si) k++;
      c.setHex(ZONE_HEX[sig.zones[k] ?? 0]);
      for (let j = 0; j <= rad; j++) c.toArray(col, (i * (rad + 1) + j) * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    mat.vertexColors = true;
    mat.color.set(0xffffff);
    mat.needsUpdate = true;
  }

  // Finished line signal for the active pilot + kit, or null (and starts computing it if needed).
  currentLineSig() {
    if (!this.wantLineSig()) return null;
    const src = this.lineSigSource();
    if (!src) return null;
    if (this.lineSig?.key === src.key) return this.lineSig;
    const hit = this.lineSigCache?.get(src.key);
    if (hit) return (this.lineSig = hit);
    this.startLineSig(src);
    return null;
  }

  startLineSig(src) {
    const { key, pilot, settings } = src;
    if (this.lineSigPendingKey === key) return;
    this.lineSigTask?.cancel();
    this.lineSigPendingKey = key;
    const fp = this.flightPath;
    const job = marginJob(fp, pilot, settings, this.getSignalGrid());
    const task = (this.lineSigTask = runJob(job));
    task.promise.then(() => {
      if (this.disposed || this.lineSigTask !== task) return;
      this.lineSigTask = this.lineSigPendingKey = null;
      const zones = zonesOf(job.margins);
      const res = { key, s: job.s, margins: job.margins, zones, runs: zonesToRuns(zones, job.s) };
      this.lineSigCache ||= new Map();
      this.lineSigCache.set(key, res);
      if (this.lineSigCache.size > LINE_SIG_CACHE_MAX) this.lineSigCache.delete(this.lineSigCache.keys().next().value);
      if (this.flightPath !== fp || !this.wantLineSig() || this.lineSigSource()?.key !== key) return;
      this.lineSig = res;
      this.colourLine();
      if (!this.play) this.render();
    });
  }

  toggleLineSignal() {
    this.lineSigOn = !this.lineSigOn;
    save(LINE_SIG_KEY, this.lineSigOn);
    this.colourLine();
    if (!this.play) this.render();
  }

  // Signal chip state, red/amber bands under the scrubber, and "Video may break up here" on cards.
  syncLineSigUI(sig) {
    if (this.sigChip) {
      const on = this.wantLineSig();
      this.sigChip.classList.toggle('on', on);
      this.sigChip.setAttribute('aria-pressed', String(on));
      this.sigChip.classList.toggle('busy', on && !sig && !!this.lineSigPendingKey);
    }
    const fp = this.flightPath;
    const stripKey = sig && fp ? sig.key : '';
    if (this.scrubSig && stripKey !== this._sigStripKey) {
      this._sigStripKey = stripKey;
      const bands = [];
      const dur = fp?.totalTime || 0;
      if (sig && dur > 0) {
        const tmp = { position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 } };
        for (const r of sig.runs) {
          if (!r.zone) continue;
          const u0 = fp.sampleAtS(r.s0, tmp).t / dur, u1 = fp.sampleAtS(r.s1, tmp).t / dur;
          bands.push(el('i', {
            class: `z${r.zone}`,
            style: `left:${(u0 * 100).toFixed(2)}%;width:${(Math.max(0.004, u1 - u0) * 100).toFixed(2)}%`,
          }));
        }
      }
      this.scrubSig.replaceChildren(...bands);
      this.scrubTrack?.classList.toggle('has-sig', bands.length > 0);
    }
    for (const ce of this.cardEls || []) {
      const c = ce.card;
      const red = !!sig && Number.isFinite(c.startS) && worstZoneIn(sig.runs, c.startS, c.endS) === 2;
      ce.warn.hidden = !red;
      ce.el.classList.toggle('sig-red', red);
    }
  }

  buildShot(s) {
    const pts = [], gm = this.preview.ground_min;
    const level = s.alt != null && gm != null ? s.alt - gm : null;
    if (s.kind === 'orbit') {
      const [cx, cy] = s.c, ground = this.groundAt(cx, -cy), n = Math.max(8, Math.round(s.deg / 5));
      for (let k = 0; k <= n; k++) {
        const b = ((s.from + (s.deg * k) / n) * Math.PI) / 180;
        pts.push(new THREE.Vector3(cx + Math.sin(b) * s.r, level ?? ground + s.h, -(cy + Math.cos(b) * s.r)));
      }
      const [tx, ty] = s.top || s.c;
      const target = new THREE.Vector3(tx, this.groundAt(tx, -ty) + Math.max(2, s.subject_h * 0.7), -ty);
      this.shotLook = () => target;
    } else if (s.path?.length > 1) {
      const inside = s.path.map((q, i) => i).filter((i) => Math.abs(s.path[i][0]) <= this.half && Math.abs(s.path[i][1]) <= this.half);
      if (inside.length < 2) return;
      const way = inside.map((i) => [s.path[i][0], -s.path[i][1]]);
      const low = Math.min(...way.map(([x, z]) => this.groundAt(x, z)));
      way.forEach(([x, z]) => pts.push(new THREE.Vector3(x, level ?? low + s.h, z)));
      const look = inside.map((i) => [s.look[i][0], -s.look[i][1]]);
      const drop = s.along === 'top' ? s.h * 0.5 : 0.15 * s.off;
      this.shotLook = (p) => {
        let k = 0;
        way.forEach(([x, z], i) => { if (Math.hypot(x - p.x, z - p.z) < Math.hypot(way[k][0] - p.x, way[k][1] - p.z)) k = i; });
        return new THREE.Vector3(look[k][0], p.y - drop, look[k][1]);
      };
    } else {
      const [ax, ay] = s.a, [bx, by] = s.b;
      const along = (k) => [ax + (bx - ax) * k, -(ay + (by - ay) * k)];
      let low = Infinity;
      for (let k = 0; k <= 20; k++) low = Math.min(low, this.groundAt(...along(k / 20)));
      for (let k = 0; k <= 10; k++) {
        const [x, z] = along(k / 10);
        pts.push(new THREE.Vector3(x, level ?? low + s.h, z));
      }
      const r = (s.side * Math.PI) / 180, back = new THREE.Vector3(-Math.sin(r), -0.15, Math.cos(r)).multiplyScalar(s.off);
      this.shotLook = (p) => p.clone().add(back);
    }
    this.drawLine(pts);
  }

  nearest(list, x, z, ix, iy, maxD) {
    let best = null, bd = maxD;
    for (const row of list || []) {
      const d = Math.hypot(row[ix] - x, -row[iy] - z);
      if (d < bd) [best, bd] = [row, d];
    }
    return best;
  }

  numberSprite(n, colour, pos) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const ctx = c.getContext('2d');
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(32, 32, 28, 0, 2 * Math.PI);
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#111';
    ctx.stroke();
    ctx.fillStyle = '#111';
    ctx.font = 'bold 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(n), 32, 34);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    sp.scale.set(7, 7, 1);
    sp.position.copy(pos);
    sp.renderOrder = 2;
    return sp;
  }

  playLine(recordClip = false) {
    if (!this.line) return;
    if (this.play) return this.stopLine();
    this.closeGapPop();
    if (this.movingPad) this.toggleMovePad(false);
    if (!this.wrap.classList.contains('full')) this.toggleFull(true);
    const fp = this.shotLook ? null : this.flightPath;
    const len = fp ? fp.totalLength : this.line.getLength();
    const speed = LINE_SPEED[this.profile] || 12;
    const dur = fp ? Math.max(0.1, fp.totalTime) : Math.max(0.1, len / speed);
    this.play = {
      t: 0,
      dur,
      len,
      speed,
      paused: false,
      scrubbing: false,
      rate: 1,
      camInit: true,
      step: null,
    };
    this.controls.enabled = false;
    this.camera.fov = this.shotLook ? 72 : CAM_META[this.camMode].fov;
    this.camera.near = 0.05;
    this.camera.updateProjectionMatrix();
    this.lineSprites.forEach((sp) => { sp.visible = false; });
    this.quad ||= this.buildQuadMesh();
    this.losRing ||= this.buildLosRing();
    if (!this.shotLook) {
      const showLine = this.camMode !== 'fpv';
      this.quad.visible = showLine;
      if (this.tube) this.tube.visible = showLine;
      if (this.poleMesh) this.poleMesh.visible = showLine;
      this.scene.add(this.quad);
      this.losRing.visible = false;
      this.scene.add(this.losRing);
      if (this.camBtn) {
        this.camBtn.hidden = false;
        this.camBtn.innerHTML = `${svgMarkup('camera')}<span>${CAM_META[this.camMode].label}</span>`;
      }
    } else {
      this.tube.visible = false;
    }
    this.playBtn?.classList.add('on');
    this.wrap.classList.add('playing');
    if (this.playBtn) this.playBtn.innerHTML = `${svgMarkup('stop')}<span>Stop</span>`;
    this.showScrubber();

    let recState = null;
    if (recordClip && typeof MediaRecorder !== 'undefined' && this.canvas.captureStream) {
      recState = this.startClipRecorder();
    }

    const atShot = (u, out) => this.line.getPointAt(Math.min(1, Math.max(0, u)), out);
    const _sample = {
      t: 0,
      s: 0,
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      acceleration: { x: 0, y: 0, z: 0 },
      speed: 0,
      att: { up: { x: 0, y: 1, z: 0 }, fwd: { x: 0, y: 0, z: 1 } },
      attOverride: null,
      moveIdx: -1,
      trick: null,
    };
    const cam = new THREE.Vector3(), look = new THREE.Vector3(), want = new THREE.Vector3();
    const _p = new THREE.Vector3();
    const right = new THREE.Vector3(), upV = new THREE.Vector3(), fwdV = new THREE.Vector3();
    const _camR = new THREE.Vector3(), _camU = new THREE.Vector3(), _camB = new THREE.Vector3();
    const fpvHeading = new THREE.Vector3(0, 0, 1);
    const pilotEye = new THREE.Vector3(), sideLook = new THREE.Vector3();
    const basis = new THREE.Matrix4();
    const camPaths = {};
    const camPath = (mode) => (camPaths[mode] ||= buildCameraPath(fp, {
      mode,
      groundAt: (x, z) => this.groundAt(x, z),
      topAt: (x, z, y) => this.topAt(x, z, y),
    }));
    let first = true, last = null;
    this.setPlayPixelRatio(true);

    const step = (dt, snap = false) => {
      if (!this.play || this.disposed || contextLost || activePreview !== this) return;
      const t = Math.min(dur, Math.max(0, this.play.t));
      const u = dur > 0 ? t / dur : 0;
      const cut = first || snap || this.play.camInit;
      const reduced = REDUCED_MOTION.matches;
      const snapCam = cut || reduced;

      if (this.shotLook) {
        const p = atShot(u, _p);
        this.camera.up.set(0, 1, 0);
        this.camera.position.copy(p);
        const tgt = this.shotLook(p);
        if (snapCam) look.copy(tgt);
        else look.lerp(tgt, dampFactor(6, dt));
        this.camera.lookAt(look);
      } else {
        const sample = fp.sampleAt(t, _sample);
        const p = _p.set(sample.position.x, sample.position.y, sample.position.z);
        const vel = sample.velocity;
        const att = sample.att;

        upV.set(att.up.x, att.up.y, att.up.z).normalize();
        fwdV.set(att.fwd.x, att.fwd.y, att.fwd.z).normalize();
        right.crossVectors(upV, fwdV);
        if (right.lengthSq() > 1e-8) right.normalize();
        else right.set(1, 0, 0);
        fwdV.crossVectors(right, upV).normalize();
        basis.makeBasis(right, upV, fwdV);
        this.quad.position.copy(p);
        this.quad.quaternion.setFromRotationMatrix(basis);
        const spin = this.play.paused || this.play.scrubbing ? 0.15 : this.play.rate;
        for (const pr of this.props || []) pr.rotation.y += 40 * dt * spin;

        const mode = this.camMode;

        if (mode === 'fpv') {
          let fb;
          if (reduced) {
            if (Math.hypot(vel.x, vel.z) > 0.25) fpvHeading.set(vel.x, 0, vel.z).normalize();
            fb = fpvCameraBasis(fpvHeading, upV, 25, true);
            this.camera.position.set(p.x, p.y + 0.25, p.z);
          } else {
            fb = fpvCameraBasis(fwdV, upV, 25, false);
            this.camera.position.copy(p).addScaledVector(upV, 0.25);
          }
          _camR.set(fb.right.x, fb.right.y, fb.right.z);
          _camU.set(fb.up.x, fb.up.y, fb.up.z);
          _camB.set(fb.back.x, fb.back.y, fb.back.z);
          basis.makeBasis(_camR, _camU, _camB);
          this.camera.quaternion.setFromRotationMatrix(basis);
        } else if (mode === 'pilot') {
          this.camera.up.set(0, 1, 0);
          const tx = this.takeoff ? this.takeoff.x : 0;
          const tz = this.takeoff ? this.takeoff.z : 0;
          pilotEye.set(tx, this.groundAt(tx, tz) + 1.7, tz);
          this.camera.position.copy(pilotEye);
          if (Math.hypot(p.x - tx, p.z - tz) < 0.2) {
            sideLook.copy(p).addScaledVector(fwdV, 1);
            this.camera.lookAt(sideLook);
          } else {
            this.camera.lookAt(p);
          }
        } else if (mode === 'side') {
          this.camera.up.set(0, 1, 0);
          camPath('side').sampleAt(t, cam, look);
          this.camera.position.copy(cam);
          this.camera.lookAt(look);
        } else if (mode === 'top') {
          this.camera.up.set(0, 1, 0);
          const alt = Math.max(68, Math.min(125, (this.half || 100) * 0.72));
          want.set(p.x, Math.max(p.y + alt, this.groundAt(p.x, p.z) + alt), p.z + 10);
          if (snapCam) { cam.copy(want); look.copy(p); }
          else { cam.lerp(want, dampFactor(4.5, dt)); look.lerp(p, dampFactor(6, dt)); }
          this.camera.position.copy(cam);
          this.camera.lookAt(look);
        } else {
          // chase camera: behind and above, round and over trees, on a path planned before playback
          this.camera.up.set(0, 1, 0);
          camPath('chase').sampleAt(t, cam, look);
          this.camera.position.copy(cam);
          this.camera.lookAt(look);
        }

        // Single camera -> quad raycast: see-through occluders + Pilot LOS blocked indicator
        if (mode === 'fpv') {
          this.resetOccluders();
          if (this.losRing) this.losRing.visible = false;
        } else {
          const checkLos = mode === 'pilot';
          const losBlocked = this.updateOccluders(this.camera.position, p, dt || 0.016, checkLos);
          if (this.losRing) {
            if (checkLos && losBlocked) {
              const d = this.camera.position.distanceTo(p);
              this.losRing.position.copy(p);
              this.losRing.quaternion.copy(this.camera.quaternion);
              this.losRing.scale.setScalar(Math.max(1.25, d * 0.028));
              this.losRing.visible = true;
            } else {
              this.losRing.visible = false;
            }
          }
        }
      }

      first = false;
      this.play.camInit = false;
      if (!this.vid) this.syncScrubber(u);
      this.renderer.render(this.scene, this.camera);
    };

    this.play.step = step;

    // `now` is the frame's own timestamp: steady, where performance.now() wobbles with how busy the page is
    const loop = (now) => {
      if (!this.play || this.disposed || contextLost || activePreview !== this) return;
      if (last !== null) this.sampleFrame(now, now - last);
      const dt = last == null ? 0 : Math.min(0.1, Math.max(0, (now - last) / 1000));
      last = now;
      const advancing = !this.play.paused && !this.play.scrubbing;
      const beforeEnd = this.play.t < dur;
      if (advancing) {
        this.play.t = Math.min(dur, this.play.t + this.play.rate * dt);
      }
      step(dt, false);
      if (recState && advancing) this.drawClipFrame(recState);
      if (advancing && this.play.t >= dur) {
        if (beforeEnd) return this.stopLine();
        this.play.paused = true;
        this.syncPauseBtn();
      }
      this.raf = requestAnimationFrame(loop);
    };
    this.play.start = () => {
      last = null;
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(loop);
    };
    this.play.start();
  }

  // ---------- Watch line timeline scrubber (move ticks, play/pause, drag to seek, 0.5x/1x/2x)

  makeStyleChips() {
    const entries = this.orderedLineEntries();
    if (entries.length < 2 || this.shotLook) return null;
    this.styleChipEls ||= [];
    const btns = entries.map((entry) => {
      const on = entry.idx === this.activeLineIdx;
      const btn = el('button', {
        type: 'button',
        class: `p3d-style-chip${on ? ' on' : ''}`,
        'data-line-idx': String(entry.idx),
        'data-style': entry.style,
        'aria-pressed': String(on),
        onclick: () => this.selectLine(entry.idx),
      }, entry.label);
      this.styleChipEls.push(btn);
      return btn;
    });
    return el('div', { class: 'p3d-line-styles', role: 'group', 'aria-label': 'Line style' }, btns);
  }

  buildScrubber() {
    if (this.scrubEl) return;
    this.scrubMoveDot = el('i', { class: 'p3d-move-dot' });
    this.scrubMoveName = el('span', { class: 'p3d-move-name' });
    this.scrubMoveDiff = el('span', { class: 'p3d-move-diff', hidden: true });
    this.scrubMoveNow = el('div', { class: 'p3d-move-now', hidden: true },
      this.scrubMoveDot, this.scrubMoveName, this.scrubMoveDiff);
    const styleChips = this.makeStyleChips();
    this.scrubHead = el('div', { class: 'p3d-scrub-head', hidden: true },
      this.scrubMoveNow, styleChips);

    this.cardStrip = el('div', {
      class: 'p3d-cards',
      role: 'region',
      'aria-label': 'Move cards',
      hidden: true,
    });
    const markCardTouch = () => {
      this._cardsHandsOffUntil = performance.now() + CARD_HANDS_OFF_MS;
    };
    this.cardStrip.addEventListener('pointerdown', markCardTouch, { passive: true });
    this.cardStrip.addEventListener('touchstart', markCardTouch, { passive: true });
    this.cardStrip.addEventListener('wheel', markCardTouch, { passive: true });

    this.scrubFill = el('div', { class: 'p3d-scrub-fill' });
    this.scrubThumb = el('div', { class: 'p3d-scrub-thumb' });
    this.scrubTicks = el('div', { class: 'p3d-scrub-ticks' });
    this.scrubSig = el('div', { class: 'p3d-scrub-sig', 'aria-hidden': 'true' });
    this.scrubRail = el('div', { class: 'p3d-scrub-rail' }, this.scrubFill, this.scrubTicks, this.scrubThumb, this.scrubSig);
    this.scrubTrack = el('div', {
      class: 'p3d-scrub-track',
      role: 'slider',
      tabindex: '0',
      'aria-label': 'Line timeline',
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '0',
    }, this.scrubRail);

    const seekFromClientX = (clientX) => {
      const r = this.scrubRail.getBoundingClientRect();
      if (!r.width) return;
      this.seekToU((clientX - r.left) / r.width);
    };

    let drag = null;
    this.scrubTrack.addEventListener('pointerdown', (e) => {
      if (!this.play || e.button > 0) return;
      const tickBtn = e.target.closest?.('.p3d-scrub-tick');
      drag = {
        id: e.pointerId,
        x0: e.clientX,
        y0: e.clientY,
        tickU: tickBtn ? Number(tickBtn.dataset.u) : null,
        moved: false,
      };
      this.scrubTrack.setPointerCapture?.(e.pointerId);
      if (!tickBtn) {
        this.play.scrubbing = true;
        seekFromClientX(e.clientX);
      }
      e.preventDefault();
    });
    this.scrubTrack.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id || !this.play) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) >= 5) {
        drag.moved = true;
        this.play.scrubbing = true;
      }
      if (drag.moved || drag.tickU == null) seekFromClientX(e.clientX);
    });
    const endDrag = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const cur = drag;
      drag = null;
      this.scrubTrack.releasePointerCapture?.(e.pointerId);
      if (this.play) {
        this.play.scrubbing = false;
        if (e.type === 'pointerup' && !cur.moved && cur.tickU != null) {
          this.seekToU(cur.tickU);
        } else if (this.play.t >= this.play.dur) {
          this.play.paused = true;
          this.syncPauseBtn();
        }
      }
    };
    this.scrubTrack.addEventListener('pointerup', endDrag);
    this.scrubTrack.addEventListener('pointercancel', endDrag);
    this.scrubTrack.addEventListener('keydown', (e) => {
      if (!this.play) return;
      const u = this.play.dur > 0 ? this.play.t / this.play.dur : 0;
      if (e.key === 'ArrowLeft') { e.preventDefault(); this.seekToU(u - 0.05); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); this.seekToU(u + 0.05); }
      else if (e.key === 'Home') { e.preventDefault(); this.seekToU(0); }
      else if (e.key === 'End') { e.preventDefault(); this.seekToU(1); }
    });

    this.scrubPlayBtn = el('button', {
      type: 'button',
      class: 'p3d-scrub-play',
      'aria-label': 'Pause',
      html: svgMarkup('pause'),
      onclick: () => this.togglePlayPause(),
    });
    this.scrubTime = el('span', { class: 'p3d-scrub-time' }, '0:00 / 0:00');
    this.sigChip = el('button', {
      type: 'button',
      class: 'p3d-sig-chip',
      title: 'Colour the line by video signal',
      'aria-pressed': String(!!this.lineSigOn),
      html: `${svgMarkup('vtx')}<span>Signal</span>`,
      onclick: () => this.toggleLineSignal(),
    });
    this.scrubRateBtns = PLAY_RATES.map((r) => el('button', {
      type: 'button',
      class: `p3d-scrub-rate${r === 1 ? ' on' : ''}`,
      'aria-pressed': String(r === 1),
      onclick: () => this.setPlayRate(r),
    }, `${r}×`));
    const speeds = el('div', { class: 'p3d-scrub-speeds', role: 'group', 'aria-label': 'Playback speed' }, this.scrubRateBtns);
    const barActs = el('div', { class: 'p3d-scrub-acts' }, this.sigChip, speeds);
    const bar = el('div', { class: 'p3d-scrub-bar' }, this.scrubPlayBtn, this.scrubTime, barActs);

    this.scrubEl = el('div', { class: 'p3d-scrub', hidden: true }, this.scrubHead, this.cardStrip, this.scrubTrack, bar);
    this.stage.append(this.scrubEl);
  }

  buildMoveCards() {
    if (!this.cardStrip) return;
    this.cardStrip.replaceChildren();
    this.cardEls = [];
    this._activeCardIdx = -1;
    this._cardsHandsOffUntil = 0;
    const cards = !this.shotLook && this.lineCards?.length ? this.lineCards : [];
    const hasCards = cards.length > 0;
    this.cardStrip.hidden = !hasCards;
    this.scrubEl?.classList.toggle('has-cards', hasCards);
    this.scrubEl?.classList.toggle('has-styles', (this.availableLines?.length || 0) >= 2 && !this.shotLook);
    if (!hasCards) return;

    const total = cards.length;
    this.cardEls = cards.map((c, i) => {
      const num = el('span', { class: 'p3d-card-num' },
        el('i', { class: 'p3d-card-dot', style: `--tk:${c.colour}` }),
        el('span', {}, `${i + 1}/${total}`));
      const title = el('span', { class: 'p3d-card-title' }, c.title);
      let diffEl = null;
      if (c.diff >= 1 && c.diff <= 3) {
        const d = Math.round(c.diff);
        diffEl = el('span', { class: 'p3d-card-diff', 'aria-label': `Difficulty ${d} of 3` },
          el('span', { class: 'on' }, '●'.repeat(d)),
          el('span', { class: 'off' }, '○'.repeat(3 - d)));
      }
      const top = el('span', { class: 'p3d-card-top' }, num, title, diffEl);
      const factsEl = c.facts?.length
        ? el('span', { class: 'p3d-card-facts' }, c.facts.map((f) => el('span', { class: 'p3d-card-fact' }, f)))
        : null;
      const warn = el('span', { class: 'p3d-card-warn', hidden: true },
        el('span', { class: 'p3d-card-warn-ico', html: svgMarkup('warn'), 'aria-hidden': 'true' }),
        el('span', {}, 'Video may break up here'));
      const btn = el('button', {
        type: 'button',
        class: 'p3d-card',
        'aria-label': `Move ${i + 1} of ${total}: ${c.title}. Tap to jump here and pause.`,
        onclick: () => this.jumpToCard(i),
      }, top, factsEl, warn);
      this.cardStrip.append(btn);
      return { el: btn, card: c, warn, left: 0, width: 0 };
    });
    this._cardStripW = 0;
    this.cardStrip.scrollLeft = 0;
  }

  // Cache horizontal card positions outside rAF (on show + resize) so playback never forces sync reflow.
  measureCards() {
    if (!this.cardStrip || this.cardStrip.hidden || !this.cardEls?.length) return;
    this._cardStripW = this.cardStrip.clientWidth;
    for (const ce of this.cardEls) {
      ce.left = ce.el.offsetLeft;
      ce.width = ce.el.offsetWidth;
    }
  }

  jumpToCard(i) {
    if (!this.play || !this.cardEls?.[i]) return;
    const c = this.cardEls[i].card;
    const t = Number.isFinite(c.startT) ? c.startT : (this.lineMoves?.[i]?.tStart ?? 0);
    const u = this.play.dur > 0 ? t / this.play.dur : 0;
    this._cardsHandsOffUntil = 0;
    this.play.paused = true;
    this.syncPauseBtn();
    this.seekToU(u);
    this.setActiveCard(i, { scroll: true, force: true });
  }

  setActiveCard(idx, { scroll = true, force = false } = {}) {
    if (!this.cardEls?.length) return;
    const prev = this._activeCardIdx;
    if (idx === prev && !force) return;
    const strip = this.cardStrip;
    const cur = idx >= 0 ? this.cardEls[idx] : null;
    const wantScroll = Boolean(cur && scroll && strip && !strip.hidden
      && (force || performance.now() >= (this._cardsHandsOffUntil || 0)));
    // Measure before mutating classes if metrics haven't been cached yet
    if (wantScroll && !this._cardStripW) this.measureCards();
    if (prev >= 0 && this.cardEls[prev]) {
      this.cardEls[prev].el.classList.remove('on');
      this.cardEls[prev].el.removeAttribute('aria-current');
    }
    this._activeCardIdx = idx;
    if (!cur) return;
    cur.el.classList.add('on');
    cur.el.setAttribute('aria-current', 'true');
    if (!wantScroll) return;
    const left = cur.left - Math.max(0, (this._cardStripW - cur.width) / 2);
    strip.scrollTo({
      left: Math.max(0, left),
      behavior: REDUCED_MOTION.matches ? 'auto' : 'smooth',
    });
  }

  showScrubber() {
    this.buildScrubber();
    this.scrubTicks.replaceChildren();
    this.scrubTickEls = (this.lineMoves || []).map((mv, i) => {
      const pct = Math.max(0, Math.min(100, mv.u * 100));
      const lbl = el('span', { class: 'p3d-scrub-lbl' }, mv.label);
      const btn = el('button', {
        type: 'button',
        class: 'p3d-scrub-tick',
        style: `left:${pct.toFixed(2)}%;--tk:${mv.colour}`,
        'data-u': String(mv.u),
        title: `Move ${i + 1}: ${mv.label}`,
        'aria-label': `Jump to move ${i + 1}, ${mv.label}`,
        onclick: (e) => {
          e.stopPropagation();
          // Pointer clicks/drags are handled by scrubTrack so dragging from a tick still scrubs the thumb
          if (e.detail === 0) this.seekToU(mv.u);
        },
      }, el('i', { class: 'p3d-scrub-dot' }), lbl);
      this.scrubTicks.append(btn);
      return { el: btn, lbl, u: mv.u, mv };
    });
    const hasMoves = (this.lineMoves?.length || 0) > 0;
    const hasPicker = (this.availableLines?.length || 0) >= 2 && !this.shotLook;
    const hasSig = !this.shotLook && Boolean(this.flightPath);
    this.syncStyleChips();
    this.buildMoveCards();
    const hasCards = (this.cardEls?.length || 0) > 0;
    if (this.sigChip) this.sigChip.hidden = !hasSig;
    this.scrubMoveNow.hidden = !hasMoves || hasCards;
    this.scrubHead.hidden = (!hasMoves || hasCards) && !hasPicker;
    this._sigStripKey = null;
    this.colourLine();
    this._lastTimeTxt = '';
    this._lastMoveKey = '';
    this.setPlayRate(1);
    this.syncPauseBtn();
    this.scrubEl.hidden = false;
    this.updateTickLabels();
    this.measureCards();
    this.syncScrubber(0);
  }

  updateTickLabels() {
    if (!this.scrubTickEls?.length) return;
    const railW = this.scrubRail?.clientWidth
      || Math.min(580, Math.max(240, (this.stage?.clientWidth || 360) - 40));
    // Temporarily reveal labels so offsetWidth measures true text width when laid out
    for (const t of this.scrubTickEls) t.el.classList.remove('no-lbl');
    const inputs = this.scrubTickEls.map((t) => ({
      u: t.u,
      label: t.mv.label,
      labelWidth: t.lbl?.offsetWidth || 0,
    }));
    const laid = layoutScrubTicks(inputs, railW);
    for (let i = 0; i < this.scrubTickEls.length; i++) {
      const item = this.scrubTickEls[i];
      const l = laid[i];
      item.el.classList.toggle('alt', l.alt);
      item.el.classList.toggle('left', l.edge === 'left');
      item.el.classList.toggle('right', l.edge === 'right');
      item.el.classList.toggle('no-lbl', !l.showLabel);
    }
  }

  hideScrubber() {
    if (this.scrubEl) this.scrubEl.hidden = true;
  }

  togglePlayPause() {
    if (!this.play) return;
    this.closeGapPop();
    if (this.play.paused && this.play.t >= this.play.dur - 0.01) this.play.t = 0;
    this.play.paused = !this.play.paused;
    if (!this.play.paused) this._cardsHandsOffUntil = 0;
    this.syncPauseBtn();
  }

  syncPauseBtn() {
    if (!this.scrubPlayBtn || !this.play) return;
    const p = this.play.paused;
    this.scrubPlayBtn.innerHTML = svgMarkup(p ? 'play' : 'pause');
    this.scrubPlayBtn.setAttribute('aria-label', p ? 'Play' : 'Pause');
  }

  setPlayRate(rate) {
    if (!this.play) return;
    this.play.rate = rate;
    this.scrubRateBtns?.forEach((b, i) => {
      const on = PLAY_RATES[i] === rate;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }

  seekToU(u) {
    if (!this.play) return;
    this.closeGapPop();
    const clamped = Math.max(0, Math.min(1, u));
    this.play.t = clamped * this.play.dur;
    if (clamped >= 1 && !this.play.scrubbing) {
      this.play.paused = true;
      this.syncPauseBtn();
    }
    this.play.camInit = true;
    this.play.step?.(0, true);
  }

  findActiveMove(t) {
    const list = this.lineMoves || [];
    if (!list.length) return { idx: -1, mv: null, upcoming: false };
    let activeIdx = -1;
    for (let i = 0; i < list.length; i++) {
      const mv = list[i];
      const nextStart = i + 1 < list.length ? list[i + 1].tStart : Infinity;
      const winStart = mv.tStart - 0.35;
      const winEnd = Math.min(nextStart - 0.12, Math.max(mv.tEnd + 0.35, mv.tStart + 1.2));
      if (t >= winStart && t <= winEnd) {
        activeIdx = i;
        break;
      }
    }
    if (activeIdx >= 0) return { idx: activeIdx, mv: list[activeIdx], upcoming: false };
    for (let i = 0; i < list.length; i++) {
      if (list[i].tStart > t) return { idx: i, mv: list[i], upcoming: true };
    }
    return { idx: list.length - 1, mv: list[list.length - 1], upcoming: false };
  }

  syncCurrentMove(t) {
    if (!this.lineMoves?.length) return -1;
    const { idx, mv, upcoming } = this.findActiveMove(t);
    if (!mv) return -1;
    this.setActiveCard(idx, { scroll: true });
    if (this.scrubMoveNow && !this.scrubMoveNow.hidden) {
      const key = `${idx}:${upcoming ? 1 : 0}:${mv.label}:${mv.diff ?? ''}`;
      if (key !== this._lastMoveKey) {
        this._lastMoveKey = key;
        this.scrubMoveNow.classList.toggle('upcoming', upcoming);
        this.scrubMoveDot.style.setProperty('--tk', mv.colour);
        this.scrubMoveName.textContent = mv.label;
        if (mv.diff >= 1 && mv.diff <= 3) {
          const d = Math.round(mv.diff);
          this.scrubMoveDiff.hidden = false;
          this.scrubMoveDiff.setAttribute('aria-label', `Difficulty ${d} of 3`);
          this.scrubMoveDiff.replaceChildren(
            el('span', { class: 'on' }, '●'.repeat(d)),
            el('span', { class: 'off' }, '○'.repeat(3 - d)),
          );
        } else {
          this.scrubMoveDiff.hidden = true;
        }
      }
    }
    return upcoming ? -1 : idx;
  }

  syncScrubber(u) {
    if (!this.scrubEl || this.scrubEl.hidden || !this.play) return;
    const pct = `${(Math.max(0, Math.min(1, u)) * 100).toFixed(2)}%`;
    this.scrubFill.style.width = pct;
    this.scrubThumb.style.left = pct;
    this.scrubTrack.setAttribute('aria-valuenow', String(Math.round(u * 100)));
    const curS = Math.round(this.play.t);
    const totS = Math.max(1, Math.round(this.play.dur));
    const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    const txt = `${fmt(curS)} / ${fmt(totS)}`;
    if (txt !== this._lastTimeTxt) {
      this._lastTimeTxt = txt;
      this.scrubTime.textContent = txt;
    }
    const activeMoveIdx = this.syncCurrentMove(this.play.t);
    if (this.scrubTickEls?.length) {
      let near = activeMoveIdx;
      if (near < 0) {
        let best = 0.04;
        for (let i = 0; i < this.scrubTickEls.length; i++) {
          const d = Math.abs(this.scrubTickEls[i].u - u);
          if (d < best) { best = d; near = i; }
        }
      }
      for (let i = 0; i < this.scrubTickEls.length; i++) {
        this.scrubTickEls[i].el.classList.toggle('on', i === near);
      }
    }
  }

  startClipRecorder() {
    try {
      const comp = document.createElement('canvas');
      comp.width = Math.min(1280, this.canvas.width || 960);
      comp.height = Math.round(comp.width * (this.canvas.height / Math.max(1, this.canvas.width)));
      const ctx = comp.getContext('2d');
      const stream = comp.captureStream(30);
      const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
      const recorder = mime ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 3_500_000 }) : new MediaRecorder(stream);
      const chunks = [];
      recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
      recorder.onstop = () => {
        if (this.disposed || !chunks.length) return;
        const blob = new Blob(chunks, { type: mime || 'video/webm' });
        const slug = (this.spot.title || 'fpv-line').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'spot';
        const url = URL.createObjectURL(blob);
        const a = el('a', { href: url, download: `${slug}-line.webm` });
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      };
      recorder.start(250);
      this.clipBtn?.classList.add('recording');
      if (this.clipBtn) this.clipBtn.innerHTML = `${svgMarkup('stop')}<span>Recording…</span>`;
      this.rec = { comp, ctx, recorder };
      return this.rec;
    } catch {
      return null;
    }
  }

  drawClipFrame(r) {
    const { comp, ctx } = r;
    ctx.drawImage(this.canvas, 0, 0, comp.width, comp.height);
    const pad = 16;
    ctx.save();
    ctx.font = '700 16px "Space Grotesk", system-ui, sans-serif';
    const label = `${this.spot.title || 'FPV Spot'} · 1m LiDAR · FPV Spot Finder`;
    const w = ctx.measureText(label).width + 26;
    ctx.fillStyle = 'rgba(9, 12, 16, 0.72)';
    ctx.beginPath();
    ctx.roundRect(pad, comp.height - 44 - pad, w, 34, 8);
    ctx.fill();
    ctx.fillStyle = '#c6ff33';
    ctx.beginPath();
    ctx.arc(pad + 14, comp.height - 27 - pad, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f0f4f8';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, pad + 26, comp.height - 27 - pad);
    ctx.restore();
  }

  stopClipRecorder() {
    if (!this.rec) return;
    try {
      if (this.rec.recorder.state !== 'inactive') this.rec.recorder.stop();
    } catch { /* ignore */ }
    this.rec = null;
    this.clipBtn?.classList.remove('recording');
    if (this.clipBtn) this.clipBtn.innerHTML = `${svgMarkup('record')}<span>Clip</span>`;
  }

  stopLine() {
    if (!this.play) return;
    this.closeGapPop();
    this.play = null;
    cancelAnimationFrame(this.raf);
    this.stopClipRecorder();
    this.resetOccluders();
    this.hideScrubber();
    if (this.camBtn) this.camBtn.hidden = true;
    this.lineSprites.forEach((sp) => { sp.visible = true; });
    if (this.quad) {
      this.quad.visible = true;
      this.scene.remove(this.quad);
    }
    if (this.losRing) {
      this.losRing.visible = false;
      this.scene.remove(this.losRing);
    }
    if (this.tube) this.tube.visible = true;
    if (this.poleMesh) this.poleMesh.visible = true;
    if (this.signalOn && this.flightPath) this.colourLine();
    this.playBtn?.classList.remove('on');
    this.wrap.classList.remove('playing');
    if (this.playBtn) this.playBtn.innerHTML = `${svgMarkup('play')}<span>${this.playLabel}</span>`;
    this.camera.up.set(0, 1, 0);
    this.camera.fov = 45;
    this.camera.near = 0.1;
    this.camera.updateProjectionMatrix();
    this.camera.position.set(170, 190, 230);
    this.applyMode();
    this.controls.target.set(0, this.groundAt(0, 0), 0);
    this.camera.lookAt(this.controls.target);
    this.setPlayPixelRatio(false);
  }

  // ---------- save the line as a video (linevideo.js: the panel, the text and the file)

  async saveVideo() {
    if (this.vidPanel || !this.flightPath || !this.wrap.classList.contains('full')) return;
    this.closeGapPop();
    const job = this.vidPanel = { close: () => { this.vidPanel = null; } };      // until the code is here
    try {
      const { saveLineVideo } = await import('./linevideo.js');
      if (this.vidPanel !== job || this.disposed || !this.flightPath) return;
      this.vidPanel = saveLineVideo(this, { onClose: () => { this.vidPanel = null; } });
    } catch {
      this.vidPanel = null;
      this.vidBtn.lastChild.textContent = 'Couldn\u2019t load, try again';
    }
  }

  // The satellite picture, if it's still on its way, so it doesn't pop in after the video
  satReady(ms) {
    return Promise.race([this.satLoad, new Promise((r) => setTimeout(r, ms))]);
  }

  // Hand the renderer to a video of w x h: Chase camera, plain line, its own clock. Nothing here is saved as a
  // preference. Returns the function that puts the view back as it was (safe to call twice).
  beginVideo(w, h) {
    const { camera: c, play: p, renderer: r } = this;
    if (this.vid || this.disposed || contextLost || activePreview !== this || !this.flightPath) throw new Error('the 3D view is busy');
    const v = {
      play: p && { t: p.t, paused: p.paused },
      camMode: this.camMode, fov: c.fov, near: c.near,
      pos: c.position.clone(), quat: c.quaternion.clone(), up: c.up.clone(), target: this.controls.target.clone(),
      planner: Boolean(this.planner?.group?.visible),
      water: this.waterU?.uTime.value,
    };
    v.done = new Promise((r2) => { v.finished = r2; });
    v.end = () => this.endVideo(v);
    this.vid = v;
    if (!p) this.playLine(false);
    cancelAnimationFrame(this.raf);
    this.play.paused = false;      // or the props hardly turn
    this.showCamMode('chase');
    this.resetOccluders();
    this.colourLine();
    v.tubeOpacity = this.tube.material.opacity;
    this.tube.material.opacity = 0.45;      // the quad flies inside it: in a tall frame the solid line hides it
    const g = this.tube.geometry.parameters;  // and half as wide: from the chase camera it filled the lower half
    if (g?.path) {
      v.tube = this.tube;
      v.tubeGeo = this.tube.geometry;
      this.tube.geometry = new THREE.TubeGeometry(g.path, g.tubularSegments, g.radius / 2, g.radialSegments, g.closed);
    }
    // lit like a summer midday: a winter afternoon came out as dusk (and December noon still grey), and videos are for posting
    v.time = this.time;
    if (this.center) {
      const june = new Date((this.date || new Date()).getFullYear(), 5, 21, 12);
      this.setTime(SunCalc.getTimes(june, this.center[1], this.center[0]).solarNoon);
    }
    if (v.planner) this.planner.group.visible = false;
    // without antialiasing (phones, sharp screens) draw bigger and let the copy to w x h smooth the edges
    r.setPixelRatio(r.getContext().getContextAttributes()?.antialias ? 1 : 1.5);
    r.setSize(w, h, false);
    this.sceneMeshes?.setResolution(w, h);
    c.aspect = w / h;
    c.updateProjectionMatrix();
    return v.end;
  }

  // Draw the line at flight time t, dt after the last frame. The canvas is only good until the next await.
  videoFrame(t, dt, first) {
    if (!this.vid || !this.play || this.disposed || contextLost) throw new Error('the 3D view stopped');
    this.play.t = t;
    if (this.waterU) this.waterU.uTime.value = this.vid.water + t;
    this.play.step(first ? 0 : dt, first);
    return this.canvas;
  }

  endVideo(v) {
    if (this.vid !== v) return;
    this.vid = null;
    v.finished();
    if (this.disposed || !this.renderer) return;
    const { camera: c, play: p } = this;
    if (v.planner && this.planner?.group) this.planner.group.visible = true;
    if (this.tube) this.tube.material.opacity = v.tubeOpacity;
    if (v.tubeGeo && this.tube === v.tube) {  // the line wasn't rebuilt while filming
      this.tube.geometry.dispose();
      this.tube.geometry = v.tubeGeo;
    } else if (v.tubeGeo) v.tubeGeo.dispose();
    if (v.time) this.setTime(v.time);
    this.resetOccluders();
    if (v.play && p) {
      p.t = v.play.t;
      p.paused = v.play.paused;
      this.setPlayPixelRatio(true);
      this.showCamMode(v.camMode);      // draws it too
      p.start();
    } else {
      this.camMode = v.camMode;
      if (p) this.stopLine();
      else this.setPlayPixelRatio(false);
      c.position.copy(v.pos);
      c.quaternion.copy(v.quat);
      c.up.copy(v.up);
      c.fov = v.fov;
      c.near = v.near;
      c.updateProjectionMatrix();
      this.controls.target.copy(v.target);
      this.render();
    }
    this.colourLine();
  }

  // ---------- sun & physical sky dome

  defaultTime() {
    return viewTime(new Date(), this.date, this.center[1], this.center[0]);
  }

  setTime(d) {
    this.time = d;
    const [lon, lat] = this.center;
    const p = SunCalc.getPosition(d, lat, lon);
    const azN = p.azimuth + Math.PI;
    const alt = Math.max(p.altitude, 0.02);
    const dir = new THREE.Vector3(Math.sin(azN) * Math.cos(alt), Math.sin(alt), -Math.cos(azN) * Math.cos(alt));
    this.sun.position.copy(dir.clone().multiplyScalar(500));
    const warm = Math.max(0, 1 - p.altitude / 0.35);
    const night = p.altitude < 0;
    this.sun.color.setHSL(0.09, 0.4 + 0.5 * warm, 0.5 + 0.4 * (1 - warm) * 0.5 + 0.1);
    this.sun.intensity = night ? 0.18 : 1.3 + 1.6 * Math.min(1, p.altitude / 0.5);

    const zenith = new THREE.Color(night ? 0x0a111a : 0x2a66a3).lerp(new THREE.Color(0x3a4a6e), night ? 0 : warm * 0.6);
    const horizon = new THREE.Color(night ? 0x162230 : 0xaad0eb).lerp(new THREE.Color(0xf6a96b), night ? 0 : warm * 0.85);
    if (this.skyUniforms) {
      this.skyUniforms.uSunDir.value.copy(dir);
      this.skyUniforms.uZenith.value.copy(zenith);
      this.skyUniforms.uHorizon.value.copy(horizon);
      this.skyUniforms.uSunColor.value.copy(this.sun.color);
    }
    this.scene.fog.color.copy(horizon);
    this.hemi.intensity = night ? 0.25 : 0.72 + 0.4 * (1 - warm) + (this.sim ? 0 : 0.75 * warm * Math.min(1, p.altitude / 0.1));          // a low sun: a camera opens up. The simulator has its own light
    if (this.timeLabel) {
      this.timeLabel.textContent = `${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} · ${Math.round((p.altitude * 180) / Math.PI)}°`;
      const t0 = this.dayStart.getTime();
      this.slider.value = String(Math.round((d.getTime() - t0) / 60000));
    }
    this.markShadowsDirty();
    this.render();
  }

  buildUI() {
    const [lon, lat] = this.center;
    const t = SunCalc.getTimes(this.date, lat, lon);
    this.dayStart = new Date(t.sunrise.getTime() - 45 * 60000);
    const span = Math.round((t.sunset - this.dayStart) / 60000 + 45);
    this.slider = el('input', { type: 'range', class: 'p3d-sun-slider', min: 0, max: span, step: 5, 'aria-label': 'Time of day' });
    this.slider.addEventListener('input', () => this.setTime(new Date(this.dayStart.getTime() + Number(this.slider.value) * 60000)));
    this.timeLabel = el('span', { class: 'p3d-time' });
    const jump = (label, d) => el('button', { onclick: () => this.setTime(d) }, label);
    const mid = (a, b) => new Date((a.getTime() + b.getTime()) / 2);
    const sunIco = el('span', { class: 'p3d-sun-ico', html: svgMarkup('sun'), 'aria-hidden': 'true' });
    const rowSun = el('div', { class: 'p3d-row' }, sunIco, this.slider, this.timeLabel);
    this.mix = el('input', { type: 'range', class: 'p3d-mix-slider', min: 0, max: 100, step: 5, 'aria-label': 'Satellite picture, percent', oninput: () => { setSatMix(this.mix.value / 100); this.syncMix(); this.render(); } });
    this.mixOut = el('span', { class: 'p3d-time' });
    this.mixRow = el('label', { class: 'p3d-row', hidden: true, title: 'All the way left: painted. All the way right: the satellite picture' }, el('span', {}, 'Satellite'), this.mix, this.mixOut);

    this.satBtn = el('button', {
      class: 'p3d-pill',
      hidden: true,
      title: 'Switch between Satellite 3D and LiDAR 3D',
      html: `${svgMarkup('sat')}<span>Sat 3D</span>`,
      onclick: () => this.setSatMode(!this.satMode),
    });
    this.signalBtn = el('button', {
      class: 'p3d-pill',
      title: 'Stand somewhere, face a way, pick your antennas: see where you\u2019ll keep video',
      html: `${svgMarkup('vtx')}<span>Signal</span>`,
      onclick: () => this.toggleSignal(),
    });
    this.moveBtn = el('button', {
      class: 'p3d-pill',
      title: 'Tap the ground to move the take-off pad',
      html: `${svgMarkup('move')}<span>Pad</span>`,
      onclick: () => this.toggleMovePad(),
    });
    this.tools.prepend(this.moveBtn);
    if (!this.shotLook && (this.line || this.editable)) {
      this.standBtn = el('button', {
        class: 'p3d-pill p3d-stand-btn',
        title: 'Find the best places to stand for this line',
        html: `${svgMarkup('pin')}<span>Where to stand</span>`,
        onclick: () => this.toggleStand(),
      });
      this.tools.prepend(this.standBtn);
    }
    this.tools.prepend(this.signalBtn);
    if (this.sceneMeshes?.hasPower) {
      this.hazBtn = el('button', {
        class: `p3d-pill p3d-haz-btn${this.hazardsOn ? ' on' : ''}`,
        title: 'Highlight power lines and pylons',
        'aria-pressed': String(this.hazardsOn),
        html: `${svgMarkup('warn')}<span>Hazards</span>`,
        onclick: () => this.toggleHazards(),
      });
      this.tools.prepend(this.hazBtn);
      this.hazTag = el('div', { class: 'p3d-haz-tag' },
        el('span', { class: 'p3d-haz-ico', html: svgMarkup('warn'), 'aria-hidden': 'true' }),
        el('span', {}, 'Power lines here'));
      this.stage.append(this.hazTag);
    }
    this.tools.prepend(this.satBtn);
    if (this.wrap.classList.contains('full')) this.signalTip();


    if (this.line || this.editable) {
      this.playLabel = this.shotLook ? 'Watch shot' : 'Watch line';
      if (this.shotLook && !SANDBOXED && typeof MediaRecorder !== 'undefined' && this.canvas.captureStream) {
        this.clipBtn = el('button', {
          class: 'p3d-pill hero-clip',
          title: 'Record a WebM video clip of this shot',
          html: `${svgMarkup('record')}<span>Clip</span>`,
          onclick: () => (this.rec ? this.stopLine() : this.playLine(true)),
        });
        this.tools.prepend(this.clipBtn);
      }
      if (!this.shotLook) {
        if (!SANDBOXED) {
          this.vidBtn = el('button', {
            class: 'p3d-pill p3d-vid-btn',
            hidden: true,
            title: 'Save this line as a vertical video to post',
            html: `${svgMarkup('film')}<span>Save video</span>`,
            onclick: () => this.saveVideo(),
          });
          this.tools.prepend(this.vidBtn);
          videoSupport().then((can) => { this.canFilm = Boolean(can); if (!this.disposed) this.syncLineBtns(); });
        }
        this.camBtn = el('button', {
          class: 'p3d-pill p3d-cam-btn',
          hidden: true,
          title: 'Cycle camera mode (C)',
          'aria-label': `Camera: ${CAM_META[this.camMode].label} (press C to switch)`,
          html: `${svgMarkup('camera')}<span>${CAM_META[this.camMode].label}</span>`,
          onclick: () => this.cycleCamMode(),
        });
        this.tools.prepend(this.camBtn);
      }
      this.playBtn = el('button', {
        class: 'p3d-pill hero-play',
        html: `${svgMarkup('play')}<span>${this.playLabel}</span>`,
        onclick: () => this.playLine(false),
      });
      if (this.editable) {
        this.editBtn = el('button', {
          class: 'p3d-pill p3d-edit-btn',
          title: 'Move, add or remove the moves of this line',
          html: `${svgMarkup('move')}<span>${this.editLabel()}</span>`,
          onclick: () => this.startEdit(),
        });
        this.tools.prepend(this.editBtn);
      }
      this.tools.prepend(this.playBtn);
      this.syncLineBtns();
    }
    // Needs a radio, a gamepad or keys, so not on phones
    if (!COARSE.matches || navigator.getGamepads?.()?.[0]) {
      this.flyBtn = el('button', {
        class: 'p3d-pill p3d-fly-btn',
        title: 'Fly this spot in a simulator, with your own radio',
        html: `${svgMarkup('quad')}<span>Simulator</span>`,
        onclick: () => this.flyIt(),
      });
      this.tools.prepend(this.flyBtn);
    } else if (this.worldUrl) {          // fingers are enough to look around
      this.flyBtn = el('button', { class: 'p3d-pill p3d-fly-btn', title: 'Move over the area in 3D, as far as you like', html: `${svgMarkup('locate')}<span>Look around</span>`, onclick: () => this.flyIt(true) });
      this.tools.prepend(this.flyBtn);
    }
    // Explore leads the small view's tool row (on a phone that row scrolls sideways; it was off-screen at the end)
    const openBtn = this.tools.querySelector('.p3d-open');
    if (openBtn) this.tools.prepend(openBtn);

    const uiStyles = this.makeStyleChips();
    const sumTxt = this.line && !this.shotLook ? lineSummary(this.availableLines?.[this.activeLineIdx], this.half) : '';
    this.lineSumEl = sumTxt || this.editable ? el('span', { class: 'p3d-line-sum' }, sumTxt) : null;
    this.rowStyles = el('div', { class: 'p3d-line-styles-host', hidden: !uiStyles }, uiStyles);
    const rowLines = (uiStyles || this.lineSumEl)
      ? el('div', { class: 'p3d-row p3d-line-row' }, el('span', { class: 'p3d-line-lbl' }, 'Line'), this.lineSumEl, this.rowStyles)
      : null;
    const fullStyles = this.makeStyleChips();
    if (fullStyles || this.editable) {
      this.fullStylesEl = el('div', { class: 'p3d-full-styles', hidden: !fullStyles }, fullStyles);
      this.stage.append(this.fullStylesEl);
    }
    const rowJump = el('div', { class: 'p3d-row p3d-chips' },
      jump('Golden AM', mid(t.sunrise, t.goldenHourEnd)), jump('Midday', t.solarNoon),
      jump('Golden PM', mid(t.goldenHour, t.sunset)), jump('Now', new Date()));
    const keys = [
      this.sceneMeshes?.hasPower ? el('span', { class: 'p3d-leg-haz' }, el('b', { style: 'color:#f0a830' }, '━'), ' Power lines here') : null,
      this.spot.gaps_list?.length ? el('span', {}, el('b', { style: 'color:#ff3b7f' }, '◯'), ' gaps') : null,
      this.spot.lone_list?.length ? el('span', {}, el('b', { style: 'color:#ffb800' }, '◯'), ' lone trees') : null,
      this.spot.takeoff ? el('span', {}, el('b', { style: 'color:#c6ff33' }, '●'), ' take-off') : null,
      this.line ? el('span', {}, el('b', { style: 'color:#38bdf8' }, '━'), this.shotLook ? ' shot' : ' line') : null,
      this.radiusM ? el('span', {}, '- - spot') : null,
    ].filter(Boolean);
    const legend = keys.length ? el('div', { class: 'p3d-legend' }, keys) : null;
    this.ui = el('div', { class: 'p3d-ui' }, rowLines, rowSun, this.mixRow, rowJump, legend);
    this.wrap.append(this.ui);
  }

  toggleFull(want) {
    const on = want ?? !this.wrap.classList.contains('full');
    if (on === this.wrap.classList.contains('full')) return;
    if (on) {
      this.home = { parent: this.wrap.parentNode, next: this.wrap.nextSibling };
      document.body.append(this.wrap);
    } else if (this.home?.parent?.isConnected) {
      this.home.parent.insertBefore(this.wrap, this.home.next);
    }
    this.wrap.classList.toggle('full', on);
    document.body.classList.toggle('p3d-full', on);
    if (!on) this.sim?.close();
    if (!on) this.vidPanel?.close();
    if (!on && this.editor) this.stopEdit();
    if (!on) this.stand?.close();
    if (!on && this.play) this.stopLine();
    if (!on && this.movingPad) this.toggleMovePad(false);
    this.closeGapPop();
    if (on) this.signalTip();
    else this.tipDone?.(false);
    this.applyMode();
    this.resize();
    if (!on) this.onClose?.();
  }

  render() {
    if (this.disposed || !this.renderer || contextLost || activePreview !== this) return;
    if (this.play || this.sim || this.building) return;
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame((now) => {
      if (this.disposed || this.building || this.play || !this.renderer || contextLost || activePreview !== this) return;
      this.controls.update();
      this.planner?.frame();
      this.renderer.render(this.scene, this.camera);
      this.editor?.frame();
      this.stand?.frame();
      // Water is deliberately throttled. Time the next browser frame rather than
      // the interval between two water redraws.
      if (!document.hidden && this.renderer?.getPixelRatio() > 1) {
        this.frameSampleRaf = requestAnimationFrame((next) => this.sampleFrame(next, next - now));
      }
    });
  }

  // Water ripples: ~20 fps, only while this view is on screen, the tab is visible and motion is welcome
  startShimmer() {
    if (!this.waterU || REDUCED_MOTION.matches) return;
    if (typeof IntersectionObserver !== 'undefined') {
      this.onScreen = true;
      this.shimmerIO = new IntersectionObserver(([e]) => { this.onScreen = e.isIntersecting; });
      this.shimmerIO.observe(this.canvas);
    }
    const tick = (t) => {
      if (this.disposed) return;
      this.shimmerRaf = requestAnimationFrame(tick);
      if (this.vid) return;
      this.waterU.uTime.value = t / 1000;       // the Watch line loop renders by itself and picks this up
      if (this.play || this.sim || document.hidden || this.onScreen === false || activePreview !== this) return;
      if (t - (this.lastShimmer || 0) < 50) return;
      this.lastShimmer = t;
      this.render();
    };
    this.shimmerRaf = requestAnimationFrame(tick);
  }

  dispose() {
    if (this.disposed) return;
    this.sim?.close();
    this.disposed = true;
    this.sceneRequest?.release();
    this.sceneRequest = null;
    this.resetFrameSamples();
    this.vidPanel?.close();
    this.lineSigTask?.cancel();
    this.lineSigTask = this.lineSigPendingKey = this.lineSig = null;
    this.lineSigCache?.clear();
    cancelAnimationFrame(this.shimmerRaf);
    this.shimmerIO?.disconnect();
    this.closeGapPop();
    this.editor?.dispose();
    this.editor = null;
    this.stand?.close();
    this.stand = null;
    this.stopLine();
    if (this.onPadClick) this.canvas?.removeEventListener('click', this.onPadClick);
    if (this.onGateDown) this.canvas?.removeEventListener('pointerdown', this.onGateDown);
    if (this.onGateUp) this.canvas?.removeEventListener('pointerup', this.onGateUp);
    this.sat?.texture.dispose();
    if (this.groundTex) { dropPaint(this.groundTex); this.groundTex.dispose(); }
    this.planner?.dispose();
    this.sun?.shadow?.map?.dispose();
    window.removeEventListener('keydown', this.onKey);
    document.body.classList.remove('p3d-full');
    cancelAnimationFrame(this.raf);
    this.resizeObs?.disconnect();
    this.controls?.dispose();

    const geos = new Set();
    const mats = new Set();
    const instances = new Set();
    const collect = (root) => root?.traverse((o) => {
      if (o.geometry) geos.add(o.geometry);
      if (o.isInstancedMesh) instances.add(o);
      if (o.customDepthMaterial) mats.add(o.customDepthMaterial);
      if (o.material) {
        for (const m of [].concat(o.material)) mats.add(m);
      }
    });
    collect(this.scene);
    collect(this.quad);
    collect(this.losRing);
    if (this.gateRingGeo) geos.add(this.gateRingGeo);
    if (this.gateHaloGeo) geos.add(this.gateHaloGeo);
    if (this.gateHitGeo) geos.add(this.gateHitGeo);
    if (this.loneLoopGeo) geos.add(this.loneLoopGeo);
    if (this.gateMats) {
      Object.values(this.gateMats).forEach((m) => mats.add(m));
    }
    instances.forEach((mesh) => mesh.dispose());
    geos.forEach((g) => g.dispose());
    const maps = new Set();
    mats.forEach((m) => { if (m.map) maps.add(m.map); m.dispose(); });
    maps.forEach((map) => map.dispose());

    if (activePreview === this) {
      sharedRenderer?.renderLists?.dispose();
      sharedRenderer?.clear();
      sharedCanvas?.remove();
      activePreview = null;
    }
    this.renderer = null;
    this.sceneMeshes = this.sceneData = this.sigGrid = this.terrainVertsY = null;
    this.hazBtn = this.hazTag = null;
    this.cls = this.wet = this.h = this.g = this.treeData = this.gates = this.gateHits = this.quad = this.losRing = null;
    this.trunkInsts = this.crownInsts = null;
    this._occGroupByMesh.clear();
    this.occluders = this.occMeshes = this.losMeshes = this.lineMoves = null;
    this.flightPath = this.availableLines = this.styleChipEls = this.fullStylesEl = this.lineSumEl = null;
    this.lineCards = this.cardEls = this.lineSigCache = null;
    if (this.wrap) this.wrap._p3d = null;
    this.wrap.remove();
  }
}
