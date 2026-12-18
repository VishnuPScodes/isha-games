import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { renderer } from './scene.js';
import { MODEL_CONFIG, TUNING } from './config.js';
import { clamp, hash2i, lerp, withTimeout } from './util.js';
import { RIG, applyRidePose } from './figures.js';

// ===== SECTION: MODELS =====
// getModel(name) returns a clone of models/<name>.glb if it loaded, otherwise a generated fallback.
// Clones share geometry and materials with the template: never dispose them per instance.
const modelTemplates = new Map();   // name -> { object, animations, fromFile, skinned }
const _matCache = new Map();

function stdMat(hex, roughness = 0.6, metalness = 0, extra = null) {
  const key = `s${hex}_${roughness}_${metalness}_${extra ? JSON.stringify(extra) : ''}`;
  let m = _matCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color: hex, roughness, metalness, ...(extra || {}) });
    _matCache.set(key, m);
  }
  return m;
}
function lamMat(hex, flat = false, extra = null) {
  const key = `l${hex}_${flat}_${extra ? JSON.stringify(extra) : ''}`;
  let m = _matCache.get(key);
  if (!m) {
    m = new THREE.MeshLambertMaterial({ color: hex, flatShading: flat, ...(extra || {}) });
    _matCache.set(key, m);
  }
  return m;
}

function addMesh(parent, geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}
function addBox(parent, w, h, d, mat, x, y, z, rx = 0, ry = 0, rz = 0) {
  return addMesh(parent, new THREE.BoxGeometry(w, h, d), mat, x, y, z, rx, ry, rz);
}
const _limbUp = new THREE.Vector3(0, 1, 0);
// A capsule (or cylinder) spanning two points: used for limbs, forks, pipes.
function addLimb(parent, a, b, radius, mat, capsule = true) {
  const va = new THREE.Vector3(a[0], a[1], a[2]), vb = new THREE.Vector3(b[0], b[1], b[2]);
  const dir = vb.clone().sub(va);
  const len = dir.length();
  const geo = capsule
    ? new THREE.CapsuleGeometry(radius, Math.max(0.001, len - radius * 2 * 0.5), 4, 10)
    : new THREE.CylinderGeometry(radius, radius, len, 10);
  const m = new THREE.Mesh(geo, mat);
  m.position.copy(va).addScaledVector(dir, 0.5);
  m.quaternion.setFromUnitVectors(_limbUp, dir.normalize());
  parent.add(m);
  return m;
}

function addRBox(parent, w, h, d, r, mat, x, y, z, rx = 0, ry = 0, rz = 0) {
  const rr = Math.min(r, w / 2, h / 2, d / 2) * 0.98;
  return addMesh(parent, new RoundedBoxGeometry(w, h, d, 2, rr), mat, x, y, z, rx, ry, rz);
}
function addEllipsoid(parent, sx, sy, sz, mat, x, y, z, seg = 16) {
  const m = addMesh(parent, new THREE.SphereGeometry(1, seg, Math.max(6, (seg * 0.6) | 0)), mat, x, y, z);
  m.scale.set(sx, sy, sz);
  return m;
}
const tintMesh = (m, mode) => { m.userData.tint = mode; return m; };

