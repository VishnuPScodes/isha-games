import * as THREE from 'three';
import { TUNING } from './config.js';
import { clamp, mulberry32 } from './util.js';
import { game, gfx, world } from './state.js';
import { scene } from './scene.js';
import { laneSign, makeSample, onBridge } from './road.js';
import { blendLand, evalTerrain, landscapeAt, makeLandParams } from './terrain.js';
import { player } from './bike.js';
import { audio } from './audio.js';
import { FACTS, getFactsForLeg } from './facts.js';
import { collectFact, isCollected } from './journal.js';
import { showFactCard } from './factcard.js';
import { SOLID, addCircle, removeOwner } from './collide.js';

// ===== SECTION: FACT MARKERS (roadside soil markers) =====
// 4-6 markers per leg, spread along the ridden length, each bound to one Save Soil fact for that leg. A marker is a
// small stone cairn with a wooden post carrying a slowly turning, glowing soil emblem (a leaf over soil layers), a
// soft halo, and (High graphics only) a soft light beam that fades in from the fog distance and out when very close.
// Ride past within FM.collectLat metres (laterally) to collect: a warm chime (audio cue 'factChime'), the emblem
// sparkles and fades, the fact is saved (journal.js) and a fact card slides in (factcard.js).
//
// Flow: setupFactMarkers() once per leg in loadLeg (after buildLandmarks, so footprints are known; before the
// chunks), buildChunkFactMarkers(chunk) from buildChunkScenery for the markers in that chunk (meshes go into
// chunk.group and are disposed with it; geometry and materials are shared and never disposed per chunk),
// updateFactMarkers(dt) every frame (dt = 0 while paused), removeFactMarkers() in unloadWorld.
//
// Placement (deterministic per leg: the leg seed drives the jitter):
//   - count = clamp(round(ridden length / metresPerMarker), minCount, maxCount), one per equal span of
//     [startClear, stop - endClear], jittered within the span;
//   - s snapped to 20k + 5 m, between the roadside sign / post / warning-triangle grids;
//   - on the player's (kerb) side, edgeOffset metres beyond the road edge (off the road, inside the flat verge);
//   - never on or within bridgeMargin of a bridge (or over a river channel), inside a landmark footprint,
//     or within minSpacing of another marker; a blocked spot slides along the road in 20 m steps.
// Binding: the leg's approved facts (plus any leg: null facts spread over the legs by index), the ones not yet
// collected first, then round-robin. Replays therefore offer new facts until all of a leg's facts are known; a
// marker bound to a known fact still plays and shows its card with "Already in your journal".
const FM = {
  minCount: 4, maxCount: 6, metresPerMarker: 600,
  startClear: 150,          // no marker in the first 150 m of a leg
  endClear: 300,            // ... or in the last 300 m before the stop
  minSpacing: 140,
  bridgeMargin: 30,         // keep clear of bridge decks and their channel banks
  footprintMargin: 6,       // keep clear of landmark footprints
  edgeOffset: 1.4,          // metres beyond the road edge (road edge = width / 2 + shoulder)
  collectLat: 6.8,          // lateral distance from the marker that collects it (covers the whole near half)
  collectAlong: 2.5,        // along-road window, plus a crossing test so high speeds never skip it
  spin: 0.9,                // emblem turn rate (rad/s)
  beamHeight: 16, beamRadius: 0.5, beamNear: 10,
  beamFar: 0.85, beamFarMin: 380,   // the beam is gone at beamFar × fog.far (at least beamFarMin m); full from 55 % of that
  beamIntensity: { day: 0.6, dawn: 0.5, sunset: 0.5, night: 0.38 },
  emblemGlow: { day: 1.05, dawn: 1.3, sunset: 1.3, night: 1.8 },        // > 1 blooms on High
  halo: 2.4, haloLow: 3.2,  // halo sprite size (m); bigger on Low, which has no beam
  fadeSeconds: 1.1,
  sparks: 32,
  stone: [0x8e8a82, 0x9a968e, 0xa89276, 0xa0704f, 0x8c6a52],           // cairn stone colour per leg
};

const FMK = { markers: [], prevS: 0, assets: null, sparks: [], smp: null, lp: null, land: null, ev: null };
const EMBLEM_Y = 2.15;

