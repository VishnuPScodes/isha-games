// ===== SECTION: AUDIO =====
// M4: Web Audio engine tone (player.v, input.throttle), wind (speed), ambience per landscapeAt(player.s).
// Every hook below is already called from the game at the right moment.
const audio = {
  ctx: null,
  init() { /* create / resume the AudioContext (called from a user gesture) */ },
  setLeg(leg) { /* pick ambience for the leg */ },
  update(dt) { /* per-frame: engine pitch, wind gain, ambience crossfade */ },
  onCrash() { /* crash sound */ },
  pause() { /* suspend */ },
  resume() { /* resume */ },
  stopAll() { /* silence everything (title screen) */ },
};

export { audio };
