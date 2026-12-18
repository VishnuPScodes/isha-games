import * as THREE from 'three';
import { MODEL_CONFIG, TUNING } from './config.js';
import { clamp, damp, smoothstep, wrapAngle } from './util.js';
import { world } from './state.js';
import { scene } from './scene.js';
import { getModel } from './models.js';
import { laneLateral, makeSample } from './road.js';
import { roadInfo, terrainHeight } from './terrain.js';
import { initRide, kickSusp, resetRide, roadBump, stepRide, stepSusp } from './handling.js';
import { driveTrain } from './drivetrain.js';
import { onRoadPatch } from './textures.js';
import { resetCamera } from './camera.js';
import { showCenter } from './hud.js';
import { audio } from './audio.js';
import { barrierAt } from './roadside.js';

// ===== SECTION: BIKE =====
// Arcade bike: player state, handling, off-road friction, soft barrier, crash/respawn, unit assembly.
// M6: the riding model itself (longitudinal, lean-led steering, grip, suspension) is in handling.js; this file
// feeds it the controls and the surface under the wheels, moves the bike, and draws the suspension on the model.
const LEAD_PAINT = 0x7d8187;
// Body paint for a loaded bike model (its 'moto_body' material has no texture).
const MODEL_PAINT = { player: 0x1d3557, lead: 0xe9e6df };
function paintModelBody(root, hex) {
  root.traverse((o) => {
    if (!o.isMesh || !o.material || o.material.name !== 'moto_body') return;
    o.material = o.material.clone();
    o.material.color.setHex(hex);
  });
}
const input = { throttle: 0, brake: false, hardBrake: false, steer: 0 };   // filled by GAME FLOW (readInput)

const player = {
  unit: null,
  x: 0, y: 0, z: 0, heading: 0, v: 0, steer: 0, lean: 0, pitch: 0,
  s: 0, lat: 0, offroad: 0, yawRate: 0, wheelAngle: 0,
  crashed: false, crashT: 0, crashS: 0, crashLeanDir: 1, fadeIn: 0,
  controlsLocked: false,
  // M6 riding model state (handling.js initRide / stepRide): lagged throttle and ramped brakes, roll rate, achieved
  // accelerations, grip use (> 1 = running wide), outward slide, drawn rear step-out, squeal level, gearbox, suspension
  thr: 0, brk: 0, hard: 0, leanV: 0, aLong: 0, aLat: 0, gripUse: 0, slipLat: 0, slideYaw: 0, slideYawV: 0,
  squeal: 0, engBrake: 0, rideT: 0, drive: null, susp: null,
  rumble: 0, rough: 0,      // surface under the bike for the sound: on the rumble bars, on a patch / kerb / shoulder
};
const _ctl = { throttle: 0, brake: false, hard: false, steer: 0, locked: false };
const _surf = { grip: 1, offW: 0 };
const _bump = { offW: 0, rumble: 0, patch: 0 };
const _town = { key: NaN, town: false };
const _ps = makeSample();
let headlight = null;

const _tintCache = new Map();
function tintPaint(root, hex) {
  root.traverse((o) => {
    if (!o.isMesh || !o.userData.paint) return;
    const key = `${o.material.uuid}_${hex}`;
    let m = _tintCache.get(key);
    if (!m) { m = o.material.clone(); m.color.setHex(hex); _tintCache.set(key, m); }
    o.material = m;
  });
}

