import * as THREE from 'three';
import { TUNING } from './config.js';
import { clamp, damp, valueNoise2, wrapAngle } from './util.js';
import { camera } from './scene.js';
import { terrainHeight } from './terrain.js';
import { player } from './bike.js';
import { setPostSpeed } from './post.js';

// ===== SECTION: CAMERA =====
// Chase camera: offset from the bike is smoothed (no speed-dependent lag), slight roll with the lean.
// M5 sense of speed: the FOV widens with speed (fovSpeed degrees at top speed, curved so most of it comes at high
// speed), a high-frequency vibration rises with speed² (more off-road), and road-surface bumps are read from a noise
// function of the road distance, so their frequency follows the speed. The vibration offsets the camera position
// only (the look target stays put), so the horizon trembles without the view swimming.
const cam = { yaw: 0, off: new THREE.Vector3(), roll: 0, fov: TUNING.camera.fovBase, t: 0, sx: 0, sy: 0, sr: 0 };
const _camDesired = new THREE.Vector3(), _camLook = new THREE.Vector3();

function cameraDesiredOffset(yaw, out) {
  const C = TUNING.camera;
  const dist = C.distance + Math.max(0, player.v) * C.distancePerSpeed;
  return out.set(-Math.sin(yaw) * dist, C.height, -Math.cos(yaw) * dist);
}

function resetCamera() {
  cam.yaw = player.heading;
  cam.roll = 0;
  cameraDesiredOffset(cam.yaw, cam.off);
  applyCamera();
}

function updateCamera(dt) {
  const C = TUNING.camera;
  if (dt > 0) {
    if (!player.crashed && player.v > -0.1) cam.yaw += wrapAngle(player.heading - cam.yaw) * damp(C.yawFollow, dt);
    cam.yaw = wrapAngle(cam.yaw);
    cameraDesiredOffset(cam.yaw, _camDesired);
    cam.off.lerp(_camDesired, damp(C.posFollow, dt));
    cam.roll += (player.lean * C.rollFactor - cam.roll) * damp(6, dt);
    const k = clamp(player.v / (TUNING.bike.topSpeedKmh / 3.6), 0, 1);
    const fov = C.fovBase + C.fovSpeed * Math.pow(k, C.fovCurve);
    if (Math.abs(fov - cam.fov) > 0.02) { cam.fov = fov; camera.fov = fov; camera.updateProjectionMatrix(); }
    setPostSpeed(k);
    // vibration + bumps
    cam.t += dt;
    const t = cam.t, live = player.crashed ? 0 : 1;
    const amp = (C.shake * k * k + C.shakeOffroad * (player.offroad || 0) * k) * live;
    const s = player.s;
    const bump = C.bump * Math.min(1, k * 2.2) * live *
      (valueNoise2(s / 6.5, 1.3, 9101) * 0.6 + Math.max(0, valueNoise2(s / 31, 4.7, 9103) - 0.55) * 2.2);
    cam.sy = amp * (Math.sin(t * 31.0) * 0.5 + Math.sin(t * 47.3 + 1.1) * 0.3 + Math.sin(t * 73.9 + 2.3) * 0.2) + bump;
    cam.sx = amp * 0.6 * (Math.sin(t * 27.1 + 0.4) * 0.6 + Math.sin(t * 59.7 + 1.9) * 0.4);
    cam.sr = (C.shakeRoll * k * k * live) * (Math.sin(t * 23.7) * 0.6 + Math.sin(t * 41.3 + 0.7) * 0.4);
  }
  applyCamera();
}

function applyCamera() {
  const C = TUNING.camera;
  const cy0 = Math.cos(cam.yaw), sy0 = Math.sin(cam.yaw);
  let cx = player.x + cam.off.x - cy0 * cam.sx, cy = player.y + cam.off.y + cam.sy, cz = player.z + cam.off.z + sy0 * cam.sx;
  const gh = terrainHeight(cx, cz, player.s);
  if (cy < gh + C.minClearance) cy = gh + C.minClearance;
  camera.position.set(cx, cy, cz);
  _camLook.set(player.x + Math.sin(cam.yaw) * C.lookAhead, player.y + C.lookHeight, player.z + Math.cos(cam.yaw) * C.lookAhead);
  camera.lookAt(_camLook);
  camera.rotateZ(cam.roll + cam.sr);
}

export { resetCamera, updateCamera };
