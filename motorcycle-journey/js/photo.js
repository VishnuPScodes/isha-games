import { LEGS, LEG_STORY_START } from './config.js';
import { clamp, formatKm } from './util.js';
import { PLAYABLE_STATES, game, world } from './state.js';
import { renderer } from './scene.js';
import { renderFrame } from './post.js';
import { player } from './bike.js';
import { audio } from './audio.js';

// ===== SECTION: PHOTO =====
// P (riding or at a stop): hide the HUD, render one frame and copy the canvas straight after render
// (no preserveDrawingBuffer needed), flash a white shutter and show a thumbnail toast.
// Photos live in memory only: { dataURL (JPEG, ≤1600 px wide), caption, storyKm, legIndex, width, height }.
// getPhotos() feeds the final album (album.js) and the pause-menu gallery (menu.js).
// downloadPhotoPNG(photo, name) saves one photo as a PNG file.
const MAX_PHOTOS = 40;
const MAX_WIDTH = 1600;
const photos = [];
const ui = { flash: null, toast: null, img: null, cap: null, hud: null, timer: 0, snapTimer: 0, lastT: 0 };

function ensureUi() {
  if (ui.flash) return;
  ui.flash = document.createElement('div');
  ui.flash.id = 'shutterFlash';
  ui.toast = document.createElement('div');
  ui.toast.id = 'photoToast';
  ui.img = document.createElement('img');
  ui.img.alt = '';
  ui.cap = document.createElement('div');
  ui.cap.className = 'pt-cap';
  ui.toast.append(ui.img, ui.cap);
  document.body.append(ui.flash, ui.toast);
  ui.hud = document.getElementById('hud');
}

function storyKmNow() {
  const i = world.legIndex, leg = LEGS[i];
  let p = world.road ? clamp(player.s / world.road.length, 0, 1) : 1;
  if (game.state === 'stop' || game.state === 'transition') p = 1;
  return Math.round(LEG_STORY_START[i] + p * leg.storyKm);
}
function captionNow() {
  const leg = LEGS[world.legIndex];
  return game.state === 'stop' || game.state === 'transition' ? leg.stop : `On the road to ${leg.stop}`;
}

function takePhoto() {
  if (!world.road || game.paused) return;
  if (!PLAYABLE_STATES.has(game.state)) return;
  const now = performance.now();
  if (now - ui.lastT < 450) return;               // one photo per press, no bursts
  ui.lastT = now;
  ensureUi();

  // the HUD is DOM (never in the canvas), but hide it for the shutter so the moment reads as a photo
  if (ui.hud) ui.hud.classList.add('snap');
  renderFrame();                                  // the final, post-processed image
  const src = renderer.domElement;
  const k = Math.min(1, MAX_WIDTH / src.width);
  const c = document.createElement('canvas');
  c.width = Math.round(src.width * k);
  c.height = Math.round(src.height * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  let dataURL;
  try { dataURL = c.toDataURL('image/jpeg', 0.92); } catch (e) { dataURL = null; }
  if (!dataURL || dataURL.length < 64) { if (ui.hud) ui.hud.classList.remove('snap'); return; }

  const photo = { dataURL, caption: captionNow(), storyKm: storyKmNow(), legIndex: world.legIndex, width: c.width, height: c.height, time: Date.now() };
  if (photos.length >= MAX_PHOTOS) {
    // drop the oldest roadside photo first, so every stop keeps its pictures
    let drop = photos.findIndex((p) => p.caption.startsWith('On the road'));
    if (drop < 0) drop = 0;
    photos.splice(drop, 1);
  }
  photos.push(photo);

  audio.cue?.('shutter');
  ui.flash.classList.remove('go');
  void ui.flash.offsetWidth;
  ui.flash.classList.add('go');
  ui.img.src = dataURL;
  ui.cap.textContent = `${photo.caption} \u00b7 ${formatKm(photo.storyKm)} km`;
  ui.toast.classList.add('show');
  clearTimeout(ui.timer);
  ui.timer = setTimeout(() => ui.toast.classList.remove('show'), 2800);
  clearTimeout(ui.snapTimer);
  ui.snapTimer = setTimeout(() => { if (ui.hud) ui.hud.classList.remove('snap'); }, 380);
}

function getPhotos() { return photos; }
function clearPhotos() { photos.length = 0; }

function photoFileName(photo, index) {
  const slug = photo.caption.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `motorcycle-journey-${String(index + 1).padStart(2, '0')}-${slug || 'photo'}.png`;
}
// Re-encode the stored photo as PNG and download it.
function downloadPhotoPNG(photo, name) {
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    c.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name || photoFileName(photo, photos.indexOf(photo));
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }, 'image/png');
  };
  img.src = photo.dataURL;
}

export { clearPhotos, downloadPhotoPNG, getPhotos, photoFileName, takePhoto };
