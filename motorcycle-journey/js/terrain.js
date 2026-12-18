import * as THREE from 'three';
import { KITS, LANDSCAPES, TUNING } from './config.js';
import { SHORE_COLOUR, SNOW_COLOUR, clamp, fbm2, hash2i, hexToLinear, lerp, mulberry32, ridged2, smoothstep, valueNoise2 } from './util.js';
import { gfx, world } from './state.js';
import { scene } from './scene.js';
import { baseHeight, buildRoadMeshes, makeSample } from './road.js';
import { buildChunkScenery } from './scenery.js';
import { getDetailTexture, getRoadTextures } from './textures.js';

// ===== SECTION: TERRAIN+CHUNKS =====
// Terrain is a global 5 m lattice. Chunk k owns road s ∈ [500k, 500k+500) and the lattice rows whose z
// falls in that stretch's z band (the road is monotonic in z), out to `corridor` metres either side.
// Shared lattice vertices are computed by the same deterministic function, so chunks join seamlessly.
//
// Hooks: landscapeAt(s) -> { a, b, t, kitW } (two resolved LANDSCAPES entries, blend factor, kit weights),
//        buildChunkScenery(chunk) (generator, SCENERY section) runs time-sliced as the last build step.

const KIT_NAMES = Object.keys(KITS);
const _land = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null };
// Landscape at road distance s: { a, b, t } = two resolved LANDSCAPES entries and the blend factor
// (smoothstep over TUNING.terrain.landscapeBlend), plus kitW = blended kit weights
// { temperate, alpine, desert, forest } summing to 1 (for ambience / anything kit-level).
function landscapeAt(s, out = _land) {
  const list = world.leg.landscapes;
  const blend = TUNING.terrain.landscapeBlend;
  let idx = 0;
  for (let i = 1; i < list.length; i++) if (s >= list[i].at) idx = i;
  const cur = list[idx];
  if (idx > 0 && s < cur.at + blend) {
    const prev = list[idx - 1];
    out.a = LANDSCAPES[prev.name]; out.nameA = prev.name;
    out.b = LANDSCAPES[cur.name]; out.nameB = cur.name;
    out.t = smoothstep(cur.at, cur.at + blend, s);
  } else {
    out.a = out.b = LANDSCAPES[cur.name];
    out.nameA = out.nameB = cur.name;
    out.t = 0;
  }
  if (!out.kitW) { out.kitW = {}; for (const k of KIT_NAMES) out.kitW[k] = 0; }
  const w = out.kitW;
  for (const k of KIT_NAMES) w[k] = 0;
  w[out.a.kit] += 1 - out.t;
  w[out.b.kit] += out.t;
  return out;
}

