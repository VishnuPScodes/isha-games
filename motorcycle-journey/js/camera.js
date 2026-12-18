import * as THREE from 'three';
import { TUNING } from './config.js';
import { clamp, damp, wrapAngle } from './util.js';
import { camera } from './scene.js';
import { terrainHeight } from './terrain.js';
import { player } from './bike.js';
import { setPostSpeed } from './post.js';
import { CAM, segmentHit, shapeAt } from './collide.js';
import { crashView } from './crash.js';

// ===== SECTION: CAMERA =====
// Chase camera: offset from the bike is smoothed, slight roll with the lean.
// M5 sense of speed: the FOV widens with speed (fovSpeed degrees at top speed, curved so most of it comes at high
// speed) and a high-frequency engine / wind vibration rises with speed² (more off-road). It offsets the camera
// position only (the look target stays put), so the horizon trembles without the view swimming.
// M6 weight (TUNING.camera.weight scales all of it): the view pitches down under braking and up under acceleration,
// drops back / closes in with the surge, slides to the outside of corners, the horizon rolls partly with the lean
// (with a little lag), the bike's suspension heave and pitch jolt it (this replaces M5's noise "bump", so road
// bumps are felt once, through the suspension), and the follow loosens slightly at high speed.
// Solid world: the camera never goes inside geometry. The segment from the look point to the wanted camera position
// is tested against the big solid shapes (collide.js CAM: buildings, landmarks, chimneys, big rocks); on a hit the
// camera is pulled in front of it at once and eases back out (TUNING.collide camPad / camRelease). Safety net: if it
// is still inside a footprint it is pulled right in and raised. During a crash (crash.js) a steady crash view takes
// over (it holds its place, turns to follow, keeps its distance and height, same collision rules), then hands back
// to the chase camera smoothly (handoffCamera).
const cam = {
  yaw: 0, off: new THREE.Vector3(), roll: 0, fov: TUNING.camera.fovBase, t: 0, sx: 0, sy: 0, sr: 0,
  long: 0, lookDy: 0, sway: 0, jy: 0, jl: 0, jr: 0,
  colK: 1, dt: 0, crashOn: false, hand: 0,
};
const _camDesired = new THREE.Vector3(), _camLook = new THREE.Vector3(), _crashPos = new THREE.Vector3(), _lookFrom = new THREE.Vector3();

function cameraDesiredOffset(yaw, out) {
  const C = TUNING.camera;
  const dist = C.distance + Math.max(0, player.v) * C.distancePerSpeed;
  return out.set(-Math.sin(yaw) * dist, C.height, -Math.cos(yaw) * dist);
}

function resetCamera() {
  cam.yaw = player.heading;
  cam.roll = 0;
  cam.long = 0; cam.lookDy = 0; cam.sway = 0; cam.jy = 0; cam.jl = 0; cam.jr = 0;
  cam.colK = 1; cam.crashOn = false; cam.hand = 0;
  cameraDesiredOffset(cam.yaw, cam.off);
  applyCamera();
}

function updateCamera(dt) {
  const C = TUNING.camera;
  cam.dt = dt;
  if (crashView().active) { updateCrashCamera(dt); return; }
  if (cam.hand > 0) cam.hand = Math.max(0, cam.hand - dt * 0.9);
  if (dt > 0) {
    const k = clamp(player.v / (TUNING.bike.topSpeedKmh / 3.6), 0, 1);
    const W = Math.max(0, C.weight), live = player.crashed ? 0 : 1;
    if (!player.crashed && player.v > -0.1) cam.yaw += wrapAngle(player.heading - cam.yaw) * damp(C.yawFollow, dt);
    cam.yaw = wrapAngle(cam.yaw);
    cameraDesiredOffset(cam.yaw, _camDesired);
    cam.off.lerp(_camDesired, damp(C.posFollow * (1 - C.followLagSpeed * Math.min(1, W) * k), dt));
    cam.roll += (player.lean * C.rollFactor - cam.roll) * damp(C.rollLag, dt);
    const fov = C.fovBase + C.fovSpeed * Math.pow(k, C.fovCurve);
    if (Math.abs(fov - cam.fov) > 0.02) { cam.fov = fov; camera.fov = fov; camera.updateProjectionMatrix(); }
    setPostSpeed(k);
    // weight: surge / pitch from the longitudinal acceleration, sway from the lateral one (all lagged)
    const aL = (player.aLong || 0) * live, aY = (player.aLat || 0) * live, wl = damp(C.weightLag, dt);
    cam.long += (clamp(aL * C.surge * W, -C.maxLong, C.maxLong) - cam.long) * wl;
    cam.lookDy += (clamp(aL * C.pitchLook * W, -C.maxLong, C.maxLong) - cam.lookDy) * wl;
    cam.sway += (clamp(aY * C.sway * W, -C.maxSway, C.maxSway) - cam.sway) * wl;   // + = right: outside of a left turn
    // suspension jolts: the camera rides partly with the bike's body
    const su = player.susp;
    if (su && live) {
      cam.jy = su.h * C.jolt * W;
      cam.jl = (su.h + su.p * C.lookAhead) * C.jolt * W;
      cam.jr = (su.cf - su.cr) * C.joltRoll * W;
    } else { cam.jy *= 1 - damp(6, dt); cam.jl *= 1 - damp(6, dt); cam.jr *= 1 - damp(6, dt); }
    // engine / wind vibration
    cam.t += dt;
    const t = cam.t;
    const amp = (C.shake * k * k + C.shakeOffroad * (player.offroad || 0) * k) * live;
    cam.sy = amp * (Math.sin(t * 31.0) * 0.5 + Math.sin(t * 47.3 + 1.1) * 0.3 + Math.sin(t * 73.9 + 2.3) * 0.2);
    cam.sx = amp * 0.6 * (Math.sin(t * 27.1 + 0.4) * 0.6 + Math.sin(t * 59.7 + 1.9) * 0.4);
    cam.sr = (C.shakeRoll * k * k * live) * (Math.sin(t * 23.7) * 0.6 + Math.sin(t * 41.3 + 0.7) * 0.4);
  }
  applyCamera();
}

