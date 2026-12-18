import * as THREE from 'three';
import { TUNING } from './config.js';
import { clamp, damp, lerp, smoothstep, wrapAngle } from './util.js';
import { world } from './state.js';
import { scene } from './scene.js';
import { laneLateral, makeSample } from './road.js';
import { terrainHeight } from './terrain.js';
import { player } from './bike.js';
import { resetRide, stepSusp } from './handling.js';
import { driveTrain, resetDrive } from './drivetrain.js';
import { Figure } from './figures.js';
import { SOLID, contactCircle, pushOutCircle } from './collide.js';
import { barrierAt } from './roadside.js';
import { pushOutOfVehicles } from './traffic.js';
import { emitDust, emitFlash, emitSparks, resetEffects } from './effects.js';
import { handoffCamera } from './camera.js';
import { setPrompt } from './hud.js';
import { audio } from './audio.js';

// ===== SECTION: CRASH (a visible spill, then getting back on; no fade, no respawn) =====
// startCrash(info) is called by bike.js (a hard hit on an object or a barrier line) or traffic.js (a hard hit on a
// vehicle) with the bike's velocity after the impact. Then, all in the world, with nothing hidden:
//   slide   the bike goes down on its side and slides and spins with friction (sparks on asphalt, dust off it,
//           a scrape sound), bouncing off anything solid. The rider leaves the bike, tumbles in a tuck, rolls to
//           a stop on his back, then sits up (figure rig poses tuck / lie / sitUp). Slight slow motion at impact.
//   rest    once both have stopped: "Press E to get back on the bike" (or automatically after autoGetUp s).
//   stand / walk / lift / mount: he stands, walks to the bike, lifts it upright (onto the nearest free spot facing
//           along the road if it lies in something or off the playable strip) and climbs on.
// Then the ride continues from there at 0 km/h. The chase camera is replaced meanwhile by a steady crash view
// (camera.js reads crashView()). Traffic sees the wreck and the rider through crashObstacles (traffic.js).
const G = 9.81;
const K = {
  active: false, phase: 'idle', t: 0, real: 0, total: 0,
  vx: 0, vz: 0, vy: 0, hop: 0, spin: 0, leanDir: 1, bikeRest: false, sparkAcc: 0, dustAcc: 0, offroad: false,
  rx: 0, ry: 0, rz: 0, rvx: 0, rvy: 0, rvz: 0, ryaw: 0, roll: 0, rollV: 0, rFrom: 0, rTo: 0, rState: 'air', rt: 0,
  fig: null, home: { parent: null, pos: new THREE.Vector3(), quat: new THREE.Quaternion() },
  ready: false, waitT: 0, want: false,
  fx: 0, fz: 0, fh: 0, ax: 0, az: 0, ah: 0, aLean: 0, aPitch: 0,
  mP0: new THREE.Vector3(), mQ0: new THREE.Quaternion(),
  look: new THREE.Vector3(), dist: 8, strength: 0,
};
const view = { active: false, look: K.look, dist: 8 };
// Things on the road traffic must go round (traffic.js): the fallen bike and the rider.
const crashObstacles = [
  { active: false, s: 0, lat: 0, hw: 1.2, hl: 1.4 },
  { active: false, s: 0, lat: 0, hw: 0.8, hl: 1.0 },
];
const _cs = makeSample(), _gs = makeSample();
const _cc = { hit: false, nx: 0, nz: 0, depth: 0, shape: null };
const _po = { x: 0, z: 0, moved: 0 };
const _vo = { hit: false, nx: 0, nz: 0, depth: 0 };
const _v = new THREE.Vector3(), _walkTo = new THREE.Vector3(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const ROAD_EDGE = () => TUNING.road.width / 2 + TUNING.road.shoulder;

// Ground height (road surface on the asphalt, terrain elsewhere); out sample gives lat.
function groundAt(x, z) {
  const road = world.road;
  if (!road) return 0;
  road.project(x, z, player.s, _gs);
  if (Math.abs(_gs.lat) <= ROAD_EDGE()) return _gs.y + 0.03;
  return terrainHeight(x, z, _gs.s);
}
function figure() {
  const r = player.unit.rider;
  if (!K.fig || K.fig.obj !== r) K.fig = new Figure(r);
  return K.fig;
}

function crashActive() { return K.active; }
function crashView() { view.active = K.active; view.dist = K.dist; return view; }

// info: { vx, vz (bike velocity after the impact), preVx, preVz (before), nx, nz (surface normal, towards the bike;
// 0, 0 if unknown), px, py, pz (contact point), closing (m/s), kind ('object' | 'vehicle' | 'barrier') }
function startCrash(info) {
  if (K.active || !player.unit) return;
  const C = TUNING.crash;
  K.active = true; K.phase = 'slide'; K.t = 0; K.real = 0; K.total = 0;
  player.crashed = true;
  player.slipLat = 0; player.squeal = 0; player.steer = 0; player.kvx = 0; player.kvz = 0; player.leanV = 0;
  const closing = info.closing || 0;
  const strength = clamp((closing * 3.6 - C.crashKmh) / 70 + 0.4, 0.3, 1);
  K.strength = strength;
  // ---- the wreck ----
  let vx = info.vx, vz = info.vz;
  const sp = Math.hypot(vx, vz);
  if (sp > C.slideMaxSpeed) { vx *= C.slideMaxSpeed / sp; vz *= C.slideMaxSpeed / sp; }
  K.vx = vx; K.vz = vz;
  const pre = Math.hypot(info.preVx, info.preVz) || 1;
  const nx = info.nx || 0, nz = info.nz || 0;
  const frontal = Math.abs((info.preVx * nx + info.preVz * nz) / pre);
  K.hop = 0; K.vy = C.hopSpeed * strength * frontal;
  const cross = info.preVx * nz - info.preVz * nx;
  K.spin = (Math.abs(cross) > 0.1 ? Math.sign(cross) : Math.random() < 0.5 ? -1 : 1) * C.spinMax * Math.min(1, pre / 15) * (0.7 + Math.random() * 0.5);
  K.leanDir = Math.abs(player.lean) > 0.08 ? Math.sign(player.lean) : Math.random() < 0.5 ? -1 : 1;
  K.bikeRest = false; K.sparkAcc = 0; K.dustAcc = 0;
  // ---- the rider leaves the bike (keeps his world transform) ----
  const rider = player.unit.rider;
  K.home.parent = rider.parent; K.home.pos.copy(rider.position); K.home.quat.copy(rider.quaternion);
  rider.updateWorldMatrix(true, false);
  rider.getWorldPosition(_v);
  scene.attach(rider);
  K.rx = _v.x; K.rz = _v.z;
  K.ry = Math.max(0.4, _v.y - groundAt(_v.x, _v.z));
  // thrown along the post-impact velocity, spread sideways away from the hit, never into what was hit
  let tx = -nz, tz = nx;
  if (!nx && !nz) { tx = Math.cos(player.heading); tz = -Math.sin(player.heading); }
  const tsg = (info.preVx * tx + info.preVz * tz) >= 0 ? 1 : -1;
  let rvx = vx * 0.85 + tx * tsg * C.riderSide * (0.6 + 0.4 * strength) + nx * 1.5;
  let rvz = vz * 0.85 + tz * tsg * C.riderSide * (0.6 + 0.4 * strength) + nz * 1.5;
  const rs = Math.hypot(rvx, rvz);
  if (rs > C.riderMaxSpeed) { rvx *= C.riderMaxSpeed / rs; rvz *= C.riderMaxSpeed / rs; }
  K.rvx = rvx; K.rvz = rvz; K.rvy = C.riderLaunch * (0.5 + 0.5 * strength);
  K.ryaw = Math.hypot(rvx, rvz) > 0.5 ? Math.atan2(rvx, rvz) : player.heading;
  K.roll = 0; K.rollV = 4 + 5 * strength; K.rState = 'air'; K.rt = 0;
  const fig = figure();
  fig.inWorld = false; fig.walking = false; fig.tween = null; fig.slide = null; fig.yawTarget = null;
  fig.setPose('tuck', 0.22);
  K.ready = false; K.waitT = 0; K.want = false;
  // ---- the hit itself: a small flash, sparks, a puff of dust, the crunch; the engine cuts out ----
  const px = info.px ?? player.x, py = info.py ?? player.y + 0.6, pz = info.pz ?? player.z;
  emitFlash(px, py, pz, 0.6 + 0.6 * strength);
  emitSparks(px, py, pz, vx || -nx, vz || -nz, 5 + closing * 0.35, Math.round(16 + 30 * strength), groundAt(px, pz));
  emitDust(px, groundAt(px, pz) + 0.2, pz, 3, 1.8);
  audio.cue?.('impact', strength);
  audio.cue?.('engineCut');
  audio.scrape = 0.8;
  audio.cue?.('scrape', true);
  setPrompt(null);
  K.look.set(player.x, player.y + 0.6, player.z);
  K.dist = TUNING.crash.camMax;
}

// Real-time clock for the impact slow motion (main.js scales the world's dt by this).
function crashTimeScale(realDt) {
  if (!K.active) return 1;
  K.real += realDt;
  const C = TUNING.crash;
  if (K.real < C.slowMoSeconds) return C.slowMo;
  return lerp(C.slowMo, 1, smoothstep(0, C.slowMoRamp, K.real - C.slowMoSeconds));
}

// ---------- per physics step while crashed (bike.js updatePlayer) ----------
function updateCrash(dt) {
  if (!K.active) { player.crashed = false; return; }
  K.t += dt; K.total += dt;
  if (K.phase === 'slide' || K.phase === 'rest' || K.phase === 'stand' || K.phase === 'walk') updateWreck(dt);
  updateRider(dt);
  updatePhase(dt);
  driveTrain(player.drive, Math.abs(player.v) * 3.6, 0, dt);       // the engine winds down off throttle
  stepSusp(player.susp, 0, 0, 0, 0, 0, dt);
  player.vx = K.vx; player.vz = K.vz;
  // traffic obstacles
  const road = world.road, ob = crashObstacles;
  ob[0].active = true; ob[0].s = player.s; ob[0].lat = player.lat;
  road.project(K.rx, K.rz, player.s, _cs);
  ob[1].active = K.phase !== 'mount'; ob[1].s = _cs.s; ob[1].lat = _cs.lat;
}

// Keep a point inside the playable strip (roadside lines and the soft barrier). Returns the outward normal sign
// (side) when it was clamped, else 0; writes the clamped point to _po.
function clampToStrip(x, z, margin) {
  const road = world.road;
  road.project(x, z, player.s, _cs);
  const side = _cs.lat >= 0 ? 1 : -1, br = barrierAt(_cs.s, side);
  let lim = TUNING.bike.barrier - margin;
  if (br.lat < Infinity) lim = Math.min(lim, br.lat - 0.45 - margin * 0.5);
  _po.x = x; _po.z = z;
  if (Math.abs(_cs.lat) <= lim) return 0;
  _po.x = _cs.x + _cs.rx * side * lim; _po.z = _cs.z + _cs.rz * side * lim;
  return side;
}

function bounceOff(nx, nz, e) {           // reflect the wreck's velocity off a surface with normal n
  const vn = K.vx * nx + K.vz * nz;
  if (vn >= 0) return 0;
  K.vx -= (1 + e) * vn * nx; K.vz -= (1 + e) * vn * nz;
  K.vx *= 0.8; K.vz *= 0.8;
  return -vn;
}

function updateWreck(dt) {
  const C = TUNING.crash, road = world.road;
  let sp = Math.hypot(K.vx, K.vz);
  K.offroad = Math.abs(player.lat) > ROAD_EDGE();
  if (sp > 0) {
    const mu = K.offroad ? C.slideFrictionOff : C.slideFriction;
    const ns = Math.max(0, sp - (K.hop > 0.05 ? 0.15 : mu) * G * dt);
    K.vx *= ns / sp; K.vz *= ns / sp; sp = ns;
  }
  player.x += K.vx * dt; player.z += K.vz * dt;
  // spin, slowing quickly once it barely moves
  const sd = C.spinDecay * (sp < 2 ? 3 : 1) * dt;
  K.spin = Math.sign(K.spin) * Math.max(0, Math.abs(K.spin) - sd);
  player.heading = wrapAngle(player.heading + K.spin * dt);
  // hop after a hard frontal hit
  K.vy -= G * dt; K.hop += K.vy * dt;
  if (K.hop <= 0) {
    if (K.vy < -1.5) { K.vy *= -0.3; emitDust(player.x, player.y, player.z, 2, 1.4); audio.cue?.('thump', 1); }
    else K.vy = 0;
    K.hop = Math.max(0, K.hop);
  }
  // goes down on its side
  if (K.phase === 'slide' || K.phase === 'rest') player.lean += (K.leanDir * C.fallLean - player.lean) * damp(7, dt);
  // solid things: shapes, the roadside lines / soft barrier, vehicles
  const fh = Math.sin(player.heading), ch = Math.cos(player.heading), H = C.bikeHalf;
  for (let k = -1; k <= 1; k += 2) {
    const cx = player.x + fh * H * k, cz = player.z + ch * H * k;
    if (contactCircle(cx, cz, 0.45, player.y, 1.0, SOLID, _cc)) {
      player.x += _cc.nx * _cc.depth; player.z += _cc.nz * _cc.depth;
      const hit = bounceOff(_cc.nx, _cc.nz, C.crashRestitution);
      if (hit > 3) {
        emitSparks(cx - _cc.nx * 0.4, player.y + 0.3, cz - _cc.nz * 0.4, _cc.nx, _cc.nz, 3 + hit * 0.4, 8 + (hit | 0), player.y);
        audio.cue?.('thump', Math.min(1.6, hit / 6));
        K.spin += (Math.random() - 0.5) * 2;
      }
    }
  }
  if (pushOutOfVehicles(player.x, player.z, 1.0, _vo)) {
    player.x += _vo.nx * _vo.depth; player.z += _vo.nz * _vo.depth;
    bounceOff(_vo.nx, _vo.nz, 0.15);
  }
  const side = clampToStrip(player.x, player.z, 0);
  if (side) {
    player.x = _po.x; player.z = _po.z;
    bounceOff(-side * _cs.rx, -side * _cs.rz, 0.15);
  }
  // relation to the road, height, pitch
  player.s = road.project(player.x, player.z, player.s, _cs);
  player.lat = _cs.lat;
  const lift = 0.42 * smoothstep(0, C.fallLean, Math.abs(player.lean));
  player.y = groundAt(player.x, player.z) + lift + K.hop;
  player.pitch += (0 - player.pitch) * damp(4, dt);
  player.v = sp;
  player.wheelAngle = (player.wheelAngle + sp * 0.6 * dt) % (Math.PI * 2);
  // sparks from the side it is lying on (asphalt), dust off-road, the scrape sound
  if (sp > 1.2 && K.hop < 0.05 && Math.abs(player.lean) > 0.8) {
    const lx = Math.cos(player.heading), lz = -Math.sin(player.heading);      // the bike's left
    const qx = player.x + lx * K.leanDir * 0.35, qz = player.z + lz * K.leanDir * 0.35, gy = player.y - lift + 0.04;
    if (!K.offroad) {
      K.sparkAcc += C.sparkRate * (sp / 20) * dt;
      const n = K.sparkAcc | 0;
      if (n > 0) { K.sparkAcc -= n; emitSparks(qx, gy + 0.05, qz, -K.vx, -K.vz, sp * 0.45 + 1, n, gy); }
    } else {
      K.dustAcc += (sp / 6) * dt;
      if (K.dustAcc > 1) { K.dustAcc -= 1; emitDust(qx, gy, qz, 1, 1.4, 0.5, 0.44, 0.33); }
    }
  }
  audio.scrape = Math.abs(player.lean) > 0.8 && K.hop < 0.05 ? (K.offroad ? Math.min(0.5, sp / 20) : Math.min(1, sp / 12)) : 0;
  if (sp < 0.25 && K.hop <= 0 && K.vy === 0) {
    K.vx = 0; K.vz = 0;
    if (!K.bikeRest) { K.bikeRest = true; K.spin = 0; }
  }
}

// ---------- the rider: tumble, roll to a stop, lie, sit up (then the get-up phases walk him) ----------
function riderCollide(r) {
  if (contactCircle(K.rx, K.rz, r, groundAt(K.rx, K.rz), 1.2, SOLID, _cc)) {
    K.rx += _cc.nx * _cc.depth; K.rz += _cc.nz * _cc.depth;
    const vn = K.rvx * _cc.nx + K.rvz * _cc.nz;
    if (vn < 0) { K.rvx -= 1.2 * vn * _cc.nx; K.rvz -= 1.2 * vn * _cc.nz; }
  }
  if (pushOutOfVehicles(K.rx, K.rz, r + 0.2, _vo)) {
    K.rx += _vo.nx * _vo.depth; K.rz += _vo.nz * _vo.depth;
    const vn = K.rvx * _vo.nx + K.rvz * _vo.nz;
    if (vn < 0) { K.rvx -= vn * _vo.nx; K.rvz -= vn * _vo.nz; }
  }
  const side = clampToStrip(K.rx, K.rz, 0.3);
  if (side) {
    K.rx = _po.x; K.rz = _po.z;
    const nx = -side * _cs.rx, nz = -side * _cs.rz, vn = K.rvx * nx + K.rvz * nz;
    if (vn < 0) { K.rvx -= vn * nx; K.rvz -= vn * nz; }
  }
}

function updateRider(dt) {
  const C = TUNING.crash, fig = figure(), obj = player.unit.rider;
  if (K.phase === 'stand' || K.phase === 'walk' || K.phase === 'lift' || K.phase === 'mount') { fig.update(dt); return; }
  K.rt += dt;
  const sp = Math.hypot(K.rvx, K.rvz);
  switch (K.rState) {
    case 'air':
      K.rvy -= G * dt;
      K.rx += K.rvx * dt; K.rz += K.rvz * dt; K.ry += K.rvy * dt;
      K.roll += K.rollV * dt;
      riderCollide(0.35);
      if (K.ry <= 0.34 && K.rvy < 0) {
        K.ry = 0.34; K.rState = 'roll'; K.rt = 0;
        emitDust(K.rx, groundAt(K.rx, K.rz) + 0.1, K.rz, 4, 1.8);
        audio.cue?.('thump', 1.2);
      }
      break;
    case 'roll': {
      const ns = Math.max(0, sp - C.riderFriction * G * dt);
      if (sp > 0) { K.rvx *= ns / sp; K.rvz *= ns / sp; }
      K.rx += K.rvx * dt; K.rz += K.rvz * dt;
      K.rollV = Math.min(12, ns / 0.34);
      K.roll += K.rollV * dt;
      K.ry = 0.34 + 0.05 * Math.abs(Math.sin(K.roll));
      riderCollide(0.35);
      if (ns > 3 && Math.random() < dt * 3) emitDust(K.rx, groundAt(K.rx, K.rz) + 0.05, K.rz, 1, 1.2);
      if (ns < 0.6) {
        // finish the roll on his back: the next angle ≡ 3π/2 (feet towards where he was going)
        const TAU = Math.PI * 2;
        let d = ((1.5 * Math.PI - K.roll) % TAU + TAU) % TAU;
        if (d < 0.5) d += TAU;
        K.rFrom = K.roll; K.rTo = K.roll + d; K.rState = 'settle'; K.rt = 0;
        fig.setPose('lie', 0.7);
      }
      break;
    }
    case 'settle': {
      const ns = Math.max(0, sp - C.riderFriction * G * dt);
      if (sp > 0) { K.rvx *= ns / sp; K.rvz *= ns / sp; }
      K.rx += K.rvx * dt; K.rz += K.rvz * dt;
      const w = smoothstep(0, 0.75, K.rt);
      K.roll = lerp(K.rFrom, K.rTo, 1 - (1 - w) * (1 - w));
      K.ry += (0.13 - K.ry) * damp(6, dt);
      riderCollide(0.35);
      if (K.rt >= 0.75) { K.rState = 'lie'; K.rt = 0; K.rvx = K.rvz = 0; emitDust(K.rx, groundAt(K.rx, K.rz), K.rz, 2, 1.4); }
      break;
    }
    case 'lie':
      if (K.rt >= C.lieSeconds) { K.rState = 'situp'; K.rt = 0; K.rFrom = K.roll; fig.setPose('sitUp', C.sitUpSeconds); }
      break;
    case 'situp': {
      const w = smoothstep(0, C.sitUpSeconds, K.rt);
      K.roll = K.rFrom + (Math.PI / 2) * w;
      K.ry = lerp(0.13, 0.1, w);
      if (K.rt >= C.sitUpSeconds) { K.rState = 'sit'; K.rt = 0; K.roll = 0; }
      break;
    }
    default: break;     // 'sit': catching his breath
  }
  obj.position.set(K.rx, groundAt(K.rx, K.rz) + K.ry, K.rz);
  _e.set(K.roll % (Math.PI * 2), K.ryaw, 0, 'YXZ');
  obj.quaternion.setFromEuler(_e);
  fig.update(dt);
}

// ---------- phases ----------
function requestGetUp() { if (K.active && K.phase === 'rest') K.want = true; else if (K.active && K.phase === 'slide') K.want = true; }

function updatePhase(dt) {
  const C = TUNING.crash, fig = figure();
  switch (K.phase) {
    case 'slide':
      if (K.bikeRest && K.rState === 'sit') {
        K.phase = 'rest'; K.t = 0; K.waitT = 0;
        setPrompt('Press <kbd>E</kbd> to get back on the bike');
        audio.scrape = 0; audio.cue?.('scrape', false);
      }
      break;
    case 'rest':
      K.waitT += dt;
      if (K.want || K.waitT >= C.autoGetUp) beginGetUp();
      break;
    case 'stand':
      if (K.t >= C.standSeconds) {
        // walk to the bike's (final) spot, on the side he is on
        const lx = Math.cos(K.fh), lz = -Math.sin(K.fh);
        const sd = (K.rx - K.fx) * lx + (K.rz - K.fz) * lz >= 0 ? 1 : -1;
        let tx = K.fx + lx * sd * 0.95, tz = K.fz + lz * sd * 0.95;
        pushOutCircle(tx, tz, 0.3, groundAt(tx, tz), 1.5, SOLID, _po);
        tx = _po.x; tz = _po.z;
        _walkTo.set(tx, 0, tz);
        const dist = Math.hypot(tx - K.rx, tz - K.rz);
        const face = Math.atan2(K.fx - tx, K.fz - tz);
        fig.walkTo([_walkTo], face, clamp(dist / 2.2, C.walkSpeed, C.walkSpeedMax));
        K.phase = 'walk'; K.t = 0;
      }
      break;
    case 'walk':
      K.rx = fig.anchor.x; K.rz = fig.anchor.z;
      if (!fig.busy || K.t > 14) {
        K.phase = 'lift'; K.t = 0;
        K.ax = player.x; K.az = player.z; K.ah = player.heading; K.aLean = player.lean; K.aPitch = player.pitch;
        K.vx = K.vz = 0;
        fig.setPose('lift', 0.4);
        audio.cue?.('thump', 0.4);
      }
      break;
    case 'lift': {
      const w = smoothstep(0, C.liftSeconds, K.t);
      const px = player.x, pz = player.z;
      player.x = lerp(K.ax, K.fx, w); player.z = lerp(K.az, K.fz, w);
      player.heading = wrapAngle(K.ah + wrapAngle(K.fh - K.ah) * w);
      player.lean = K.aLean * (1 - w);
      fig.anchor.x += player.x - px; fig.anchor.z += player.z - pz;      // he moves with the bike if it is shifted
      const road = world.road;
      player.s = road.project(player.x, player.z, player.s, _cs);
      player.lat = _cs.lat;
      player.y = groundAt(player.x, player.z) + 0.42 * smoothstep(0, C.fallLean, Math.abs(player.lean));
      player.pitch = K.aPitch * (1 - w);
      if (K.t >= C.liftSeconds) {
        K.phase = 'mount'; K.t = 0;
        const obj = player.unit.rider;
        fig.inWorld = false;
        player.unit.group.updateMatrixWorld(true);
        K.home.parent.attach(obj);
        K.mP0.copy(obj.position); K.mQ0.copy(obj.quaternion);
        fig.setPose('ride', C.mountSeconds * 0.8);
      }
      break;
    }
    case 'mount': {
      const obj = player.unit.rider, u = Math.min(1, K.t / C.mountSeconds), w = smoothstep(0, 1, u);
      obj.position.lerpVectors(K.mP0, K.home.pos, w);
      obj.position.y += Math.sin(Math.PI * u) * 0.22;            // swinging a leg over
      obj.quaternion.slerpQuaternions(K.mQ0, K.home.quat, w);
      if (u >= 1) finishCrash();
      break;
    }
    default: break;
  }
  // what the crash camera looks at: the bike first, then both, then the rider getting up, then the bike again
  const wr = K.phase === 'slide' ? (K.total < 1 ? 0.15 : 0.45) : K.phase === 'rest' ? 0.55 : K.phase === 'stand' || K.phase === 'walk' ? 0.7 : 0.25;
  const ry = K.phase === 'walk' || K.phase === 'stand' ? 1.0 : 0.4;
  _v.set(lerp(player.x, K.rx, wr), lerp(player.y + 0.5, groundAt(K.rx, K.rz) + ry, wr), lerp(player.z, K.rz, wr));
  K.look.lerp(_v, damp(TUNING.crash.camLook, dt));
  const sep = Math.hypot(player.x - K.rx, player.z - K.rz);
  K.dist = clamp(6 + sep * 0.55, C.camMin, C.camMax);
}

// The nearest free spot for the bike to stand on, facing along the road: where it lies if that is clear, else the
// closest clear point (rings out to 14 m), else its lane at the same road distance.
function findBikeSpot() {
  const road = world.road, C = TUNING.crash;
  road.project(player.x, player.z, player.s, _cs);
  K.fh = _cs.theta;
  const fh = Math.sin(K.fh), ch = Math.cos(K.fh);
  const free = (x, z) => {
    if (clampToStrip(x, z, 0.8)) return false;
    const gy = groundAt(x, z);
    for (let k = -1; k <= 1; k += 2) {
      if (contactCircle(x + fh * C.bikeHalf * k, z + ch * C.bikeHalf * k, C.bikeRadius + 0.15, gy, 1.3, SOLID, _cc)) return false;
    }
    return !pushOutOfVehicles(x, z, 1.4, _vo);
  };
  const x0 = player.x, z0 = player.z;
  if (free(x0, z0)) { K.fx = x0; K.fz = z0; return; }
  for (let r = 0.5; r <= 14; r += 0.5) {
    const n = Math.max(8, Math.round(r * 5));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, x = x0 + Math.cos(a) * r, z = z0 + Math.sin(a) * r;
      if (free(x, z)) { K.fx = x; K.fz = z; return; }
    }
  }
  road.sample(_cs.s, _gs);
  const lane = laneLateral();
  K.fx = _gs.x + _gs.rx * lane; K.fz = _gs.z + _gs.rz * lane;
}

