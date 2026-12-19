import * as THREE from 'three';
import { TUNING } from './config.js';
import { hash2i, smoothstep, valueNoise2 } from './util.js';
import { gfx, world } from './state.js';
import { renderer, skyUniforms } from './scene.js';
import { makeSample, onBridge } from './road.js';
import { blendLand, evalTerrain, landscapeAt, makeLandParams } from './terrain.js';
import { barrierAt } from './roadside.js';
import { getLegMarkers } from './factmarkers.js';
import { CAM, SOFT, SOLID, addCircle, contactCircle, removeOwner } from './collide.js';

// ===== SECTION: SAVE SOIL FLAGS AND BANNERS =====
// Save Soil flags, billboards, cross-road banners and bunting along every leg, in the movement's emblem style: a
// leaf-green disc with a deep-navy outer ring and a thin white gap, "SAVE" in white over "SOIL" in navy, in very bold
// condensed capitals (drawn on canvas with system condensed fonts; see drawEmblem).
//   - flag poles with a waving flag, alone or in rows of 3-5 (town and village entrances, near stops);
//   - billboards on two legs, set back from the road and angled towards the approaching rider;
//   - cross-road banners strung between two poles (cloth bottom BN.crossClear above the road, >= 5.5 m) in towns
//     and villages and before each stop;
//   - bunting (green / white / navy pennants, some with a mini emblem) strung across the road in towns and villages.
// Built per chunk by buildChunkBanners(chunk) from buildChunkScenery (after the roadside and the fact markers, so
// their collision shapes are already registered); deterministic from global s grids and the leg seed; meshes go into
// chunk.group and are disposed with it. Geometry, textures and materials are shared and built once (prepareBanners,
// from init; or lazily). Density: more in towns, villages and the last stretch before a stop, sparse in open country,
// sparser in the desert, none on or near bridges, never in the road, never in the stop area. Every spot is checked
// against collision shapes (buildings, trees, posts, walls, cairns), landmark footprints, fact markers, the barrier
// map, rivers, the lake and steep drops.
// Poles and billboard legs are solid (collide.js circles, owner = the chunk: crash / bump / scrape rules apply); cloth
// is not. Flags and banner cloth wave in the vertex shader (time = the sky's uTime; no per-frame work here). Low
// graphics: fewer items, static cloth, no cloth shadows.
const BN = {
  grid: 40,                 // candidate spacing along the road (m), global grid s = grid * k + gridOff
  gridOff: 17,
  pTown: 0.42, pVillage: 0.3, pNearStop: 0.38, pOpen: 0.055,   // chance of an item per candidate
  desertScale: 0.55,        // × chance where the landscape is desert
  lowScale: 0.55,           // × chance on Low graphics
  nearStop: 700,            // the last metres before a stop count as "near the stop"
  stopClearBefore: 75, stopClearAfter: 170,   // nothing in the stop area itself (stop props, parking)
  bridgeMargin: 25,
  villageFrom: 0.12,        // house density × village noise above this = a village
  billboardGrid: 360, billboardOff: 191,
  pBillboard: 0.36, pBillboardTown: 0.22,
  poleLat: 1.4,             // flag pole: metres beyond the road edge (road edge = width / 2 + shoulder)
  crossLat: 1.0,            // cross-road banner / bunting poles: metres beyond the road edge
  crossClear: 5.7,          // cloth bottom above the road (m): high enough to ride under (>= 5.5)
  crossHeight: 1.25,        // banner cloth height (m)
  buntingTop: 6.9, buntingSag: 0.75, pennantGap: 0.85,   // bunting line height at the poles, sag, pennant spacing
  flagW: 1.85, flagH: 1.12, flagPole: [5.6, 6.6],
  boardW: 6.2, boardH: 3.1, boardBottom: 2.6, boardSet: [4.2, 6.5], boardAngleDeg: 24,
  waveAmp: 0.16, waveK: 6.5, waveSpeed: 3.2,              // flags; cross banners use bannerAmp
  bannerAmp: 0.06,
  clearR: 0.7,              // pole clearance radius against other shapes (m)
  markerClear: 12,          // metres from a fact marker
};
const NAVY = '#14148c', GREEN = '#6ba43a', WHITE = '#ffffff';

