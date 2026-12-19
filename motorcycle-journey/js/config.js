import * as THREE from 'three';
import { hexToLinear } from './util.js';

// ===== SECTION: CONFIG =====
// Everything a designer may want to tweak lives here: legs, dialogue, tuning, models, look.

// Landscape kits (M2). A kit is the full look of a region: ground palette (3 tones mixed by noise), verge,
// rock and shrub colours, foliage tint, scenery densities (per hectare, before the distance ramp and
// clustering), building style, roadside lines, far-mountain backdrop and atmosphere tint.
// trees: relative weights of the tree types. treeLine: metres above the road where trees stop.
// houses: { type: model name, density /ha (clustered into villages), terrace: 0..1 terraced rows along the road,
//           walls: wall colours picked per house }. fence: { type: 'fence' | 'wall' | 'parapet' | null, amount 0..1 }.
// poles: 0..1 chance of a telegraph pole every 45 m on the far side. far: distant ridge backdrop
// (height m, colour, sharp 0 rolling..1 jagged, mesa 0..1 flat tops, snow 0..1).
// atmo: fogTint / skyTint mixed into the time-of-day colours (scaled down at night), fogFar multiplies fog range.
// M5 fields: shape = road character { curve: curvature ×, wave: bend wavelength × (small = tight, alternating bends,
// large = long sweeps), roll: × the leg's hillAmp, rollB: extra rolling-hill amplitude (m, ~800 m waves), climb: m per km };
// traffic: vehicles per km (both directions); guard: 0..1 crash barriers on bends and drops; nearHedge: 0..1 hedges /
// stone walls close to the road; animals: { type, alt, density per ha in grazing fields / open land };
// farm: 0..1 barns, sheds and hay bales in farmland; mix: vehicle-type weights.
const KITS = {
  temperate: {
    palette: [0x6e9a47, 0x567e38, 0x95ab60], verge: 0x7d8e60, rock: 0x86837a, shrub: 0x4d7232, foliage: 0xffffff, autumn: 1,
    trees: { broadleaf: 1, pine: 0.1, palm: 0 }, treeDensity: 6, cluster: 0.55, treeLine: 99999,
    rocks: 0.25, rockScale: [0.35, 0.9], shrubs: 1.5,
    houses: { type: 'house_english', density: 0.1, terrace: 0, walls: [0x9a4f3c, 0xa85d43, 0x8c4a37, 0xe6dcc4, 0xcdbf9f] },
    chimneys: 0, fence: { type: 'wall', amount: 0.45 }, poles: 0.7,
    far: { height: 70, color: 0x7b93a4, sharp: 0.1, mesa: 0, snow: 0 },
    atmo: { fogTint: 0xc4d1db, fogMix: 0.3, fogFar: 0.95, skyTint: 0x8fb4d8, skyMix: 0.2 },
    shape: { curve: 1, wave: 1, roll: 1, rollB: 6, climb: 0 }, traffic: 7, guard: 0, nearHedge: 0.5,
    animals: { type: 'sheep', alt: 'cow', density: 0.5 }, farm: 0.5,
    mix: { car: 0.62, van: 0.16, truck: 0.08, bus: 0.08, moto: 0.06 },
  },
  alpine: {
    palette: [0x5f9045, 0x47763a, 0x8ca45e], verge: 0x6d8f53, rock: 0x7f7c76, shrub: 0x46683a, foliage: 0xe2ece6, autumn: 0,
    trees: { broadleaf: 0.18, pine: 1, palm: 0 }, treeDensity: 12.5, cluster: 0.75, treeLine: 125,
    rocks: 1.8, rockScale: [0.4, 1.6], shrubs: 1.2,
    houses: { type: 'house_alpine', density: 0.1, terrace: 0, walls: [0x8a5a35, 0x7a4c2c, 0x9c6a40, 0x6e4528] },
    chimneys: 0, fence: { type: 'fence', amount: 0.4 }, poles: 0.4,
    far: { height: 430, color: 0x6d7d92, sharp: 0.85, mesa: 0, snow: 1 },
    atmo: { fogTint: 0xcfdfee, fogMix: 0.3, fogFar: 1.05, skyTint: 0x5d98da, skyMix: 0.35 },
    shape: { curve: 1.35, wave: 0.6, roll: 1.2, rollB: 4, climb: 22 }, traffic: 3.5, guard: 0.7, nearHedge: 0,
    animals: { type: 'cow', alt: 'sheep', density: 0.35 }, farm: 0.3,
    mix: { car: 0.66, van: 0.14, truck: 0.07, bus: 0.05, moto: 0.08 },
  },
  desert: {
    palette: [0xc2a878, 0xab8d61, 0xd6c296], verge: 0xa58e62, rock: 0xcab58f, shrub: 0x8a8a55, foliage: 0xf0e4b4, autumn: 0,
    trees: { broadleaf: 0.35, pine: 0, palm: 0.08 }, treeDensity: 0.5, cluster: 0.8, treeLine: 99999,
    rocks: 2.2, rockScale: [0.5, 2.2], shrubs: 3.5,
    houses: { type: 'house_english', density: 0.03, terrace: 0, walls: [0xd8c4a0, 0xcbb38a, 0xe2d2b2] },
    chimneys: 0.9, fence: { type: null, amount: 0 }, poles: 0.35,
    far: { height: 150, color: 0xb09676, sharp: 0.3, mesa: 0.5, snow: 0 },
    atmo: { fogTint: 0xe2cfae, fogMix: 0.35, fogFar: 1.0, skyTint: 0xb8c4cc, skyMix: 0.2 },
    shape: { curve: 0.75, wave: 2.2, roll: 0.7, rollB: 3, climb: 0 }, traffic: 1.4, guard: 0.15, nearHedge: 0,
    animals: { type: 'goat', alt: 'goat', density: 0.25 }, farm: 0,
    mix: { car: 0.5, van: 0.1, truck: 0.3, bus: 0.05, moto: 0.05 },
  },
  forest: {
    palette: [0x4b7a2e, 0x3a6426, 0x7b7238], verge: 0x9a5a36, rock: 0x726d5f, shrub: 0x3f6a2a, foliage: 0xd8f0cc, autumn: 0,
    trees: { broadleaf: 1, pine: 0, palm: 0.3 }, treeDensity: 16, cluster: 0.5, treeLine: 99999,
    rocks: 0.8, rockScale: [0.4, 1.4], shrubs: 5,
    houses: { type: 'house_indian', density: 0.08, terrace: 0, walls: [0xf2ede0, 0xe8c26a, 0x9fc4d8, 0xe8a8a0, 0xcfe0a8, 0xf0e2c8] },
    chimneys: 0, fence: { type: 'parapet', amount: 0.25 }, poles: 0.75,
    far: { height: 300, color: 0x557570, sharp: 0.45, mesa: 0, snow: 0 },
    atmo: { fogTint: 0xbccbbd, fogMix: 0.4, fogFar: 0.82, skyTint: 0x9cbccc, skyMix: 0.25 },
    shape: { curve: 1.1, wave: 0.9, roll: 1, rollB: 4, climb: 0 }, traffic: 5, guard: 0.1, nearHedge: 0,
    animals: { type: 'cow', alt: 'goat', density: 0.3 }, farm: 0.1,
    mix: { car: 0.34, van: 0.1, truck: 0.2, bus: 0.16, moto: 0.2 },
  },
};

