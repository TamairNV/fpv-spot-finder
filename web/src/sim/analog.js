// The picture in the goggles. Clean: the scene through an FPV camera's lens. Analog: that picture turned into a real
// NTSC composite signal (4 samples per colour cycle), sent over the FM link in link.js with its noise and clicks,
// and decoded again, so grain, sparkles, colour noise, dot crawl, tearing and rolling come out of the same signal.
import * as THREE from 'three';
import { LINES, TOTAL_LINES } from './link.js';

const W = 756, H = LINES;

const VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const LENS = /* glsl */`
  uniform sampler2D uScene, uOsd;
  uniform vec2 uExtent, uTexel;    // half-size of the drawn view in tangents; size of one output pixel in uv
  uniform float uHalfFov, uAspect, uExposure, uOsdOn, uSharp, uTone;
  varying vec2 vUv;
  vec3 toneCam(vec3 c) {           // small-sensor look: strong contrast, highlights clip early
    c *= uExposure;
    c = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
    c = pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    return clamp(mix(vec3(l), c, 1.0 + 0.22 * uTone), 0.0, 1.0);
  }
  vec3 view(vec2 uv) {             // wide-angle lens: even angles per pixel (barrel), from a flat render
    vec2 d = (uv * 2.0 - 1.0) * vec2(1.0, 1.0 / uAspect);
    float r = max(length(d), 1e-5), th = min(r * uHalfFov, 1.4);
    vec2 t = d / r * tan(th) / uExtent;
    float edge = 1.0 - 0.38 * smoothstep(0.55, 1.3, r);
    return texture2D(uScene, t * 0.5 + 0.5).rgb * edge;
  }
  void main() {
    vec2 o = uTexel * 0.25;
    vec3 c = toneCam((view(vUv + o) + view(vUv - o) + view(vUv + vec2(o.x, -o.y)) + view(vUv + vec2(-o.x, o.y))) * 0.25);
    if (uSharp > 0.0) {            // in-camera edge enhancement: thin halos round branches
      vec3 b = toneCam((view(vUv + vec2(uTexel.x * 1.6, 0.0)) + view(vUv - vec2(uTexel.x * 1.6, 0.0))
        + view(vUv + vec2(0.0, uTexel.y * 1.3)) + view(vUv - vec2(0.0, uTexel.y * 1.3))) * 0.25);
      c = clamp(c + dot(c - b, vec3(0.299, 0.587, 0.114)) * uSharp, 0.0, 1.0);
    }
    if (uOsdOn > 0.5) { vec4 s = texture2D(uOsd, vUv); c = mix(c, s.rgb, s.a); }
    gl_FragColor = vec4(c, 1.0);
  }`;

const HASH = /* glsl */`
  precision highp int;
  uvec3 pcg(uvec3 v) {
    v = v * 1664525u + 1013904223u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    v ^= v >> 16u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    return v;
  }
  vec3 rnd(int x, int y, int s) { return vec3(pcg(uvec3(uint(x + 64), uint(y), uint(s)))) / 4294967295.0; }
  float gauss(int x, int y, int s) { vec3 r = rnd(x, y, s); return (r.x + r.y + r.z - 1.5) * 2.0; }`;

// picture -> composite, plus what the link does to it
const ENCODE = /* glsl */`
  uniform sampler2D uCam, uLines;
  uniform int uField, uSeed;
  ${HASH}
  const mat3 YIQ = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  vec3 cam(int x, int y) { return YIQ * texelFetch(uCam, ivec2(clamp(x, 0, ${W - 1}), y), 0).rgb; }
  float erfcSqrt(float r) { float x = sqrt(r); return exp(-r) * 1.128379 / (x + sqrt(r + 1.27324)); }
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    int line = ${H - 1} - p.y;                       // lines are sent from the top
    vec3 c = cam(p.x, p.y);
    // colour is sent with about a third of the detail of brightness
    vec2 iq = (c.yz * 2.0 + cam(p.x - 3, p.y).yz * 1.6 + cam(p.x + 3, p.y).yz * 1.6 + cam(p.x - 6, p.y).yz + cam(p.x + 6, p.y).yz) / 7.2;
    float ph = 1.5707963 * float((p.x + 2 * ((line + uField) & 1)) & 3);
    float sig = c.x + iq.x * cos(ph) + iq.y * sin(ph);

    float rho = texelFetch(uLines, ivec2(0, line), 0).r;
    float carry = 1.0 - exp(-rho);                   // an FM detector's output fades like this as noise takes over
    float sd = min(0.42, 0.4 / sqrt(rho));
    float g = gauss(p.x, line, uSeed);
    // FM noise grows with frequency, so the colour signal, up at 3.58 MHz, gets noisy before brightness does
    float n = sd * (0.5 * g + 0.62 * (g - gauss(p.x - 1, line, uSeed)));
    // clicks: the noise swings the carrier once round. Rate from Rice; they jump away from the current level
    float rate = min(0.3, 0.75 * erfcSqrt(rho)), hit = 0.0;
    if (rate > 1e-7) {
      for (int k = 0; k < 6; k++) {
        vec3 r = rnd(p.x - k, line, uSeed + 77);
        if (r.x < rate) hit += (r.y < clamp(c.x, 0.12, 0.88) ? -1.0 : 1.0) * (0.75 + 0.6 * r.z) * exp(-float(k) * 0.62);
      }
    }
    gl_FragColor = vec4(sig * carry + 0.36 * (1.0 - carry) + n + hit, 0.0, 0.0, 1.0);
  }`;

