import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TUNING } from './config.js';
import { fbm2, hash2i, lerp, smoothstep, valueNoise2 } from './util.js';
import { world } from './state.js';
import { SKY_GLSL, fogUniforms, scene, skyUniforms } from './scene.js';
import { SCENERY_LOD1, getModel, getTemplate } from './models.js';
import { laneSign, makeSample } from './road.js';
import { FIELD_KINDS, _evSample, blendLand, evalTerrain, fieldCell, landscapeAt, makeLandParams } from './terrain.js';
import { ANIMAL_COLOURS } from './fauna.js';
import { buildRoadside } from './roadside.js';
import { buildChunkFactMarkers } from './factmarkers.js';
import { buildChunkBanners } from './banners.js';
import { CAM, SOFT, SOLID, addBox, addCircle, removeOwner } from './collide.js';
import { registerAnimal } from './herd.js';

// ===== SECTION: SCENERY =====
// Per-chunk instanced scenery from the landscape kits, plus the lake water surface.
// buildChunkScenery(chunk) is a generator run as the last step of chunkBuilder (time-sliced). It is
// seeded by chunk.rng, so a chunk always gets the same scenery. Placement:
//   1. roadside lines along s (fences / walls / parapets, telegraph poles, terraced rows in town);
//   2. structures scattered over the chunk's own terrain rectangle (houses clustered into villages,
//      fairy chimneys in clumps), with spacing, slope and lake checks;
//   3. nature scattered the same way (trees with clumping, hedgerows on farmland and a tree line,
//      rocks, shrubs), denser away from the road.
// Nothing comes closer than TUNING.scenery.edgeClear to the road edge. Each model is flattened once into
// one merged geometry per material (getSceneryParts: GLB drop-in via getModel, else the generated
// fallback, with a cheaper far LOD) and drawn with one InstancedMesh per part per chunk, sharing the
// instance matrices. The instanced meshes are disposed with the chunk (chunk.disposers).
const SC = TUNING.scenery;
const ROAD_EDGE = TUNING.road.width / 2 + TUNING.road.shoulder;

const _sceneryParts = new Map();
const _sceneryMats = new Map();
// Scenery gets its own material clones (per source material and tint mode), so instanced meshes never
// share a material with plain meshes (stop props, units) and no shader variants are swapped per frame.
function sceneryMaterial(mat, tint) {
  const key = `${mat.uuid}|${tint}`;
  if (mat.userData.shared) return mat;          // M5 glow materials (props.js) are driven per time of day
  let m = _sceneryMats.get(key);
  if (!m) { m = mat.clone(); _sceneryMats.set(key, m); }
  return m;
}
function getSceneryParts(name, lod) {
  const key = `${name}|${lod}`;
  let parts = _sceneryParts.get(key);
  if (parts) return parts;
  const tpl = getTemplate(name);
  const root = tpl.fromFile || !lod || !SCENERY_LOD1[name] ? getModel(name) : SCENERY_LOD1[name]();
  root.updateMatrixWorld(true);
  const groups = new Map();
  root.traverse((o) => {
    if (!o.isMesh || o.isSkinnedMesh || !o.geometry) return;
    const mat = Array.isArray(o.material) ? o.material[0] : o.material;
    if (!mat) return;
    const geo = o.geometry.clone();
    geo.applyMatrix4(o.matrixWorld);
    geo.clearGroups();
    if (!tpl.fromFile) {
      for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') geo.deleteAttribute(k);
    }
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const tint = o.userData.tint || 'jit';
    const sig = `${mat.uuid}|${tint}|${Object.keys(geo.attributes).sort().join(',')}|${geo.index ? 'i' : 'n'}`;
    let grp = groups.get(sig);
    if (!grp) { grp = { mat, tint, geos: [] }; groups.set(sig, grp); }
    grp.geos.push(geo);
  });
  parts = [];
  const addPart = (geometry, grp) => {
    geometry.computeBoundingSphere();
    const material = sceneryMaterial(grp.mat, grp.tint);
    const c = material.color;
    parts.push({ geometry, material, tint: grp.tint, base: c ? [Math.max(0.02, c.r), Math.max(0.02, c.g), Math.max(0.02, c.b)] : [1, 1, 1] });
  };
  for (const grp of groups.values()) {
    const merged = grp.geos.length === 1 ? grp.geos[0] : mergeGeometries(grp.geos, false);
    if (merged) {
      if (grp.geos.length > 1) for (const g of grp.geos) g.dispose();
      addPart(merged, grp);
    } else {
      for (const g of grp.geos) addPart(g, grp);
    }
  }
  _sceneryParts.set(key, parts);
  return parts;
}

const _scLand = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null };
const _scLp = makeLandParams();
const _scEv = { h: 0, d: 0, s: 0, lat: 0, roadY: 0, river: 0 };
const _scEv2 = { h: 0, d: 0, s: 0, lat: 0, roadY: 0, river: 0 };
const _scFc = { kind: 0, id: 0, cx: 0, cz: 0, edge: 0, along: 0 };
const _hexC = new THREE.Color();
const _scS0 = makeSample(), _scS1 = makeSample();
const _scM = new THREE.Matrix4(), _scQ = new THREE.Quaternion(), _scE = new THREE.Euler(0, 0, 0, 'YXZ');
const _scP = new THREE.Vector3(), _scV = new THREE.Vector3();
const TAU = Math.PI * 2;

