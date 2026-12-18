import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { TUNING } from './config.js';
import { clamp, lerp, mulberry32 } from './util.js';
import { game, gfx, world } from './state.js';
import { scene } from './scene.js';
import { laneLateral, makeSample } from './road.js';
import { blendLand, landscapeAt, makeLandParams } from './terrain.js';
import { player, startCrash } from './bike.js';
import { lead } from './rider.js';
import { audio } from './audio.js';

// ===== SECTION: TRAFFIC (M5) =====
// Cars, vans, lorries, buses and motorcycles built from shapes, driving both ways in the correct lanes for the leg's
// driveSide. A fixed pool per type is drawn with one InstancedMesh per type and material (paint colour per
// instance), so nothing is allocated per frame. Vehicles follow the road through road.sample(s) at a lane offset;
// same-direction traffic is slower than Sadhguru (60-120 km/h), so he and the player catch it.
// Behaviour: each vehicle keeps a target speed (type range, slower in towns and through tight bends) and follows
// the nearest thing ahead in its lane (other vehicles, the player, Sadhguru), braking down to a stop if needed,
// so nothing drives through anyone. Oncoming vehicles stay in their lane (they ease towards their kerb when a
// rider is in it). Hitting one at speed triggers the bike's crash routine (crashes never fail a leg); after the
// respawn, traffic near the player is cleared. Density per landscape (LANDSCAPES[*].traffic, vehicles per km).
// API for the lead rider (rider.js): trafficAhead(s, lat, maxDist), oncomingClear(s0, s1).
const TT = TUNING.traffic;
const TYPES = {
  car:   { len: 4.4, wid: 1.82, cap: 12, speed: [85, 120] },
  van:   { len: 5.3, wid: 2.0, cap: 5, speed: [80, 108] },
  truck: { len: 9.6, wid: 2.5, cap: 4, speed: [68, 90] },
  bus:   { len: 11.8, wid: 2.55, cap: 3, speed: [65, 88] },
  moto:  { len: 2.2, wid: 0.8, cap: 5, speed: [80, 118] },
};
const TYPE_NAMES = Object.keys(TYPES);
const PAINT = {
  temperate: { car: [0xb8bcc2, 0xeeeeea, 0x1c1d20, 0x1f2f55, 0x9e1f1f, 0x2b4a36, 0x6b7078, 0x3a5f9a, 0xc9b99a], van: [0xf0f0ec, 0xeeeeea, 0x1f3d7a, 0xb8bcc2],
    truck: [0xeeeeea, 0x1f3d7a, 0x9e1f1f, 0x2b4a36], bus: [0xb3201c, 0xb3201c, 0x1f5e9c], moto: [0x1c1d20, 0x9e1f1f, 0xb8bcc2] },
  alpine: { car: [0xb8bcc2, 0xeeeeea, 0x1c1d20, 0x2c3a5a, 0x7a1a1a, 0x5a6068, 0x6e7f5a], van: [0xeeeeea, 0xb8bcc2, 0xd8b52a],
    truck: [0xeeeeea, 0x8a1c1c, 0x2c4a7a], bus: [0xe8b21c, 0xe8b21c, 0xeeeeea], moto: [0x1c1d20, 0xd06018, 0xeeeeea] },
  desert: { car: [0xeeeeea, 0xd9cfbd, 0xb8bcc2, 0x8a7a64, 0x1c1d20], van: [0xeeeeea, 0xd9cfbd], truck: [0xeeeeea, 0xd8721c, 0x2a5fa8],
    bus: [0xeeeeea, 0x2a5fa8], moto: [0x1c1d20, 0x9e1f1f] },
  forest: { car: [0xeeeeea, 0xb8bcc2, 0x9e1f1f, 0x1c1d20, 0x2a5fa8, 0xd9cfbd], van: [0xeeeeea, 0xe0b52a], truck: [0xd8721c, 0xe0b52a, 0x2a5fa8, 0x2f8a4a],
    bus: [0x2a5fa8, 0x3c8c4a, 0xd8721c, 0xb3201c], moto: [0x1c1d20, 0x9e1f1f, 0x2a5fa8, 0xb8bcc2] },
};

