import { $ } from './util.js';
import { factStats, onFactCollected } from './journal.js';

// ===== SECTION: FACT CARD + HUD COUNTER =====
// A non-blocking card that slides in on the left (clear of the road centre): soil icon, a small kind label, the
// title, the text and "Fact 7 / 41 collected". It stays TUNE.baseSeconds (longer for long text), and cards queue
// behind the current one. It lives inside #hud, so it hides with the HUD (#hud.off) and for photos (#hud.snap).
// Its timer runs on updateFactUi(dt); main.js passes dt = 0 while paused, so it pauses with the game.
// The HUD counter (#factCount in the journey bar's info row: leaf icon + "7/41") follows onFactCollected.
// Public: initFactUi() (from init), showFactCard(fact, opts), clearFactCards(), updateFactUi(dt), SOIL_ICON_SVG.
const TUNE = {
  baseSeconds: 8,          // minimum time on screen
  perCharSeconds: 0.04,    // extra time per character beyond longFrom
  longFrom: 110,
  maxSeconds: 12,
  outSeconds: 0.55,        // slide-out time before the next card (matches the CSS transition)
  maxQueue: 6,
};
const KIND_LABEL = { journey: 'The 2022 journey', region: 'On the real route', soil: 'Soil', movement: 'Save Soil' };
// Leaf over three soil layers. Trusted, code-authored markup (also used by later UI, e.g. the Journal tab).
const SOIL_ICON_SVG = '<svg class="soil-icon" viewBox="0 0 32 32" aria-hidden="true">'
  + '<rect x="3" y="20" width="26" height="3.4" rx="1.7" fill="#a0703f"/>'
  + '<rect x="4" y="24.2" width="24" height="3.2" rx="1.6" fill="#7a4e2c"/>'
  + '<rect x="6" y="28.2" width="20" height="2.8" rx="1.4" fill="#55351f"/>'
  + '<path d="M16 19.5C9.2 18 6.8 11.2 11.4 4.6c5.4 2.2 8.3 8 4.6 14.9z" fill="#8fd16a"/>'
  + '<path d="M16.4 19.2c1.6-4.4 5-7.2 10-7.4-.6 4.8-4.4 7.6-10 7.4z" fill="#6fbf55"/>'
  + '<path d="M16 19.6c-.6-4.2-2-8.4-4.4-12.4" stroke="#3f7a2f" stroke-width="1" fill="none" stroke-linecap="round"/>'
  + '</svg>';

const fc = { root: null, kind: null, title: null, text: null, count: null, counter: null, counterVal: null,
  queue: [], current: null, t: 0, outT: 0, ready: false };

function initFactUi() {
  if (fc.ready) return;
  fc.ready = true;
  const hud = $('hud');
  const card = document.createElement('div');
  card.id = 'factCard';
  card.setAttribute('role', 'status');
  card.setAttribute('aria-live', 'polite');
  card.innerHTML = `<div class="fc-icon">${SOIL_ICON_SVG}</div><div class="fc-body"><div class="fc-kind"></div>`
    + '<div class="fc-title"></div><div class="fc-text"></div><div class="fc-count"></div></div>';
  hud.appendChild(card);
  fc.root = card;
  fc.kind = card.querySelector('.fc-kind');
  fc.title = card.querySelector('.fc-title');
  fc.text = card.querySelector('.fc-text');
  fc.count = card.querySelector('.fc-count');
  fc.counter = $('factCount');
  fc.counterVal = $('factCountVal');
  if (fc.counter) {
    const icon = fc.counter.querySelector('.fcnt-icon');
    if (icon) icon.innerHTML = SOIL_ICON_SVG;
  }
  refreshCounter(false);
  onFactCollected(() => refreshCounter(true));
}

function refreshCounter(bump) {
  if (!fc.counterVal) return;
  const st = factStats();
  fc.counterVal.textContent = `${st.collected}/${st.total}`;
  fc.counter.title = `Save Soil facts collected: ${st.collected} of ${st.total}`;
  if (bump) {
    fc.counter.classList.remove('bump');
    void fc.counter.offsetWidth;                  // restart the CSS animation
    fc.counter.classList.add('bump');
  }
}

// Queue a fact card. opts.note: an extra line before the count (e.g. 'Already in your journal').
// The same fact is not queued twice. Safe to call before initFactUi (ignored).
function showFactCard(fact, opts) {
  if (!fc.ready || !fact) return;
  if (fc.current && fc.current.fact.id === fact.id) return;
  for (const q of fc.queue) if (q.fact.id === fact.id) return;
  if (fc.queue.length >= TUNE.maxQueue) fc.queue.shift();
  fc.queue.push({ fact, note: (opts && opts.note) || '' });
  if (!fc.current && fc.outT <= 0) next();
}

function next() {
  const item = fc.queue.shift();
  fc.current = item || null;
  if (!item) return;
  const f = item.fact, st = factStats();
  fc.kind.textContent = KIND_LABEL[f.kind] || 'Save Soil';
  fc.title.textContent = f.title;
  fc.text.textContent = f.text;
  const count = `Fact ${st.collected} / ${st.total} collected`;
  fc.count.textContent = item.note ? `${item.note} \u00b7 ${count}` : count;
  const len = f.text.length + f.title.length;
  fc.t = Math.min(TUNE.maxSeconds, TUNE.baseSeconds + Math.max(0, len - TUNE.longFrom) * TUNE.perCharSeconds);
  fc.root.classList.remove('show');
  void fc.root.offsetWidth;
  fc.root.classList.add('show');
}

function clearFactCards() {
  fc.queue.length = 0;
  fc.current = null;
  fc.outT = 0;
  if (fc.root) fc.root.classList.remove('show');
}

function updateFactUi(dt) {
  if (!fc.ready || dt <= 0) return;
  if (fc.current) {
    fc.t -= dt;
    if (fc.t <= 0) { fc.current = null; fc.root.classList.remove('show'); fc.outT = TUNE.outSeconds; }
  } else if (fc.outT > 0) {
    fc.outT -= dt;
    if (fc.outT <= 0 && fc.queue.length) next();
  } else if (fc.queue.length) next();
}

export { SOIL_ICON_SVG, clearFactCards, initFactUi, showFactCard, updateFactUi };
