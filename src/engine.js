/*
 * Lilac Arbor — hanging wisteria canopy engine.
 *
 * A particle "valley" (flowers growing up from a floor and two hill walls along a
 * looping camera path) rendered upright, then mirrored with CSS scaleY(-1) so it
 * reads as a canopy hanging from above. Every sprite in the atlas is stored upside
 * down for the same reason.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import VirtualScroll from 'virtual-scroll';

const COLS = 8, ROWS = 7;
const POOL_COLOURS = [[216, 176, 88], [210, 190, 201], [152, 190, 190]];
const TERRAIN_OFFSET = [1, 0.33];

/* ------------------------------------------------------------------ utils */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fract = (v) => v - Math.floor(v);
function loadImage(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => (img.decode ? img.decode().catch(() => {}).then(() => res(img)) : res(img));
    img.onerror = rej;
    img.src = src;
  });
}
function hash2(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function valueNoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/* ------------------------------------------------------------------ audio */
function createAudioStore(dataUri) {
  let ctx = null, gain = null, filter = null, starting = null;
  const state = { muted: true, muffled: false };
  async function start() {
    if (starting) return starting;
    starting = (async () => {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !dataUri) return;
      ctx = new AC();
      const b64 = dataUri.slice(dataUri.indexOf(',') + 1);
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const buffer = await ctx.decodeAudioData(bytes.buffer);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      // the file carries one extra (periodic) second, so skip any decoder priming
      src.loopStart = 0.05;
      src.loopEnd = Math.min(buffer.duration, 32.05);
      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 18000;
      filter.Q.value = 0.4;
      gain = ctx.createGain();
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(ctx.destination);
      src.start(0, 0.05);
    })();
    return starting;
  }
  function apply() {
    if (!ctx || !gain) return;
    const t = ctx.currentTime;
    const target = state.muted ? 0 : state.muffled ? 0.45 : 0.85;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setTargetAtTime(target, t, state.muted ? 0.15 : 0.35);
    filter.frequency.cancelScheduledValues(t);
    filter.frequency.setTargetAtTime(state.muffled ? 650 : 18000, t, 0.25);
  }
  return {
    get muted() { return state.muted; },
    async toggleMute() {
      state.muted = !state.muted;
      if (!state.muted) {
        await start();
        if (ctx && ctx.state === 'suspended') await ctx.resume();
      }
      apply();
      return state.muted;
    },
    setMuffled(v) { state.muffled = v; apply(); },
  };
}