function makeLandParams() {
  return {
    hill: 0, mtn: 0, dune: 0, variation: 0, fields: 0, snowLine: 99999, lake: 0,
    pal0: [0, 0, 0], pal1: [0, 0, 0], pal2: [0, 0, 0], verge: [0, 0, 0], rock: [0, 0, 0], shrub: [0, 0, 0], foliage: [0, 0, 0],
    treeDensity: 0, wBroad: 0, wPine: 0, wPalm: 0, cluster: 0, treeLine: 99999, autumn: 0,
    rocks: 0, rockScale0: 0, rockScale1: 0, shrubs: 0, houseDensity: 0, terrace: 0, chimneys: 0, fence: 0, poles: 0,
    guard: 0, nearHedge: 0, animals: 0, farm: 0, traffic: 0,
  };
}
// Mixes every number of two landscapes (terrain shape, colours, scenery densities). Categorical fields
// (house type, fence type) are picked per object with probability t, so they blend statistically too.
function blendLand(L, out) {
  const a = L.a, b = L.b, t = L.t;
  out.hill = lerp(a.hill, b.hill, t);
  out.mtn = lerp(a.mtn, b.mtn, t);
  out.dune = lerp(a.dune, b.dune, t);
  out.variation = lerp(a.variation, b.variation, t);
  out.fields = lerp(a.fields, b.fields, t);
  out.snowLine = lerp(a.snowLine, b.snowLine, t);
  out.lake = lerp(a.lake, b.lake, t);
  for (let c = 0; c < 3; c++) {
    out.pal0[c] = lerp(a._pal[0][c], b._pal[0][c], t);
    out.pal1[c] = lerp(a._pal[1][c], b._pal[1][c], t);
    out.pal2[c] = lerp(a._pal[2][c], b._pal[2][c], t);
    out.verge[c] = lerp(a._verge[c], b._verge[c], t);
    out.rock[c] = lerp(a._rock[c], b._rock[c], t);
    out.shrub[c] = lerp(a._shrub[c], b._shrub[c], t);
    out.foliage[c] = lerp(a._foliage[c], b._foliage[c], t);
  }
  out.treeDensity = lerp(a.treeDensity, b.treeDensity, t);
  out.wBroad = lerp(a.trees.broadleaf, b.trees.broadleaf, t);
  out.wPine = lerp(a.trees.pine, b.trees.pine, t);
  out.wPalm = lerp(a.trees.palm, b.trees.palm, t);
  out.cluster = lerp(a.cluster, b.cluster, t);
  out.treeLine = lerp(a.treeLine, b.treeLine, t);
  out.autumn = lerp(a.autumn, b.autumn, t);
  out.rocks = lerp(a.rocks, b.rocks, t);
  out.rockScale0 = lerp(a.rockScale[0], b.rockScale[0], t);
  out.rockScale1 = lerp(a.rockScale[1], b.rockScale[1], t);
  out.shrubs = lerp(a.shrubs, b.shrubs, t);
  out.houseDensity = lerp(a.houses.density, b.houses.density, t);
  out.terrace = lerp(a.houses.terrace, b.houses.terrace, t);
  out.chimneys = lerp(a.chimneys, b.chimneys, t);
  out.fence = lerp(a.fence.type ? a.fence.amount : 0, b.fence.type ? b.fence.amount : 0, t);
  out.poles = lerp(a.poles, b.poles, t);
  out.guard = lerp(a.guard, b.guard, t);
  out.nearHedge = lerp(a.nearHedge, b.nearHedge, t);
  out.animals = lerp(a.animals.density, b.animals.density, t);
  out.farm = lerp(a.farm, b.farm, t);
  out.traffic = lerp(a.traffic, b.traffic, t);
  return out;
}

const _evSample = makeSample();
// Terrain height at (x, z). sHint: a road distance near the answer. lp: blended landscape params.
function evalTerrain(x, z, sHint, lp, out) {
  const road = world.road, T = TUNING.terrain, seed = world.leg.seed;
  const s = road.project(x, z, sHint, _evSample);
  const dx = x - _evSample.x, dz = z - _evSample.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  const roadY = _evSample.y - T.underRoad;
  let natural = baseHeight(x, z, road.sAtZ(z));
  if (d > T.hillStart && lp.hill > 0) {
    natural += lp.hill * fbm2(x / 240, z / 240, seed + 11, 3) * smoothstep(T.hillStart, T.hillFull, d);
  }
  if (d > T.mtnStart && lp.mtn > 0) {
    natural += lp.mtn * ridged2(x / 850, z / 850, seed + 23, 4) * smoothstep(T.mtnStart, T.mtnFull, d);
  }
  if (d > 20 && lp.dune > 0) {
    const ph = x * 0.045 + z * 0.018 + 4 * valueNoise2(x / 220, z / 220, seed + 41);
    natural += lp.dune * (0.5 + 0.5 * Math.sin(ph)) * smoothstep(20, 90, d);
  }
  // lake basin on one side of the road: the bed replaces the natural ground out to the far shore
  const lk = world.lake;
  if (lk && lp.lake > 0 && _evSample.lat * lk.side > 0) {
    const f = lp.lake * smoothstep(lk.shore0, lk.shore1, d) * (1 - smoothstep(lk.far0, lk.far1, d));
    if (f > 0) natural += (lk.y - lk.depth - natural) * f;
  }
  // M5: river / ravine channels crossing under the bridges (the road-flattening gives way inside the channel)
  let riv = 0;
  const bs = world.bridges;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i], ox = x - b.x, oz = z - b.z;
    const bankEff = Math.max(b.bank, (natural - b.bedY) * 1.1);
    const al0 = ox * b.tx + oz * b.tz;
    if (Math.abs(al0) > b.half + bankEff + b.meander) continue;
    const across = ox * b.rx + oz * b.rz;
    const along = Math.abs(al0 + b.meander * valueNoise2(across / 160, 0.5, b.seed) * smoothstep(45, 140, Math.abs(across)));
    if (along > b.half + bankEff) continue;
    const f = 1 - smoothstep(b.half, b.half + bankEff, along);
    const bed = b.bedY + (b.water ? 0 : 0.6 * valueNoise2(x / 9, z / 9, b.seed + 3));
    if (bed < natural) natural += (bed - natural) * f;
    if (f > riv) riv = f;
  }
  const w = Math.max(riv, smoothstep(T.flatHalf, T.flatHalf + T.blendWidth, d));
  out.h = roadY + (natural - roadY) * w;
  out.river = riv;
  out.d = d;
  out.s = s;
  out.lat = _evSample.lat;
  out.roadY = roadY;
  return out;
}