// Queue one instance: world position, yaw, scale, small tilts, colour (meaning depends on the part's
// tint mode: 'mul' multiplier, 'abs' target colour) and a brightness jitter for 'jit' parts.
function scenePut(batches, name, near, x, y, z, yaw, sx, sy, sz, tx, tz, r, g, b, j) {
  const key = near ? `${name}|0` : `${name}|1`;
  let bt = batches.get(key);
  if (!bt) { bt = { m: [], c: [], j: [] }; batches.set(key, bt); }
  _scE.set(tx, yaw, tz);
  _scQ.setFromEuler(_scE);
  _scM.compose(_scP.set(x, y, z), _scQ, _scV.set(sx, sy, sz));
  const e = _scM.elements;
  for (let i = 0; i < 16; i++) bt.m.push(e[i]);
  bt.c.push(r, g, b);
  bt.j.push(j);
  // solid world: a collision shape for things you can hit, an agent for animals (batches.chunk: buildChunkScenery)
  const chunk = batches.chunk;
  if (!chunk || batches.noCol) return;
  if (ANIMAL_RE.test(name)) registerAnimal(chunk, bt, bt.j.length - 1, name, x, y, z, yaw, sx, sy, sz);
  else if (COLLIDERS[name]) registerSceneryCollider(chunk, name, x, y, z, yaw, sx, sy, sz);
}

// ---- collision shapes for placed scenery (collide.js) ----
// box: an oriented box from the model's own bounds (× TUNING.collide.shrink for buildings, whose eaves overhang);
// r: a circle of that radius (× the instance's scale) from y to y + h × sy (tree trunks, posts, poles);
// auto: a circle of auto × the model's mean width (rocks, chimneys, bales). cam: the chase camera keeps out.
// Not listed = passable (grass, flowers, shrubs, driveways). Roadside rails / walls / hedges along the road are in
// the barrier map instead (roadside.js sets batches.noCol for them).
const ANIMAL_RE = /^(sheep|cow|goat|camel)(_g)?$/;
const BUILDING = { box: true, shrink: true, flags: SOLID | CAM };
const LINE = { box: true, flags: SOLID };
const COLLIDERS = {
  house_english: BUILDING, house_alpine: BUILDING, house_terrace: BUILDING, house_indian: BUILDING, house_semi: BUILDING,
  house_cottage: BUILDING, house_indian2: BUILDING, shop: BUILDING, shop_indian: BUILDING, church: BUILDING,
  barn: BUILDING, farm_shed: BUILDING,
  fence: LINE, wall: LINE, parapet: LINE, garden_wall: LINE, sign_direction: LINE,
  hedge: { box: true, flags: SOFT },
  tree_broadleaf: { r: 0.38, h: 4.5 }, tree_pine: { r: 0.3, h: 3.4 }, tree_palm: { r: 0.25, h: 8 },
  pole: { r: 0.15, h: 8 }, lamp_post: { r: 0.12, h: 6 }, reflector_post: { r: 0.07, h: 1.1 },
  sign_chevron: { r: 0.08, h: 2 }, sign_warning: { r: 0.08, h: 2.2 }, sign_round: { r: 0.08, h: 2.4 },
  rock: { auto: 0.4 }, fairy_chimney: { auto: 0.36, flags: SOLID | CAM }, hay_bale: { auto: 0.45 },
};
const _colBounds = new Map();
function modelBounds(name) {
  let b = _colBounds.get(name);
  if (b) return b;
  b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
  for (const part of getSceneryParts(name, 0)) {
    const g = part.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const bb = g.boundingBox;
    b.x0 = Math.min(b.x0, bb.min.x); b.x1 = Math.max(b.x1, bb.max.x);
    b.y0 = Math.min(b.y0, bb.min.y); b.y1 = Math.max(b.y1, bb.max.y);
    b.z0 = Math.min(b.z0, bb.min.z); b.z1 = Math.max(b.z1, bb.max.z);
  }
  if (!(b.x1 > b.x0)) { b.x0 = b.z0 = -0.5; b.x1 = b.z1 = 0.5; b.y0 = 0; b.y1 = 1; }
  _colBounds.set(name, b);
  return b;
}
const _colS = makeSample();
function registerSceneryCollider(chunk, name, x, y, z, yaw, sx, sy, sz) {
  const spec = COLLIDERS[name], road = world.road, CO = TUNING.collide;
  // only near the playable strip (the bike stays within the soft barrier, the camera a little beyond it)
  road.project(x, z, road.sAtZ(z), _colS);
  const reach = TUNING.bike.barrier + CO.camReach;
  if (!chunk.colShapes) { chunk.colShapes = []; chunk.disposers.push(() => removeOwner(chunk)); }
  if (spec.r) {
    if (Math.abs(_colS.lat) > reach) return;
    const sc = (sx + sz) / 2;
    addCircle(chunk, x, z, spec.r * sc, y - 0.3, y + spec.h * sy, spec.flags || SOLID);
    return;
  }
  const b = modelBounds(name);
  const y0 = y + b.y0 * sy, y1 = y + b.y1 * sy;
  if (spec.auto) {
    const r = spec.auto * ((b.x1 - b.x0) * sx + (b.z1 - b.z0) * sz) / 2;
    if (Math.abs(_colS.lat) - r > reach || y1 - y < 0.3) return;
    addCircle(chunk, x, z, r, y0, y1, (spec.flags || SOLID) | (r >= 1.2 ? CAM : 0));
    return;
  }
  const k = spec.shrink ? CO.shrink : 1;
  const hx = ((b.x1 - b.x0) / 2) * sx * k, hz = ((b.z1 - b.z0) / 2) * sz * k;
  if (Math.abs(_colS.lat) - Math.hypot(hx, hz) > reach) return;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const ox = ((b.x0 + b.x1) / 2) * sx, oz = ((b.z0 + b.z1) / 2) * sz;     // model-space centre of the bounds
  addBox(chunk, x + ox * c + oz * s, z - ox * s + oz * c, Math.max(0.12, hx), Math.max(0.12, hz), yaw, y0, y1, spec.flags);
}