// ---- Fallback: large six-cylinder touring motorcycle, 2.5 m long, facing +Z, wheels on y = 0 ----
// Keeps the M1 anchors: wheels at z = +0.86 / -0.84 (radius 0.39), seat top ≈ y 0.93 at z -0.2,
// grips at (±0.42, 1.1, 0.5), pegs at (±0.3, 0.38, 0.05), headlight at (0, 1.05, ~1.0).
function buildBikeFallback() {
  const g = new THREE.Group();
  g.name = 'bike_fallback';
  const paint = stdMat(0x1e3552, 0.3, 0.55);
  const chrome = stdMat(0xd2d5da, 0.18, 1.0);
  const alloy = stdMat(0x9ea3aa, 0.35, 0.85);
  const metal = stdMat(0x2e3135, 0.45, 0.7);
  const rubber = stdMat(0x121212, 0.92, 0);
  const black = stdMat(0x18191b, 0.55, 0.15);
  const satin = stdMat(0x232528, 0.7, 0.2);
  const seatMat = stdMat(0x151515, 0.82, 0);
  const disc = stdMat(0xb4b8bd, 0.3, 0.9);
  const caliper = stdMat(0x6b1a14, 0.4, 0.4);
  const glass = stdMat(0xa9c0d2, 0.05, 0.1, { transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide });
  const headMat = stdMat(0xfff4d8, 0.3, 0, { emissive: 0xfff1c8, emissiveIntensity: 2.4 });
  const tailMat = stdMat(0x550000, 0.4, 0, { emissive: 0xff2010, emissiveIntensity: 1.7 });
  const amber = stdMat(0x6a3a00, 0.4, 0, { emissive: 0xff8a10, emissiveIntensity: 0.9 });
  const dash = stdMat(0x0b1114, 0.4, 0, { emissive: 0x3aa0b8, emissiveIntensity: 0.5 });
  const paintM = (m) => { m.userData.paint = true; return m; };

  // wheels (the groups spin about local X): tyre, cast 5-spoke rim, brake discs
  const tyreGeo = new THREE.TorusGeometry(0.3, 0.092, 12, 32);
  const rimGeo = new THREE.CylinderGeometry(0.212, 0.212, 0.1, 28, 1, true);
  const lipGeo = new THREE.TorusGeometry(0.212, 0.016, 6, 28);
  const hubGeo = new THREE.CylinderGeometry(0.06, 0.06, 0.16, 12);
  const spokeGeo = new THREE.BoxGeometry(0.036, 0.19, 0.03);
  const discGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.008, 28);
  const carrierGeo = new THREE.CylinderGeometry(0.095, 0.095, 0.012, 14);
  for (const [z, front] of [[0.86, true], [-0.84, false]]) {
    const w = new THREE.Group();
    w.position.set(0, 0.39, z);
    w.userData.wheel = true;
    addMesh(w, tyreGeo, rubber, 0, 0, 0, 0, Math.PI / 2, 0);
    addMesh(w, rimGeo, metal, 0, 0, 0, 0, 0, Math.PI / 2);
    for (const x of [-0.05, 0.05]) addMesh(w, lipGeo, alloy, x, 0, 0, 0, Math.PI / 2, 0);
    addMesh(w, hubGeo, alloy, 0, 0, 0, 0, 0, Math.PI / 2);
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * Math.PI * 2;
      addMesh(w, spokeGeo, alloy, 0, Math.cos(a) * 0.13, Math.sin(a) * 0.13, a, 0, 0);
    }
    for (const x of front ? [-0.075, 0.075] : [-0.07]) {
      addMesh(w, discGeo, disc, x, 0, 0, 0, 0, Math.PI / 2);
      addMesh(w, carrierGeo, metal, x * 1.04, 0, 0, 0, 0, Math.PI / 2);
    }
    g.add(w);
  }
  // calipers (fixed to the forks / swingarm, not spinning)
  // (M6: front parts that move with the wheel are named fork_* so bike.js rigUnit compresses them with the forks)
  addRBox(g, 0.045, 0.13, 0.11, 0.02, caliper, 0.095, 0.53, 0.96, 0.5, 0, 0).name = 'fork_caliper_R';
  addRBox(g, 0.045, 0.13, 0.11, 0.02, caliper, -0.095, 0.53, 0.96, 0.5, 0, 0).name = 'fork_caliper_L';
  addRBox(g, 0.045, 0.11, 0.1, 0.02, black, -0.09, 0.52, -0.92, -0.4, 0, 0);

  // front fork (chrome stanchions into black sliders), front mudguard
  for (const sx of [-1, 1]) {
    addLimb(g, [0.11 * sx, 0.39, 0.86], [0.11 * sx, 0.78, 0.71], 0.034, chrome, false).name = sx < 0 ? 'fork_lower_L' : 'fork_lower_R';
    addLimb(g, [0.11 * sx, 0.76, 0.72], [0.11 * sx, 1.02, 0.6], 0.046, black, false);
  }
  const fender = paintM(addMesh(g, new THREE.TorusGeometry(0.43, 0.055, 6, 16, Math.PI * 0.55), paint, 0, 0.39, 0.86, 0, Math.PI / 2, Math.PI * 0.3));
  fender.scale.set(1, 1, 2.1);
  fender.name = 'fork_fender';
  // rear: single-sided shaft swingarm, rear hugger
  addLimb(g, [-0.13, 0.46, -0.12], [-0.13, 0.39, -0.84], 0.055, satin, false);
  paintM(addMesh(g, new THREE.TorusGeometry(0.44, 0.05, 6, 14, Math.PI * 0.35), paint, 0, 0.39, -0.84, 0, Math.PI / 2, Math.PI * 0.45)).scale.set(1, 1, 2.2);

  // engine: wide crankcase, six-cylinder head row tilted forward, round side covers, guard bars
  addRBox(g, 0.66, 0.36, 0.56, 0.06, metal, 0, 0.55, 0.1);
  addRBox(g, 0.68, 0.13, 0.22, 0.04, alloy, 0, 0.77, 0.32, 0.5, 0, 0);
  for (let k = 0; k < 6; k++) addRBox(g, 0.085, 0.07, 0.2, 0.02, satin, -0.275 + k * 0.11, 0.86, 0.36, 0.5, 0, 0);
  for (const sx of [-1, 1]) {
    addMesh(g, new THREE.CylinderGeometry(0.12, 0.12, 0.05, 20), chrome, 0.345 * sx, 0.56, 0.06, 0, 0, Math.PI / 2);
    addLimb(g, [0.3 * sx, 0.42, 0.48], [0.47 * sx, 0.6, 0.42], 0.022, chrome, false);
    addLimb(g, [0.47 * sx, 0.6, 0.42], [0.36 * sx, 0.86, 0.46], 0.022, chrome, false);
  }
  addLimb(g, [0, 0.66, -0.5], [0, 0.98, 0.55], 0.045, black, false);   // frame spine

  // fuel tank with a raised crown
  paintM(addRBox(g, 0.46, 0.26, 0.52, 0.1, paint, 0, 1.02, 0.18));
  paintM(addEllipsoid(g, 0.22, 0.09, 0.24, paint, 0, 1.14, 0.2));
  // fairing: upper shell, lower side panels, nose, headlight cluster, integrated mirrors
  paintM(addEllipsoid(g, 0.47, 0.35, 0.4, paint, 0, 1.08, 0.66, 22));
  for (const sx of [-1, 1]) {
    paintM(addRBox(g, 0.14, 0.44, 0.62, 0.06, paint, 0.31 * sx, 0.78, 0.42, 0, 0, -0.12 * sx));
    addRBox(g, 0.05, 0.2, 0.32, 0.02, satin, 0.39 * sx, 0.7, 0.4, 0, 0, -0.12 * sx);        // vent
    paintM(addRBox(g, 0.17, 0.1, 0.15, 0.04, paint, 0.5 * sx, 1.14, 0.66));                  // mirror housing
    addRBox(g, 0.13, 0.07, 0.02, 0.01, black, 0.5 * sx, 1.14, 0.585);                         // mirror glass
    addRBox(g, 0.05, 0.03, 0.03, 0.01, amber, 0.56 * sx, 1.13, 0.735);                        // indicator
  }
  paintM(addRBox(g, 0.5, 0.2, 0.3, 0.08, paint, 0, 0.88, 0.88));
  addRBox(g, 0.44, 0.15, 0.06, 0.03, black, 0, 1.03, 1.03);
  for (const sx of [-1, 1]) addEllipsoid(g, 0.1, 0.05, 0.035, headMat, 0.12 * sx, 1.04, 1.055, 14);
  addEllipsoid(g, 0.05, 0.035, 0.03, headMat, 0, 0.96, 1.06, 12);
  addRBox(g, 0.34, 0.06, 0.04, 0.02, satin, 0, 0.84, 1.03);                                   // intake
  // tall curved windscreen, dash
  const screen = addMesh(g, new THREE.CylinderGeometry(0.5, 0.44, 0.52, 20, 1, true, -0.72, 1.44), glass, 0, 1.44, 0.42, -0.36, 0, 0);
  screen.renderOrder = 2;
  addRBox(g, 0.5, 0.1, 0.2, 0.04, satin, 0, 1.28, 0.5, -0.3, 0, 0);
  addMesh(g, new THREE.PlaneGeometry(0.3, 0.07), dash, 0, 1.31, 0.44, -1.0, Math.PI, 0);
  // handlebars, grips, levers
  for (const sx of [-1, 1]) {
    addLimb(g, [0.2 * sx, 1.14, 0.53], [0.44 * sx, 1.1, 0.49], 0.017, black, false);
    addLimb(g, [0.32 * sx, 1.1, 0.5], [0.44 * sx, 1.1, 0.49], 0.03, rubber, false);
    addLimb(g, [0.28 * sx, 1.12, 0.55], [0.42 * sx, 1.12, 0.57], 0.008, alloy, false);
  }

  // seats: wide rider seat, stepped pillion, backrest on the top box
  addRBox(g, 0.44, 0.13, 0.62, 0.06, seatMat, 0, 0.87, -0.15);
  addRBox(g, 0.4, 0.14, 0.4, 0.06, seatMat, 0, 0.97, -0.6);
  addRBox(g, 0.38, 0.26, 0.08, 0.04, seatMat, 0, 1.17, -0.8, -0.15, 0, 0);
  // side covers, tail
  paintM(addRBox(g, 0.4, 0.26, 0.6, 0.06, paint, 0, 0.72, -0.45));
  paintM(addRBox(g, 0.34, 0.16, 0.46, 0.06, paint, 0, 0.84, -0.95, 0.1, 0, 0));
  // integrated panniers and top box, with chrome strips and reflectors
  for (const sx of [-1, 1]) {
    paintM(addRBox(g, 0.27, 0.4, 0.64, 0.08, paint, 0.39 * sx, 0.7, -0.78));
    addRBox(g, 0.012, 0.03, 0.52, 0.01, chrome, 0.527 * sx, 0.76, -0.78);
    addRBox(g, 0.16, 0.05, 0.02, 0.01, tailMat, 0.39 * sx, 0.74, -1.104);
    addLimb(g, [0.26 * sx, 0.5, -0.5], [0.33 * sx, 0.5, -0.5], 0.018, metal, false);     // pillion pegs
  }
  paintM(addRBox(g, 0.52, 0.34, 0.44, 0.09, paint, 0, 1.15, -1.04));
  addRBox(g, 0.53, 0.025, 0.45, 0.01, satin, 0, 1.12, -1.04);                                 // lid seam
  addRBox(g, 0.38, 0.05, 0.02, 0.01, tailMat, 0, 1.12, -1.262);
  addRBox(g, 0.3, 0.05, 0.03, 0.01, tailMat, 0, 0.87, -1.185);
  for (const sx of [-1, 1]) addRBox(g, 0.05, 0.03, 0.03, 0.01, amber, 0.2 * sx, 0.86, -1.18);

  // exhausts: header into a big chrome silencer each side, dark tips
  for (const sx of [-1, 1]) {
    addLimb(g, [0.2 * sx, 0.62, 0.42], [0.24 * sx, 0.32, 0.24], 0.034, chrome, false);
    addLimb(g, [0.24 * sx, 0.32, 0.24], [0.28 * sx, 0.34, -0.42], 0.036, chrome, false);
    addLimb(g, [0.29 * sx, 0.35, -0.45], [0.29 * sx, 0.42, -1.02], 0.075, chrome, false);
    addLimb(g, [0.29 * sx, 0.42, -1.02], [0.29 * sx, 0.425, -1.07], 0.06, satin, false);
  }
  // rider foot pegs / boards
  addLimb(g, [-0.3, 0.38, 0.05], [0.3, 0.38, 0.05], 0.018, metal, false);
  for (const sx of [-1, 1]) addRBox(g, 0.12, 0.02, 0.2, 0.01, satin, 0.3 * sx, 0.4, 0.06);
  return g;
}

