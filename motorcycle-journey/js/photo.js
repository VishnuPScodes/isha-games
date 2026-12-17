import { PLAYABLE_STATES, game, world } from './state.js';
import { showSubtitle } from './hud.js';

// ===== SECTION: PHOTO =====
// M3: P hides the HUD, renders one frame, captures canvas.toDataURL('image/png') right after render,
// keeps photos in memory for the final album (each downloadable as PNG).
const photos = [];
function takePhoto() {
  if (!world.road || game.paused) return;
  if (!PLAYABLE_STATES.has(game.state)) return;
  showSubtitle('', 'Photos arrive in a later build.', 2);
}

export { takePhoto };