const T = {
  built: false, meshes: {}, vehicles: [], active: [], spawnT: 0, wasCrashed: false, rng: mulberry32(1), group: null,
  lampF: null, lampR: null, visible: true,
};
const _sm = makeSample();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3(), _s1 = new THREE.Vector3(1, 1, 1), _s0 = new THREE.Vector3(0, 0, 0), _c = new THREE.Color();
const _tLand = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null };
const _tLp = makeLandParams();

// ---------- vehicle geometry (merged per material) ----------
function prep(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  return g;
}
function shapeKit() {
  const parts = { paint: [], glass: [], dark: [], trim: [], cargo: [], lampF: [], lampR: [] };
  const add = (part, geo, x, y, z, rx = 0, ry = 0, rz = 0) => {
    geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz); geo.translate(x, y, z);
    parts[part].push(prep(geo));
  };
  return {
    parts,
    box: (part, w, h, d, x, y, z, rx, ry, rz) => add(part, new THREE.BoxGeometry(w, h, d), x, y, z, rx, ry, rz),
    rbox: (part, w, h, d, r, x, y, z) => add(part, new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2, h / 2, d / 2) * 0.98), x, y, z),
    wheel: (r, w, x, y, z) => add('dark', new THREE.CylinderGeometry(r, r, w, 14), x, y, z, 0, 0, Math.PI / 2),
    frustum: (part, wb, db, wt, dt, h, x, y, z) => {
      const g = new THREE.BoxGeometry(1, 1, 1);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const top = p.getY(i) > 0;
        p.setXYZ(i, p.getX(i) * (top ? wt : wb), p.getY(i) * h, p.getZ(i) * (top ? dt : db));
      }
      const ng = g.toNonIndexed(); ng.computeVertexNormals();
      add(part, ng, x, y, z);
    },
  };
}
function buildCar() {
  const k = shapeKit();
  k.rbox('paint', 1.8, 0.64, 4.36, 0.14, 0, 0.64, 0);
  k.frustum('glass', 1.64, 2.3, 1.38, 1.7, 0.5, 0, 1.2, -0.25);
  k.box('paint', 1.4, 0.06, 1.72, 0, 1.47, -0.27);
  k.box('dark', 1.86, 0.2, 0.14, 0, 0.42, 2.17); k.box('dark', 1.86, 0.2, 0.14, 0, 0.42, -2.17);
  k.box('dark', 0.8, 0.16, 0.04, 0, 0.66, 2.19);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.wheel(0.33, 0.24, sx * 0.8, 0.33, sz * 1.38);
  for (const sx of [-1, 1]) { k.box('lampF', 0.36, 0.12, 0.05, sx * 0.6, 0.8, 2.19); k.box('lampR', 0.34, 0.14, 0.05, sx * 0.64, 0.82, -2.19); }
  for (const sx of [-1, 1]) k.box('dark', 0.08, 0.06, 0.18, sx * 0.94, 1.0, 0.75);
  return k.parts;
}
function buildVan() {
  const k = shapeKit();
  k.rbox('paint', 1.98, 1.9, 3.95, 0.16, 0, 1.25, -0.62);
  k.rbox('paint', 1.96, 0.78, 1.25, 0.14, 0, 0.72, 1.95);
  k.box('glass', 1.84, 0.72, 0.06, 0, 1.55, 1.5, -0.45);
  for (const sx of [-1, 1]) k.box('glass', 0.04, 0.55, 0.9, sx * 0.995, 1.62, 1.0);
  k.box('dark', 2.02, 0.22, 0.14, 0, 0.42, 2.58); k.box('dark', 2.02, 0.22, 0.14, 0, 0.42, -2.6);
  for (const sx of [-1, 1]) for (const z of [1.7, -1.8]) k.wheel(0.36, 0.26, sx * 0.86, 0.36, z);
  for (const sx of [-1, 1]) { k.box('lampF', 0.32, 0.16, 0.05, sx * 0.68, 0.9, 2.58); k.box('lampR', 0.16, 0.4, 0.05, sx * 0.86, 0.95, -2.61); }
  return k.parts;
}
function buildTruck() {
  const k = shapeKit();
  k.rbox('paint', 2.45, 2.55, 2.2, 0.18, 0, 1.85, 3.55);
  k.box('glass', 2.25, 0.95, 0.06, 0, 2.45, 4.66);
  for (const sx of [-1, 1]) k.box('glass', 0.04, 0.7, 0.9, sx * 1.23, 2.45, 3.9);
  k.box('cargo', 2.5, 2.95, 7.1, 0, 2.08, -1.05);
  k.box('dark', 1.9, 0.45, 9.3, 0, 0.75, 0);
  k.box('dark', 2.4, 0.3, 0.16, 0, 0.62, 4.72);
  for (const sx of [-1, 1]) for (const z of [3.4, -2.3, -3.55]) k.wheel(0.5, 0.36, sx * 1.02, 0.5, z);
  for (const sx of [-1, 1]) { k.box('lampF', 0.36, 0.18, 0.05, sx * 0.88, 0.85, 4.74); k.box('lampR', 0.3, 0.16, 0.05, sx * 1.05, 0.7, -4.62); }
  return k.parts;
}
function buildBus() {
  const k = shapeKit();
  k.rbox('paint', 2.55, 2.95, 11.8, 0.22, 0, 1.8, 0);
  k.box('glass', 2.58, 0.95, 9.6, 0, 2.25, -0.6);
  k.box('glass', 2.36, 1.45, 0.06, 0, 2.0, 5.91);
  k.box('trim', 2.3, 0.22, 10.5, 0, 3.33, -0.3);
  for (const sx of [-1, 1]) for (const z of [3.9, -3.7]) k.wheel(0.5, 0.36, sx * 1.04, 0.5, z);
  for (const sx of [-1, 1]) { k.box('lampF', 0.34, 0.18, 0.05, sx * 0.9, 0.75, 5.91); k.box('lampR', 0.22, 0.4, 0.05, sx * 1.05, 0.9, -5.91); }
  return k.parts;
}
function buildMoto() {
  const k = shapeKit();
  k.rbox('paint', 0.34, 0.42, 1.2, 0.1, 0, 0.78, 0.05);
  k.wheel(0.32, 0.12, 0, 0.32, 0.72); k.wheel(0.32, 0.12, 0, 0.32, -0.72);
  k.box('dark', 0.44, 0.62, 0.32, 0, 1.38, -0.12, 0.45);
  k.rbox('paint', 0.3, 0.3, 0.32, 0.12, 0, 1.78, 0.05);
  for (const sx of [-1, 1]) k.box('dark', 0.12, 0.45, 0.14, sx * 0.2, 0.95, 0.1);
  k.box('lampF', 0.16, 0.12, 0.05, 0, 0.98, 0.68);
  k.box('lampR', 0.14, 0.08, 0.04, 0, 0.92, -0.62);
  return k.parts;
}
const BUILDERS = { car: buildCar, van: buildVan, truck: buildTruck, bus: buildBus, moto: buildMoto };