// Landscapes ("looks") used by the legs. Each picks a kit and may override any kit field (objects merge
// one level deep). Terrain shape: hill / mtn = amplitude (m) of rolling hills and corridor mountains,
// dune = desert dune amplitude, fields = 0..1 farmland patchwork, snowLine = metres above the road,
// lake = 0..1 lets the leg's lake basin form (see LEGS[].lake).
const LANDSCAPES = {
  city:     { kit: 'temperate', variation: 0.08, fields: 0.0, hill: 4,  mtn: 0,   dune: 0, snowLine: 99999,
              palette: [0x6c8a4b, 0x5b7742, 0x80905f], treeDensity: 2.5, shrubs: 1, fence: { type: 'wall', amount: 0.2 }, poles: 0.2,
              houses: { density: 0.25, terrace: 0.9 }, far: { height: 25 }, atmo: { fogTint: 0xc9cdd2, fogMix: 0.4 },
              shape: { curve: 0.6, roll: 0.5, rollB: 2 }, traffic: 10, nearHedge: 0, animals: { density: 0 }, farm: 0 },
  park:     { kit: 'temperate', variation: 0.12, fields: 0.0, hill: 7,  mtn: 14,  dune: 0, snowLine: 99999,
              palette: [0x5c9640, 0x4b8236, 0x7aa552], treeDensity: 9, cluster: 0.8, fence: { type: 'fence', amount: 0.25 }, poles: 0,
              houses: { density: 0.02 }, far: { height: 40 },
              shape: { roll: 1.2, rollB: 5 }, traffic: 5, nearHedge: 0.35, animals: { density: 0.15 }, farm: 0.1 },
  farmland: { kit: 'temperate', variation: 0.10, fields: 1.0, hill: 10, mtn: 40,  dune: 0, snowLine: 99999,
              treeDensity: 4, houses: { density: 0.12 }, fence: { type: 'wall', amount: 0.3 }, poles: 0.8,
              shape: { curve: 1.05, roll: 1.3, rollB: 11 }, traffic: 6, nearHedge: 0.8, animals: { density: 0.9 }, farm: 1 },
  alpine:   { kit: 'alpine',    variation: 0.12, fields: 0.3, hill: 22, mtn: 330, dune: 0, snowLine: 150 },
  lake:     { kit: 'alpine',    variation: 0.12, fields: 0.2, hill: 12, mtn: 280, dune: 0, snowLine: 175, lake: 1,
              treeDensity: 8, treeLine: 140, houses: { density: 0.16 }, shape: { climb: -18 }, guard: 0.45 },
  dryhills: { kit: 'desert',    variation: 0.10, fields: 0.0, hill: 20, mtn: 110, dune: 0, snowLine: 99999, chimneys: 1.0,
              shape: { curve: 1.0, wave: 1.3, rollB: 6 }, guard: 0.3, traffic: 2.5, animals: { type: 'goat', density: 0.4 } },
  cappadocia: { kit: 'desert',  variation: 0.10, fields: 0.0, hill: 16, mtn: 90,  dune: 0, snowLine: 99999,
              palette: [0xcdb48a, 0xb99d72, 0xe0ccaa], chimneys: 3.2, rocks: 1.5, treeDensity: 0.7, houses: { density: 0.05 },
              shape: { curve: 0.9, wave: 1.1 }, traffic: 2.5, animals: { type: 'goat', density: 0.2 } },
  desert:   { kit: 'desert',    variation: 0.08, fields: 0.0, hill: 5,  mtn: 170, dune: 6, snowLine: 99999,
              palette: [0xb5653b, 0xc47c4a, 0x9c5232], verge: 0xa65e3a, rock: 0x93492d, shrub: 0x7a6a3a,
              chimneys: 0, rocks: 1.6, rockScale: [1.0, 4.5], shrubs: 1.2, treeDensity: 0.05, houses: { density: 0 }, poles: 0.15,
              far: { height: 230, color: 0x8f4e36, sharp: 0.2, mesa: 0.85 }, atmo: { fogTint: 0xd09a72, fogMix: 0.3 },
              shape: { curve: 0.6, wave: 2.6, rollB: 4 }, traffic: 1.2, animals: { type: 'camel', alt: 'camel', density: 0.35 } },
  jebel:    { kit: 'desert',    variation: 0.08, fields: 0.0, hill: 6,  mtn: 240, dune: 3, snowLine: 99999,
              palette: [0xb05f37, 0xc27648, 0x8f4a2c], verge: 0xa65e3a, rock: 0x8d452b, shrub: 0x7a6a3a,
              chimneys: 0, rocks: 2.4, rockScale: [1.2, 5.5], shrubs: 1.0, treeDensity: 0.03, houses: { density: 0 }, poles: 0.1,
              far: { height: 280, color: 0x8a4a33, sharp: 0.25, mesa: 0.9 }, atmo: { fogTint: 0xd09a72, fogMix: 0.3 },
              shape: { curve: 0.8, wave: 1.8 }, traffic: 0.9, animals: { type: 'camel', alt: 'camel', density: 0.2 } },
  forest:   { kit: 'forest',    variation: 0.14, fields: 0.0, hill: 12, mtn: 60,  dune: 0, snowLine: 99999, traffic: 5 },
  ghat:     { kit: 'forest',    variation: 0.14, fields: 0.0, hill: 30, mtn: 300, dune: 0, snowLine: 99999,
              verge: 0x8d5b39, treeDensity: 18, trees: { palm: 0.15 }, houses: { density: 0.02 }, fence: { type: 'parapet', amount: 0.5 },
              far: { height: 380 }, shape: { curve: 1.5, wave: 0.55, climb: 40 }, guard: 0.85, traffic: 3.5,
              animals: { type: 'goat', density: 0.2 } },
  velliangiri: { kit: 'forest', variation: 0.14, fields: 0.0, hill: 14, mtn: 160, dune: 0, snowLine: 99999,
              treeDensity: 7, trees: { broadleaf: 0.8, palm: 0.9 }, houses: { density: 0.18 }, fence: { type: 'parapet', amount: 0.2 },
              far: { height: 420, color: 0x4d6b72, sharp: 0.55 }, shape: { climb: 8 }, traffic: 4, animals: { density: 0.4 } },
};

