import * as THREE from 'three';
import { DIALOGUE, LEGS, LEG_STORY_START, TUNING } from './config.js';
import { formatKm } from './util.js';
import { world } from './state.js';
import { scene } from './scene.js';
import { getModel } from './models.js';
import { laneSign, makeSample } from './road.js';
import { terrainHeight } from './terrain.js';
import { hideSubtitle, setPrompt, showCenter, showSubtitle } from './hud.js';

// ===== SECTION: STOPS =====
// M1 placeholder: a few props at each stop and timed subtitles from DIALOGUE. M3 builds the real moments.
// Prop positions: ds = metres past the parking point, lat = metres towards the kerb side (negative = far side).
const STOP_PROPS = {
  greenwich:  [{ model: 'bench', ds: 4, lat: 9.5, faceRoad: true }, { model: 'tree_broadleaf', ds: 18, lat: 16 }, { model: 'tree_broadleaf', ds: -14, lat: 15 }],
  lucerne:    [{ model: 'bench', ds: 4, lat: 9.5, faceRoad: true }, { model: 'tree_pine', ds: 26, lat: -18 }, { model: 'house_alpine', ds: 70, lat: -34, faceRoad: true }],
  cappadocia: [{ model: 'balloon', ds: 180, lat: 90, lift: 45 }, { model: 'balloon', ds: 260, lat: -70, lift: 75 }, { model: 'fairy_chimney', ds: 40, lat: 30 }, { model: 'fairy_chimney', ds: 75, lat: -32 }],
  wadirum:    [{ model: 'tent', ds: 10, lat: 17, faceRoad: true }, { model: 'campfire', ds: 4, lat: 11 }, { model: 'rock', ds: 36, lat: 26 }],
  isha:       [{ model: 'isha_gate', ds: 30, lat: 0 }],
};
const stopMoment = { active: false, t: 0, lines: [], lineIdx: -1, lineDur: 1, ready: false };
const _stopS = makeSample();

function placeStopProps() {
  removeStopProps();
  const leg = world.leg, road = world.road;
  const list = STOP_PROPS[leg.id] || [];
  const grp = new THREE.Group();
  grp.name = 'stopProps';
  const side = laneSign();
  for (const p of list) {
    const s = road.length + p.ds;
    road.sample(s, _stopS);
    const lat = side * p.lat;
    const x = _stopS.x + _stopS.rx * lat, z = _stopS.z + _stopS.rz * lat;
    const obj = getModel(p.model);
    obj.position.set(x, terrainHeight(x, z, s) + (p.lift || 0), z);
    obj.rotation.y = _stopS.theta + (p.faceRoad ? (Math.sign(lat) || side) * Math.PI / 2 : 0);
    obj.traverse((o) => { if (o.isMesh) o.userData.sharedGeometry = true; });
    grp.add(obj);
  }
  scene.add(grp);
  world.stopProps = grp;
}
function removeStopProps() {
  if (world.stopProps) { scene.remove(world.stopProps); world.stopProps = null; }   // template geometry is shared: not disposed
}

function startStopMoment(legIndex) {
  const leg = LEGS[legIndex];
  const lines = DIALOGUE[leg.id] || [];
  stopMoment.active = true;
  stopMoment.t = 0;
  stopMoment.lines = lines;
  stopMoment.lineIdx = -1;
  stopMoment.lineDur = TUNING.stop.momentSeconds / Math.max(1, lines.length);
  stopMoment.ready = false;
  showCenter(leg.stop, `${formatKm(LEG_STORY_START[legIndex] + leg.storyKm)} km from London`, 3.5);
  setPrompt(null);
}

function updateStopMoment(dt) {
  if (!stopMoment.active) return;
  stopMoment.t += dt;
  const idx = Math.floor(stopMoment.t / stopMoment.lineDur);
  if (idx !== stopMoment.lineIdx && idx < stopMoment.lines.length) {
    stopMoment.lineIdx = idx;
    const line = stopMoment.lines[idx];
    showSubtitle(line.who, line.text, stopMoment.lineDur - 0.15);
  }
  if (!stopMoment.ready && stopMoment.t >= TUNING.stop.momentSeconds) {
    stopMoment.ready = true;
    const last = world.legIndex === LEGS.length - 1;
    setPrompt(last ? 'Press <kbd>E</kbd> to finish the journey' : 'Press <kbd>E</kbd> to ride on');
  }
}

function endStopMoment() {
  stopMoment.active = false;
  setPrompt(null);
  hideSubtitle();
}

export { endStopMoment, placeStopProps, removeStopProps, startStopMoment, stopMoment, updateStopMoment };