/* ------------------------------------------------------------------ shaders */
const pointsVertex = /* glsl */ `
  uniform float uTime, uIntro, uHoverP, uOrbFrac;
  uniform float uFlowerBaseScale, uLeavesBaseScale, uFlowerBloomDistance, uLeafGrowDistance;
  uniform float uCamNear, uCamFar, uResScale, uMaxPointSize, uAspect;
  uniform float uRepulsionStrength, uInteractionPositionOffset, uMouseActive, uNegativeSpaceDeepness;
  uniform float uDispersalAmountMultiplier, uRandomnessWeight, uFovScale;
  uniform vec2 uMouse;

  attribute float aCell;
  attribute float aType;      // 0 flower, 1 leaf, 2 floor
  attribute float aScale;
  attribute float aH;
  attribute vec4 aSeed;
  attribute vec4 aDisp;
  attribute vec4 aAvg;

  varying float vCell, vIsLeaf, vIsFloor, vGrow, vHover, vFog, vBlur, vAlpha, vH, vOrb;
  varying vec4 vSeed;
  varying vec3 vAvg;

  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float depth = -mv.z;
    float isLeaf = step(0.5, aType) * step(aType, 1.5);
    float isFloor = step(1.5, aType);
    float isSparkle = isLeaf * step(abs(aCell - 43.0), 0.1);

    // grow / bloom as the camera approaches
    float growDist = mix(uFlowerBloomDistance, uLeafGrowDistance, isLeaf);
    float grow = mix(0.55, 1.0, 1.0 - smoothstep(growDist * 0.5, growDist * 1.35, depth));
    float intro = smoothstep(aSeed.z * 0.55, aSeed.z * 0.55 + 0.45, uIntro);
    grow *= intro;

    vec4 clip = projectionMatrix * mv;
    float w = max(clip.w, 0.0001);
    vec2 ndc = clip.xy / w;

    // keep a little breathing room around the screen centre
    vec2 nq = ndc * vec2(uAspect * 0.55, 1.0);
    float ns = 1.0 - smoothstep(0.0, 0.75, length(nq));
    ndc += normalize(ndc + 1e-4) * uNegativeSpaceDeepness * ns * 0.35 * step(depth, 30.0);

    // cursor: push outward + glow
    vec2 dm = (ndc - uMouse) * vec2(uAspect, 1.0);
    float dl = length(dm);
    float infl = (1.0 - smoothstep(0.0, uInteractionPositionOffset, dl)) * uMouseActive * step(0.0, clip.w);
    ndc += (dm / max(dl, 1e-4)) / vec2(uAspect, 1.0) * uRepulsionStrength * uInteractionPositionOffset * infl * infl * 0.75;
    vHover = infl * infl;

    // arrow hover: disperse into floating orbs
    float rw = uRandomnessWeight * 0.4;
    float pi = clamp((uHoverP - aDisp.w * rw) / (1.0 - rw), 0.0, 1.0);
    float s = pi * pi * (3.0 - 2.0 * pi);
    float orb = clamp(step(aSeed.y, uOrbFrac) * (1.0 - isLeaf) + isSparkle * step(aSeed.y, 0.25), 0.0, 1.0);
    vec2 tn = (aDisp.xy * 2.0 - 1.0) * vec2(1.08, 1.04);
    float tl = length(tn * vec2(uAspect, 1.0));
    tn *= mix(1.0, 0.42 / max(tl, 0.001), step(tl, 0.42));          // keep the very centre clear
    tn += vec2(sin(uTime * 0.31 + aSeed.x * 40.0), cos(uTime * 0.27 + aSeed.y * 40.0)) * 0.025;
    vec2 flyOut = ndc + normalize(ndc + 1e-4) * (1.4 + aDisp.z * 2.2) * uDispersalAmountMultiplier;
    vec2 target = mix(flyOut, tn, orb);
    ndc = mix(ndc, target, s);
    clip.xy = ndc * w;
    gl_Position = clip;

    float base = mix(uFlowerBaseScale, uLeavesBaseScale, isLeaf) * 0.19;
    float px = base * aScale * grow * uResScale / max(depth, 0.6);
    float orbPx = mix(12.0, 52.0, pow(aDisp.z, 1.7)) * uResScale * (1.0 + isSparkle * 0.4);
    px = mix(px, orbPx, s * orb);
    gl_PointSize = min(px, uMaxPointSize);

    float fog = smoothstep(uCamNear, uCamFar, depth);
    fog = 1.0 - (1.0 - fog) * (1.0 - fog);
    vFog = mix(fog, 0.0, s * orb);
    float nearBlur = 1.0 - smoothstep(2.2, 7.5, depth);
    float farBlur = smoothstep(34.0, 72.0, depth) * 0.45;
    vBlur = mix(max(nearBlur, farBlur), 1.0, s * orb);
    vAlpha = (1.0 - s * (1.0 - orb)) * smoothstep(0.0, 0.25, intro) * smoothstep(mix(1.1, 2.4, step(1.2, uFovScale)), mix(2.8, 5.0, step(1.2, uFovScale)), depth) * mix(1.0, 0.6, nearBlur * step(1.2, uFovScale));
    vOrb = s * orb;

    vCell = aCell; vIsLeaf = isLeaf; vIsFloor = isFloor; vGrow = grow; vSeed = aSeed; vAvg = aAvg.rgb; vH = aH;
  }
`;