// Time-of-day presets. sunDir points from the scene towards the sun (roads head roughly +Z).
// horizon / zenith = sky dome colours (horizon is also the base fog colour), away = horizon opposite the sun.
// glow = sun halo strength, disc = sun (or moon) disc brightness, discSize = its angular radius (rad),
// stars = star layer opacity, tint = how strongly the landscape kit tints fog and sky,
// ridgeLight / ridgeTint = brightness of the distant ridges and how much they take the horizon colour.
// M5: clouds = sky cover 0..1, cloudCol / cloudShade = lit top / shaded base colour; bloom = bloom strength (High only),
// grade = [r, g, b] colour gain, sat = saturation, contrast (post grade pass, High only). hemi/sun retuned for the
// sky environment map (standard materials now also get ambient light from the sky).
const TIME_OF_DAY = {
  day:    { sky: 0xb4cde3, zenith: 0x3f78c0, horizon: 0xb4cde3, away: 0xb9d0e2, glow: 0.35, disc: 6, discSize: 0.022, stars: 0, tint: 1,
            ridgeLight: 1, ridgeTint: 0.15, clouds: 0.42, cloudCol: 0xffffff, cloudShade: 0x8d99aa, bloom: 0.16, grade: [1.02, 1.0, 0.97], sat: 1.1, contrast: 1.06,
            fogNear: 180, fogFar: 640, hemiSky: 0xdcecff, hemiGround: 0x5b6a45, hemiIntensity: 1.02, sunColor: 0xfff2dc, sunIntensity: 3.0, sunDir: [-0.45, 0.78, 0.45], exposure: 1.0,  headlight: false },
  dawn:   { sky: 0xeab89a, zenith: 0x4c6296, horizon: 0xf0bc9a, away: 0xb8a4b8, glow: 1.0, disc: 5, discSize: 0.026, stars: 0.18, tint: 0.6,
            ridgeLight: 0.75, ridgeTint: 0.45, clouds: 0.38, cloudCol: 0xffd3b4, cloudShade: 0x6d5f78, bloom: 0.32, grade: [1.05, 0.99, 0.95], sat: 1.08, contrast: 1.05,
            fogNear: 140, fogFar: 580, hemiSky: 0xffd9bf, hemiGround: 0x4f4048, hemiIntensity: 0.82, sunColor: 0xffb27a, sunIntensity: 2.3, sunDir: [0.25, 0.22, 0.95],  exposure: 1.05, headlight: false },
  night:  { sky: 0x101a36, zenith: 0x03071a, horizon: 0x16213e, away: 0x101a34, glow: 0.12, disc: 1.6, discSize: 0.03, stars: 1, tint: 0.12,
            ridgeLight: 0.16, ridgeTint: 0.5, clouds: 0.25, cloudCol: 0x2a3352, cloudShade: 0x0b0f1e, bloom: 0.55, grade: [0.93, 0.98, 1.1], sat: 0.95, contrast: 1.04,
            fogNear: 60,  fogFar: 430, hemiSky: 0x4a5c8c, hemiGround: 0x1a1416, hemiIntensity: 0.6,  sunColor: 0xa9bcff, sunIntensity: 0.6, sunDir: [-0.3, 0.65, 0.4],  exposure: 1.15, headlight: true },
  sunset: { sky: 0xeea47a, zenith: 0x3d4f86, horizon: 0xf2a676, away: 0xb59aa8, glow: 1.2, disc: 5, discSize: 0.028, stars: 0.05, tint: 0.5,
            ridgeLight: 0.7, ridgeTint: 0.4, clouds: 0.45, cloudCol: 0xffb27c, cloudShade: 0x5a4762, bloom: 0.36, grade: [1.07, 0.99, 0.92], sat: 1.1, contrast: 1.06,
            fogNear: 140, fogFar: 580, hemiSky: 0xffd0a8, hemiGround: 0x4a3a30, hemiIntensity: 0.82, sunColor: 0xff9d5c, sunIntensity: 2.4, sunDir: [-0.2, 0.2, 0.96],  exposure: 1.0,  headlight: false },
};