function beginGetUp() {
  const C = TUNING.crash, fig = figure();
  K.phase = 'stand'; K.t = 0; K.want = false;
  setPrompt(null);
  audio.scrape = 0; audio.cue?.('scrape', false);
  K.vx = K.vz = 0;
  findBikeSpot();
  fig.ground = groundAt;
  fig.anchor.set(K.rx, groundAt(K.rx, K.rz), K.rz);
  fig.yaw = K.ryaw; fig.yawTarget = null; fig.tween = null; fig.walking = false; fig.slide = null;
  fig.inWorld = true;
  fig.setPose('stand', C.standSeconds);
}

function finishCrash() {
  const obj = player.unit.rider, fig = figure();
  obj.position.copy(K.home.pos); obj.quaternion.copy(K.home.quat);
  fig.inWorld = false;
  fig.setPose('ride', 0); fig.update(0);
  K.active = false; K.phase = 'idle';
  crashObstacles[0].active = crashObstacles[1].active = false;
  player.crashed = false;
  player.x = K.fx; player.z = K.fz; player.heading = K.fh;
  player.v = 0; player.lean = 0; player.leanV = 0; player.steer = 0; player.yawRate = 0; player.pitch = 0;
  player.kvx = player.kvz = 0; player.vx = player.vz = 0;
  resetRide(player);
  resetDrive(player.drive);
  const road = world.road;
  player.s = road.project(player.x, player.z, player.s, _cs);
  player.lat = _cs.lat;
  player.y = groundAt(player.x, player.z);
  audio.scrape = 0;
  audio.cue?.('engineStart');
  handoffCamera();
}

// Leg load / restart / quit: put the rider back on the bike at once, clear everything.
function resetCrash() {
  if (K.active && player.unit) {
    const obj = player.unit.rider;
    if (K.home.parent) K.home.parent.add(obj);
    obj.position.copy(K.home.pos); obj.quaternion.copy(K.home.quat);
    const fig = figure();
    fig.inWorld = false; fig.walking = false; fig.tween = null; fig.yawTarget = null;
    fig.setPose('ride', 0); fig.update(0);
    setPrompt(null);
    audio.cue?.('scrape', false);
  }
  K.active = false; K.phase = 'idle';
  player.crashed = false;
  crashObstacles[0].active = crashObstacles[1].active = false;
  audio.scrape = 0;
  resetEffects();
}

export { crashActive, crashObstacles, crashTimeScale, crashView, requestGetUp, resetCrash, startCrash, updateCrash };
