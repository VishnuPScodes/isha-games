import { FACTS } from './facts.js';

// ===== SECTION: JOURNAL (facts collected) =====
// Which Save Soil facts the player has collected, saved in localStorage 'mj_facts' as a JSON array of fact ids in
// the order they were collected. Collected facts are knowledge, not progress: Continue keeps them, and so do
// "Start over" and the ending's Play again / Start over (they clear only 'mj_progress'). Nothing in the game clears
// them; clearCollectedFacts() exists for testing or a future "forget facts" setting.
// No DOM and no three.js here, and nothing runs at load time: storage is read on the first call.
//
// API (for the fact card, the HUD counter, and later the Journal tab, stop cards, sea cards and ending):
//   getAllFacts()          approved facts, in facts.js order (the same array every call; do not mutate)
//   getFact(id)            one approved fact by id, or null
//   getCollected()         collected ids (approved facts only), oldest first (a new array)
//   isCollected(id)        true if collected
//   collectFact(id)        marks it collected and saves; returns true if it was new (listeners fire only then)
//   onFactCollected(cb)    cb(fact, stats) after each new collection; returns an unsubscribe function
//   factStats()            { collected, total, byLeg: [{ collected, total } x 5], anywhere: { collected, total } }
//   clearCollectedFacts()  forget every collected fact (not wired to any UI)
const FACTS_KEY = 'mj_facts';
const LEG_COUNT = 5;
const J = { loaded: false, ids: [], set: new Set(), listeners: [], approved: null, byId: null };

function approvedFacts() {
  if (!J.approved) {
    J.approved = FACTS.filter((f) => f.approved);
    J.byId = new Map(J.approved.map((f) => [f.id, f]));
  }
  return J.approved;
}
function load() {
  if (J.loaded) return;
  J.loaded = true;
  approvedFacts();
  try {
    const arr = JSON.parse(localStorage.getItem(FACTS_KEY) || '[]');
    if (Array.isArray(arr)) for (const id of arr) if (typeof id === 'string' && !J.set.has(id)) { J.set.add(id); J.ids.push(id); }
  } catch (e) { /* storage unavailable or corrupt: start empty */ }
}
function save() {
  // unknown ids (e.g. a fact the owner later un-approved) are kept, so re-approving it restores it
  try { localStorage.setItem(FACTS_KEY, JSON.stringify(J.ids)); } catch (e) { /* storage unavailable */ }
}

function getAllFacts() { return approvedFacts(); }
function getFact(id) { approvedFacts(); return J.byId.get(id) || null; }
function getCollected() { load(); return J.ids.filter((id) => J.byId.has(id)); }
function isCollected(id) { load(); return J.set.has(id); }

function collectFact(id) {
  load();
  const fact = J.byId.get(id);
  if (!fact || J.set.has(id)) return false;
  J.set.add(id); J.ids.push(id);
  save();
  const stats = factStats();
  for (const cb of J.listeners.slice()) { try { cb(fact, stats); } catch (e) { console.warn(e); } }
  return true;
}

function onFactCollected(cb) {
  J.listeners.push(cb);
  return () => { const i = J.listeners.indexOf(cb); if (i >= 0) J.listeners.splice(i, 1); };
}

function factStats() {
  load();
  const byLeg = [];
  for (let i = 0; i < LEG_COUNT; i++) byLeg.push({ collected: 0, total: 0 });
  const anywhere = { collected: 0, total: 0 };
  let collected = 0;
  for (const f of J.approved) {
    const b = f.leg === null || !byLeg[f.leg] ? anywhere : byLeg[f.leg];
    b.total++;
    if (J.set.has(f.id)) { b.collected++; collected++; }
  }
  return { collected, total: J.approved.length, byLeg, anywhere };
}

function clearCollectedFacts() {
  load();
  J.ids.length = 0; J.set.clear();
  try { localStorage.removeItem(FACTS_KEY); } catch (e) { /* storage unavailable */ }
}

export { FACTS_KEY, clearCollectedFacts, collectFact, factStats, getAllFacts, getCollected, getFact, isCollected, onFactCollected };
