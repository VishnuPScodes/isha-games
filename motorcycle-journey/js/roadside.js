import * as THREE from 'three';
import { TUNING } from './config.js';
import { hash2i, hexToLinear, lerp, smoothstep, valueNoise2 } from './util.js';
import { gfx, world } from './state.js';
import { scene } from './scene.js';
import { laneSign, makeSample, onBridge } from './road.js';
import { blendLand, evalTerrain, landscapeAt, makeLandParams, terrainHeight } from './terrain.js';
import { getWaterMaterial, scenePut } from './scenery.js';
import { setPropGlow } from './props.js';

// ===== SECTION: ROADSIDE (M5) =====
// Close roadside detail that streams past and sells the speed, built per chunk into the chunk's instanced
// scenery batches (buildRoadside, a generator called from buildChunkScenery):
//   reflector posts every 50 m (rural), chevron boards on the outside of sharp bends, warning triangles before
//   them, round and direction signs, street lamps in towns, steel crash barriers on bends and drops (mountain
//   landscapes), hedges and dry-stone walls close to the road in England, and instanced grass tufts and flowers.
// Barriers, walls and hedges also go into a per-leg barrier map (world.roadside, lateral distance per 2 m of road
// and side) that the bike collides with (bike.js): hard lines (rails, walls, bridge parapets) can crash you, hedges
// only scrape (bike.js hitSurface: TUNING.crash rules). Other roadside props (posts, signs, lamps) get collision
// shapes through scenePut (scenery.js COLLIDERS). Per leg, buildBridgeStructures() adds the bridge decks, parapets, piers and river water.
const RS = TUNING.roadside;
const _rsLand = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null };
const _rsLp = makeLandParams();
const _rsEv = { h: 0, d: 0, s: 0, lat: 0, roadY: 0, river: 0 };
const _rs0 = makeSample(), _rs1 = makeSample();
const TUFT_BASE = hexToLinear(0x6f8f45);
const SIGN_COL = { temperate: [0.016, 0.11, 0.045], alpine: [0.016, 0.07, 0.3], desert: [0.02, 0.12, 0.06], forest: [0.02, 0.1, 0.05] };

// ---- barrier map ----
function resetRoadside(road, leg) {
  const step = 2, n = Math.ceil((road.sMax - road.sMin) / step) + 2;
  world.roadside = {
    step, sMin: road.sMin, n,
    lat: [new Float32Array(n).fill(Infinity), new Float32Array(n).fill(Infinity)],
    hard: [new Uint8Array(n), new Uint8Array(n)],
  };
  const tod = leg.timeOfDay;
  setPropGlow(tod === 'night' ? 1 : tod === 'day' ? 0 : 0.55);
}
function markBarrier(sa, sb, side, lat, hard) {
  const M = world.roadside;
  if (!M) return;
  const k = side < 0 ? 0 : 1;
  const i0 = Math.max(0, Math.floor((sa - M.sMin) / M.step)), i1 = Math.min(M.n - 1, Math.ceil((sb - M.sMin) / M.step));
  for (let i = i0; i <= i1; i++) {
    if (lat < M.lat[k][i]) { M.lat[k][i] = lat; M.hard[k][i] = hard ? 1 : 0; }
  }
}
// Lateral distance of the nearest solid roadside line on that side at s (Infinity if none); out.hard set too.
const _bar = { lat: Infinity, hard: false };
function barrierAt(s, side) {
  const M = world.roadside;
  _bar.lat = Infinity; _bar.hard = false;
  if (!M) return _bar;
  const i = Math.round((s - M.sMin) / M.step);
  if (i < 0 || i >= M.n) return _bar;
  const k = side < 0 ? 0 : 1;
  _bar.lat = M.lat[k][i]; _bar.hard = M.hard[k][i] === 1;
  return _bar;
}

