import { TUNING } from './config.js';
import { $ } from './util.js';
import { atmo, renderer, scene } from './scene.js';
import { gfx } from './state.js';
import { audio } from './audio.js';
import { downloadPhotoPNG, getPhotos, photoFileName } from './photo.js';
import { setFactCardMode } from './factcard.js';

// ===== SECTION: MENUS =====
// Control guide (once before the first ride, and from pause), Settings (volume, graphics, fact cards; saved to
// localStorage) and the Photos gallery (from pause). The title, pause and complete screens and the
// game flow stay in main.js; these panels open above them as overlays (z-index 12).
// Everything is set up inside initMenus(), called from init() in main.js (load-order rule).
const SETTINGS_KEY = 'mj_settings';
const settings = { volume: 0.8, graphics: 'high', factCards: 'compact', guideSeen: false };
const menu = { open: null, guideCb: null, wired: false };
const GFX_HIGH = {};          // TUNING values captured before the first Low switch, restored by High

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    if (typeof s.volume === 'number' && s.volume >= 0 && s.volume <= 1) settings.volume = s.volume;
    if (s.graphics === 'low' || s.graphics === 'high') settings.graphics = s.graphics;
    if (s.factCards === 'compact' || s.factCards === 'off') settings.factCards = s.factCards;
    settings.guideSeen = !!s.guideSeen;
  } catch (e) { /* storage unavailable or corrupt: defaults */ }
}
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { /* storage unavailable */ }
}