const BA = { assets: null };
const _bLand = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null };
const _bLp = makeLandParams();
const _bEv = { h: 0, d: 0, s: 0, lat: 0, roadY: 0, river: 0 };
const _bS = makeSample();
const _bHit = { hit: false, nx: 0, nz: 0, depth: 0, shape: null };
const _bM = new THREE.Matrix4(), _bQ = new THREE.Quaternion(), _bE = new THREE.Euler(0, 0, 0, 'YXZ');
const _bP = new THREE.Vector3(), _bV = new THREE.Vector3();

// ---------- canvas art ----------
const CONDENSED = "Impact, Haettenschweiler, 'Arial Narrow Bold', 'Arial Narrow', Oswald, 'Roboto Condensed', 'Helvetica Neue', sans-serif";
const SANS = "'Helvetica Neue', 'Segoe UI', Arial, sans-serif";
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return t;
}
// Text fitted to a box: cap height capH, squeezed horizontally (never stretched) to maxW. align: 'left' | 'center'.
function fitText(g, text, x, baseY, maxW, capH, font, colour, align) {
  g.save();
  g.font = `900 100px ${font}`;
  g.textAlign = align; g.textBaseline = 'alphabetic';
  const m = g.measureText(text);
  const asc = m.actualBoundingBoxAscent > 0 ? m.actualBoundingBoxAscent : 72;
  const sy = capH / asc, sx = Math.min(sy, maxW / Math.max(1, m.width));
  g.translate(x, baseY);
  g.scale(sx, sy);
  g.fillStyle = colour;
  g.fillText(text, 0, 0);
  g.restore();
}
// Fills the width exactly (squeezed or stretched): the emblem's two stacked words.
function fillText(g, text, x, baseY, w, capH, colour) {
  g.save();
  g.font = `900 100px ${CONDENSED}`;
  g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  const m = g.measureText(text);
  const asc = m.actualBoundingBoxAscent > 0 ? m.actualBoundingBoxAscent : 72;
  g.translate(x, baseY);
  g.scale(w / Math.max(1, m.width), capH / asc);
  g.fillStyle = colour;
  g.fillText(text, 0, 0);
  g.restore();
}
// The emblem: navy ring, white gap, green disc, "SAVE" (white) over "SOIL" (navy), filling the disc's width.
function drawEmblem(g, cx, cy, R) {
  g.save();
  g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fillStyle = NAVY; g.fill();
  g.beginPath(); g.arc(cx, cy, R * 0.93, 0, Math.PI * 2); g.fillStyle = WHITE; g.fill();
  g.beginPath(); g.arc(cx, cy, R * 0.875, 0, Math.PI * 2); g.fillStyle = GREEN; g.fill();
  g.beginPath(); g.arc(cx, cy, R * 0.875, 0, Math.PI * 2); g.clip();     // text never spills over the ring
  const capH = R * 0.55, w = R * 1.22;
  fillText(g, 'SAVE', cx, cy - R * 0.035, w, capH, WHITE);
  fillText(g, 'SOIL', cx, cy + R * 0.575, w, capH, NAVY);
  g.restore();
}
function drawFlag(green) {
  return (g, w, h) => {
    g.fillStyle = green ? '#5d9631' : '#f7f7f2';
    g.fillRect(0, 0, w, h);
    g.fillStyle = green ? '#4c7f27' : '#e4e4dc';                       // pole sleeve
    g.fillRect(0, 0, w * 0.045, h);
    g.fillStyle = green ? '#f7f7f2' : GREEN;                           // hem stripes
    g.fillRect(w * 0.045, h * 0.9, w, h * 0.035);
    g.fillStyle = NAVY;
    g.fillRect(w * 0.045, h * 0.945, w, h * 0.055);
    drawEmblem(g, w * 0.53, h * 0.45, h * 0.37);
  };
}
const BOARDS = [
  { field: '#f7f7f2', l1: 'SAVE SOIL', c1: NAVY, f1: CONDENSED, l2: 'Let\u2019s make it happen', c2: '#4f8a2a', strip: GREEN },
  { field: '#f7f7f2', l1: 'Soil is life', c1: NAVY, f1: SANS, l2: 'SAVE SOIL', c2: '#4f8a2a', f2: CONDENSED, strip: NAVY },
  { field: '#5d9631', l1: 'Let\u2019s make it happen', c1: WHITE, f1: SANS, l2: 'SAVE SOIL', c2: NAVY, f2: CONDENSED, strip: NAVY },
];
function drawBoard(d) {
  return (g, w, h) => {
    g.fillStyle = d.field; g.fillRect(0, 0, w, h);
    g.fillStyle = d.strip; g.fillRect(0, h * 0.9, w, h * 0.1);
    drawEmblem(g, h * 0.47, h * 0.45, h * 0.36);
    const x = h * 0.92, maxW = w - x - h * 0.08;
    fitText(g, d.l1, x, h * 0.47, maxW, h * 0.25, d.f1, d.c1, 'left');
    fitText(g, d.l2, x, h * 0.74, maxW, h * 0.13, d.f2 || SANS, d.c2, 'left');
  };
}
const CROSS = [
  { field: '#f7f7f2', a: 'SAVE SOIL', ca: NAVY, b: 'Soil is life', cb: '#4f8a2a', edge: GREEN },
  { field: '#5d9631', a: 'SAVE SOIL', ca: NAVY, b: 'Let\u2019s make it happen', cb: WHITE, edge: NAVY },
];
function drawCross(d) {
  return (g, w, h) => {
    g.fillStyle = d.field; g.fillRect(0, 0, w, h);
    g.fillStyle = d.edge; g.fillRect(0, 0, w, h * 0.07); g.fillRect(0, h * 0.93, w, h * 0.07);
    const R = h * 0.4;
    drawEmblem(g, h * 0.62, h / 2, R);
    drawEmblem(g, w - h * 0.62, h / 2, R);
    const inner = w - h * 2.6, cx = w / 2;
    fitText(g, d.a, cx - inner * 0.27, h * 0.7, inner * 0.42, h * 0.42, CONDENSED, d.ca, 'center');
    fitText(g, d.b, cx + inner * 0.24, h * 0.66, inner * 0.46, h * 0.3, SANS, d.cb, 'center');
  };
}
function drawPennant(g, w, h) {
  g.fillStyle = '#f7f7f2'; g.fillRect(0, 0, w, h);
  drawEmblem(g, w * 0.5, h * 0.3, w * 0.24);
}