// composite -> picture, as a cheap decoder chip does it
const DECODE = /* glsl */`
  uniform sampler2D uSig, uLines;
  uniform int uField;
  uniform float uColour;
  const mat3 RGB = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  float sig(int x, int y) { return texelFetch(uSig, ivec2(clamp(x, 0, ${W - 1}), y), 0).r; }
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    int line = ${H - 1} - p.y, flip = 2 * ((line + uField) & 1);
    vec2 iq = vec2(0.0); float sum = 0.0;
    for (int k = -9; k <= 9; k++) {
      float w = 0.5 + 0.5 * cos(float(k) * 0.314159);
      float ph = 1.5707963 * float((p.x + k + flip + 400) & 3);
      iq += w * sig(p.x + k, p.y) * vec2(cos(ph), sin(ph)); sum += w;
    }
    iq *= 2.0 / sum;
    float ph = 1.5707963 * float((p.x + flip) & 3);
    float y0 = sig(p.x, p.y), y = y0 - iq.x * cos(ph) - iq.y * sin(ph);
    // the video amplifier rounds off the very top end
    y = mix(y, (sig(p.x - 2, p.y) + sig(p.x + 2, p.y) + 2.0 * y0) * 0.25 * 0.5 + y * 0.5, 0.35);
    vec4 l = texelFetch(uLines, ivec2(0, line), 0);
    float a = l.b, ca = cos(a), sa = sin(a);
    iq = mat2(ca, sa, -sa, ca) * iq * uColour;
    gl_FragColor = vec4(clamp(RGB * vec3(y + l.a, iq), 0.0, 1.0), 1.0);
  }`;

// decoded lines -> the goggle screen: each line where its sync put it, the whole field where vertical sync put it
const SHOW = /* glsl */`
  uniform sampler2D uPic, uLines;
  uniform float uRoll, uRaw;
  uniform vec2 uFit;
  varying vec2 vUv;
  vec3 row(float x, float n) {
    n = mod(n + uRoll, ${TOTAL_LINES}.0);
    if (n >= ${H}.0) return vec3(n > ${H + 18}.0 && n < ${H + 24}.0 ? 0.0 : 0.045);
    float sx = x + texelFetch(uLines, ivec2(0, int(n)), 0).g / ${W}.0;
    if (sx < 0.0 || sx > 1.0) return vec3(0.03);
    return texture2D(uPic, vec2(sx, (${H - 1}.0 - floor(n) + 0.5) / ${H}.0)).rgb;
  }
  void main() {
    vec2 uv = (vUv - 0.5) * uFit + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
    if (uRaw > 0.5) { gl_FragColor = vec4(texture2D(uPic, uv).rgb, 1.0); return; }
    float n = (1.0 - uv.y) * ${H}.0 - 0.5, f = fract(n);
    vec3 c = mix(row(uv.x, max(floor(n), 0.0)), row(uv.x, min(floor(n) + 1.0, ${H - 1}.0)), smoothstep(0.15, 0.85, f));
    gl_FragColor = vec4(c, 1.0);
  }`;

/** The big smoothed buffers behind two targets of the same size, 67 MB at full sharpness: `a` draws into those of `b`. Each is done with them
 *  once its picture is finished. They are three.js's own (0.169): if they aren't where they were, each target keeps its own. */
