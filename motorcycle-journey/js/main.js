import { LEGS, TOTAL_STORY_KM, TUNING } from './config.js';
import { $, approach, formatKm } from './util.js';
import { PLAYABLE_STATES, game, world } from './state.js';
import { applyTimeOfDay, rebuildRidges, updateAtmosphere, updateSunFollow } from './scene.js';
import { preloadModels, registerBuilders } from './models.js';
import { buildRoad } from './road.js';
import { createLegMaterials, disposeAllChunks, disposeLegMaterials, setupBridges, updateChunks } from './terrain.js';
import { buildWater, removeWater, setupLake } from './scenery.js';
import { createUnit, input, player, resetPlayerOnRoad, setupHeadlight, syncUnit, updatePlayer } from './bike.js';
import { lead, leadDistanceToPlayer, resetLead, updateLead } from './rider.js';
import { resetCamera, updateCamera } from './camera.js';
import { buildJourneyTicks, hideCenter, hideSubtitle, setHudVisible, setPrompt, showCenter, showSubtitle, updateHud } from './hud.js';
import { endStopMoment, placeStopProps, removeStopProps, startStopMoment, stopMoment, updateMomentView, updateStopMoment } from './stops.js';
import { takePhoto } from './photo.js';
import { startSeaCard } from './seacard.js';
import { showEnding } from './album.js';
import { audio } from './audio.js';
import { clearProgress, loadProgress, saveProgress } from './save.js';
import { initMenus, showGuideOnce } from './menu.js';
// M5 realism and feel
import { renderFrame } from './post.js';
import { PROP_BUILDERS } from './props.js';
import { FAUNA_BUILDERS } from './fauna.js';
import { buildBridgeStructures, removeBridgeStructures, resetRoadside } from './roadside.js';
import { buildLandmarks, removeLandmarks, updateLandmarks } from './landmarks.js';
import { clearTraffic, resetTraffic, updateTraffic } from './traffic.js';
// Journey facts (roadside soil markers, fact card, HUD counter)
import { removeFactMarkers, setupFactMarkers, updateFactMarkers } from './factmarkers.js';
import { clearFactCards, initFactUi, updateFactUi } from './factcard.js';
import { prepareBanners } from './banners.js';
// Solid world and visible crashes (no fade, no respawn)
import { crashTimeScale, requestGetUp, resetCrash } from './crash.js';
import { trafficPlayerContact } from './traffic.js';
import { clearHerd, updateHerd } from './herd.js';
import { resetEffects, updateEffects } from './effects.js';

// ===== SECTION: GAME FLOW =====
// States: title -> (seacard) -> riding -> waiting -> stop -> transition -> next leg ... -> complete.
// 'missed' (he rode on) restarts the leg. game.paused overlays any playable state.
const PAUSABLE_STATES = new Set(['riding', 'waiting', 'stop', 'missed', 'seacard']);
const keys = new Set();
const screens = { title: $('title'), seacard: $('seacard'), pause: $('pause'), complete: $('complete') };

function showScreen(name) {
  for (const k of Object.keys(screens)) screens[k].classList.toggle('hidden', k !== name);
}

function fadeTo(target, seconds, cb) {
  const f = game.fade;
  f.target = target;
  f.rate = seconds > 0 ? 1 / seconds : 1e9;
  f.cb = cb || null;
}
function updateFade(dt) {
  const f = game.fade;
  if (f.v !== f.target) f.v = approach(f.v, f.target, f.rate * dt);
  else if (f.cb) { const cb = f.cb; f.cb = null; cb(); }
}
function setFadeNow(v) { const f = game.fade; f.v = v; f.target = v; f.cb = null; }

function readInput() {
  if (game.state === 'riding' || game.state === 'waiting' || game.state === 'missed') {
    input.throttle = keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0;
    input.brake = keys.has('KeyS') || keys.has('ArrowDown');
    input.hardBrake = keys.has('Space');
    input.steer = (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0);
  } else {
    input.throttle = 0; input.brake = false; input.hardBrake = false; input.steer = 0;
  }
}

function refreshTitle() {
  const saved = loadProgress();
  const btnC = $('btnContinue'), btnS = $('btnStart'), note = $('titleNote');
  btnC.disabled = btnS.disabled = !game.modelsReady;
  let noteText = '';
  if (saved >= 0 && saved < LEGS.length - 1) {
    btnC.classList.remove('hidden');
    btnC.textContent = `Continue \u2014 Leg ${saved + 2}: to ${LEGS[saved + 1].stop}`;
    btnS.textContent = 'Start over';
  } else {
    btnC.classList.add('hidden');
    if (saved === LEGS.length - 1) {
      btnS.textContent = 'Start over';
      noteText = 'You reached the Isha Yoga Center. Start over to ride the journey again.';
    } else {
      btnS.textContent = 'Begin the journey';
    }
  }
  note.textContent = game.modelsReady ? noteText : 'Preparing the road\u2026';
  $('title').classList.toggle('loading', !game.modelsReady);
}