// The five legs. rideKm = actual ridden length, storyKm = odometer distance it represents.
// landscapes: [{ at: metres from leg start, name: LANDSCAPES key }], blended over TUNING.terrain.landscapeBlend.
// seaCard: title of the animated sea-crossing card shown before the leg (TUNING.flow.seaCardSeconds), or null.
// lake (optional): { from: s where the basin may start, side: 'kerb' | 'far', drop: m below the lowest road point }.
//   The basin only forms where the landscape has lake > 0, so it fades in with the landscape blend.
// bridges (M5): [{ at: s of the crossing, half: half-width of the channel bed (m), bank: bank width (m), depth: below
//   the road (m), water: river (true) or dry ravine / wadi }]. The road runs straight across; terrain.js carves the channel.
// landmarks (M5): [{ kind, at: s, lat: metres right (+) / left (-) of the road, along: metres along the road (optional) }].
const LEGS = [
  { id: 'greenwich', stop: 'Greenwich, London', from: 'Parliament Square, London', rideKm: 2, storyKm: 10, seed: 1101,
    timeOfDay: 'day', driveSide: 'left', cruiseKmh: 120, seaCard: null,
    road: { curviness: 0.55, minRadius: 110, hillAmp: 6, asphalt: 0x3a3b3f, shoulder: 0x6d6a62 },
    landscapes: [{ at: 0, name: 'city' }, { at: 1250, name: 'park' }],
    bridges: [{ at: 820, half: 17, bank: 20, depth: 8, water: true }],
    landmarks: [{ kind: 'clocktower', at: 820, lat: -125, along: 52 }, { kind: 'towerbridge', at: 820, lat: 290, along: 0 }] },
  { id: 'lucerne', stop: 'Lake Lucerne', from: 'Greenwich, London', rideKm: 3, storyKm: 1900, seed: 2203,
    timeOfDay: 'day', driveSide: 'right', cruiseKmh: 140, seaCard: 'Ferry across the North Sea',
    road: { curviness: 0.65, minRadius: 90, hillAmp: 14, asphalt: 0x404146, shoulder: 0x77736a },
    landscapes: [{ at: 0, name: 'farmland' }, { at: 1000, name: 'alpine' }, { at: 2300, name: 'lake' }],
    lake: { from: 2250, side: 'kerb', drop: 1.6 },
    bridges: [{ at: 1640, half: 8, bank: 30, depth: 20, water: true }],
    landmarks: [{ kind: 'windmill', at: 470, lat: 150 }, { kind: 'windmill', at: 560, lat: 215 }, { kind: 'windmill', at: 700, lat: -175 },
      { kind: 'castle', at: 2020, lat: -265 }] },
  { id: 'cappadocia', stop: 'Cappadocia', from: 'Lake Lucerne', rideKm: 4, storyKm: 3800, seed: 3307,
    timeOfDay: 'dawn', driveSide: 'right', cruiseKmh: 140, seaCard: null,
    road: { curviness: 0.65, minRadius: 90, hillAmp: 16, asphalt: 0x45423f, shoulder: 0x9b8a6c },
    landscapes: [{ at: 0, name: 'alpine' }, { at: 1200, name: 'dryhills' }, { at: 2600, name: 'cappadocia' }],
    bridges: [{ at: 1900, half: 7, bank: 26, depth: 15, water: false }],
    landmarks: [{ kind: 'mosque', at: 3250, lat: 215 }] },
  { id: 'wadirum', stop: 'Wadi Rum', from: 'Cappadocia', rideKm: 4, storyKm: 3700, seed: 4409,
    timeOfDay: 'night', driveSide: 'right', cruiseKmh: 150, seaCard: 'Sea link to Aqaba',
    road: { curviness: 0.45, minRadius: 140, hillAmp: 8, asphalt: 0x4a4440, shoulder: 0x9a5a3a },
    landscapes: [{ at: 0, name: 'desert' }, { at: 2000, name: 'jebel' }],
    bridges: [{ at: 1350, half: 14, bank: 28, depth: 6, water: false }],
    landmarks: [{ kind: 'fort', at: 3150, lat: -190 }] },
  { id: 'isha', stop: 'Isha Yoga Center', from: 'Wadi Rum', rideKm: 5, storyKm: 4000, seed: 5511,
    timeOfDay: 'sunset', driveSide: 'left', cruiseKmh: 130, seaCard: 'Ship from Muscat to Jamnagar',
    road: { curviness: 0.9, minRadius: 60, hillAmp: 28, asphalt: 0x3e3d3c, shoulder: 0x8d5b39 },
    landscapes: [{ at: 0, name: 'forest' }, { at: 1600, name: 'ghat' }, { at: 3600, name: 'velliangiri' }],
    bridges: [{ at: 950, half: 18, bank: 18, depth: 7, water: true }, { at: 2700, half: 8, bank: 30, depth: 22, water: true }],
    landmarks: [{ kind: 'gopuram', at: 4320, lat: 150 }] },
];
const LEG_STORY_START = [];
let TOTAL_STORY_KM = 0;
for (const leg of LEGS) { LEG_STORY_START.push(TOTAL_STORY_KM); TOTAL_STORY_KM += leg.storyKm; }

