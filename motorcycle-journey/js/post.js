import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { TUNING } from './config.js';
import { clamp } from './util.js';
import { gfx } from './state.js';
import { atmo, camera, renderer, scene } from './scene.js';

// ===== SECTION: POST-PROCESSING (M5) =====
// High graphics: RenderPass (MSAA, half-float, linear HDR) -> UnrealBloomPass (quarter resolution, low strength)
// -> grade pass (colour gain, saturation, contrast, vignette, speed vignette and faint radial streaks at very high
// speed) -> OutputPass (tone mapping + sRGB, same as the direct path). Low graphics: plain renderer.render.
// renderFrame() is the only render entry point (main loop and photo capture), so photos capture the final image.
//
// Fog note: rendered directly to the screen, three mixes fog after tone mapping, in display space. In the composer
// it mixes in linear space and the OutputPass tone-maps the result, which would turn the horizon pale. So for the
// composer the fog colour is replaced, for the duration of the render, by the colour that the ACES curve maps back
// to the original display colour: the horizon and fully fogged terrain look the same on Low and High.
const P = {
  composer: null, renderPass: null, bloom: null, grade: null, output: null,
  w: 0, h: 0, pr: 0, speed: 0, time: 0, failed: false,
};
const _rawFog = new THREE.Color();
const _sz = new THREE.Vector2();

// Some GPUs (notably Apple silicon with half-float targets) produce Inf/NaN for very bright pixels (sun glow,
// specular highlights). Bloom then smears that one bad pixel over the whole frame and the screen flashes black.
// This pass runs right after the scene render and replaces non-finite values and clamps extreme HDR values.
const SanitizeShader = {
  uniforms: { tDiffuse: { value: null }, uMax: { value: 64.0 } },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float uMax;
    varying vec2 vUv;
    float fin(float v) { return (v != v || v > 1e30 || v < -1e30) ? 0.0 : v; }
    void main() {
      vec4 t = texture2D(tDiffuse, vUv);
      vec3 c = vec3(fin(t.r), fin(t.g), fin(t.b));
      gl_FragColor = vec4(clamp(c, 0.0, uMax), 1.0);
    }`,
};

const GradeShader = {
  uniforms: {
    tDiffuse: { value: null }, uGain: { value: new THREE.Vector3(1, 1, 1) }, uSat: { value: 1 }, uContrast: { value: 1 },
    uVig: { value: 0.3 }, uSpeed: { value: 0 }, uStreak: { value: 0 }, uAspect: { value: 1 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform vec3 uGain;
    uniform float uSat;
    uniform float uContrast;
    uniform float uVig;
    uniform float uSpeed;
    uniform float uStreak;
    uniform float uAspect;
    varying vec2 vUv;
    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec3 col = tex.rgb;
      vec2 c = vUv - 0.5;
      float r = length(c * vec2(uAspect, 1.0)) / max(uAspect, 1.0);
      if (uStreak > 0.001) {
        // faint radial smear towards the edges at very high speed (three taps)
        float e = smoothstep(0.18, 0.62, r) * uStreak;
        vec3 acc = col;
        acc += texture2D(tDiffuse, vUv - c * 0.010 * e).rgb;
        acc += texture2D(tDiffuse, vUv - c * 0.020 * e).rgb;
        acc += texture2D(tDiffuse, vUv - c * 0.030 * e).rgb;
        col = mix(col, acc * 0.25, min(1.0, e * 1.6));
      }
      float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = max(mix(vec3(l), col, uSat), 0.0) * uGain;
      col = pow(col / 0.18, vec3(uContrast)) * 0.18;           // contrast around mid grey (scene-linear)
      float vig = smoothstep(0.85, 0.25, r * (1.0 + uSpeed * 0.35));
      col *= mix(1.0, vig, uVig + uSpeed);
      if (col.r != col.r || col.g != col.g || col.b != col.b) col = vec3(0.0);
      gl_FragColor = vec4(max(col, 0.0), tex.a);
    }`,
};

