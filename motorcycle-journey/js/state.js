// ===== SHARED STATE =====
// Shared mutable game state (moved from GAME FLOW). Modules import these objects and mutate their fields;
// never reassign an imported binding (ES module imports are read-only).
const world = { leg: null, legIndex: 0, road: null, chunks: new Map(), materials: null, stopProps: null, lake: null, water: null };
const game = {
  state: 'boot', paused: false, countdown: 0, seaT: 0, missedT: 0, missedFading: false, modelsReady: false,
  fade: { v: 1, target: 1, rate: 1, cb: null },
};
const PLAYABLE_STATES = new Set(['riding', 'waiting', 'stop', 'missed']);

export { PLAYABLE_STATES, game, world };