// ---- per-chunk roadside generator ----
function* buildRoadside(chunk, batches) {
  const road = world.road, leg = world.leg, seed = leg.seed, rng = chunk.rng;
  const R = TUNING.road, edge = R.width / 2 + R.shoulder, ks = laneSign();
  const s0 = chunk.s0, s1 = chunk.s1, stopS = road.length;
  const L = _rsLand, lp = _rsLp, S0 = _rs0, ev = _rsEv;
  const nearStop = (s) => s > stopS - 70 && s < stopS + 160;
  const put = (name, near, s, lat, yOff, yaw, sx, sy, sz, r, g, b, j) => {
    road.sample(s, S0);
    const x = S0.x + S0.rx * lat, z = S0.z + S0.rz * lat;
    let y;
    if (Math.abs(lat) < TUNING.terrain.flatHalf - 0.5) y = S0.y - 0.05;
    else { evalTerrain(x, z, s, lp, ev); if (ev.river > 0.05) return false; y = ev.h; }
    scenePut(batches, name, near, x, y + yOff, z, S0.theta + yaw, sx, sy, sz, 0, 0, r, g, b, j);
    return true;
  };
  const land = (s) => blendLand(landscapeAt(s, L), lp);
  const town = () => lp.terrace > 0.5;

  // 1. reflector posts (both sides, rural)
  for (let s = Math.ceil(s0 / RS.postEvery) * RS.postEvery; s < s1; s += RS.postEvery) {
    if (s < 30 || nearStop(s) || onBridge(s, 8)) continue;
    land(s);
    if (town()) continue;
    for (const side of [-1, 1]) put('reflector_post', true, s + side * 0.5, side * (edge + 0.75), 0, Math.PI, 1, 1, 1, 1, 1, 1, 0.95 + rng() * 0.1);
  }
  yield;

  // 2. bends: chevrons on the outside, a warning triangle before each bend, crash barriers (mountain kits)
  const kBend = 1 / 260, kChev = 1 / 200;
  for (let s = Math.ceil(s0 / 4) * 4; s < s1; s += 4) {
    if (s < 30 || nearStop(s)) continue;
    const onBr = onBridge(s, 5);
    const k = road.kappaAt(s), ak = Math.abs(k);
    const outside = k > 0 ? 1 : -1;            // k > 0 turns left: the right side (+) is the outside
    if ((s % 20) === 0) {
      land(s);
      if (!town() && !onBr) {
        if (ak > kChev && !onBr) put('sign_chevron', true, s, outside * (edge + 1.7), 0, Math.PI, 1, 1, 1, 1, 1, 1, 1);
        const ka = Math.abs(road.kappaAt(s + 110)), kb = Math.abs(road.kappaAt(s + 90));
        if (ka > kChev && kb <= kChev && ak < kBend) put('sign_warning', true, s, ks * (edge + 1.9), 0, Math.PI, 1, 1, 1, 1, 1, 1, 1);
      }
    }
    if (onBr) continue;
    land(s);
    if (lp.guard > 0.05 && !town()) {
      for (const side of [-1, 1]) {
        let want = side === outside && ak > 1 / 340;
        if (!want && (s % 8) === 0) {
          road.sample(s, S0);
          evalTerrain(S0.x + S0.rx * side * 16, S0.z + S0.rz * side * 16, s, lp, ev);
          want = ev.h < S0.y - 2.2;
        }
        if (!want) continue;
        if (valueNoise2(s / 90, side * 3.3, seed + 501) * 0.5 + 0.5 > lp.guard * 1.3) continue;
        const lat = side * (edge + RS.guardLat);
        road.sample(s, S0); road.sample(s + 4, _rs1);
        const x0 = S0.x + S0.rx * lat, z0 = S0.z + S0.rz * lat, x1 = _rs1.x + _rs1.rx * lat, z1 = _rs1.z + _rs1.rz * lat;
        batches.noCol = true;                     // the barrier map handles these lines (bike.js)
        scenePut(batches, 'guardrail', true, (x0 + x1) / 2, (S0.y + _rs1.y) / 2 - 0.05, (z0 + z1) / 2, Math.atan2(x1 - x0, z1 - z0) + (side > 0 ? 0 : Math.PI),
          1, 1, Math.hypot(x1 - x0, z1 - z0) / 4, 0, 0, 1, 1, 1, 0.95 + rng() * 0.08);
        batches.noCol = false;
        markBarrier(s, s + 4, side, edge + RS.guardLat - 0.1, true);
      }
    }
    // 3. hedges and dry-stone walls close to the road (England)
    if (lp.nearHedge > 0.02 && !town()) {
      for (const side of [-1, 1]) {
        if (valueNoise2(s / 70, side * 5.1, seed + 511) * 0.5 + 0.5 > lp.nearHedge) continue;
        if (hash2i(Math.round(s / 4), side, seed + 513) < 0.05) continue;            // field gates
        const M = world.roadside, bi = M ? Math.round((s - M.sMin) / M.step) : -1;
        if (M && bi >= 0 && bi < M.n && M.lat[side < 0 ? 0 : 1][bi] < edge + 1.5) continue;   // a crash barrier is here
        const wall = valueNoise2(s / 210, side * 2.7, seed + 517) > 0.3;
        const lat = side * (edge + RS.hedgeLat + (wall ? -0.3 : 0));
        road.sample(s, S0); road.sample(s + 4, _rs1);
        const x0 = S0.x + S0.rx * lat, z0 = S0.z + S0.rz * lat, x1 = _rs1.x + _rs1.rx * lat, z1 = _rs1.z + _rs1.rz * lat;
        const v = 0.85 + rng() * 0.25;
        batches.noCol = true;
        scenePut(batches, wall ? 'wall' : 'hedge', true, (x0 + x1) / 2, (S0.y + _rs1.y) / 2 - 0.06, (z0 + z1) / 2, Math.atan2(x1 - x0, z1 - z0),
          1, wall ? 1 : 0.8 + rng() * 0.35, Math.hypot(x1 - x0, z1 - z0) / 4, 0, 0, lp.foliage[0] * v, lp.foliage[1] * v, lp.foliage[2] * v, v);
        batches.noCol = false;
        markBarrier(s, s + 4, side, Math.abs(lat) - (wall ? 0.35 : 0.6), wall);
      }
    }
    if ((s & 63) === 0) yield;
  }
  yield;

  // 4. signs on the kerb side (grids), street lamps in towns
  for (let s = Math.ceil(s0 / RS.signEvery) * RS.signEvery + 60; s < s1; s += RS.signEvery) {
    if (nearStop(s) || onBridge(s, 10) || hash2i(Math.round(s / RS.signEvery), 1, seed + 521) > 0.6) continue;
    land(s);
    put('sign_round', true, s, ks * (edge + 1.9), 0, Math.PI, 1, 1, 1, 1, 1, 1, 1);
  }
  for (let s = Math.ceil((s0 - 230) / 700) * 700 + 230; s < s1; s += 700) {
    if (s < s0 || nearStop(s) || onBridge(s, 10) || hash2i(Math.round(s / 700), 2, seed + 523) > 0.65) continue;
    landscapeAt(s, L);
    const kit = (L.t > 0.5 ? L.b : L.a).kit, c = SIGN_COL[kit] || SIGN_COL.temperate;
    land(s);
    put('sign_direction', true, s, ks * (edge + 3.2), 0, Math.PI, 1, 1, 1, c[0], c[1], c[2], 1);
  }
  for (let s = Math.ceil(s0 / RS.lampEvery) * RS.lampEvery; s < s1; s += RS.lampEvery) {
    land(s);
    if (!town() || nearStop(s) || onBridge(s, 4)) continue;
    const side = (Math.round(s / RS.lampEvery) & 1) ? 1 : -1, lat = side * (edge + 0.65);
    road.sample(s, S0);
    scenePut(batches, 'lamp_post', true, S0.x + S0.rx * lat, S0.y + 0.14, S0.z + S0.rz * lat, Math.atan2(-side * S0.rx, -side * S0.rz), 1, 1, 1, 0, 0, 1, 1, 1, 1);
  }
  yield;

  // 5. grass tufts and flowers on the verges (no shadows)
  const n = gfx.low ? RS.tuftsLow : RS.tufts;
  for (let i = 0; i < n; i++) {
    if ((i & 63) === 63) yield;
    const s = lerp(s0, s1, rng()), side = rng() < 0.5 ? -1 : 1;
    if (nearStop(s) || onBridge(s, 3)) continue;
    landscapeAt(s, L);
    land(s);
    const inTown = town();
    const off = 0.35 + Math.pow(rng(), 1.7) * 17;
    if (inTown && off < 4) continue;
    const lat = side * (edge + off);
    const dry = L.kitW.desert;
    const flower = rng() < 0.16 * (1 - dry) * (1 - lp.terrace * 0.7);
    const v = 0.8 + rng() * 0.4;
    const pr = lerp(lp.pal0[0], lp.verge[0], 0.25 + 0.5 * dry), pg = lerp(lp.pal0[1], lp.verge[1], 0.25 + 0.5 * dry), pb = lerp(lp.pal0[2], lp.verge[2], 0.25 + 0.5 * dry);
    const sc = (0.7 + rng() * 0.8) * (dry > 0.5 ? 0.8 : 1);
    put(flower ? 'flowers' : 'grass_tuft', false, s, lat, -0.02, rng() * 6.283, sc, sc * (0.8 + rng() * 0.5), sc,
      (pr / TUFT_BASE[0]) * 1.15 * v, (pg / TUFT_BASE[1]) * 1.1 * v, (pb / TUFT_BASE[2]) * 1.1 * v, 1);
  }
}

