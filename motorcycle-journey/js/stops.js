import * as THREE from 'three';
import { DIALOGUE, LEGS, LEG_STORY_START, TUNING } from './config.js';
import { $, formatKm } from './util.js';
import { game, world } from './state.js';
import { camera, scene } from './scene.js';
import { getModel } from './models.js';
import { laneSign, makeSample } from './road.js';
import { terrainHeight } from './terrain.js';
import { hideSubtitle, setPrompt, showCenter, showSubtitle } from './hud.js';
import { player } from './bike.js';
import { lead } from './rider.js';
import { audio } from './audio.js';
import { getPhotos } from './photo.js';
import { Figure } from './figures.js';
import { MOMENTS } from './moments.js';

// ===== SECTION: STOPS =====
// Each stop is a calm scripted moment (moments.js): fade to black, park the bikes neatly, cinematic camera
// shots, the riders dismount / walk / sit (figures.js), subtitles from DIALOGUE, then "Press E".
// This file is the framework: the moment context (ctx) handed to the scripts, the camera director,
// fades, letterbox, figures and clean-up. Scripts are generator functions: `yield` = wait one frame.
//
// Frame order: updateStopMoment(dt) runs the script inside GAME FLOW; updateMomentView(dt) runs in the
// MAIN LOOP after the chase camera and overrides it while a moment owns the view (it keeps the view through
// the fade-out after E). removeStopProps() (called on every leg load / unload) puts the riders back on their
// bikes and disposes everything the moment built.

// Static props placed when the leg loads. ds = metres past the parking point, lat = metres towards the kerb
// side (negative = far side). Moment-specific set pieces are built by the scripts instead.
const STOP_PROPS = {
  greenwich:  [{ model: 'bench', ds: 4, lat: 9.5, faceRoad: true }, { model: 'tree_broadleaf', ds: 18, lat: 16 }, { model: 'tree_broadleaf', ds: -14, lat: 15 }],
  lucerne:    [{ model: 'tree_pine', ds: 26, lat: -18 }, { model: 'house_alpine', ds: 70, lat: -34, faceRoad: true }],
  cappadocia: [{ model: 'fairy_chimney', ds: 40, lat: 30 }, { model: 'fairy_chimney', ds: 75, lat: -32 }],
  wadirum:    [{ model: 'rock', ds: 36, lat: 26 }, { model: 'rock', ds: -18, lat: 22 }],
  isha:       [],
};
const stopMoment = { active: false, t: 0, ready: false };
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
  cleanupMoment();
  if (world.stopProps) { scene.remove(world.stopProps); world.stopProps = null; }   // template geometry is shared: not disposed
}

// ---------- moment state ----------
const mo = {
  view: false, gen: null, ctx: null, group: null, anims: [], loops: [],
  shot: null, shotT: 0, camPos: new THREE.Vector3(), camLook: new THREE.Vector3(), fov: 50,
  prevPos: new THREE.Vector3(), prevLook: new THREE.Vector3(), prevFov: 50, savedFov: 0,
  standBike: false, lineIdx: 0,
};
const figs = { lead: null, me: null };
const _sp = makeSample();
const smoother = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (t * (t * 6 - 15) + 10));

function figureFor(key) {
  const unit = key === 'lead' ? lead.unit : player.unit;
  if (!unit) return null;
  if (!figs[key] || figs[key].obj !== unit.rider) figs[key] = new Figure(unit.rider);
  return figs[key];
}

// Ground height under a world point near the stop (road surface on the asphalt, terrain elsewhere).
function groundAt(x, z) {
  const road = world.road;
  if (!road) return 0;
  road.project(x, z, road.length, _sp);
  const R = TUNING.road;
  if (Math.abs(_sp.lat) <= R.width / 2 + R.shoulder) return _sp.y + 0.03;
  return terrainHeight(x, z, road.length);
}

function setFade(target, seconds) {
  const f = game.fade;
  f.target = target;
  f.rate = seconds > 0 ? 1 / seconds : 1e9;
  f.cb = null;
}

function letterbox(on) {
  let top = $('lbTop');
  if (!top && on) {
    top = document.createElement('div'); top.id = 'lbTop'; top.className = 'letterbox top';
    const bot = document.createElement('div'); bot.id = 'lbBot'; bot.className = 'letterbox bot';
    document.body.append(top, bot);
    void top.offsetWidth;
  }
  if (top) { top.classList.toggle('on', on); $('lbBot').classList.toggle('on', on); }
  const hud = $('hud');
  if (hud) hud.classList.toggle('moment', on);
}

