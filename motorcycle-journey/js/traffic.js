import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { TUNING } from './config.js';
import { clamp, lerp, mulberry32 } from './util.js';
import { game, gfx, world } from './state.js';
import { scene } from './scene.js';
import { laneLateral, makeSample } from './road.js';
import { blendLand, landscapeAt, makeLandParams } from './terrain.js';
import { player, playerVelocity, setPlayerVelocity } from './bike.js';
import { lead } from './rider.js';
import { audio } from './audio.js';
import { circleVsShape, classifyHit } from './collide.js';
import { crashObstacles, startCrash } from './crash.js';
import { emitDust, emitFlash, emitSparks } from './effects.js';

// ===== SECTION: TRAFFIC (M5) =====
// Cars, vans, lorries, buses and motorcycles built from shapes, driving both ways in the correct lanes for the leg's
// driveSide. A fixed pool per type is drawn with one InstancedMesh per type and material (paint colour per
// instance), so nothing is allocated per frame. Vehicles follow the road through road.sample(s) at a lane offset;
// same-direction traffic is slower than Sadhguru (60-120 km/h), so he and the player catch it.
// Behaviour: each vehicle keeps a target speed (type range, slower in towns and through tight bends) and follows
// the nearest thing ahead in its lane (other vehicles, the player, Sadhguru), braking down to a stop if needed,
// so nothing drives through anyone. Oncoming vehicles stay in their lane (they ease towards their kerb when a
// rider is in it). Density per landscape (LANDSCAPES[*].traffic, vehicles per km).
// Solid world: contact with the player (trafficPlayerContact, every physics step) is a momentum exchange between
// oriented boxes and the bike's two circles (masses TUNING.crash.mass, restitution vehicleRestitution): a car is
// shoved and yaws a little, a lorry barely moves, the bike rebounds; sparks, a flash and a crunch show the hit. Above
// TUNING.crash.crashKmh of closing speed the bike also spills (crash.js). A vehicle that was hit brakes hard,
// swerves slightly and flashes its hazard lights; other traffic slows and steers round it, the wreck and the rider
// (crashObstacles), or waits if there is no room. pushOutOfVehicles keeps the wreck and the rider out of vehicles.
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
  lampF: null, lampR: null, visible: true, hazard: {}, blink: 0,
};
const _hzOn = new THREE.Color(), _hzOff = new THREE.Color(0.09, 0.05, 0.015);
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

// Hazard (indicator) lamps at the four corners, from the type's size (lit per instance: hazard lights).
const HAZ_Y = { car: 0.78, van: 0.92, truck: 0.88, bus: 0.9, moto: 0.98 };
function hazardGeometry(name, def) {
  const k = shapeKit();
  const xs = name === 'moto' ? 0.14 : def.wid / 2 - 0.07, y = HAZ_Y[name] || 0.8, zs = def.len / 2 + 0.015;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.box('trim', 0.13, 0.08, 0.05, sx * xs, y, sz * zs);
  const g = mergeGeometries(k.parts.trim, false);
  for (const q of k.parts.trim) q.dispose();
  return g;
}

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
    {
      const im = new THREE.InstancedMesh(hazardGeometry(name, def), new THREE.MeshBasicMaterial({ color: 0xffffff }), def.cap);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(def.cap * 3), 3);
      for (let i = 0; i < def.cap; i++) im.setColorAt(i, _hzOff);
      _m.compose(_p.set(0, -999, 0), _q.identity(), _s0);
      for (let i = 0; i < def.cap; i++) im.setMatrixAt(i, _m);
      im.frustumCulled = false;
      im.name = `traffic_${name}_hazard`;
      T.meshes[name].push(im);
      T.hazard[name] = im;
      T.group.add(im);
    }
    for (let i = 0; i < def.cap; i++) {
      T.vehicles.push({ id: id++, type: name, def, slot: i, active: false, s: 0, dir: 1, lat: 0, latT: 0, v: 0, vCruise: 0, vDes: 0,
        town: 1, timer: 0, rel: 0, len: def.len, wid: def.wid, yaw: 0,
        latV: 0, yawJ: 0, hazT: 0, swerve: 0, hzOn: false, hitCool: 0, wx: 0, wz: 0, wyaw: 0, rx: 1, rz: 0 });
    }
  }
  scene.add(T.group);
}

