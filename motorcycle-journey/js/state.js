// ===== SHARED STATE =====
// Shared mutable game state (moved from GAME FLOW). Modules import these objects and mutate their fields;
// never reassign an imported binding (ES module imports are read-only).
// M5: bridges (river / ravine crossings, terrain.js + roadside.js), footprints ({ x, z, r } kept clear of scenery,
// landmarks.js), roadside (per-leg barrier map for guardrails / walls / hedges, roadside.js), landmarks (per-leg group).
const world = {
  leg: null, legIndex: 0, road: null, chunks: new Map(), materials: null, stopProps: null, lake: null, water: null,
  bridges: [], footprints: [], roadside: null, landmarks: null, bridgeGroup: null,
};
// Graphics level (menu.js sets it). low: no post-processing, thinner props and traffic, simpler road material.
const gfx = { low: false };
const game = {
  state: 'boot', paused: false, countdown: 0, seaT: 0, missedT: 0, missedFading: false, modelsReady: false,
  fade: { v: 1, target: 1, rate: 1, cb: null },
};
const PLAYABLE_STATES = new Set(['riding', 'waiting', 'stop', 'missed']);

export { PLAYABLE_STATES, game, gfx, world };