// ---------- cloth shader (flags wave from the pole; banners ripple between their ends) ----------
// Plane geometry in the cloth's local frame: flags x 0..1 from the pole, banners x -0.5..0.5. The wave displaces z
// (metres; instances keep z scale 1). The back face mirrors the texture, so lettering reads from both sides.
const f2 = (v) => v.toFixed(3);
const CLOTH_COMMON = `
uniform float uTime;
uniform float uClothAmp;
float clothAnchor(float x) { return CLOTH_FLAG ? x : cos(x * 3.14159); }
float clothPhase() {
#ifdef USE_INSTANCING
  return dot(instanceMatrix[3].xz, vec2(0.37, 0.53));
#else
  return 0.0;
#endif
}
float clothWave(float x, float ph) {
  return sin(x * ${f2(BN.waveK)} - uTime * ${f2(BN.waveSpeed)} + ph) * 0.75
       + sin(x * ${f2(BN.waveK * 2.3)} - uTime * ${f2(BN.waveSpeed * 1.7)} + ph * 1.3) * 0.25;
}
float clothSlope(float x, float ph) {
  return cos(x * ${f2(BN.waveK)} - uTime * ${f2(BN.waveSpeed)} + ph) * ${f2(0.75 * BN.waveK)}
       + cos(x * ${f2(BN.waveK * 2.3)} - uTime * ${f2(BN.waveSpeed * 1.7)} + ph * 1.3) * ${f2(0.25 * BN.waveK * 2.3)};
}`;
function clothVertex(sh, flag, uniforms, withNormal) {
  Object.assign(sh.uniforms, uniforms);
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>\n#define CLOTH_FLAG ${flag ? 'true' : 'false'}\n${CLOTH_COMMON}`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
  float clA = clothAnchor(position.x) * uClothAmp;
  float clW = clothWave(position.x, clothPhase());
  transformed.z += clA * clW;
  transformed.y -= clA * 0.18 * clW * clW;`);
  if (withNormal) {
    sh.vertexShader = sh.vertexShader.replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
  {
    float nA = clothAnchor(position.x) * uClothAmp;
    objectNormal = normalize(vec3(-nA * clothSlope(position.x, clothPhase()) * 0.35, 0.0, 1.0));
  }`);
  }
}
function clothMaterial(map, flag, uniforms) {
  const m = new THREE.MeshStandardMaterial({ map, roughness: 0.86, metalness: 0, side: THREE.DoubleSide });
  m.name = flag ? 'ss_flag' : 'ss_banner';
  m.onBeforeCompile = (sh) => {
    clothVertex(sh, flag, uniforms, true);
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#ifdef USE_MAP
  vec2 clUv = gl_FrontFacing ? vMapUv : vec2(1.0 - vMapUv.x, vMapUv.y);
  diffuseColor *= texture2D(map, clUv);
#endif`);
  };
  m.customProgramCacheKey = () => (flag ? 'ssCloth_flag' : 'ssCloth_banner');
  return m;
}
function clothDepth(flag, uniforms) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (sh) => clothVertex(sh, flag, uniforms, false);
  m.customProgramCacheKey = () => (flag ? 'ssClothDepth_flag' : 'ssClothDepth_banner');
  return m;
}