function flushScenery(chunk, batches) {
  for (const [key, bt] of batches) {
    const n = bt.j.length;
    if (!n) continue;
    const sep = key.lastIndexOf('|');
    const name = key.slice(0, sep), lod = +key.slice(sep + 1);
    const parts = getSceneryParts(name, lod);
    const matAttr = new THREE.InstancedBufferAttribute(new Float32Array(bt.m), 16);
    bt.attr = matAttr;                            // herd.js rewrites fleeing animals' matrices in place
    bt.m = null;
    let mulAttr = null, jitAttr = null;
    for (const part of parts) {
      let colAttr;
      if (part.tint === 'mul') {
        if (!mulAttr) mulAttr = new THREE.InstancedBufferAttribute(new Float32Array(bt.c), 3);
        colAttr = mulAttr;
      } else if (part.tint === 'abs') {
        const arr = new Float32Array(n * 3), bs = part.base;
        for (let i = 0; i < n; i++) {
          arr[i * 3] = bt.c[i * 3] / bs[0]; arr[i * 3 + 1] = bt.c[i * 3 + 1] / bs[1]; arr[i * 3 + 2] = bt.c[i * 3 + 2] / bs[2];
        }
        colAttr = new THREE.InstancedBufferAttribute(arr, 3);
      } else {
        if (!jitAttr) {
          const arr = new Float32Array(n * 3);
          for (let i = 0; i < n; i++) arr[i * 3] = arr[i * 3 + 1] = arr[i * 3 + 2] = bt.j[i];
          jitAttr = new THREE.InstancedBufferAttribute(arr, 3);
        }
        colAttr = jitAttr;
      }
      const im = new THREE.InstancedMesh(part.geometry, part.material, n);
      im.instanceMatrix = matAttr;
      im.instanceColor = colAttr;
      im.computeBoundingSphere();
      im.castShadow = lod === 0;
      im.receiveShadow = lod === 0;
      im.matrixAutoUpdate = false;
      im.userData.sharedGeometry = true;
      im.name = `${name}_${lod}`;
      chunk.group.add(im);
      chunk.disposers.push(() => im.dispose());
    }
  }
}