// Placeholder dialogue, keyed by leg id (the stop at the end of that leg). Replace the text freely.
// Each moment plays its lines in order at fixed beats (moments.js); the comments say where each one falls.
// who: 'Sadhguru', 'You' (the player) or '' (no speaker). Extra lines are ignored, missing ones skipped.
const DIALOGUE = {
  greenwich: [
    { who: 'Sadhguru', text: 'You made it. Good.' },                                         // as he gets off his bike
    { who: 'Sadhguru', text: 'It is a long way from here. We will take it one road at a time.' },
    { who: 'Sadhguru', text: 'Look back at the city once before we go.' },                    // facing the skyline
    { who: 'Sadhguru', text: 'Keep that one. There will be more.' },                          // after the first photo
    { who: 'Sadhguru', text: 'Ride at your own pace. I will wait for you at every stop.' },  // before "ride on"
  ],
  lucerne: [
    { who: 'Sadhguru', text: 'Sit for a while. The water is in no hurry.' },                  // on the bench
  ],
  cappadocia: [
    { who: 'Sadhguru', text: 'Look. They are rising with the sun.' },                         // balloons lifting
    { who: 'Sadhguru', text: 'Mornings like this are worth the cold.' },                      // during the crane shot
  ],
  wadirum: [
    { who: 'Sadhguru', text: 'No towns for a long way. Just sand, and the sky.' },           // by the fire
    { who: 'You', text: 'I have never seen this many stars.' },
    { who: 'Sadhguru', text: 'They were always there. Tonight nothing is in the way.' },     // then they look up
  ],
  isha: [
    { who: 'Sadhguru', text: 'We are here.' },                                                // after parking
    { who: 'Sadhguru', text: 'Thank you for riding with me.' },                               // walking to the gate
    { who: 'Sadhguru', text: 'Come. Let us walk in together.' },                              // at the gate
  ],
};