// Shared geometry, textures and materials (built once; never disposed). Called from init() and lazily.
function prepareBanners() {
  if (BA.assets) return BA.assets;
  const A = {};
  A.flagAmp = { value: BN.waveAmp };
  A.bannerAmp = { value: BN.bannerAmp };
  const flagU = { uTime: skyUniforms.uTime, uClothAmp: A.flagAmp };
  const banU = { uTime: skyUniforms.uTime, uClothAmp: A.bannerAmp };
  A.poleGeo = new THREE.CylinderGeometry(0.055, 0.075, 1, 10).translate(0, 0.5, 0);
  A.capGeo = new THREE.SphereGeometry(0.09, 10, 6);
  A.flagGeo = new THREE.PlaneGeometry(1, 1, 12, 4).translate(0.5, 0, 0);
  A.bannerGeo = new THREE.PlaneGeometry(1, 1, 24, 2);
  A.boardGeo = new THREE.BoxGeometry(1, 1, 1);
  A.pennantGeo = new THREE.BufferGeometry();
  A.pennantGeo.setAttribute('position', new THREE.Float32BufferAttribute([-0.21, 0, 0, 0.21, 0, 0, 0, -0.46, 0], 3));
  A.pennantGeo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 0, 0, 1], 3));
  A.pennantGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 0.5, 0], 2));
  A.poleMat = new THREE.MeshStandardMaterial({ color: 0xd2d5d6, roughness: 0.42, metalness: 0.65 });
  A.legMat = new THREE.MeshStandardMaterial({ color: 0x5b6064, roughness: 0.55, metalness: 0.5 });
  A.capMat = new THREE.MeshStandardMaterial({ color: 0xd9c37a, roughness: 0.35, metalness: 0.8 });
  A.flagMats = [false, true].map((green) => clothMaterial(canvasTex(512, 320, drawFlag(green)), true, flagU));
  A.flagDepth = clothDepth(true, flagU);
  A.crossMats = CROSS.map((d) => clothMaterial(canvasTex(2048, 160, drawCross(d)), false, banU));
  A.crossDepth = clothDepth(false, banU);
  const frame = new THREE.MeshStandardMaterial({ color: 0x3d4246, roughness: 0.6, metalness: 0.4 });
  const back = new THREE.MeshStandardMaterial({ color: 0x4b5a3c, roughness: 0.8, metalness: 0.1 });
  A.boardMats = BOARDS.map((d) => {
    const face = new THREE.MeshStandardMaterial({ map: canvasTex(1024, 512, drawBoard(d)), roughness: 0.62, metalness: 0 });
    return [frame, frame, frame, frame, face, back];          // BoxGeometry groups: +x -x +y -y +z (face) -z
  });
  A.pennantMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, side: THREE.DoubleSide });
  A.pennantEmblemMat = new THREE.MeshStandardMaterial({ map: canvasTex(128, 128, drawPennant), roughness: 0.85, side: THREE.DoubleSide });
  A.lineMat = new THREE.LineBasicMaterial({ color: 0x2a2a2a });
  A.pennantCols = [new THREE.Color(GREEN), new THREE.Color(0xf4f4ee), new THREE.Color(NAVY)];
  BA.assets = A;
  return A;
}

// ---------- per-chunk build ----------
// Per-chunk instance lists: key -> { geo, mat, depth, m: [16 floats per instance], c: [r, g, b ...] | null, cast }
function list(lists, key, geo, mat, depth, cast) {
  let L = lists.get(key);
  if (!L) { L = { geo, mat, depth, m: [], c: null, cast }; lists.set(key, L); }
  return L;
}
function pushM(L, x, y, z, yaw, pitch, sx, sy, sz) {
  _bE.set(pitch, yaw, 0);
  _bQ.setFromEuler(_bE);
  _bM.compose(_bP.set(x, y, z), _bQ, _bV.set(sx, sy, sz));
  const e = _bM.elements;
  for (let i = 0; i < 16; i++) L.m.push(e[i]);
}

