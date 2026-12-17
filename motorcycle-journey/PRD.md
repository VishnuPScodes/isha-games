# The Motorcycle Journey — 30-minute edition

A desktop-browser 3D game: the player rides behind a lead rider from London to the Isha Yoga Center, inspired by the 2022 Journey to Save Soil. The player should finish feeling they shared a journey with him, not that they raced.

**Build:** one self-contained `index.html` (Three.js from CDN, no build step, no downloaded assets). Everything (road, terrain, bikes, riders, sound) is generated in code. Game pages don't link to an "All games" hub.

## Length
About 25–30 minutes: ~18 min riding (5 legs, 18 ridden km at 70–90 km/h) + ~8 min at stops.

## Route and stops
Starts at Parliament Square, London. Odometer shows story km (leg progress × leg story km); total ~13,400 km.

| # | Stop | Ridden km | Story km | Landscape on the way | Moment (~1.5 min) |
|---|---|---|---|---|---|
| 1 | Greenwich, London | 2 | 10 | English city → park | Meet the lead rider; first photo (tutorial) |
| 2 | Lake Lucerne | 3 | 1,900 | Farmland → Alps, snow peaks, lake | Sit together on a bench; short subtitle line |
| 3 | Cappadocia | 4 | 3,800 | Alps → dry hills, rock chimneys | Dawn balloons rising; photo |
| 4 | Wadi Rum | 4 | 3,700 | Desert, red sand (night) | Campfire under stars; short conversation |
| 5 | Isha Yoga Center | 5 | 4,000 | Indian forest, ghat road, Velliangiri hills | Ride in together, photo album, credits |

Between legs 1→2 and 3→4, and 4→5: a 5-second text card for the sea crossings ("Ferry across the North Sea", "Sea link to Aqaba", "Ship from Muscat to Jamnagar").

4 landscape kits (city/farmland, alpine, desert, Indian forest) blend gradually over 300 m. Time of day per leg: day, day, dawn, night, sunset.

## Lead rider
The player rides with Sadhguru (shown by name in HUD, subtitles and titles). Generated figure in helmet and riding gear, seen mostly from behind. All dialogue is placeholder text in one JS object at the top of the file.

Pacing: keeps 40–150 m ahead; eases to 75% speed if player is 150–400 m behind; doesn't wait beyond 400 m. Brakes and leans in corners.

## The 60-second rule (only way to fail)
He parks at the stop; a 60 s countdown starts. Player must be within 15 m at under 10 km/h. Miss it → "He rode on without you" → leg restarts. Crashes never fail: fade and restart on the road at 30 km/h.

## Bike
Arcade handling: 0–100 in ~4 s, top 160 km/h, gentler steering at speed, lean up to 45° (θ = atan(v²/gr)). Follows terrain height. Off-road slows the bike. One chase camera.

Controls: W/↑ accelerate, S/↓ brake, A/D/←/→ steer, Space hard brake, P photo, Esc pause.

## HUD
Speed (bottom right), journey bar with story km and next stop (top), gap to lead rider in metres, countdown while he waits. No minimap.

## Sound
Web Audio: engine tone following speed, wind noise rising with speed, quiet ambience per landscape.

## Photos
P hides HUD and captures; photos kept in memory and shown in the final album; each downloadable as PNG.

## Save
localStorage stores the last completed stop; menu offers Continue / Start over.

## Out of scope
Traffic, fuel, rain, minimap, extra cameras, mouse steering, hairpin challenge, extra stops.

## 3D models (optional drop-ins)
The game loads each file below from `models/` if present (GLTFLoader), otherwise uses a generated fallback built from primitives. Missing files never break the game. Each model is normalised on load (auto-scaled to a target size, grounded at y=0, facing +Z) with per-model overrides in a `MODEL_CONFIG` object at the top of the file (scale, rotationY, yOffset). Credits for any CC-BY model go in `ATTRIBUTION.md`.

| File | What | Target size | Suggested free source |
|---|---|---|---|
| `bike.glb` | Large touring motorcycle, no logos | 2.5 m long | Sketchfab (CC-BY / CC0) |
| `rider.glb` | Rider in helmet and riding gear, rigged, with sit/idle/walk animations if possible | 1.75 m tall | Quaternius, Mixamo-free alternatives |
| `lead_rider.glb` | Same, bearded under helmet, different colour gear (falls back to `rider.glb`) | 1.75 m | Quaternius |
| `tree_broadleaf.glb` | English/Indian broadleaf tree | 10 m | Quaternius, Kenney |
| `tree_pine.glb` | Alpine conifer | 14 m | Quaternius, Kenney |
| `tree_palm.glb` | Palm | 9 m | Quaternius |
| `rock.glb` | Rock / boulder | 3 m | Poly Haven, Kenney |
| `house_english.glb` | Brick terrace / cottage | 8 m | Kenney, Quaternius |
| `house_alpine.glb` | Chalet | 9 m | Quaternius |
| `fairy_chimney.glb` | Cappadocia rock chimney | 15 m | Sketchfab |
| `balloon.glb` | Hot-air balloon | 20 m | Sketchfab, Quaternius |
| `tent.glb` | Desert camp tent | 4 m | Kenney, Quaternius |
| `campfire.glb` | Campfire | 1 m | Kenney, Quaternius |
| `bench.glb` | Park bench | 1.8 m | Kenney |
| `isha_gate.glb` | Entrance gate (generic, no branding until approved) | 8 m | generated fallback is fine |