const _thLand = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null };
const _thLp = makeLandParams();
const _thEv = { h: 0, d: 0, s: 0, lat: 0, roadY: 0, river: 0 };
// Exact terrain height (what the mesh approximates). Used by the bike off-road and the camera.
function terrainHeight(x, z, sHint) {
  const road = world.road;
  const sRow = road.sAtZ(z);
  blendLand(landscapeAt(sRow, _thLand), _thLp);
  evalTerrain(x, z, sHint === undefined ? sRow : sHint, _thLp, _thEv);
  return _thEv.h;
}

// M5 patchwork fields: a warped grid of 78 × 56 m cells, each with its own crop. Shared by the ground colours and by
// scenery (hedgerows along cell edges, hay bales, grazing animals). fieldCell fills out = { kind, edge, id, cx, cz }:
// kind indexes FIELD_KINDS, edge = metres to the nearest cell boundary.
const FIELD_W = 78, FIELD_D = 56;
const FIELD_KINDS = [
  { name: 'pasture', w: 0.28, col: null, graze: true },
  { name: 'wheat', w: 0.14, col: hexToLinear(0xc6ad62), hay: false },
  { name: 'rapeseed', w: 0.06, col: hexToLinear(0xd6c938) },
  { name: 'ploughed', w: 0.12, col: hexToLinear(0x6b543b) },
  { name: 'crop', w: 0.14, col: hexToLinear(0x4a7230) },
  { name: 'stubble', w: 0.12, col: hexToLinear(0xb8a76a), hay: true },
  { name: 'grazed', w: 0.14, col: hexToLinear(0x6c9548), graze: true },
];
function fieldCell(x, z, seed, out) {
  const wx = x + 16 * valueNoise2(z / 150, 3.1, seed + 61), wz = z + 16 * valueNoise2(x / 150, 7.7, seed + 62);
  const cx = Math.floor(wx / FIELD_W), cz = Math.floor(wz / FIELD_D);
  const fx = wx - cx * FIELD_W, fz = wz - cz * FIELD_D;
  const id = hash2i(cx, cz, seed + 57);
  let acc = 0, kind = 0;
  for (let i = 0; i < FIELD_KINDS.length; i++) { acc += FIELD_KINDS[i].w; if (id < acc) { kind = i; break; } kind = i; }
  out.kind = kind; out.id = id; out.cx = cx; out.cz = cz;
  out.edge = Math.min(fx, FIELD_W - fx, fz, FIELD_D - fz);
  out.along = fz < FIELD_D / 2 ? fz : FIELD_D - fz;
  return out;
}
const _fc = { kind: 0, id: 0, cx: 0, cz: 0, edge: 0, along: 0 };
const BANK_COL = hexToLinear(0x6f6350), BED_COL = hexToLinear(0x857a68);

