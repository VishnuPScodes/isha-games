# Build progress

Model: Opus only. No browser testing by Claude; the user playtests and sends batched notes.
To resume in a new session: say "continue the motorcycle journey". Read PRD.md and this file, then do the next unchecked milestone.

## Milestones
- [x] M1 Core ride: scene, road + terrain chunks from per-leg settings, bike handling and lean, chase camera, input, lead rider pacing, 60-second rule, crash/restart, leg flow across all 5 legs with placeholder stops, HUD (speed, journey bar, gap, countdown), save/continue, model loader with fallbacks
- [ ] M2 World: 4 landscape kits with 300 m blending, scenery instancing, sky + time of day per leg, distant mountains, fog
- [ ] M3 Moments: the 5 stop scenes and moments, dialogue object, sea-crossing cards, photo (P) + album + PNG download, ending credits
- [ ] M4 Sound and finish: Web Audio engine/wind/ambience, title/pause menus, control guide, final polish pass

## Log

### 2026-12-17 — M1 Core ride
- Built `index.html` (~2,330 lines, single file, three@0.160.0 via importmap from jsDelivr). Sections: CONFIG, UTIL/RNG/NOISE, SCENE, MODELS, ROAD, TERRAIN+CHUNKS, SCENERY, BIKE, LEAD RIDER, CAMERA, HUD, STOPS, PHOTO, AUDIO, SAVE, GAME FLOW, MAIN LOOP. SCENE (renderer, lights, `applyTimeOfDay`) was added to the planned list.
- Road: built by integrating a seeded curvature function (exact arc length, radius >= `minRadius`, never below 60 m). Heading stays within ±64° of +Z, so the road is monotonic in z and `road.sAtZ(z)` works. API: `road.sample(s, out)` (x, y, z, theta, tx/tz forward, rx/rz right, kappa, grade), `road.project(x, z, sGuess, out)` (nearest s, plus out.lat with positive = right), `road.kappaAt(s)`. There are 500 m of straight road before s = 0 and 700 m after the stop. The stop is at s = rideKm × 1000, and the road is straight around it.
- Terrain: a global 5 m lattice. Chunk k owns road s in [500k, 500k+500) and the lattice rows in that stretch's z band, out to a 480 m corridor either side. Chunks are built time-sliced (generator, 4 ms per frame) and disposed outside current −1 to +3. The height function is `evalTerrain` / `terrainHeight(x, z, sHint)`: shared base field + hills + ridged mountains + dunes, flat within 10 m of the road and blended over 16 m.
- M2 hooks: `landscapeAt(s)` returns { a, b, t } (two LANDSCAPES entries and a blend factor over 300 m). `blendLand()` mixes the numbers. `buildChunkScenery(chunk)` (SCENERY section) is called once per built chunk. Add meshes to `chunk.group`, use `chunk.rng()`, push cleanup to `chunk.disposers`, and set `userData.sharedGeometry = true` on clones of template geometry. LANDSCAPES carries a `kit` field (temperate / alpine / desert / forest) for the 4 M2 kits. Sky is still a flat background colour = fog colour (TIME_OF_DAY). The night leg has a player headlight (SpotLight).
- M3 hooks: STOPS has `STOP_PROPS` (placeholder props), `startStopMoment` / `updateStopMoment` / `endStopMoment` (subtitles for 8 s, then "Press E"), and `stopMoment.ready` gates E. GAME FLOW calls `enterStop()` (saves progress) and `rideOn()`. The sea card is already shown for 5 s. `takePhoto()` (PHOTO) is a stub bound to P. The lead parks at lat ±6.2 on the kerb side, leaning on the side stand. The rider stays seated.
- M4 hooks: the `audio` object (AUDIO) has init / setLeg / update / onCrash / pause / resume / stopAll, already called from the game. The title, pause and complete screens exist as basic HTML overlays.
- Known gaps: there is no scenery yet besides the stop props. The terrain mesh is linear between 5 m vertices, so a bike far off-road can sit a few cm off the mesh. A GLB rider is placed by `MODEL_CONFIG.rider.mount` and has no seated pose or animation. A GLB bike needs `MODEL_CONFIG.bike.seat` tuned. The far corridor edges (480 m) rely on fog = background colour to hide them. Untested in a browser (syntax-checked only).