function setTrafficLights(level) {
  _hzOn.setRGB(lerp(1.6, 4.2, level), lerp(0.75, 1.9, level), lerp(0.06, 0.15, level));
  // level 0 day .. 1 night: headlamps / tail lamps glow (HDR values feed the bloom at night)
  T.lampF.color.setRGB(lerp(0.95, 5.0, level), lerp(0.95, 4.6, level), lerp(0.9, 3.8, level));
  T.lampR.color.setRGB(lerp(0.55, 3.2, level), lerp(0.05, 0.22, level), lerp(0.04, 0.16, level));
}

function setHazard(v, on) {
  if (v.hzOn === on) return;
  v.hzOn = on;
  const im = T.hazard[v.type];
  im.setColorAt(v.slot, on ? _hzOn : _hzOff);
  im.instanceColor.needsUpdate = true;
}
function hideVehicle(v) {
  v.active = false;
  setHazard(v, false);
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
  veh.latV = 0; veh.yawJ = 0; veh.hazT = 0; veh.swerve = 0; veh.hitCool = 0;
  road.sample(s, _sm);
  veh.wx = _sm.x + _sm.rx * lat; veh.wz = _sm.z + _sm.rz * lat; veh.wyaw = _sm.theta + (dir < 0 ? Math.PI : 0); veh.rx = _sm.rx; veh.rz = _sm.rz;
  setHazard(veh, false);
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

  T.blink = (T.blink + dt) % 0.7;
  const blinkOn = T.blink < 0.38;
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
    // a crash site ahead (the wreck, the rider, a stopped vehicle with its hazards on): slow down and steer round it
    const pass = passPlan(v, i);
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
    if (pass.slow) vT = Math.min(vT, TUNING.crash.passKmh / 3.6);
    if (pass.stopAt < Infinity) vT = Math.min(vT, Math.max(0, (pass.stopAt - 4) * 0.45));
    // hit: brake hard to a stop, hazards on, then carry on once the crash site is clear
    if (v.hitCool > 0) v.hitCool -= dt;
    if (v.hazT > 0) {
      v.hazT -= dt;
      if (v.hazT <= 0 && player.crashed && Math.abs(v.s - player.s) < 40) v.hazT = 0.5;
      vT = 0;
    }
    setHazard(v, v.hazT > 0 && blinkOn);
    if (vT > v.v) v.v = Math.min(vT, v.v + TT.accel * dt);
    else v.v = Math.max(vT, v.v - (gap < 6 || v.hazT > 0 ? TT.brake * 1.6 : TT.brake) * dt);
    if (gap < 1 && vo >= 0) v.v = Math.min(v.v, vo);
    v.s += d * v.v * dt;
    v.latT = (pass.lat !== null ? pass.lat : laneFor(d) + Math.sign(laneFor(d)) * nudge) + v.swerve;
    const latRate = (pass.lat !== null ? 2.2 : 1.4) * dt;
    v.lat += clamp(v.latT - v.lat, -latRate, latRate);
    // shoves from a hit (lateral velocity, a visual yaw jolt, a brief swerve) die away
    v.lat = clamp(v.lat + v.latV * dt, -5.6, 5.6);
    v.latV *= Math.exp(-3 * dt);
    v.yawJ *= Math.exp(-2.2 * dt);
    v.swerve *= Math.exp(-1.1 * dt);
    const ds = v.s - player.s, dl = v.lat - player.lat;
    // pass-by whoosh when it goes past the player
    const sg = ds > 0 ? 1 : -1;
    if (sg !== v.rel) {
      v.rel = sg;
      const rel = Math.abs(playerAlong - d * v.v);
      if (Math.abs(dl) < 10 && rel * 3.6 > TT.passCueMinKmh && !player.crashed && v.hazT <= 0) {
        audio.cue?.('passBy', { speed: rel, pan: clamp(dl / 5, -1, 1), big: v.type === 'truck' || v.type === 'bus' });
      }
    }
  }

  // write instances
  for (let i = 0; i < T.active.length; i++) {
    const v = T.active[i];
    road.sample(v.s, _sm);
    const yaw = _sm.theta + (v.dir < 0 ? Math.PI : 0) + v.yawJ;
    _e.set(-Math.atan(_sm.grade) * v.dir, yaw, 0);
    _q.setFromEuler(_e);
    v.wx = _sm.x + _sm.rx * v.lat; v.wz = _sm.z + _sm.rz * v.lat; v.wyaw = yaw; v.rx = _sm.rx; v.rz = _sm.rz;
    _m.compose(_p.set(v.wx, _sm.y + 0.03, v.wz), _q, _s1);
    for (const im of T.meshes[v.type]) { im.setMatrixAt(v.slot, _m); im.instanceMatrix.needsUpdate = true; }
  }
}

