# Build progress

Model: Opus only. No browser testing by Claude; the user playtests and sends batched notes.
To resume in a new session: say "continue the motorcycle journey". Read PRD.md and this file, then do the next unchecked milestone.

## Milestones
- [x] M1 Core ride: scene, road + terrain chunks from per-leg settings, bike handling and lean, chase camera, input, lead rider pacing, 60-second rule, crash/restart, leg flow across all 5 legs with placeholder stops, HUD (speed, journey bar, gap, countdown), save/continue, model loader with fallbacks
- [x] M2 World: 4 landscape kits with 300 m blending, scenery instancing, sky + time of day per leg, distant mountains, fog
- [x] M3 Moments: the 5 stop scenes and moments, dialogue object, sea-crossing cards, photo (P) + album + PNG download, ending credits
- [x] M4 Sound and finish: Web Audio engine/wind/ambience, title/pause menus, control guide, final polish pass
- [x] M5 Realism and feel
- [x] M6 Handling feel

## Log

### 2026-12-17 — M1 Core ride
- Built `index.html` (~2,330 lines, single file, three@0.160.0 via importmap from jsDelivr). Sections: CONFIG, UTIL/RNG/NOISE, SCENE, MODELS, ROAD, TERRAIN+CHUNKS, SCENERY, BIKE, LEAD RIDER, CAMERA, HUD, STOPS, PHOTO, AUDIO, SAVE, GAME FLOW, MAIN LOOP. SCENE (renderer, lights, `applyTimeOfDay`) was added to the planned list.
- Road: built by integrating a seeded curvature function (exact arc length, radius >= `minRadius`, never below 60 m). Heading stays within ±64° of +Z, so the road is monotonic in z and `road.sAtZ(z)` works. API: `road.sample(s, out)` (x, y, z, theta, tx/tz forward, rx/rz right, kappa, grade), `road.project(x, z, sGuess, out)` (nearest s, plus out.lat with positive = right), `road.kappaAt(s)`. There are 500 m of straight road before s = 0 and 700 m after the stop. The stop is at s = rideKm × 1000, and the road is straight around it.
- Terrain: a global 5 m lattice. Chunk k owns road s in [500k, 500k+500) and the lattice rows in that stretch's z band, out to a 480 m corridor either side. Chunks are built time-sliced (generator, 4 ms per frame) and disposed outside current −1 to +3. The height function is `evalTerrain` / `terrainHeight(x, z, sHint)`: shared base field + hills + ridged mountains + dunes, flat within 10 m of the road and blended over 16 m.
- M2 hooks: `landscapeAt(s)` returns { a, b, t } (two LANDSCAPES entries and a blend factor over 300 m). `blendLand()` mixes the numbers. `buildChunkScenery(chunk)` (SCENERY section) is called once per built chunk. Add meshes to `chunk.group`, use `chunk.rng()`, push cleanup to `chunk.disposers`, and set `userData.sharedGeometry = true` on clones of template geometry. LANDSCAPES carries a `kit` field (temperate / alpine / desert / forest) for the 4 M2 kits. Sky is still a flat background colour = fog colour (TIME_OF_DAY). The night leg has a player headlight (SpotLight).
- M3 hooks: STOPS has `STOP_PROPS` (placeholder props), `startStopMoment` / `updateStopMoment` / `endStopMoment` (subtitles for 8 s, then "Press E"), and `stopMoment.ready` gates E. GAME FLOW calls `enterStop()` (saves progress) and `rideOn()`. The sea card is already shown for 5 s. `takePhoto()` (PHOTO) is a stub bound to P. The lead parks at lat ±6.2 on the kerb side, leaning on the side stand. The rider stays seated.
- M4 hooks: the `audio` object (AUDIO) has init / setLeg / update / onCrash / pause / resume / stopAll, already called from the game. The title, pause and complete screens exist as basic HTML overlays.
- Known gaps: there is no scenery yet besides the stop props. The terrain mesh is linear between 5 m vertices, so a bike far off-road can sit a few cm off the mesh. A GLB rider is placed by `MODEL_CONFIG.rider.mount` and has no seated pose or animation. A GLB bike needs `MODEL_CONFIG.bike.seat` tuned. The far corridor edges (480 m) rely on fog = background colour to hide them. Untested in a browser (syntax-checked only).

