import * as THREE from 'three';
import { MODEL_CONFIG, TUNING } from './config.js';
import { damp, smoothstep, wrapAngle } from './util.js';
import { world } from './state.js';
import { scene } from './scene.js';
import { getModel } from './models.js';
import { laneLateral, makeSample } from './road.js';
import { roadInfo, terrainHeight } from './terrain.js';
import { initRide, kickSusp, resetRide, roadBump, stepRide, stepSusp } from './handling.js';
import { onRoadPatch } from './textures.js';
import { audio } from './audio.js';
import { barrierAt } from './roadside.js';
// Solid world and visible crashes
import { SOFT, SOLID, classifyHit, contactCircle } from './collide.js';
import { resetCrash, startCrash, updateCrash } from './crash.js';
import { emitDust, emitSparks } from './effects.js';
import { herdContact } from './herd.js';

// ===== SECTION: BIKE =====
// Arcade bike: player state, handling, off-road friction, soft barrier, collisions, unit assembly.
// Solid world: after moving, the bike (two circles along its heading) is pushed out of roadside lines (barrier map),
// solid shapes (collide.js: buildings, trunks, poles, rocks, walls, landmarks, cairns) and animals (herd.js, a gentle
// block). Every hit goes through hitSurface(): the closing speed and angle decide between a scrape (glancing: slides
// along, slowed, sparks), a bump (a thump and a rebound: the bike rolls back / aside, player.kvx / kvz) and a crash
// (crash.js: a visible spill, then getting back on; no fade, no respawn). Vehicles: traffic.js (momentum exchange).
// M6: the riding model itself (longitudinal, lean-led steering, grip, suspension) is in handling.js; this file
// feeds it the controls and the surface under the wheels, moves the bike, and draws the suspension on the model.
// Sadhguru's bike is an earthy "Save Soil green", so it reads clearly apart from the player's (red / black on the
// loaded model, blue on the generated one).
const LEAD_PAINT = 0x2f6b3a;
const LEAD_PAINT_TUNE = {
  colour: 0x2f6b3a,       // the main red of the paint texture maps exactly to this (other shades keep their luminance ratio)
  flake: 0x5d9a66,        // lighter metallic flake speckle
  flakeAmount: 0.22,      // share of the flake colour on a flake texel (fades out with distance to avoid shimmer)
  flakeScale: 700,        // flake cells per texture width
  metalness: 0.42, roughness: 0.3,   // painted texels only (metallic paint under the env map)
  minShare: 0.12,         // a textured material is "the paint" if at least this share of its texels is red paint
};
// Body paint for a loaded bike model (its 'moto_body' material has no texture).
const MODEL_PAINT = { player: 0x1d3557, lead: 0xe9e6df };
function paintModelBody(root, hex) {
  root.traverse((o) => {
    if (!o.isMesh || !o.material || o.material.name !== 'moto_body') return;
    o.material = o.material.clone();
    o.material.color.setHex(hex);
  });
}

// Lead bike (loaded model): its red bodywork is in a textured material (bike.glb: 'base_mesh', a red / black atlas).
// Any textured standard material whose base-colour map is mostly saturated red gets a clone with a hue-selective
// shader: red-paint texels are remapped to LEAD_PAINT_TUNE.colour at their own relative luminance (shading baked in
// the texture survives), with a faint metallic flake; black, chrome, tyres and lights are untouched. Returns false if
// no such material exists (a future bike.glb), and the caller tints 'moto_body' instead.
const RED_PAINT_GLSL = `
float leadPaintMask(vec3 c) {
  float mx = max(c.r, max(c.g, c.b));
  float sat = (c.r - max(c.g, c.b)) / max(c.r, 1e-4);      // 1 for pure red, low for orange, grey, white
  return step(mx, c.r) * smoothstep(0.55, 0.8, sat) * smoothstep(0.012, 0.05, c.r);
}
float leadFlake(vec2 uv) { return fract(sin(dot(floor(uv), vec2(12.9898, 78.233))) * 43758.5453); }
`;
function redPaintShare(tex) {
  const img = tex && tex.image;
  if (!img || !(img.width > 0) || typeof document === 'undefined') return 0;
  try {
    const n = 48, cv = document.createElement('canvas');
    cv.width = n; cv.height = n;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, n, n);
    const d = g.getImageData(0, 0, n, n).data;
    let red = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], mx = Math.max(d[i + 1], d[i + 2]);
      if (r > 40 && (r - mx) / r > 0.65) red++;
    }
    return red / (n * n);
  } catch (e) { return 0; }   // unreadable image: treat as not paint
}
function refLuminance(hexR, hexG, hexB) {   // linear luminance of an sRGB 0..255 colour
  const c = new THREE.Color().setRGB(hexR / 255, hexG / 255, hexB / 255, THREE.SRGBColorSpace);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}