// ---- per-leg bridge structures: deck, parapets, piers and the river ----
const _brMats = {};
function brMat(key) {
  if (!_brMats.concrete) {
    _brMats.concrete = new THREE.MeshLambertMaterial({ color: 0xa09b90 });
    _brMats.dark = new THREE.MeshLambertMaterial({ color: 0x6d6a64 });
    _brMats.steel = new THREE.MeshStandardMaterial({ color: 0x9ea4a8, roughness: 0.4, metalness: 0.7 });
  }
  return _brMats[key];
}
const _bM = new THREE.Matrix4(), _bQ = new THREE.Quaternion(), _bE = new THREE.Euler(0, 0, 0, 'YXZ'), _bP = new THREE.Vector3(), _bS = new THREE.Vector3();
function buildBridgeStructures() {
  removeBridgeStructures();
  const road = world.road, R = TUNING.road, edge = R.width / 2 + R.shoulder;
  if (!road || !world.bridges.length) return;
  const group = new THREE.Group();
  group.name = 'bridges';
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const lists = { concrete: [], dark: [], steel: [] };
  const box = (mat, x, y, z, yaw, pitch, w, h, d) => {
    _bE.set(pitch, yaw, 0);
    _bQ.setFromEuler(_bE);
    _bM.compose(_bP.set(x, y, z), _bQ, _bS.set(w, h, d));
    lists[mat].push(_bM.clone());
  };
  const smp = makeSample(), smp2 = makeSample();
  for (const b of world.bridges) {
    const sa = b.sA - 6, sb = b.sB + 6, step = 4;
    for (let s = sa; s < sb; s += step) {
      road.sample(s, smp); road.sample(s + step, smp2);
      const mx = (smp.x + smp2.x) / 2, my = (smp.y + smp2.y) / 2, mz = (smp.z + smp2.z) / 2;
      const yaw = Math.atan2(smp2.x - smp.x, smp2.z - smp.z), pitch = -Math.atan2(smp2.y - smp.y, step);
      const len = Math.hypot(smp2.x - smp.x, smp2.z - smp.z, smp2.y - smp.y) + 0.05;
      if (s >= b.sA - 1 && s < b.sB + 1) box('concrete', mx, my - 0.62, mz, yaw, pitch, 2 * edge + 1.4, 1.2, len);       // deck slab
      for (const side of [-1, 1]) {
        const lat = side * (edge + 0.45);
        const px = mx + smp.rx * lat, pz = mz + smp.rz * lat;
        box('concrete', px, my + 0.42, pz, yaw, pitch, 0.42, 0.95, len);                                                 // parapet
        box('steel', px, my + 1.02, pz, yaw, pitch, 0.12, 0.1, len);                                                     // hand rail
        if (s >= b.sA - 1 && s < b.sB + 1) box('dark', mx + smp.rx * side * (edge + 0.75), my - 0.3, mz + smp.rz * side * (edge + 0.75), yaw, pitch, 0.12, 0.5, len);
      }
    }
    markBarrier(sa, sb, -1, edge + 0.2, true);
    markBarrier(sa, sb, 1, edge + 0.2, true);
    // piers where the ground is well below the deck
    const nP = Math.max(1, Math.floor((b.sB - b.sA) / 22));
    for (let i = 1; i < nP + 1; i++) {
      const s = b.sA + ((b.sB - b.sA) * i) / (nP + 1);
      road.sample(s, smp);
      for (const side of [-1, 1]) {
        const lat = side * 3.2, x = smp.x + smp.rx * lat, z = smp.z + smp.rz * lat;
        const g = terrainHeight(x, z, s);
        const top = smp.y - 1.2, hgt = top - g + 1.5;
        if (hgt < 2) continue;
        box('concrete', x, top - hgt / 2, z, smp.theta, 0, 1.6, hgt, 1.2);
      }
    }
    // river water: a strip following the channel's centre line (with its meander) across the corridor
    if (b.water) {
      const pos = [], idx = [];
      const hw = b.half + Math.min(b.bank * 0.5, 10);
      let rows = 0;
      for (let a = -470; a <= 470; a += 10) {
        const m = b.meander * valueNoise2(a / 160, 0.5, b.seed) * smoothstep(45, 140, Math.abs(a));
        const cx = b.x + b.rx * a - b.tx * m, cz = b.z + b.rz * a - b.tz * m;
        pos.push(cx - b.tx * hw, b.waterY, cz - b.tz * hw, cx + b.tx * hw, b.waterY, cz + b.tz * hw);
        rows++;
      }
      for (let r = 0; r < rows - 1; r++) { const q = r * 2; idx.push(q, q + 2, q + 1, q + 1, q + 2, q + 3); }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx);
      geo.computeBoundingSphere();
      const water = new THREE.Mesh(geo, getWaterMaterial());
      water.name = 'river';
      group.add(water);
    }
  }
  for (const key of Object.keys(lists)) {
    const L = lists[key];
    if (!L.length) continue;
    const im = new THREE.InstancedMesh(boxGeo, brMat(key), L.length);
    for (let i = 0; i < L.length; i++) im.setMatrixAt(i, L[i]);
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    im.castShadow = !gfx.low; im.receiveShadow = true;
    group.add(im);
  }
  group.userData.boxGeo = boxGeo;
  scene.add(group);
  world.bridgeGroup = group;
}
function removeBridgeStructures() {
  const g = world.bridgeGroup;
  if (!g) return;
  scene.remove(g);
  g.traverse((o) => { if (o.isMesh && o.geometry && o.geometry !== g.userData.boxGeo) o.geometry.dispose(); if (o.isInstancedMesh) o.dispose(); });
  g.userData.boxGeo.dispose();
  world.bridgeGroup = null;
}

export { barrierAt, buildBridgeStructures, buildRoadside, markBarrier, removeBridgeStructures, resetRoadside };