// ---- Fallback: rider rig. Origin = seat contact point (pelvis), facing +Z ----
// Player: blue-grey touring suit, full-face helmet. Sadhguru: sand-coloured jacket with brown panels,
// off-white open-face helmet and a white beard. Generic figures only.
// Built as a jointed rig (figures.js): named groups per segment, each limb hanging along its local -Y,
// so stops can pose the riders standing, seated or walking. Built in the riding pose.
function buildRiderFallback(isLead) {
  const g = new THREE.Group();
  g.name = isLead ? 'lead_rider_fallback' : 'rider_fallback';
  const jacket = stdMat(isLead ? 0xb79c6c : 0x2f4862, 0.85, 0);
  const panel = stdMat(isLead ? 0x5b4632 : 0x15191e, 0.8, 0);
  const pants = stdMat(isLead ? 0x3b3832 : 0x24272c, 0.9, 0);
  const boots = stdMat(isLead ? 0x4a3322 : 0x141414, 0.65, 0);
  const sole = stdMat(0x0d0d0d, 0.9, 0);
  const gloves = stdMat(isLead ? 0x3d2b1e : 0x1b1b1b, 0.75, 0);
  const helmet = stdMat(isLead ? 0xece8df : 0x1d2a3a, 0.25, 0.15, isLead ? { side: THREE.DoubleSide } : null);
  const visor = stdMat(0x0b0c0f, 0.06, 0.7);
  const stripe = stdMat(0xb9bec6, 0.3, 0.8);
  const reflect = stdMat(0xd8d6c4, 0.5, 0, { emissive: 0x333322, emissiveIntensity: 0.4 });
  const R = RIG;
  const joint = (parent, name, x, y, z) => {
    const j = new THREE.Group();
    j.name = 'rig_' + name;
    j.position.set(x, y, z);
    parent.add(j);
    return j;
  };

  const pelvis = joint(g, 'pelvis', 0, 0, 0);
  addRBox(pelvis, 0.36, 0.2, 0.3, 0.07, pants, 0, 0.09, 0);                            // hips
  const torso = joint(pelvis, 'torso', R.torsoBase[0], R.torsoBase[1], R.torsoBase[2]);
  addLimb(torso, [0, 0.02, 0], [0, R.torsoLen - 0.04, 0.01], 0.165, jacket);           // torso
  addRBox(torso, 0.37, 0.1, 0.3, 0.04, panel, 0, 0.06, 0.01);                          // belt / hem
  for (const sx of [-1, 1]) addRBox(torso, 0.04, 0.28, 0.22, 0.02, panel, 0.16 * sx, 0.22, 0.02);
  addBox(torso, 0.3, 0.035, 0.02, reflect, 0, 0.3, -0.16);                             // back stripe
  addRBox(torso, 0.22, 0.2, 0.06, 0.03, panel, 0, 0.22, -0.15);                        // back protector
  addMesh(torso, new THREE.TorusGeometry(0.075, 0.025, 6, 14), panel, 0, 0.42, 0.02, Math.PI / 2, 0, 0); // collar
  addLimb(torso, [0, 0.38, 0.02], [0, 0.5, 0.03], 0.06, panel);                       // neck
  for (const sx of [-1, 1]) addEllipsoid(torso, 0.085, 0.07, 0.09, panel, R.shoulder[0] * sx, R.shoulder[1] + 0.01, 0, 12);

  // head: pivot at the neck, helmet centre 0.15 above it
  const head = joint(torso, 'head', R.neck[0], R.neck[1], R.neck[2]);
  const hy = 0.15, hz = 0.02;
  if (!isLead) {
    addMesh(head, new THREE.SphereGeometry(0.165, 24, 16), helmet, 0, hy, hz);
    addRBox(head, 0.25, 0.11, 0.13, 0.05, helmet, 0, hy - 0.105, hz + 0.1);
    addEllipsoid(head, 0.14, 0.072, 0.08, visor, 0, hy + 0.005, hz + 0.1, 18);
    addMesh(head, new THREE.TorusGeometry(0.167, 0.012, 6, 28, Math.PI), stripe, 0, hy, hz, 0, Math.PI / 2, 0);
  } else {
    const skin = stdMat(0x9a6b4c, 0.75, 0);
    const beard = stdMat(0xe6e2da, 0.95, 0);
    addMesh(head, new THREE.SphereGeometry(0.168, 24, 12, 0, Math.PI * 2, 0, 1.2), helmet, 0, hy, hz);
    addMesh(head, new THREE.SphereGeometry(0.168, 24, 10, Math.PI / 2 + 0.8, Math.PI * 2 - 1.6, 1.2, 0.95), helmet, 0, hy, hz);
    addMesh(head, new THREE.TorusGeometry(0.169, 0.01, 6, 28, Math.PI), panel, 0, hy, hz, 0, Math.PI / 2, 0);
    addRBox(head, 0.24, 0.018, 0.09, 0.008, panel, 0, hy + 0.075, hz + 0.165, -0.2, 0, 0);   // short peak
    addEllipsoid(head, 0.118, 0.135, 0.115, skin, 0, hy - 0.02, hz + 0.03, 16);              // face
    addEllipsoid(head, 0.02, 0.03, 0.03, skin, 0, hy - 0.02, hz + 0.145, 8);                 // nose
    addRBox(head, 0.18, 0.035, 0.02, 0.01, visor, 0, hy + 0.012, hz + 0.14);                 // sunglasses
    addEllipsoid(head, 0.115, 0.1, 0.085, beard, 0, hy - 0.11, hz + 0.1, 14);                // beard (jaw)
    addEllipsoid(head, 0.085, 0.11, 0.065, beard, 0, hy - 0.19, hz + 0.09, 12);              // beard (flowing)
    addEllipsoid(head, 0.06, 0.016, 0.02, beard, 0, hy - 0.06, hz + 0.14, 10);               // moustache
  }

  for (const sx of [-1, 1]) {
    const k = sx > 0 ? 'L' : 'R';
    // arm
    const ua = joint(torso, 'uarm' + k, R.shoulder[0] * sx, R.shoulder[1], R.shoulder[2]);
    addLimb(ua, [0, 0, 0], [0, -R.upperArm, 0], 0.058, jacket);
    const fa = joint(ua, 'farm' + k, 0, -R.upperArm, 0);
    addEllipsoid(fa, 0.055, 0.05, 0.05, panel, 0, 0, -0.02, 10);                       // elbow pad
    addLimb(fa, [0, 0, 0], [0, -R.foreArm + 0.02, 0], 0.05, jacket);
    addLimb(fa, [0, -R.foreArm + 0.1, 0], [0, -R.foreArm, 0], 0.058, gloves, false);   // gauntlet
    const hd = joint(fa, 'hand' + k, 0, -R.foreArm, 0);
    addRBox(hd, 0.075, 0.12, 0.07, 0.03, gloves, 0, -0.06, 0);                          // glove
    // leg
    const th = joint(pelvis, 'thigh' + k, R.hip[0] * sx, R.hip[1], R.hip[2]);
    addLimb(th, [0, 0, 0], [0, -R.thigh, 0], 0.085, pants);
    addEllipsoid(th, 0.07, 0.075, 0.055, panel, 0, -R.thigh, 0.05, 10);                 // knee armour
    const sh = joint(th, 'shin' + k, 0, -R.thigh, 0);
    addLimb(sh, [0, 0, 0], [0, -R.shin, 0], 0.066, pants);
    addLimb(sh, [0, -0.14, 0], [0, -R.shin, 0], 0.074, boots, false);                   // boot shaft
    const ft = joint(sh, 'foot' + k, 0, -R.shin, 0);
    addRBox(ft, 0.12, 0.11, 0.27, 0.04, boots, 0, -0.045, 0.05);                         // boot foot
    addRBox(ft, 0.125, 0.03, 0.28, 0.01, sole, 0, -0.09, 0.05);
  }
  applyRidePose(g);
  return g;
}

