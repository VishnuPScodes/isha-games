import * as THREE from 'three';
import { MODEL_CONFIG, TUNING } from './config.js';
import { DEG, approach, clamp, damp, smoothstep, wrapAngle } from './util.js';
import { world } from './state.js';
import { scene } from './scene.js';
import { getModel } from './models.js';
import { laneLateral, makeSample } from './road.js';
import { terrainHeight } from './terrain.js';
import { resetCamera } from './camera.js';
import { showCenter } from './hud.js';
import { audio } from './audio.js';
import { barrierAt } from './roadside.js';

// ===== SECTION: BIKE =====
// Arcade bike: player state, handling, off-road friction, soft barrier, crash/respawn, unit assembly.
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
};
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
  const bike = getModel('bike');
  if (isLead && !bike.userData.fromFile) tintPaint(bike, LEAD_PAINT);
  if (bike.userData.fromFile) paintModelBody(bike, isLead ? MODEL_PAINT.lead : MODEL_PAINT.player);
  group.add(bike);
  const riderName = isLead ? 'lead_rider' : 'rider';
  const rider = getModel(riderName);
  const seat = MODEL_CONFIG.bike.seat;
  rider.position.set(seat.x, seat.y, seat.z);
  if (rider.userData.fromFile) {
    const m = MODEL_CONFIG[riderName].mount || MODEL_CONFIG.rider.mount;
    rider.position.x += m.x; rider.position.y += m.y; rider.position.z += m.z;
  }
  group.add(rider);
  const wheels = [];
  group.traverse((o) => {
    if (o.userData.wheel) wheels.push(o);
    if (o.isMesh) { o.castShadow = true; o.userData.sharedGeometry = true; }
  });
  group.visible = false;
  scene.add(group);
  return { group, bike, rider, wheels };
}

function setupHeadlight(unit) {
  headlight = new THREE.SpotLight(0xfff1d0, 0, 150, 0.5, 0.5, 1.6);
  headlight.position.set(0, 1.05, 0.95);
  headlight.target.position.set(0, 0, 24);
  headlight.castShadow = false;
  headlight.visible = false;
  unit.group.add(headlight, headlight.target);
}
function setHeadlight(on) {
  if (!headlight) return;
  headlight.visible = on;
  headlight.intensity = on ? TUNING.lights.headlightIntensity : 0;
}

function syncUnit(unit, x, y, z, heading, pitch, lean, wheelAngle) {
  const g = unit.group;
  g.position.set(x, y, z);
  g.rotation.set(-pitch, heading, -lean);   // +lean = leaning left; +pitch = nose up
  const w = unit.wheels;
  for (let i = 0; i < w.length; i++) w[i].rotation.x = wheelAngle;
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
}

function updatePlayer(dt) {
  if (player.crashed) { updateCrash(dt); return; }
  if (player.fadeIn > 0) player.fadeIn = Math.max(0, player.fadeIn - dt);
  const B = TUNING.bike, R = TUNING.road, road = world.road;
  const locked = player.controlsLocked;
  const throttle = locked ? 0 : input.throttle;
  const braking = !locked && input.brake;
  const hard = !locked && input.hardBrake;
  const steerIn = locked ? 0 : input.steer;

  // steering input ramps in and centres smoothly
  player.steer = approach(player.steer, steerIn, (steerIn !== 0 ? B.steerRate : B.steerReturn) * dt);

  // longitudinal
  const vTop = B.topSpeedKmh / 3.6;
  let v = player.v, drive = 0, decel = 0;
  if (throttle > 0) {
    if (v >= -0.05) {
      const r = v / (vTop * B.accelHeadroom);
      drive += B.accel * throttle * Math.max(0, 1 - r * r);
    } else decel += B.brake;                 // throttle while rolling back acts as a brake
  }
  if (braking) {
    if (v > 0.2) decel += B.brake;
    else if (throttle === 0) drive -= B.reverseAccel;   // walk the bike backwards
  }
  if (hard) decel += B.hardBrake;
  if (locked) decel += B.autoStopDecel;
  const roadEdge = R.width / 2 + R.shoulder;
  const offW = smoothstep(roadEdge, roadEdge + 2.5, Math.abs(player.lat));
  player.offroad = offW;
  decel += B.rollDrag + B.aeroDrag * v * v + offW * (B.offroadDrag + B.offroadDragPerSpeed * Math.abs(v));
  v += drive * dt;
  const dv = decel * dt;
  if (v > 0) v = Math.max(0, v - dv); else if (v < 0) v = Math.min(0, v + dv);
  v = clamp(v, -B.reverseMax, vTop);
  player.v = v;

  // yaw: curvature limited by grip, so steering is gentler at speed
  const kMax = Math.min(1 / B.minTurnRadius, B.maxLatAccel / Math.max(v * v, 1e-4));
  const yawRate = player.steer * kMax * v;
  player.yawRate = yawRate;
  player.heading = wrapAngle(player.heading + yawRate * dt);
  player.x += Math.sin(player.heading) * v * dt;
  player.z += Math.cos(player.heading) * v * dt;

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
      const toward = -player.v * Math.sin(rel) * side;
      if (br.hard && toward * 3.6 > RS.hardCrashLatKmh && Math.abs(player.v) * 3.6 > 40) { player.lat = lat; startCrash(); return; }
      player.x = _ps.x + _ps.rx * side * lim;
      player.z = _ps.z + _ps.rz * side * lim;
      lat = side * lim;
      if (toward > 0) {
        const targetH = Math.abs(rel) < Math.PI / 2 ? _ps.theta : _ps.theta + Math.PI;
        player.heading = wrapAngle(player.heading + wrapAngle(targetH - player.heading) * damp(6, dt));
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
  player.pitch += (tp - player.pitch) * damp(12, dt);

  // lean θ = atan(v² / (g r)) = atan(v · yawRate / g), clamped and smoothed
  const maxLean = B.maxLeanDeg * DEG;
  const tl = clamp(Math.atan((v * yawRate) / B.gravity), -maxLean, maxLean);
  player.lean += (tl - player.lean) * damp(B.leanRate, dt);
  player.wheelAngle = (player.wheelAngle + (v / B.wheelRadius) * dt) % (Math.PI * 2);
}

function startCrash() {
  player.crashed = true;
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