// ---------- crash sites: going round ----------
// For vehicle v: a blocker ahead in its lane within 55 m (crash.js obstacles, or another vehicle stopped with its
// hazards on) -> creep past on whichever side has room on the road (lat), or stop short of it (stopAt, metres ahead).
const _pass = { lat: null, slow: false, stopAt: Infinity };
function passBlocker(v, s, lat, hw, hl) {
  const d = v.dir, ds = (s - v.s) * d;
  if (ds < -(v.len / 2 + hl + 2) || ds > 55) return;
  const lane = laneFor(d);
  const cur = _pass.lat !== null ? _pass.lat : lane;
  if (Math.abs(lat - cur) > hw + v.wid / 2 + 0.45 && Math.abs(lat - lane) > hw + v.wid / 2 + 0.45) return;
  const off = hw + v.wid / 2 + 0.7, lim = TUNING.road.width / 2 + TUNING.road.shoulder - v.wid / 2 - 0.15;
  const pA = lat - off, pB = lat + off;
  const okA = Math.abs(pA) <= lim, okB = Math.abs(pB) <= lim;
  if (!okA && !okB) { _pass.stopAt = Math.min(_pass.stopAt, ds - v.len / 2 - hl); return; }
  const p = okA && okB ? (Math.abs(pA - lane) < Math.abs(pB - lane) ? pA : pB) : okA ? pA : pB;
  if (_pass.lat === null || Math.abs(p - lane) > Math.abs(_pass.lat - lane)) _pass.lat = p;
  if (ds < 40) _pass.slow = true;
}
function passPlan(v, idx) {
  _pass.lat = null; _pass.slow = false; _pass.stopAt = Infinity;
  for (let k = 0; k < crashObstacles.length; k++) {
    const o = crashObstacles[k];
    if (o.active) passBlocker(v, o.s, o.lat, o.hw, o.hl);
  }
  for (let j = 0; j < T.active.length; j++) {
    const o = T.active[j];
    if (j === idx || o.hazT <= 0 || o.v > 1.5 || v.hazT > 0) continue;
    passBlocker(v, o.s, o.lat, o.wid / 2, o.len / 2);
  }
  return _pass;
}