// Ground colour: three palette tones mixed by two noise scales, farmland patchwork, verge, rock on
// steep slopes, snow above the snow line, pebble shore at the lake, river banks. All inputs blend with the landscape.
function terrainColour(x, z, h, d, roadY, ny, lp, seed, arr, o, riv = 0) {
  const T = TUNING.terrain;
  const t1 = smoothstep(-0.35, 0.35, fbm2(x / 110, z / 110, seed + 31, 2));
  const t2 = smoothstep(0.2, 0.7, valueNoise2(x / 41, z / 41, seed + 77)) * 0.85;
  let r = lerp(lerp(lp.pal0[0], lp.pal1[0], t1), lp.pal2[0], t2);
  let g = lerp(lerp(lp.pal0[1], lp.pal1[1], t1), lp.pal2[1], t2);
  let b = lerp(lerp(lp.pal0[2], lp.pal1[2], t1), lp.pal2[2], t2);
  const v = 1 + lp.variation * valueNoise2(x / 13, z / 13, seed + 5);
  r *= v; g *= v; b *= v;
  if (lp.fields > 0 && d > T.flatHalf + 4) {
    const fc = fieldCell(x, z, seed, _fc), K = FIELD_KINDS[fc.kind];
    const k = lp.fields * (0.75 + 0.2 * fc.id);
    if (K.col) { r = lerp(r, K.col[0], k); g = lerp(g, K.col[1], k); b = lerp(b, K.col[2], k); }
    else { r *= 1 - 0.08 * k; g *= 1 + 0.05 * k; b *= 1 - 0.1 * k; }
    const e = (1 - smoothstep(1.5, 5, fc.edge)) * lp.fields * 0.5;   // darker, greener field margins
    r = lerp(r, lp.pal1[0] * 0.8, e); g = lerp(g, lp.pal1[1] * 0.85, e); b = lerp(b, lp.pal1[2] * 0.8, e);
  }
  const vt = 1 - smoothstep(T.flatHalf - 3, T.flatHalf + 6, d);
  r = lerp(r, lp.verge[0], vt); g = lerp(g, lp.verge[1], vt); b = lerp(b, lp.verge[2], vt);
  const rt = smoothstep(0.88, 0.66, ny);
  r = lerp(r, lp.rock[0], rt); g = lerp(g, lp.rock[1], rt); b = lerp(b, lp.rock[2], rt);
  const st = smoothstep(lp.snowLine, lp.snowLine + 45, h - roadY) * smoothstep(0.5, 0.75, ny);
  r = lerp(r, SNOW_COLOUR[0], st); g = lerp(g, SNOW_COLOUR[1], st); b = lerp(b, SNOW_COLOUR[2], st);
  const lk = world.lake;
  if (lk && lp.lake > 0) {
    const sh = smoothstep(lk.y + 1.4, lk.y + 0.2, h) * lp.lake;
    r = lerp(r, SHORE_COLOUR[0], sh); g = lerp(g, SHORE_COLOUR[1], sh); b = lerp(b, SHORE_COLOUR[2], sh);
  }
  if (riv > 0) {
    const bk = smoothstep(0.15, 0.7, riv) * 0.75, bd = smoothstep(0.75, 1, riv);
    r = lerp(lerp(r, BANK_COL[0] * (0.6 + 0.4 * lp.rock[0] / 0.25), bk), BED_COL[0], bd);
    g = lerp(lerp(g, BANK_COL[1], bk), BED_COL[1], bd);
    b = lerp(lerp(b, BANK_COL[2], bk), BED_COL[2], bd);
  }
  arr[o] = r; arr[o + 1] = g; arr[o + 2] = b;
}

