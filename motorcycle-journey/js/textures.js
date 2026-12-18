import * as THREE from 'three';
import { renderer } from './scene.js';
import { clamp, hash2i, lerp, smoothstep } from './util.js';

// ===== SECTION: TEXTURES (M5) =====
// Procedural surface textures, generated in code on first use (no image files). All are stored as linear data
// (no sRGB decode) and act as multipliers on the vertex colours, so the per-leg / per-landscape colours stay in charge:
//   road:   asphalt brightness (u across the whole road cross-section, v along it), roughness (G) and a normal map.
//           Region means are ROAD_TEX_MEAN, so vertex colour = wanted colour / ROAD_TEX_MEAN.
//   detail: RGB tiling ground detail. R grass, G soil / sand grain, B rock cracks (sampled a second time at a
//           large scale for macro variation).
//           Each channel has mean ~0.5; terrain.js blends them by ground type and fades them with distance.
// Every texture has mipmaps and anisotropic filtering.
const ROAD_TEX_WIDTH = 14.4;     // metres across that u 0..1 covers (road + shoulders + verge blend, centred)
const ROAD_TEX_LEN = 24;         // metres along the road per texture repeat
const ROAD_TEX_MEAN = 0.7;
const TEX = { road: null, roadRough: null, roadNormal: null, detail: null };

// Tileable value noise: lattice wraps with period (px, py) cells.
function tnoise(x, y, px, py, seed) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const x0 = ((ix % px) + px) % px, x1 = (x0 + 1) % px, y0 = ((iy % py) + py) % py, y1 = (y0 + 1) % py;
  const a = hash2i(x0, y0, seed), b = hash2i(x1, y0, seed), c = hash2i(x0, y1, seed), d = hash2i(x1, y1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;   // 0..1
}
function tfbm(x, y, px, py, seed, oct) {
  let s = 0, a = 0.5, n = 0;
  for (let o = 0; o < oct; o++) { s += a * tnoise(x, y, px, py, seed + o * 31); n += a; a *= 0.5; x *= 2; y *= 2; px *= 2; py *= 2; }
  return s / n;
}

// Patched repairs: a few rectangles per road texture tile (metres). Shared with the bike (M6), which feels them.
let _patches = null;
function roadPatches() {
  if (_patches) return _patches;
  _patches = [];
  for (let i = 0; i < 4; i++) {
    const r = (k) => hash2i(i, k, 7101);
    const lat = lerp(-3.4, 3.4, r(1)), len = lerp(1.2, 5.5, r(2)), wid = lerp(0.8, 2.6, r(3));
    _patches.push({ lat0: lat - wid / 2, lat1: lat + wid / 2, v0: r(4) * ROAD_TEX_LEN, len, tone: lerp(0.8, 0.9, r(5)) });
  }
  return _patches;
}
// Is the road point (s, lat) on a patched repair? The texture's v runs s / ROAD_TEX_LEN and the canvas is flipped
// (flipY), so a canvas row at vm metres is at ROAD_TEX_LEN - vm along the tile.
function onRoadPatch(s, lat) {
  const ps = roadPatches();
  const d = s - Math.floor(s / ROAD_TEX_LEN) * ROAD_TEX_LEN;
  const vm = ROAD_TEX_LEN - d;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    if (lat <= p.lat0 || lat >= p.lat1) continue;
    let dv = vm - p.v0; dv -= Math.floor(dv / ROAD_TEX_LEN) * ROAD_TEX_LEN;
    if (dv < p.len) return true;
  }
  return false;
}

function finish(tex, wrapS) {
  tex.wrapS = wrapS ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  tex.needsUpdate = true;
  return tex;
}
function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

