import * as THREE from 'three';
import { TUNING } from './config.js';
import { clamp, damp, wrapAngle } from './util.js';
import { camera } from './scene.js';
import { terrainHeight } from './terrain.js';
import { player } from './bike.js';

// ===== SECTION: CAMERA =====
// Chase camera: offset from the bike is smoothed (no speed-dependent lag), slight roll with the lean.
const cam = { yaw: 0, off: new THREE.Vector3(), roll: 0, fov: TUNING.camera.fovBase };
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
    const fov = C.fovBase + C.fovSpeed * clamp(player.v / (TUNING.bike.topSpeedKmh / 3.6), 0, 1);
    if (Math.abs(fov - cam.fov) > 0.02) { cam.fov = fov; camera.fov = fov; camera.updateProjectionMatrix(); }
  }
  applyCamera();
}

function applyCamera() {
  const C = TUNING.camera;
  let cx = player.x + cam.off.x, cy = player.y + cam.off.y, cz = player.z + cam.off.z;
  const gh = terrainHeight(cx, cz, player.s);
  if (cy < gh + C.minClearance) cy = gh + C.minClearance;
  camera.position.set(cx, cy, cz);
  _camLook.set(player.x + Math.sin(cam.yaw) * C.lookAhead, player.y + C.lookHeight, player.z + Math.cos(cam.yaw) * C.lookAhead);
  camera.lookAt(_camLook);
  camera.rotateZ(cam.roll);
}

export { resetCamera, updateCamera };
