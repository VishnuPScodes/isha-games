import * as THREE from 'three';

// ===== SECTION: UTIL/RNG/NOISE =====
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
const approach = (v, target, maxDelta) => (v < target ? Math.min(v + maxDelta, target) : Math.max(v - maxDelta, target));
const damp = (rate, dt) => 1 - Math.exp(-rate * dt);   // frame-rate independent smoothing factor
function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
const DEG = Math.PI / 180;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Integer lattice hash -> [0, 1)
function hash2i(ix, iz, seed) {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iz | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// Value noise with quintic fade (C2 continuous) -> [-1, 1]
function valueNoise2(x, z, seed) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash2i(ix, iz, seed), b = hash2i(ix + 1, iz, seed);
  const c = hash2i(ix, iz + 1, seed), d = hash2i(ix + 1, iz + 1, seed);
  return (a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz) * 2 - 1;
}

function fbm2(x, z, seed, octaves) {
  let sum = 0, amp = 1, norm = 0, f = 1;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise2(x * f + o * 17.13, z * f - o * 9.71, seed + o * 101);
    norm += amp; amp *= 0.5; f *= 2.03;
  }
  return sum / norm;
}

// Ridged multifractal -> roughly [0, 1], sharp crests (mountains)
function ridged2(x, z, seed, octaves) {
  let sum = 0, amp = 1, norm = 0, f = 1, weight = 1;
  for (let o = 0; o < octaves; o++) {
    let n = 1 - Math.abs(valueNoise2(x * f + o * 31.7, z * f + o * 12.9, seed + o * 131));
    n *= n;
    const w = clamp(weight, 0, 1);
    sum += n * amp * w;
    norm += amp;
    weight = n * 1.6;
    amp *= 0.5; f *= 2.0;
  }
  return sum / norm;
}

const _tmpColor = new THREE.Color();
function hexToLinear(hex) {
  _tmpColor.setHex(hex);   // ColorManagement converts sRGB hex -> linear working space
  return [_tmpColor.r, _tmpColor.g, _tmpColor.b];
}
const formatKm = (n) => Math.round(n).toLocaleString('en-GB');

function withTimeout(promise, ms) {
  let timer;
  const t = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
}

const CROP_COLOUR = hexToLinear(0xc2b56a);
const SNOW_COLOUR = hexToLinear(0xeef2f6);
const SHORE_COLOUR = hexToLinear(0x9c9478);

// DOM lookup (moved from HUD so every module can use it).
const $ = (id) => document.getElementById(id);

export { $, CROP_COLOUR, DEG, SHORE_COLOUR, SNOW_COLOUR, approach, clamp, damp, fbm2, formatKm, hash2i, hexToLinear, lerp, mulberry32, ridged2, smoothstep, valueNoise2, withTimeout, wrapAngle };