const _leadPaintMats = new Map();            // source material uuid -> recoloured clone (shared by lead units)
function leadPaintMaterial(src) {
  let m = _leadPaintMats.get(src.uuid);
  if (m) return m;
  const T = LEAD_PAINT_TUNE;
  m = src.clone();
  m.name = `${src.name}_lead`;
  const paint = new THREE.Color(T.colour), flake = new THREE.Color(T.flake);   // linear (ColorManagement)
  const uniforms = {
    uLeadPaint: { value: paint }, uLeadFlake: { value: flake }, uLeadFlakeAmt: { value: T.flakeAmount },
    uLeadFlakeScale: { value: T.flakeScale }, uLeadRefLum: { value: refLuminance(178, 0, 0) },   // bike.glb's main body red
    uLeadMetal: { value: T.metalness }, uLeadRough: { value: T.roughness },
  };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
uniform vec3 uLeadPaint; uniform vec3 uLeadFlake; uniform float uLeadFlakeAmt; uniform float uLeadFlakeScale;
uniform float uLeadRefLum; uniform float uLeadMetal; uniform float uLeadRough;
${RED_PAINT_GLSL}`)
      .replace('#include <map_fragment>', `float leadMask = 0.0;
#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  leadMask = leadPaintMask( sampledDiffuseColor.rgb );
  if ( leadMask > 0.0 ) {
    float lum = dot( sampledDiffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
    vec3 green = uLeadPaint * clamp( lum / uLeadRefLum, 0.0, 1.6 );
    vec2 fuv = vMapUv * uLeadFlakeScale;
    float fade = 1.0 - smoothstep( 0.35, 1.0, max( fwidth( fuv.x ), fwidth( fuv.y ) ) );
    float fl = step( 0.82, leadFlake( fuv ) ) * uLeadFlakeAmt * fade;
    green = mix( green, uLeadFlake * ( 0.6 + lum * 4.0 ), fl );
    sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, green, leadMask );
  }
  diffuseColor *= sampledDiffuseColor;
#endif`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
  metalnessFactor = mix( metalnessFactor, uLeadMetal, leadMask );
  roughnessFactor = mix( roughnessFactor, uLeadRough, leadMask );`);
  };
  m.customProgramCacheKey = () => 'leadPaint1';
  _leadPaintMats.set(src.uuid, m);
  return m;
}
function paintLeadModel(root) {
  let found = false;
  root.traverse((o) => {
    if (!o.isMesh || Array.isArray(o.material)) return;
    const src = o.material;
    if (!src || !src.isMeshStandardMaterial || !src.map) return;
    if (_leadPaintMats.has(src.uuid)) { o.material = _leadPaintMats.get(src.uuid); found = true; return; }
    if (src.userData.leadPaintShare === undefined) src.userData.leadPaintShare = redPaintShare(src.map);
    if (src.userData.leadPaintShare < LEAD_PAINT_TUNE.minShare) return;
    o.material = leadPaintMaterial(src);
    found = true;
  });
  return found;
}
const input = { throttle: 0, brake: false, hardBrake: false, steer: 0 };   // filled by GAME FLOW (readInput)

const player = {
  unit: null,
  x: 0, y: 0, z: 0, heading: 0, v: 0, steer: 0, lean: 0, pitch: 0,
  s: 0, lat: 0, offroad: 0, yawRate: 0, wheelAngle: 0,
  crashed: false,           // a spill in progress (crash.js drives the bike and the rider meanwhile)
  controlsLocked: false,
  kvx: 0, kvz: 0,           // knock velocity (m/s, world): a rebound from a bump, dying away (TUNING.crash.knockFriction)
  vx: 0, vz: 0,             // world velocity this step (for animals, traffic and effects)
  scrapeT: 0, hitCool: 0,   // scraping along something (s left), cooldown for bump effects
  // M6 riding model state (handling.js initRide / stepRide): lagged throttle and ramped brakes, roll rate, achieved
  // accelerations, grip use (> 1 = running wide), outward slide, drawn rear step-out, squeal level, gearbox, suspension
  thr: 0, brk: 0, hard: 0, leanV: 0, aLong: 0, aLat: 0, gripUse: 0, slipLat: 0, slideYaw: 0, slideYawV: 0,
  squeal: 0, engBrake: 0, rideT: 0, drive: null, susp: null,
  rumble: 0, rough: 0,      // surface under the bike for the sound: on the rumble bars, on a patch / kerb / shoulder
};
const _ctl = { throttle: 0, brake: false, hard: false, steer: 0, locked: false };
const _surf = { grip: 1, offW: 0 };
const _bump = { offW: 0, rumble: 0, patch: 0 };
const _town = { key: NaN, town: false };
const _ps = makeSample();
let headlight = null;

const _tintCache = new Map();
function tintPaint(root, hex) {
  root.traverse((o) => {
    if (!o.isMesh || !o.userData.paint) return;
    const key = `${o.material.uuid}_${hex}`;
    let m = _tintCache.get(key);
    if (!m) { m = o.material.clone(); m.color.setHex(hex); _tintCache.set(key, m); }
    o.material = m;
  });
}

// A bike + rider unit (used for the player and the lead rider). Origin on the ground between the wheels.
function createUnit(isLead) {
  const group = new THREE.Group();
  group.name = isLead ? 'lead_unit' : 'player_unit';
  group.rotation.order = 'YXZ';     // yaw, then pitch, then lean (roll)
  const body = new THREE.Group();   // M6: suspension heave / pitch over the wheels; holds the bike and the rider
  body.name = 'suspended_body';
  group.add(body);
  const bike = getModel('bike');
  if (isLead && !bike.userData.fromFile) tintPaint(bike, LEAD_PAINT);
  if (bike.userData.fromFile) {
    // lead: recolour the red textured bodywork green; with no red paint texture, tint moto_body green instead
    const leadTextured = isLead && paintLeadModel(bike);
    paintModelBody(bike, isLead ? (leadTextured ? MODEL_PAINT.lead : LEAD_PAINT) : MODEL_PAINT.player);
  }
  body.add(bike);
  const riderName = isLead ? 'lead_rider' : 'rider';
  const rider = getModel(riderName);
  const seat = MODEL_CONFIG.bike.seat;
  rider.position.set(seat.x, seat.y, seat.z);
  if (rider.userData.fromFile) {
    const m = MODEL_CONFIG[riderName].mount || MODEL_CONFIG.rider.mount;
    rider.position.x += m.x; rider.position.y += m.y; rider.position.z += m.z;
  }
  body.add(rider);
  group.traverse((o) => {
    if (o.isMesh) { o.castShadow = true; o.userData.sharedGeometry = true; }
  });
  const unit = { group, body, bike, rider, parts: rigUnit(group, bike) };
  group.visible = false;
  scene.add(group);
  return unit;
}

// M6: find wheel and fork nodes in any bike model (generated: userData.wheel / fork_* names; GLB: names such as
// wheel_F, tyre, rim, fork, furca). Wheels spin about the bike's lateral axis through their own centre and stay on
// the ground while the body moves on its suspension; forks take part of the wheel's travel (lower legs / sliders all
// of it), so they look compressed. A model whose nodes were merged has no parts: then only the whole body moves.
const WHEEL_RE = /wheel|tyre|tire|(^|[^a-z])rim([^a-z]|$)/i, FORK_RE = /fork|furca/i, FORK_LOWER_RE = /lower|slider|caliper|fender|mudguard/i;
function rigUnit(group, bike) {
  const S = TUNING.bike.susp, parts = [];
  group.updateMatrixWorld(true);              // the unit sits at the origin, so world space = body space here
  const box = new THREE.Box3(), size = new THREE.Vector3(), centre = new THREE.Vector3(), inv = new THREE.Matrix4();
  const add = (o, kind) => {
    box.setFromObject(o);
    if (box.isEmpty()) return false;
    box.getSize(size); box.getCenter(centre);
    if (kind === 'wheel' && (size.z > 1.3 || size.y > 1.3)) return false;   // a group holding both wheels: look inside
    const parent = o.parent;
    const m3 = new THREE.Matrix3().setFromMatrix4(inv.copy(parent.matrixWorld).invert());   // body vector -> parent-local
    parts.push({
      obj: o, kind, front: centre.z > (S.frontZ + S.rearZ) / 2,
      c: centre.clone(),                                       // centre in body space
      cLocal: parent.worldToLocal(centre.clone()),             // centre in the parent's space
      axis: new THREE.Vector3(1, 0, 0).applyMatrix3(m3).normalize(),
      m3, pos0: o.position.clone(), quat0: o.quaternion.clone(),
      follow: kind === 'wheel' ? S.wheelFollow : kind === 'lower' ? 1 : S.forkFollow,
    });
    return true;
  };
  (function walk(o) {
    for (const c of o.children) {
      const nm = c.name || '';
      if ((c.userData.wheel || WHEEL_RE.test(nm)) && add(c, 'wheel')) continue;
      if (FORK_RE.test(nm) && add(c, FORK_LOWER_RE.test(nm) ? 'lower' : 'fork')) continue;
      walk(c);
    }
  })(bike);
  return parts;
}

function setupHeadlight(unit) {
  headlight = new THREE.SpotLight(0xfff1d0, 0, 150, 0.5, 0.5, 1.6);
  headlight.position.set(0, 1.05, 0.95);
  headlight.target.position.set(0, 0, 24);
  headlight.castShadow = false;
  headlight.visible = false;
  unit.body.add(headlight, headlight.target);     // M6: the beam dips with the suspension
}
function setHeadlight(on) {
  if (!headlight) return;
  headlight.visible = on;
  headlight.intensity = on ? TUNING.lights.headlightIntensity : 0;
}

// su (optional): suspension state from handling.js (h heave m, p pitch rad nose up, uf / ur road bump under the
// front / rear wheel). The body pitches about (0, pivotY, 0) and heaves; rigged wheels stay on the road.
const _q = new THREE.Quaternion(), _d = new THREE.Vector3(), _w = new THREE.Vector3();
function syncUnit(unit, x, y, z, heading, pitch, lean, wheelAngle, su) {
  const g = unit.group;
  g.position.set(x, y, z);
  g.rotation.set(-pitch, heading, -lean);   // +lean = leaning left; +pitch = nose up
  const S = TUNING.bike.susp, py = S.pivotY;
  const h = su ? su.h : 0, a = su ? -su.p : 0;          // a = rotation.x of the body (nose up = negative)
  const ca = Math.cos(a), sa = Math.sin(a);
  const bx = 0, by = py - py * ca + h, bz = -py * sa;   // body offset: pitch about the pivot, then heave
  unit.body.position.set(bx, by, bz);
  unit.body.rotation.set(a, 0, 0);
  const parts = unit.parts;
  for (let i = 0; i < parts.length; i++) {
    const pt = parts[i], o = pt.obj;
    // where the part's centre should be in unit space: on its own road bump, not carried by the body
    const u = su ? (pt.front ? su.uf : su.ur) : 0;
    _w.set(pt.c.x - bx, pt.c.y + u - by, pt.c.z - bz);
    // back into body space (inverse pitch), minus where the body would carry it = travel to undo
    _d.set(0, _w.y * ca + _w.z * sa - pt.c.y, -_w.y * sa + _w.z * ca - pt.c.z).multiplyScalar(pt.follow).applyMatrix3(pt.m3);
    if (pt.kind === 'wheel') {
      _q.setFromAxisAngle(pt.axis, wheelAngle);
      o.quaternion.copy(_q).multiply(pt.quat0);
      o.position.copy(pt.pos0).sub(pt.cLocal).applyQuaternion(_q).add(pt.cLocal).add(_d);
    } else {
      o.position.copy(pt.pos0).add(_d);
    }
  }
}

function resetPlayerOnRoad(s, speed) {
  const road = world.road;
  road.sample(s, _ps);
  const lane = laneLateral();
  player.x = _ps.x + _ps.rx * lane;
  player.z = _ps.z + _ps.rz * lane;
  player.y = _ps.y + 0.03;
  player.heading = _ps.theta;
  player.v = speed;
  player.steer = 0; player.lean = 0; player.yawRate = 0;
  player.pitch = Math.atan(_ps.grade);
  player.s = s; player.lat = lane; player.offroad = 0;
  resetCrash();
  player.crashed = false;
  player.kvx = 0; player.kvz = 0; player.vx = 0; player.vz = 0; player.scrapeT = 0; player.hitCool = 0;
  if (!player.drive) initRide(player); else resetRide(player);
  player.rumble = 0; player.rough = 0; _town.key = NaN;
}

function updatePlayer(dt) {
  if (player.crashed) { updateCrash(dt); return; }
  if (player.hitCool > 0) player.hitCool -= dt;
  if (player.scrapeT > 0) { player.scrapeT -= dt; if (player.scrapeT <= 0) { audio.scrape = 0; audio.cue?.('scrape', false); } }
  const B = TUNING.bike, R = TUNING.road, S = B.susp, road = world.road;
  const hw = R.width / 2, roadEdge = hw + R.shoulder;

  // surface under the bike (from the last step's position): grip and drag for the riding model
  const absLat0 = Math.abs(player.lat), s0 = player.s;
  const offW = smoothstep(roadEdge, roadEdge + 2.5, absLat0);
  const shoulderW = smoothstep(hw - 0.05, hw + 0.4, absLat0) * (1 - offW);
  player.offroad = offW;
  _surf.grip = 1 - shoulderW * (1 - B.shoulderGrip) - offW * (1 - B.offroadGrip);
  _surf.offW = offW;
  _ctl.throttle = input.throttle; _ctl.brake = input.brake; _ctl.hard = input.hardBrake;
  _ctl.steer = input.steer; _ctl.locked = player.controlsLocked;
  stepRide(player, _ctl, _surf, dt);           // speed, lean, yaw rate, slide, gearbox (handling.js)

  const v = player.v;
  player.heading = wrapAngle(player.heading + player.yawRate * dt);
  const fh = Math.sin(player.heading), ch = Math.cos(player.heading);
  // forward motion, plus the outward slide when over the grip limit (right = (-cos h, sin h))
  player.x += fh * v * dt - ch * player.slipLat * dt;
  player.z += ch * v * dt + fh * player.slipLat * dt;
  // a rebound from a bump (rolling back / aside), dying away
  const kv = Math.hypot(player.kvx, player.kvz);
  if (kv > 0) {
    player.x += player.kvx * dt; player.z += player.kvz * dt;
    const k = Math.max(0, kv - TUNING.crash.knockFriction * dt) / kv;
    player.kvx *= k; player.kvz *= k;
  }

  // relation to the road
  player.s = road.project(player.x, player.z, player.s, _ps);
  if ((player.s <= road.sMin + 0.01 && _ps.along < 0) || (player.s >= road.sMax - 0.01 && _ps.along > 0)) {
    player.x -= _ps.tx * _ps.along;          // end of the road: hold the bike
    player.z -= _ps.tz * _ps.along;
    player.v *= 0.5;
  }
  let lat = _ps.lat;
  // M5 roadside lines (roadside.js): crash barriers, walls and bridge parapets are hard, hedges soft. Held on the
  // line; the hit itself goes through the same rules as everything else (hitSurface).
  {
    const side = lat >= 0 ? 1 : -1, br = barrierAt(player.s, side), lim = br.lat - 0.45;
    if (br.lat < Infinity && Math.abs(lat) > lim && Math.abs(player.lat) <= lim + 0.6) {
      const ox = _ps.x + _ps.rx * side * Math.abs(lat), oz = _ps.z + _ps.rz * side * Math.abs(lat);
      player.x = _ps.x + _ps.rx * side * lim;
      player.z = _ps.z + _ps.rz * side * lim;
      lat = side * lim;
      const kind = hitSurface(-side * _ps.rx, -side * _ps.rz, !br.hard, ox, player.y + 0.5, oz, dt);
      if (kind === 'crash') { player.lat = lat; return; }
    }
  }
  // solid shapes (collide.js) and animals (herd.js): push the two bike circles out, then react to the hit
  if (resolveShapes(dt)) { player.lat = lat; return; }
  if (_pushed) { player.s = road.project(player.x, player.z, player.s, _ps); lat = _ps.lat; }
  const bar = B.barrier;
  if (Math.abs(lat) > bar) {
    // soft (invisible) barrier at the edge of the playable strip: hold on the line, scrub speed, turn the bike back
    // along the road. Never a crash.
    const sg = Math.sign(lat);
    player.x = _ps.x + _ps.rx * sg * bar;
    player.z = _ps.z + _ps.rz * sg * bar;
    lat = sg * bar;
    const rel = wrapAngle(player.heading - _ps.theta);
    const latVel = -player.v * Math.sin(rel);
    if (latVel * sg > 0) {
      const targetH = Math.abs(rel) < Math.PI / 2 ? _ps.theta : _ps.theta + Math.PI;
      player.heading = wrapAngle(player.heading + wrapAngle(targetH - player.heading) * damp(4, dt));
      player.v *= 1 - damp(2.5, dt);
      player.slipLat = 0;
    }
    const kn = player.kvx * _ps.rx * sg + player.kvz * _ps.rz * sg;
    if (kn > 0) { player.kvx -= kn * _ps.rx * sg; player.kvz -= kn * _ps.rz * sg; }
  }
  player.lat = lat;

  // height and pitch follow the surface
  const absLat = Math.abs(lat);
  if (absLat <= roadEdge) player.y = _ps.y + 0.03 * (1 - smoothstep(R.width / 2, roadEdge, absLat));
  else player.y = terrainHeight(player.x, player.z, player.s);
  let tp;
  if (absLat <= roadEdge + 2) {
    tp = Math.atan(_ps.grade * Math.cos(wrapAngle(player.heading - _ps.theta)));
  } else {
    const fx = Math.sin(player.heading) * 1.2, fz = Math.cos(player.heading) * 1.2;
    const hf = terrainHeight(player.x + fx, player.z + fz, player.s);
    const hb = terrainHeight(player.x - fx, player.z - fz, player.s);
    tp = Math.atan2(hf - hb, 2.4);
  }
  const pitch0 = player.pitch;
  player.pitch += (tp - player.pitch) * damp(12, dt);
  // vertical path acceleration: v × pitch rate (+ in a dip: compresses; - over a crest: extends)
  const aVert = dt > 0 ? player.v * (player.pitch - pitch0) / dt : 0;

  // M6 suspension: road roughness under each wheel, kerb strikes and bridge joints
  updateSurface(absLat, hw, roadEdge, offW, shoulderW);
  const su = player.susp, sp = Math.abs(player.v);
  const uf = roadBump(player.s + S.frontZ, lat, _bump), ur = roadBump(player.s + S.rearZ, lat, _bump);
  if (_town.town && sp > 2 && (absLat0 <= roadEdge) !== (absLat <= roadEdge)) kickSusp(su, S.kerbKick * Math.min(1, sp / 12), 1);
  const bs = world.bridges;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    if ((s0 < b.sA) !== (player.s < b.sA) || (s0 < b.sB) !== (player.s < b.sB)) kickSusp(su, S.jointKick * Math.min(1, sp / 20), 1);
  }
  stepSusp(su, player.aLong, aVert, player.lean, uf, ur, dt);
  if (su.thump > 0) audio.cue('thump', su.thump);
  player.wheelAngle = (player.wheelAngle + (v / B.wheelRadius) * dt) % (Math.PI * 2);
  player.vx = fh * player.v - ch * player.slipLat + player.kvx;
  player.vz = ch * player.v + fh * player.slipLat + player.kvz;
}

// What the wheels are on (for the suspension input and the tyre sound): rumble bars over the edge lines on rural
// roads, kerbs in towns (roadInfo, cached every 10 m), patched repairs (textures.js), the gravel shoulder.
function updateSurface(absLat, hw, roadEdge, offW, shoulderW) {
  const s = player.s, key = Math.floor(s / 10);
  if (key !== _town.key) { _town.key = key; _town.town = roadInfo(key * 10 + 5).town > 0.5; }
  let onBridge = false;
  const bs = world.bridges;
  for (let i = 0; i < bs.length; i++) if (s > bs[i].sA && s < bs[i].sB) { onBridge = true; break; }
  const rumble = !_town.town && !onBridge && absLat > hw - 0.35 && absLat < hw + 0.4 ? 1 : 0;
  const patch = absLat < hw - 0.2 && onRoadPatch(s, player.lat) ? 1 : 0;
  _bump.offW = Math.max(offW, shoulderW * 0.25);
  _bump.rumble = rumble;
  _bump.patch = patch;
  player.rumble = rumble;
  player.rough = Math.max(patch * 0.6, shoulderW * 0.7, _town.town && absLat > roadEdge ? 0.8 : 0);
}

// ---------- hits ----------
// World velocity of the bike right now (forward speed, the outward slide and any rebound).
const _vel = { x: 0, z: 0 };
function playerVelocity(out = _vel) {
  const fh = Math.sin(player.heading), ch = Math.cos(player.heading);
  out.x = fh * player.v - ch * player.slipLat + player.kvx;
  out.z = ch * player.v + fh * player.slipLat + player.kvz;
  return out;
}
// Give the bike a new world velocity: what points along its heading becomes its speed (never backwards: the
// handling model doesn't roll back), the rest becomes a rebound that dies away (rolling back / pushed aside).
function setPlayerVelocity(vx, vz) {
  const fh = Math.sin(player.heading), ch = Math.cos(player.heading);
  const f = Math.max(0, vx * fh + vz * ch);
  player.v = f;
  player.slipLat = 0;
  player.kvx = vx - fh * f; player.kvz = vz - ch * f;
}

// The bike touches a surface with normal (nx, nz) (pointing back at the bike) at contact point (px, py, pz).
// Returns 'none' | 'scrape' | 'bump' | 'crash' (TUNING.crash rules, collide.js classifyHit).
function hitSurface(nx, nz, soft, px, py, pz, dt) {
  const C = TUNING.crash;
  const vl = playerVelocity();
  const vn = vl.x * nx + vl.z * nz, speed = Math.hypot(vl.x, vl.z), closing = -vn;
  const kind = classifyHit(closing, speed, soft);
  if (kind === 'none') return kind;
  if (kind === 'scrape') {
    // slide along the surface: lose the part going into it, turn along it, slowed while rubbing
    let tx = vl.x - vn * nx, tz = vl.z - vn * nz;
    const tl = Math.hypot(tx, tz);
    const fh = Math.sin(player.heading), ch = Math.cos(player.heading);
    if (tl > 0.5 && tx * fh + tz * ch > 0) {
      const th = Math.atan2(tx, tz);
      player.heading = wrapAngle(player.heading + wrapAngle(th - player.heading) * damp(14, dt));
    }
    const fresh = player.scrapeT <= 0;
    const ns = Math.max(0, tl * (fresh ? 1 - C.scrapeLoss : 1) - C.scrapeDrag * (soft ? 0.6 : 1) * dt);
    if (tl > 1e-4) { tx *= ns / tl; tz *= ns / tl; }
    setPlayerVelocity(tx, tz);
    player.scrapeT = 0.15;
    if (!soft) {
      audio.scrape = Math.min(1, ns / 14);
      if (fresh) audio.cue?.('scrape', true);
      if (ns > 3) emitSparks(px, py, pz, tx, tz, ns * 0.35 + 1, Math.max(1, Math.round(C.sparkRate * 0.6 * (ns / 20) * dt + Math.random() * 0.7)), player.y);
      if (fresh && closing > 2) audio.cue?.('thump', 0.6);
    } else if (ns > 4 && Math.random() < dt * 6) {
      emitDust(px, py - 0.2, pz, 1, 1.1, 0.32, 0.42, 0.22);                // a hedge: leaves and dust, no sparks
    }
    return kind;
  }
  if (kind === 'bump') {
    const e = C.bumpRestitution;
    setPlayerVelocity(vl.x - (1 + e) * vn * nx, vl.z - (1 + e) * vn * nz);
    if (player.hitCool <= 0) {
      player.hitCool = 0.35;
      audio.cue?.('thump', 0.6 + closing / 6);
      emitSparks(px, py, pz, nx, nz, 2 + closing * 0.4, Math.round(4 + closing * 2), player.y);
      emitDust(px, player.y + 0.2, pz, 1, 1.2);
      if (closing > 3) audio.cue?.('impact', Math.min(0.45, closing / 20));
    }
    return kind;
  }
  // crash: the bike bounces off (restitution), loses some of its slide along the surface, and goes down
  const e = C.crashRestitution;
  const vx = (vl.x - (1 + e) * vn * nx) * 0.8, vz = (vl.z - (1 + e) * vn * nz) * 0.8;
  startCrash({ vx, vz, preVx: vl.x, preVz: vl.z, nx, nz, px, py, pz, closing, kind: 'object' });
  return kind;
}

// Push the bike out of solid shapes (two circles along the heading, two passes) and react to the first hit; soft
// shapes (garden hedges) only slow it; animals block gently. Returns true if the bike crashed.
const _cc = { hit: false, nx: 0, nz: 0, depth: 0, shape: null }, _best = { nx: 0, nz: 0, depth: 0, cx: 0, cz: 0 };
let _pushed = false;
function resolveShapes(dt) {
  const C = TUNING.crash, r = C.bikeRadius, H = C.bikeHalf;
  _pushed = false;
  for (let pass = 0; pass < 2; pass++) {
    const fh = Math.sin(player.heading), ch = Math.cos(player.heading);
    _best.depth = 0;
    for (let k = -1; k <= 1; k += 2) {
      const cx = player.x + fh * H * k, cz = player.z + ch * H * k;
      if (contactCircle(cx, cz, r, player.y, 1.3, SOLID, _cc) && _cc.depth > _best.depth) {
        _best.depth = _cc.depth; _best.nx = _cc.nx; _best.nz = _cc.nz; _best.cx = cx; _best.cz = cz;
      }
    }
    if (_best.depth <= 0) break;
    player.x += _best.nx * _best.depth; player.z += _best.nz * _best.depth;
    _pushed = true;
    if (pass === 0) {
      const kind = hitSurface(_best.nx, _best.nz, false, _best.cx - _best.nx * r, player.y + 0.45, _best.cz - _best.nz * r, dt);
      if (kind === 'crash') return true;
    }
  }
  // garden hedges and the like: passable, but they drag
  if (contactCircle(player.x, player.z, r, player.y, 1.3, SOFT, _cc) && player.v > 1) {
    player.v = Math.max(0, player.v - C.scrapeDrag * 0.8 * dt);
    if (Math.random() < dt * 5) emitDust(player.x, player.y + 0.4, player.z, 1, 1.0, 0.3, 0.4, 0.2);
  }
  // animals: never hit, gently blocked (they normally scatter long before; herd.js)
  {
    const fh = Math.sin(player.heading), ch = Math.cos(player.heading);
    for (let k = -1; k <= 1; k += 2) {
      const cx = player.x + fh * H * k, cz = player.z + ch * H * k;
      if (!herdContact(cx, cz, r, _cc)) continue;
      player.x += _cc.nx * _cc.depth; player.z += _cc.nz * _cc.depth;
      _pushed = true;
      const vl = playerVelocity(), vn = vl.x * _cc.nx + vl.z * _cc.nz;
      if (vn < 0) setPlayerVelocity(vl.x - vn * _cc.nx, vl.z - vn * _cc.nz);
    }
  }
  return false;
}

export { createUnit, input, player, playerVelocity, resetPlayerOnRoad, setHeadlight, setPlayerVelocity, setupHeadlight, syncUnit, updatePlayer };