// All handling and pacing numbers. Speeds in km/h where named so, otherwise SI units.
const TUNING = {
  physicsStep: 1 / 120,     // max physics sub-step (s)
  maxFrameDt: 1 / 20,       // frame dt clamp (s)
  bike: {
    topSpeedKmh: 250,
    // ---- M6 handling (handling.js). A heavy (~350 kg with rider) six-cylinder tourer: planted, not floaty. ----
    // Longitudinal
    accel: 8.2,             // traction-limited launch acceleration (m/s²) -> 0-100 km/h ≈ 3.8 s
    powerPerKg: 340,        // engine power ÷ mass (W/kg): above ~150 km/h the drive is this ÷ speed (power-limited)
    topSpeedBalance: 1.02,  // aero drag is derived so drive = drag at topSpeed × this: top speed is approached
                            // asymptotically, then the cap holds it (change power, not drag, to change the pull)
    rollDrag: 0.3,          // constant rolling resistance (m/s²)
    shiftCut: 0.45,         // drive kept while a gear changes (the gearbox is drivetrain.js, shared with audio)
    throttleLag: 0.11,      // throttle opening time constant (s): a slight lag before the pull comes in
    throttleOffLag: 0.07,   // closing time constant (s)
    engineBrake: 1.8,       // off-throttle engine braking in 6th at the rev limiter (m/s²); × gear leverage (≈3.6 in 1st)
    engineBrakeMax: 3.2,    // cap on engine braking (m/s²)
    engineBrakeKmh: [6, 22],// clutch fully engaged (engine braking on) between these speeds
    brake: 5.6,             // S / ↓ (m/s²), plus engine braking (~7-8 m/s² in total)
    hardBrake: 9.8,         // Space (m/s²): with engine braking it reaches the grip limit (grip × gravity ≈ 10.8)
    brakeRamp: 0.15,        // brakes build up over this long (s)
    autoStopDecel: 4,       // used when controls are locked at a stop
    reverseAccel: 2.5,      // S held at a standstill walks the bike backwards
    reverseMax: 2.0,        // m/s
    // Grip (friction circle: braking / drive use up lateral grip)
    grip: 1.4,              // tyre friction coefficient on asphalt
    shoulderGrip: 0.9,      // × grip on the gravel shoulder
    offroadGrip: 0.7,       // × grip fully off the road
    offroadDrag: 2.6,       // extra resistance off the asphalt (m/s²)
    offroadDragPerSpeed: 0.13, // extra × speed (1/s)
    slipGain: 0.12,         // over the limit: outward slide speed (m/s) per m/s² of missing grip (runs wide)
    slipRate: 4,            // how fast the slide builds / recovers (1/s)
    slideYawMax: 5,         // visual rear step-out cap (degrees; the wobble rides on top)
    slideYawGain: 1.1,      // degrees of step-out per m/s² of missing grip
    slideWobble: 2,         // extra wobble when well over the limit (degrees)
    slideMinKmh: 12,        // no sliding below this
    cornerGripKeep: 0.65,    // share of lateral grip always kept under braking (arcade: brake mid-corner = run wide, not straight on)
    squealFrom: 0.95,        // tyre squeal fades in from this grip use (1 = at the limit)
    // Lean-led steering: steer -> target lean -> roll spring -> yaw rate = g tan(lean) / v
    steerRate: 4.5,         // how fast the steer input ramps in (1/s)
    steerReturn: 4.5,       // how fast it centres (1/s)
    maxLeanDeg: 45,
    minTurnRadius: 6,       // tightest turn (m): caps the lean at low speed; direct steering radius when parking
    leanOmegaLow: 9.5,      // roll spring natural frequency at low speed (rad/s): quick to tip in
    leanOmegaHigh: 5.2,     // ... at high speed: heavier, a short delay to tip in and to stand back up
    leanOmegaKmh: [25, 200],// blend range for the two
    leanDamping: 0.85,      // roll damping ratio (1 = critical; a touch under for a natural settle)
    directSteerKmh: [8, 15],// below the first speed: direct (parking) steering; above the second: lean-led
    gravity: 9.81,
    barrier: 20,            // soft (invisible) barrier distance from the road centre (m): holds and turns, never crashes
    wheelRadius: 0.39,
    // Suspension (visual + feel): spring-damper on body heave and pitch. Applied to the whole model's body
    // (any GLB); wheel / fork nodes found by name are kept on the ground / compressed (bike.js rigUnit).
    susp: {
      frontZ: 0.86, rearZ: -0.84,   // axle positions along the bike (m)
      pivotY: 0.55,                 // body pitches about this height (m)
      heaveHz: 1.6, heaveDamping: 0.42,
      pitchHz: 1.35, pitchDamping: 0.5,
      dive: 0.0055,                 // nose-down pitch per m/s² of braking (rad) -> ~3° under a hard stop
      squat: 0.0035,                // nose-up pitch per m/s² of drive (rad)
      sag: 0.0028,                  // heave per m/s² of extra vertical load (dips, cornering) (m)
      maxVertAccel: 14,             // clamp on crest / dip acceleration (m/s²)
      maxHeave: 0.07, maxPitch: 0.075,
      asphalt: 0.0018,              // road roughness amplitude (m)
      swell: 0.009,                 // long gentle undulation (~37 m) amplitude (m)
      patch: 0.005,                 // patched repairs sit this proud (m)
      rumble: 0.006,                // rumble bar height (m)
      offroad: 0.035,               // gravel / grass lump amplitude (m)
      kerbKick: 0.55,               // body kick (m/s) riding over a town kerb
      jointKick: 0.22,              // body kick (m/s) on a bridge expansion joint
      thumpVel: 0.5,                // compression speed (m/s) that plays a suspension thump
      thumpCool: 0.22,              // min seconds between thumps
      wheelFollow: 1,               // detected wheel nodes: 1 = fully stay on the ground
      forkFollow: 0.55,             // detected fork nodes: share of the wheel travel (sliders /lower|slider/ use 1)
    },
  },
  // Solid world and visible crashes (collide.js, crash.js, effects.js, herd.js). No fade to black, no respawn.
  crash: {
    // hit rules (closing speed = speed into the surface / into the other vehicle)
    crashKmh: 25,           // a hit at or above this closing speed spills the bike
    scrapeAngleDeg: 20,     // glancing hits shallower than this scrape along the surface instead (no crash) ...
    scrapeMaxClosingKmh: 70,//   ... unless the closing speed is above this
    bumpRestitution: 0.25,  // bounce on a low-speed bump (0 = dead stop, 1 = full rebound)
    crashRestitution: 0.2,  // bounce of the bike off an object in a crash
    scrapeLoss: 0.05,       // share of speed lost when a scrape starts
    scrapeDrag: 6,          // m/s² while scraping along a solid surface (hedges × 0.6)
    knockFriction: 3.5,     // a rebound (bike rolling back / sideways) dies away at this rate (m/s²)
    bikeRadius: 0.42,       // the bike is two circles this big, ± bikeHalf along its heading
    bikeHalf: 0.72,
    // vehicle contact: momentum exchange with these masses (kg) and restitution
    bikeMass: 350, vehicleRestitution: 0.25,
    mass: { car: 1300, van: 2000, truck: 12000, bus: 11000, moto: 330 },
    vehicleYawKick: 0.12,   // visual yaw jolt of a shoved vehicle (rad per m/s of its velocity change), capped at 0.3
    hazardSeconds: 12,      // a vehicle you crashed into stops with its hazards on this long (a bump: bumpHazard)
    bumpHazard: 4,
    passKmh: 22,            // other traffic creeps past a crash site at this speed
    // the spill
    slideFriction: 0.5,     // sliding bike on asphalt (× g); off-road it digs in more
    slideFrictionOff: 0.85,
    slideMaxSpeed: 20,      // m/s: the wreck never slides faster than this after the impact
    spinMax: 3.2,           // initial spin of the sliding bike (rad/s)
    spinDecay: 2.4,         // rad/s²
    fallLean: 1.38,         // lying on its side (rad)
    hopSpeed: 2.2,          // a hard frontal hit bounces the bike up this fast (m/s)
    riderFriction: 0.65,    // the rider tumbling / sliding (× g)
    riderMaxSpeed: 12,      // m/s
    riderLaunch: 3.2,       // up speed of the rider leaving the bike (m/s) at full strength
    riderSide: 3,           // sideways spread of the rider away from the hit (m/s)
    slowMo: 0.32, slowMoSeconds: 0.6, slowMoRamp: 0.3,   // time scale at impact, how long, and the ease back (s)
    sparksHigh: 260, sparksLow: 90, sparkRate: 140,      // pool sizes; per second while sliding at 20 m/s
    // getting back on
    lieSeconds: 0.9, sitUpSeconds: 0.9, autoGetUp: 4,     // after both stop: prompt, and auto get-up after autoGetUp s
    standSeconds: 0.8, walkSpeed: 1.7, walkSpeedMax: 3, liftSeconds: 1.0, mountSeconds: 0.8,
    // crash camera
    camMin: 6, camMax: 12, camHeight: 2.6, camFollow: 1.6, camLook: 2.6,
  },
  collide: {
    camPad: 0.45,           // the chase camera keeps this far from walls / big shapes (m)
    camPullIn: 24, camRelease: 2.2,   // how fast the camera pulls in front of an obstacle / eases back out (1/s)
    camMinDist: 1.6,        // never closer to the look point than this
    camRaise: 1.6,          // safety net: still inside a footprint -> pull in and raise by this (m)
    camReach: 14,           // scenery further than barrier + this from the road centre gets no shapes
    shrink: 0.92,           // building boxes are this share of the model's bounds (eaves overhang the walls)
  },
  herd: {
    fleeDist: 7, fleePerSpeed: 0.45, fleeMax: 30,   // animals scatter when you come within fleeDist + speed × this (m)
    trot: 4.5, trotSeconds: 1.8, hop: 0.35,          // trot speed (m/s), how long, startled hop height (m)
    minSpeed: 2.5,          // a bike slower than this (m/s) doesn't startle them
  },
  road: {
    width: 8, shoulder: 1.2, laneOffset: 2.0,
    sampleStep: 2,          // arc-length sample spacing (m)
    rowStep: 2,             // ribbon mesh row spacing (m)
    minRadius: 60,          // absolute minimum curve radius (m)
    headingSoftDeg: 45, headingHardDeg: 64, headingRestore: 0.0006,
    prefix: 500, postfix: 700,     // extra road before the start and after the stop (m)
    chunkLength: 500, chunksAhead: 3, chunksBehind: 1,
    dashLength: 3, dashPeriod: 9,
    maxGrade: 0.09,         // M5: hard gradient limit (rise / run)
  },
  terrain: {
    grid: 5,                // lattice spacing (m)
    corridor: 480,          // terrain extends this far either side of the road (m)
    underRoad: 0.06,        // terrain sits this far below the road surface
    flatHalf: 10,           // fully road-height within this distance of the centre line (m)
    blendWidth: 16,         // then blends to natural terrain over this distance (m)
    hillStart: 14, hillFull: 110, mtnStart: 110, mtnFull: 460,
    landscapeBlend: 300,    // metres over which one landscape blends into the next
    buildBudgetMs: 4,       // per-frame time budget for chunk building
  },
  lead: {
    gapNear: 40, gapFar: 150, gapGiveUp: 400,
    slowFactor: 0.92, catchUpGain: 0.35, catchUpMax: 1.2,
    accel: 4.2, decel: 5.0,
    cornerLatAccel: 5.5, cornerDecel: 3.6, cornerLookMin: 30, cornerLookStep: 8,
    stopDecel: 2.0, arriveDistance: 220, parkLateral: 6.2,
    latSpeed: 1.2, standLean: 0.12, startDelay: 4, startS: 34,
    overtakeLatSpeed: 4.5, overtakeLook: 2.6, overtakeMargin: 90, followGap: 22,   // M5: overtaking slow traffic
  },
  stop: { waitSeconds: 60, nearDistance: 15, nearSpeedKmh: 10, missedMessageSeconds: 4.5 },
  camera: {
    distance: 6.2, distancePerSpeed: 0.035, height: 2.3, lookAhead: 5, lookHeight: 1.15,
    yawFollow: 4.5, posFollow: 9, rollFactor: 0.25, minClearance: 0.9,
    fovBase: 62, fovSpeed: 14, fovCurve: 1.3,      // M5: +14° at top speed (fovCurve > 1: most of it at high speed)
    shake: 0.014, shakeOffroad: 0.05, shakeRoll: 0.004,   // engine / wind vibration (m / rad) at top speed
    // M6 weight (all scaled by `weight`: 0 = the M5 rigid camera, 1 = default, keep ≤ 1.5 for comfort)
    weight: 1,
    pitchLook: 0.012,       // look point drops / rises per m/s² of braking / acceleration (m)
    surge: 0.035,           // camera drops back under acceleration, closes in under braking (m per m/s²)
    sway: 0.045,            // camera slides to the outside of a corner (m per m/s² of lateral acceleration)
    weightLag: 3.2,         // how quickly pitch / surge / sway follow (1/s): lower = more inertia
    maxLong: 0.35, maxSway: 0.4,   // comfort caps (m)
    rollLag: 4,             // horizon roll follows rollFactor × lean at this rate (1/s)
    jolt: 0.55,             // share of the bike body's suspension heave / pitch the camera feels
    joltRoll: 0.35,         // tiny roll from front / rear compression difference (rad per m)
    followLagSpeed: 0.35,   // position follow slows by up to this share at top speed (a tiny high-speed delay)
  },
  flow: { seaCardSeconds: 8, playerStartS: 6, legFadeIn: 0.9 },
  lights: { shadowExtent: 40, shadowMapSize: 2048, headlightIntensity: 1400, shadowBias: -0.0002, shadowNormalBias: 0.03, shadowForward: 0.45 },
  // M5
  post: { maxPixelRatio: 1.5, msaa: 4, bloomThreshold: 0.92, bloomRadius: 0.45, vignette: 0.32, speedVignette: 0.22, streaks: 0.7 },
  traffic: { pool: 20, poolLow: 11, window: 1.25, spawnAhead: [620, 1000], despawnBehind: 260, minSpacing: 38,
    accel: 2.2, brake: 7, cornerLat: 3.2, crashRelKmh: 22, passCueMinKmh: 30, townSlow: 0.65, lowDensity: 0.6 },
  roadside: { postEvery: 50, tufts: 650, tuftsLow: 220, lampEvery: 32, signEvery: 420, hedgeLat: 2.2, guardLat: 0.9,
    scrapeDrag: 6 },          // M5 hardCrashLatKmh replaced by TUNING.crash (crashKmh / scrapeAngleDeg)
  scenery: {
    edgeClear: 6,           // nothing closer than this to the road edge (m)
    maxDist: 380,           // scatter out to this distance from the road centre (m)
    nearLod: 80,            // closer than this: detailed model + shadows; beyond: low-poly, no shadows
    nearFactor: 0.2,        // density right at the clearance line, ramping to 1 over rampFull metres
    rampFull: 70,
    animalsMax: 60,         // per chunk (M5)
    batch: 40,              // candidates per build slice (chunk building is spread over frames)
    houseGap: 20,           // minimum spacing between buildings (m)
    stopClear: 45,          // keep this lateral distance clear around the stop
  },
  sky: { domeRadius: 2300, starRadius: 2200, starCount: 1800, ridgeNear: 1500, ridgeFar: 2050, ridgeBelow: 45, ridgeSegments: 360 },
  models: { loadTimeoutMs: 15000 },   // missing files fail fast (404); this only limits slow downloads
};

