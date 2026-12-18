import * as THREE from 'three';
import { TUNING } from './config.js';
import { gfx } from './state.js';
import { camera, renderer, scene } from './scene.js';

// ===== SECTION: EFFECTS (sparks, impact flash, dust) =====
// Two pooled point systems built once on first use (never per frame): additive sparks (HDR colours, so they bloom on
// High; also carries the short impact flash) and soft dust puffs (normal blending). Every particle lives in fixed
// typed arrays; spawning reuses the oldest slot, updating writes the arrays in place. Low graphics uses fewer sparks.
// API: emitSparks, emitFlash, emitDust, updateEffects(dt), resetEffects().
const FX = { built: false, sp: null, du: null };

const VERT = /* glsl */`
  attribute float aSize;
  attribute vec4 aCol;
  uniform float uScale;
  varying vec4 vCol;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aSize * uScale / max(0.1, -mv.z);
    vCol = aCol;
  }`;
const FRAG_SPARK = /* glsl */`
  varying vec4 vCol;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float a = smoothstep(0.5, 0.0, length(d));
    gl_FragColor = vec4(vCol.rgb * vCol.a * a, 1.0);
  }`;
const FRAG_DUST = /* glsl */`
  varying vec4 vCol;
  void main() {
    vec2 d = gl_PointCoord - 0.5;
    float a = smoothstep(0.5, 0.1, length(d));
    gl_FragColor = vec4(vCol.rgb, vCol.a * a);
  }`;

function makePool(n, additive) {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 4), size = new Float32Array(n);
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aCol', new THREE.BufferAttribute(col, 4).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 600 } }, vertexShader: VERT, fragmentShader: additive ? FRAG_SPARK : FRAG_DUST,
    transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = 3;
  pts.name = additive ? 'fx_sparks' : 'fx_dust';
  scene.add(pts);
  return {
    n, pts, geo, mat, pos, col, size, next: 0, alive: 0,
    vel: new Float32Array(n * 3), life: new Float32Array(n), max: new Float32Array(n), gy: new Float32Array(n),
    s0: new Float32Array(n), s1: new Float32Array(n), kind: new Uint8Array(n), base: new Float32Array(n * 3),
  };
}
function ensure() {
  if (FX.built) return;
  FX.built = true;
  FX.sp = makePool(TUNING.crash.sparksHigh, true);
  FX.du = makePool(64, false);
}
function slot(P) {
  const lim = P === FX.sp ? (gfx.low ? TUNING.crash.sparksLow : P.n) : P.n;
  const i = P.next % lim;
  P.next = (i + 1) % lim;
  return i;
}

// count sparks from (x, y, z) thrown mostly along (dx, dz) at about `speed` m/s; groundY: where they bounce.
function emitSparks(x, y, z, dx, dz, speed, count, groundY = y - 0.3) {
  ensure();
  const P = FX.sp, dl = Math.hypot(dx, dz) || 1;
  dx /= dl; dz /= dl;
  for (let k = 0; k < count; k++) {
    const i = slot(P), a = (Math.random() - 0.5) * 1.6, sp = speed * (0.35 + Math.random() * 0.8);
    const ca = Math.cos(a), sa = Math.sin(a);
    P.pos[i * 3] = x + (Math.random() - 0.5) * 0.2; P.pos[i * 3 + 1] = y; P.pos[i * 3 + 2] = z + (Math.random() - 0.5) * 0.2;
    P.vel[i * 3] = (dx * ca - dz * sa) * sp; P.vel[i * 3 + 1] = 0.6 + Math.random() * 2.6; P.vel[i * 3 + 2] = (dx * sa + dz * ca) * sp;
    P.max[i] = P.life[i] = 0.22 + Math.random() * 0.42;
    P.gy[i] = groundY;
    P.s0[i] = 0.05 + Math.random() * 0.05; P.s1[i] = 0.02;
    P.kind[i] = 0;
  }
}
// A short bright flash at the contact point (not a blast: small and gone in a tenth of a second).
function emitFlash(x, y, z, size = 1) {
  ensure();
  const P = FX.sp, i = slot(P);
  P.pos[i * 3] = x; P.pos[i * 3 + 1] = y; P.pos[i * 3 + 2] = z;
  P.vel[i * 3] = P.vel[i * 3 + 1] = P.vel[i * 3 + 2] = 0;
  P.max[i] = P.life[i] = 0.11;
  P.gy[i] = -1e9;
  P.s0[i] = 0.9 * size; P.s1[i] = 1.4 * size;
  P.kind[i] = 1;
}
// count soft puffs of colour (r, g, b) around (x, y, z), growing to about `size` metres.
function emitDust(x, y, z, count, size = 1.6, r = 0.55, g = 0.5, b = 0.42, drift = 0.6) {
  ensure();
  const P = FX.du;
  for (let k = 0; k < count; k++) {
    const i = slot(P);
    P.pos[i * 3] = x + (Math.random() - 0.5) * 0.6; P.pos[i * 3 + 1] = y + Math.random() * 0.2; P.pos[i * 3 + 2] = z + (Math.random() - 0.5) * 0.6;
    const a = Math.random() * 6.283;
    P.vel[i * 3] = Math.cos(a) * drift * Math.random(); P.vel[i * 3 + 1] = 0.25 + Math.random() * 0.35; P.vel[i * 3 + 2] = Math.sin(a) * drift * Math.random();
    P.max[i] = P.life[i] = 1.1 + Math.random() * 0.9;
    P.s0[i] = size * 0.25; P.s1[i] = size * (0.8 + Math.random() * 0.5);
    const v = 0.9 + Math.random() * 0.2;
    P.base[i * 3] = r * v; P.base[i * 3 + 1] = g * v; P.base[i * 3 + 2] = b * v;
    P.kind[i] = 2;
  }
}