function applyCamera() {
  const C = TUNING.camera;
  const cy0 = Math.cos(cam.yaw), sy0 = Math.sin(cam.yaw);
  const side = cam.sx + cam.sway;                 // along the camera's right (-cos yaw, sin yaw)
  let cx = player.x + cam.off.x - cy0 * side - sy0 * cam.long;
  let cy = player.y + cam.off.y + cam.sy + cam.jy;
  const cz = player.z + cam.off.z + sy0 * side - cy0 * cam.long;
  const gh = terrainHeight(cx, cz, player.s);
  if (cy < gh + C.minClearance) cy = gh + C.minClearance;
  camera.position.set(cx, cy, cz);
  _camLook.set(player.x + sy0 * C.lookAhead, player.y + C.lookHeight + cam.lookDy + cam.jl, player.z + cy0 * C.lookAhead);
  if (cam.hand > 0) { const w = cam.hand * cam.hand * (3 - 2 * cam.hand); _camLook.lerp(_lookFrom, w); }
  // keep out of buildings and walls: the segment from a point above the bike to the camera
  const ax = player.x, ay = player.y + C.lookHeight, az = player.z;
  _camDesired.set(cx, cy, cz);
  keepOutOfGeometry(ax, ay, az, _camDesired, cam.dt);
  camera.position.copy(_camDesired);
  camera.lookAt(_camLook);
  camera.rotateZ(cam.roll + cam.sr + cam.jr);
}

// Pull p (the wanted camera position) in along the segment from (ax, ay, az) so it never sits in a solid shape:
// at once when something is in the way, easing back out when it clears. Safety net: still inside -> pulled right in
// and raised.
function keepOutOfGeometry(ax, ay, az, p, dt) {
  const P = TUNING.collide;
  const dx = p.x - ax, dy = p.y - ay, dz = p.z - az, len = Math.hypot(dx, dy, dz);
  if (len < 1e-3) return;
  const t = segmentHit(ax, ay, az, p.x, p.y, p.z, P.camPad, CAM);
  const want = t < 1 ? Math.max(Math.min(1, P.camMinDist / len), t) : 1;
  if (want < cam.colK || !(dt > 0)) cam.colK = Math.min(want, cam.colK);
  else cam.colK += (want - cam.colK) * damp(P.camRelease, dt);
  const k = cam.colK;
  p.set(ax + dx * k, ay + dy * k, az + dz * k);
  if (shapeAt(p.x, p.y, p.z, P.camPad * 0.5, CAM)) {
    const kk = Math.min(1, P.camMinDist / len);
    p.set(ax + dx * kk, ay + dy * kk + P.camRaise, az + dz * kk);
    cam.colK = kk;
  }
}

// Crash view: steady, third person. Holds where the chase camera was, turns to follow the look point (crash.js:
// the bike, then bike and rider, then the rider getting up), drifts in or out to keep it framed, keeps its height.
function updateCrashCamera(dt) {
  const C = TUNING.crash, CC = TUNING.camera, V = crashView(), L = V.look;
  if (!cam.crashOn) {
    cam.crashOn = true;
    _crashPos.copy(camera.position);
    cam.colK = 1;
  }
  const k = damp(C.camFollow, dt);
  let dx = _crashPos.x - L.x, dz = _crashPos.z - L.z;
  let d = Math.hypot(dx, dz);
  if (d < 1e-3) { dx = -Math.sin(player.heading); dz = -Math.cos(player.heading); d = 1; }
  const want = clamp(d, C.camMin, Math.max(C.camMin, V.dist));
  const nd = d + (want - d) * k;
  _crashPos.x = L.x + (dx / d) * nd; _crashPos.z = L.z + (dz / d) * nd;
  const gh = terrainHeight(_crashPos.x, _crashPos.z, player.s);
  const wantY = Math.max(L.y + C.camHeight, gh + CC.minClearance);
  _crashPos.y += (wantY - _crashPos.y) * k;
  if (_crashPos.y < gh + CC.minClearance) _crashPos.y = gh + CC.minClearance;
  keepOutOfGeometry(L.x, L.y, L.z, _crashPos, dt);
  cam.roll += (0 - cam.roll) * damp(4, dt);
  if (Math.abs(cam.fov - CC.fovBase) > 0.02 && dt > 0) {
    cam.fov += (CC.fovBase - cam.fov) * damp(2, dt);
    camera.fov = cam.fov; camera.updateProjectionMatrix();
  }
  setPostSpeed(0);
  camera.position.copy(_crashPos);
  camera.lookAt(L);
  if (Math.abs(cam.roll) > 1e-4) camera.rotateZ(cam.roll);
  _lookFrom.copy(L);
}

// The crash is over (the rider is back on): the chase camera picks up from where the crash view is, and its look
// point blends over from the crash view's.
function handoffCamera() {
  cam.crashOn = false;
  cam.yaw = player.heading;
  cam.off.set(camera.position.x - player.x, camera.position.y - player.y, camera.position.z - player.z);
  cam.roll = 0; cam.long = 0; cam.lookDy = 0; cam.sway = 0; cam.jy = 0; cam.jl = 0; cam.jr = 0;
  cam.colK = 1;
  cam.hand = 1;
}

export { handoffCamera, resetCamera, updateCamera };