const pointsFragment = /* glsl */ `
  uniform sampler2D uAtlasA, uAtlasB;
  uniform float uTime, uSpriteSheetMix, uSigmoidSteepness, uBrightnessOnTouch;

  varying float vCell, vIsLeaf, vIsFloor, vGrow, vHover, vFog, vBlur, vAlpha, vH, vOrb;
  varying vec4 vSeed;
  varying vec3 vAvg;

  void main() {
    // Only leaves take a random spin. Flowers (wisteria included, also on the floor row)
    // hang straight and only sway; floor sprites get a small tilt at most.
    float TAU = 6.2831853;
    float angle = (vSeed.x * TAU * 2.0 - TAU) * vIsLeaf + (vSeed.x - 0.5) * 0.6 * vIsFloor;
    float rot = angle * vGrow + sin(vSeed.x + uTime * vSeed.x) * 0.3 * (1.0 - vOrb);
    float cr = cos(rot), sr = sin(rot);
    vec2 p = gl_PointCoord - 0.5;
    p = vec2(cr * p.x - sr * p.y, sr * p.x + cr * p.y) + 0.5;
    float inside = step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0);

    float row = floor(vCell / 8.0 + 0.01);
    float col = vCell - row * 8.0;
    vec2 iuv = (vec2(col, row) + clamp(p, 0.004, 0.996)) / vec2(8.0, 7.0);
    vec2 tuv = vec2(iuv.x, 1.0 - iuv.y);
    float bias = vBlur * 2.4;
    vec4 ta = texture(uAtlasA, tuv, bias);
    vec4 tb = texture(uAtlasB, tuv, bias);
    float sheet = 1.0 / (1.0 + exp(-uSigmoidSteepness * (vSeed.w - uSpriteSheetMix)));
    vec4 c = mix(ta, tb, sheet);                  // premultiplied
    float alpha = c.a * inside;
    vec3 rgb = c.rgb * inside;
    float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
    rgb = max(mix(vec3(lum), rgb, 1.3), 0.0) * mix(0.5, 0.85, vIsLeaf);

    // bokeh: near points, far points and dispersal orbs melt into soft discs
    float r = length(gl_PointCoord - 0.5);
    float disc = 1.0 - smoothstep(0.28, 0.48, r);
    float glow = 1.0 - smoothstep(0.06, 0.5, r);
    glow *= glow;
    float core = 1.0 - smoothstep(0.0, 0.12, r);
    float bA = mix(disc * 0.3, glow * 0.9, vOrb);
    float al = dot(vAvg, vec3(0.299, 0.587, 0.114));
    vec3 sat = clamp(mix(vec3(al), vAvg, 2.0), 0.0, 1.0);
    vec3 orbCol = sat * (0.55 + 0.75 * glow) + vec3(1.0, 0.9, 0.85) * core * 0.12;
    vec3 bc = mix(vAvg * 0.55, orbCol, vOrb);
    float bm = smoothstep(0.5, 1.0, vBlur);
    rgb = mix(rgb, bc * bA, bm);
    alpha = mix(alpha, bA, bm);

    // leaves: dim, with a warm lilac sheen that grows with height
    vec3 sheen = mix(vec3(1.0), vec3(0.92, 0.78, 0.98) * 1.5, clamp(vH * 0.5, 0.0, 2.0) * 0.5);
    rgb *= mix(vec3(1.0), sheen * 0.95, vIsLeaf * (1.0 - vOrb));

    // cursor glow (flowers only)
    rgb *= 1.0 + (1.0 - vIsLeaf) * uBrightnessOnTouch * vHover * 10.0 * 0.5;

    float k = (1.0 - vFog) * vAlpha;
    rgb *= k;
    alpha *= k;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(rgb, alpha);
  }
`;

const dustVertex = /* glsl */ `
  uniform float uTime, uDustSize, uResScale, uFadeSpeed, uMaxAlpha;
  attribute vec4 aRand;
  varying float vA;
  void main() {
    vec3 p = position;
    p.x += sin(uTime * 0.07 * (0.5 + aRand.x) + aRand.y * 20.0) * 1.2;
    p.y += mod(uTime * 0.12 * (0.3 + aRand.z) + aRand.w * 10.0, 10.0) - 5.0;
    vec4 mv = vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uDustSize * uResScale * (0.35 + 0.65 * aRand.z) * 6.0 / max(-mv.z, 1.0);
    vA = uMaxAlpha * clamp(sin(uTime * uFadeSpeed * (0.3 + aRand.x) + aRand.y * 30.0) * 0.5 + 0.5, 0.0, 1.0);
  }
`;
const dustFragment = /* glsl */ `
  uniform sampler2D uDust;
  varying float vA;
  void main() {
    float d = texture(uDust, gl_PointCoord).r;
    gl_FragColor = vec4(vec3(1.0, 0.86, 0.95) * d * vA, 0.0);
  }
`;