// A bike + rider unit (used for the player and the lead rider). Origin on the ground between the wheels.
function createUnit(isLead) {
  const group = new THREE.Group();
  group.name = isLead ? 'lead_unit' : 'player_unit';
  group.rotation.order = 'YXZ';     // yaw, then pitch, then lean (roll)
  const body = new THREE.Group();   // M6: suspension heave / pitch over the wheels; holds the bike and the rider
  body.name = 'suspended_body';
  group.add(body);
  const bike = getModel('bike');
  if (isLead && !bike.userData.fromFile) tintPaint(bike, LEAD_PAINT);
  if (bike.userData.fromFile) paintModelBody(bike, isLead ? MODEL_PAINT.lead : MODEL_PAINT.player);
  body.add(bike);
  const riderName = isLead ? 'lead_rider' : 'rider';
  const rider = getModel(riderName);
  const seat = MODEL_CONFIG.bike.seat;
  rider.position.set(seat.x, seat.y, seat.z);
  if (rider.userData.fromFile) {
    const m = MODEL_CONFIG[riderName].mount || MODEL_CONFIG.rider.mount;
    rider.position.x += m.x; rider.position.y += m.y; rider.position.z += m.z;
  }
  body.add(rider);
  group.traverse((o) => {
    if (o.isMesh) { o.castShadow = true; o.userData.sharedGeometry = true; }
  });
  const unit = { group, body, bike, rider, parts: rigUnit(group, bike) };
  group.visible = false;
  scene.add(group);
  return unit;
}

// M6: find wheel and fork nodes in any bike model (generated: userData.wheel / fork_* names; GLB: names such as
// wheel_F, tyre, rim, fork, furca). Wheels spin about the bike's lateral axis through their own centre and stay on
// the ground while the body moves on its suspension; forks take part of the wheel's travel (lower legs / sliders all
// of it), so they look compressed. A model whose nodes were merged has no parts: then only the whole body moves.
const WHEEL_RE = /wheel|tyre|tire|(^|[^a-z])rim([^a-z]|$)/i, FORK_RE = /fork|furca/i, FORK_LOWER_RE = /lower|slider|caliper|fender|mudguard/i;
function rigUnit(group, bike) {
  const S = TUNING.bike.susp, parts = [];
  group.updateMatrixWorld(true);              // the unit sits at the origin, so world space = body space here
  const box = new THREE.Box3(), size = new THREE.Vector3(), centre = new THREE.Vector3(), inv = new THREE.Matrix4();
  const add = (o, kind) => {
    box.setFromObject(o);
    if (box.isEmpty()) return false;
    box.getSize(size); box.getCenter(centre);
    if (kind === 'wheel' && (size.z > 1.3 || size.y > 1.3)) return false;   // a group holding both wheels: look inside
    const parent = o.parent;
    const m3 = new THREE.Matrix3().setFromMatrix4(inv.copy(parent.matrixWorld).invert());   // body vector -> parent-local
    parts.push({
      obj: o, kind, front: centre.z > (S.frontZ + S.rearZ) / 2,
      c: centre.clone(),                                       // centre in body space
      cLocal: parent.worldToLocal(centre.clone()),             // centre in the parent's space
      axis: new THREE.Vector3(1, 0, 0).applyMatrix3(m3).normalize(),
      m3, pos0: o.position.clone(), quat0: o.quaternion.clone(),
      follow: kind === 'wheel' ? S.wheelFollow : kind === 'lower' ? 1 : S.forkFollow,
    });
    return true;
  };
  (function walk(o) {
    for (const c of o.children) {
      const nm = c.name || '';
      if ((c.userData.wheel || WHEEL_RE.test(nm)) && add(c, 'wheel')) continue;
      if (FORK_RE.test(nm) && add(c, FORK_LOWER_RE.test(nm) ? 'lower' : 'fork')) continue;
      walk(c);
    }
  })(bike);
  return parts;
}

function setupHeadlight(unit) {
  headlight = new THREE.SpotLight(0xfff1d0, 0, 150, 0.5, 0.5, 1.6);
  headlight.position.set(0, 1.05, 0.95);
  headlight.target.position.set(0, 0, 24);
  headlight.castShadow = false;
  headlight.visible = false;
  unit.body.add(headlight, headlight.target);     // M6: the beam dips with the suspension
}
function setHeadlight(on) {
  if (!headlight) return;
  headlight.visible = on;
  headlight.intensity = on ? TUNING.lights.headlightIntensity : 0;
}