function* buildChunkScenery(chunk) {
  const road = world.road, leg = world.leg;
  if (!road || !leg) return;
  const rng = chunk.rng, seed = leg.seed;
  const batches = new Map(), blockers = [];
  batches.chunk = chunk;                          // solid world: scenePut registers collision shapes / animals
  const lp = _scLp, ev = _scEv, L = _scLand;
  const lk = world.lake;
  const clear = ROAD_EDGE + SC.edgeClear;
  const stopS = road.length;
  const s0 = chunk.s0, s1 = chunk.s1;
  const inStop = (s, lat) => s > stopS - 40 && s < stopS + 120 && Math.abs(lat) < SC.stopClear;
  const wet = (h, lat) => !!lk && lat * lk.side > 0 && h < lk.y + 0.5;
  const fps = world.footprints;
  const blocked = (x, z, r) => {
    for (let i = 0; i < fps.length; i++) {
      const b = fps[i], dx = x - b.x, dz = z - b.z, rr = r + b.r;
      if (dx * dx + dz * dz < rr * rr) return true;
    }
    for (let i = 0; i < blockers.length; i++) {
      const b = blockers[i], dx = x - b.x, dz = z - b.z, rr = r + b.r;
      if (dx * dx + dz * dz < rr * rr) return true;
    }
    return false;
  };
  const pickLand = () => (rng() < L.t ? L.b : L.a);
  const wallColour = (land) => {
    const w = land._walls[(rng() * land._walls.length) | 0], v = 0.9 + rng() * 0.16;
    return [w[0] * v, w[1] * v, w[2] * v];
  };

  // ---- 1. roadside lines (aligned to global s grids so neighbouring chunks join up) ----
  for (const side of [-1, 1]) {
    const lat = side * (clear + 0.4);
    for (let s = Math.ceil(s0 / 4) * 4; s < s1; s += 4) {
      if (s < 20 || inStop(s, lat)) continue;
      blendLand(landscapeAt(s, L), lp);
      if (lp.fence <= 0.01) continue;
      if (valueNoise2(s / 110, side * 7.3, seed + 301) * 0.5 + 0.5 < 1 - lp.fence) continue;
      const def = (hash2i(s >> 2, side, seed + 303) < L.t ? L.b : L.a).fence;
      if (!def.type) continue;
      road.sample(s, _scS0); road.sample(s + 4, _scS1);
      const x0 = _scS0.x + _scS0.rx * lat, z0 = _scS0.z + _scS0.rz * lat;
      const x1 = _scS1.x + _scS1.rx * lat, z1 = _scS1.z + _scS1.rz * lat;
      const xm = (x0 + x1) / 2, zm = (z0 + z1) / 2;
      evalTerrain(xm, zm, s + 2, lp, ev);
      if (wet(ev.h, lat)) continue;
      const jj = 0.88 + hash2i(s >> 2, side + 5, seed + 305) * 0.22;
      scenePut(batches, def.type, true, xm, ev.h, zm, Math.atan2(x1 - x0, z1 - z0), 1, 1, Math.hypot(x1 - x0, z1 - z0) / 4, 0, 0, 1, 1, 1, jj);
    }
  }
  {
    const side = -laneSign(), lat = side * (clear + 1.2);
    for (let s = Math.ceil(s0 / 45) * 45; s < s1; s += 45) {
      if (s < 20 || inStop(s, lat)) continue;
      blendLand(landscapeAt(s, L), lp);
      if (hash2i(Math.round(s / 45), 3, seed + 311) >= lp.poles) continue;
      road.sample(s, _scS0);
      const x = _scS0.x + _scS0.rx * lat, z = _scS0.z + _scS0.rz * lat;
      evalTerrain(x, z, s, lp, ev);
      if (wet(ev.h, lat)) continue;
      scenePut(batches, 'pole', true, x, ev.h, z, _scS0.theta + (rng() - 0.5) * 0.06, 1, 1, 1,
        (rng() - 0.5) * 0.03, (rng() - 0.5) * 0.03, 1, 1, 1, 0.9 + rng() * 0.15);
    }
  }
  // M5 town frontage: 17 m slots on a global s grid, each filled with a terrace, a pair of shops, a semi, a cottage
  // with a garden, a church (rare) or left as a gap / side street. Setbacks, heights and yaw are jittered so rows
  // follow the road without ruler lines; set-back houses get a front wall or hedge and sometimes a driveway.
  const pave = ROAD_EDGE + 3.0;
  const front = (side, sa, sb, latF, kind, c) => {
    // a boundary line (garden wall or hedge) in 4 m spans between sa and sb at lateral latF
    for (let s = sa; s + 3.6 <= sb; s += 4) {
      road.sample(s, _scS0); road.sample(s + 4, _scS1);
      const x0 = _scS0.x + _scS0.rx * latF, z0 = _scS0.z + _scS0.rz * latF, x1 = _scS1.x + _scS1.rx * latF, z1 = _scS1.z + _scS1.rz * latF;
      const xm = (x0 + x1) / 2, zm = (z0 + z1) / 2;
      evalTerrain(xm, zm, s + 2, lp, _scEv2);
      if (_scEv2.river > 0.05) continue;
      scenePut(batches, kind, true, xm, _scEv2.h, zm, Math.atan2(x1 - x0, z1 - z0), 1, kind === 'hedge' ? 0.55 + rng() * 0.15 : 1, 1, 0, 0, c[0], c[1], c[2], 0.9 + rng() * 0.15);
    }
  };
  for (const side of [-1, 1]) {
    for (let s = Math.ceil(s0 / 17) * 17; s < s1; s += 17) {
      if (s < 25) continue;
      blendLand(landscapeAt(s, L), lp);
      if (lp.terrace <= 0.01) continue;
      if (valueNoise2(s / 60, side * 3.1, seed + 321) * 0.5 + 0.5 > lp.terrace) continue;
      const slot = Math.round(s / 17), hv = hash2i(slot, side, seed + 323);
      if (hv > 0.88) continue;                                                  // side streets and gaps
      const land = L.b.houses.terrace >= L.a.houses.terrace ? L.b : L.a;
      const shopZone = valueNoise2(s / 140, side * 1.7, seed + 327) > 0.15;     // high-street clusters
      let kind;
      const u = hash2i(slot, side + 11, seed + 329);
      if (u < 0.035) kind = 'church';
      else if (shopZone) kind = u < 0.75 ? 'shops' : 'terrace';
      else kind = u < 0.42 ? 'terrace' : u < 0.72 ? 'semi' : 'cottage';
      const depth = kind === 'church' ? 23 : kind === 'terrace' ? 7 : kind === 'shops' ? 8 : kind === 'semi' ? 8.3 : 6;
      const setback = kind === 'shops' ? 0.2 + rng() * 0.4 : kind === 'terrace' ? 0.3 + rng() * 1.2 : kind === 'church' ? 4 + rng() * 2 : 2.5 + rng() * 3.5;
      const lat = side * (pave + setback + (kind === 'church' ? 4.9 : depth / 2));     // the church's origin is just behind its tower
      const sm = s + 8.5 + (rng() - 0.5) * 1.5;
      if (inStop(sm, lat)) continue;
      road.sample(sm, _scS0);
      const x = _scS0.x + _scS0.rx * lat, z = _scS0.z + _scS0.rz * lat;
      evalTerrain(x, z, sm, lp, ev);
      if (wet(ev.h, lat) || ev.river > 0.02) continue;
      const yaw = Math.atan2(-side * _scS0.rx, -side * _scS0.rz) + (rng() - 0.5) * 0.06;
      const c = wallColour(land), j = 0.92 + rng() * 0.12;
      if (kind === 'shops') {
        for (const off of [-3.9, 3.9]) {
          road.sample(sm + off, _scS1);
          const xs = _scS1.x + _scS1.rx * lat, zs = _scS1.z + _scS1.rz * lat, cs = wallColour(land);
          scenePut(batches, 'shop', true, xs, ev.h - 0.15, zs, Math.atan2(-side * _scS1.rx, -side * _scS1.rz), 1, 0.9 + rng() * 0.25, 1, 0, 0, cs[0], cs[1], cs[2], j);
        }
      } else if (kind === 'terrace') {
        scenePut(batches, 'house_terrace', true, x, ev.h - 0.15, z, yaw, 1, 0.88 + rng() * 0.24, 1, 0, 0, c[0], c[1], c[2], j);
      } else if (kind === 'church') {
        scenePut(batches, 'church', true, x, ev.h - 0.3, z, yaw, 1, 1, 1, 0, 0, 1, 1, 1, j);
        blockers.push({ x, z, r: 16 });
      } else {
        const name = kind === 'semi' ? 'house_semi' : rng() < 0.6 ? 'house_cottage' : 'house_english';
        const sc = 0.92 + rng() * 0.14;
        scenePut(batches, name, true, x, ev.h - 0.15, z, yaw, sc, sc * (0.9 + rng() * 0.2), sc, 0, 0, c[0], c[1], c[2], j);
        // front boundary (wall or hedge) behind the pavement, with a gap for the gate / drive
        const drive = rng() < 0.45;
        const bk = rng() < 0.6 ? 'garden_wall' : 'hedge';
        const bc = bk === 'hedge' ? [lp.foliage[0], lp.foliage[1], lp.foliage[2]] : wallColour(land);
        const fl = side * (pave + 0.35);
        front(side, s + 0.5, s + (drive ? 10 : 7.5), fl, bk, bc);
        front(side, s + (drive ? 13.5 : 10), s + 17, fl, bk, bc);
        if (drive) {
          road.sample(s + 11.7, _scS1);
          const dl = side * (pave + setback * 0.5 + 0.4);
          const xd = _scS1.x + _scS1.rx * dl, zd = _scS1.z + _scS1.rz * dl;
          evalTerrain(xd, zd, s + 11.7, lp, _scEv2);
          scenePut(batches, 'driveway', true, xd, _scEv2.h - 0.02, zd, Math.atan2(_scS1.rx, _scS1.rz), 1, 1, Math.max(0.3, (setback + 0.8) / 8), 0, 0, 1, 1, 1, 0.9 + rng() * 0.15);
        }
        if (rng() < 0.6) {      // a garden shrub or flowers
          const fx = x + _scS0.tx * (rng() - 0.5) * 8 - side * _scS0.rx * (depth / 2 + setback * 0.5), fz = z + _scS0.tz * (rng() - 0.5) * 8 - side * _scS0.rz * (depth / 2 + setback * 0.5);
          evalTerrain(fx, fz, sm, lp, _scEv2);
          scenePut(batches, rng() < 0.5 ? 'flowers' : 'shrub', true, fx, _scEv2.h, fz, rng() * TAU, 1.2, 1.2, 1.2, 0, 0, lp.shrub[0], lp.shrub[1], lp.shrub[2], 1);
        }
      }
      blockers.push({ x, z, r: kind === 'church' ? 16 : 9 });
    }
  }
  yield;

  const bd = chunk.bounds;
  if (bd) {
    const area = ((bd.xMax - bd.xMin) * (bd.zMax - bd.zMin)) / 10000;
    let dStruct = 0, dNature = 0;
    for (const sq of [s0, (s0 + s1) / 2, s1]) {
      landscapeAt(sq, L);
      for (const X of [L.a, L.b]) {
        dStruct = Math.max(dStruct, X.houses.density * 2.5 + X.chimneys * 1.8);
        dNature = Math.max(dNature, X.treeDensity * (X.fields > 0 ? 2.6 : 1.8) + X.rocks + X.shrubs);
      }
    }

    // ---- 2. structures: houses (villages) and fairy chimneys (clumps) ----
    const nS = Math.round(area * dStruct);
    for (let i = 0; i < nS; i++) {
      if (i % SC.batch === SC.batch - 1) yield;
      const x = lerp(bd.xMin, bd.xMax, rng()), z = lerp(bd.zMin, bd.zMax, rng()), u = rng() * dStruct;
      const sRow = road.sAtZ(z);
      blendLand(landscapeAt(sRow, L), lp);
      const dh = lp.houseDensity * smoothstep(0.05, 0.5, valueNoise2(x / 260, z / 260, seed + 331)) * 2.5;
      const dc = lp.chimneys * smoothstep(-0.15, 0.45, fbm2(x / 120, z / 120, seed + 337, 2)) * 1.8;
      if (u >= dh + dc) continue;
      evalTerrain(x, z, sRow, lp, ev);
      if (ev.d > SC.maxDist || wet(ev.h, ev.lat) || inStop(ev.s, ev.lat) || ev.river > 0.1) continue;
      if (u < dh) {
        if (ev.d < clear + 7 || ev.d > 260 || blocked(x, z, SC.houseGap / 2)) continue;
        const yaw = Math.atan2(_evSample.x - x, _evSample.z - z) + (rng() - 0.5) * 0.5;
        const s = ev.s;
        let hMin = ev.h, hMax = ev.h;
        for (let k = 0; k < 4; k++) {
          evalTerrain(x + (k & 1 ? 4.5 : -4.5), z + (k & 2 ? 4 : -4), s, lp, _scEv2);
          hMin = Math.min(hMin, _scEv2.h); hMax = Math.max(hMax, _scEv2.h);
        }
        if (hMax - hMin > 3.2 || wet(hMin, ev.lat)) continue;
        const land = pickLand();
        const c = wallColour(land), sc = 0.92 + rng() * 0.16;
        let type = land.houses.type;
        if (type === 'house_english') type = rng() < 0.35 ? 'house_english' : rng() < 0.55 ? 'house_cottage' : 'house_semi';
        else if (type === 'house_indian') type = ev.d < 45 && rng() < 0.45 ? 'shop_indian' : rng() < 0.45 ? 'house_indian2' : 'house_indian';
        scenePut(batches, type, ev.d < SC.nearLod + 40, x, hMin - 0.1, z, yaw, sc, sc * (0.9 + rng() * 0.2), sc, 0, 0, c[0], c[1], c[2], 0.9 + rng() * 0.15);
        blockers.push({ x, z, r: SC.houseGap / 2 });
        // farmyard: a barn or an open shed behind the farmhouse
        if (lp.farm > 0.05 && rng() < lp.farm * 0.75) {
          const back = 17 + rng() * 8, ang = yaw + Math.PI + (rng() - 0.5) * 1.2;
          const bx = x + Math.sin(ang) * back, bz = z + Math.cos(ang) * back;
          evalTerrain(bx, bz, s, lp, _scEv2);
          if (_scEv2.d > clear + 10 && _scEv2.river < 0.02 && !wet(_scEv2.h, _scEv2.lat) && !blocked(bx, bz, 8)) {
            const shed = rng() < 0.4, wood = land.kit === 'alpine' ? [0.32, 0.2, 0.11] : rng() < 0.5 ? [0.36, 0.07, 0.05] : [0.24, 0.22, 0.2];
            scenePut(batches, shed ? 'farm_shed' : 'barn', _scEv2.d < SC.nearLod + 40, bx, _scEv2.h - 0.2, bz, yaw + (rng() < 0.5 ? 0 : Math.PI / 2) + (rng() - 0.5) * 0.1,
              1, 0.9 + rng() * 0.2, 1, 0, 0, wood[0], wood[1], wood[2], 0.9 + rng() * 0.15);
            blockers.push({ x: bx, z: bz, r: 9 });
          }
        }
      } else {
        if (ev.d < clear + 18 || blocked(x, z, 4)) continue;
        const sc = 0.65 + rng() * 0.8, sy = sc * (0.85 + rng() * 0.45), c = 0.9 + rng() * 0.18;
        scenePut(batches, 'fairy_chimney', ev.d < SC.nearLod, x, ev.h - 0.8, z, rng() * TAU, sc, sy, sc,
          (rng() - 0.5) * 0.06, (rng() - 0.5) * 0.06, lp.rock[0] * c, lp.rock[1] * c, lp.rock[2] * c, 0.9 + rng() * 0.15);
        blockers.push({ x, z, r: 3.4 * sc });
      }
    }
    yield;

    // ---- 3. nature: trees, rocks, shrubs ----
    const nN = Math.round(area * dNature);
    for (let i = 0; i < nN; i++) {
      if (i % SC.batch === SC.batch - 1) yield;
      const x = lerp(bd.xMin, bd.xMax, rng()), z = lerp(bd.zMin, bd.zMax, rng()), u = rng() * dNature;
      const sRow = road.sAtZ(z);
      blendLand(landscapeAt(sRow, L), lp);
      let dt = lp.treeDensity;
      if (dt > 0) {
        dt *= lerp(1, smoothstep(-0.2, 0.4, fbm2(x / 150, z / 150, seed + 341, 2)) * 1.8, lp.cluster);
        if (lp.fields > 0) dt *= lerp(1, fieldCell(x, z, seed, _scFc).edge < 3 ? 2.6 : 0.35, lp.fields);   // hedgerows
      }
      const dr = lp.rocks, ds = lp.shrubs;
      if (u >= dt + dr + ds) continue;
      evalTerrain(x, z, sRow, lp, ev);
      const d = ev.d;
      if (d < clear + 1 || d > SC.maxDist || wet(ev.h, ev.lat) || inStop(ev.s, ev.lat) || ev.river > 0.25 || (fps.length && blocked(x, z, 2))) continue;
      if (rng() > lerp(SC.nearFactor, 1, smoothstep(clear, clear + SC.rampFull, d))) continue;
      const near = d < SC.nearLod;
      if (u < dt) {
        if (ev.h - ev.roadY > lp.treeLine || blocked(x, z, 2.5)) continue;
        const wsum = lp.wBroad + lp.wPine + lp.wPalm;
        if (wsum <= 0) continue;
        const k = rng() * wsum;
        const name = k < lp.wBroad ? 'tree_broadleaf' : k < lp.wBroad + lp.wPine ? 'tree_pine' : 'tree_palm';
        const sc = name === 'tree_pine' ? 0.6 + Math.pow(rng(), 0.8) * 0.8 : 0.62 + Math.pow(rng(), 0.8) * 0.75;
        if (d < clear + 3.2 * sc) continue;             // keep the canopy, not just the trunk, off the clearance line
        const v = 0.82 + rng() * 0.32;
        let r = lp.foliage[0] * v * (1 + (rng() - 0.5) * 0.16), g = lp.foliage[1] * v, b = lp.foliage[2] * v * (1 + (rng() - 0.5) * 0.2);
        if (name === 'tree_broadleaf' && rng() < 0.1 * lp.autumn) { r *= 1.5; g *= 1.08; b *= 0.6; }
        scenePut(batches, name, near, x, ev.h - 0.15, z, rng() * TAU, sc * (0.92 + rng() * 0.16), sc, sc * (0.92 + rng() * 0.16),
          (rng() - 0.5) * 0.07, (rng() - 0.5) * 0.07, r, g, b, 0.85 + rng() * 0.25);
      } else if (u < dt + dr) {
        const sc = lerp(lp.rockScale0, lp.rockScale1, Math.pow(rng(), 2.2));
        if (d < clear + 1.6 * sc || blocked(x, z, 1.4 * sc)) continue;
        const c = 0.85 + rng() * 0.25;
        scenePut(batches, 'rock', near, x, ev.h - 0.15 * sc, z, rng() * TAU, sc * (0.8 + rng() * 0.4), sc * (0.7 + rng() * 0.5), sc * (0.8 + rng() * 0.4),
          (rng() - 0.5) * 0.4, (rng() - 0.5) * 0.4, lp.rock[0] * c, lp.rock[1] * c, lp.rock[2] * c, c);
        if (sc > 2) blockers.push({ x, z, r: 1.3 * sc });
      } else {
        const sc = 0.6 + rng() * 0.9, c = 0.85 + rng() * 0.3;
        if (d < clear + 1.5 * sc || blocked(x, z, 1.2)) continue;
        scenePut(batches, 'shrub', near, x, ev.h - 0.1, z, rng() * TAU, sc, sc * (0.8 + rng() * 0.4), sc, 0, 0,
          lp.shrub[0] * c, lp.shrub[1] * c, lp.shrub[2] * c, c);
      }
    }
  }
  yield;

  // ---- 4. M5 farmland life: hay bales in stubble fields, herds in pasture / open land ----
  if (bd) yield* buildFarmLife(chunk, batches, blocked, blockers, inStop, wet, clear);
  // ---- 5. M5 roadside: posts, signs, lamps, barriers, close hedges and walls, grass tufts and flowers ----
  yield* buildRoadside(chunk, batches);
  // ---- 6. Journey facts: the roadside soil markers in this chunk (factmarkers.js) ----
  buildChunkFactMarkers(chunk);
  // ---- 7. Save Soil flags, billboards, cross-road banners and bunting (banners.js; after the shapes above) ----
  yield;
  buildChunkBanners(chunk);
  flushScenery(chunk, batches);
}

