import { LEGS, LEG_STORY_START, TOTAL_STORY_KM } from './config.js';
import { formatKm } from './util.js';
import { audio } from './audio.js';
import { clearPhotos, downloadPhotoPNG, getPhotos, photoFileName } from './photo.js';

// ===== SECTION: ALBUM + CREDITS =====
// The ending after the Isha Yoga Center: a full-screen album of every photo taken this journey (caption =
// stop name and story km, each downloadable as PNG, click to enlarge), then the credits roll, ending
// with Play again / Start over. showEnding({ playAgain, startOver }) is called by GAME FLOW (showComplete);
// both handlers run after the overlay has closed. All DOM is built here on first use.

const el = { root: null, album: null, grid: null, empty: null, credits: null, roll: null, end: null, light: null, lightImg: null, lightCap: null };
let handlers = null, lightIndex = -1, phase = 'off', creditsTimer = 0;

function make(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function ensureDom() {
  if (el.root) return;
  el.root = make('div', 'ending hidden');
  el.root.id = 'ending';
  // album
  el.album = make('div', 'album');
  const head = make('div', 'album-head');
  head.append(make('div', 'eyebrow', 'The journey in photos'), make('h2', '', 'Your album'));
  el.grid = make('div', 'album-grid');
  el.empty = make('p', 'album-empty', 'No photos this time. Next journey, press P on the road or at a stop to keep a moment.');
  const foot = make('div', 'buttons');
  const cont = make('button', 'btn primary', 'Continue');
  cont.addEventListener('click', (e) => { e.currentTarget.blur(); showCredits(); });
  foot.append(cont);
  el.album.append(head, el.grid, el.empty, foot);
  // lightbox
  el.light = make('div', 'album-light hidden');
  el.lightImg = make('img');
  el.lightImg.alt = '';
  el.lightCap = make('div', 'al-cap');
  const lb = make('div', 'buttons');
  const prev = make('button', 'btn', '\u2190'), next = make('button', 'btn', '\u2192');
  const dl = make('button', 'btn primary', 'Download PNG'), close = make('button', 'btn', 'Close');
  prev.addEventListener('click', () => stepLight(-1));
  next.addEventListener('click', () => stepLight(1));
  dl.addEventListener('click', () => { const p = getPhotos()[lightIndex]; if (p) downloadPhotoPNG(p, photoFileName(p, lightIndex)); });
  close.addEventListener('click', closeLight);
  lb.append(prev, dl, close, next);
  el.light.append(el.lightImg, el.lightCap, lb);
  el.light.addEventListener('click', (e) => { if (e.target === el.light) closeLight(); });
  // credits
  el.credits = make('div', 'credits hidden');
  el.roll = make('div', 'credits-roll');
  el.end = make('div', 'credits-end hidden');
  const again = make('button', 'btn primary', 'Play again'), over = make('button', 'btn', 'Start over');
  again.addEventListener('click', () => finish('playAgain'));
  over.addEventListener('click', () => finish('startOver'));
  const eb = make('div', 'buttons');
  eb.append(again, over);
  el.end.append(make('h1', 'cr-title', 'The Motorcycle Journey'), make('div', 'cr-sub', 'Inspired by the 2022 Journey to Save Soil'),
    make('div', 'cr-thanks', 'Thank you for riding with Sadhguru'), eb);
  el.credits.append(el.roll, el.end);
  el.root.append(el.album, el.light, el.credits);
  document.body.append(el.root);
  window.addEventListener('keydown', onKey);
}

function onKey(e) {
  if (phase === 'off') return;
  if (phase === 'album' && lightIndex >= 0) {
    if (e.code === 'Escape') closeLight();
    else if (e.code === 'ArrowLeft') stepLight(-1);
    else if (e.code === 'ArrowRight') stepLight(1);
  } else if (phase === 'credits' && (e.code === 'KeyE' || e.code === 'Space' || e.code === 'Enter' || e.code === 'Escape')) {
    e.preventDefault();
    endCredits();
  }
}

function fillAlbum() {
  const photos = getPhotos();
  el.grid.textContent = '';
  photos.forEach((p, i) => {
    const card = make('figure', 'album-card');
    const img = make('img');
    img.src = p.dataURL; img.alt = p.caption; img.loading = 'lazy';
    img.addEventListener('click', () => openLight(i));
    const cap = make('figcaption');
    cap.append(make('span', 'ac-name', p.caption), make('span', 'ac-km', `${formatKm(p.storyKm)} km`));
    const dl = make('button', 'ac-dl', 'PNG \u2193');
    dl.title = 'Download as PNG';
    dl.addEventListener('click', () => downloadPhotoPNG(p, photoFileName(p, i)));
    card.append(img, cap, dl);
    card.style.animationDelay = `${Math.min(i, 16) * 0.06}s`;
    el.grid.append(card);
  });
  el.empty.classList.toggle('hidden', photos.length > 0);
}

function openLight(i) {
  const p = getPhotos()[i];
  if (!p) return;
  lightIndex = i;
  el.lightImg.src = p.dataURL;
  el.lightCap.textContent = `${p.caption} \u00b7 ${formatKm(p.storyKm)} km from London`;
  el.light.classList.remove('hidden');
  audio.cue?.('pageTurn');
}
function stepLight(d) {
  const n = getPhotos().length;
  if (n) openLight((lightIndex + d + n) % n);
}
function closeLight() { lightIndex = -1; el.light.classList.add('hidden'); }

function buildRoll() {
  el.roll.textContent = '';
  const add = (tag, cls, text) => el.roll.append(make(tag, cls, text));
  add('div', 'cr-gap');
  add('h1', 'cr-title', 'The Motorcycle Journey');
  add('div', 'cr-sub', 'Inspired by the 2022 Journey to Save Soil');
  add('div', 'cr-gap');
  add('div', 'eyebrow', 'The route');
  add('div', 'cr-line', 'Parliament Square, London');
  for (let i = 0; i < LEGS.length; i++) {
    const leg = LEGS[i];
    if (leg.seaCard) add('div', 'cr-sea', leg.seaCard);
    add('div', 'cr-line', `${leg.stop}  \u00b7  ${formatKm(LEG_STORY_START[i] + leg.storyKm)} km`);
  }
  add('div', 'cr-total', `${formatKm(TOTAL_STORY_KM)} km, riding behind Sadhguru all the way`);
  const n = getPhotos().length;
  if (n) add('div', 'cr-line dim', `${n} photo${n === 1 ? '' : 's'} kept along the way`);
  add('div', 'cr-gap');
  add('div', 'cr-thanks', 'Thank you for riding with Sadhguru');
  add('div', 'cr-gap');
}

function showEnding(h) {
  ensureDom();
  handlers = h || {};
  phase = 'album';
  fillAlbum();
  closeLight();
  el.album.classList.remove('hidden');
  el.credits.classList.add('hidden');
  el.root.classList.remove('hidden');
  el.album.scrollTop = 0;
  audio.cue?.('creditsPad', true);
}

function showCredits() {
  phase = 'credits';
  closeLight();
  buildRoll();
  el.album.classList.add('hidden');
  el.end.classList.add('hidden');
  el.credits.classList.remove('hidden');
  el.roll.classList.remove('rolling', 'done');
  void el.roll.offsetWidth;
  el.roll.classList.add('rolling');
  audio.cue?.('pageTurn');
  clearTimeout(creditsTimer);
  creditsTimer = setTimeout(endCredits, 21000);
}
function endCredits() {
  if (phase !== 'credits') return;
  phase = 'end';
  clearTimeout(creditsTimer);
  el.roll.classList.remove('rolling');
  el.roll.classList.add('done');
  el.end.classList.remove('hidden');
}

function hideEnding() {
  phase = 'off';
  clearTimeout(creditsTimer);
  closeLight();
  if (el.root) el.root.classList.add('hidden');
  audio.cue?.('creditsPad', false);
}

function finish(which) {
  const h = handlers || {};
  hideEnding();
  clearPhotos();
  if (which === 'playAgain' && h.playAgain) h.playAgain();
  else if (which === 'startOver' && h.startOver) h.startOver();
}

export { hideEnding, showEnding };