// ---- Scenery fallbacks: low-poly, flat-shaded, vertex-graded. Parts carry userData.tint:
// 'mul' (instance colour multiplies: foliage), 'abs' (instance colour is the target colour: walls, rock),
// 'jit' (small brightness jitter). lod = 1 builds the cheaper far version.
function jitterGeometry(geo, amp, seed, yScale = 1) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const qx = Math.round(x * 1000), qy = Math.round(y * 1000), qz = Math.round(z * 1000);
    const h1 = hash2i(qx, qy * 7 + qz, seed) - 0.5;
    const h2 = hash2i(qy, qz * 13 + qx, seed + 1) - 0.5;
    const h3 = hash2i(qz, qx * 5 + qy, seed + 2) - 0.5;
    p.setXYZ(i, x + h1 * amp, y + h2 * amp * yScale, z + h3 * amp);
  }
  geo.computeVertexNormals();
  return geo;
}
// Bakes a vertical light gradient (plus a little noise) into vertex colours.
function shadeGeometry(geo, lo, hi, y0, y1, noise = 0, seed = 0) {
  const p = geo.attributes.position, n = p.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const t = clamp((p.getY(i) - y0) / (y1 - y0), 0, 1);
    const q = noise ? 1 + noise * (hash2i(Math.round(p.getX(i) * 100), Math.round(p.getZ(i) * 100) + Math.round(p.getY(i) * 37), seed) - 0.5) : 1;
    const v = lerp(lo, hi, t) * q;
    col[i * 3] = v; col[i * 3 + 1] = v; col[i * 3 + 2] = v;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
function fromPositions(arr) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
  geo.computeVertexNormals();
  return geo;
}
// Gable infill: triangular prism, ridge along X at height h, eaves at z = ±w/2, base at y = 0.
function gablePrism(len, w, h) {
  const L = len / 2, W = w / 2;
  return fromPositions([
    L, 0, W, L, 0, -W, L, h, 0,
    -L, 0, -W, -L, 0, W, -L, h, 0,
  ]);
}
// Hipped roof: eaves len × w at y = 0, ridge along X at height h (ridge shorter by the hip run).
function hipRoof(len, w, h) {
  const L = len / 2, W = w / 2, R = Math.max(0.1, L - W * 0.9);
  return fromPositions([
    -L, 0, W, L, 0, W, R, h, 0, -L, 0, W, R, h, 0, -R, h, 0,        // front slope
    L, 0, -W, -L, 0, -W, -R, h, 0, L, 0, -W, -R, h, 0, R, h, 0,      // back slope
    L, 0, W, L, 0, -W, R, h, 0,                                     // right hip
    -L, 0, -W, -L, 0, W, -R, h, 0,                                  // left hip
  ]);
}
// Two roof slabs over a gable. alongZ: ridge runs along Z (gable faces front), else along X.
function addSlabRoof(g, len, w, h, over, mat, y, alongZ = false) {
  const half = w / 2, ang = Math.atan2(h, half), slope = Math.hypot(half, h) + over;
  const c = Math.cos(ang), sn = Math.sin(ang), t = 0.09;
  const off = c * slope / 2 + sn * t, yy = y + h - sn * slope / 2 + c * t;
  for (const sd of [-1, 1]) {
    if (alongZ) addBox(g, slope, 0.18, len + over * 2, mat, sd * off, yy, 0, 0, 0, -sd * ang);
    else addBox(g, len + over * 2, 0.18, slope, mat, 0, yy, sd * off, sd * ang, 0, 0);
  }
}
function addRoofPrism(g, w, h, d, mat, y) {
  const m = addMesh(g, new THREE.CylinderGeometry(w / 2, w / 2, d, 3, 1), mat, 0, y, 0, -Math.PI / 2, 0, 0);
  m.scale.set(1, 1, (h / (w / 2)) * 0.6);
  return m;
}
// Window (frame, dark pane, sill) on a wall facing `face` radians (0 = +Z).
function addWindow(g, x, y, z, w, h, face, glass, frame, sill = true) {
  const wg = new THREE.Group();
  wg.position.set(x, y, z);
  wg.rotation.y = face;
  addBox(wg, w + 0.2, h + 0.2, 0.08, frame, 0, 0, 0.02);
  addBox(wg, w, h, 0.08, glass, 0, 0, 0.045);
  if (sill) addBox(wg, w + 0.35, 0.09, 0.2, frame, 0, -h / 2 - 0.12, 0.08);
  g.add(wg);
  return wg;
}