// su (optional): suspension state from handling.js (h heave m, p pitch rad nose up, uf / ur road bump under the
// front / rear wheel). The body pitches about (0, pivotY, 0) and heaves; rigged wheels stay on the road.
const _q = new THREE.Quaternion(), _d = new THREE.Vector3(), _w = new THREE.Vector3();
function syncUnit(unit, x, y, z, heading, pitch, lean, wheelAngle, su) {
  const g = unit.group;
  g.position.set(x, y, z);
  g.rotation.set(-pitch, heading, -lean);   // +lean = leaning left; +pitch = nose up
  const S = TUNING.bike.susp, py = S.pivotY;
  const h = su ? su.h : 0, a = su ? -su.p : 0;          // a = rotation.x of the body (nose up = negative)
  const ca = Math.cos(a), sa = Math.sin(a);
  const bx = 0, by = py - py * ca + h, bz = -py * sa;   // body offset: pitch about the pivot, then heave
  unit.body.position.set(bx, by, bz);
  unit.body.rotation.set(a, 0, 0);
  const parts = unit.parts;
  for (let i = 0; i < parts.length; i++) {
    const pt = parts[i], o = pt.obj;
    // where the part's centre should be in unit space: on its own road bump, not carried by the body
    const u = su ? (pt.front ? su.uf : su.ur) : 0;
    _w.set(pt.c.x - bx, pt.c.y + u - by, pt.c.z - bz);
    // back into body space (inverse pitch), minus where the body would carry it = travel to undo
    _d.set(0, _w.y * ca + _w.z * sa - pt.c.y, -_w.y * sa + _w.z * ca - pt.c.z).multiplyScalar(pt.follow).applyMatrix3(pt.m3);
    if (pt.kind === 'wheel') {
      _q.setFromAxisAngle(pt.axis, wheelAngle);
      o.quaternion.copy(_q).multiply(pt.quat0);
      o.position.copy(pt.pos0).sub(pt.cLocal).applyQuaternion(_q).add(pt.cLocal).add(_d);
    } else {
      o.position.copy(pt.pos0).add(_d);
    }
  }
}

function resetPlayerOnRoad(s, speed) {
  const road = world.road;
  road.sample(s, _ps);
  const lane = laneLateral();
  player.x = _ps.x + _ps.rx * lane;
  player.z = _ps.z + _ps.rz * lane;
  player.y = _ps.y + 0.03;
  player.heading = _ps.theta;
  player.v = speed;
  player.steer = 0; player.lean = 0; player.yawRate = 0;
  player.pitch = Math.atan(_ps.grade);
  player.s = s; player.lat = lane; player.offroad = 0;
  player.crashed = false; player.crashT = 0; player.fadeIn = 0;
  if (!player.drive) initRide(player); else resetRide(player);
  player.rumble = 0; player.rough = 0; _town.key = NaN;
}