const _flLand = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null };
const _flLp = makeLandParams();
const _flEv = { h: 0, d: 0, s: 0, lat: 0, roadY: 0, river: 0 };
function* buildFarmLife(chunk, batches, blocked, blockers, inStop, wet, clear) {
  const road = world.road, seed = world.leg.seed, rng = chunk.rng, bd = chunk.bounds;
  const lp = _flLp, L = _flLand, ev = _flEv, fc = _scFc;
  const tries = 26;
  let animals = 0;
  for (let i = 0; i < tries; i++) {
    if ((i & 7) === 7) yield;
    const x = lerp(bd.xMin, bd.xMax, rng()), z = lerp(bd.zMin, bd.zMax, rng());
    const sRow = road.sAtZ(z);
    blendLand(landscapeAt(sRow, L), lp);
    if (lp.animals <= 0.01 && lp.farm <= 0.01) continue;
    evalTerrain(x, z, sRow, lp, ev);
    if (ev.d < clear + 6 || ev.d > TUNING.scenery.maxDist * 0.8 || wet(ev.h, ev.lat) || ev.river > 0.05 || inStop(ev.s, ev.lat)) continue;
    let kindName = null;
    if (lp.fields > 0.3) kindName = FIELD_KINDS[fieldCell(x, z, seed, fc).kind].name;
    const land = rng() < L.t ? L.b : L.a;
    const hay = kindName === 'stubble' || (kindName === 'wheat' && rng() < 0.3);
    const graze = kindName ? FIELD_KINDS[fc.kind].graze : true;
    if (hay && rng() < lp.farm) {
      // a row of round bales across the field
      const a = rng() * TAU, n = 3 + ((rng() * 5) | 0);
      for (let k = 0; k < n; k++) {
        const bx = x + Math.sin(a) * k * 7 + (rng() - 0.5) * 2, bz = z + Math.cos(a) * k * 7 + (rng() - 0.5) * 2;
        evalTerrain(bx, bz, sRow, lp, _scEv2);
        if (_scEv2.d < clear + 3 || blocked(bx, bz, 1.2) || _scEv2.river > 0.05) continue;
        if (lp.fields > 0.3 && fieldCell(bx, bz, seed, _scFc).edge < 3) continue;
        const c = 0.85 + rng() * 0.2;
        scenePut(batches, 'hay_bale', _scEv2.d < TUNING.scenery.nearLod, bx, _scEv2.h - 0.05, bz, rng() * TAU, 1, 1, 1, 0, 0, 0.62 * c, 0.5 * c, 0.24 * c, 1);
      }
      continue;
    }
    if (!graze || animals >= TUNING.scenery.animalsMax) continue;
    const dens = lp.animals * (kindName ? 1.6 : 0.8);
    if (rng() > dens) continue;
    const type = rng() < 0.8 ? land.animals.type : land.animals.alt;
    const cols = ANIMAL_COLOURS[type] || ANIMAL_COLOURS.sheep;
    const herd = type === 'sheep' ? 5 + ((rng() * 8) | 0) : type === 'camel' ? 2 + ((rng() * 4) | 0) : 3 + ((rng() * 5) | 0);
    const spread = type === 'sheep' ? 14 : type === 'camel' ? 22 : 16;
    const base = (rng() * cols.length) | 0;
    for (let k = 0; k < herd && animals < TUNING.scenery.animalsMax; k++) {
      const ax = x + (rng() - 0.5) * spread * 2, az = z + (rng() - 0.5) * spread * 2;
      evalTerrain(ax, az, sRow, lp, _scEv2);
      if (_scEv2.d < clear + 2 || _scEv2.river > 0.05 || wet(_scEv2.h, _scEv2.lat) || blocked(ax, az, 1.5)) continue;
      if (lp.fields > 0.3 && fieldCell(ax, az, seed, _scFc).edge < 3) continue;
      _hexC.setHex(cols[rng() < 0.75 ? base : (rng() * cols.length) | 0]);
      const v = 0.9 + rng() * 0.2, sc = 0.9 + rng() * 0.2;
      scenePut(batches, rng() < 0.55 ? `${type}_g` : type, _scEv2.d < TUNING.scenery.nearLod * 1.3, ax, _scEv2.h - 0.03, az, rng() * TAU, sc, sc, sc, 0, 0,
        _hexC.r * v, _hexC.g * v, _hexC.b * v, 1);
      animals++;
    }
    blockers.push({ x, z, r: spread * 0.5 });
  }
}