// ---- road: brightness, height (-> normal map) and roughness for one 14.4 m × 24 m tile ----
function buildRoadTextures() {
  const W = 512, H = 1024;
  const mPerU = ROAD_TEX_WIDTH / W, mPerV = ROAD_TEX_LEN / H;
  const bright = new Float32Array(W * H), height = new Float32Array(W * H), rough = new Float32Array(W * H);
  const half = ROAD_TEX_WIDTH / 2;
  // patched repairs: a few rectangles per tile (in metres)
  const patches = roadPatches();
  // sealed cracks: wandering thin lines (lateral position as a function of along-distance)
  const cracks = [];
  for (let i = 0; i < 3; i++) cracks.push({ lat: lerp(-3, 3, hash2i(i, 1, 7203)), v0: hash2i(i, 2, 7203) * ROAD_TEX_LEN, len: lerp(3, 9, hash2i(i, 3, 7203)), seed: 7210 + i });
  for (let y = 0; y < H; y++) {
    const vm = y * mPerV, fy = y / H;
    for (let x = 0; x < W; x++) {
      const lat = x * mPerU - half, al = Math.abs(lat), fx = x / W, i = y * W + x;
      const grainHi = hash2i(x, y, 911), grainLo = tnoise(fx * 128, fy * 128 * (H / W), 128, 256, 913);
      const mottle = tfbm(fx * 8, fy * 13, 8, 13, 917, 3);              // ~1.8 m blotches, integer periods so v tiles
      const edgeWob = (tnoise(fy * 90, 3.3, 90, 4, 921) - 0.5) * 0.35;
      let b, h, r;
      if (al < 4 + edgeWob) {
        // asphalt: aggregate grain, mottling, polished tyre tracks in each wheel path, a darker oil line
        b = 0.92 + (grainHi - 0.5) * 0.22 + (grainLo - 0.5) * 0.16 + (mottle - 0.5) * 0.22;
        if (grainHi > 0.985) b += 0.25;               // light stones
        else if (grainHi < 0.012) b -= 0.25;          // pits
        h = grainHi * 0.6 + grainLo * 0.4;
        r = 0.88 + (grainLo - 0.5) * 0.12;
        const laneC = al - 2.0;                        // lane centre at |lat| = 2
        const track = Math.exp(-((Math.abs(laneC) - 0.78) ** 2) / 0.07) * (0.7 + 0.3 * tnoise(fy * 24, 1.7, 24, 4, 931));
        b -= track * 0.13; r -= track * 0.2; h = lerp(h, 0.45, track * 0.6);
        const oil = Math.exp(-(laneC * laneC) / 0.05) * 0.1 * tnoise(fy * 60, 5.1, 60, 4, 933);
        b -= oil; r -= oil * 0.8;
        for (const p of patches) {
          let dv = vm - p.v0; dv -= Math.floor(dv / ROAD_TEX_LEN) * ROAD_TEX_LEN;
          if (lat > p.lat0 && lat < p.lat1 && dv < p.len) {
            b = b * p.tone + 0.02 * (grainHi - 0.5);
            r = 0.95; h = 0.5 + grainHi * 0.3;
            const e = Math.min(lat - p.lat0, p.lat1 - lat, dv, p.len - dv);
            if (e < 0.05) { b -= 0.12; h -= 0.3; }        // sealed seam
          }
        }
        for (const c of cracks) {
          let dv = vm - c.v0; dv -= Math.floor(dv / ROAD_TEX_LEN) * ROAD_TEX_LEN;
          if (dv < c.len) {
            const cl = c.lat + (tnoise(dv * 0.9, 0.5, 64, 4, c.seed) - 0.5) * 1.4;
            const d = Math.abs(lat - cl);
            if (d < 0.035) { b -= 0.2 * (1 - d / 0.035); h -= 0.4; r -= 0.1; }
          }
        }
        // crumbling edge: lighter and rougher towards the shoulder
        const ed = smoothstep(3.55, 4.05 + edgeWob, al);
        b += ed * 0.1 * grainHi; r += ed * 0.06;
      } else if (al < 5.2) {
        // shoulder: chip seal / gravel, lighter grain, rough
        b = 0.86 + (grainHi - 0.5) * 0.36 + (mottle - 0.5) * 0.25;
        h = grainHi;
        r = 0.97;
      } else {
        // verge blend: dirt with tufts (vertex colours fade from shoulder to verge colour)
        const tuft = tfbm(fx * 160, fy * 320, 160, 320, 941, 2);
        b = 0.9 + (tuft - 0.5) * 0.5 + (grainHi - 0.5) * 0.18 + (mottle - 0.5) * 0.2;
        h = tuft;
        r = 1;
      }
      bright[i] = clamp(b * ROAD_TEX_MEAN / 0.92, 0, 1);
      height[i] = h;
      rough[i] = clamp(r, 0.4, 1);
    }
  }
  // pack canvases
  const cB = canvasOf(W, H), cR = canvasOf(W, H), cN = canvasOf(W, H);
  const iB = cB.getContext('2d').createImageData(W, H), iR = cR.getContext('2d').createImageData(W, H), iN = cN.getContext('2d').createImageData(W, H);
  const strength = 2.2;
  for (let y = 0; y < H; y++) {
    const yu = (y + H - 1) % H, yd = (y + 1) % H;
    for (let x = 0; x < W; x++) {
      const i = y * W + x, o = i * 4;
      const v = Math.round(bright[i] * 255);
      iB.data[o] = iB.data[o + 1] = iB.data[o + 2] = v; iB.data[o + 3] = 255;
      const rv = Math.round(rough[i] * 255);
      iR.data[o] = rv; iR.data[o + 1] = rv; iR.data[o + 2] = 0; iR.data[o + 3] = 255;
      const xl = Math.max(0, x - 1), xr = Math.min(W - 1, x + 1);
      let nx = (height[y * W + xl] - height[y * W + xr]) * strength, ny = (height[yd * W + x] - height[yu * W + x]) * strength, nz = 1;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= inv; ny *= inv; nz *= inv;
      iN.data[o] = Math.round((nx * 0.5 + 0.5) * 255); iN.data[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      iN.data[o + 2] = Math.round((nz * 0.5 + 0.5) * 255); iN.data[o + 3] = 255;
    }
  }
  cB.getContext('2d').putImageData(iB, 0, 0);
  cR.getContext('2d').putImageData(iR, 0, 0);
  cN.getContext('2d').putImageData(iN, 0, 0);
  TEX.road = finish(new THREE.CanvasTexture(cB), false);
  TEX.roadRough = finish(new THREE.CanvasTexture(cR), false);
  TEX.roadNormal = finish(new THREE.CanvasTexture(cN), false);
}

// ---- ground detail: four tileable channels, mean ~0.5 each ----
function buildDetailTexture() {
  const N = 512, c = canvasOf(N, N), ctx = c.getContext('2d'), img = ctx.createImageData(N, N), d = img.data;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N, o = (y * N + x) * 4;
      const fine = hash2i(x, y, 1301);
      // grass: clumps + blade streaks (stretched noise) + dark gaps between clumps
      const clump = tfbm(u * 24, v * 24, 24, 24, 1303, 3);
      const blades = tnoise(u * 256, v * 64, 256, 64, 1305);
      const grass = clamp(0.5 + (clump - 0.5) * 0.9 + (blades - 0.5) * 0.35 + (fine - 0.5) * 0.18, 0, 1);
      // soil / sand: grain, pebbles, faint ripples
      const grain = tnoise(u * 128, v * 128, 128, 128, 1311);
      const peb = tnoise(u * 40, v * 40, 40, 40, 1313);
      const ripple = Math.sin((u * 6 + tnoise(u * 8, v * 8, 8, 8, 1315) * 0.6) * Math.PI * 2 * 3) * 0.06;
      let soil = 0.5 + (grain - 0.5) * 0.4 + (fine - 0.5) * 0.25 + ripple;
      if (peb > 0.78) soil += (peb - 0.78) * 1.6;
      // rock: ridged cracks and strata
      const rn = tfbm(u * 12, v * 12, 12, 12, 1321, 4);
      const crack = 1 - Math.abs(rn - 0.5) * 2;
      const strata = Math.sin((v * 10 + rn * 1.5) * Math.PI * 2) * 0.08;
      const rock = clamp(0.58 - Math.pow(crack, 8) * 0.55 + strata + (fine - 0.5) * 0.15 + (tnoise(u * 48, v * 48, 48, 48, 1323) - 0.5) * 0.25, 0, 1);
      d[o] = Math.round(grass * 255);
      d[o + 1] = Math.round(clamp(soil, 0, 1) * 255);
      d[o + 2] = Math.round(rock * 255);
      d[o + 3] = 255;   // alpha stays opaque (canvas premultiplies, which would crush the colour channels)
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  TEX.detail = finish(tex, true);
}

function getRoadTextures() {
  if (!TEX.road) buildRoadTextures();
  return TEX;
}
function getDetailTexture() {
  if (!TEX.detail) buildDetailTexture();
  return TEX.detail;
}

export { ROAD_TEX_LEN, ROAD_TEX_MEAN, ROAD_TEX_WIDTH, getDetailTexture, getRoadTextures, onRoadPatch };