function stepPool(P, dt) {
  let alive = 0;
  for (let i = 0; i < P.n; i++) {
    if (P.life[i] <= 0) { if (P.size[i] !== 0) P.size[i] = 0; continue; }
    P.life[i] -= dt;
    if (P.life[i] <= 0) { P.size[i] = 0; P.col[i * 4 + 3] = 0; continue; }
    alive++;
    const u = 1 - P.life[i] / P.max[i];       // 0 -> 1 over the life
    const k = P.kind[i];
    const i3 = i * 3;
    if (k === 0) {                             // spark: gravity, bounce off the ground, cools white -> orange -> red
      P.vel[i3 + 1] -= 9.8 * dt;
      P.pos[i3] += P.vel[i3] * dt; P.pos[i3 + 1] += P.vel[i3 + 1] * dt; P.pos[i3 + 2] += P.vel[i3 + 2] * dt;
      if (P.pos[i3 + 1] < P.gy[i]) { P.pos[i3 + 1] = P.gy[i]; P.vel[i3 + 1] *= -0.3; P.vel[i3] *= 0.6; P.vel[i3 + 2] *= 0.6; }
      const hot = 1 - u;
      P.col[i * 4] = 3.2 * hot + 0.9; P.col[i * 4 + 1] = 2.2 * hot * hot + 0.25; P.col[i * 4 + 2] = 1.2 * hot * hot * hot + 0.05;
      P.col[i * 4 + 3] = 1 - u * u;
      P.size[i] = P.s0[i] + (P.s1[i] - P.s0[i]) * u;
    } else if (k === 1) {                      // flash
      P.col[i * 4] = 4; P.col[i * 4 + 1] = 3.4; P.col[i * 4 + 2] = 2.4; P.col[i * 4 + 3] = (1 - u) * (1 - u);
      P.size[i] = P.s0[i] + (P.s1[i] - P.s0[i]) * u;
    } else {                                   // dust: drifts up, slows, grows, fades
      const damp = Math.exp(-1.6 * dt);
      P.vel[i3] *= damp; P.vel[i3 + 2] *= damp; P.vel[i3 + 1] *= damp;
      P.pos[i3] += P.vel[i3] * dt; P.pos[i3 + 1] += P.vel[i3 + 1] * dt; P.pos[i3 + 2] += P.vel[i3 + 2] * dt;
      P.col[i * 4] = P.base[i3]; P.col[i * 4 + 1] = P.base[i3 + 1]; P.col[i * 4 + 2] = P.base[i3 + 2];
      P.col[i * 4 + 3] = 0.42 * Math.min(1, u * 6) * (1 - u);
      P.size[i] = P.s0[i] + (P.s1[i] - P.s0[i]) * Math.sqrt(u);
    }
  }
  if (alive || P.alive) {
    P.geo.attributes.position.needsUpdate = true;
    P.geo.attributes.aCol.needsUpdate = true;
    P.geo.attributes.aSize.needsUpdate = true;
  }
  P.alive = alive;
  P.pts.visible = alive > 0;
}

function updateEffects(dt) {
  if (!FX.built) return;
  const scale = renderer.domElement.height / (2 * Math.tan((camera.fov * Math.PI) / 360));
  FX.sp.mat.uniforms.uScale.value = scale;
  FX.du.mat.uniforms.uScale.value = scale;
  if (dt <= 0) return;
  stepPool(FX.sp, dt);
  stepPool(FX.du, dt);
}

function resetEffects() {
  if (!FX.built) return;
  for (const P of [FX.sp, FX.du]) { P.life.fill(0); P.size.fill(0); P.geo.attributes.aSize.needsUpdate = true; P.pts.visible = false; P.alive = 0; }
}

export { emitDust, emitFlash, emitSparks, resetEffects, updateEffects };