// ---- Lake (per leg): basin parameters used by evalTerrain, and a flat water strip beside the road ----
const _lkS = makeSample();
function setupLake(leg, road) {
  const cfg = leg.lake;
  if (!cfg) return null;
  const side = cfg.side === 'far' ? -laneSign() : laneSign();
  let minY = Infinity;
  for (let s = cfg.from; s <= road.sMax; s += 10) { road.sample(s, _lkS); minY = Math.min(minY, _lkS.y); }
  return { side, from: cfg.from, y: minY - (cfg.drop ?? 1.6), depth: cfg.depth ?? 7, shore0: 18, shore1: 46, far0: 330, far1: 430 };
}

// Built on first use (buildWater), so loading this module never needs scene.js's sky uniforms ready.
let waterMaterial = null;
function getWaterMaterial() {
  if (waterMaterial) return waterMaterial;
  waterMaterial = new THREE.ShaderMaterial({
  uniforms: { ...fogUniforms(), ...skyUniforms, uTime: { value: 0 }, uDeep: { value: new THREE.Color(0x173f50) }, uShallow: { value: new THREE.Color(0x3d7c84) } },
  vertexShader: /* glsl */`
    varying vec3 vWorld;
    #include <fog_pars_vertex>
    void main() {
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorld = wp.xyz;
      vec4 mvPosition = viewMatrix * wp;
      gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`,
  fragmentShader: /* glsl */`
    uniform float uTime;
    uniform vec3 uDeep;
    uniform vec3 uShallow;
    varying vec3 vWorld;
    ${SKY_GLSL}
    #include <fog_pars_fragment>
    void main() {
      vec2 p = vWorld.xz;
      float t = uTime;
      // gradient of a few travelling waves -> a gently moving normal
      vec2 g = vec2(0.0);
      g += 0.050 * vec2(0.80, 0.60) * cos(dot(p, vec2(0.80, 0.60)) * 0.45 + t * 1.10);
      g += 0.035 * vec2(-0.55, 0.83) * cos(dot(p, vec2(-0.55, 0.83)) * 0.90 + t * 1.70);
      g += 0.022 * vec2(0.20, -0.98) * cos(dot(p, vec2(0.20, -0.98)) * 2.10 + t * 2.60);
      g += 0.014 * vec2(-0.93, -0.36) * cos(dot(p, vec2(-0.93, -0.36)) * 4.30 + t * 3.40);
      vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
      vec3 v = normalize(cameraPosition - vWorld);
      vec3 r = reflect(-v, n);
      r.y = abs(r.y);
      vec3 sky = skyColour(r);
      float fres = 0.04 + 0.96 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
      vec3 base = mix(uShallow, uDeep, smoothstep(15.0, 140.0, length(cameraPosition.xz - p)));
      vec3 col = mix(base, sky, clamp(fres * 0.9 + 0.1, 0.0, 1.0));
      col += uSunColor * pow(max(dot(r, uSunDir), 0.0), 240.0) * 2.5;
      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      #include <fog_fragment>
    }`,
  fog: true, side: THREE.DoubleSide,
  });
  return waterMaterial;
}