function goTitle() {
  game.paused = false;
  unloadWorld();
  game.state = 'title';
  setHudVisible(false);
  hideCenter(); hideSubtitle(); setPrompt(null);
  setFadeNow(0);
  audio.stopAll();
  clearFactCards();
  refreshTitle();
  showScreen('title');
}

function startFrom(legIndex) {
  if (!game.modelsReady) return;
  audio.init();
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  showGuideOnce(() => beginLeg(legIndex, true));   // control guide before the first ride
}

function beginLeg(i, showSea = true) {
  game.paused = false;
  const leg = LEGS[i];
  setHudVisible(false);
  hideCenter(); hideSubtitle(); setPrompt(null);
  setFadeNow(1);
  if (showSea && leg.seaCard) {
    $('seaText').textContent = leg.seaCard;
    $('seaSub').textContent = `${leg.from}  \u2192  ${leg.stop}`;
    screens.seacard.classList.remove('fadein');
    void screens.seacard.offsetWidth;            // restart the CSS animation
    screens.seacard.classList.add('fadein');
    showScreen('seacard');
    game.state = 'seacard';
    game.seaT = 0;
    loadLeg(i);                                   // built behind the card
    startSeaCard(i);                              // M3: animated crossing (seacard.js)
  } else {
    showScreen(null);
    loadLeg(i);
    startRiding();
  }
}

function loadLeg(i) {
  unloadWorld();
  const leg = LEGS[i];
  world.leg = leg;
  world.legIndex = i;
  world.materials = createLegMaterials();
  world.road = buildRoad(leg);
  world.bridges = setupBridges(leg, world.road);     // M5: before any terrain is evaluated
  resetRoadside(world.road, leg);
  world.lake = setupLake(leg, world.road);
  rebuildRidges(leg.seed);
  applyTimeOfDay(leg.timeOfDay);
  resetPlayerOnRoad(TUNING.flow.playerStartS, 0);
  player.controlsLocked = false;
  resetLead(TUNING.lead.startS);
  placeStopProps();
  buildLandmarks();                               // M5: registers footprints before scenery is placed
  setupFactMarkers();                             // journey facts: after landmarks / bridges, before the chunks
  updateChunks(player.s, Infinity);               // synchronous first build
  buildBridgeStructures();
  resetTraffic();
  if (world.lake) world.water = buildWater(world.lake, world.road);
  player.unit.group.visible = true;
  lead.unit.group.visible = true;
  syncUnits();
  resetCamera();
  updateSunFollow(player.x, player.y, player.z);
  updateAtmosphere(0);
  stopMoment.active = false;
  game.countdown = 0;
  game.missedFading = false;
  audio.setLeg(leg);
}

function unloadWorld() {
  clearTraffic();
  resetCrash();                                   // the rider back on the bike, prompt and sparks cleared
  resetEffects();
  removeFactMarkers();
  removeLandmarks();
  removeBridgeStructures();
  disposeAllChunks();                             // also removes the chunks' collision shapes and animals
  clearHerd();
  world.bridges = [];
  world.roadside = null;
  removeStopProps();
  removeWater();
  world.lake = null;
  disposeLegMaterials(world.materials);
  world.materials = null;
  world.road = null;
  if (player.unit) player.unit.group.visible = false;
  if (lead.unit) lead.unit.group.visible = false;
}

function startRiding() {
  showScreen(null);
  game.state = 'riding';
  setHudVisible(true);
  fadeTo(0, TUNING.flow.legFadeIn);
  const leg = world.leg;
  showCenter(`Leg ${world.legIndex + 1} of ${LEGS.length}`, `${leg.from}  \u2192  ${leg.stop}`, 4);
  showSubtitle('', 'Follow Sadhguru. When he stops, stop beside him.', 5);
}

// Called by the LEAD RIDER section when he has parked at the stop.
function onLeadParked() {
  if (game.state !== 'riding') return;
  game.state = 'waiting';
  game.countdown = TUNING.stop.waitSeconds;
  showSubtitle('', 'He has pulled over. Ride up beside him and stop.', 4);
}

function enterStop() {
  game.state = 'stop';
  $('#skipStop')?.classList.remove('hidden');
  player.controlsLocked = true;
  saveProgress(world.legIndex);
  hideCenter();
  startStopMoment(world.legIndex);
}

// Skip the rest of a stop's moment (Q or the on-screen button) and ride on to the next leg.
function skipStop() {
  if (game.paused || game.state !== 'stop') return;
  stopMoment.ready = true;
  audio.stopAll?.();               // end any moment loops (campfire, sea waves) cut short by the skip
  rideOn();
}