// ---------- the context handed to moment scripts ----------
function makeCtx(legIndex) {
  const leg = LEGS[legIndex], road = world.road, side = laneSign(), L = road.length;
  road.sample(L, _sp);
  const theta = _sp.theta;
  const kerbYaw = Math.atan2(_sp.rx * side, _sp.rz * side);
  const ctx = {
    leg, legIndex, side, L, theta, dt: 0, t: 0,
    lake: world.lake,
    group: mo.group,
    lead: figureFor('lead'), me: figureFor('me'),
    // world point at the stop: ds metres along the road from the parking point, k metres towards the kerb,
    // h metres above the ground (or above the lake surface when over water)
    P(ds, k, h = 0, out = new THREE.Vector3()) {
      road.sample(L + ds, _stopS);
      const lat = side * k;
      const x = _stopS.x + _stopS.rx * lat, z = _stopS.z + _stopS.rz * lat;
      let y = groundAt(x, z);
      if (world.lake && h > 0) y = Math.max(y, world.lake.y);
      return out.set(x, y + h, z);
    },
    ground: groundAt,
    // yaw (rotation.y) that faces from a to b; kerbYaw faces out from the road on the kerb side
    yawTo(a, b) { return Math.atan2(b.x - a.x, b.z - a.z); },
    kerbYaw,
    roadYaw: theta,
    add(obj) { mo.group.add(obj); return obj; },
    model(name) {
      const o = getModel(name);
      o.traverse((m) => { if (m.isMesh) { m.userData.sharedGeometry = true; m.castShadow = true; m.receiveShadow = true; } });
      return o;
    },
    anim(fn) { mo.anims.push(fn); },
    cue(name, on) { audio.cue?.(name, on); if (on === true) mo.loops.push(name); },
    fade(target, seconds) { setFade(target, seconds); },
    // Camera move from (p0 -> p1) looking (l0 -> l1) over dur seconds.
    // opts: fov / fov1, ease ('inout' | 'out' | 'linear'), blend (s) = glide in from the current view instead of cutting.
    shot(p0, l0, p1, l1, dur, opts = {}) {
      startShot({ p0: p0.clone(), l0: l0.clone(), p1: (p1 || p0).clone(), l1: (l1 || l0).clone(), dur, fn: null, ...opts });
    },
    // Dynamic camera: fn(t, outPos, outLook) each frame.
    follow(fn, opts = {}) { startShot({ fn, dur: 1, ...opts }); },
    say(who, text, secs) { showSubtitle(who, text, secs); },
    hint(text, secs) { showSubtitle('', text, secs); },
    prompt(html) { setPrompt(html); },
    title() {
      showCenter(leg.stop, `${formatKm(LEG_STORY_START[legIndex] + leg.storyKm)} km from London`, 4.5);
    },
    ready(html) {
      stopMoment.ready = true;
      const last = legIndex === LEGS.length - 1;
      setPrompt(html || (last ? 'Press <kbd>E</kbd> to finish the journey' : 'Press <kbd>E</kbd> to ride on'));
    },
    photoCount() { return getPhotos().length; },
    *wait(secs) { const end = ctx.t + secs; while (ctx.t < end) yield; },
    *until(cond, maxSecs = 1e9) { const end = ctx.t + maxSecs; while (!cond() && ctx.t < end) yield; },
    // Next DIALOGUE line for this stop, held for secs (skipped if the list is shorter).
    *line(secs = 5) {
      const lines = DIALOGUE[leg.id] || [];
      const ln = lines[mo.lineIdx++];
      if (!ln) return;
      showSubtitle(ln.who, ln.text, secs - 0.2);
      yield* ctx.wait(secs);
    },
    skipLine() { mo.lineIdx++; },
    // Fade to black, run setup (place the set, park the bikes, first shot), fade back in.
    *begin(setup) {
      setFade(1, 0.7);
      yield* ctx.until(() => game.fade.v >= 1, 1.5);
      parkPlayerBike();
      mo.view = true;
      setup();
      for (const f of [ctx.lead, ctx.me]) if (f) f.ground = groundAt;
      yield;
      setFade(0, 1.4);
    },
  };
  return ctx;
}

// Park the player's bike neatly 4.4 m behind his on the kerb side (done under black).
function parkPlayerBike() {
  const road = world.road, side = laneSign(), lat = side * TUNING.lead.parkLateral;
  const s = lead.parkS - 4.4;
  road.sample(s, _sp);
  player.x = _sp.x + _sp.rx * lat;
  player.z = _sp.z + _sp.rz * lat;
  player.y = terrainHeight(player.x, player.z, s);
  player.heading = _sp.theta;
  player.v = 0; player.steer = 0; player.lean = 0; player.yawRate = 0;
  player.leanV = 0; player.slipLat = 0; player.slideYaw = 0; player.slideYawV = 0;   // M6
  player.s = s; player.lat = lat;
  player.pitch = Math.atan(_sp.grade);
  mo.standBike = true;
}