function updatePlayer(dt) {
  if (player.crashed) { updateCrash(dt); return; }
  if (player.fadeIn > 0) player.fadeIn = Math.max(0, player.fadeIn - dt);
  const B = TUNING.bike, R = TUNING.road, S = B.susp, road = world.road;
  const hw = R.width / 2, roadEdge = hw + R.shoulder;

  // surface under the bike (from the last step's position): grip and drag for the riding model
  const absLat0 = Math.abs(player.lat), s0 = player.s;
  const offW = smoothstep(roadEdge, roadEdge + 2.5, absLat0);
  const shoulderW = smoothstep(hw - 0.05, hw + 0.4, absLat0) * (1 - offW);
  player.offroad = offW;
  _surf.grip = 1 - shoulderW * (1 - B.shoulderGrip) - offW * (1 - B.offroadGrip);
  _surf.offW = offW;
  _ctl.throttle = input.throttle; _ctl.brake = input.brake; _ctl.hard = input.hardBrake;
  _ctl.steer = input.steer; _ctl.locked = player.controlsLocked;
  stepRide(player, _ctl, _surf, dt);           // speed, lean, yaw rate, slide, gearbox (handling.js)

  const v = player.v;
  player.heading = wrapAngle(player.heading + player.yawRate * dt);
  const fh = Math.sin(player.heading), ch = Math.cos(player.heading);
  // forward motion, plus the outward slide when over the grip limit (right = (-cos h, sin h))
  player.x += fh * v * dt - ch * player.slipLat * dt;
  player.z += ch * v * dt + fh * player.slipLat * dt;

  // relation to the road
  player.s = road.project(player.x, player.z, player.s, _ps);
  if ((player.s <= road.sMin + 0.01 && _ps.along < 0) || (player.s >= road.sMax - 0.01 && _ps.along > 0)) {
    player.x -= _ps.tx * _ps.along;          // end of the road: hold the bike
    player.z -= _ps.tz * _ps.along;
    player.v *= 0.5;
  }
  let lat = _ps.lat;
  // M5 roadside lines (roadside.js): crash barriers, walls and bridge parapets are hard (a fast, steep hit crashes),
  // hedges are soft; otherwise the bike scrapes along the line, turned back along the road and slowed.
  {
    const side = lat >= 0 ? 1 : -1, br = barrierAt(player.s, side), lim = br.lat - 0.45;
    if (br.lat < Infinity && Math.abs(lat) > lim && Math.abs(player.lat) <= lim + 0.6) {
      const RS = TUNING.roadside;
      const rel = wrapAngle(player.heading - _ps.theta);
      const toward = -player.v * Math.sin(rel) * side + player.slipLat * side;
      if (br.hard && toward * 3.6 > RS.hardCrashLatKmh && Math.abs(player.v) * 3.6 > 40) { player.lat = lat; startCrash(); return; }
      player.x = _ps.x + _ps.rx * side * lim;
      player.z = _ps.z + _ps.rz * side * lim;
      lat = side * lim;
      if (toward > 0) {
        const targetH = Math.abs(rel) < Math.PI / 2 ? _ps.theta : _ps.theta + Math.PI;
        player.heading = wrapAngle(player.heading + wrapAngle(targetH - player.heading) * damp(6, dt));
        player.slipLat = 0;
      }
      player.v = Math.sign(player.v) * Math.max(0, Math.abs(player.v) - RS.scrapeDrag * (br.hard ? 1 : 0.6) * dt);
    }
  }
  const bar = B.barrier;
  if (Math.abs(lat) > bar) {
    if (Math.abs(player.v) * 3.6 > B.crashSpeedKmh) { player.lat = lat; startCrash(); return; }
    // soft barrier: hold on the line, scrub speed, turn the bike back along the road
    const sg = Math.sign(lat);
    player.x = _ps.x + _ps.rx * sg * bar;
    player.z = _ps.z + _ps.rz * sg * bar;
    lat = sg * bar;
    const rel = wrapAngle(player.heading - _ps.theta);
    const latVel = -player.v * Math.sin(rel);
    if (latVel * sg > 0) {
      const targetH = Math.abs(rel) < Math.PI / 2 ? _ps.theta : _ps.theta + Math.PI;
      player.heading = wrapAngle(player.heading + wrapAngle(targetH - player.heading) * damp(4, dt));
      player.v *= 1 - damp(2.5, dt);
      player.slipLat = 0;
    }
  }
  player.lat = lat;

  // height and pitch follow the surface
  const absLat = Math.abs(lat);
  if (absLat <= roadEdge) player.y = _ps.y + 0.03 * (1 - smoothstep(R.width / 2, roadEdge, absLat));
  else player.y = terrainHeight(player.x, player.z, player.s);
  let tp;
  if (absLat <= roadEdge + 2) {
    tp = Math.atan(_ps.grade * Math.cos(wrapAngle(player.heading - _ps.theta)));
  } else {
    const fx = Math.sin(player.heading) * 1.2, fz = Math.cos(player.heading) * 1.2;
    const hf = terrainHeight(player.x + fx, player.z + fz, player.s);
    const hb = terrainHeight(player.x - fx, player.z - fz, player.s);
    tp = Math.atan2(hf - hb, 2.4);
  }
  const pitch0 = player.pitch;
  player.pitch += (tp - player.pitch) * damp(12, dt);
  // vertical path acceleration: v × pitch rate (+ in a dip: compresses; - over a crest: extends)
  const aVert = dt > 0 ? player.v * (player.pitch - pitch0) / dt : 0;

  // M6 suspension: road roughness under each wheel, kerb strikes and bridge joints
  updateSurface(absLat, hw, roadEdge, offW, shoulderW);
  const su = player.susp, sp = Math.abs(player.v);
  const uf = roadBump(player.s + S.frontZ, lat, _bump), ur = roadBump(player.s + S.rearZ, lat, _bump);
  if (_town.town && sp > 2 && (absLat0 <= roadEdge) !== (absLat <= roadEdge)) kickSusp(su, S.kerbKick * Math.min(1, sp / 12), 1);
  const bs = world.bridges;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    if ((s0 < b.sA) !== (player.s < b.sA) || (s0 < b.sB) !== (player.s < b.sB)) kickSusp(su, S.jointKick * Math.min(1, sp / 20), 1);
  }
  stepSusp(su, player.aLong, aVert, player.lean, uf, ur, dt);
  if (su.thump > 0) audio.cue('thump', su.thump);
  player.wheelAngle = (player.wheelAngle + (v / B.wheelRadius) * dt) % (Math.PI * 2);
}