// Optional GLB drop-ins in models/<name>.glb. Each is normalised on load: rotated by rotationY,
// scaled so its `fit` dimension equals targetSize (× scale), centred on X/Z, grounded at y = 0 (+ yOffset).
// fit: 'height' (Y), 'length' (largest of X/Z), 'max' (largest of all).
const MODEL_CONFIG = {
  bike:           { targetSize: 2.5,  fit: 'length', scale: 1, rotationY: 0, yOffset: 0, seat: { x: 0, y: 0.92, z: -0.2 } },
  // mount: extra offset for a GLB rider relative to the bike seat (a standing model's hips are ~0.9 m up).
  rider:          { targetSize: 1.75, fit: 'height', scale: 1, rotationY: 0, yOffset: 0, mount: { x: 0, y: -0.9, z: 0.1 } },
  lead_rider:     { targetSize: 1.75, fit: 'height', scale: 1, rotationY: 0, yOffset: 0, mount: { x: 0, y: -0.9, z: 0.1 }, fallbackTo: 'rider' },
  tree_broadleaf: { targetSize: 10,   fit: 'height', scale: 1, rotationY: 0, yOffset: 0 },
  tree_pine:      { targetSize: 14,   fit: 'height', scale: 1, rotationY: 0, yOffset: 0 },
  tree_palm:      { targetSize: 9,    fit: 'height', scale: 1, rotationY: 0, yOffset: 0 },
  rock:           { targetSize: 3,    fit: 'max',    scale: 1, rotationY: 0, yOffset: 0 },
  house_english:  { targetSize: 8,    fit: 'max',    scale: 1, rotationY: 0, yOffset: 0 },
  house_alpine:   { targetSize: 9,    fit: 'max',    scale: 1, rotationY: 0, yOffset: 0 },
  fairy_chimney:  { targetSize: 15,   fit: 'height', scale: 1, rotationY: 0, yOffset: 0 },
  balloon:        { targetSize: 20,   fit: 'height', scale: 1, rotationY: 0, yOffset: 0 },
  tent:           { targetSize: 4,    fit: 'max',    scale: 1, rotationY: 0, yOffset: 0 },
  campfire:       { targetSize: 1,    fit: 'max',    scale: 1, rotationY: 0, yOffset: 0 },
  bench:          { targetSize: 1.8,  fit: 'max',    scale: 1, rotationY: 0, yOffset: 0 },
  isha_gate:      { targetSize: 8,    fit: 'max',    scale: 1, rotationY: 0, yOffset: 0 },
  house_terrace:  { targetSize: 15,   fit: 'max',    scale: 1, rotationY: 0, yOffset: 0 },
  house_indian:   { targetSize: 8,    fit: 'max',    scale: 1, rotationY: 0, yOffset: 0 },
};