// ---------- contact with the player (every physics step) ----------
const _box = { type: 1, x: 0, z: 0, r: 0, hx: 0, hz: 0, c: 1, s: 0 };
const _hit = { nx: 0, nz: 0, depth: 0 };
const _pv = { x: 0, z: 0 };
function vehicleBox(v) {
  _box.x = v.wx; _box.z = v.wz; _box.hx = v.wid / 2; _box.hz = v.len / 2;
  _box.c = Math.cos(v.wyaw); _box.s = Math.sin(v.wyaw);
  return _box;
}
function trafficPlayerContact() {
  if (!T.built || !world.road || player.crashed || player.controlsLocked || !LIVE.has(game.state)) return;
  const C = TUNING.crash, r = C.bikeRadius, H = C.bikeHalf;
  for (let i = 0; i < T.active.length; i++) {
    const v = T.active[i];
    if (Math.abs(v.s - player.s) > v.len / 2 + 4) continue;
    const fh = Math.sin(player.heading), ch = Math.cos(player.heading);
    // deepest of the bike's two circles against the vehicle's box
    let depth = 0, nx = 0, nz = 0, cx = 0, cz = 0;
    for (let k = -1; k <= 1; k += 2) {
      const bx = player.x + fh * H * k, bz = player.z + ch * H * k;
      if (circleVsShape(vehicleBox(v), bx, bz, r, _hit) && _hit.depth > depth) { depth = _hit.depth; nx = _hit.nx; nz = _hit.nz; cx = bx; cz = bz; }
    }
    if (depth <= 0) continue;
    // the bike is pushed clear (vehicles are far heavier)
    player.x += nx * depth; player.z += nz * depth;
    // momentum exchange along the normal
    const pv = playerVelocity(_pv);
    const fx = Math.sin(v.wyaw - v.yawJ), fz = Math.cos(v.wyaw - v.yawJ);
    const vvx = fx * v.v + v.rx * v.latV, vvz = fz * v.v + v.rz * v.latV;
    const rx = pv.x - vvx, rz = pv.z - vvz, vn = rx * nx + rz * nz;
    if (vn >= -0.05) continue;
    const mb = C.bikeMass, mv = C.mass[v.type] || 1500;
    const closing = -vn, relSpeed = Math.hypot(rx, rz);
    const kind = classifyHit(closing, relSpeed, false);
    const e = kind === 'scrape' ? 0 : C.vehicleRestitution;
    const J = (1 + e) * closing / (1 / mb + 1 / mv);
    const bvx = pv.x + (J / mb) * nx, bvz = pv.z + (J / mb) * nz;
    const dvv = J / mv;                                   // vehicle velocity change, along -n
    const df = -dvv * (nx * fx + nz * fz), dl = -dvv * (nx * v.rx + nz * v.rz);
    v.v = Math.max(0, v.v + df);
    v.latV += dl;
    const side = (player.x - v.wx) * Math.cos(v.wyaw) - (player.z - v.wz) * Math.sin(v.wyaw);   // which side of it
    v.yawJ = clamp(v.yawJ + C.vehicleYawKick * dvv * (side >= 0 ? -1 : 1) * (0.4 + Math.abs(nx * fx + nz * fz)), -0.3, 0.3);
    // effects at the contact point
    const px = cx - nx * r, pz = cz - nz * r, py = player.y + 0.55;
    if (v.hitCool <= 0) {
      v.hitCool = 0.4;
      emitSparks(px, py, pz, nx, nz, 3 + closing * 0.45, Math.round(8 + closing * 2.5), player.y);
      if (closing > 4) emitFlash(px, py, pz, Math.min(1, 0.35 + closing / 25));
      emitDust(px, player.y + 0.3, pz, 1, 1.3);
      if (kind !== 'crash') {
        audio.cue?.('impact', Math.min(0.6, 0.15 + closing / 18));
        audio.cue?.('thump', 0.6 + closing / 6);
      }
      // the driver reacts: brakes, hazards on, a small swerve away
      v.hazT = Math.max(v.hazT, kind === 'crash' ? C.hazardSeconds : C.bumpHazard);
      v.swerve = (v.lat >= player.lat ? 1 : -1) * Math.min(0.5, 0.15 + closing / 30);
    }
    if (kind === 'crash') {
      v.swerve = (v.lat >= player.lat ? 1 : -1) * 0.8;
      startCrash({ vx: bvx, vz: bvz, preVx: pv.x, preVz: pv.z, nx, nz, px, py, pz, closing, kind: 'vehicle' });
      return;
    }
    setPlayerVelocity(bvx, bvz);
  }
}

// Circle (x, z, r) against every vehicle box: the deepest overlap (out.nx / nz from the vehicle, out.depth).
function pushOutOfVehicles(x, z, r, out) {
  out.hit = false; out.depth = 0;
  if (!T.built) return false;
  for (let i = 0; i < T.active.length; i++) {
    const v = T.active[i], dx = x - v.wx, dz = z - v.wz, rr = r + v.len / 2 + 0.5;
    if (dx * dx + dz * dz > rr * rr) continue;
    if (circleVsShape(vehicleBox(v), x, z, r, _hit) && _hit.depth > out.depth) {
      out.hit = true; out.depth = _hit.depth; out.nx = _hit.nx; out.nz = _hit.nz;
    }
  }
  return out.hit;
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

export { clearTraffic, oncomingClear, pushOutOfVehicles, resetTraffic, trafficAhead, trafficPlayerContact, updateTraffic };