function buildTraffic() {
  if (T.built) return;
  T.built = true;
  T.lampF = new THREE.MeshBasicMaterial({ color: 0xffffff });
  T.lampR = new THREE.MeshBasicMaterial({ color: 0xff2a1a });
  const mats = {
    paint: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.35 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x1b232c, roughness: 0.06, metalness: 0.2, envMapIntensity: 1.3 }),
    dark: new THREE.MeshLambertMaterial({ color: 0x171819 }),
    trim: new THREE.MeshLambertMaterial({ color: 0xd8d8d2 }),
    cargo: new THREE.MeshLambertMaterial({ color: 0xdcd9d0 }),
    lampF: T.lampF, lampR: T.lampR,
  };
  T.group = new THREE.Group();
  T.group.name = 'traffic';
  let id = 0;
  for (const name of TYPE_NAMES) {
    const def = TYPES[name], parts = BUILDERS[name]();
    T.meshes[name] = [];
    for (const key of Object.keys(parts)) {
      if (!parts[key].length) continue;
      const geo = mergeGeometries(parts[key], false);
      for (const g of parts[key]) g.dispose();
      const im = new THREE.InstancedMesh(geo, mats[key], def.cap);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      if (key === 'paint') {
        im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(def.cap * 3).fill(1), 3);
        im.userData.paint = true;
      }
      im.frustumCulled = false;
      im.castShadow = key !== 'lampF' && key !== 'lampR';
      im.receiveShadow = key === 'paint' || key === 'cargo';
      _m.compose(_p.set(0, -999, 0), _q.identity(), _s0);
      for (let i = 0; i < def.cap; i++) im.setMatrixAt(i, _m);
      im.name = `traffic_${name}_${key}`;
      T.meshes[name].push(im);
      T.group.add(im);
    }
    for (let i = 0; i < def.cap; i++) {
      T.vehicles.push({ id: id++, type: name, def, slot: i, active: false, s: 0, dir: 1, lat: 0, latT: 0, v: 0, vCruise: 0, vDes: 0,
        town: 1, timer: 0, rel: 0, len: def.len, wid: def.wid, yaw: 0 });
    }
  }
  scene.add(T.group);
}

