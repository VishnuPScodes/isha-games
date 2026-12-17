import { LEGS, LEG_STORY_START, TOTAL_STORY_KM, TUNING } from './config.js';
import { $, clamp, formatKm } from './util.js';
import { game, world } from './state.js';
import { crashFadeAmount, player } from './bike.js';
import { lead, leadDistanceToPlayer } from './rider.js';

// ===== SECTION: HUD =====
const hud = {
  root: $('hud'), jFill: $('jFill'), jBar: $('jBar'), jKm: $('jKm'), jNext: $('jNext'),
  gap: $('gap'), countdown: $('countdown'), cdTime: $('cdTime'), speed: $('spdVal'),
  subtitle: $('subtitle'), center: $('centerMsg'), prompt: $('prompt'), fade: $('fade'),
  ticks: [],
};
hud.centerBig = hud.center.querySelector('.big');
hud.centerSmall = hud.center.querySelector('.small');
const hudCache = Object.create(null);
const hudTimers = { center: 0, subtitle: 0 };

function setText(el, key, text) {
  if (hudCache[key] !== text) { hudCache[key] = text; el.textContent = text; }
}
function setClass(el, key, cls, on) {
  const k = `${key}_${cls}`;
  if (hudCache[k] !== on) { hudCache[k] = on; el.classList.toggle(cls, on); }
}
function setHudVisible(v) { hud.root.classList.toggle('off', !v); }

function buildJourneyTicks() {
  for (let i = 0; i < LEGS.length; i++) {
    const t = document.createElement('div');
    t.className = 'jtick';
    t.style.left = `${((LEG_STORY_START[i] + LEGS[i].storyKm) / TOTAL_STORY_KM) * 100}%`;
    t.title = LEGS[i].stop;
    hud.jBar.appendChild(t);
    hud.ticks.push(t);
  }
}

function showCenter(big, small, seconds) {
  hud.centerBig.textContent = big || '';
  hud.centerSmall.textContent = small || '';
  hud.center.classList.add('show');
  hudTimers.center = seconds;
}
function hideCenter() { hud.center.classList.remove('show'); hudTimers.center = 0; }

function showSubtitle(who, text, seconds) {
  hud.subtitle.textContent = '';
  if (who) {
    const w = document.createElement('span');
    w.className = 'who';
    w.textContent = who;
    hud.subtitle.appendChild(w);
  }
  hud.subtitle.appendChild(document.createTextNode(text));
  hud.subtitle.classList.add('show');
  hudTimers.subtitle = seconds;
}
function hideSubtitle() { hud.subtitle.classList.remove('show'); hudTimers.subtitle = 0; }

// html: trusted, code-authored strings only (e.g. 'Press <kbd>E</kbd> to ride on')
function setPrompt(html) {
  if (!html) { hud.prompt.classList.add('hidden'); return; }
  hud.prompt.innerHTML = html;
  hud.prompt.classList.remove('hidden');
}

function currentStoryKm() {
  const i = world.legIndex;
  let p = clamp(player.s / world.road.length, 0, 1);
  if (game.state === 'stop' || game.state === 'transition') p = 1;
  return LEG_STORY_START[i] + p * LEGS[i].storyKm;
}

function updateHud(dt) {
  if (hudTimers.center > 0) { hudTimers.center -= dt; if (hudTimers.center <= 0) hud.center.classList.remove('show'); }
  if (hudTimers.subtitle > 0) { hudTimers.subtitle -= dt; if (hudTimers.subtitle <= 0) hud.subtitle.classList.remove('show'); }

  const fade = Math.max(game.fade.v, world.road ? crashFadeAmount() : 0);
  const fs = fade.toFixed(3);
  if (hudCache.fade !== fs) { hudCache.fade = fs; hud.fade.style.opacity = fs; }

  if (!world.road) return;
  setText(hud.speed, 'spd', String(Math.round(Math.abs(player.v) * 3.6)));

  const km = currentStoryKm();
  setText(hud.jKm, 'km', `${formatKm(km)} km`);
  const w = `${((km / TOTAL_STORY_KM) * 100).toFixed(2)}%`;
  if (hudCache.jw !== w) { hudCache.jw = w; hud.jFill.style.width = w; }
  for (let i = 0; i < hud.ticks.length; i++) setClass(hud.ticks[i], `tick${i}`, 'done', km >= LEG_STORY_START[i] + LEGS[i].storyKm - 0.5);
  const atStop = game.state === 'stop' || game.state === 'transition';
  setText(hud.jNext, 'next', atStop ? `At ${world.leg.stop}` : `Next stop: ${world.leg.stop}`);

  // gap to the lead rider
  setClass(hud.gap, 'gap', 'hidden', atStop);
  if (!atStop) {
    let text, far = false;
    if (lead.phase === 'parked') {
      text = `Sadhguru is waiting \u00b7 ${Math.round(leadDistanceToPlayer())} m`;
    } else {
      const gap = Math.round(lead.s - player.s);
      if (gap >= 0) {
        far = gap > TUNING.lead.gapFar;
        text = gap > TUNING.lead.gapGiveUp ? `Sadhguru out of sight \u00b7 ${gap} m ahead` : `Sadhguru ${gap} m ahead`;
      } else {
        text = `Sadhguru ${-gap} m behind you`;
      }
    }
    setText(hud.gap, 'gapText', text);
    setClass(hud.gap, 'gap', 'far', far);
  }

  // 60-second countdown, only while he waits
  const waiting = game.state === 'waiting';
  setClass(hud.countdown, 'cd', 'hidden', !waiting);
  if (waiting) {
    const secs = Math.max(0, Math.ceil(game.countdown));
    setText(hud.cdTime, 'cdt', String(secs));
    setClass(hud.cdTime, 'cdt', 'urgent', secs <= 15);
  }
}

export { buildJourneyTicks, hideCenter, hideSubtitle, setHudVisible, setPrompt, showCenter, showSubtitle, updateHud };