function ensurePost() {
  if (P.composer || P.failed) return !!P.composer;
  try {
    const T = TUNING.post;
    const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: renderer.capabilities.isWebGL2 ? T.msaa : 0 });
    P.composer = new EffectComposer(renderer, rt);
    P.composer.renderTarget1.samples = 0;       // the RenderPass draws into renderTarget2 (readBuffer); only it needs MSAA
    P.renderPass = new RenderPass(scene, camera);
    P.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.2, T.bloomRadius, T.bloomThreshold);
    const bloomSetSize = P.bloom.setSize.bind(P.bloom);
    P.bloom.setSize = (w, h) => bloomSetSize(Math.max(2, w * 0.5), Math.max(2, h * 0.5));   // its chain starts at 1/4 res
    P.grade = new ShaderPass(GradeShader);
    P.output = new OutputPass();
    P.sanitize = new ShaderPass(SanitizeShader);
    P.composer.addPass(P.renderPass);
    P.composer.addPass(P.sanitize);
    P.composer.addPass(P.bloom);
    P.composer.addPass(P.grade);
    P.composer.addPass(P.output);
    syncSize(true);
  } catch (e) {
    console.warn('Post-processing unavailable, rendering directly', e);
    P.failed = true;
    P.composer = null;
  }
  return !!P.composer;
}

function syncSize(force) {
  renderer.getSize(_sz);
  const pr = Math.min(renderer.getPixelRatio(), TUNING.post.maxPixelRatio);
  if (!force && _sz.x === P.w && _sz.y === P.h && pr === P.pr) return;
  P.w = _sz.x; P.h = _sz.y; P.pr = pr;
  P.composer.setPixelRatio(pr);
  P.composer.setSize(P.w, P.h);
  P.grade.uniforms.uAspect.value = P.w / Math.max(1, P.h);
}

// ---- inverse of three's ACES filmic curve (tonemapping_pars_fragment, r160) ----
const ACES_IN = new THREE.Matrix3().set(0.59719, 0.35458, 0.04823, 0.07600, 0.90834, 0.01566, 0.02840, 0.13383, 0.83777);
const ACES_OUT = new THREE.Matrix3().set(1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602);
const ACES_IN_INV = ACES_IN.clone().invert(), ACES_OUT_INV = ACES_OUT.clone().invert();
const _v = new THREE.Vector3();
function rrtInverse(a) {
  // solve a = (v² + 0.0245786 v - 0.000090537) / (0.983729 v² + 0.432951 v + 0.238081) for v >= 0
  const A = 0.983729 * a - 1, B = 0.432951 * a - 0.0245786, C = 0.238081 * a + 0.000090537;
  if (Math.abs(A) < 1e-6) return Math.max(0, -C / B);
  const D = Math.max(0, B * B - 4 * A * C);
  return Math.max(0, (-B - Math.sqrt(D)) / (2 * A));
}
// display-referred linear colour -> scene-linear colour that ACES (at the current exposure) maps onto it
function inverseToneMap(c) {
  _v.set(clamp(c.r, 1e-4, 0.97), clamp(c.g, 1e-4, 0.97), clamp(c.b, 1e-4, 0.97)).applyMatrix3(ACES_OUT_INV);
  _v.set(rrtInverse(Math.max(1e-5, _v.x)), rrtInverse(Math.max(1e-5, _v.y)), rrtInverse(Math.max(1e-5, _v.z))).applyMatrix3(ACES_IN_INV);
  const k = 0.6 / Math.max(0.05, renderer.toneMappingExposure);
  c.setRGB(Math.max(0, _v.x * k), Math.max(0, _v.y * k), Math.max(0, _v.z * k));
}

// 0..1 speed fraction from the camera (drives the speed vignette and streaks)
function setPostSpeed(k) { P.speed = clamp(k, 0, 1); }

function renderFrame() {
  if (gfx.low || renderer.toneMapping !== THREE.ACESFilmicToneMapping || !ensurePost()) {
    renderer.render(scene, camera);
    return;
  }
  syncSize(false);
  const T = TUNING.post, tod = atmo.tod;
  P.bloom.strength = tod.bloom ?? 0.2;
  const g = tod.grade || [1, 1, 1], u = P.grade.uniforms;
  u.uGain.value.set(g[0], g[1], g[2]);
  u.uSat.value = tod.sat ?? 1;
  u.uContrast.value = tod.contrast ?? 1;
  u.uVig.value = T.vignette;
  const fast = Math.pow(P.speed, 3);
  u.uSpeed.value = T.speedVignette * fast;
  u.uStreak.value = T.streaks * Math.max(0, (P.speed - 0.8) / 0.2);       // only near top speed
  const fog = scene.fog;
  _rawFog.copy(fog.color);
  inverseToneMap(fog.color);
  try {
    P.composer.render();
  } finally {
    fog.color.copy(_rawFog);
  }
}

export { renderFrame, setPostSpeed };
