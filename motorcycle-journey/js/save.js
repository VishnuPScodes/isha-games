import { LEGS, SAVE_KEY } from './config.js';

// ===== SECTION: SAVE =====
// localStorage `mj_progress` = index of the last completed stop (0..4). Missing / invalid = no save.
function loadProgress() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (raw === null) return -1;
    const n = parseInt(raw, 10);
    return Number.isInteger(n) && n >= 0 && n < LEGS.length ? n : -1;
  } catch (e) {
    return -1;
  }
}
function saveProgress(stopIndex) {
  try { localStorage.setItem(SAVE_KEY, String(Math.max(loadProgress(), stopIndex))); } catch (e) { /* storage unavailable */ }
}
function clearProgress() {
  try { localStorage.removeItem(SAVE_KEY); } catch (e) { /* storage unavailable */ }
}

export { clearProgress, loadProgress, saveProgress };