// Low: shadows off, pixel ratio 1, shorter fog / view, fewer chunks ahead, thinner scenery (new chunks),
// M5: no post-processing (bloom, grade, vignette), fewer grass tufts, smaller traffic pool, no road normal map.
function applyGraphics(level) {
  const low = level === 'low';
  gfx.low = low;                // M5: no post-processing, thinner props and traffic, no road normal map
  const R = TUNING.road, S = TUNING.scenery;
  if (!('chunksAhead' in GFX_HIGH)) { GFX_HIGH.chunksAhead = R.chunksAhead; GFX_HIGH.maxDist = S.maxDist; GFX_HIGH.nearLod = S.nearLod; GFX_HIGH.nearFactor = S.nearFactor; }
  R.chunksAhead = low ? Math.min(2, GFX_HIGH.chunksAhead) : GFX_HIGH.chunksAhead;
  S.maxDist = low ? Math.round(GFX_HIGH.maxDist * 0.6) : GFX_HIGH.maxDist;
  S.nearLod = low ? Math.round(GFX_HIGH.nearLod * 0.55) : GFX_HIGH.nearLod;
  S.nearFactor = low ? GFX_HIGH.nearFactor * 0.6 : GFX_HIGH.nearFactor;
  atmo.fogScale = low ? 0.78 : 1;
  renderer.setPixelRatio(low ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  if (renderer.shadowMap.enabled === low) {
    renderer.shadowMap.enabled = !low;
    // materials must recompile to drop (or regain) shadow sampling
    scene.traverse((o) => {
      const m = o.material;
      if (!m) return;
      if (Array.isArray(m)) for (const x of m) x.needsUpdate = true;
      else m.needsUpdate = true;
    });
  }
}

// ---------- overlays ----------
function openOverlay(id) {
  closeOverlay(true);
  menu.open = id;
  $(id).classList.remove('hidden');
  const first = $(id).querySelector('.btn.primary');
  if (first) first.focus({ preventScroll: true });
}
function closeOverlay(silent) {
  if (!menu.open) return;
  const id = menu.open;
  menu.open = null;
  $(id).classList.add('hidden');
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  if (id === 'guide' && menu.guideCb) {
    const cb = menu.guideCb;
    menu.guideCb = null;
    settings.guideSeen = true;
    saveSettings();
    if (!silent) cb();
  }
}

// Shows the control guide before the first ride, then calls start(). Later rides start at once.
function showGuideOnce(start) {
  if (settings.guideSeen) { start(); return; }
  menu.guideCb = start;
  openOverlay('guide');
}
function showGuide() { menu.guideCb = null; openOverlay('guide'); }

function openSettings() {
  const pct = Math.round(settings.volume * 100);
  $('setVolume').value = String(pct);
  $('setVolumeVal').textContent = String(pct);
  markGraphics();
  markFactCards();
  openOverlay('settings');
}
function markGraphics() {
  for (const b of $('setGraphics').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === settings.graphics);
}

function markFactCards() {
  for (const b of $('setFactCards').querySelectorAll('button')) b.classList.toggle('on', b.dataset.v === settings.factCards);
}

function openPhotos() {
  const list = getPhotos() || [];
  const grid = $('photoGrid');
  grid.textContent = '';
  list.forEach((p, i) => {
    if (!p || !p.dataURL) return;
    const caption = p.caption || `Photo ${i + 1}`;
    const fig = document.createElement('figure');
    const img = document.createElement('img');
    img.src = p.dataURL; img.alt = caption; img.loading = 'lazy';
    const cap = document.createElement('figcaption');
    const span = document.createElement('span');
    span.textContent = caption;
    const a = document.createElement('a');
    a.href = '#';
    a.textContent = 'Download PNG';
    a.addEventListener('click', (e) => { e.preventDefault(); downloadPhotoPNG(p, photoFileName(p, i)); });
    cap.append(span, a);
    fig.append(img, cap);
    grid.appendChild(fig);
  });
  $('photoEmpty').classList.toggle('hidden', grid.childElementCount > 0);
  openOverlay('photos');
}

// ---------- wiring ----------
function initMenus() {
  if (menu.wired) return;
  menu.wired = true;
  loadSettings();
  audio.setVolume(settings.volume);
  applyGraphics(settings.graphics);
  setFactCardMode(settings.factCards);

  const click = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', (e) => { e.currentTarget.blur(); fn(); }); };
  click('btnTitleControls', showGuide);
  click('btnTitleSettings', openSettings);
  click('btnPauseControls', showGuide);
  click('btnPauseSettings', openSettings);
  click('btnPausePhotos', openPhotos);
  click('btnGuideOk', () => closeOverlay());
  click('btnSettingsDone', () => closeOverlay());
  click('btnPhotosDone', () => closeOverlay());

  const vol = $('setVolume');
  vol.addEventListener('input', () => {
    settings.volume = Math.max(0, Math.min(1, Number(vol.value) / 100));
    $('setVolumeVal').textContent = vol.value;
    audio.setVolume(settings.volume);
  });
  vol.addEventListener('change', saveSettings);
  for (const b of $('setGraphics').querySelectorAll('button')) {
    b.addEventListener('click', () => {
      if (settings.graphics === b.dataset.v) return;
      settings.graphics = b.dataset.v;
      markGraphics();
      applyGraphics(settings.graphics);
      saveSettings();
    });
  }
  for (const b of $('setFactCards').querySelectorAll('button')) {
    b.addEventListener('click', () => {
      if (settings.factCards === b.dataset.v) return;
      settings.factCards = b.dataset.v;
      markFactCards();
      setFactCardMode(settings.factCards);
      saveSettings();
    });
  }
  // clicking the dim backdrop closes a panel (the guide counts as dismissed)
  for (const id of ['guide', 'settings', 'photos']) {
    $(id).addEventListener('click', (e) => { if (e.target === e.currentTarget) closeOverlay(); });
    // keys typed inside a panel (e.g. arrows on the volume slider) stay out of the game's key handling
    $(id).addEventListener('keydown', (e) => { if (e.code !== 'Escape' && e.code !== 'KeyE') e.stopPropagation(); });
  }

  // Esc closes the open panel instead of toggling pause; E dismisses the guide. Capture phase, so the
  // game's own window keydown handler (main.js) never sees these keys while a panel is open.
  window.addEventListener('keydown', (e) => {
    if (!menu.open) return;
    if (e.code === 'Escape' || (e.code === 'KeyE' && menu.open === 'guide')) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) closeOverlay();
    }
  }, true);

  // audio: start the AudioContext on the first gesture, and a soft click for every button
  const unlock = () => audio.init();
  window.addEventListener('pointerdown', unlock, { capture: true });
  window.addEventListener('keydown', unlock, { capture: true });
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (t && t.closest && t.closest('.btn, .link, .seg button')) audio.cue('uiClick');
  });
}

export { initMenus, showGuideOnce };