// What the wheels are on (for the suspension input and the tyre sound): rumble bars over the edge lines on rural
// roads, kerbs in towns (roadInfo, cached every 10 m), patched repairs (textures.js), the gravel shoulder.
function updateSurface(absLat, hw, roadEdge, offW, shoulderW) {
  const s = player.s, key = Math.floor(s / 10);
  if (key !== _town.key) { _town.key = key; _town.town = roadInfo(key * 10 + 5).town > 0.5; }
  let onBridge = false;
  const bs = world.bridges;
  for (let i = 0; i < bs.length; i++) if (s > bs[i].sA && s < bs[i].sB) { onBridge = true; break; }
  const rumble = !_town.town && !onBridge && absLat > hw - 0.35 && absLat < hw + 0.4 ? 1 : 0;
  const patch = absLat < hw - 0.2 && onRoadPatch(s, player.lat) ? 1 : 0;
  _bump.offW = Math.max(offW, shoulderW * 0.25);
  _bump.rumble = rumble;
  _bump.patch = patch;
  player.rumble = rumble;
  player.rough = Math.max(patch * 0.6, shoulderW * 0.7, _town.town && absLat > roadEdge ? 0.8 : 0);
}

function startCrash() {
  player.crashed = true;
  player.slipLat = 0; player.squeal = 0;
  player.crashT = 0;
  player.crashS = player.s;
  player.steer = 0;
  player.crashLeanDir = Math.abs(player.lean) > 0.05 ? Math.sign(player.lean) : (player.lat > 0 ? -1 : 1);
  showCenter('Steady now.', 'Back on the road in a moment', TUNING.crash.respawnAt);
  audio.onCrash();
}

function updateCrash(dt) {
  const C = TUNING.crash, B = TUNING.bike;
  player.crashT += dt;
  player.v = Math.max(0, player.v - C.slideDecel * dt);
  player.x += Math.sin(player.heading) * player.v * dt;
  player.z += Math.cos(player.heading) * player.v * dt;
  player.y = terrainHeight(player.x, player.z, player.s);
  player.lean += (player.crashLeanDir * C.fallLean - player.lean) * damp(6, dt);
  player.leanV = 0;
  driveTrain(player.drive, Math.abs(player.v) * 3.6, 0, dt);     // the engine winds down off throttle
  stepSusp(player.susp, 0, 0, 0, 0, 0, dt);
  if (player.crashT >= C.respawnAt) {
    const s = clamp(player.crashS, TUNING.flow.playerStartS, world.road.length - 25);
    resetPlayerOnRoad(s, B.respawnKmh / 3.6);
    player.fadeIn = C.fadeIn;
    resetCamera();
  }
}

// 0..1 black overlay for the crash routine (fade out, respawn under black, fade in).
function crashFadeAmount() {
  const C = TUNING.crash;
  if (player.crashed) return smoothstep(0, C.fadeOut, player.crashT);
  if (player.fadeIn > 0) return player.fadeIn / C.fadeIn;
  return 0;
}

export { crashFadeAmount, createUnit, input, player, resetPlayerOnRoad, setHeadlight, setupHeadlight, startCrash, syncUnit, updatePlayer };