// ---------- camera director ----------
function startShot(sh) {
  mo.prevPos.copy(mo.view && mo.shot ? mo.camPos : camera.position);
  if (mo.view && mo.shot) mo.prevLook.copy(mo.camLook);
  else camera.getWorldDirection(mo.prevLook).multiplyScalar(10).add(camera.position);
  mo.prevFov = mo.shot ? mo.fov : camera.fov;
  if (!mo.savedFov) mo.savedFov = camera.fov;
  mo.shot = sh;
  mo.shotT = 0;
}
const _sp0 = new THREE.Vector3(), _sl0 = new THREE.Vector3();
function updateShot(dt) {
  const sh = mo.shot;
  if (!sh) return;
  mo.shotT += dt;
  const t = mo.shotT;
  const u = Math.min(1, t / Math.max(0.001, sh.dur));
  const e = sh.ease === 'linear' ? u : sh.ease === 'out' ? 1 - (1 - u) * (1 - u) : smoother(u);
  if (sh.fn) sh.fn(t, _sp0, _sl0);
  else { _sp0.lerpVectors(sh.p0, sh.p1, e); _sl0.lerpVectors(sh.l0, sh.l1, e); }
  // a very slight hand-held breath
  _sp0.x += Math.sin(t * 0.37) * 0.03; _sp0.y += Math.sin(t * 0.53 + 1) * 0.02; _sp0.z += Math.sin(t * 0.29 + 2) * 0.03;
  const fov0 = sh.fov ?? 50, fov1 = sh.fov1 ?? fov0;
  let fov = fov0 + (fov1 - fov0) * e;
  if (sh.blend > 0 && t < sh.blend) {
    const b = smoother(t / sh.blend);
    _sp0.lerpVectors(mo.prevPos, _sp0, b);
    _sl0.lerpVectors(mo.prevLook, _sl0, b);
    fov = mo.prevFov + (fov - mo.prevFov) * b;
  }
  mo.camPos.copy(_sp0); mo.camLook.copy(_sl0); mo.fov = fov;
}

// ---------- hooks called by GAME FLOW ----------
function startStopMoment(legIndex) {
  const leg = LEGS[legIndex];
  stopMoment.active = true;
  stopMoment.t = 0;
  stopMoment.ready = false;
  setPrompt(null);
  hideSubtitle();
  if (!mo.group) { mo.group = new THREE.Group(); mo.group.name = 'moment'; }
  if (!mo.group.parent) scene.add(mo.group);
  mo.anims.length = 0;
  mo.lineIdx = 0;
  mo.shot = null;
  letterbox(true);
  const ctx = makeCtx(legIndex);
  mo.ctx = ctx;
  const script = MOMENTS[leg.id] || MOMENTS.generic;
  mo.gen = script(ctx);
}

function updateStopMoment(dt) {
  if (!stopMoment.active) return;
  stopMoment.t += dt;
  const ctx = mo.ctx;
  ctx.dt = dt;
  ctx.t = stopMoment.t;
  if (mo.gen) {
    const r = mo.gen.next();
    if (r.done) { mo.gen = null; if (!stopMoment.ready) ctx.ready(); }
  }
}

function endStopMoment() {
  stopMoment.active = false;
  mo.gen = null;
  setPrompt(null);
  hideSubtitle();
}

// Called from the MAIN LOOP after the chase camera (dt = 0 while paused).
function updateMomentView(dt) {
  for (const k of ['lead', 'me']) {
    const f = figs[k];
    if (f && (f.inWorld || f.mixer || f.blendT < 1)) f.update(dt);
  }
  if (!mo.view) return;
  const t = mo.ctx ? stopMoment.t : 0;
  for (const fn of mo.anims) fn(dt, t);
  if (mo.standBike && player.unit) player.unit.group.rotation.z = -TUNING.lead.standLean;
  updateShot(dt);
  if (mo.shot) {
    camera.position.copy(mo.camPos);
    camera.up.set(0, 1, 0);
    camera.lookAt(mo.camLook);
    if (Math.abs(camera.fov - mo.fov) > 0.01) { camera.fov = mo.fov; camera.updateProjectionMatrix(); }
  }
}

function disposeTree(root) {
  root.traverse((o) => {
    if (o.userData && o.userData.sharedGeometry) return;
    if (o.geometry) o.geometry.dispose();
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    for (const m of mats) { if (m.map) m.map.dispose(); m.dispose(); }
  });
}

function cleanupMoment() {
  for (const k of ['lead', 'me']) if (figs[k]) figs[k].restore();
  for (const name of mo.loops) audio.cue?.(name, false);
  mo.loops.length = 0;
  if (mo.group) {
    const kids = mo.group.children.slice();
    for (const c of kids) { mo.group.remove(c); disposeTree(c); }
    if (mo.group.parent) mo.group.parent.remove(mo.group);
  }
  mo.anims.length = 0;
  mo.view = false;
  mo.gen = null;
  mo.ctx = null;
  mo.shot = null;
  mo.standBike = false;
  if (mo.savedFov) { camera.fov = mo.savedFov; camera.updateProjectionMatrix(); mo.savedFov = 0; }
  letterbox(false);
}

export { endStopMoment, placeStopProps, removeStopProps, startStopMoment, stopMoment, updateMomentView, updateStopMoment };
