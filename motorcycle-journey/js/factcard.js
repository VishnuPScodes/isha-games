import { $ } from './util.js';
import { game } from './state.js';
import { player } from './bike.js';
import { factStats, onFactCollected } from './journal.js';

// ===== SECTION: FACT CARD + HUD COUNTER =====
// A compact, non-blocking card at the bottom-left (clear of the road, the speedometer, the subtitles and the skip
// button): a small leaf icon, the title, the text and a tiny "Fact 7/41" line. It slides and fades in, stays
// TUNE.baseSeconds (TUNE.longSeconds for long text), and fades early on a crash or when a stop moment starts.
// No pile-up: a new fact replaces the card on screen, and nothing is queued. It lives inside #hud, so it hides with
// the HUD (#hud.off) and for photos (#hud.snap). Its timer runs on updateFactUi(dt); main.js passes dt = 0 while
// paused, so it pauses with the game. Settings (menu.js) can turn cards off (setFactCardMode('off')): facts are still
// collected, with the chime and the counter pulse, but no card shows.
// The HUD counter (#factCount in the journey bar's info row: leaf icon + "7/41") follows onFactCollected.
// Public: initFactUi() (from init), showFactCard(fact, opts), clearFactCards(), updateFactUi(dt), setFactCardMode,
// SOIL_ICON_SVG.
const TUNE = {
  baseSeconds: 5,          // time on screen
  longSeconds: 6.5,        // ... when the title + text is longer than longFrom characters
  longFrom: 120,
};
const LIVE_STATES = new Set(['riding', 'waiting', 'missed']);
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

const fc = { root: null, title: null, text: null, count: null, counter: null, counterVal: null,
  current: null, t: 0, ready: false, mode: 'compact' };

function initFactUi() {
  if (fc.ready) return;
  fc.ready = true;
  const hud = $('hud');
  const card = document.createElement('div');
  card.id = 'factCard';
  card.setAttribute('role', 'status');
  card.setAttribute('aria-live', 'polite');
  card.innerHTML = `<div class="fc-icon">${SOIL_ICON_SVG}</div><div class="fc-body">`
    + '<div class="fc-title"></div><div class="fc-text"></div><div class="fc-count"></div></div>';
  hud.appendChild(card);
  fc.root = card;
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

// Show a fact card, replacing any card on screen (no queue). opts.note: a short extra line (e.g. 'Already in your
// journal'). Ignored when cards are off, outside riding, while crashed, or before initFactUi.
function showFactCard(fact, opts) {
  if (!fc.ready || !fact || fc.mode === 'off') return;
  if (!LIVE_STATES.has(game.state) || player.crashed) return;
  const st = factStats();
  fc.title.textContent = fact.title;
  fc.text.textContent = fact.text;
  const count = `Fact ${st.collected}/${st.total}`;
  const note = opts && opts.note;
  fc.count.textContent = note ? `${count} \u00b7 ${note}` : count;
  fc.root.title = KIND_LABEL[fact.kind] || 'Save Soil';
  fc.t = (fact.text.length + fact.title.length > TUNE.longFrom) ? TUNE.longSeconds : TUNE.baseSeconds;
  const replacing = !!fc.current;
  fc.current = fact;
  if (replacing) {                                // already on screen: a short cross-fade of the contents
    fc.root.classList.remove('swap');
    void fc.root.offsetWidth;                     // restart the CSS animation
    fc.root.classList.add('swap');
  }
  fc.root.classList.add('show');
}

function hideCard() {
  fc.current = null;
  if (fc.root) fc.root.classList.remove('show');
}

function clearFactCards() { hideCard(); }

// 'compact' (default) or 'off' (menu.js Settings).
function setFactCardMode(mode) {
  fc.mode = mode === 'off' ? 'off' : 'compact';
  if (fc.mode === 'off') hideCard();
}

function updateFactUi(dt) {
  if (!fc.ready || !fc.current) return;
  if (player.crashed || !LIVE_STATES.has(game.state)) { hideCard(); return; }   // a spill or a stop moment
  if (dt <= 0) return;
  fc.t -= dt;
  if (fc.t <= 0) hideCard();
}

export { SOIL_ICON_SVG, clearFactCards, initFactUi, setFactCardMode, showFactCard, updateFactUi };