// Solid contact with Sadhguru's bike: no passing through him. Touching from behind matches his speed (a nudge,
// never a crash); side contact pushes the player out sideways. Bike footprint ≈ 2.4 m long × 0.95 m wide.
let _bumpCool = 0;
function separateFromLead() {
  if (player.crashed || player.controlsLocked || !lead.unit || !lead.unit.group.visible) return;
  if (game.state !== 'riding' && game.state !== 'waiting') return;
  const fh = Math.sin(player.heading), ch = Math.cos(player.heading);
  const dx = player.x - lead.x, dz = player.z - lead.z;
  const along = dx * fh + dz * ch;       // > 0: player is ahead of him
  const side = dx * ch - dz * fh;        // lateral offset in the player's frame
  const L = 2.4, W = 0.95;
  if (Math.abs(along) >= L || Math.abs(side) >= W) { _bumpCool = Math.max(0, _bumpCool - 1 / 120); return; }
  const penAlong = L - Math.abs(along), penSide = W - Math.abs(side);
  if (penSide < penAlong) {
    const k = (side >= 0 ? 1 : -1) * penSide;           // push straight out to the side
    player.x += ch * k; player.z -= fh * k;
  } else if (along < 0) {
    player.x -= fh * penAlong; player.z -= ch * penAlong;  // behind him: back off and match his speed
    if (player.v > lead.v) player.v = Math.max(0, lead.v - 1.5);
  } else {
    player.x += fh * penAlong; player.z += ch * penAlong;  // he caught the player: pushed ahead
    if (player.v < lead.v) player.v = lead.v;
  }
  if (_bumpCool <= 0) { audio.cue?.('thump'); _bumpCool = 0.6; }
}

function rideOn() {
  if (game.state !== 'stop' || !stopMoment.ready) return;
  $('#skipStop')?.classList.add('hidden');
  endStopMoment();
  game.state = 'transition';
  const next = world.legIndex + 1;
  if (next >= LEGS.length) fadeTo(1, 1.2, showComplete);
  else fadeTo(1, 0.8, () => beginLeg(next, true));
}

function missedStop() {
  game.state = 'missed';
  game.missedT = 0;
  game.missedFading = false;
  lead.phase = 'leaving';
  showCenter('He rode on without you', 'The leg will begin again', TUNING.stop.missedMessageSeconds + 1);
}

function showComplete() {
  unloadWorld();
  game.state = 'complete';
  setHudVisible(false);
  hideCenter(); hideSubtitle(); setPrompt(null);
  $('completeText').textContent =
    `${formatKm(TOTAL_STORY_KM)} km from Parliament Square, London, to the Isha Yoga Center, riding behind Sadhguru all the way.`;
  showScreen(null);                               // M3: album, then credits (album.js) replace the complete screen
  setFadeNow(0);
  audio.stopAll();
  showEnding({ playAgain: () => startFrom(0), startOver: () => { clearProgress(); goTitle(); } });
}

function togglePause(force) {
  const want = force === undefined ? !game.paused : force;
  if (want === game.paused) return;
  if (want && !PAUSABLE_STATES.has(game.state)) return;
  game.paused = want;
  if (want) {
    showScreen('pause');
    audio.pause();
  } else {
    showScreen(game.state === 'seacard' ? 'seacard' : null);
    audio.resume();
  }
}

function restartLeg() {
  togglePause(false);
  game.state = 'transition';
  hideCenter(); hideSubtitle(); setPrompt(null);
  stopMoment.active = false;
  fadeTo(1, 0.4, () => beginLeg(world.legIndex, false));
}

function updateFlow(dt) {
  switch (game.state) {
    case 'seacard':
      game.seaT += dt;
      if (game.seaT >= TUNING.flow.seaCardSeconds) startRiding();
      break;
    case 'waiting': {
      const S = TUNING.stop;
      game.countdown -= dt;
      if (!player.crashed && leadDistanceToPlayer() <= S.nearDistance && Math.abs(player.v) * 3.6 < S.nearSpeedKmh) enterStop();
      else if (game.countdown <= 0) { game.countdown = 0; missedStop(); }
      break;
    }
    case 'stop':
      updateStopMoment(dt);
      break;
    case 'missed':
      game.missedT += dt;
      if (!game.missedFading && game.missedT >= TUNING.stop.missedMessageSeconds) {
        game.missedFading = true;
        fadeTo(1, 0.7, () => { loadLeg(world.legIndex); startRiding(); });
      }
      break;
    default:
      break;
  }
}

function syncUnits() {
  // M6: suspension on the body; the player's rear step-out (slideYaw) is drawn only, the heading is unchanged
  syncUnit(player.unit, player.x, player.y, player.z, player.heading + (player.slideYaw || 0), player.pitch, player.lean, player.wheelAngle, player.susp);
  syncUnit(lead.unit, lead.x, lead.y, lead.z, lead.heading, lead.pitch, lead.lean, lead.wheelAngle, lead.susp);
}