### 2026-12-17 — M2 World
- `index.html` is now ~3,590 lines. New sections: SKY (after SCENE). SCENERY is filled in. MODELS has new fallbacks.
- Kits: `KITS` (temperate / alpine / desert / forest) in CONFIG. Each kit sets a 3-tone ground palette, verge, rock, shrub and foliage colours, tree weights and density, clustering, tree line, rocks, shrubs, houses (type, density, terrace rows, wall colours), fairy chimneys, fence type and amount, poles, the far-ridge backdrop (height, colour, sharp, mesa, snow), and the atmosphere (fog and sky tint, fog range). `LANDSCAPES` entries pick a kit and override fields one level deep. `resolveLandscapes()` merges them at load. Leg sequences: L1 city → park; L2 farmland → alpine → lake; L3 alpine → dryhills → cappadocia; L4 desert → jebel; L5 forest → ghat → velliangiri.
- Blending: `landscapeAt(s)` returns `{ a, b, t, kitW }`, where kitW holds the blended kit weights. `blendLand()` mixes every numeric field, including colours and densities. Categorical picks (house type, fence type) are made per object with probability t. The ground vertex colours blend per terrain row. Fog, sky, hemisphere ground colour and the ridges blend every frame in `updateAtmosphere(dt)` (SKY), from the player's s.
- Scenery: `buildChunkScenery(chunk)` is now a generator (`yield*` from chunkBuilder) and is time-sliced. It works in three passes: roadside lines on global s grids (fences / walls / parapets, poles on the far side, terraced rows in town); structures scattered over the chunk's own terrain rectangle (village-clustered houses with slope and spacing checks, clumped fairy chimneys); and nature (clumped trees, hedgerows on farmland fields, a tree line, rocks, shrubs), denser away from the road. Clearance: everything stays ≥ `TUNING.scenery.edgeClear` (6 m) beyond the road edge, canopies included. The stop area is kept clear. `getSceneryParts(name, lod)` flattens a GLB from `getModel` (or the fallback, with a cheaper LOD 1 for trees, rocks, shrubs and chimneys) into one merged geometry per material. Instances within 80 m use LOD 0 and cast shadows. Each chunk gets one InstancedMesh per part, all sharing one matrix buffer, disposed via `chunk.disposers`. Instance colour modes per part: `userData.tint` = 'mul' (foliage), 'abs' (walls / rock take the landscape colour), 'jit'.
- New generated models: broadleaf, pine and palm trees, rock, shrub, English cottage, terrace (new MODEL_CONFIG `house_terrace`), alpine chalet, Indian village house (new `house_indian`), fairy chimney, fence / wall / parapet spans, telegraph pole. The bike and riders were rebuilt (same anchors). The bike is now a six-cylinder tourer with a fairing, tall screen, twin headlights, wide seat with pillion and backrest, panniers, top box, chrome silencers, cast wheels with discs and calipers. Riders have armour panels, gauntlets and boots. The player wears a full-face helmet. Sadhguru has sand and brown gear and an open-face helmet with a white beard.
- Sky: a gradient dome shader (zenith, horizon toward and away from the sun, sun or moon disc and glow) that melts into `fogColor` at the horizon in output space, so it matches fully fogged terrain. A star layer (Points) at night, faint at dawn. Two distant ridge rings (seeded per leg by `rebuildRidges(seed)`), shaped by the kit's far settings. TIME_OF_DAY gained zenith, horizon, away, glow, disc, discSize, stars, tint, ridgeLight and ridgeTint. `applyTimeOfDay(name)` is still the entry point.
- Lake: `LEGS[1].lake` → `world.lake` (`setupLake`). evalTerrain sinks a basin on the kerb side where the landscape has `lake > 0`, and terrainColour adds a pebble shore. `buildWater` lays a flat strip with a sky-reflecting, wave-normal, fogged shader (`waterMaterial`, animated by atmo.time). STOP_PROPS for Lucerne moved the pine and chalet to the far side, so the bench faces open water.
- M3 hooks: `world.lake` (y, side) for the Lucerne bench scene. `getSceneryParts` / `scenePut` / `flushScenery` can place instanced props. `atmo` / `skyUniforms` / `stars` can be used for moments (e.g. the dawn balloons or the campfire sky). `landscapeAt(s).kitW` gives M4 the ambience weights.
- Known gaps: no collision with scenery (the bike passes through trees within the 20 m barrier). No wires between poles. A multi-material GLB mesh uses its first material only. Skinned GLBs are skipped as scenery. Scenery near chunk seams on tight bends can float briefly when the neighbouring chunk is unloaded (it's behind the player and fogged). The ridge backdrop follows the camera, so it has no parallax. Shoreline colour also tints low ground on the far side. Untested in a browser (syntax-checked only).


### 2026-12-17 — Split into modules
- The single `index.html` is now native ES modules with no build step. `index.html` (76 lines) holds the markup, HUD DOM, importmap (three@0.160.0), `<link href="css/style.css">` and `<script type="module" src="js/main.js">`. The cut was mechanical: the code is verbatim, plus import/export lines. There is one small code change: the lake `waterMaterial` is now built lazily by `getWaterMaterial()` on first `buildWater`, so scenery.js never needs scene.js's sky uniforms at load time. No tuning, visual or behaviour changes.
- **The game must be served over http(s)** (GitHub Pages, or `python3 -m http.server` in this folder). Browsers block external module scripts from `file://`. GLB loading already needed http.
- Files (the old SECTION markers are kept inside them):
  - `css/style.css`: all CSS.
  - `js/config.js`: LEGS, KITS, LANDSCAPES, TIME_OF_DAY, DIALOGUE, TUNING, MODEL_CONFIG, STOP_PROPS, SAVE_KEY, LEG_STORY_START / TOTAL_STORY_KM, and `resolveLandscapes()`, which runs at load (moved here from UTIL).
  - `js/util.js`: clamp/lerp/smoothstep/approach/damp/wrapAngle, RNG (mulberry32, hash2i), noise (valueNoise2, fbm2, ridged2), hexToLinear, formatKm, withTimeout, CROP/SNOW/SHORE colours, and `$` (DOM lookup, moved from HUD).
  - `js/state.js`: the shared mutable state, `world`, `game` and `PLAYABLE_STATES` (moved from GAME FLOW).
  - `js/scene.js`: SCENE + SKY. Renderer, scene, camera, hemi/sun lights, resize, `applyTimeOfDay`, `updateSunFollow`, sky dome shader (`skyUniforms`, `fogUniforms`, `SKY_GLSL`), stars, ridge rings (`rebuildRidges`), `atmo`, `updateAtmosphere`.
  - `js/models.js`: GLB loading and normalising, `getModel` / `getTemplate`, `preloadModels`, every generated fallback model, `SCENERY_LOD1`.
  - `js/road.js`: road curve build, `makeSample`, lane helpers, road meshes.
  - `js/terrain.js`: `landscapeAt` / `blendLand`, `evalTerrain` / `terrainHeight`, leg materials, chunk build, update and dispose.
  - `js/scenery.js`: per-chunk instanced scenery, `getSceneryParts`, lake setup and water.
  - `js/bike.js`: player, input, physics, crash, units (`createUnit`, `syncUnit`), headlight.
  - `js/rider.js`: lead rider (Sadhguru) pacing, steering and parking.
  - `js/camera.js`: chase camera.
  - `js/hud.js`: HUD DOM, journey ticks, centre message, subtitles, prompt.
  - `js/stops.js`: stop props and stop moment.
  - `js/photo.js`: stub. `js/audio.js`: stub `audio` object. `js/save.js`: localStorage progress.
  - `js/main.js`: GAME FLOW (screens, fades, legs, sea card, stops, pause, keyboard/blur input wiring, buttons) + MAIN LOOP (`frame`, `init`). It exports `onLeadParked` for rider.js.
- Shared state rules: ES imports are read-only bindings. Share state by mutating fields of exported objects (`world.*`, `game.*`, `player.*`, `lead.*`, `atmo.*`, `hud.*`). Never reassign an imported name. Today the only top-level `let`s are `TOTAL_STORY_KM` (config), `headlight` (bike), `lastFrame` (main) and `waterMaterial` (scenery), and each is assigned only inside its own module. Each file ends with one `export { ... }` list.
- Load order rule: the modules import each other in cycles (e.g. scene ↔ bike, rider → main). That is safe only because top-level (load-time) code uses nothing from other modules except config/util data and hoisted functions that don't touch other modules' consts at call time. Put new setup that needs other modules (scene, player, uniforms, DOM built elsewhere) inside a function called from `init()` in main.js, or build it lazily on first use, as `getWaterMaterial` does.
- Where M3 goes: stop scenes and moments in `stops.js` (STOP_PROPS / DIALOGUE stay in config.js). Photo capture, album and PNG download in `photo.js` (render with `renderer`/`scene`/`camera` from scene.js). Sea-crossing cards and ending credits in `main.js` (flow) + `hud.js` (DOM). If photo or stops grow past ~600 lines, add new files (e.g. `js/album.js`, `js/moments/*.js`).
- Where M4 goes: the Web Audio engine, wind and ambience in `audio.js` (keep the `audio` object's API; ambience weights from `landscapeAt(player.s).kitW`). Title, pause and control-guide menus: state and flow in `main.js`, DOM helpers in `hud.js`, markup in `index.html`, styles in `css/style.css`.

### 2026-12-17 — M3 Moments
- New files: `js/figures.js` (rider rig, poses, IK, Figure animation), `js/moments.js` (the five stop scripts), `js/stopprops.js` (generated set pieces), `js/seacard.js` (animated sea crossings), `js/album.js` (album + credits). Rewritten: `js/stops.js` (moment framework), `js/photo.js`. Small edits: `models.js` (rider fallback is now a rig), `main.js` (4 imports/hooks, see below), `config.js` (DIALOGUE, `seaCardSeconds` 8, dropped `stop.momentSeconds`), `scene.js` (exports `hemi`, `sun`, `stars`), `css/style.css` (an M3 block appended at the end). No changes to M4's work were needed; nothing M4 left blocked M3.
- **Rider rig and poses (figures.js):** the generated rider is now a jointed rig of named groups (`rig_pelvis > rig_torso > rig_head`, arms upper/fore/hand, legs thigh/shin/foot). It looks as before on the bike. Poses are specs in the rider's root frame (torso lean, head look, wrist/ankle targets plus pole vectors). A two-bone IK turns them into local joint rotations, and blends slerp those rotations, so limbs stay connected. Poses: `ride`, `stand`, `sitBench`, `sitGround` (cross-legged), `stargaze`, plus a procedural `walk` cycle. `Figure` handles dismount (step off the bike, keeping its world transform), `walkTo(points, finalYaw)`, `faceYaw`, `slideTo` (sitting down onto a seat), `setPose(name, blend)` and `lookAt(point)` (eased head turns). A GLB rider with no rig plays clips matching /sit|ride|idle/, /idle|stand/ or /walk/ through an AnimationMixer, or stays static.
- **Moment framework (stops.js):** `startStopMoment` builds a context and runs the stop's generator script. `updateStopMoment` advances it (frozen while paused). The new `updateMomentView(dt)` (MAIN LOOP, after `updateCamera`) overrides the chase camera, animates props and figures, and leans the player's parked bike on its stand. It keeps the view through the fade-out after E. `removeStopProps()` (on every leg load and unload) puts the riders back on their bikes and disposes the moment's props. Every moment fades to black, parks the player's bike 4.4 m behind his, adds 9vh letterbox bars and hides the HUD's speed, journey and gap. Camera shots are eased p0→p1 / look l0→l1 moves with fov ramps, optional glide-in blends and a faint hand-held breath. Dynamic follow shots are also supported.
- **The five moments (moments.js), each about 1 to 1.5 min:** Greenwich: both dismount and he greets you, then they walk to the grass edge facing a generated London skyline (towers, a spire, a dome, a riverside wheel; `buildSkyline`, ~440 m out, hazed by fog). Photo tutorial: waits for the first P or 20 s. Lucerne: they walk round the bench and sit facing `world.lake`, and the camera drifts over their shoulders out over the water to the peaks for 46 s, with one line. Cappadocia: they sit cross-legged on a rug on the ridge, 13 generated balloons (lathe envelopes with coloured gores, basket, ropes, burner bursts that glow the envelope) rise and drift, the dawn sky brightens over ~65 s (horizon/zenith colours, sun/hemi intensity, exposure, stars fading, sun disc rising), with a photo prompt and a crane shot. Wadi Rum: campfire (flickering PointLight, layered flame sprites, embers), a woven Bedouin-style tent with rug, cushions and a lantern, rugs at the fire. They sit, three lines of conversation, then they lean back (stargaze pose) and the camera tilts up to the stars. The player's headlight is off for the scene. Isha: generic stone gate (pillars, lintel, stepped crown, lamps, low walls; no branding; `models/isha_gate.glb` is used if present), palms, layered seven-hill silhouettes (Velliangiri) against the sunset, and they walk side by side ~20 m towards the gate under a follow camera. E then opens the album.
- **Photos (photo.js):** P while riding or at a stop renders one frame and copies the canvas straight after `renderer.render` into a ≤1600 px JPEG (memory). It flashes white, hides the HUD briefly and shows a polaroid-style thumbnail toast. `{ dataURL, caption ('Greenwich, London' or 'On the road to …'), storyKm, legIndex, width, height }`, capped at 40 (oldest roadside photo dropped first). Exports `getPhotos`, `clearPhotos`, `downloadPhotoPNG(photo, name)` (re-encodes as PNG) and `photoFileName`.
- **Album + credits (album.js):** `showComplete` (main.js) now calls `showEnding({ playAgain, startOver })` instead of showing #complete. Full-screen album grid with captions and story km, a PNG button per photo, and a click-to-enlarge lightbox (arrows / Esc). Continue starts a 21 s credits roll: the title, "Inspired by the 2022 Journey to Save Soil", the route with sea crossings and km, the total, the photo count, and "Thank you for riding with Sadhguru". E / Space / Enter skips. It ends with Play again (start from London) and Start over (clear progress, back to title). Photos are cleared after either button.
- **Sea cards (seacard.js):** 8 s animated cards drawn on a canvas inside #seacard: a sky and sea palette from the destination's time of day, a sun or moon with a glitter path, drifting wave lines, stars at night, a ferry silhouette crossing with a wake, a route line with a moving ship marker, and the story km rolling from the last stop to the next. Fades through black at both ends. E skips.
- main.js edits (all marked `M3`): import `updateMomentView`, `startSeaCard`, `showEnding`; `startSeaCard(i)` in beginLeg's sea branch; `updateMomentView(...)` after `updateCamera`; E during `seacard` skips it; `showComplete` opens the ending.
- Audio cues used (all via `audio.cue?.(…)`): `shutter`, `balloonBurner`, `campfire` (true/false loop), `seaWaves` (true/false loop), `shipHorn`, `creditsPad` (true/false loop), `pageTurn`. Loops started by a moment are stopped in its clean-up.
- DIALOGUE (config.js) is still placeholder text, now with a comment per line saying where it plays. Scripts take the lines in order; extra lines are ignored and missing ones skipped.
- Known gaps: untested in a browser (`node --check` and the import / free-identifier / eval-order checks only), so camera framings, pose angles and prop scales will need a playtest pass. Figures have no collision (paths are hand-routed around the bikes and bench). A GLB rider's sit clip is assumed to sit at ground level, with no seat-height offset. Only the gate honours a GLB drop-in; the balloon, tent, campfire and skyline are always generated. The skyline can be partly hidden by trees on some seeds. The pause-menu gallery (menu.js) can use `getPhotos()` / `downloadPhotoPNG()`. Photos live in memory only, so a reload or a Continue from the title starts an empty album.

### 2026-12-17 — M4 Sound and finish
- `js/audio.js` (~850 lines): all Web Audio, generated, no files. The AudioContext starts on the first pointerdown/keydown (menu.js) or on Start. Graph: envBus (engine, Sadhguru's bike, wind, tyres, ambience) + sfxBus (cues) + a generated-impulse convolver reverb → gameBus (muted on pause) → master (volume² × 0.9; ramps to 0 and the context suspends when the tab is hidden) → compressor → output; uiBus bypasses pause. Every continuous voice is built once and only AudioParams move per frame; one-shots create short-lived nodes per event.
  - Engine: six-cylinder model. A custom PeriodicWave on the half order (rpm/40; firing = rpm/60 × 3) with even partials for the firing order, two detuned copies panned ±0.2, a sawtooth "rasp" that grows with load, soft-clip shaper, lowpass whose cutoff follows rpm and load, a 115 Hz body peak, a clean sub, bandpassed mechanical noise, and an idle burble (two LFOs + rpm jitter at standstill). Drivetrain: 6 gears (rpm per km/h 112/80/60/47/38/31), load-dependent shift points with hysteresis, a brief load cut and fast rpm drop on shifts, clutch slip when pulling away. It switches off 2.6 s into a stop and restarts (starter + catch) on ride-on. `audio.rpm` / `audio.gear` feed the HUD.
  - Sadhguru's bike: a quieter copy with its own drivetrain (load from his acceleration), attenuated 9/(9+d), lowpassed with distance and behind the player, panned from his bearing relative to the player's heading; off when parked.
  - Wind: two decorrelated pink-noise bands (L/R) sweeping 380→2700 Hz with speed, slow independent gusts, plus low helmet buffeting. Tyres: brown-noise roll (brighter and louder off-road), a gravel band off-road, a brake scrub (S / Space).
  - Ambience beds crossfaded by `landscapeAt(player.s).kitW`: temperate (traffic hum + birds), alpine (gusting wind + distant cowbell clusters), desert (low gusts), forest (insects, distant stream, dense birds incl. a bulbul-like phrase and an Indian koel). Birds are synthesised calls (chirps, whistles, trills); night legs get crickets in every kit instead of birds; dawn adds birds.
  - Automatic cues from state changes: arrive (waiting → stop), fail (missed), engineStart (stop → transition), countdownTick each second of the final 10 s (higher pitch for the last 3), crash via `onCrash`.
  - Cue table (`audio.cue(name, on)`; unknown names ignored; one-shots deduped within 0.35 s; loops start on `true`/undefined and stop on `false`): one-shots uiClick, shutter, countdownTick, arrive, fail, rideOn, balloonBurner, shipHorn, crash, engineStart, pageTurn; loops campfire, seaWaves, creditsPad. `stopAll()` stops every loop, so start loops after it (album.js already does). `setLeg` stops campfire.
  - Extra API: `setVolume(0..1)`, `getVolume()`. The object's methods are attached with Object.assign so the eval-order checker sees no load-time references.
- `js/menu.js`: settings in localStorage `mj_settings` { volume, graphics, guideSeen }. Control guide shown once before the first ride (`showGuideOnce` wraps `beginLeg` in `startFrom`) and from the title and pause; dismissed with E, Esc, the button or a backdrop click. Settings: volume slider, Graphics Low/High (Low: shadows off with a material recompile, pixel ratio 1, `atmo.fogScale` 0.78, `chunksAhead` 2, scenery maxDist ×0.6, nearLod ×0.55, nearFactor ×0.6; scenery changes apply to newly built chunks). Photos gallery from pause uses `getPhotos()` and `downloadPhotoPNG()`. Esc/E are caught in the capture phase while a panel is open, so they never toggle pause underneath. Every `.btn` / `.link` click plays uiClick.
- Title: new warm sunset screen with drifting parallax ridge silhouettes, a breathing sun, Cormorant Garamond + Inter (Google Fonts, system fallbacks), a calm subtitle, a km / legs / time line, Continue / Start over, Controls and Settings links, a loading bar while models preload (`#title.loading`, toggled in `refreshTitle`). Pause is a glass panel: Resume, Photos, Controls, Settings, Restart this leg, Quit to title.
- HUD: circular tachometer (SVG arc of rpm with a red zone from 6,500, gear readout) around the speed; journey bar with stop dots and a glowing position marker; the Sadhguru gap pill has a status dot (green near, amber far, blinking red out of sight); the countdown pulses every second in its final 10 s. Every `.screen` and overlay fades in (CSS), matching the black fades.
- Deploy: all paths relative; an inline script adds the trailing slash if the folder is served without one (so /motorcycle-journey works too); a `<noscript>` message, a WebGL check and a `nomodule` fallback show a friendly message instead of a broken page.
- Small shared edits: `scene.js` (`atmo.fogScale` in the fog lines, exports `atmo`), `main.js` (menu import, `initMenus()` in init, `showGuideOnce` in `startFrom`, loading class in `refreshTitle`), `hud.js` (tach, marker, gap pill, countdown pulse; reads `audio.rpm` / `audio.gear`).
- Known gaps: untested in a browser and unheard (syntax and module checks only), so levels and the engine timbre will need tuning by ear. Switching Graphics mid-leg changes fog, shadows and pixel ratio at once, but scenery density only for chunks built afterwards. The sea card's waves and horn come from seacard.js; the rideOn cue exists but nothing calls it yet. Arrow keys on the volume slider work only when it has focus. Google Fonts need a network connection (falls back to system fonts).

### 2026-12-18 — M5 Realism and feel
Playtest note: "doesn't look realistic, the ride feels dull". This pass adds speed sense, lighting and image quality, surfaces, variety, livelier roads, traffic and one sight per region. Sadhguru's pacing values were not changed (the parent raised cruise to 180–230 km/h and the player's top speed to 250 km/h in the meantime; everything speed-dependent reads `TUNING.bike.topSpeedKmh`).
- **New files:** `textures.js` (procedural canvas textures), `post.js` (post-processing + `renderFrame`), `props.js` (new generated models + glow materials), `fauna.js` (animals), `roadside.js` (roadside furniture, barrier map, bridge structures), `traffic.js`, `landmarks.js`. New models are registered with `models.js` via `registerBuilders()` (called first in `init()`), so they use the existing instanced scenery pipeline. `models.js` now exports its geometry helpers.
- **Sense of speed (camera.js):** FOV widens by `camera.fovSpeed` (14°) at top speed, along `pow(v/top, fovCurve 1.3)`. Vibration rises with speed² (`shake` 0.022 m, `shakeRoll`, more off-road with `shakeOffroad`). Road bumps (`bump`) come from noise along the road distance, so their frequency follows speed. Only the camera position shakes; the look target stays put. The speed fraction also drives a speed vignette and faint radial streaks above 80 % of top speed (`post.speedVignette`, `post.streaks`, High only).
- **Roadside (roadside.js, per chunk):** reflector posts every 50 m (rural), chevrons on the outside of bends with radius under 200 m, a warning triangle before each bend, round and direction signs on the kerb side, street lamps every 32 m in towns, steel crash barriers on bends and drops where `guard` > 0 (Alpine, lake, ghat, dry hills), hedges and dry-stone walls 2.2 m off the road in England (`nearHedge`), and 650 instanced grass tufts and flowers per chunk (220 on Low, no shadows). Rumble bars over the edge lines (rural), and kerbs plus pavements in towns, are road strips (road.js). **Barrier map:** `world.roadside` (2 m resolution per side). Crash barriers, walls and bridge parapets are hard: a hit faster than `roadside.hardCrashLatKmh` laterally at over 40 km/h crashes. Otherwise, and for hedges, the bike scrapes along (`scrapeDrag`), turned back along the road.
- **Lighting:** `scene.environment` = PMREM of the current sky (`rebuildEnvironment`, per leg / time of day), so standard materials (road, riders, traffic, rails) get sky ambient light and reflections. The loaded bike keeps its RoomEnvironment map. Hemi intensity was lowered (day 1.02, dawn/sunset 0.82) and the day sun raised to 3.0 for more contrast. Shadows: PCFSoft, frustum ±40 m centred `shadowForward` (0.45 × extent) ahead along the view, snapped to shadow texels (no shimmer), bias -0.0002 / normalBias 0.03.
- **Post (post.js, High only):** EffectComposer with RenderPass (half-float, 4× MSAA, pixel ratio capped at `post.maxPixelRatio` 1.5), UnrealBloomPass at quarter resolution (strength per time of day `TIME_OF_DAY.*.bloom`: day 0.16 … night 0.55; threshold 0.92), grade pass (`grade` gain, `sat`, `contrast`, `post.vignette`), and OutputPass. `renderFrame()` is the only render call (main loop and photo.js), so photos capture the graded image. With the composer, three mixes fog before tone mapping, which would turn the horizon pale. So for the render the fog colour is swapped for its inverse-ACES equivalent: fog, horizon and sky look the same on Low and High. Low: direct `renderer.render`, no bloom or grade.
- **Sky:** soft procedural clouds in the dome shader (two fbm layers on a flat cloud plane, drifting, lit towards the sun; `TIME_OF_DAY.*.clouds / cloudCol / cloudShade`), plus a horizon haze band. The sun disc and stars are unchanged.
- **Surfaces (textures.js):** generated once on the first leg (~0.3 s). Road: 512×1024 brightness (aggregate grain, mottling, polished wheel tracks, oil line, patched repairs with seams, sealed cracks, crumbling edge, gravel shoulder, dirt verge), plus roughness and normal maps. The road material is now MeshStandard (the normal map is High only). UVs come from StripBuilder (u across 14.4 m, v every 24 m); vertex colour = wanted colour / `ROAD_TEX_MEAN`. A 2 m dirt strip blends the shoulder into the verge colour. Terrain: Lambert + `onBeforeCompile` with a tiling RGB detail texture (grass / soil / rock chosen from vertex colour and slope, sampled at two scales, fading out by 220 m) and a large-scale brightness variation. Mipmaps and anisotropy (≤ 8) throughout.
- **Variety:** town frontage on 17 m slots: terraces, pairs of shops (high-street clusters), semis, cottages, a rare church with a spire. Setbacks, heights and yaw are jittered; set-back houses get garden walls or hedges, driveways and garden plants. Scattered houses mix cottage / semi / English (temperate) and two Indian house types plus roadside shops. Farmhouses in farmland get a barn or Dutch barn behind them (`farm`). Fields: a warped 78 × 56 m patchwork (`fieldCell`, `FIELD_KINDS`: pasture, wheat, rapeseed, ploughed, crop, stubble, grazed) with darker margins; hedgerow trees follow the same cell edges. Hay-bale rows in stubble fields. Herds (two poses each) of sheep/cows (England, Alps), goats (dry hills, ghats), camels (desert), cows (India), up to `scenery.animalsMax` 60 per chunk, static. Trees are a little denser, with a wider scale spread.
- **Roads (road.js):** per-landscape `shape` { curve, wave, roll, rollB, climb } (kits + overrides): short-wave, tighter bends in the Alps and ghats, long sweeps in the desert, rolling hills in farmland, climbs in the Alps (22 m/km) and ghats (40 m/km), a descent to the lake. Curvature uses an integrated phase so wavelength changes stay smooth. `baseHeight(x, z, s)` reads the leg's height profile by road distance (terrain passes `road.sAtZ(z)`), so road and terrain agree. The hard limits remain (min radius, heading ±64°), plus an explicit `road.maxGrade` 9 % (forward/backward limiter + light smoothing).
- **Bridges:** `LEGS[].bridges` (6 in total: London river, Alpine gorge, dry ravine, desert wadi, two Indian rivers). The road is straightened across them. `evalTerrain` carves a meandering channel across the whole corridor (banks widen with height, so mountains become valleys); `out.river` keeps scenery out of it and colours the banks. Per leg, `buildBridgeStructures` adds instanced deck slabs, concrete parapets with steel rails, piers down to the bed, and river water (the lake shader) along the channel.
- **Traffic (traffic.js):** a pool of 29 vehicles (car 12, van 5, lorry 4, bus 3, motorcycle 5), 20 active max on High (`traffic.pool`) and 11 on Low. One InstancedMesh per type and material with paint colour per instance and Standard paint and glass, so they reflect the sky. Head and tail lamps glow (bloom) at night. Density per landscape (`traffic`, vehicles per km: city 10 … desert 1.2) × `traffic.window` 1.25 km. Spawning happens out of sight 620–1000 m ahead, 60 % oncoming. Same-direction vehicles run 65–120 km/h (slower in towns, `townSlow`, and through bends, `cornerLat`). Every vehicle follows the nearest obstacle in its lane (other vehicles, the player, Sadhguru) and brakes to a stop if needed. Oncoming vehicles ease to their kerb when a rider is in their lane. Contact above `crashRelKmh` 22 km/h relative speed triggers `startCrash()` (now exported from bike.js); slower contact just slows the bike. Traffic within 90 m is cleared after a respawn. Pass-by: `audio.cue('passBy', { speed, pan, big })`, a new doppler-style whoosh (plus a low growl for lorries and buses) in audio.js.
- **Sadhguru and traffic (rider.js):** he follows a slower vehicle in his lane at `lead.followGap`. He overtakes when the road ahead is fairly straight (no bend tighter than 230 m radius over the pass) and no oncoming vehicle is within the pass distance + `overtakeMargin`. He changes lane at `overtakeLatSpeed` and returns 12 m past the vehicle. He aborts (drops back, 2.5 s cooldown) if oncoming traffic appears before he is alongside.
- **Landmarks (landmarks.js, `LEGS[].landmarks`):** a gothic clock tower with a long riverside hall and a twin-towered bascule bridge on the London river (by the leg-1 bridge), three Dutch windmills with turning sails (early in leg 2), a hilltop castle on a rock mound (Alps, leg 2), a mosque with a central dome, half-domes and four minarets (leg 3, before Cappadocia), a desert fort with corner towers, torch-lit gate, keep and palms (leg 4), and a gopuram with seven painted tiers, a barrel crown and finials (leg 5). Their footprints (`world.footprints`) keep scenery clear.
- **Glow:** `props.js` GLOW materials (lamp heads, reflectors, fort windows) are shared, not cloned, by scenery (`userData.shared`), and set per leg by `setPropGlow` (dim by day, HDR at night for bloom).
- **Audio speed scaling:** wind uses `kmh / topSpeedKmh`. Gear ratios are stretched by `190 / topSpeedKmh` (capped at 1), so 6th gear tops out at about 6,000 rpm at 250 km/h.
- **Low setting summary:** no post-processing (no bloom, grade, vignette or streaks), no shadows (as before), no road normal map (applies from the next leg), 220 instead of 650 grass tufts per chunk, traffic pool 11 and density × 0.6. Plus the existing Low scenery thinning and shorter view.
- **New tuning knobs:** `camera.fovSpeed / fovCurve / shake / shakeOffroad / shakeRoll / bump`, `lights.shadowBias / shadowNormalBias / shadowForward`, `post.*`, `traffic.*`, `roadside.*`, `road.maxGrade`, `scenery.animalsMax`, `lead.overtakeLatSpeed / overtakeLook / overtakeMargin / followGap`, `TIME_OF_DAY.*.clouds / cloudCol / cloudShade / bloom / grade / sat / contrast`, and the kit / landscape fields `shape`, `traffic`, `guard`, `nearHedge`, `animals`, `farm`, `mix`.
- **Known gaps:** untested in a browser (node --check and the three module checks only), so densities, colours, bloom strength, cloud cover, shake amplitudes and the inverse-ACES fog match all need a playtest pass. Specific limits:
  - Bike and scenery: the bike still passes through houses, trees, animals and landmarks (only the roadside lines collide), and riding onto a town pavement sinks the wheels 14 cm.
  - Traffic: vehicles have no wheel spin or turn signals, and vehicles in the oncoming lane can still meet Sadhguru head-on if one spawns during a long pass (rare; they brake).
  - Bridges are straight, and the deck follows the road ribbon. No tunnel was added.
  - Landmarks and animals are static (except the windmill sails). A landmark may be partly hidden by fog or a hill on some approaches.
  - Changing the Graphics setting mid-leg switches post-processing at once; tuft density and the road normal map follow on new chunks / the next leg.

### 2026-12-18 — M6 Handling feel
Playtest note: "the road feels too smooth, I was floating, not really riding, like there is no friction". Causes: no engine braking (only 0.3 m/s² rolling drag and a small aero drag), no suspension (the bike was locked to the surface), steering was a direct yaw rate with the lean added afterwards for show, no grip limit you could feel, a rigidly smooth camera, and little surface sound. M6 is a heavy grand tourer (~350 kg with rider) that stays an arcade game on a keyboard. Top speed (250) and every Sadhguru pacing value are unchanged.
- **New files:** `js/drivetrain.js` holds the six-speed gear model moved verbatim out of audio.js (GEAR, IDLE_RPM, `driveTrain`, `gearScale`, plus `gearLeverage`, `rpmNorm`, `makeDrive`, `resetDrive`). The physics steps the player's gearbox (`player.drive`), and audio.js reads it, so engine braking and the engine note agree. Sadhguru's gearbox stays in audio.js (`A.leadDrive`) and uses the same `driveTrain`. `js/handling.js` is the pure riding model: no DOM, no three.js objects, no world access (the headless sim imports it).
- **Model (handling.js `stepRide`):**
  - Longitudinal: the throttle opens with a lag (`throttleLag` 0.11 s; closing 0.07 s). Drive is min(`accel` traction limit, `powerPerKg` / v), so the launch is traction-limited and high speed is power-limited. It dips to `shiftCut` while a gear changes. The aero drag coefficient is derived so drive = drag at topSpeed × `topSpeedBalance`, so the top speed is approached asymptotically and then capped. Engine braking applies off throttle with the clutch engaged: `engineBrake` × gear leverage (GEAR[g] / GEAR[6], ≈3.6 in 1st) × rpm share, capped at `engineBrakeMax`. Brakes build over `brakeRamp` (0.15 s). S = `brake`, Space = `hardBrake`. ABS caps brakes plus engine braking at the grip. Off-road keeps its extra drag (`offroadDrag`, `offroadDragPerSpeed`).
  - Lean-led steering: steer → target lean = steer × min(maxLean, atan(v² / (g · minTurnRadius))). The lean follows a roll spring (natural frequency `leanOmegaLow` 9.5 at low speed to `leanOmegaHigh` 5.2 at high speed, damping 0.85). Yaw rate = g·tan(lean) / v. Below `directSteerKmh` [8, 15] it blends to direct steering (steer × v / minTurnRadius), so parking and walking the bike still work.
  - Grip: friction circle. Lateral grip available = sqrt((μg)² − longitudinal²), where μ = `grip` 1.1 × the surface (`shoulderGrip` 0.85, `offroadGrip` 0.6). It never drops below `cornerGripKeep` (0.4) of μg, so braking mid-corner runs wide but still turns. Past the limit, the yaw rate is limited to the grip, the bike slides outward (`slipGain`, `slipRate`, `player.slipLat` moves the bike), and the rear steps out visually (`slideYaw`: a lightly damped spring up to `slideYawMax`, plus `slideWobble` noise, added to the drawn heading only). `player.squeal` fades in from `squealFrom` (0.9) grip use. Nothing auto-crashes.
- **Suspension (`stepSusp`, `TUNING.bike.susp`):** spring-dampers on body heave (1.6 Hz, ζ 0.42) and pitch (1.35 Hz, ζ 0.5).
  - Load inputs: dive per m/s² of braking (`dive`), squat per m/s² of drive (`squat`), sag from vertical path acceleration (v × pitch rate: dips compress, crests extend) plus cornering load g(1/cos lean − 1).
  - Road input under each axle (`roadBump`, noise along s): asphalt roughness (`asphalt` 1.8 mm), long swells (`swell` 9 mm over ~37 m), patched repairs a few mm proud (textures.js now exports `onRoadPatch(s, lat)`, using the same patch list as the road texture), rumble bars every 1.4 m on rural edge lines, gravel and off-road lumps (`offroad` 3.5 cm).
  - Kicks: a kerb strike when crossing the road edge in towns (terrain.js now exports `roadInfo`, cached every 10 m) and an expansion joint at each bridge end. Compression speed over `thumpVel` plays a 'thump'.
- **Drawing it (bike.js):** each unit is now group (position, yaw, terrain pitch, lean) → `body` (suspension heave and pitch about `pivotY`) → bike model + rider, so the rider and the headlight ride the suspension. `rigUnit` finds wheel nodes (`userData.wheel` or /wheel|tyre|tire|rim/) and fork nodes (/fork|furca/; /lower|slider|caliper|fender|mudguard/ take the full wheel travel, others take `forkFollow`). Wheels spin about the bike's lateral axis through their own bounding-box centre and are moved back onto their road bump; forks take part of that travel, so they compress. This works for any GLB: the current bike.glb's nodes were merged by optimisation (9 meshes, no names), so it gets the whole-body motion only. The generated fallback names its fork lowers, front calipers and front mudguard `fork_*`. `syncUnit(unit, …, su)` takes the suspension state; main.js passes `player.susp` / `lead.susp` and the drawn heading + `player.slideYaw`.
- **Sadhguru (rider.js):** visual only, and his path, speed and lane logic are unchanged. His lean follows the same roll spring to the same target as before. His body has its own suspension (`lead.susp`): dive in his braking zones, squat pulling away, his lane's road bumps, crests and dips.
- **Camera (camera.js):** M5's noise "bump" is removed; road bumps now reach the camera once, through the suspension (`jolt` share of heave and pitch, `joltRoll` from front/rear compression difference). The engine and wind vibration stays (`shake` lowered to 0.014). New: the look point drops under braking and rises under acceleration (`pitchLook`). The camera drops back under acceleration and closes in under braking (`surge`). It slides to the outside of corners (`sway`). All of these lag at `weightLag`, with comfort caps `maxLong` / `maxSway`. The horizon rolls `rollFactor` 0.25 of the lean with `rollLag`. Position follow loosens by `followLagSpeed` at top speed. **`TUNING.camera.weight` scales all of it** (0 = the old rigid camera).
- **Audio (audio.js):**
  - Tyre roar scales with speed and is louder and brighter on patches, the shoulder and kerbs (`player.rough`).
  - New continuous layers: a rough-surface band, a rumble-bar drone at v / 1.4 Hz (`player.rumble`), and a tyre squeal (band-passed saw + triangle with vibrato, plus a noise hiss) on `player.squeal`.
  - Overrun: off throttle above ~2,500 rpm, a burble (the idle LFOs) plus Poisson crackles and pops (`overrunPop`, nodes per pop like the campfire) that fade over ~2 s after the throttle shuts.
  - New one-shot cue `thump` (arg: compression speed).
  - The brake scrub follows the ramped brakes. The engineStart blip is now applied through `A.blip`.
- **Tuning knobs:**
  - `TUNING.bike`: powerPerKg, topSpeedBalance, shiftCut, throttleLag, throttleOffLag, engineBrake, engineBrakeMax, engineBrakeKmh, brake (now 5.6), hardBrake (now 9.8, not additive), brakeRamp, grip, shoulderGrip, offroadGrip, slipGain, slipRate, slideYawMax, slideYawGain, slideWobble, slideMinKmh, cornerGripKeep, squealFrom, steerRate (4.5), leanOmegaLow, leanOmegaHigh, leanOmegaKmh, leanDamping, directSteerKmh, and the `susp` block (axles, pivot, frequencies, damping, dive / squat / sag, amplitudes, kicks, thump threshold, wheel / fork follow).
  - Removed: accelHeadroom, aeroDrag (now derived), maxLatAccel, leanRate.
  - `TUNING.camera`: weight, pitchLook, surge, sway, weightLag, maxLong, maxSway, rollLag, jolt, joltRoll, followLagSpeed. Removed: bump.
- **Headless sanity sim** (`node --import ./reg.mjs sim.mjs <js dir>` in the session scratchpad; it imports handling.js / drivetrain.js / config.js, with three.js stubbed; physics step 1/120 s):
  - Launch and top speed: 0–100 km/h 3.95 s, 0–200 9.6 s, 0–240 16.2 s, 0–248 20 s. Full throttle settles at 250.0 (the cap).
  - Coast-down with no input (6th gear, engine braking 1.07 m/s² at the start, 4.1 m/s² total): 200→150 km/h 4.7 s, 200→100 11.9 s, 200→60 22.5 s. Engine braking at ~40 km/h in 1st is 2.35 m/s².
  - Braking from 100 km/h: S reaches 7.6 m/s² after 0.15 s and stops in 4.2 s / 57 m with 2.7° dive. Space reaches 11.7 m/s² including aero (the tyres at the 10.8 grip limit) and stops in 2.6 s / 36 m with 4.2° dive. Launch squat 1.7°.
  - Lean tip-in to 90 % (and back to 10 % after release): 0.48 s at 60 km/h, 0.65 s at 150, 0.73 s at 220. Full steer gives 45° and a radius of 28 m at 60 km/h, 177 m at 150, 381 m at 220.
  - Road minimum radii 60 / 90 / 110 / 140 m. Sadhguru's corner speeds there (cornerLatAccel 5.5) are 65 / 80 / 89 / 100 km/h, needing 29.3° of lean. The player's fastest at 45° is 87 / 107 / 118 / 133 km/h, at 0.91 grip use.
  - Closed-loop 90° bends with keyboard-style on/off steering (a rider model that taps the key): max off-line 1.55 / 1.18 / 1.15 / 1.21 m at Sadhguru's speeds (peak lean ~31–33°, grip use ~0.6). At +25 % speed: 2.6 / 1.9 / 1.6 / 1.5 m (lean 44°, grip use 0.92). The lane is ±2 m and the road ±4 m.
  - Friction circle: full lean at 100 km/h = 0.93 grip use (faint squeal 0.15). Adding Space there gives grip use 2.3, an outward slide of 1.1 m/s, a 6.6° step-out and full squeal. Full lean off-road gives a 1.6 m/s slide, without squeal.
  - Suspension: a 2 cm step peaks at 2.5 cm heave with one thump. A crest (−6 m/s²) extends the body 1.9 cm. Asphalt at 200 km/h gives a heave rms of 4.1 mm with no thumps. Off-road at 60 km/h gives 9.2 mm rms and about one thump a second.
- **Known gaps:**
  - Untested in a browser and unheard (node --check, the three module checks and the numeric sim only). Feel, camera amplitudes, squeal, crackle and thump levels need a playtest pass. The camera knob to try first is `camera.weight`. For handling, try `leanOmegaHigh` (tip-in), `engineBrake` (coast), `grip` / `cornerGripKeep` (how forgiving), and `susp.dive` / `susp.swell`.
  - bike.glb has no separate wheel or fork nodes, so its wheels move with the body (a few cm at most) and don't spin. A future GLB with named wheel / fork nodes gets spin, ground contact and fork compression automatically.
  - Kerb strikes are one kick per edge crossing (the pavement-height sink from M5 remains). Cracks are not felt, only patches. The rumble drone and road bumps are sampled at the physics step, so the rumble buzz aliases a little at very high speed.
  - The rear step-out is visual only (the heading and camera are unaffected). The bike does not stand up under braking in a corner; it runs wide instead.
  - Sadhguru has no grip-limit or squeal behaviour (his pacing keeps him well inside the grip).


### 2026-12-18 — Journey facts core
The game now teaches the real 2022 Save Soil journey and soil facts while you ride: roadside soil markers, a fact card, a HUD counter, and a saved journal with an API. The Journal tab, stop cards, sea cards and ending summary are NOT built yet; they are left for the next agent (see "For the next agent" below).
- **Files:**
  - New: `js/facts.js` (data), `js/journal.js` (persistence + API), `js/factcard.js` (card + counter UI), `js/factmarkers.js` (3D markers + collection).
  - Edited:
    - `main.js`: imports; `setupFactMarkers()` in loadLeg after buildLandmarks; `removeFactMarkers()` in unloadWorld; `clearFactCards()` in goTitle; `updateFactMarkers` after updateLandmarks; `updateFactUi` after updateHud; `initFactUi()` in init; a comment at Start over.
    - `scenery.js`: `buildChunkFactMarkers(chunk)` after buildRoadside.
    - `audio.js`: the `factChime` cue.
    - `index.html`: `#factCount` in `#jInfo`.
    - `css/style.css`: a block appended at the end.
- **Content (facts.js):** generated from `content/journey-facts.md` by an extraction script (session scratchpad `facts/extract.mjs <projectDir>`; re-run it after editing the md or its MAP). The script parses every table, keeps only rows with confidence `high`, and fails on any high row that is neither mapped nor listed as a skip. It also fails on text over 160 characters, quote marks, or a bad URL. 41 facts are in: 9 / 9 / 7 / 10 / 6 for legs 1 to 5. The md has 47 high rows; 6 were skipped as duplicates (gm01, gm02, gm08, gm09, gm10, af02). Every medium or ⚠ fact and every quote is excluded.
  - Text is the md card text, unchanged. `TEXT_OVERRIDE` in the script is the place for honest rewording.
  - Route honesty: leg 3's facts are the real UAE and Oman stops (after Jordan in 2022). Cappadocia gets geology facts only, since no Cappadocia stop is documented. No fact claims the ride ended at the Isha Yoga Center.
  - Format: `{ id, leg (0–4 | null = anywhere), kind: 'journey'|'region'|'soil'|'movement', title, text (≤160), source (URL), approved }`. Only `approved: true` facts are shown anywhere. The header comment says the owner may add more after review.
  - Helper: `getFactsForLeg(leg, includeAnywhere = false)`.
- **API (journal.js; no DOM or three.js; storage is read lazily on first call):**
  - `getAllFacts()`: approved facts, in file order.
  - `getFact(id)`: one approved fact, or null.
  - `getCollected()`: collected ids, oldest first.
  - `isCollected(id)`: boolean.
  - `collectFact(id)`: marks the fact collected and saves it; returns true only if it was new.
  - `onFactCollected(cb)`: calls cb(fact, stats) on each new collection; returns an unsubscribe function.
  - `factStats()`: `{ collected, total, byLeg: [{ collected, total }×5], anywhere: { collected, total } }`.
  - `clearCollectedFacts()`: for testing; not wired to any UI.
  - `FACTS_KEY` = 'mj_facts'.
  - UI (factcard.js): `showFactCard(fact, { note })` queues a card (the same fact is never queued twice). Also `clearFactCards()`, `updateFactUi(dt)`, `initFactUi()`, and `SOIL_ICON_SVG` (leaf-over-soil icon markup).
  - Markers (factmarkers.js): `setupFactMarkers`, `buildChunkFactMarkers`, `updateFactMarkers`, `removeFactMarkers`, `getLegMarkers()` (read-only list: s, lat, fact, done), and `FACT_MARKER_TUNING`.
- **Persistence:** localStorage `mj_facts` holds a JSON array of ids in collection order. Facts are knowledge, not progress. Continue keeps them, and so do Start over (title) and the ending's Play again / Start over: those clear only `mj_progress`, and nothing asks. Ids of facts later un-approved are kept in storage but left out of the stats.
- **Markers:**
  - **Look:** a three-stone cairn (shared Dodecahedron geometry; stone colour per leg) with a wooden post. On top is a slowly turning, double-sided soil emblem: a canvas texture of a leaf over three soil layers inside a glowing green rim. There is an additive halo sprite, and on High a soft additive light column (a ShaderMaterial beam: bright at the base, fades in from about 0.85 × fog.far, at least 380 m, fully on within 55 % of that, and fades out within ~10–30 m of the camera).
  - **Materials and graphics:** every geometry and material is shared, built once, and never disposed per chunk (meshes are flagged `userData.sharedGeometry`). The emblem and rim glow scale per time of day (above 1 at dawn, sunset and night, so they bloom on High). Low: no beam (checked every frame, so switching the setting mid-leg works), a bigger halo, and no shadows on chunks built afterwards.
  - **Placement** (deterministic from the leg seed):
    - count = clamp(round((rideKm×1000 − 450) / 600), 4, 6), which gives 4 / 4 / 6 / 6 / 6;
    - one per equal span of [150 m, stop − 300 m], jittered within the span and snapped to s = 20k + 5 (between the sign, post and warning-triangle grids);
    - on the player's (kerb) side, 1.4 m beyond the road edge (lat ±6.6), so never on the road;
    - never within 30 m of a bridge or over a river channel (evalTerrain `river`), never inside a landmark footprint (+6 m), and at least 140 m apart;
    - a blocked spot slides along the road in 20 m steps, up to 45 % of a span.
  - **Binding:** the leg's facts (plus leg: null facts spread over legs by index), facts not yet collected first, then round-robin. Replays therefore show new facts.
  - **Chunk lifecycle:** markers are built into `chunk.group` by `buildChunkFactMarkers`, and a chunk disposer clears the marker's mesh refs. A marker collected in this run is rebuilt as a bare cairn.
- **Collection:** in 'riding' / 'waiting', not crashed and not paused. A marker is collected when the player is within 2.5 m along the road of it, or crossed it this frame (so speed never skips it; no crossing test after a jump of over 60 m, such as a respawn), and is within 6.8 m laterally (the whole near half of the road, including the centre line). On collection:
  - `collectFact`;
  - `audio.cue('factChime')`, a soft rising G-major bell arpeggio over a low lowpassed pad, with reverb;
  - `showFactCard` (with the note "Already in your journal" if the fact was already known);
  - a pooled 32-particle sparkle burst (two Points objects reused, positions updated in place), while the emblem swells and shrinks away, and the halo and beam fade over 1.1 s.
  - Per frame there are no allocations.
- **Card:** a glass panel inside `#hud` that slides in from the left at 34 % height (clear of the road centre). It shows a soil icon, a kind label, the title (serif), the text, and "Fact 7 / 41 collected". It stays 8 s, up to 12 s for long text (+0.04 s per character beyond 110), with a 0.55 s slide-out before the next card in the queue (max 6). It hides with `#hud.off` and for photos (`#hud.snap`). The timer runs on dt = 0 while paused. It is cleared on Quit to title.
- **HUD counter:** `#factCount` (leaf icon + "7/41") in the middle of the journey info row. It pulses on each new collection and hides with the journey bar during stop moments.
- **Tuning knobs:**
  - `FM` in factmarkers.js: minCount, maxCount, metresPerMarker, startClear, endClear, minSpacing, bridgeMargin, footprintMargin, edgeOffset, collectLat, collectAlong, spin, beamHeight, beamRadius, beamNear, beamFar, beamFarMin, beamIntensity / emblemGlow per time of day, halo, haloLow, fadeSeconds, sparks, and stone colours per leg.
  - `TUNE` in factcard.js: baseSeconds, perCharSeconds, longFrom, maxSeconds, outSeconds, maxQueue.
  - These live in the modules, not config.js.
- **For the next agent (Sonnet): Journal tab, stop cards, sea cards, ending.** Use only the journal.js / factcard.js APIs; don't read localStorage directly.
  - **Journal tab (pause menu):** add a "Journal" button to `#pause` and an overlay like `#photos` (menu.js pattern: capture-phase Esc/E while open, uiClick on buttons, `.panel` styles).
    - Group `getAllFacts()` by leg using `LEGS[i].stop` as headings, with `factStats().byLeg[i]` for "3 / 9" per leg.
    - Show collected facts in full (title, text, a small "Source" link to `fact.source` with `target="_blank" rel="noopener"`), and uncollected ones as locked placeholders ("Ride past a soil marker on this leg").
    - Use `SOIL_ICON_SVG` for the icon. Refresh on open; `onFactCollected` isn't needed while paused.
  - **Stop cards:** at a stop (stops.js / moments.js, or main.js `enterStop`), pick one fact for the leg, e.g. the first uncollected in `getFactsForLeg(i)`, or a 'journey' / 'region' one. Call `collectFact(id)` if it should count, then `showFactCard(fact)`. To avoid covering the moment's subtitles, delay it until the moment is `ready`, or give it its own position (#factCard is left-middle; the subtitles are bottom-centre).
  - **Sea cards (seacard.js):** the fact text fits under `#seaSub`. Good picks: sea01 ("Three days at sea") for the Muscat → Jamnagar card (leg 4); for the North Sea and Aqaba crossings there is no high-confidence crossing fact, so use a soil fact for the destination leg. Don't call `showFactCard` there (the HUD is hidden during the sea card); render the text into the card's DOM instead.
  - **Ending (album.js `showEnding`):** add a "What you learned" page or credits lines from `factStats()` ("You collected 23 of 41 Save Soil facts") plus the titles of collected facts (`getCollected().map(getFact)`), and a gentle line that markers on replays show the facts still missing. Don't clear facts on Play again / Start over.
  - **Adding facts:** add rows to the md (or edit `MAP` in the script) and re-run the extraction, or hand-add entries with `approved: true`. Ids must stay stable (they are saved).
- **Known gaps:**
  - Untested in a browser (node --check and the three module checks only). Beam brightness by day, emblem bloom, card position on small screens, and chime level need a playtest.
  - Markers on the kerb side can sit just in front of a hedge or behind a crash barrier, which is intended (still visible).
  - Two markers may share a fact on legs with fewer facts than markers (none today).
  - A card queued at the end of a leg carries over into the next leg's start.

### 2026-12-18 — Solid world and visible crashes
Playtest notes: "the screen goes black" and "if I hit someone or a car, a black screen should not happen; it must look as if I hit it, no coming back". The dark screen came from the chase camera ending up inside house walls on bends: houses, trees, rocks, animals and landmarks were not solid, and buildings stand well inside the 20 m soft barrier. Crashes faded to black and respawned you 3 s later on the road. Both are gone: the world is solid, the camera stays out of it, and a crash is a visible spill you get up from where you fell. The game stays non-violent: people and animals are never hit, and only the bike and rider spill, against vehicles and objects, with no blood. The rider is always fine.
- **New files:**
  - `collide.js`: collision shapes and a spatial hash. Pure maths, imports config only, so the headless sim can test it.
  - `crash.js`: the spill, getting back on, the crash camera targets, and the traffic obstacles.
  - `effects.js`: pooled sparks, impact flash and dust.
  - `herd.js`: animals that scatter.
- **Edited files:**
  - `bike.js`: hit handling. The old crash, fade and respawn code is removed.
  - `traffic.js`: momentum exchange, hazard lights, going round a crash site.
  - `camera.js`: camera collision, crash view, handoff.
  - `scenery.js`: collider registration in `scenePut`; `bt.attr` is kept for animals.
  - `roadside.js`: `batches.noCol` for barrier-map lines.
  - `factmarkers.js`: cairn shapes.
  - `landmarks.js`: part boxes.
  - `figures.js`: poses `tuck`, `lie`, `sitUp`, `lift`.
  - `audio.js`: new cues; the crash fade is gone.
  - `hud.js`: the crash fade is gone.
  - `main.js`: time scale, per-step traffic contact, herd and effects updates, E to get up, resets.
  - `config.js`: `TUNING.crash` rewritten, plus new `TUNING.collide` and `TUNING.herd`. `bike.crashSpeedKmh`, `bike.respawnKmh` and `roadside.hardCrashLatKmh` are removed.
- **Shapes (collide.js):**
  - Two kinds: circles, and oriented boxes (three.js yaw convention). Each has a vertical extent y0..y1 and flags: SOLID (bike, rider and wreck), SOFT (passable but drags: garden hedges) and CAM (the camera keeps out).
  - Hash: 8 m cells in a `Map`. Each shape is inserted into every cell its bounding circle covers. Queries use a stamp to skip duplicates and write into caller-owned objects, so there are no per-frame allocations.
  - API: `addCircle`, `addBox`, `removeOwner(owner)` (an owner has a `colShapes` list), `contactCircle` (deepest contact), `pushOutCircle`, `segmentHit` (inflated segment vs CAM shapes, first hit 0..1), `shapeAt`, `circleVsShape`, and `classifyHit(closing, speed, soft)`.
- **Registration:**
  - `scenePut` registers shapes when `batches.chunk` is set (`buildChunkScenery`). The `COLLIDERS` table in `scenery.js` sets the kind per model:
    - Houses, shops, church, barn and shed: boxes from the model's own bounds × `collide.shrink` (works for GLB drop-ins too), with CAM.
    - Kit fences, walls and parapets, garden walls, direction signs: boxes.
    - Garden hedges: SOFT boxes.
    - Trunks: circles (broadleaf 0.38, pine 0.3, palm 0.25 × scale). Poles, lamp posts, reflector posts and signs: thin circles.
    - Rocks, fairy chimneys and hay bales: circles from the bounds. CAM if r ≥ 1.2.
    - Grass, flowers, shrubs and driveways are passable.
  - Only objects within `bike.barrier + collide.camReach` (34 m) of the road centre get shapes.
  - Shapes are removed with the chunk through a chunk disposer.
  - Roadside rails, walls and hedges along the road stay in the existing barrier map, so `roadside.js` sets `batches.noCol` around them.
  - Cairns are 0.5 m circles. Landmark parts below 4.5 m become boxes in the landmark frame (owner `LM_OWNER`, cleared in `removeLandmarks`). Today every landmark sits 125 m or more from the road, beyond reach, so none registers.
  - Bridge parapets stay in the barrier map.
- **Hit rules (bike.js `hitSurface`, the same for objects, barrier lines and vehicles):** the closing speed is the speed into the surface or into the other vehicle.
  - Under `scrapeAngleDeg` (20°) with closing under `scrapeMaxClosingKmh` (70): a **scrape**. The bike turns along the surface, loses `scrapeLoss` once, then `scrapeDrag` while rubbing. Sparks and the scrape loop play; hedges give leaves and dust instead.
  - Closing ≥ `crashKmh` (25): a **crash**.
  - Otherwise a **bump**: reflected with `bumpRestitution`, plus a thump, sparks and dust. The bike's speed keeps only the forward part. The rest becomes a rebound (`player.kvx/kvz`) that dies away at `knockFriction`, so the bike rolls back or is pushed aside.
  - The bike is two circles (`bikeRadius` 0.42, ±`bikeHalf` 0.72), pushed out over two passes at the 120 Hz step.
  - The 20 m soft barrier is invisible and now never crashes; it only holds and turns the bike.
- **Vehicles (traffic.js `trafficPlayerContact`, every physics step):**
  - Contact is tested between the vehicle's oriented box (world transform cached when instances are written) and the bike's circles.
  - Momentum exchange along the contact normal, with masses `crash.mass` (bike 350, car 1,300, van 2,000, lorry 12,000, bus 11,000, moto 330) and `vehicleRestitution` 0.25. The vehicle's speed changes (`v.v`), it gets a lateral shove (`latV`) and a visual yaw jolt (`yawJ`, up to 0.3 rad). The bike gets the matching velocity change.
  - Every contact shows sparks, plus a small flash above 4 m/s closing, dust and a crunch.
  - The driver reacts: hazards for `bumpHazard` (4 s) or `hazardSeconds` (12 s, held while you are still down nearby), braking hard to a stop, and a slight swerve away.
  - Above `crashKmh` the bike also spills.
  - Other traffic: `passPlan` checks each vehicle against the wreck, the rider (`crashObstacles` from crash.js) and stopped hazard vehicles. It picks a passing line on the road with room, creeping at `passKmh` (22), or stops short if there is no room.
  - Hazard lamps are a new instanced part per type, with the colour set per instance (HDR amber at night).
  - The old "clear traffic within 90 m after a respawn" is removed.
- **The spill (crash.js):**
  - **Wreck:** slides with friction `slideFriction` 0.5 g on asphalt and `slideFrictionOff` 0.85 g off it, after the impact, capped at `slideMaxSpeed` 20 m/s. It spins (`spinMax`, `spinDecay`), falls to `fallLean` on its side (raised so it lies on the ground), and hops after a hard frontal hit (`hopSpeed`). It bounces off shapes, vehicles, the barrier lines and the soft barrier. Sparks come from the side it lies on (`sparkRate`), with dust off-road and the scrape loop level following its speed.
  - **Rider:** leaves the bike with its world transform. He is thrown along the post-impact velocity, spread sideways away from the hit (`riderSide`) and up (`riderLaunch`), capped at `riderMaxSpeed`, and collides with shapes, vehicles and the strip. Sequence:
    - airborne in a `tuck`;
    - rolling (`riderFriction`);
    - settling onto his back (`lie`; the roll finishes at an angle ≡ 3π/2);
    - `lieSeconds`;
    - sitting up over `sitUpSeconds` (`sitUp`).
  - **Slow motion:** `slowMo` 0.32 for `slowMoSeconds` (0.6 s of real time), then easing back over `slowMoRamp`. The world dt is scaled in `main.js`; the countdown runs in real time, as before.
  - **Audio:** `impact` crunch, `engineCut` sputter, then the scrape loop. Engine sound is off while crashed and restarts with `engineStart` on remount.
- **No respawn:**
  - Once the bike has stopped and the rider is sitting, "Press E to get back on the bike" appears; after `autoGetUp` (4 s) it happens on its own. E pressed earlier is remembered.
  - The get-up sequence:
    - he stands (`standSeconds`);
    - he walks to the bike's side (Figure `walkTo`, `walkSpeed`..`walkSpeedMax` scaled by distance);
    - `lift`: the bike comes upright over `liftSeconds`;
    - `mount`: he is reattached to the bike body and tweened to the seat with a leg-swing arc over `mountSeconds`, in the `ride` pose.
  - The ride then continues at 0 km/h from there. The bike's final spot (`findBikeSpot`) faces along the road: where it lies if clear, else the nearest free point (rings out to 14 m) that is inside the strip and the barrier lines and clear of shapes and vehicles, else its lane at the same s. If it has to move, it shifts during the lift.
  - Crashes never fail a leg. `resetCrash()` (leg load, unload) puts the rider back at once.
- **Camera (camera.js):**
  - **Chase view:** the segment from the bike (look height) to the wanted camera position is tested against CAM shapes, inflated by `camPad`. On a hit the camera is pulled in at once (never one frame inside), down to no less than `camMinDist`, and eases back out at `camRelease`.
  - **Safety net:** if the camera point is still inside a footprint (`shapeAt`), it is pulled right in and raised `camRaise`.
  - **Crash view:** holds where the chase camera was and turns to follow crash.js's look point: the bike, then both, then the rider getting up, then the bike. It keeps a distance between `camMin` and a framing distance that grows with the bike–rider separation (capped `camMax`), keeps `camHeight` above, and follows the same collision rules. Roll eases out and the FOV goes back to base.
  - **Handoff:** the chase camera continues from the crash view's position, and its look point blends over about 1 s.
- **Animals (herd.js):**
  - Each sheep, cow, goat and camel instance is remembered with its slot in the chunk's shared instance-matrix buffer.
  - They scatter when the bike (or a sliding wreck: `player.vx/vz`) is faster than `minSpeed` and they are within `fleeDist + speed × fleePerSpeed` (max `fleeMax`) in or near its path. Each does a startled `hop`, then trots sideways and a little ahead for about `trotSeconds` at `trot` × type speed, never towards the road. It is pushed out of solid shapes, follows the terrain, faces where it goes, then stops there.
  - A `startle` cue plays (a hoof patter).
  - Contact still happening is a gentle block (`herdContact`): the bike is pushed out and loses only the closing part of its speed, with no bounce, crash or sound.
  - Only fleeing animals rewrite their matrices.
- **Effects (effects.js):**
  - Sparks are additive HDR points: white-hot → orange → red, with gravity and a bounce, blooming on High. The pool is 260 on High and 90 on Low (`sparksHigh/Low`).
  - The flash is about a tenth of a second.
  - Dust puffs use normal blending; they grow, drift up and fade.
  - Everything uses fixed typed arrays, recycling the oldest slot, and nothing is allocated per frame.
- **New tuning:** `TUNING.crash` (all of the above), `TUNING.collide` (camPad, camPullIn [unused: pull-in is immediate], camRelease, camMinDist, camRaise, camReach, shrink), `TUNING.herd`.
- **Headless sim** (`node --import ./reg.mjs collide-sim.mjs <js dir>` in the session scratchpad sim folder):
  - **Box contact:** a circle 0.3 m off the face of a box turned 30° gives depth 0.120 with the exact face normal. Contacts are found inside, but not above the roof or far away.
  - **Tunnelling:** a bike at 250 km/h at a 0.15 m pole is caught at lateral offsets 0, 0.3 and 0.5 m, with no tunnelling at 120 Hz.
  - **Camera:** the camera segment through a house gives t = 0.30; past thin poles and above the roof it gives 1. `removeOwner` leaves 0 shapes.
  - **Rules:**
    - bump: 20 km/h straight on; 40 km/h at 35°.
    - crash: 60 km/h straight on; 100 km/h at 30°; 250 km/h at 25°.
    - scrape: 100 km/h at 12°; 200 km/h at 15°; a hedge straight on at 80.
  - **Exchange:**

    | Case | Bike after (km/h) | Vehicle after (km/h) | Result |
    |---|---|---|---|
    | Rear-ending a car, 120 vs 100 | 100 | 105 | bump |
    | Into a stopped car at 50 | 1 | 13 | crash |
    | Into a stopped lorry at 50 | −11 | 2 | crash |
    | Nudging a car at 20 | 0 | 5 | bump |

  - **Slides:** the wreck slides 10 / 23 / 41 m on asphalt from 36 / 54 / 72 km/h; the rider rolls at most about 11 m.
  - The M6 handling sim is unchanged.
- **Known gaps:**
  - Untested in a browser and unheard (node --check, the three module checks and the sims only). Needs a playtest:
    - Pose angles (tuck, lie, sitUp, lift).
    - The lying bike's ground lift.
    - The crash camera framing.
    - Spark and dust sizes.
    - Hazard lamp placement.
    - Levels of the new cues.
    - Whether `crashKmh` 25 feels too strict.
  - The walk back can be long (bike and rider can end ~20–30 m apart after a fast crash; the walk speed scales up to 3 m/s).
  - Not solid:
    - Landmark collision is in place, but no landmark is near enough to register shapes.
    - Stop props (bench, tent, gate) are not solid (controls are locked at stops).
    - Terrain-carved river channels are not treated as unrecoverable: a wreck can come to rest on a bank, and the bike is stood up there.
  - Sadhguru is unchanged: he follows his lane path and never touches shapes (the stop area is kept clear), so he can't get stuck. He does not steer round a wreck lying in his lane if he is behind you (rare: he leads). Traffic does steer round.
  - Traffic motorcycles count as vehicles (their riders are never shown hurt). There are no pedestrians outside the stop moments.
  - Camera collision ignores trees (trunks only, not canopies), so the camera can pass through foliage.
  - The rider snaps upright for the first frame of the tumble (it starts from the seated transform).
  - Animals that fled stay where they stopped until their chunk is rebuilt.