function buildChunkBanners(chunk) {
  const road = world.road, leg = world.leg;
  if (!road || !leg) return;
  const A = prepareBanners();
  const low = gfx.low;
  A.flagAmp.value = low ? 0 : BN.waveAmp;          // a graphics switch takes effect as chunks stream in
  A.bannerAmp.value = low ? 0 : BN.bannerAmp;
  const seed = leg.seed, R = TUNING.road, edge = R.width / 2 + R.shoulder, flatLat = TUNING.terrain.flatHalf - 0.5;
  const s0 = chunk.s0, s1 = chunk.s1, stopS = road.length;
  const lp = _bLp, ev = _bEv, S = _bS, lk = world.lake;
  const lists = new Map(), localBlock = [];
  const markers = getLegMarkers() || [], fps = world.footprints;

  const inStopArea = (s) => s > stopS - BN.stopClearBefore && s < stopS + BN.stopClearAfter;
  const zoneAt = (s) => {
    blendLand(landscapeAt(s, _bLand), lp);
    road.sample(s, S);
    const settle = lp.houseDensity * smoothstep(0.05, 0.5, valueNoise2(S.x / 260, S.z / 260, seed + 331)) * 2.5;
    return lp.terrace > 0.5 ? 2 : settle > BN.villageFrom ? 1 : 0;     // 2 town, 1 village, 0 open
  };
  // ground under (s, lat), or NaN over water / a river channel / a drop of more than maxDrop from the road height.
  // Leaves S sampled at s.
  const groundAt = (s, lat, maxDrop) => {
    road.sample(s, S);
    if (Math.abs(lat) < flatLat) return S.y - 0.05;
    blendLand(landscapeAt(s, _bLand), lp);
    evalTerrain(S.x + S.rx * lat, S.z + S.rz * lat, s, lp, ev);
    road.sample(s, S);
    if (ev.river > 0.05) return NaN;
    if (lk && lat * lk.side > 0 && ev.h < lk.y + 0.5) return NaN;
    if (Math.abs(ev.h - S.y) > maxDrop) return NaN;
    return ev.h;
  };
  // is a spot free? (collision shapes, landmark footprints, fact markers, this chunk's boards / banners, barrier lines)
  const free = (s, lat, x, z, y, r, h) => {
    if (contactCircle(x, z, r, y - 0.5, h, SOLID | SOFT | CAM, _bHit)) return false;
    for (let i = 0; i < fps.length; i++) {
      const b = fps[i], dx = x - b.x, dz = z - b.z, rr = r + b.r + 2;
      if (dx * dx + dz * dz < rr * rr) return false;
    }
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      if (typeof m.x !== 'number') continue;
      const dx = x - m.x, dz = z - m.z;
      if (dx * dx + dz * dz < BN.markerClear * BN.markerClear) return false;
    }
    for (let i = 0; i < localBlock.length; i++) {
      const b = localBlock[i], dx = x - b.x, dz = z - b.z, rr = r + b.r;
      if (dx * dx + dz * dz < rr * rr) return false;
    }
    const bar = barrierAt(s, lat < 0 ? -1 : 1);
    if (Math.abs(Math.abs(lat) - bar.lat) < 0.7) return false;
    return true;
  };
  const solidPole = (x, z, r, y, h) => {
    if (!chunk.colShapes) { chunk.colShapes = []; chunk.disposers.push(() => removeOwner(chunk)); }
    addCircle(chunk, x, z, r, y - 0.2, y + h, SOLID);
  };
  const poleL = list(lists, 'pole', A.poleGeo, A.poleMat, null, !low);
  const capL = list(lists, 'cap', A.capGeo, A.capMat, null, false);

  // one flag pole at (s, side); returns true if placed
  const flag = (s, side, latExtra, k) => {
    const lat = side * (edge + BN.poleLat + latExtra);
    const y = groundAt(s, lat, 2.5);
    if (Number.isNaN(y)) return false;
    const x = S.x + S.rx * lat, z = S.z + S.rz * lat;
    if (!free(s, lat, x, z, y, BN.clearR, 7)) return false;
    // the flag reaches away from the road and a little back, so its face turns to the approaching rider
    const ox = S.rx * side * 0.8 - S.tx * 0.6, oz = S.rz * side * 0.8 - S.tz * 0.6;
    const fx = x + ox * BN.flagW * 0.55, fz = z + oz * BN.flagW * 0.55;
    if (contactCircle(fx, fz, 0.8, y + 3.5, 3, SOLID | CAM, _bHit)) return false;   // a wall, roof or trunk in the flag's way
    const hgt = BN.flagPole[0] + hash2i(k, 11, seed + 907) * (BN.flagPole[1] - BN.flagPole[0]);
    pushM(poleL, x, y, z, 0, 0, 1, hgt, 1);
    pushM(capL, x, y + hgt + 0.04, z, 0, 0, 1, 1, 1);
    const green = hash2i(k, 13, seed + 909) < 0.4 ? 1 : 0;
    const L = list(lists, `flag${green}`, A.flagGeo, A.flagMats[green], A.flagDepth, !low);
    pushM(L, x, y + hgt - 0.08 - BN.flagH / 2, z, Math.atan2(-oz, ox), 0, BN.flagW, BN.flagH, 1);
    solidPole(x, z, 0.12, y, hgt);
    return true;
  };
  const flagRow = (s, side, n, k) => {
    let placed = 0;
    for (let i = 0; i < n; i++) if (flag(s + i * 4.2, side, 0, k * 8 + i)) placed++;
    return placed;
  };
  // two poles across the road at s, both clear and near road height; null if not. Leaves S sampled at s.
  const _pair = { yl: 0, yr: 0, xl: 0, zl: 0, xr: 0, zr: 0 };
  const polePair = (s) => {
    const lat = edge + BN.crossLat;
    const yl = groundAt(s, -lat, 1.2), yr = groundAt(s, lat, 1.2);
    if (Number.isNaN(yl) || Number.isNaN(yr)) return null;
    const xl = S.x - S.rx * lat, zl = S.z - S.rz * lat, xr = S.x + S.rx * lat, zr = S.z + S.rz * lat;
    if (!free(s, -lat, xl, zl, yl, BN.clearR, 8) || !free(s, lat, xr, zr, yr, BN.clearR, 8)) return null;
    _pair.yl = yl; _pair.yr = yr; _pair.xl = xl; _pair.zl = zl; _pair.xr = xr; _pair.zr = zr;
    return _pair;
  };
  const crossBanner = (s, k) => {
    const p = polePair(s);
    if (!p) return false;
    const roadY = S.y, top = roadY + BN.crossClear + BN.crossHeight;
    for (let j = 0; j < 2; j++) {
      const x = j ? p.xr : p.xl, y = j ? p.yr : p.yl, z = j ? p.zr : p.zl, h = top + 0.35 - y;
      pushM(poleL, x, y, z, 0, 0, 1.25, h, 1.25);
      pushM(capL, x, y + h + 0.04, z, 0, 0, 1, 1, 1);
      solidPole(x, z, 0.14, y, h);
    }
    const d = hash2i(k, 17, seed + 911) < 0.5 ? 0 : 1;
    const L = list(lists, `cross${d}`, A.bannerGeo, A.crossMats[d], A.crossDepth, !low);
    const w = Math.hypot(p.xr - p.xl, p.zr - p.zl) - 0.3;
    // the cloth faces back along the road (towards the approaching rider); local x runs across the road
    pushM(L, (p.xl + p.xr) / 2, roadY + BN.crossClear + BN.crossHeight / 2, (p.zl + p.zr) / 2, Math.atan2(S.tx, S.tz) + Math.PI, 0, w, BN.crossHeight, 1);
    localBlock.push({ x: S.x, z: S.z, r: 3 });
    return true;
  };
  const bunting = (s, k) => {
    const p = polePair(s);
    if (!p) return false;
    const topY = S.y + BN.buntingTop;
    for (let j = 0; j < 2; j++) {
      const x = j ? p.xr : p.xl, y = j ? p.yr : p.yl, z = j ? p.zr : p.zl, h = topY + 0.25 - y;
      pushM(poleL, x, y, z, 0, 0, 0.9, h, 0.9);
      pushM(capL, x, y + h + 0.04, z, 0, 0, 0.8, 0.8, 0.8);
      solidPole(x, z, 0.1, y, h);
    }
    // a sagging line (parabola) from pole top to pole top, pennants hanging along it (lowest tip ~5.7 m up)
    const span = Math.hypot(p.xr - p.xl, p.zr - p.zl), yaw = Math.atan2(-(p.zr - p.zl), p.xr - p.xl);
    const n = Math.max(2, Math.floor(span / BN.pennantGap));
    const plain = list(lists, 'pennant', A.pennantGeo, A.pennantMat, null, false);
    const marked = list(lists, 'pennantE', A.pennantGeo, A.pennantEmblemMat, null, false);
    if (!plain.c) plain.c = [];
    const line = list(lists, 'line', null, A.lineMat, null, false);
    const segs = 16;
    for (let i = 0; i < segs; i++) {
      for (let e = 0; e < 2; e++) {
        const u = (i + e) / segs;
        line.m.push(p.xl + (p.xr - p.xl) * u, topY - BN.buntingSag * 4 * u * (1 - u), p.zl + (p.zr - p.zl) * u);
      }
    }
    for (let i = 1; i < n; i++) {
      const u = i / n, x = p.xl + (p.xr - p.xl) * u, z = p.zl + (p.zr - p.zl) * u;
      const y = topY - BN.buntingSag * 4 * u * (1 - u);
      const tilt = (hash2i(k * 64 + i, 19, seed + 913) - 0.5) * 0.25;
      if (i % 4 === 2) pushM(marked, x, y, z, yaw, tilt, 1, 1, 1);
      else {
        pushM(plain, x, y, z, yaw, tilt, 1, 1, 1);
        const c = A.pennantCols[i % 3];
        plain.c.push(c.r, c.g, c.b);
      }
    }
    localBlock.push({ x: S.x, z: S.z, r: 3 });
    return true;
  };
  const billboard = (s, side, k) => {
    const set = BN.boardSet[0] + hash2i(k, 23, seed + 915) * (BN.boardSet[1] - BN.boardSet[0]);
    const lat = side * (edge + set);
    const yc = groundAt(s, lat, 2.0);
    if (Number.isNaN(yc)) return false;
    const tx = S.tx, tz = S.tz, rx = S.rx, rz = S.rz;
    const a = BN.boardAngleDeg * Math.PI / 180;
    // face normal: back towards the approaching rider, turned towards the road
    const nx = -tx * Math.cos(a) - rx * side * Math.sin(a), nz = -tz * Math.cos(a) - rz * side * Math.sin(a);
    const ux = nz, uz = -nx;                                   // along the board (its local x)
    const cx = S.x + rx * lat, cz = S.z + rz * lat;
    const half = BN.boardW / 2;
    // keep the board's road-side end well off the verge (at least 2.4 m beyond the road edge)
    if (Math.abs(lat) - Math.abs(ux * rx + uz * rz) * half < edge + 2.4) return false;
    // legs and the panel's span must be clear
    for (let f = -1; f <= 1; f++) {
      const px = cx + ux * half * 0.75 * f, pz = cz + uz * half * 0.75 * f;
      if (!free(s, lat, px, pz, yc, f === 0 ? 1.2 : 0.8, 6.5)) return false;
    }
    const d = (hash2i(k, 29, seed + 917) * BOARDS.length) | 0;
    const L = list(lists, `board${d}`, A.boardGeo, A.boardMats[d], null, !low);
    pushM(L, cx, yc + BN.boardBottom + BN.boardH / 2, cz, Math.atan2(nx, nz), 0, BN.boardW, BN.boardH, 0.16);
    const legL = list(lists, 'leg', A.poleGeo, A.legMat, null, !low);
    const legH = BN.boardBottom + BN.boardH - 0.2;
    for (let f = -1; f <= 1; f += 2) {
      const lx = cx + ux * half * 0.62 * f - nx * 0.16, lz = cz + uz * half * 0.62 * f - nz * 0.16;
      pushM(legL, lx, yc - 0.1, lz, 0, 0, 2.3, legH + 0.1, 2.3);
      solidPole(lx, lz, 0.19, yc, legH);
    }
    localBlock.push({ x: cx, z: cz, r: half + 0.6 });
    return true;
  };

  // 1. before the stop (if it falls in this chunk): a billboard, a cross-road banner, rows of flags on both sides
  const sBoard = stopS - 430, sRows = stopS - 175, sCross = stopS - 215;
  if (sBoard >= s0 && sBoard < s1 && !onBridge(sBoard, BN.bridgeMargin)) {
    if (!billboard(sBoard, -1, 7001)) billboard(sBoard + 30, 1, 7002);
  }
  if (sCross >= s0 && sCross < s1 && !onBridge(sCross, BN.bridgeMargin)) {
    if (!crossBanner(sCross, 7003)) crossBanner(sCross - 24, 7004);
  }
  if (sRows >= s0 && sRows < s1 && !onBridge(sRows, BN.bridgeMargin)) { flagRow(sRows, -1, 5, 7005); flagRow(sRows, 1, 5, 7006); }

  // 2. billboards on their own sparse grid
  for (let k = Math.ceil((s0 - BN.billboardOff) / BN.billboardGrid); ; k++) {
    const s = k * BN.billboardGrid + BN.billboardOff;
    if (s >= s1) break;
    if (s < s0 || s < 120 || s > stopS - 300 || onBridge(s, BN.bridgeMargin)) continue;
    const zone = zoneAt(s);
    let p = zone === 2 ? BN.pBillboardTown : BN.pBillboard;
    if (low) p *= BN.lowScale;
    if (hash2i(k, 31, seed + 919) >= p) continue;
    const side = hash2i(k, 37, seed + 921) < 0.5 ? -1 : 1;
    if (!billboard(s, side, k)) billboard(s + 25, -side, k + 5000);
  }

  // 3. flags, rows, banners and bunting on the main grid
  for (let k = Math.ceil((s0 - BN.gridOff) / BN.grid); ; k++) {
    const s = k * BN.grid + BN.gridOff;
    if (s >= s1) break;
    if (s < s0 || s < 60 || inStopArea(s) || s > stopS + BN.stopClearAfter || onBridge(s, BN.bridgeMargin)) continue;
    if (Math.abs(s - sCross) < 60 || Math.abs(s - sRows - 8) < 40) continue;
    const before = zoneAt(s - 70);
    const zone = zoneAt(s);
    const desert = _bLand.kitW ? _bLand.kitW.desert : 0;
    const nearStop = s > stopS - BN.nearStop && s < stopS;
    // a town or village entrance: a row of flags on both sides
    if (zone > 0 && before === 0 && hash2i(k, 41, seed + 923) < (low ? 0.6 : 0.9)) {
      const n = 3 + ((hash2i(k, 43, seed + 925) * 3) | 0);
      flagRow(s, -1, n, k); flagRow(s, 1, n, k + 3000);
      continue;
    }
    let p = zone === 2 ? BN.pTown : zone === 1 ? BN.pVillage : BN.pOpen;
    if (nearStop) p += BN.pNearStop;
    p *= 1 - desert * (1 - BN.desertScale);
    if (low) p *= BN.lowScale;
    if (hash2i(k, 47, seed + 927) >= p) continue;
    const h = hash2i(k, 53, seed + 929), side = hash2i(k, 59, seed + 931) < 0.5 ? -1 : 1;
    if (zone > 0 || nearStop) {
      if (h < 0.24 && (k % 3) === 0 && crossBanner(s, k)) continue;
      if (h < 0.5 && zone > 0 && bunting(s, k)) continue;
      if (h < 0.8) { flagRow(s, side, 3 + ((hash2i(k, 61, seed + 933) * 3) | 0), k); continue; }
      flag(s, side, hash2i(k, 67, seed + 935) * 1.2, k);
    } else if (h < 0.7) flag(s, side, hash2i(k, 67, seed + 935) * 1.5, k);
    else flagRow(s, side, 3, k);
  }

  // 4. instanced meshes for this chunk (shared geometry and materials; the instance buffers are the chunk's)
  for (const L of lists.values()) {
    if (L.geo === null) {                                          // bunting lines: one LineSegments per chunk
      if (!L.m.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(L.m, 3));
      g.computeBoundingSphere();
      const ln = new THREE.LineSegments(g, L.mat);
      ln.name = 'ss_bunting_line';
      ln.matrixAutoUpdate = false;
      chunk.group.add(ln);                                        // its geometry is disposed with the chunk
      continue;
    }
    const n = L.m.length / 16;
    if (!n) continue;
    const im = new THREE.InstancedMesh(L.geo, L.mat, n);
    im.instanceMatrix.array.set(L.m);
    im.instanceMatrix.needsUpdate = true;
    if (L.c && L.c.length === n * 3) im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(L.c), 3);
    if (L.depth) im.customDepthMaterial = L.depth;
    im.castShadow = L.cast;
    im.receiveShadow = true;
    im.matrixAutoUpdate = false;
    im.computeBoundingSphere();
    im.userData.sharedGeometry = true;
    im.name = 'ss_banners';
    chunk.group.add(im);
    chunk.disposers.push(() => im.dispose());
  }
}

export { BN as BANNER_TUNING, buildChunkBanners, prepareBanners };