const FinalShader = {
  uniforms: {
    tDiffuse: { value: null },
    tRay0: { value: null }, tRay1: { value: null }, tRay2: { value: null },
    uTime: { value: 0 }, uSplit: { value: 1 }, uShrink: { value: 0 }, uGrain: { value: 0.02 },
    uRayAlpha: { value: 0.05 }, uRes: { value: new THREE.Vector2(1, 1) }, uIntro: { value: 0 }, uDim: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse, tRay0, tRay1, tRay2;
    uniform float uTime, uSplit, uShrink, uGrain, uRayAlpha, uIntro, uDim;
    uniform vec2 uRes;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec2 uv = vUv;
      vec2 dir = uv - 0.5;
      vec2 off = dir * 0.004 * uSplit * length(dir);
      // red+green travel together, blue the other way: fringes are warm or blue, never green
      vec2 rg = texture2D(tDiffuse, uv - off).rg;
      float b = texture2D(tDiffuse, uv + off).b;
      vec3 c = vec3(rg, b);

      // god rays (bright at the canvas bottom = the top of the mirrored screen)
      float t = uTime;
      float r0 = texture2D(tRay0, vec2(uv.x * 0.9 + uv.y * 0.22 + t * 0.006, uv.y)).r;
      float r1 = texture2D(tRay1, vec2(uv.x * 1.2 - uv.y * 0.18 - t * 0.004 + 0.3, uv.y)).r;
      float r2 = texture2D(tRay2, vec2(uv.x * 0.7 + uv.y * 0.1 + t * 0.003 + 0.6, uv.y)).r;
      float rays = (r0 * 0.5 + r1 * 0.35 + r2 * 0.3) * (0.75 + 0.25 * sin(t * 0.4));
      c += vec3(1.0, 0.82, 0.95) * rays * uRayAlpha * uIntro;

      // vignette, tightened by scroll speed
      vec2 q = dir * vec2(1.0, 1.08);
      float d = length(q) * 1.41421;
      float vig = 1.0 - smoothstep(0.42 - uShrink * 0.3, 1.18 - uShrink * 0.35, d);
      c *= mix(0.06, 1.0, vig) * uDim;

      // monochrome film grain
      float n = hash(uv * uRes + fract(t * 7.13) * 100.0) - 0.5;
      c += n * uGrain * 2.0;
      gl_FragColor = vec4(max(c, 0.0), 1.0);
    }
  `,
};

/* ------------------------------------------------------------------ engine */
export async function create(opts) {
  const {
    container, assets, onReady = () => {}, onIntroShown = () => {}, reducedMotion = false, nativeScroll = false, nativeScrollFactor = 3,
  } = opts;

  const isSmall = Math.min(window.innerWidth, window.innerHeight) < 600 || window.innerWidth <= 820;
  const lowPower = isSmall || (navigator.hardwareConcurrency || 8) <= 4;
  const POINT_COUNT = lowPower ? 60000 : 110000;

  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setClearColor(0x0b0a0c, 1);
  const pixelRatio = Math.min(window.devicePixelRatio || 1, lowPower ? 1.5 : 1.75);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  container.appendChild(renderer.domElement);
  const gl = renderer.getContext();
  const maxPoint = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1] || 256;

  /* ---------- textures */
  const [atlasImg, terrainImg, ray0, ray1, ray2, dustImg] = await Promise.all([
    loadImage(assets.atlas), loadImage(assets.terrain),
    loadImage(assets.rays[0]), loadImage(assets.rays[1]), loadImage(assets.rays[2]),
    loadImage(assets.dust),
  ]);
  const cellW = atlasImg.width / COLS, cellH = atlasImg.height / ROWS;
  // Sheet B: every sprite mirrored inside its own cell
  const mirror = document.createElement('canvas');
  mirror.width = atlasImg.width; mirror.height = atlasImg.height;
  const mctx = mirror.getContext('2d');
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const x0 = c * cellW, y0 = r * cellH;
      mctx.setTransform(-1, 0, 0, 1, 2 * x0 + cellW, 0);
      mctx.drawImage(atlasImg, x0, y0, cellW, cellH, x0, y0, cellW, cellH);
    }
  }
  mctx.setTransform(1, 0, 0, 1, 0, 0);
  const mkTex = (src, mip = true) => {
    const t = new THREE.Texture(src);
    t.colorSpace = THREE.NoColorSpace;
    t.premultiplyAlpha = true;                 // premultiplied on upload -> clean mipmaps
    t.generateMipmaps = mip;
    t.minFilter = mip ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  };
  const atlasA = mkTex(atlasImg), atlasB = mkTex(mirror);
  const rayTex = [ray0, ray1, ray2].map((i) => {
    const t = mkTex(i, false); t.wrapS = THREE.RepeatWrapping; return t;
  });
  const dustTex = mkTex(dustImg, false);

  // terrain pool map
  const tc = document.createElement('canvas');
  tc.width = terrainImg.width; tc.height = terrainImg.height;
  const tctx = tc.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(terrainImg, 0, 0);
  const tdata = tctx.getImageData(0, 0, tc.width, tc.height).data;

  /* ---------- camera path (baked loop spline) */
  const ctrl = [];
  const K = 14, RX = 50, RZ = 64;
  for (let i = 0; i < K; i++) {
    const a = (i / K) * Math.PI * 2;
    const rr = 1 + 0.16 * Math.sin(3 * a + 0.7) + 0.08 * Math.cos(5 * a);
    ctrl.push(new THREE.Vector3(Math.cos(a) * RX * rr, 2.6 * Math.sin(2 * a + 1.3) + 1.2 * Math.sin(4 * a), Math.sin(a) * RZ * rr));
  }
  const curve = new THREE.CatmullRomCurve3(ctrl, true, 'centripetal');
  const L = curve.getLength();
  const M = 4096;
  const P = new Float32Array(M * 3), T = new Float32Array(M * 3), R = new Float32Array(M * 3);
  const up = new THREE.Vector3(0, 1, 0), v = new THREE.Vector3(), tn = new THREE.Vector3(), rt = new THREE.Vector3();
  let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
  for (let i = 0; i < M; i++) {
    curve.getPointAt(i / M, v); curve.getTangentAt(i / M, tn);
    tn.y = 0; tn.normalize();
    rt.crossVectors(tn, up).normalize();
    P.set([v.x, v.y, v.z], i * 3); T.set([tn.x, tn.y, tn.z], i * 3); R.set([rt.x, rt.y, rt.z], i * 3);
    minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x); minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z);
  }
  minX -= 20; maxX += 20; minZ -= 20; maxZ += 20;
  const frameAt = (t, outP, outT, outR) => {
    const f = fract(t) * M, i0 = Math.floor(f) % M, i1 = (i0 + 1) % M, k = f - Math.floor(f);
    for (let j = 0; j < 3; j++) {
      outP[j] = P[i0 * 3 + j] + (P[i1 * 3 + j] - P[i0 * 3 + j]) * k;
      if (outT) outT[j] = T[i0 * 3 + j] + (T[i1 * 3 + j] - T[i0 * 3 + j]) * k;
      if (outR) outR[j] = R[i0 * 3 + j] + (R[i1 * 3 + j] - R[i0 * 3 + j]) * k;
    }
  };
  const poolAt = (x, z) => {
    const u = fract((x - minX) / (maxX - minX) + TERRAIN_OFFSET[0]);
    const w = fract((z - minZ) / (maxZ - minZ) + TERRAIN_OFFSET[1]);
    const px = Math.min(tc.width - 1, Math.floor(u * tc.width));
    const py = Math.min(tc.height - 1, Math.floor(w * tc.height));
    const o = (py * tc.width + px) * 4;
    let best = -1, bd = 40 * 40;
    for (let p = 0; p < 3; p++) {
      const c = POOL_COLOURS[p];
      const d = (tdata[o] - c[0]) ** 2 + (tdata[o + 1] - c[1]) ** 2 + (tdata[o + 2] - c[2]) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  };

  /* ---------- points */
  const rnd = mulberry32(20261210);
  const N = POINT_COUNT;
  const pos = new Float32Array(N * 3), pt = new Float32Array(N);
  const aCell = new Float32Array(N), aType = new Float32Array(N), aScale = new Float32Array(N), aH = new Float32Array(N);
  const aSeed = new Float32Array(N * 4), aDisp = new Float32Array(N * 4), aAvg = new Float32Array(N * 4);
  const fp = [0, 0, 0], ft = [0, 0, 0], fr = [0, 0, 0];
  const info = assets.atlasInfo;
  for (let i = 0; i < N; i++) {
    const t = rnd();
    frameAt(t, fp, ft, fr);
    // lateral offset: a floor strip plus two rising walls
    const side = rnd() < 0.5 ? -1 : 1;
    const floorPt = rnd() < 0.2;
    const as = floorPt ? rnd() * 2.6 : 1.8 + Math.pow(rnd(), 1.05) * 11;
    const s = side * as;
    const along = t * L;
    let h = as < 2.2 ? 0 : 0.13 * Math.pow(as - 2.2, 1.85);
    h += 0.55 * Math.sin(along * 0.17 + s * 0.35) + 0.35 * Math.sin(along * 0.051 + 1.7) * (as / 14);
    const x = fp[0] + fr[0] * s, z = fp[2] + fr[2] * s;
    const pool = poolAt(x, z);
    let type, row, col;
    const n = valueNoise(x * 0.16, z * 0.16) * 0.75 + rnd() * 0.25;
    if (floorPt && rnd() < 0.7) {
      type = 2; row = 6; col = Math.min(7, Math.floor(rnd() * 8));
    } else if (pool >= 0 && rnd() < 0.56) {
      type = 0;
      row = pool === 0 ? (rnd() < 0.5 ? 0 : 1) : pool === 1 ? 2 : (rnd() < 0.5 ? 3 : 4);
      col = Math.min(7, Math.floor(n * 8));                        // floor(), not ceil(): columns 0..7
    } else {
      type = 1; row = 5;
      col = Math.min(7, Math.floor(rnd() * 8));
      if (col === 3 && rnd() < 0.55) col = 4;                      // sparkles are an accent
    }
    const off = type === 1 ? rnd() * 0.35 : 0.15 + rnd() * 0.7;
    pos[i * 3] = x; pos[i * 3 + 1] = fp[1] + h + off; pos[i * 3 + 2] = z;
    pt[i] = t;
    const cell = row * 8 + col;
    aCell[i] = cell; aType[i] = type; aH[i] = h + off;
    aScale[i] = type === 1 ? (cell === 43 ? 0.55 : 0.9 + rnd() * 0.8) : 0.85 + rnd() * 0.75;
    aSeed.set([rnd(), rnd(), rnd(), rnd()], i * 4);
    aDisp.set([rnd(), rnd(), rnd(), rnd()], i * 4);
    const inf = info[cell];
    aAvg.set([inf[0], inf[1], inf[2], inf[3]], i * 4);
  }

  const uniforms = {
    uTime: { value: 0 }, uIntro: { value: 0 }, uHoverP: { value: 0 }, uOrbFrac: { value: lowPower ? 0.05 : 0.035 },
    uFlowerBaseScale: { value: 3853 }, uLeavesBaseScale: { value: 2500 },
    uFlowerBloomDistance: { value: 24 }, uLeafGrowDistance: { value: 55 },
    uNegativeSpaceDeepness: { value: 0.184 },
    uCamNear: { value: 10 }, uCamFar: { value: 77 },
    uResScale: { value: 1 }, uMaxPointSize: { value: maxPoint }, uAspect: { value: 1 },
    uRepulsionStrength: { value: 0.5 }, uInteractionPositionOffset: { value: 0.32 },
    uMouse: { value: new THREE.Vector2(0, 0) }, uMouseActive: { value: 0 },
    uBrightnessOnTouch: { value: 0.5 },
    uDispersalAmountMultiplier: { value: 1.334 }, uRandomnessWeight: { value: 0.53 }, uFovScale: { value: 1 },
    uAtlasA: { value: atlasA }, uAtlasB: { value: atlasB },
    uSpriteSheetMix: { value: 0.5 }, uSigmoidSteepness: { value: 15 },
  };
  const material = new THREE.ShaderMaterial({
    uniforms, vertexShader: pointsVertex, fragmentShader: pointsFragment,
    transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });

  // chunk the loop by path position so chunks can be drawn far-to-near
  const order = Array.from({ length: N }, (_, i) => i).sort((a, b) => pt[a] - pt[b]);
  const CHUNKS = 96;
  const scene = new THREE.Scene();
  const chunks = [];
  for (let c = 0; c < CHUNKS; c++) {
    const idx = order.slice(Math.floor((c * N) / CHUNKS), Math.floor(((c + 1) * N) / CHUNKS)).reverse();
    const n = idx.length;
    const g = new THREE.BufferGeometry();
    const take = (src, size) => {
      const out = new Float32Array(n * size);
      for (let k = 0; k < n; k++) for (let j = 0; j < size; j++) out[k * size + j] = src[idx[k] * size + j];
      return out;
    };
    g.setAttribute('position', new THREE.BufferAttribute(take(pos, 3), 3));
    g.setAttribute('aCell', new THREE.BufferAttribute(take(aCell, 1), 1));
    g.setAttribute('aType', new THREE.BufferAttribute(take(aType, 1), 1));
    g.setAttribute('aScale', new THREE.BufferAttribute(take(aScale, 1), 1));
    g.setAttribute('aH', new THREE.BufferAttribute(take(aH, 1), 1));
    g.setAttribute('aSeed', new THREE.BufferAttribute(take(aSeed, 4), 4));
    g.setAttribute('aDisp', new THREE.BufferAttribute(take(aDisp, 4), 4));
    g.setAttribute('aAvg', new THREE.BufferAttribute(take(aAvg, 4), 4));
    const pts = new THREE.Points(g, material);
    pts.frustumCulled = false;
    const t0 = pt[idx[n - 1]], t1 = pt[idx[0]];
    chunks.push({ pts, mid: (t0 + t1) / 2, half: ((t1 - t0) / 2) * L });
    scene.add(pts);
  }

  /* ---------- camera rig: path -> breath container -> camera */
  const BASE_FOV = 27, FOV_MULT = 1.2;
  const camera = new THREE.PerspectiveCamera(BASE_FOV * FOV_MULT, 1, 1, 77);
  const rig = new THREE.Object3D();
  const breath = new THREE.Object3D();
  rig.add(breath); breath.add(camera); scene.add(rig);

  // dust motes, in camera space
  const DUST = lowPower ? 40 : 70;
  const dg = new THREE.BufferGeometry();
  const dpos = new Float32Array(DUST * 3), drand = new Float32Array(DUST * 4);
  for (let i = 0; i < DUST; i++) {
    const z = -(3 + rnd() * 26);
    dpos.set([(rnd() * 2 - 1) * -z * 0.6, (rnd() * 2 - 1) * -z * 0.35, z], i * 3);
    drand.set([rnd(), rnd(), rnd(), rnd()], i * 4);
  }
  dg.setAttribute('position', new THREE.BufferAttribute(dpos, 3));
  dg.setAttribute('aRand', new THREE.BufferAttribute(drand, 4));
  const dustUniforms = {
    uTime: { value: 0 }, uDustSize: { value: 72 }, uResScale: { value: 1 }, uFadeSpeed: { value: 1.3 },
    uMaxAlpha: { value: 0.05 }, uDust: { value: dustTex },
  };
  const dust = new THREE.Points(dg, new THREE.ShaderMaterial({
    uniforms: dustUniforms, vertexShader: dustVertex, fragmentShader: dustFragment,
    transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  dust.frustumCulled = false; dust.renderOrder = 1e6;
  camera.add(dust);

  /* ---------- post */
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.2, 0.4);
  composer.addPass(bloom);
  const finalPass = new ShaderPass(FinalShader);
  finalPass.uniforms.tRay0.value = rayTex[0];
  finalPass.uniforms.tRay1.value = rayTex[1];
  finalPass.uniforms.tRay2.value = rayTex[2];
  composer.addPass(finalPass);

  /* ---------- sizing */
  let W = 1, H = 1;
  function resize() {
    W = window.innerWidth; H = window.innerHeight;
    renderer.setSize(W, H);
    composer.setPixelRatio(pixelRatio);
    composer.setSize(W, H);
    const aspect = W / H;
    camera.aspect = aspect;
    // keep at least ~31° horizontally on portrait screens
    let vfov = BASE_FOV * FOV_MULT;
    const hHalf = Math.atan(Math.tan((vfov * Math.PI) / 360) * aspect);
    const minH = (15.5 * Math.PI) / 180;
    if (hHalf < minH) vfov = (2 * Math.atan(Math.tan(minH) / aspect) * 180) / Math.PI;
    baseFov = vfov;
    uniforms.uFovScale.value = vfov / (BASE_FOV * FOV_MULT);
    camera.updateProjectionMatrix();
    const res = (H * pixelRatio) / 900;
    uniforms.uResScale.value = res;
    uniforms.uAspect.value = aspect;
    dustUniforms.uResScale.value = res;
    finalPass.uniforms.uRes.value.set(W * pixelRatio, H * pixelRatio);
    finalPass.uniforms.uSplit.value = clamp(1 - (1 - (W - 768) / 672) * 0.6, 0.4, 1);
    scrollRange = Math.min(15 * Math.max(W, H), 20000);
  }
  let baseFov = BASE_FOV * FOV_MULT;
  let scrollRange = 20000;

  /* ---------- input */
  const mouse = { x: 0.5, y: 0.5, animX: 0.5, animY: 0.5, active: 0, target: 0 };
  window.addEventListener('pointermove', (e) => {
    // The canvas is mirrored with scaleY(-1): canvas-space y (bottom-up) equals
    // clientY / innerHeight. No native scroll exists, so pageY - scrollY === clientY.
    mouse.x = e.clientX / W;
    mouse.y = (e.pageY - window.scrollY) / H;
    mouse.target = 1;
  }, { passive: true });
  document.addEventListener('pointerleave', () => { mouse.target = 0; });
  window.addEventListener('blur', () => { mouse.target = 0; });
  window.addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') mouse.target = 0; });

  let u = 0, smoothU = 0, prevSmoothU = 0, autoScroll = !reducedMotion, l = autoScroll ? 1 : 0;
  // Virtual scroll for a single-screen hero; with a long page, native scroll drives the camera.
  let driftU = 0;
  if (!nativeScroll) {
    const vs = new VirtualScroll({ mouseMultiplier: 1, touchMultiplier: 20, keyStep: 120, preventTouch: true, passive: false });
    vs.on((e) => { u += e.deltaY; });
  }
  let dim = 1, dimTarget = 1;

  /* ---------- hover dispersal */
  let buttonHover = false, buttonHoverProgress = 0;
  const audioStore = createAudioStore(assets.audio);
  function startHoverTransition() {
    buttonHover = true; autoScroll = false; audioStore.setMuffled(true);
  }
  function stopHoverTransition() {
    buttonHover = false; autoScroll = !reducedMotion; audioStore.setMuffled(false);
  }

  /* ---------- loop */
  resize();
  window.addEventListener('resize', resize);
  const fpos = [0, 0, 0], ftan = [0, 0, 0], look = [0, 0, 0];
  const m4 = new THREE.Matrix4(), eye = new THREE.Vector3(), tgt = new THREE.Vector3();
  const CAM_H = 2.2, INTRO_ANGLE = 0.38, INTRO_DUR = 3.4;
  let last = performance.now(), time = 0, introT = 0, introShown = false, velocity = 0, running = true;

  function frame(now) {
    if (!running) return;
    const dtMs = Math.min(now - last, 100);
    last = now;
    const dt = dtMs / 1000, dtF = Math.min(dtMs / 16.67, 10);
    time += dt;

    // intro
    introT = Math.min(1, introT + dt / INTRO_DUR);
    const introEase = 1 - Math.pow(1 - introT, 3);
    if (!introShown && introT > 0.32) { introShown = true; onIntroShown(); }

    // scroll: idle forward drift + eased camera progress
    l += ((autoScroll ? 1 : 0) - l) * Math.min(1, 0.25 * dtF);
    if (nativeScroll) {
      driftU += (-5 * l * dtF) / 1;
      u = driftU - window.scrollY * nativeScrollFactor;
    } else {
      u += (-5 * l * dtF) / 1;
    }
    dim += (dimTarget - dim) * Math.min(1, dt * 3);
    finalPass.uniforms.uDim.value = dim;
    prevSmoothU = smoothU;
    smoothU += (u - smoothU) * (1 - Math.pow(1 - 0.15, dtF));
    velocity = (smoothU - prevSmoothU) / Math.max(dtF, 0.001);
    const progress = fract(-smoothU / scrollRange);

    // camera on the path
    frameAt(progress, fpos, ftan, null);
    frameAt(progress + 16 / L, look, null, null);
    eye.set(fpos[0], fpos[1] + CAM_H, fpos[2]);
    tgt.set(look[0], look[1] + 0.7, look[2]);
    rig.position.copy(eye);
    m4.lookAt(eye, tgt, up);
    rig.quaternion.setFromRotationMatrix(m4);
    breath.rotation.x = INTRO_ANGLE * (1 - introEase) + Math.sin(time * 0.35) * 0.014;
    breath.rotation.z = Math.sin(time * 0.23) * 0.006;

    // hover progress (≈1 s in, eases back at rate 3)
    if (buttonHover) buttonHoverProgress += (1 - buttonHoverProgress) * Math.min(1, dt * 2.5);
    else buttonHoverProgress += (0 - buttonHoverProgress) * Math.min(1, dt * 3);
    const p = buttonHoverProgress, sp = p * p * (3 - 2 * p);
    camera.fov = Math.min(baseFov * (1 + sp * 1.2), 100);
    camera.updateProjectionMatrix();

    // mouse
    const mk = Math.min(1, dt * 7);
    mouse.animX += (mouse.x - mouse.animX) * mk;
    mouse.animY += (mouse.y - mouse.animY) * mk;
    mouse.active += (mouse.target - mouse.active) * Math.min(1, dt * 4);

    // chunk visibility + far-to-near order
    for (const c of chunks) {
      let da = c.mid - progress;
      da = (da - Math.round(da)) * L;
      const vis = da + c.half > -8 && da - c.half < 84;
      c.pts.visible = vis;
      c.pts.renderOrder = -da;
    }

    uniforms.uTime.value = time;
    uniforms.uIntro.value = Math.min(1, introT * 1.25);
    uniforms.uHoverP.value = p;
    uniforms.uMouse.value.set(mouse.animX * 2 - 1, mouse.animY * 2 - 1);
    uniforms.uMouseActive.value = mouse.active * (1 - sp);
    dustUniforms.uTime.value = time;
    finalPass.uniforms.uTime.value = time;
    finalPass.uniforms.uIntro.value = introEase;
    finalPass.uniforms.uShrink.value = clamp(Math.abs(velocity) * 0.5 / 10, 0, 1) * 0.5;

    composer.render(dt);
    requestAnimationFrame(frame);
  }

  // first frame, then report ready
  requestAnimationFrame((now) => {
    last = now;
    frame(now);
    onReady();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { running = false; } else if (!running) { running = true; last = performance.now(); requestAnimationFrame(frame); }
  });

  return {
    startHoverTransition, stopHoverTransition,
    setDim(v) { dimTarget = clamp(v, 0, 1); },
    audioStore: () => audioStore,
    debug: { get progress() { return fract(-smoothU / scrollRange); }, get hover() { return buttonHoverProgress; }, mouse },
  };
}