function setTrafficLights(level) {
  // level 0 day .. 1 night: headlamps / tail lamps glow (HDR values feed the bloom at night)
  T.lampF.color.setRGB(lerp(0.95, 5.0, level), lerp(0.95, 4.6, level), lerp(0.9, 3.8, level));
  T.lampR.color.setRGB(lerp(0.55, 3.2, level), lerp(0.05, 0.22, level), lerp(0.04, 0.16, level));
}

function hideVehicle(v) {
  v.active = false;
  _m.compose(_p.set(0, -999, 0), _q.identity(), _s0);
  for (const im of T.meshes[v.type]) { im.setMatrixAt(v.slot, _m); im.instanceMatrix.needsUpdate = true; }
}

// ---------- spawning ----------
function landAt(s) { return blendLand(landscapeAt(s, _tLand), _tLp); }
function pickType(kitW) {
  // pick a kit by weight, then a type by that kit's mix (via the resolved landscape that carries it)
  const L = _tLand.t > 0.5 ? _tLand.b : _tLand.a;
  const mix = L.mix;
  let tot = 0;
  for (const n of TYPE_NAMES) tot += mix[n] || 0;
  let u = T.rng() * tot;
  for (const n of TYPE_NAMES) { u -= mix[n] || 0; if (u <= 0) return n; }
  void kitW;
  return 'car';
}
function laneFor(dir) { return dir > 0 ? laneLateral() : -laneLateral(); }

function trySpawn(s, dir) {
  const road = world.road;
  if (s < road.sMin + 40 || s > road.length - 160) return false;
  landAt(s);
  const name = pickType(_tLand.kitW);
  let veh = null;
  for (const v of T.vehicles) if (!v.active && v.type === name) { veh = v; break; }
  if (!veh) return false;
  const lat = laneFor(dir);
  for (const o of T.active) if (o.dir === dir && Math.abs(o.s - s) < TT.minSpacing + (o.len + veh.len) / 2) return false;
  if (dir > 0 && Math.abs(s - lead.s) < 40) return false;
  const kit = (_tLand.t > 0.5 ? _tLand.b : _tLand.a).kit;
  const pal = (PAINT[kit] || PAINT.temperate)[name];
  _c.setHex(pal[(T.rng() * pal.length) | 0]);
  const shade = 0.9 + T.rng() * 0.15;
  for (const im of T.meshes[name]) if (im.userData.paint) { im.setColorAt(veh.slot, _c.multiplyScalar(shade)); im.instanceColor.needsUpdate = true; }
  const sp = veh.def.speed;
  veh.active = true; veh.dir = dir; veh.s = s; veh.lat = lat; veh.latT = lat;
  veh.vCruise = lerp(sp[0], sp[1], T.rng()) / 3.6;
  veh.town = _tLp.terrace > 0.5 ? TT.townSlow : 1;
  veh.vDes = veh.vCruise * veh.town;
  veh.v = veh.vDes;
  veh.timer = T.rng() * 0.5;
  veh.rel = Math.sign(s - player.s) || 1;
  T.active.push(veh);
  return true;
}