function buildTreeBroadleaf(lod = 0) {
  const g = new THREE.Group();
  const bark = lamMat(0x5b4332, true);
  addMesh(g, new THREE.CylinderGeometry(0.2, 0.42, 4.8, lod ? 5 : 7, 1).translate(0, 2.1, 0), bark);
  if (!lod) {
    addLimb(g, [0, 3.4, 0], [1.3, 5.3, 0.5], 0.13, bark, false);
    addLimb(g, [0, 3.7, 0], [-1.1, 5.4, -0.6], 0.12, bark, false);
  }
  const leaf = lamMat(0x4f7d34, true, { vertexColors: true });
  const blobs = lod
    ? [[0, 6.3, 0, 3.2], [0.8, 7.8, 0.2, 2.3]]
    : [[0, 6.2, 0, 3.0], [1.5, 7.2, 0.7, 2.3], [-1.3, 7.1, -0.8, 2.2], [0.2, 8.5, -0.1, 1.9]];
  blobs.forEach(([x, y, z, r], i) => {
    const geo = new THREE.IcosahedronGeometry(r, lod ? 0 : 1);
    jitterGeometry(geo, r * 0.3, 71 + i * 13);
    geo.scale(1, 0.86, 1).translate(x, y, z);
    shadeGeometry(geo, 0.6, 1.14, 3.5, 10.4, 0.14, 5 + i);
    tintMesh(addMesh(g, geo, leaf), 'mul');
  });
  return g;
}
function buildTreePine(lod = 0) {
  const g = new THREE.Group();
  addMesh(g, new THREE.CylinderGeometry(0.16, 0.32, 3.4, lod ? 5 : 7).translate(0, 1.4, 0), lamMat(0x4e3a2a, true));
  const needles = lamMat(0x2f5636, true, { vertexColors: true });
  const tiers = lod
    ? [[3.0, 5.4, 2.0], [2.1, 4.6, 5.4], [1.2, 3.6, 8.6]]
    : [[3.0, 5.0, 2.0], [2.45, 4.4, 4.6], [1.85, 3.8, 7.0], [1.15, 3.1, 9.2]];
  tiers.forEach(([r, h, y], i) => {
    const geo = new THREE.ConeGeometry(r, h, lod ? 6 : 9, lod ? 1 : 2);
    if (!lod) jitterGeometry(geo, r * 0.14, 31 + i * 7, 0.4);
    geo.translate(0, y + h / 2, 0);
    shadeGeometry(geo, 0.58, 1.08, 2.0, 12.3, 0.1, 9 + i);
    tintMesh(addMesh(g, geo, needles), 'mul');
  });
  return g;
}
function frondGeometry(len, width, droop, segs) {
  const pos = [], col = [], idx = [];
  for (let k = 0; k <= segs; k++) {
    const t = k / segs, x = t * len, y = -droop * t * t;
    const w = width * Math.pow(Math.sin(Math.PI * t), 0.75) * (1 - 0.3 * t);
    pos.push(x, y - 0.06 * w, -w, x, y + 0.14 * w, 0, x, y - 0.06 * w, w);
    const c = 0.7 + 0.4 * t;
    col.push(c, c, c, c * 1.05, c * 1.05, c * 1.05, c, c, c);
  }
  for (let k = 0; k < segs; k++) {
    const a = k * 3;
    idx.push(a, a + 3, a + 1, a + 1, a + 3, a + 4, a + 1, a + 4, a + 2, a + 2, a + 4, a + 5);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}
function buildTreePalm(lod = 0) {
  const g = new THREE.Group();
  const bark = lamMat(0x7d6a52, true, { vertexColors: true });
  const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, -0.3, 0), new THREE.Vector3(0.3, 4.6, 0), new THREE.Vector3(1.5, 8.6, 0.25));
  const segs = lod ? 3 : 7, up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion();
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs, t1 = (i + 1) / segs;
    const a = curve.getPoint(t0), b = curve.getPoint(t1), dir = b.clone().sub(a), len = dir.length();
    const geo = new THREE.CylinderGeometry(lerp(0.25, 0.16, t1) * 0.95, lerp(0.25, 0.16, t0) * 1.06, len * 1.05, lod ? 5 : 7, 1);
    shadeGeometry(geo, 0.72, 1.02, -len / 2, len / 2);
    q.setFromUnitVectors(up, dir.normalize());
    geo.applyQuaternion(q);
    geo.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    addMesh(g, geo, bark);
  }
  const top = curve.getPoint(1);
  const frond = lamMat(0x568a30, true, { vertexColors: true, side: THREE.DoubleSide });
  const n = lod ? 6 : 9;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (i % 2) * 0.2;
    const geo = frondGeometry(lod ? 4.0 : 4.2 + (i % 3) * 0.3, 0.55, 1.9 + (i % 2) * 0.5, lod ? 4 : 7);
    geo.rotateZ(0.45 - (i % 3) * 0.12);
    geo.rotateY(a);
    geo.translate(top.x, top.y, top.z);
    tintMesh(addMesh(g, geo, frond), 'mul');
  }
  if (!lod) {
    const nut = lamMat(0x5a4426, true);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      addMesh(g, new THREE.IcosahedronGeometry(0.18, 0), nut, top.x + Math.cos(a) * 0.22, top.y - 0.35, top.z + Math.sin(a) * 0.22);
    }
  }
  return g;
}
function buildRock(lod = 0) {
  const g = new THREE.Group();
  const geo = new THREE.IcosahedronGeometry(1.4, lod ? 0 : 1);
  jitterGeometry(geo, lod ? 0.5 : 0.55, 17);
  geo.scale(1.15, 0.72, 0.95).translate(0, 0.45, 0);
  shadeGeometry(geo, 0.68, 1.08, -0.6, 1.5, 0.22, 3);
  tintMesh(addMesh(g, geo, lamMat(0x8e8a82, true, { vertexColors: true })), 'abs');
  return g;
}
function buildShrub(lod = 0) {
  const g = new THREE.Group();
  const mat = lamMat(0x4d7232, true, { vertexColors: true });
  const blobs = lod ? [[0, 0.55, 0, 0.95]] : [[0, 0.55, 0, 0.9], [0.6, 0.45, 0.3, 0.65], [-0.5, 0.4, -0.25, 0.6]];
  blobs.forEach(([x, y, z, r], i) => {
    const geo = new THREE.IcosahedronGeometry(r, 0);
    jitterGeometry(geo, r * 0.35, 51 + i);
    geo.scale(1, 0.75, 1).translate(x, y, z);
    shadeGeometry(geo, 0.6, 1.1, -0.1, 1.3, 0.15, 7 + i);
    tintMesh(addMesh(g, geo, mat), 'abs');
  });
  return g;
}
// English cottage: brick walls (tinted per house), slate roof, chimney, white-framed windows.
function buildHouseEnglish() {
  const g = new THREE.Group();
  const walls = lamMat(0xa0553f), roof = lamMat(0x4a4e57, true), glass = lamMat(0x27303b), frame = lamMat(0xeeeae0);
  const W = 7, D = 6, H = 5;
  tintMesh(addBox(g, W, H + 1.5, D, walls, 0, (H - 1.5) / 2, 0), 'abs');
  tintMesh(addMesh(g, gablePrism(W, D, 2.6), walls, 0, H, 0), 'abs');
  addSlabRoof(g, W, D, 2.6, 0.45, roof, H, false);
  tintMesh(addBox(g, 0.75, 2.6, 0.75, walls, 2.3, H + 1.9, -0.7), 'abs');
  addBox(g, 0.9, 0.16, 0.9, roof, 2.3, H + 3.25, -0.7);
  addWindow(g, 0, 1.05, D / 2, 1.0, 2.1, 0, glass, frame, false);         // door
  addBox(g, 1.6, 0.14, 0.7, roof, 0, 2.45, D / 2 + 0.35);                   // door canopy
  for (const x of [-2.1, 2.1]) addWindow(g, x, 1.5, D / 2, 1.1, 1.3, 0, glass, frame);
  for (const x of [-2.1, 0, 2.1]) addWindow(g, x, 3.7, D / 2, 1.0, 1.2, 0, glass, frame);
  for (const x of [-1.6, 1.6]) {
    addWindow(g, x, 1.5, -D / 2, 1.0, 1.2, Math.PI, glass, frame);
    addWindow(g, x, 3.7, -D / 2, 1.0, 1.2, Math.PI, glass, frame);
  }
  for (const sx of [-1, 1]) addWindow(g, sx * W / 2, 3.7, 0, 0.9, 1.1, sx * Math.PI / 2, glass, frame);
  return g;
}
// Terrace: three joined two-storey brick houses with chimney stacks and a white band.
function buildHouseTerrace() {
  const g = new THREE.Group();
  const walls = lamMat(0x9a4f3c), roof = lamMat(0x454a53, true), glass = lamMat(0x26303b), frame = lamMat(0xefebe2);
  const door = lamMat(0x22324a);
  const W = 15, D = 7, H = 6.6;
  tintMesh(addBox(g, W, H + 1.5, D, walls, 0, (H - 1.5) / 2, 0), 'abs');
  tintMesh(addMesh(g, gablePrism(W, D, 2.4), walls, 0, H, 0), 'abs');
  addSlabRoof(g, W, D, 2.4, 0.35, roof, H, false);
  addBox(g, W + 0.04, 0.22, D + 0.04, frame, 0, 3.3, 0);
  for (const x of [-7.5, -2.5, 2.5, 7.5]) {
    if (Math.abs(x) < 7) tintMesh(addBox(g, 0.9, 2.2, 1.0, walls, x, H + 2.0, 0), 'abs');
    if (Math.abs(x) < 7) addBox(g, 1.0, 0.16, 1.1, roof, x, H + 3.15, 0);
  }
  for (let u = 0; u < 3; u++) {
    const cx = -5 + u * 5;
    const dw = addWindow(g, cx - 1.4, 1.05, D / 2, 0.95, 2.1, 0, door, frame, false);
    void dw;
    addWindow(g, cx + 0.9, 1.5, D / 2, 1.6, 1.4, 0, glass, frame);
    addWindow(g, cx - 1.2, 4.9, D / 2, 0.9, 1.3, 0, glass, frame);
    addWindow(g, cx + 1.1, 4.9, D / 2, 0.9, 1.3, 0, glass, frame);
    addWindow(g, cx, 1.5, -D / 2, 1.1, 1.2, Math.PI, glass, frame);
    addWindow(g, cx, 4.9, -D / 2, 1.1, 1.2, Math.PI, glass, frame);
  }
  return g;
}
// Alpine chalet: stone ground floor, timber upper floor, wide low roof, balcony with flowers, shutters.
function buildHouseAlpine() {
  const g = new THREE.Group();
  const stone = lamMat(0xbab4a8, true), wood = lamMat(0x8a5a35), dark = lamMat(0x5e3d24), roof = lamMat(0x4f3626, true);
  const glass = lamMat(0x242b33), frame = lamMat(0xe9e3d6), shutter = lamMat(0x3f6b45), flower = lamMat(0xc23a2e, true);
  const W = 8, D = 7;
  tintMesh(addBox(g, W + 0.3, 3.5, D + 0.3, stone, 0, 0.25, 0), 'jit');
  tintMesh(addBox(g, W, 3.3, D, wood, 0, 3.65, 0), 'abs');
  const gp = gablePrism(D, W, 2.3); gp.rotateY(Math.PI / 2);
  tintMesh(addMesh(g, gp, wood, 0, 5.3, 0), 'abs');
  addSlabRoof(g, D, W, 2.3, 1.1, roof, 5.3, true);
  // balcony
  addBox(g, W - 0.6, 0.16, 1.3, dark, 0, 2.75, D / 2 + 0.65);
  addBox(g, W - 0.6, 0.85, 0.1, dark, 0, 3.25, D / 2 + 1.25);
  for (const sx of [-1, 1]) addBox(g, 0.1, 0.85, 1.3, dark, sx * (W / 2 - 0.35), 3.25, D / 2 + 0.65);
  addBox(g, W - 1.0, 0.22, 0.28, flower, 0, 3.78, D / 2 + 1.22);
  for (const x of [-2.4, 0, 2.4]) {
    addWindow(g, x, 4.1, D / 2, 0.9, 1.2, 0, glass, frame, false);
    for (const sx of [-1, 1]) addBox(g, 0.42, 1.25, 0.06, shutter, x + sx * 0.7, 4.1, D / 2 + 0.05);
  }
  addWindow(g, 0, 6.2, D / 2, 0.7, 0.8, 0, glass, frame, false);
  addWindow(g, -2.2, 0.9, D / 2 + 0.15, 0.9, 2.0, 0, dark, frame, false);   // door
  addWindow(g, 2.2, 1.2, D / 2 + 0.15, 0.8, 0.8, 0, glass, frame, false);
  for (const z of [-1.8, 1.8]) for (const sx of [-1, 1]) addWindow(g, sx * W / 2, 4.1, z, 0.8, 1.1, sx * Math.PI / 2, glass, frame, false);
  addBox(g, 0.6, 1.6, 0.6, stone, 1.8, 7.0, -1.5);
  return g;
}
// Indian village house: tinted lime-washed walls, laterite plinth, hipped clay-tile roof, verandah.
function buildHouseIndian() {
  const g = new THREE.Group();
  const walls = lamMat(0xf0e8d6), plinth = lamMat(0x8a5f45), tile = lamMat(0xa4553a, true), post = lamMat(0x6b4a30);
  const paint = lamMat(0x2f6f6a), glass = lamMat(0x1f2426), floor = lamMat(0x9b958a);
  const W = 7, D = 5.5, H = 3.2;
  tintMesh(addBox(g, W, H + 1, D, walls, 0, (H - 1) / 2, 0), 'abs');
  tintMesh(addBox(g, W + 0.12, 0.7, D + 0.12, plinth, 0, 0.0, 0), 'jit');
  tintMesh(addMesh(g, hipRoof(W + 1.0, D + 1.0, 1.9), tile, 0, H, 0), 'jit');
  // verandah: floor, lean-to tiled roof, posts
  addBox(g, W + 0.4, 0.4, 2.4, floor, 0, 0.0, D / 2 + 1.2);
  tintMesh(addBox(g, W + 0.6, 0.14, 2.6, tile, 0, 2.95, D / 2 + 1.15, 0.2, 0, 0), 'jit');
  for (const x of [-3.3, -1.1, 1.1, 3.3]) addBox(g, 0.18, 2.7, 0.18, post, x, 1.45, D / 2 + 2.15);
  addWindow(g, 0, 1.05, D / 2, 1.0, 2.0, 0, paint, paint, false);
  for (const x of [-2.3, 2.3]) addWindow(g, x, 1.6, D / 2, 0.9, 0.9, 0, glass, paint, false);
  for (const x of [-1.8, 1.8]) addWindow(g, x, 1.6, -D / 2, 0.8, 0.8, Math.PI, glass, paint, false);
  for (const sx of [-1, 1]) addWindow(g, sx * W / 2, 1.6, 0, 0.8, 0.8, sx * Math.PI / 2, glass, paint, false);
  return g;
}
// Fairy chimney: tall tapered cone of tuff (tinted to the land), a thin neck and a dark basalt cap.
function buildFairyChimney(lod = 0) {
  const g = new THREE.Group();
  const tuff = lamMat(0xd9c39a, true, { vertexColors: true });
  const basalt = lamMat(0x5f5246, true);
  const body = new THREE.CylinderGeometry(1.05, 3.8, 12, lod ? 7 : 11, lod ? 2 : 5);
  jitterGeometry(body, 0.42, 23, 0.3);
  body.translate(0, 5.6, 0);
  shadeGeometry(body, 0.74, 1.06, -0.4, 11.6, 0.12, 4);
  tintMesh(addMesh(g, body, tuff), 'abs');
  const neck = new THREE.CylinderGeometry(0.75, 1.05, 1.0, lod ? 6 : 9).translate(0, 12.0, 0);
  tintMesh(addMesh(g, shadeGeometry(neck, 1.0, 1.04, 11.5, 12.5), tuff), 'abs');
  const cap = new THREE.ConeGeometry(2.1, 2.3, lod ? 7 : 10, 1);
  if (!lod) jitterGeometry(cap, 0.25, 29, 0.5);
  cap.translate(0, 13.6, 0);
  addMesh(g, cap, basalt);
  if (!lod) {
    const hole = lamMat(0x2a221c);
    addBox(g, 0.6, 1.0, 0.3, hole, 0, 3.0, 3.0, -0.24, 0, 0);
    addBox(g, 0.5, 0.6, 0.3, hole, -1.9, 6.4, 1.5, -0.2, -0.9, 0);
  }
  return g;
}
// Roadside lines: a 4 m span centred on the origin and running along Z.
function buildFence() {
  const g = new THREE.Group();
  const wood = lamMat(0x7a5c3e, true);
  addBox(g, 0.14, 1.35, 0.14, wood, 0, 0.375, -2);
  addBox(g, 0.06, 0.11, 4.02, wood, 0.08, 0.45, 0);
  addBox(g, 0.06, 0.11, 4.02, wood, 0.08, 0.85, 0);
  for (const m of g.children) m.userData.tint = 'jit';
  return g;
}
function buildWall() {
  const g = new THREE.Group();
  const geo = new THREE.BoxGeometry(0.62, 1.15, 4.04, 1, 2, 4);
  jitterGeometry(geo, 0.07, 41, 0.6);
  geo.translate(0, 0.22, 0);
  shadeGeometry(geo, 0.8, 1.06, -0.35, 0.8, 0.25, 2);
  tintMesh(addMesh(g, geo, lamMat(0x8f897c, true, { vertexColors: true })), 'jit');
  return g;
}
function buildParapet() {
  const g = new THREE.Group();
  addBox(g, 0.36, 0.8, 1.98, lamMat(0xe8e4da), 0, 0.15, -1.0);
  addBox(g, 0.36, 0.8, 1.98, lamMat(0x2b2b2b), 0, 0.15, 1.0);
  return g;
}
function buildPole() {
  const g = new THREE.Group();
  const wood = lamMat(0x5b4634, true);
  addMesh(g, new THREE.CylinderGeometry(0.11, 0.15, 8.5, 6).translate(0, 3.75, 0), wood);
  addBox(g, 1.8, 0.12, 0.12, wood, 0, 7.4, 0);
  const ins = lamMat(0xd8d4c8);
  for (const x of [-0.7, 0, 0.7]) addBox(g, 0.08, 0.16, 0.08, ins, x, 7.54, 0);
  return g;
}
const SCENERY_LOD1 = {
  tree_broadleaf: () => buildTreeBroadleaf(1),
  tree_pine: () => buildTreePine(1),
  tree_palm: () => buildTreePalm(1),
  rock: () => buildRock(1),
  shrub: () => buildShrub(1),
  fairy_chimney: () => buildFairyChimney(1),
};
function buildBalloon() {
  const g = new THREE.Group();
  const env = addMesh(g, new THREE.SphereGeometry(7, 20, 14), lamMat(0xd8573a), 0, 12.5, 0);
  env.scale.set(1, 1.15, 1);
  addMesh(g, new THREE.ConeGeometry(4.5, 5, 20, 1, true), lamMat(0xe9b44c, false, { side: THREE.DoubleSide }), 0, 4.6, 0, Math.PI, 0, 0);
  addBox(g, 1.6, 1.1, 1.6, lamMat(0x6b4c2c), 0, 0.55, 0);
  return g;
}
function buildTent() {
  const g = new THREE.Group();
  const cloth = lamMat(0x2c2522, true);
  addBox(g, 4, 1.8, 3, lamMat(0x4a3c33), 0, 0.9, 0);
  addRoofPrism(g, 4.2, 1.0, 3.2, cloth, 2.1);
  return g;
}
function buildCampfire() {
  const g = new THREE.Group();
  const log = lamMat(0x3a2a1c);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI;
    addMesh(g, new THREE.CylinderGeometry(0.06, 0.06, 0.9, 6), log, 0, 0.08, 0, Math.PI / 2, a, 0);
  }
  const stone = lamMat(0x6d6660, true);
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    addMesh(g, new THREE.DodecahedronGeometry(0.1, 0), stone, Math.cos(a) * 0.5, 0.07, Math.sin(a) * 0.5);
  }
  addMesh(g, new THREE.ConeGeometry(0.22, 0.6, 8), new THREE.MeshBasicMaterial({ color: 0xffa040 }), 0, 0.38, 0);
  return g;
}
function buildBench() {
  const g = new THREE.Group();
  const wood = lamMat(0x7a5634), iron = lamMat(0x2a2a2a);
  addBox(g, 1.8, 0.06, 0.45, wood, 0, 0.45, 0);
  addBox(g, 1.8, 0.4, 0.05, wood, 0, 0.75, -0.22, -0.15, 0, 0);
  for (const x of [-0.8, 0.8]) addBox(g, 0.06, 0.45, 0.45, iron, x, 0.22, 0);
  return g;
}
function buildGate() {
  const g = new THREE.Group();
  const stone = lamMat(0xd6ccb8);
  for (const x of [-6.2, 6.2]) addBox(g, 1.3, 8, 1.3, stone, x, 4, 0);
  addBox(g, 14.4, 1.2, 1.7, stone, 0, 8.4, 0);
  addBox(g, 13, 0.4, 1.2, lamMat(0x9a7a4a), 0, 7.6, 0);
  return g;
}
function buildGeneric() {
  const g = new THREE.Group();
  addBox(g, 1, 1, 1, lamMat(0x888888), 0, 0.5, 0);
  return g;
}

