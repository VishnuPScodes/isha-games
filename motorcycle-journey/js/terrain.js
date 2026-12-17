import * as THREE from 'three';
import { KITS, LANDSCAPES, TUNING } from './config.js';
import { CROP_COLOUR, SHORE_COLOUR, SNOW_COLOUR, clamp, fbm2, hash2i, lerp, mulberry32, ridged2, smoothstep, valueNoise2 } from './util.js';
import { world } from './state.js';
import { scene } from './scene.js';
import { baseHeight, buildRoadMeshes, makeSample } from './road.js';
import { buildChunkScenery } from './scenery.js';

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
  let natural = baseHeight(x, z);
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
  const w = smoothstep(T.flatHalf, T.flatHalf + T.blendWidth, d);
  out.h = roadY + (natural - roadY) * w;
  out.d = d;
  out.s = s;
  out.lat = _evSample.lat;
  out.roadY = roadY;
  return out;
}

const _thLand = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null };
const _thLp = makeLandParams();
const _thEv = { h: 0, d: 0, s: 0, lat: 0, roadY: 0 };
// Exact terrain height (what the mesh approximates). Used by the bike off-road and the camera.
function terrainHeight(x, z, sHint) {
  const road = world.road;
  const sRow = road.sAtZ(z);
  blendLand(landscapeAt(sRow, _thLand), _thLp);
  evalTerrain(x, z, sHint === undefined ? sRow : sHint, _thLp, _thEv);
  return _thEv.h;
}

// Ground colour: three palette tones mixed by two noise scales, farmland patchwork, verge, rock on
// steep slopes, snow above the snow line, pebble shore at the lake. All inputs blend with the landscape.
function terrainColour(x, z, h, d, roadY, ny, lp, seed, arr, o) {
  const T = TUNING.terrain;
  const t1 = smoothstep(-0.35, 0.35, fbm2(x / 110, z / 110, seed + 31, 2));
  const t2 = smoothstep(0.2, 0.7, valueNoise2(x / 41, z / 41, seed + 77)) * 0.85;
  let r = lerp(lerp(lp.pal0[0], lp.pal1[0], t1), lp.pal2[0], t2);
  let g = lerp(lerp(lp.pal0[1], lp.pal1[1], t1), lp.pal2[1], t2);
  let b = lerp(lerp(lp.pal0[2], lp.pal1[2], t1), lp.pal2[2], t2);
  const v = 1 + lp.variation * valueNoise2(x / 13, z / 13, seed + 5);
  r *= v; g *= v; b *= v;
  if (lp.fields > 0) {
    const fh = hash2i(Math.floor(x / 64), Math.floor(z / 46), seed + 57);
    if (fh > 0.72) {
      const k = 0.6 * lp.fields;
      r = lerp(r, CROP_COLOUR[0], k); g = lerp(g, CROP_COLOUR[1], k); b = lerp(b, CROP_COLOUR[2], k);
    } else if (fh < 0.3) {
      const k = lp.fields;
      r *= 1 - 0.14 * k; g *= 1 - 0.05 * k; b *= 1 - 0.14 * k;
    }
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
  arr[o] = r; arr[o + 1] = g; arr[o + 2] = b;
}

function createLegMaterials() {
  return {
    terrain: new THREE.MeshLambertMaterial({ vertexColors: true }),
    road: new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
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
const _buildEv = { h: 0, d: 0, s: 0, lat: 0, roadY: 0 };

function* chunkBuilder(chunk) {
  const road = world.road, T = TUNING.terrain, g = T.grid, D = T.corridor, seed = world.leg.seed;
  buildRoadMeshes(chunk);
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
    const dist = new Float32Array(nx * nz), roadYs = new Float32Array(nx * nz);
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
        terrainColour(x, z, h, dist[vi], roadYs[vi], nyv, _rowLp, seed, col, o);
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

export { _evSample, blendLand, createLegMaterials, disposeAllChunks, disposeLegMaterials, evalTerrain, landscapeAt, makeLandParams, terrainHeight, updateChunks };