// ---- input + buttons ----
const PREVENT_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);
window.addEventListener('keydown', (e) => {
  const inGame = game.state !== 'title' && game.state !== 'complete' && game.state !== 'boot';
  if (inGame && PREVENT_KEYS.has(e.code)) e.preventDefault();
  keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'Escape') togglePause();
  else if (e.code === 'KeyE' && !game.paused && game.state === 'seacard') game.seaT = Math.max(game.seaT, TUNING.flow.seaCardSeconds);
  else if (e.code === 'KeyE' && !game.paused && player.crashed) requestGetUp();
  else if (e.code === 'KeyE' && !game.paused) rideOn();
  else if (e.code === 'KeyP' && !game.paused) takePhoto();
  else if (e.code === 'KeyQ') skipStop();
});
document.addEventListener('click', (e) => { if (e.target.closest?.('#skipStop')) skipStop(); });
window.addEventListener('keyup', (e) => { keys.delete(e.code); });
function autoPause() {
  keys.clear();
  if (!game.paused && PLAYABLE_STATES.has(game.state)) togglePause(true);
}
window.addEventListener('blur', autoPause);
document.addEventListener('visibilitychange', () => { if (document.hidden) autoPause(); });

function wireButtons() {
  const click = (id, fn) => $(id).addEventListener('click', (e) => { e.currentTarget.blur(); fn(); });
  click('btnContinue', () => {
    const saved = loadProgress();
    startFrom(saved >= 0 && saved < LEGS.length - 1 ? saved + 1 : 0);
  });
  click('btnStart', () => {
    // Start over clears only the leg progress; collected journey facts (localStorage 'mj_facts', journal.js) are
    // knowledge, not progress, so they are kept without asking.
    if (loadProgress() >= 0) clearProgress();
    startFrom(0);
  });
  click('btnResume', () => togglePause(false));
  click('btnRestartLeg', restartLeg);
  click('btnQuit', goTitle);
  click('btnBackTitle', goTitle);
}

// ===== SECTION: MAIN LOOP =====
let lastFrame = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  let dt = (now - lastFrame) / 1000;
  lastFrame = now;
  if (!(dt > 0)) dt = 0;
  dt = Math.min(dt, TUNING.maxFrameDt);
  readInput();

  let wdt = 0;                                      // world time: slowed briefly at a crash's impact (crash.js)
  if (!game.paused) {
    wdt = world.road ? dt * crashTimeScale(dt) : dt;
    if (world.road && game.state !== 'seacard') {
      const steps = Math.max(1, Math.ceil(wdt / TUNING.physicsStep - 1e-6));
      const h = wdt / steps;
      for (let i = 0; i < steps; i++) {
        updatePlayer(h);
        trafficPlayerContact();                     // vehicles: momentum exchange, bump or crash
        updateLead(h);
        separateFromLead();
      }
    }
    if (world.road) { updateTraffic(wdt); updateHerd(wdt); }
    updateFlow(dt);
    updateFade(dt);
  }

  if (world.road) {
    updateChunks(player.s, TUNING.terrain.buildBudgetMs);
    syncUnits();
    updateCamera(game.paused ? 0 : dt);
    updateMomentView(game.paused ? 0 : dt);         // M3: stop-moment camera, figures, props
    updateSunFollow(player.x, player.y, player.z);
    updateAtmosphere(game.paused ? 0 : dt);
    audio.update(game.paused ? 0 : dt);
    updateLandmarks(game.paused ? 0 : dt);
    updateFactMarkers(game.paused ? 0 : dt);        // journey facts: spin, collect, sparkle
    updateEffects(wdt);                             // sparks, impact flash, dust (pooled)
    renderFrame();                                  // M5: post-processing on High, direct render on Low
  }
  updateHud(game.paused ? 0 : dt);
  updateFactUi(game.paused ? 0 : dt);              // fact card timer (pauses with the game)
}

async function init() {
  registerBuilders({ ...PROP_BUILDERS, ...FAUNA_BUILDERS });   // M5 generated models (scenery parts)
  buildJourneyTicks();
  $('titleKm').textContent = formatKm(TOTAL_STORY_KM);
  wireButtons();
  initMenus();
  initFactUi();                                   // fact card + HUD counter (journal.js API)
  prepareBanners();                               // Save Soil flag / banner textures and materials (banners.js)
  game.state = 'title';
  setFadeNow(0);
  refreshTitle();
  showScreen('title');
  requestAnimationFrame(frame);

  await preloadModels();
  player.unit = createUnit(false);
  setupHeadlight(player.unit);
  lead.unit = createUnit(true);
  game.modelsReady = true;
  if (game.state === 'title') refreshTitle();
}

init();

export { onLeadParked };