const FALLBACK_BUILDERS = {
  bike: buildBikeFallback,
  rider: () => buildRiderFallback(false),
  lead_rider: () => buildRiderFallback(true),
  tree_broadleaf: () => buildTreeBroadleaf(0),
  tree_pine: () => buildTreePine(0),
  tree_palm: () => buildTreePalm(0),
  rock: () => buildRock(0),
  shrub: () => buildShrub(0),
  house_english: buildHouseEnglish,
  house_terrace: buildHouseTerrace,
  house_alpine: buildHouseAlpine,
  house_indian: buildHouseIndian,
  fairy_chimney: () => buildFairyChimney(0),
  fence: buildFence,
  wall: buildWall,
  parapet: buildParapet,
  pole: buildPole,
  balloon: buildBalloon,
  tent: buildTent,
  campfire: buildCampfire,
  bench: buildBench,
  isha_gate: buildGate,
};

// Normalise a loaded GLB scene: rotate, auto-scale to targetSize, centre X/Z, ground at y = 0.
function normaliseModel(root, cfg) {
  const pivot = new THREE.Group();
  root.rotation.y += cfg.rotationY || 0;
  pivot.add(root);
  pivot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  let dim;
  if (cfg.fit === 'height') dim = size.y;
  else if (cfg.fit === 'length') dim = Math.max(size.x, size.z);
  else dim = Math.max(size.x, size.y, size.z);
  const k = (dim > 1e-6 ? cfg.targetSize / dim : 1) * (cfg.scale ?? 1);
  root.scale.multiplyScalar(k);
  pivot.updateMatrixWorld(true);
  box.setFromObject(root);
  const c = box.getCenter(new THREE.Vector3());
  root.position.x -= c.x;
  root.position.z -= c.z;
  root.position.y += -box.min.y + (cfg.yOffset || 0);
  return pivot;
}