function share(r, a, b) {
  r.initRenderTarget(a); r.initRenderTarget(b);
  const A = r.properties.get(a), B = r.properties.get(b), gl = r.getContext(), ca = A.__webglColorRenderbuffer, cb = B.__webglColorRenderbuffer;
  if (!A.__webglMultisampledFramebuffer || ca?.length !== 1 || cb?.length !== 1 || !A.__webglDepthRenderbuffer || !B.__webglDepthRenderbuffer || ca[0] === cb[0]) return;
  r.state.bindFramebuffer(gl.FRAMEBUFFER, A.__webglMultisampledFramebuffer);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, cb[0]);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, B.__webglDepthRenderbuffer);
  gl.deleteRenderbuffer(ca[0]); gl.deleteRenderbuffer(A.__webglDepthRenderbuffer);
  ca[0] = cb[0]; A.__webglDepthRenderbuffer = B.__webglDepthRenderbuffer;
  r.setRenderTarget(null);
}

export class Goggles {
  constructor(renderer) {
    this.r = renderer;
    this.cam = new THREE.PerspectiveCamera(100, 4 / 3, 0.05, 3000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.stage = new THREE.Scene();
    this.stage.add(this.quad);
    const flat = { depthBuffer: false, stencilBuffer: false, generateMipmaps: false };
    this.camRT = new THREE.WebGLRenderTarget(W, H, { ...flat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.sigRT = new THREE.WebGLRenderTarget(W, H, { ...flat, type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.picRT = new THREE.WebGLRenderTarget(W, H, { ...flat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.lineTex = new THREE.DataTexture(new Float32Array(H * 4), 1, H, THREE.RGBAFormat, THREE.FloatType);
    const mat = (fragmentShader, uniforms) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false, toneMapped: false });
    const u = (value) => ({ value });
    this.lens = mat(LENS, {
      uScene: u(null), uOsd: u(null), uExtent: u(new THREE.Vector2(1, 1)), uTexel: u(new THREE.Vector2(1 / W, 1 / H)),
      uHalfFov: u(1), uAspect: u(4 / 3), uExposure: u(1), uOsdOn: u(1), uSharp: u(0), uTone: u(1),
    });
    this.encode = mat(ENCODE, { uCam: u(this.camRT.texture), uLines: u(this.lineTex), uField: u(0), uSeed: u(1) });
    this.decode = mat(DECODE, { uSig: u(this.sigRT.texture), uLines: u(this.lineTex), uField: u(0), uColour: u(1) });
    this.show = mat(SHOW, { uPic: u(this.picRT.texture), uLines: u(this.lineTex), uRoll: u(0), uRaw: u(0), uFit: u(new THREE.Vector2(1, 1)) });
    this.field = 0;
    this.scale = 1;
    this.setLens(112, 4 / 3);
  }

  /** hfov: what the lens sees across, degrees */
  setLens(hfov, aspect) {
    const th = Math.min((hfov * Math.PI) / 360, 1.12);
    this.aspect = aspect;
    const rc = Math.hypot(1, 1 / aspect), tc = Math.tan(Math.min(1.36, rc * th));
    this.ext = new THREE.Vector2(tc / rc, tc / rc / aspect);
    this.cam.aspect = aspect;
    this.cam.fov = (2 * Math.atan(this.ext.y) * 180) / Math.PI;
    this.cam.updateProjectionMatrix();
    this.lens.uniforms.uExtent.value.copy(this.ext);
    this.lens.uniforms.uHalfFov.value = th;
    this.lens.uniforms.uAspect.value = aspect;
  }

  // Small pictures do without smoothed edges, but the first of that kind has the driver make every material again: about a second
  // on a first visit. `plainToo`: that has been done, behind the loading screen (flysim.js)
  sceneTarget(clean, sw) {
    const w = Math.round(Math.min(2048, clean ? Math.max(1280, sw * 1.25) : 1360) * this.scale), h = Math.round(w / this.aspect);
    if (this.sceneRT?.width === w && this.sceneRT.height === h && !this.again) return this.sceneRT;
    this.again = false;
    this.sceneRT?.dispose();
    this.sceneRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: this.scale > 0.7 || !this.plainToo ? 4 : 0, resolveDepthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    return this.sceneRT;
  }

  // The shaders of the goggles themselves (flysim.js buildShaders). All but the last draw into pictures of their own, which takes another build
  compile(last) { for (const m of last ? [this.show] : [this.lens, this.encode, this.decode]) { this.quad.material = m; this.r.compile(this.stage, this.ortho); } }

  pass(material, target) {
    this.quad.material = material;
    this.r.setRenderTarget(target);
    this.r.render(this.stage, this.ortho);
  }

  // Miles of country and a leaf a hand away don't fit one depth buffer: everything past `split` metres is drawn first, on
  // its own, and becomes the backdrop for what's nearer. sky: hidden in the near half.
  twice(scene, rt) {
    const { r, cam } = this, { near, far } = cam, back = scene.background;
    if (this.farRT?.width !== rt.width || this.farRT.height !== rt.height || this.farRT.samples !== rt.samples) {
      this.farRT?.dispose();
      this.farRT = new THREE.WebGLRenderTarget(rt.width, rt.height, { type: THREE.HalfFloatType, samples: rt.samples, resolveDepthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      this.shared = null;
    }
    if (rt.samples && this.shared !== rt) { this.shared = rt; share(r, this.farRT, rt); }
    const lens = (a, b) => { cam.near = a; cam.far = b; cam.updateProjectionMatrix(); };
    try {
      lens(this.split, 16000); this.cull?.(cam);
      const grass = this.close?.visible;          // ends long before the split
      if (grass) this.close.visible = false;
      r.setRenderTarget(this.farRT);
      try { r.render(scene, cam); } finally { if (grass) this.close.visible = true; }
      lens(near, this.split * 1.2); this.cull?.(cam);
      if (this.sky) this.sky.visible = false;
      scene.background = this.farRT.texture;
      r.setRenderTarget(rt);
      r.render(scene, cam);
    } finally {
      scene.background = back;
      if (this.sky) this.sky.visible = true;
      lens(near, far); this.cull?.(null);
    }
  }

  /** link: VideoLink after field(), or null for a clean picture. osd: texture or null. */
  render(scene, { link, osd, exposure = 1, view }) {
    const r = this.r, L = this.lens.uniforms, clean = !link;
    const rt = this.sceneTarget(clean, view.w);
    if (this.split) this.twice(scene, rt); else { r.setRenderTarget(rt); r.render(scene, this.cam); }
    L.uScene.value = rt.texture;
    L.uOsd.value = osd;
    L.uOsdOn.value = osd ? 1 : 0;
    L.uExposure.value = exposure;
    L.uSharp.value = clean ? 0.15 : 0.85;
    L.uTone.value = clean ? 0.4 : 1;
    const fit = this.show.uniforms.uFit.value, va = view.w / view.h;
    fit.set(Math.max(1, va / this.aspect), Math.max(1, this.aspect / va));
    if (clean) {
      const w = Math.round(view.w / fit.x), h = Math.round(view.h / fit.y);
      if (this.cleanRT?.width !== w || this.cleanRT.height !== h) {
        this.cleanRT?.dispose();
        this.cleanRT = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false });
      }
      L.uTexel.value.set(1 / w, 1 / h);
      this.pass(this.lens, this.cleanRT);
      this.show.uniforms.uPic.value = this.cleanRT.texture;
    } else {
      this.field = (this.field + 1) & 0xffff;
      this.lineTex.image.data.set(link.lines);
      this.lineTex.needsUpdate = true;
      L.uTexel.value.set(1 / W, 1 / H);
      this.pass(this.lens, this.camRT);
      this.encode.uniforms.uField.value = this.decode.uniforms.uField.value = this.field & 1;
      this.encode.uniforms.uSeed.value = this.field * 131 + 7;
      this.pass(this.encode, this.sigRT);
      this.decode.uniforms.uColour.value = link.colour;
      this.pass(this.decode, this.picRT);
      this.show.uniforms.uPic.value = this.picRT.texture;
      this.show.uniforms.uRoll.value = link.roll;
    }
    this.show.uniforms.uRaw.value = clean ? 1 : 0;
    this.pass(this.show, null);
  }

  dispose() {
    for (const t of [this.farRT, this.sceneRT, this.cleanRT, this.camRT, this.sigRT, this.picRT, this.lineTex]) t?.dispose();
    for (const m of [this.lens, this.encode, this.decode, this.show]) m.dispose();
    this.quad.geometry.dispose();
  }
}