function desiredCount() {
  const road = world.road;
  if (!road) return 0;
  landAt(clamp(player.s + 500, road.sMin, road.sMax));
  const pool = gfx.low ? TT.poolLow : TT.pool;
  return Math.min(pool, Math.round(_tLp.traffic * TT.window * (gfx.low ? TT.lowDensity : 1)));
}

function resetTraffic() {
  buildTraffic();
  for (const v of T.vehicles) if (v.active) hideVehicle(v);
  T.active.length = 0;
  T.rng = mulberry32(((world.leg ? world.leg.seed : 1) * 2654435761) >>> 0);
  T.spawnT = 0;
  T.wasCrashed = false;
  const tod = world.leg ? world.leg.timeOfDay : 'day';
  setTrafficLights(tod === 'night' ? 1 : tod === 'day' ? 0 : 0.5);
  T.group.visible = true;
  // initial population spread ahead of the start
  const want = desiredCount();
  for (let i = 0, tries = 0; i < want && tries < want * 4; tries++) {
    const s = player.s + lerp(140, TT.spawnAhead[1], T.rng());
    if (trySpawn(s, T.rng() < 0.6 ? -1 : 1)) i++;
  }
}

function clearTraffic() {
  if (!T.built) return;
  for (const v of T.vehicles) if (v.active) hideVehicle(v);
  T.active.length = 0;
  T.group.visible = false;
}

function removeAt(i) {
  const v = T.active[i];
  hideVehicle(v);
  T.active[i] = T.active[T.active.length - 1];
  T.active.pop();
}