// Loaded GLB models use PBR (metal/roughness) materials. Without an environment map, metallic
// surfaces have nothing to reflect and render almost black, so give them a soft studio environment.
let _envMap = null;
function getEnvMap() {
  if (!_envMap) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    _envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
  }
  return _envMap;
}
function applyEnvironment(root) {
  const env = getEnvMap();
  root.traverse((o) => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m || !m.isMeshStandardMaterial) continue;
      m.envMap = env;
      m.envMapIntensity = 0.85;
      if (m.name === 'moto_body') {          // untextured paint: give it real car-paint values
        m.metalness = 0.45; m.roughness = 0.32;
      }
      m.needsUpdate = true;
    }
  });
}

async function preloadModels(timeoutMs = TUNING.models.loadTimeoutMs) {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);   // models compressed with gltf-transform (meshopt)
  const names = Object.keys(MODEL_CONFIG);
  await Promise.all(names.map(async (name) => {
    const cfg = MODEL_CONFIG[name];
    let gltf = null;
    try {
      gltf = await withTimeout(loader.loadAsync(`models/${name}.glb`), timeoutMs);
    } catch (e) {
      gltf = null;   // missing or slow file: the generated fallback is used
      if (!/404|Not Found|fetch/i.test(String(e && e.message))) console.warn(`Model ${name}.glb failed to load, using fallback:`, e);
    }
    if (gltf) console.info(`Model ${name}.glb loaded`);
    if (!gltf || !gltf.scene) return;
    try {
      const obj = normaliseModel(gltf.scene, cfg);
      applyEnvironment(obj);
      let skinned = false;
      obj.traverse((o) => {
        if (o.isSkinnedMesh) skinned = true;
        if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
      });
      modelTemplates.set(name, { object: obj, animations: gltf.animations || [], fromFile: true, skinned });
    } catch (e) {
      console.warn(`Model ${name} could not be normalised, using fallback`, e);
    }
  }));
}