// ---------- shared assets (built once, on first use) ----------
function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function drawEmblem(g, w) {
  const r = w / 2;
  g.save();
  g.beginPath(); g.arc(r, r, r * 0.94, 0, Math.PI * 2); g.closePath();
  const bg = g.createRadialGradient(r, r * 0.8, r * 0.1, r, r, r);
  bg.addColorStop(0, '#2f3a22'); bg.addColorStop(1, '#1a1a12');
  g.fillStyle = bg; g.fill();
  g.clip();
  // soil layers
  const bands = [['#a0703f', 0.62, 0.11], ['#7a4e2c', 0.74, 0.11], ['#55351f', 0.86, 0.16]];
  for (const [col, y, hh] of bands) { g.fillStyle = col; g.fillRect(0, w * y, w, w * hh); }
  // leaves and stem
  g.translate(r, w * 0.6);
  const s = w / 32;
  g.fillStyle = '#9be070';
  g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(-6.8 * s, -1.5 * s, -9.2 * s, -8.3 * s, -4.6 * s, -14.9 * s);
  g.bezierCurveTo(0.8 * s, -12.7 * s, 3.7 * s, -6.9 * s, 0, 0); g.fill();
  g.fillStyle = '#74c95a';
  g.beginPath(); g.moveTo(0.4 * s, -0.3 * s); g.bezierCurveTo(2 * s, -4.7 * s, 5.4 * s, -7.5 * s, 10.4 * s, -7.7 * s);
  g.bezierCurveTo(9.8 * s, -2.9 * s, 6 * s, -0.1 * s, 0.4 * s, -0.3 * s); g.fill();
  g.strokeStyle = '#3f7a2f'; g.lineWidth = s; g.lineCap = 'round';
  g.beginPath(); g.moveTo(0, 0.1 * s); g.quadraticCurveTo(-1.2 * s, -6 * s, -4.4 * s, -12.4 * s); g.stroke();
  g.restore();
  // glowing rim
  g.beginPath(); g.arc(r, r, r * 0.9, 0, Math.PI * 2);
  g.lineWidth = w * 0.06; g.strokeStyle = '#b8f08e'; g.stroke();
}
function radialTex(size, inner) {
  return canvasTex(size, size, (g, w) => {
    const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    gr.addColorStop(0, inner); gr.addColorStop(0.35, 'rgba(160,230,120,0.35)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, w, w);
  });
}

const BEAM_VERT = `
varying vec2 vUv;
varying float vDist;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vDist = distance(wp.xyz, cameraPosition);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const BEAM_FRAG = `
uniform vec3 uColor;
uniform float uIntensity, uNear, uFar;
varying vec2 vUv;
varying float vDist;
void main() {
  float up = pow(1.0 - vUv.y, 1.6);                       // bright at the base, gone at the top
  float edge = 0.55 + 0.45 * abs(sin(vUv.x * 6.2832 * 3.0)); // a faint ribbed shimmer around the column
  float fade = smoothstep(uNear, uNear * 3.0, vDist) * (1.0 - smoothstep(uFar * 0.55, uFar, vDist));
  gl_FragColor = vec4(uColor * (uIntensity * up * edge * fade), 1.0);
}`;

function assets() {
  if (FMK.assets) return FMK.assets;
  const A = {};
  A.stoneGeo = new THREE.DodecahedronGeometry(1, 0);
  A.postGeo = new THREE.CylinderGeometry(0.05, 0.065, 1.0, 7).translate(0, 0.5, 0);
  A.discGeo = new THREE.CircleGeometry(0.42, 28);
  A.rimGeo = new THREE.TorusGeometry(0.44, 0.03, 6, 32);
  A.beamGeo = new THREE.CylinderGeometry(FM.beamRadius, FM.beamRadius * 0.7, FM.beamHeight, 16, 1, true).translate(0, FM.beamHeight / 2, 0);
  A.stoneMat = new THREE.MeshLambertMaterial({ color: FM.stone[0], flatShading: true });
  A.postMat = new THREE.MeshLambertMaterial({ color: 0x6b4a2e });
  A.emblemTex = canvasTex(256, 256, drawEmblem);
  A.emblemTex.anisotropy = 4;
  A.emblemMat = new THREE.MeshBasicMaterial({ map: A.emblemTex, transparent: true, side: THREE.DoubleSide });
  A.rimMat = new THREE.MeshBasicMaterial({ color: 0xa8e07f });
  A.haloMat = new THREE.SpriteMaterial({
    map: radialTex(64, 'rgba(230,255,200,1)'), color: 0xc8f0a0, blending: THREE.AdditiveBlending,
    depthWrite: false, transparent: true, fog: false,
  });
  A.beamMat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(0.72, 1.0, 0.5) }, uIntensity: { value: 0.5 },
      uNear: { value: FM.beamNear }, uFar: { value: 420 },
    },
    vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
  A.sparkTex = radialTex(32, 'rgba(255,255,230,1)');
  FMK.assets = A;
  return A;
}

// pooled sparkle bursts (two, used in turn; markers are far apart so one is usually enough)
function sparkPool() {
  if (FMK.sparks.length) return FMK.sparks;
  const A = assets();
  for (let i = 0; i < 2; i++) {
    const n = FM.sparks, pos = new Float32Array(n * 3), vel = new Float32Array(n * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      size: 0.22, map: A.sparkTex, color: 0xdaf5b0, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, sizeAttenuation: true, fog: false,
    });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.visible = false;
    pts.name = 'factSparks';
    FMK.sparks.push({ pts, pos, vel, t: -1, m: null });
  }
  return FMK.sparks;
}

// ---------- per leg ----------
function setupFactMarkers() {
  removeFactMarkers();
  const road = world.road, leg = world.leg, li = world.legIndex;
  if (!road || !leg) return;
  if (!FMK.smp) { FMK.smp = makeSample(); FMK.lp = makeLandParams(); FMK.land = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null }; FMK.ev = { h: 0, d: 0, s: 0, lat: 0, roadY: 0, river: 0 }; }
  const A = assets();
  A.stoneMat.color.setHex(FM.stone[li] ?? FM.stone[0]);
  const tod = leg.timeOfDay;
  A.beamMat.uniforms.uIntensity.value = FM.beamIntensity[tod] ?? 0.5;
  A.emblemMat.color.setScalar(FM.emblemGlow[tod] ?? 1);
  A.rimMat.color.setRGB(0.66, 0.88, 0.5).multiplyScalar(FM.emblemGlow[tod] ?? 1);
  for (const sp of sparkPool()) { if (!sp.pts.parent) scene.add(sp.pts); sp.pts.visible = false; sp.t = -1; sp.m = null; }

  // fact pool: this leg's facts plus the leg: null ones assigned to this leg by index; not yet collected first
  const pool = getFactsForLeg(li);
  let ni = 0;
  for (const f of FACTS) if (f.approved && f.leg === null) { if (ni % 5 === li) pool.push(f); ni++; }
  if (!pool.length) return;
  const fresh = pool.filter((f) => !isCollected(f.id)), known = pool.filter((f) => isCollected(f.id));
  const order = fresh.concat(known);

  const a = FM.startClear, b = road.length - FM.endClear;
  if (b - a < 100) return;
  const n = clamp(Math.round((b - a) / FM.metresPerMarker), FM.minCount, FM.maxCount);
  const span = (b - a) / n, rng = mulberry32(((leg.seed * 2654435761) ^ 0x5017) >>> 0);
  const ks = laneSign(), R = TUNING.road, lat = ks * (R.width / 2 + R.shoulder + FM.edgeOffset);
  const placed = [];
  for (let k = 0; k < n; k++) {
    const target = a + span * (k + 0.5 + (rng() - 0.5) * 0.5);
    const s = findSpot(target, a, b, span * 0.45, lat, placed);
    if (s === null) continue;
    placed.push(s);
  }
  for (let k = 0; k < placed.length; k++) {
    const s = placed[k];
    road.sample(s, FMK.smp);
    const S = FMK.smp;
    FMK.markers.push({
      s, lat, x: S.x + S.rx * lat, y: S.y - 0.05, z: S.z + S.rz * lat, yaw: S.theta,
      fact: order[k % order.length], done: false, obj: null, emblem: null, beam: null, halo: null,
    });
  }
  FMK.prevS = -Infinity;
}

function spotOk(s, lat, a, b, placed) {
  if (s < a || s > b) return false;
  if (onBridge(s, FM.bridgeMargin)) return false;
  for (let i = 0; i < placed.length; i++) if (Math.abs(placed[i] - s) < FM.minSpacing) return false;
  const S = FMK.smp;
  world.road.sample(s, S);
  const x = S.x + S.rx * lat, z = S.z + S.rz * lat;
  const fps = world.footprints;
  for (let i = 0; i < fps.length; i++) {
    const f = fps[i], dx = x - f.x, dz = z - f.z, rr = f.r + FM.footprintMargin;
    if (dx * dx + dz * dz < rr * rr) return false;
  }
  blendLand(landscapeAt(s, FMK.land), FMK.lp);
  evalTerrain(x, z, s, FMK.lp, FMK.ev);
  return !(FMK.ev.river > 0.02);
}
// nearest valid s to target on the 20k + 5 grid, searching outwards up to maxShift
function findSpot(target, a, b, maxShift, lat, placed) {
  const base = Math.round((target - 5) / 20) * 20 + 5;
  for (let d = 0; d <= maxShift; d += 20) {
    if (spotOk(base + d, lat, a, b, placed)) return base + d;
    if (d > 0 && spotOk(base - d, lat, a, b, placed)) return base - d;
  }
  return null;
}

// ---------- per chunk (called from buildChunkScenery) ----------
function shared(mesh) { mesh.userData.sharedGeometry = true; return mesh; }
function buildChunkFactMarkers(chunk) {
  const ms = FMK.markers;
  if (!ms.length) return;
  const A = assets();
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i];
    if (m.s < chunk.s0 || m.s >= chunk.s1) continue;
    const g = new THREE.Group();
    g.name = 'factMarker';
    g.position.set(m.x, m.y, m.z);
    g.rotation.y = m.yaw;
    const stones = [[0, 0.22, 0, 0.56, 0.32, 0.5, 0.3], [0.04, 0.6, -0.02, 0.42, 0.25, 0.38, 1.1], [-0.02, 0.9, 0.03, 0.3, 0.19, 0.27, 2.0]];
    for (const [x, y, z, sx, sy, sz, ry] of stones) {
      const st = shared(new THREE.Mesh(A.stoneGeo, A.stoneMat));
      st.position.set(x, y, z); st.scale.set(sx, sy, sz); st.rotation.set(0.2, ry, 0.1);
      st.castShadow = !gfx.low; st.receiveShadow = true;
      g.add(st);
    }
    const post = shared(new THREE.Mesh(A.postGeo, A.postMat));
    post.position.y = 0.95; post.castShadow = !gfx.low;
    g.add(post);
    const emblem = new THREE.Group();
    emblem.position.y = EMBLEM_Y;
    emblem.add(shared(new THREE.Mesh(A.discGeo, A.emblemMat)), shared(new THREE.Mesh(A.rimGeo, A.rimMat)));
    emblem.rotation.y = m.s * 0.37;                // not all in phase
    const halo = new THREE.Sprite(A.haloMat);
    halo.position.y = EMBLEM_Y;
    const beam = shared(new THREE.Mesh(A.beamGeo, A.beamMat));
    beam.position.y = 0.2;
    beam.renderOrder = 2;
    g.add(emblem, halo, beam);
    const live = !m.done;
    emblem.visible = halo.visible = live;
    beam.visible = live && !gfx.low;
    chunk.group.add(g);
    // solid world: the cairn and its post are solid (removed with the chunk)
    if (!chunk.colShapes) { chunk.colShapes = []; chunk.disposers.push(() => removeOwner(chunk)); }
    addCircle(chunk, m.x, m.z, 0.5, m.y - 0.2, m.y + 1.3, SOLID);
    m.obj = g; m.emblem = emblem; m.halo = halo; m.beam = beam;
    chunk.disposers.push(() => { if (m.obj === g) { m.obj = null; m.emblem = m.halo = m.beam = null; } });
  }
}

// ---------- per frame ----------
function collect(m) {
  m.done = true;
  const isNew = collectFact(m.fact.id);
  audio.cue?.('factChime');
  showFactCard(m.fact, isNew ? null : { note: 'Already in your journal' });
  if (!m.obj) return;
  const pool = sparkPool();
  const sp = pool[0].t < 0 ? pool[0] : pool[1].t < 0 ? pool[1] : (pool[0].t > pool[1].t ? pool[0] : pool[1]);
  if (sp.m && sp.m !== m) finishFade(sp.m);
  sp.t = 0; sp.m = m;
  const n = FM.sparks, p = sp.pos, v = sp.vel;
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, up = 0.6 + Math.random() * 2.2, out = 0.6 + Math.random() * 1.6;
    p[i * 3] = 0; p[i * 3 + 1] = 0; p[i * 3 + 2] = 0;
    v[i * 3] = Math.cos(a) * out; v[i * 3 + 1] = up; v[i * 3 + 2] = Math.sin(a) * out;
  }
  sp.pts.geometry.attributes.position.needsUpdate = true;
  sp.pts.position.set(m.x, m.y + EMBLEM_Y, m.z);
  sp.pts.material.opacity = 1;
  sp.pts.visible = true;
}
function finishFade(m) {
  if (m.emblem) { m.emblem.visible = false; m.emblem.scale.setScalar(1); }
  if (m.halo) m.halo.visible = false;
  if (m.beam) { m.beam.visible = false; m.beam.scale.set(1, 1, 1); }
}

function updateFactMarkers(dt) {
  const ms = FMK.markers;
  if (!ms.length || !world.road) return;
  const A = FMK.assets;
  if (A) A.beamMat.uniforms.uFar.value = Math.max(FM.beamFarMin, scene.fog ? scene.fog.far * FM.beamFar : 600);
  const haloSize = gfx.low ? FM.haloLow : FM.halo;
  for (let i = 0; i < ms.length; i++) {
    const m = ms[i];
    if (!m.obj || m.done) continue;
    m.emblem.rotation.y += FM.spin * dt;
    m.beam.visible = !gfx.low;
    m.halo.scale.set(haloSize, haloSize, 1);
  }
  if (dt <= 0) return;

  // collection: riding past within collectLat
  const s = player.s, ps = FMK.prevS;
  const canCollect = (game.state === 'riding' || game.state === 'waiting') && !player.crashed && !game.paused;
  if (canCollect) {
    const jumped = !(Math.abs(s - ps) < 60);       // leg start or respawn: no crossing test this frame
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      if (m.done) continue;
      const near = Math.abs(s - m.s) < FM.collectAlong;
      const crossed = !jumped && (ps - m.s) * (s - m.s) <= 0;
      if ((near || crossed) && Math.abs(player.lat - m.lat) < FM.collectLat) collect(m);
    }
  }
  FMK.prevS = s;

  // sparkle + fade
  const pool = FMK.sparks;
  for (let k = 0; k < pool.length; k++) {
    const sp = pool[k];
    if (sp.t < 0) continue;
    sp.t += dt;
    const T = FM.fadeSeconds, u = Math.min(1, sp.t / T), m = sp.m;
    const p = sp.pos, v = sp.vel, n = FM.sparks, drag = Math.exp(-1.6 * dt);
    for (let i = 0; i < n; i++) {
      const j = i * 3;
      v[j] *= drag; v[j + 2] *= drag; v[j + 1] = v[j + 1] * drag - 1.2 * dt;
      p[j] += v[j] * dt; p[j + 1] += v[j + 1] * dt; p[j + 2] += v[j + 2] * dt;
    }
    sp.pts.geometry.attributes.position.needsUpdate = true;
    sp.pts.material.opacity = 1 - u * u;
    if (m && m.obj) {
      const sc = (1 + 0.6 * u) * (1 - u * u);
      m.emblem.scale.setScalar(Math.max(0.001, sc));
      m.emblem.rotation.y += FM.spin * 5 * dt;
      m.halo.scale.set(haloSize * (1 + 1.5 * u) * (1 - u), haloSize * (1 + 1.5 * u) * (1 - u), 1);
      m.beam.scale.set(Math.max(0.001, (1 - u) * (1 - u)), 1, Math.max(0.001, (1 - u) * (1 - u)));
    }
    if (u >= 1) {
      if (m) finishFade(m);
      sp.t = -1; sp.m = null; sp.pts.visible = false;
    }
  }
}

function removeFactMarkers() {
  FMK.markers.length = 0;                          // their meshes go with the chunks (disposeAllChunks)
  for (const sp of FMK.sparks) { sp.t = -1; sp.m = null; sp.pts.visible = false; }
}

// Read-only view for later features (e.g. a Journal hint "2 markers left on this leg").
function getLegMarkers() { return FMK.markers; }

export { FM as FACT_MARKER_TUNING, buildChunkFactMarkers, getLegMarkers, removeFactMarkers, setupFactMarkers, updateFactMarkers };