// Flat strip on the lake side, from just off the road to the far shore. Where the lake side is the
// inside of a bend, the strip is kept short of the bend centre so it never folds over the road.
function buildWater(lake, road) {
  const pos = [], idx = [];
  const sA = lake.from - 100, sB = road.sMax, step = 8;
  let rows = 0;
  for (let s = sA; s <= sB; s += step) {
    let kMax = 0;
    for (let q = -120; q <= 120; q += 20) {
      const k = road.kappaAt(s + q);
      if (-Math.sign(k) === lake.side) kMax = Math.max(kMax, Math.abs(k));   // k > 0 turns left: left is inside
    }
    const far = Math.min(460, kMax > 1e-5 ? 0.8 / kMax : 460);
    road.sample(s, _lkS);
    for (const lat of [lake.side * 12, lake.side * Math.max(14, far)]) pos.push(_lkS.x + _lkS.rx * lat, lake.y, _lkS.z + _lkS.rz * lat);
    rows++;
  }
  for (let r = 0; r < rows - 1; r++) {
    const a = r * 2, b = a + 1, c = a + 2, d = a + 3;
    if (lake.side > 0) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  const mesh = new THREE.Mesh(geo, getWaterMaterial());
  mesh.name = 'lake';
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  scene.add(mesh);
  return mesh;
}
function removeWater() {
  if (!world.water) return;
  scene.remove(world.water);
  world.water.geometry.dispose();   // the material is shared across legs
  world.water = null;
}

export { buildChunkScenery, buildWater, flushScenery, getSceneryParts, getWaterMaterial, removeWater, scenePut, setupLake };