function getTemplate(name) {
  let tpl = modelTemplates.get(name);
  if (tpl) return tpl;
  const cfg = MODEL_CONFIG[name];
  if (cfg && cfg.fallbackTo) {
    const other = modelTemplates.get(cfg.fallbackTo);
    if (other && other.fromFile) return other;
  }
  const builder = FALLBACK_BUILDERS[name] || buildGeneric;
  const object = builder();
  object.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  tpl = { object, animations: [], fromFile: false, skinned: false };
  modelTemplates.set(name, tpl);
  return tpl;
}

function getModel(name) {
  const tpl = getTemplate(name);
  const obj = tpl.skinned ? SkeletonUtils.clone(tpl.object) : tpl.object.clone(true);
  obj.userData.modelName = name;
  obj.userData.fromFile = tpl.fromFile;
  obj.animations = tpl.animations;
  return obj;
}

// M5: other modules (props.js, fauna.js) add generated models by name; they are then usable as scenery parts.
function registerBuilders(map) { Object.assign(FALLBACK_BUILDERS, map); }

export {
  SCENERY_LOD1, addBox, addEllipsoid, addLimb, addMesh, addRBox, addSlabRoof, addWindow, fromPositions, gablePrism, getModel,
  getTemplate, hipRoof, jitterGeometry, lamMat, preloadModels, registerBuilders, shadeGeometry, stdMat, tintMesh,
};