const SAVE_KEY = 'mj_progress';


// Resolve every landscape against its kit once (objects merge one level deep) and precompute
// linear colours, so the per-row / per-frame blending only does arithmetic.
function resolveLandscapes() {
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  for (const key of Object.keys(LANDSCAPES)) {
    const over = LANDSCAPES[key];
    const kit = KITS[over.kit] || KITS.temperate;
    const L = { name: key, lake: 0 };
    for (const k of Object.keys(kit)) L[k] = isObj(kit[k]) ? { ...kit[k], ...(over[k] || {}) } : (over[k] ?? kit[k]);
    for (const k of Object.keys(over)) if (!(k in kit)) L[k] = over[k];
    L._pal = L.palette.map(hexToLinear);
    L._verge = hexToLinear(L.verge);
    L._rock = hexToLinear(L.rock);
    L._shrub = hexToLinear(L.shrub);
    L._foliage = hexToLinear(L.foliage);
    L._walls = (L.houses.walls || [0xd0c8b8]).map(hexToLinear);
    L._farCol = new THREE.Color(L.far.color);
    L._fogTint = new THREE.Color(L.atmo.fogTint);
    L._skyTint = new THREE.Color(L.atmo.skyTint);
    LANDSCAPES[key] = L;
  }
}
resolveLandscapes();

export { DIALOGUE, KITS, LANDSCAPES, LEGS, LEG_STORY_START, MODEL_CONFIG, SAVE_KEY, TIME_OF_DAY, TOTAL_STORY_KM, TUNING };