// M5 bridges: per leg, from LEGS[].bridges. Each gets the road frame at the crossing, the channel bed and water
// heights, and the deck span sA..sB (where the ground under the road drops away).
function setupBridges(leg, road) {
  const out = [], smp = makeSample();
  for (const [i, cfg] of (leg.bridges || []).entries()) {
    road.sample(cfg.at, smp);
    const bankEff = Math.max(cfg.bank, cfg.depth * 1.1);
    const span = cfg.half + bankEff + 3;
    out.push({
      at: cfg.at, x: smp.x, z: smp.z, tx: smp.tx, tz: smp.tz, rx: smp.rx, rz: smp.rz, theta: smp.theta,
      roadY: smp.y, half: cfg.half, bank: cfg.bank, depth: cfg.depth, water: !!cfg.water,
      bedY: smp.y - cfg.depth, waterY: smp.y - cfg.depth + (cfg.water ? 1.6 : -99),
      sA: cfg.at - span, sB: cfg.at + span, meander: Math.min(14, cfg.half * 0.8), seed: leg.seed * 3 + i * 101,
    });
  }
  return out;
}

// Info for the road strips (road.js): town factor (kerbs + pavements) and the verge colour at s.
const _riLand = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null };
const _riLp = makeLandParams();
const _ri = { town: 0, verge: _riLp.verge };
function roadInfo(s) {
  blendLand(landscapeAt(s, _riLand), _riLp);
  _ri.town = _riLp.terrace;
  _ri.verge = _riLp.verge;
  return _ri;
}