// ---------- per frame ----------
// Nearest obstacle ahead of vehicle v in its lane (module scratch, no per-frame closures).
const _ob = { gap: Infinity, vo: 0 };
function consider(v, s, lat, wid, len, along) {
  if (Math.abs(lat - v.lat) > (v.wid + wid) / 2 + 0.5) return;
  const g = (s - v.s) * v.dir - (v.len + len) / 2;
  if (g > -1.5 && g < _ob.gap) { _ob.gap = g; _ob.vo = along * v.dir; }
}
const LIVE = new Set(['riding', 'waiting', 'missed', 'stop']);
function updateTraffic(dt) {
  if (!T.built || !world.road) return;
  const live = LIVE.has(game.state);
  T.group.visible = live || game.state === 'transition';
  if (!live || dt <= 0) return;
  const road = world.road;

  // after a crash respawn, clear the road around the player
  if (player.crashed) T.wasCrashed = true;
  else if (T.wasCrashed) {
    T.wasCrashed = false;
    for (let i = T.active.length - 1; i >= 0; i--) if (Math.abs(T.active[i].s - player.s) < 90) removeAt(i);
  }

  // despawn far vehicles, spawn new ones out of sight ahead
  for (let i = T.active.length - 1; i >= 0; i--) {
    const v = T.active[i], ds = v.s - player.s;
    if (ds < -TT.despawnBehind || ds > TT.spawnAhead[1] + 200 || v.s < road.sMin + 5 || v.s > road.sMax - 5) removeAt(i);
  }
  T.spawnT -= dt;
  if (T.spawnT <= 0) {
    T.spawnT = 0.15;
    if (T.active.length < desiredCount()) trySpawn(player.s + lerp(TT.spawnAhead[0], TT.spawnAhead[1], T.rng()), T.rng() < 0.6 ? -1 : 1);
  }

  const crashable = !player.crashed && player.fadeIn <= 0 && !player.controlsLocked;
  const playerAlong = player.v * Math.cos(player.heading - (road.sample(player.s, _sm), _sm.theta));
  for (let i = 0; i < T.active.length; i++) {
    const v = T.active[i], d = v.dir;
    v.timer -= dt;
    if (v.timer <= 0) {
      v.timer = 0.5;
      landAt(v.s);
      v.town = _tLp.terrace > 0.5 ? TT.townSlow : 1;
      const k = Math.abs(road.kappaAt(v.s + d * Math.max(20, v.v * 2)));
      v.vDes = Math.min(v.vCruise * v.town, k > 1e-5 ? Math.sqrt(TT.cornerLat / k) : Infinity);
    }
    // nearest obstacle ahead in this lane
    _ob.gap = Infinity; _ob.vo = 0;
    for (let j = 0; j < T.active.length; j++) {
      if (j === i) continue;
      const o = T.active[j];
      consider(v, o.s, o.lat, o.wid, o.len, o.v * o.dir);
    }
    if (!player.crashed) consider(v, player.s, player.lat, 0.8, 2.3, playerAlong);
    consider(v, lead.s, lead.lat, 0.8, 2.3, lead.v);
    let nudge = 0;
    if (d < 0) {
      // a rider in our lane coming towards us: ease towards our kerb
      const ap = (player.s - v.s) * d, al = (lead.s - v.s) * d;
      if ((ap > 0 && ap < 120 && Math.abs(player.lat - v.lat) < 2.2) || (al > 0 && al < 120 && Math.abs(lead.lat - v.lat) < 2.2)) nudge = 1.0;
    }
    const gap = _ob.gap, vo = _ob.vo;
    let vT = v.vDes;
    if (gap < Infinity) {
      const safe = 7 + v.v * 1.1;
      if (gap < safe) vT = Math.min(vT, Math.max(0, vo + (gap - 5) * 0.45));
    }
    if (vT > v.v) v.v = Math.min(vT, v.v + TT.accel * dt);
    else v.v = Math.max(vT, v.v - (gap < 6 ? TT.brake * 1.6 : TT.brake) * dt);
    if (gap < 1 && vo >= 0) v.v = Math.min(v.v, vo);
    v.s += d * v.v * dt;
    v.latT = laneFor(d) + Math.sign(laneFor(d)) * nudge;
    v.lat += clamp(v.latT - v.lat, -1.4 * dt, 1.4 * dt);

    // player contact
    const ds = v.s - player.s, dl = v.lat - player.lat;
    if (crashable && Math.abs(ds) < v.len / 2 + 1.05 && Math.abs(dl) < v.wid / 2 + 0.42) {
      const rel = Math.abs(playerAlong - d * v.v);
      if (rel * 3.6 > TT.crashRelKmh) startCrash();
      else {
        player.v = d > 0 && ds > 0 ? Math.min(player.v, v.v - 0.5) : player.v * 0.4;
      }
    }
    // pass-by whoosh when it goes past the player
    const sg = ds > 0 ? 1 : -1;
    if (sg !== v.rel) {
      v.rel = sg;
      const rel = Math.abs(playerAlong - d * v.v);
      if (Math.abs(dl) < 10 && rel * 3.6 > TT.passCueMinKmh && !player.crashed) {
        audio.cue?.('passBy', { speed: rel, pan: clamp(dl / 5, -1, 1), big: v.type === 'truck' || v.type === 'bus' });
      }
    }
  }

  // write instances
  for (let i = 0; i < T.active.length; i++) {
    const v = T.active[i];
    road.sample(v.s, _sm);
    const yaw = _sm.theta + (v.dir < 0 ? Math.PI : 0);
    _e.set(-Math.atan(_sm.grade) * v.dir, yaw, 0);
    _q.setFromEuler(_e);
    _m.compose(_p.set(_sm.x + _sm.rx * v.lat, _sm.y + 0.03, _sm.z + _sm.rz * v.lat), _q, _s1);
    for (const im of T.meshes[v.type]) { im.setMatrixAt(v.slot, _m); im.instanceMatrix.needsUpdate = true; }
  }
}

// ---------- queries for the lead rider ----------
// Nearest same-direction vehicle ahead of s within maxDist whose lane overlaps lat (null if none).
function trafficAhead(s, lat, maxDist) {
  let best = null, bd = maxDist;
  for (let i = 0; i < T.active.length; i++) {
    const v = T.active[i];
    if (v.dir < 0 || Math.abs(v.lat - lat) > 1.7) continue;
    const d = v.s - s - v.len / 2;
    if (d > -v.len && d < bd) { bd = d; best = v; }
  }
  return best;
}
// True when no oncoming vehicle is between s0 and s1.
function oncomingClear(s0, s1) {
  for (let i = 0; i < T.active.length; i++) {
    const v = T.active[i];
    if (v.dir < 0 && v.s > s0 - 15 && v.s < s1) return false;
  }
  return true;
}

export { clearTraffic, oncomingClear, resetTraffic, trafficAhead, updateTraffic };