// Terrain: Lambert with vertex colours, plus a tiling detail texture (grass / soil / rock chosen from the vertex
// colour and slope) that fades out with distance, and a large-scale brightness variation that breaks up flat fields.
function makeTerrainMaterial() {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  const det = getDetailTexture();
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uDetail = { value: det };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWP;\nvarying float vNy;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWP = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvNy = normal.y;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uDetail;\nvarying vec3 vWP;\nvarying float vNy;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec3 dA = texture2D(uDetail, vWP.xz * 0.19).rgb;
          vec3 dB = texture2D(uDetail, vWP.xz * 0.043 + 0.31).rgb;
          vec3 dM = texture2D(uDetail, vWP.xz * 0.0061 + 0.73).rgb;
          vec3 c = diffuseColor.rgb;
          float green = clamp((c.g - max(c.r, c.b) * 0.92) / max(c.g, 1e-3) * 4.0, 0.0, 1.0);
          float rock = 1.0 - smoothstep(0.72, 0.9, vNy);
          float grass = mix(dA.r, dB.r, 0.35), soil = mix(dA.g, dB.g, 0.3), stone = mix(dA.b, dB.b, 0.4);
          float dd = mix(mix(soil, grass, green), stone, rock);
          float fade = 1.0 - smoothstep(40.0, 220.0, length(vWP - cameraPosition));
          diffuseColor.rgb *= mix(1.0, 0.55 + 0.9 * dd, fade * 0.9);
          diffuseColor.rgb *= 0.82 + 0.36 * mix(dM.r, dM.b, 0.5);
        }`);
  };
  m.customProgramCacheKey = () => 'terrainDetail1';
  return m;
}

function createLegMaterials() {
  return {
    terrain: makeTerrainMaterial(),
    // M5: textured asphalt (brightness, roughness, normal map on High) with sky reflections from scene.environment
    road: (() => {
      const T = getRoadTextures();
      return new THREE.MeshStandardMaterial({
        vertexColors: true, map: T.road, roughnessMap: T.roadRough, roughness: 1, metalness: 0, envMapIntensity: 0.55,
        normalMap: gfx.low ? null : T.roadNormal, normalScale: new THREE.Vector2(0.8, 0.8),
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
      });
    })(),
    marks: new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
  };
}
function disposeLegMaterials(mats) {
  if (!mats) return;
  for (const k of Object.keys(mats)) mats[k].dispose();
}

function createChunk(k) {
  const CL = TUNING.road.chunkLength, road = world.road;
  const chunk = {
    index: k,
    s0: Math.max(road.sMin, k * CL),
    s1: Math.min(road.sMax, (k + 1) * CL),
    group: new THREE.Group(),
    ready: false,
    builder: null,
    disposers: [],                                         // extra cleanup callbacks (M2 scenery etc.)
    rng: mulberry32(((world.leg.seed * 7919) ^ (k * 104729 + 12345)) >>> 0),
  };
  chunk.group.name = `chunk_${k}`;
  chunk.group.visible = false;
  scene.add(chunk.group);
  chunk.builder = chunkBuilder(chunk);
  return chunk;
}

const _cs = makeSample();
const _rowLand = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null };
const _rowLp = makeLandParams();
const _buildEv = { h: 0, d: 0, s: 0, lat: 0, roadY: 0, river: 0 };

function* chunkBuilder(chunk) {
  const road = world.road, T = TUNING.terrain, g = T.grid, D = T.corridor, seed = world.leg.seed;
  buildRoadMeshes(chunk, roadInfo);
  yield;

  const isFirst = chunk.s0 <= road.sMin + 1e-6, isLast = chunk.s1 >= road.sMax - 1e-6;
  road.sample(chunk.s0, _cs); let zA = _cs.z;
  road.sample(chunk.s1, _cs); let zB = _cs.z;
  if (isFirst) zA -= D;
  if (isLast) zB += D;
  let xMin = Infinity, xMax = -Infinity;
  for (let s = chunk.s0; ; s += 10) {
    const ss = Math.min(s, chunk.s1);
    road.sample(ss, _cs);
    if (_cs.x < xMin) xMin = _cs.x;
    if (_cs.x > xMax) xMax = _cs.x;
    if (ss >= chunk.s1) break;
  }
  if (isFirst || isLast) { xMin -= D * 0.5; xMax += D * 0.5; }
  xMin -= D; xMax += D;
  const i0 = Math.floor(xMin / g), i1 = Math.ceil(xMax / g);
  const j0 = Math.ceil(zA / g), j1 = Math.ceil(zB / g);
  const nx = i1 - i0 + 1, nz = j1 - j0 + 1;

  if (nx >= 2 && nz >= 2) {
    // heights with a one-vertex border so normals match across chunk seams
    const W = nx + 2, H = nz + 2;
    const hts = new Float32Array(W * H);
    const dist = new Float32Array(nx * nz), roadYs = new Float32Array(nx * nz), rivs = new Float32Array(nx * nz);
    const rowS = new Float64Array(H);
    for (let jj = 0; jj < H; jj++) {
      const z = (j0 - 1 + jj) * g;
      const sRow = road.sAtZ(z);
      rowS[jj] = sRow;
      blendLand(landscapeAt(sRow, _rowLand), _rowLp);
      const inner = jj >= 1 && jj <= nz;
      for (let ii = 0; ii < W; ii++) {
        const x = (i0 - 1 + ii) * g;
        evalTerrain(x, z, sRow, _rowLp, _buildEv);
        hts[jj * W + ii] = _buildEv.h;
        if (inner && ii >= 1 && ii <= nx) {
          const vi = (jj - 1) * nx + (ii - 1);
          dist[vi] = _buildEv.d;
          roadYs[vi] = _buildEv.roadY;
          rivs[vi] = _buildEv.river;
        }
      }
      yield;
    }

    const vcount = nx * nz;
    const pos = new Float32Array(vcount * 3), nor = new Float32Array(vcount * 3), col = new Float32Array(vcount * 3);
    for (let jj = 0; jj < nz; jj++) {
      const z = (j0 + jj) * g;
      blendLand(landscapeAt(rowS[jj + 1], _rowLand), _rowLp);
      for (let ii = 0; ii < nx; ii++) {
        const x = (i0 + ii) * g;
        const bi = (jj + 1) * W + (ii + 1);
        const h = hts[bi];
        let nxv = hts[bi - 1] - hts[bi + 1];
        let nyv = 2 * g;
        let nzv = hts[bi - W] - hts[bi + W];
        const inv = 1 / Math.sqrt(nxv * nxv + nyv * nyv + nzv * nzv);
        nxv *= inv; nyv *= inv; nzv *= inv;
        const vi = jj * nx + ii, o = vi * 3;
        pos[o] = x; pos[o + 1] = h; pos[o + 2] = z;
        nor[o] = nxv; nor[o + 1] = nyv; nor[o + 2] = nzv;
        terrainColour(x, z, h, dist[vi], roadYs[vi], nyv, _rowLp, seed, col, o, rivs[vi]);
      }
      if ((jj & 15) === 15) yield;
    }

    const quadCount = (nx - 1) * (nz - 1);
    const index = vcount > 65535 ? new Uint32Array(quadCount * 6) : new Uint16Array(quadCount * 6);
    let p = 0;
    for (let jj = 0; jj < nz - 1; jj++) {
      for (let ii = 0; ii < nx - 1; ii++) {
        const a = jj * nx + ii, b = a + 1, c = a + nx, d = c + 1;
        index[p++] = a; index[p++] = c; index[p++] = b;
        index[p++] = b; index[p++] = c; index[p++] = d;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, world.materials.terrain);
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    chunk.group.add(mesh);
    chunk.bounds = { xMin: i0 * g, xMax: i1 * g, zMin: j0 * g, zMax: j1 * g };
    yield;
  }

  yield* buildChunkScenery(chunk);
  chunk.group.visible = true;
  chunk.ready = true;
}

function disposeChunk(chunk) {
  if (chunk.builder && !chunk.ready) chunk.builder.return();
  chunk.builder = null;
  scene.remove(chunk.group);
  chunk.group.traverse((o) => {
    // Chunk-owned geometry only. Shared model geometry is flagged userData.sharedGeometry.
    if ((o.isMesh || o.isInstancedMesh || o.isPoints || o.isLine) && o.geometry && !o.userData.sharedGeometry) o.geometry.dispose();
    if (o.userData.ownMaterial && o.material) o.material.dispose();
  });
  for (const fn of chunk.disposers) { try { fn(); } catch (e) { console.warn(e); } }
  chunk.disposers.length = 0;
}

const _chunkOrder = [];
// Keep chunks [current-1 .. current+3] alive, dispose the rest, build missing ones within a time budget.
function updateChunks(s, budgetMs) {
  const R = TUNING.road, road = world.road;
  if (!road) return;
  const CL = R.chunkLength;
  const kFirst = Math.floor(road.sMin / CL), kLast = Math.floor((road.sMax - 1e-6) / CL);
  const kc = clamp(Math.floor(s / CL), kFirst, kLast);
  const kMin = Math.max(kFirst, kc - R.chunksBehind), kMax = Math.min(kLast, kc + R.chunksAhead);
  for (const [k, ch] of world.chunks) {
    if (k < kMin || k > kMax) { disposeChunk(ch); world.chunks.delete(k); }
  }
  const order = _chunkOrder;
  order.length = 0;
  for (let k = kc; k <= kMax; k++) order.push(k);
  for (let k = kc - 1; k >= kMin; k--) order.push(k);
  for (let i = 0; i < order.length; i++) {
    if (!world.chunks.has(order[i])) world.chunks.set(order[i], createChunk(order[i]));
  }
  const t0 = performance.now();
  for (let i = 0; i < order.length; i++) {
    const ch = world.chunks.get(order[i]);
    while (!ch.ready) {
      ch.builder.next();
      if (performance.now() - t0 > budgetMs) return;
    }
  }
}

function disposeAllChunks() {
  for (const ch of world.chunks.values()) disposeChunk(ch);
  world.chunks.clear();
}

export { FIELD_KINDS, _evSample, blendLand, createLegMaterials, disposeAllChunks, disposeLegMaterials, evalTerrain, fieldCell, landscapeAt, makeLandParams, roadInfo, setupBridges, terrainHeight, updateChunks };
