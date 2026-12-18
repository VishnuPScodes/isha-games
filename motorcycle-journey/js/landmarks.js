import * as THREE from 'three';
import { smoothstep, valueNoise2 } from './util.js';
import { world } from './state.js';
import { scene } from './scene.js';
import { makeSample } from './road.js';
import { terrainHeight } from './terrain.js';
import { addBox, addMesh, gablePrism, getModel, jitterGeometry, lamMat, shadeGeometry } from './models.js';
import { GLOW } from './props.js';
import { CAM, SOLID, addBox as addColBox, removeOwner } from './collide.js';
import { TUNING } from './config.js';

// ===== SECTION: LANDMARKS (M5) =====
// One recognisable, generic sight per region (no logos, no names), built from primitives and placed beside the road
// from LEGS[].landmarks ({ kind, at, lat, along }): a gothic clock tower with a riverside hall and a twin-towered
// bascule bridge on the London river, Dutch windmills (sails turn), a hilltop castle in the Alps, a domed mosque with
// minarets before Cappadocia, a desert fort with palms (torch-lit at night) in Wadi Rum, and a South Indian temple
// gopuram near the end of the last leg. Built once per leg (buildLandmarks, before the chunks, so their footprints
// keep scenery clear), animated by updateLandmarks(dt), removed with the leg.
const LM = { group: null, sails: [] };
const _lms = makeSample();

function stoneMat(hex) { return lamMat(hex, true); }
// Square pyramid / spire (4-sided cone turned to sit square).
function spire(g, w, h, mat, x, y, z) {
  return addMesh(g, new THREE.ConeGeometry(w * 0.7071, h, 4, 1).rotateY(Math.PI / 4), mat, x, y + h / 2, z);
}
function cone(g, r, h, mat, x, y, z, seg = 10) { return addMesh(g, new THREE.ConeGeometry(r, h, seg), mat, x, y + h / 2, z); }
function cyl(g, r0, r1, h, mat, x, y, z, seg = 14) { return addMesh(g, new THREE.CylinderGeometry(r0, r1, h, seg), mat, x, y + h / 2, z); }
function dome(g, r, mat, x, y, z, sy = 1) {
  const m = addMesh(g, new THREE.SphereGeometry(r, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), mat, x, y, z);
  m.scale.y = sy;
  return m;
}
// a row of merlons (crenellation) along a wall of length len (along X) centred at (x, y, z), rotated ry
function crenels(g, len, mat, x, y, z, ry, size = 0.9) {
  const n = Math.max(2, Math.floor(len / (size * 2)));
  const grp = new THREE.Group();
  grp.position.set(x, y, z); grp.rotation.y = ry;
  for (let i = 0; i < n; i++) addBox(grp, size, size, size * 0.9, mat, -len / 2 + (i + 0.5) * (len / n), size / 2, 0);
  g.add(grp);
}

// ---- London: clock tower + riverside hall (along local +X) ----
function buildClockTower() {
  const g = new THREE.Group();
  const stone = stoneMat(0xc9b487), dark = lamMat(0x2a2a2e), gold = lamMat(0xb39a52), face = lamMat(0xece4cc), roof = lamMat(0x4c5157, true);
  addBox(g, 10, 60, 10, stone, 0, 26, 0);                                 // shaft (extends below ground)
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) addBox(g, 1.0, 56, 1.0, stone, sx * 5.1, 28, sz * 5.1);
  for (let i = 0; i < 5; i++) for (const r of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const grp = new THREE.Group(); grp.rotation.y = r; g.add(grp);
    for (const x of [-2.6, 0, 2.6]) addBox(grp, 0.9, 5.5, 0.3, dark, x, 8 + i * 8, 5.05);
  }
  addBox(g, 12, 11, 12, stone, 0, 61.5, 0);                               // clock stage
  for (const r of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const grp = new THREE.Group(); grp.rotation.y = r; g.add(grp);
    addMesh(grp, new THREE.CircleGeometry(3.6, 32), gold, 0, 61.5, 6.03);
    addMesh(grp, new THREE.CircleGeometry(3.2, 32), face, 0, 61.5, 6.06);
    addBox(grp, 0.25, 2.6, 0.08, dark, 0, 62.6, 6.12);
    addBox(grp, 1.9, 0.25, 0.08, dark, 0.8, 61.5, 6.12);
  }
  addBox(g, 10, 7, 10, stone, 0, 70.5, 0);                                // belfry
  for (const r of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const grp = new THREE.Group(); grp.rotation.y = r; g.add(grp);
    for (const x of [-2.8, 0, 2.8]) addBox(grp, 1.6, 4.6, 0.3, dark, x, 70.5, 5.02);
  }
  spire(g, 10.4, 18, roof, 0, 74, 0);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) { cone(g, 0.9, 6, gold, sx * 5.4, 74, sz * 5.4, 6); cone(g, 0.7, 5, gold, sx * 6, 56, sz * 6, 6); }
  addBox(g, 0.3, 4, 0.3, gold, 0, 93, 0);
  // riverside hall: a long gothic range with pinnacles and tall windows
  const L = 90;
  addBox(g, L, 30, 22, stone, 6 + L / 2, 7, 4);
  addMesh(g, gablePrism(L, 22.4, 7), roof, 6 + L / 2, 22, 4);
  for (let i = 0; i < 18; i++) {
    const x = 9 + i * (L / 18);
    for (const sz of [-1, 1]) {
      cone(g, 0.55, 4.5, stone, x, 22, 4 + sz * 11.2, 4);
      addBox(g, 1.3, 9, 0.3, dark, x + 2.2, 11, 4 + sz * 11.05);
    }
  }
  for (const x of [6 + L * 0.35, 6 + L * 0.72]) { addBox(g, 9, 44, 9, stone, x, 14, 4); spire(g, 9, 10, roof, x, 36, 4); }
  return { g, r: 16, extra: [{ x: 6 + L / 2, z: 4, r: L / 2 + 6 }] };
}

// ---- London: twin-towered bascule bridge with high walkways (span along local Z) ----
function buildTowerBridge() {
  const g = new THREE.Group();
  const stone = stoneMat(0xcdbf9f), roof = lamMat(0x4b5359, true), steel = lamMat(0x6f8aa0), dark = lamMat(0x2a2e33);
  for (const sz of [-1, 1]) {
    const z = sz * 32;
    addBox(g, 16, 8, 20, stone, 0, 0, z);                                 // pier in the river
    addBox(g, 12, 40, 12, stone, 0, 20, z);
    for (const sx of [-1, 1]) for (const tz of [-1, 1]) { cyl(g, 2.2, 2.2, 46, stone, sx * 6, 0, z + tz * 6, 10); spire(g, 4.2, 7, roof, sx * 6, 46, z + tz * 6); }
    spire(g, 10, 10, roof, 0, 40, z);
    for (let k = 0; k < 4; k++) addBox(g, 12.1, 3, 1.2, dark, 0, 14 + k * 7, z + 6.05);
    // suspension chains to the bank
    const chain = new THREE.BoxGeometry(0.8, 0.8, 62);
    for (const sx of [-1, 1]) addMesh(g, chain.clone(), steel, sx * 5.5, 22, z + sz * 30, sz * 0.32, 0, 0);
    addBox(g, 10, 1.4, 62, steel, 0, 9, z + sz * 37);                    // approach deck
  }
  addBox(g, 10, 1.4, 52, steel, 0, 9, 0);                                 // bascule deck
  for (const sx of [-1, 1]) addBox(g, 1.8, 3.2, 52, steel, sx * 4.2, 37, 0);   // high walkways
  addBox(g, 10, 0.6, 52, dark, 0, 35.5, 0);
  return { g, r: 0 };
}

// ---- Dutch tower windmill (sails turn) ----
function buildWindmill() {
  const g = new THREE.Group();
  const body = lamMat(0x3f4a3c, true), brick = lamMat(0x8a4a38, true), cap = lamMat(0x5a4632, true), sailM = lamMat(0xe9e4d8), frame = lamMat(0x3a2a22);
  cyl(g, 4.8, 5.4, 6, brick, 0, -2, 0, 8);
  const b = new THREE.CylinderGeometry(3.0, 4.6, 14, 8, 3);
  shadeGeometry(b, 0.85, 1.05, -7, 7);
  addMesh(g, b, lamMat(0x3f4a3c, true, { vertexColors: true }), 0, 11, 0);
  cyl(g, 6.2, 6.2, 0.4, frame, 0, 5.2, 0, 16);                            // gallery
  void body;
  const capG = new THREE.SphereGeometry(3.4, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2);
  addMesh(g, capG, cap, 0, 18, 0).scale.set(1, 0.9, 1.25);
  const sails = new THREE.Group();
  sails.position.set(0, 18.6, 3.9);
  addMesh(sails, new THREE.CylinderGeometry(0.5, 0.5, 1.2, 8).rotateX(Math.PI / 2), frame, 0, 0, 0);
  for (let i = 0; i < 4; i++) {
    const arm = new THREE.Group(); arm.rotation.z = (i * Math.PI) / 2; sails.add(arm);
    addBox(arm, 0.35, 13, 0.3, frame, 0, 6.8, 0);
    addBox(arm, 2.0, 10.5, 0.08, sailM, 1.15, 7.8, 0.05);
    for (let k = 0; k < 6; k++) addBox(arm, 2.2, 0.12, 0.12, frame, 1.15, 3.2 + k * 1.9, 0.1);
  }
  g.add(sails);
  LM.sails.push({ obj: sails, speed: 0.45 + Math.random() * 0.25 });
  return { g, r: 10 };
}

// ---- Alpine castle on a rocky hilltop ----
function buildCastle() {
  const g = new THREE.Group();
  const rock = lamMat(0x8a877e, true, { vertexColors: true }), stone = stoneMat(0xc4bdac), roof = lamMat(0x3e4650, true), dark = lamMat(0x26282c);
  const mound = new THREE.ConeGeometry(62, 40, 16, 5);
  jitterGeometry(mound, 4.5, 91, 0.6);
  mound.translate(0, 14, 0);
  shadeGeometry(mound, 0.7, 1.05, -6, 34, 0.25, 4);
  const p = mound.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getY(i) > 30) p.setY(i, 30 + (p.getY(i) - 30) * 0.15);    // flat top
  mound.computeVertexNormals();
  addMesh(g, mound, rock);
  const top = 30.5;
  // curtain walls with round corner towers
  const W = 46, D = 34;
  for (const [x, z, w, d, ry] of [[0, D / 2, W, 2, 0], [0, -D / 2, W, 2, 0], [W / 2, 0, D, 2, Math.PI / 2], [-W / 2, 0, D, 2, Math.PI / 2]]) {
    const wall = addBox(g, w, 11, d, stone, x, top + 4.5, z); wall.rotation.y = ry;
    crenels(g, w, stone, x, top + 10, z, ry, 0.9);
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    cyl(g, 3.8, 4.2, 17, stone, sx * W / 2, top - 1, sz * D / 2, 12);
    cone(g, 4.6, 9, roof, sx * W / 2, top + 16, sz * D / 2, 12);
  }
  // keep + hall
  addBox(g, 13, 30, 13, stone, -8, top + 13, -2);
  spire(g, 14, 11, roof, -8, top + 28, -2);
  for (const sx of [-1, 1]) cone(g, 1.6, 6, roof, -8 + sx * 6.8, top + 26, -2 + sx * 6.8, 8);
  addBox(g, 20, 13, 11, stone, 10, top + 5.5, -6);
  addMesh(g, gablePrism(20.6, 11.6, 5), roof, 10, top + 12, -6);
  for (let i = 0; i < 4; i++) addBox(g, 1.0, 2.4, 0.3, dark, 3 + i * 4.5, top + 7, -0.4);
  addBox(g, 4, 6, 0.4, dark, 0, top + 2, D / 2 + 1.05);
  return { g, r: 60 };
}

// ---- Mosque: central dome on a drum, half-domes, four minarets ----
function buildMosque() {
  const g = new THREE.Group();
  const stone = stoneMat(0xddd4c2), lead = lamMat(0x7f8b93, true), gold = lamMat(0xc8a24a), dark = lamMat(0x2c2e34);
  addBox(g, 34, 22, 34, stone, 0, 6, 0);
  cyl(g, 13, 13.5, 6, stone, 0, 17, 0, 24);
  dome(g, 13, lead, 0, 23, 0, 0.85);
  cone(g, 0.5, 4, gold, 0, 33.5, 0, 6);
  for (const [x, z] of [[0, 17], [0, -17], [17, 0], [-17, 0]]) { dome(g, 7, lead, x, 15.5, z, 0.8); }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) { cyl(g, 3, 3, 3, stone, sx * 13, 15, sz * 13, 10); dome(g, 3.4, lead, sx * 13, 18, sz * 13); }
  for (let i = 0; i < 6; i++) for (const r of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const grp = new THREE.Group(); grp.rotation.y = r; g.add(grp);
    addBox(grp, 1.6, 3.6, 0.3, dark, -12.5 + i * 5, 9, 17.05);
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = sx * 24, z = sz * 24;
    cyl(g, 1.7, 2.0, 50, stone, x, -4, z, 12);
    cyl(g, 2.6, 2.6, 0.8, stone, x, 30, z, 12);
    cyl(g, 2.6, 2.6, 0.8, stone, x, 39, z, 12);
    cone(g, 1.9, 9, lead, x, 46, z, 12);
    cone(g, 0.25, 2.2, gold, x, 55, z, 6);
  }
  addBox(g, 46, 7, 1.2, stone, 0, -1, 28); addBox(g, 46, 7, 1.2, stone, 0, -1, -28);
  addBox(g, 1.2, 7, 56, stone, 23, -1, 0); addBox(g, 1.2, 7, 56, stone, -23, -1, 0);
  return { g, r: 36 };
}

// ---- Desert fort with palms; torches and windows glow at night ----
function buildFort() {
  const g = new THREE.Group();
  const sand = stoneMat(0xc49a68), dark = lamMat(0x2e2016);
  const W = 58;
  for (const [x, z, ry] of [[0, W / 2, 0], [0, -W / 2, 0], [W / 2, 0, Math.PI / 2], [-W / 2, 0, Math.PI / 2]]) {
    const wall = addBox(g, W, 16, 3, sand, x, 4, z); wall.rotation.y = ry;
    crenels(g, W, sand, x, 12, z, ry, 1.2);
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    cyl(g, 5.2, 6.4, 22, sand, sx * W / 2, -4, sz * W / 2, 14);
    crenels(g, 9, sand, sx * W / 2, 18, sz * W / 2, 0, 1.2);
    crenels(g, 9, sand, sx * W / 2, 18, sz * W / 2, Math.PI / 2, 1.2);
    addBox(g, 0.5, 0.9, 0.3, GLOW.window, sx * (W / 2) - sx * 0.2, 13, sz * (W / 2) + sz * 6.45);
  }
  // gate towers + arch
  for (const sx of [-1, 1]) { addBox(g, 7, 20, 8, sand, sx * 6, 4, W / 2 + 1); crenels(g, 7, sand, sx * 6, 14, W / 2 + 1, 0, 1.2); }
  addBox(g, 5, 8, 0.6, dark, 0, 2, W / 2 + 1.8);
  for (const sx of [-1, 1]) addBox(g, 0.4, 0.8, 0.4, GLOW.window, sx * 3.4, 7, W / 2 + 5.2);
  // keep
  addBox(g, 18, 26, 16, sand, -8, 6, -8);
  crenels(g, 18, sand, -8, 19, 0, 0, 1.1);
  for (let i = 0; i < 4; i++) addBox(g, 0.9, 1.4, 0.3, GLOW.window, -14 + i * 4, 14, 0.1);
  // palms around the walls
  const palms = [[-40, 20], [-36, 35], [38, 30], [44, 10], [-12, 42], [16, 44], [40, -30], [-42, -18]];
  for (const [x, z] of palms) {
    const p = getModel('tree_palm');
    p.position.set(x, -0.5, z);
    p.rotation.y = x * 0.37 + z;
    p.scale.setScalar(0.9 + ((x * 7 + z) % 5) * 0.06);
    p.traverse((o) => { if (o.isMesh) o.userData.sharedGeometry = true; });
    g.add(p);
  }
  return { g, r: 52 };
}

// ---- South Indian temple gopuram over a gate, with an enclosure wall ----
function buildGopuram() {
  const g = new THREE.Group();
  const cream = stoneMat(0xe6d6b0), ochre = stoneMat(0xd49a4a), dark = lamMat(0x241c16), gold = lamMat(0xd7a93a);
  const cols = [lamMat(0x2f6fb0), lamMat(0xc23b2e), lamMat(0x3c8c4a), lamMat(0xe0b52a)];
  addBox(g, 26, 16, 16, cream, 0, 3, 0);                                  // gateway base
  addBox(g, 6, 11, 0.6, dark, 0, 0.5, 8.05);
  let w = 24, d = 14, y = 11;
  for (let t = 0; t < 7; t++) {
    const h = 5.2 - t * 0.25;
    addBox(g, w, h, d, t % 2 ? ochre : cream, 0, y + h / 2, 0);
    addBox(g, w + 0.8, 0.6, d + 0.8, cream, 0, y + h, 0);                 // cornice
    const n = Math.max(3, Math.round(w / 2.6));
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + (i + 0.5) * (w / n);
      for (const sz of [-1, 1]) {
        addBox(g, 0.9, h * 0.55, 0.5, cols[(i + t) % 4], x, y + h * 0.45, sz * (d / 2 + 0.2));
        cone(g, 0.45, 1.0, cream, x, y + h + 0.3, sz * (d / 2 - 0.2), 6);
      }
    }
    y += h + 0.6; w *= 0.84; d *= 0.8;
  }
  addMesh(g, new THREE.CylinderGeometry(d * 0.55, d * 0.55, w, 14, 1, false, 0, Math.PI).rotateZ(Math.PI / 2), ochre, 0, y, 0);
  for (let i = 0; i < 7; i++) cone(g, 0.35, 2.4, gold, -w / 2 + 0.8 + i * ((w - 1.6) / 6), y + d * 0.5, 0, 8);
  // enclosure wall and two palm-lined sides
  for (const sx of [-1, 1]) addBox(g, 40, 6, 1.4, cream, sx * 33, 1, 0);
  for (const sx of [-1, 1]) for (let i = 0; i < 3; i++) {
    const p = getModel('tree_palm');
    p.position.set(sx * (18 + i * 9), -0.3, 6 + (i % 2) * 3);
    p.rotation.y = i * 2.1 + sx;
    p.traverse((o) => { if (o.isMesh) o.userData.sharedGeometry = true; });
    g.add(p);
  }
  return { g, r: 34 };
}

const KINDS = {
  clocktower: buildClockTower, towerbridge: buildTowerBridge, windmill: buildWindmill,
  castle: buildCastle, mosque: buildMosque, fort: buildFort, gopuram: buildGopuram,
};

function buildLandmarks() {
  removeLandmarks();
  const leg = world.leg, road = world.road;
  if (!leg || !road || !leg.landmarks) return;
  const group = new THREE.Group();
  group.name = 'landmarks';
  for (const cfg of leg.landmarks) {
    const make = KINDS[cfg.kind];
    if (!make) continue;
    road.sample(cfg.at, _lms);
    let along = cfg.along || 0;
    // landmarks by a river follow its meander
    const b = world.bridges.find((br) => Math.abs(br.at - cfg.at) < 5);
    if (b) along -= b.meander * valueNoise2(cfg.lat / 160, 0.5, b.seed) * smoothstep(45, 140, Math.abs(cfg.lat));
    const x = _lms.x + _lms.rx * cfg.lat + _lms.tx * along, z = _lms.z + _lms.rz * cfg.lat + _lms.tz * along;
    const { g, r, extra } = make();
    // orientation: face the road; the clock tower's hall runs away from the road along the river
    const side = cfg.lat >= 0 ? 1 : -1;
    let yaw = Math.atan2(-side * _lms.rx, -side * _lms.rz);
    if (cfg.kind === 'towerbridge') yaw = _lms.theta;
    if (cfg.kind === 'clocktower') { const dx = side * _lms.rx, dz = side * _lms.rz; yaw = Math.atan2(-dz, dx); }
    if (cfg.kind === 'windmill') yaw += (cfg.lat * 0.13) % 1.2;
    g.rotation.y = yaw;
    let y;
    if (cfg.kind === 'towerbridge' && b) y = b.waterY - 1;
    else {
      y = Infinity;
      const rr = Math.max(4, (r || 8) * 0.6);
      for (let k = 0; k < 9; k++) {
        const a = (k / 8) * Math.PI * 2, rad = k === 8 ? 0 : rr;
        y = Math.min(y, terrainHeight(x + Math.cos(a) * rad, z + Math.sin(a) * rad));
      }
      y -= cfg.kind === 'castle' ? 3 : 0.4;
    }
    g.position.set(x, y, z);
    g.updateMatrixWorld(true);
    g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    group.add(g);
    registerLandmarkShapes(g, cfg.lat, r);
    if (r) world.footprints.push({ x, z, r });
    if (extra) for (const e of extra) {
      const ex = new THREE.Vector3(e.x, 0, e.z).applyMatrix4(g.matrixWorld);
      world.footprints.push({ x: ex.x, z: ex.z, r: e.r });
    }
  }
  scene.add(group);
  LM.group = group;
  world.landmarks = group;
}

// Solid world: every ground-level part of a landmark (walls, towers, gate, mound, palm trunks) becomes an oriented box
// in the landmark's frame (collide.js), so the bike can't ride through it and the chase camera stays out of it.
// Parts high above the ground (tiers, domes, sails) and tiny ornaments are skipped; so are landmarks far beyond the
// playable strip. Removed with the leg (removeLandmarks).
const LM_OWNER = { colShapes: null };
const _lmBox = new THREE.Box3(), _lmM = new THREE.Matrix4(), _lmInv = new THREE.Matrix4();
function registerLandmarkShapes(g, lat, r) {
  const reach = TUNING.bike.barrier + TUNING.collide.camReach;
  if (Math.abs(lat) - (r || 40) * 1.6 > reach) return;
  _lmInv.copy(g.matrixWorld).invert();
  const yaw = g.rotation.y, c = Math.cos(yaw), s = Math.sin(yaw);
  g.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    _lmM.multiplyMatrices(_lmInv, o.matrixWorld);
    _lmBox.copy(o.geometry.boundingBox).applyMatrix4(_lmM);          // AABB in the landmark's own frame
    const b = _lmBox;
    if (b.min.y > 4.5 || b.max.y < 0.3) return;
    const hx = (b.max.x - b.min.x) / 2, hz = (b.max.z - b.min.z) / 2;
    if (hx < 0.15 && hz < 0.15) return;
    const lx = (b.min.x + b.max.x) / 2, lz = (b.min.z + b.max.z) / 2;
    const wx = g.position.x + lx * c + lz * s, wz = g.position.z - lx * s + lz * c;
    const big = hx > 0.6 || hz > 0.6;
    addColBox(LM_OWNER, wx, wz, Math.max(0.12, hx), Math.max(0.12, hz), yaw, g.position.y + b.min.y, g.position.y + b.max.y, SOLID | (big ? CAM : 0));
  });
}

function removeLandmarks() {
  removeOwner(LM_OWNER);
  LM.sails.length = 0;
  world.footprints.length = 0;
  if (!LM.group) return;
  scene.remove(LM.group);
  LM.group.traverse((o) => { if (o.isMesh && o.geometry && !o.userData.sharedGeometry) o.geometry.dispose(); });
  LM.group = null;
  world.landmarks = null;
}

function updateLandmarks(dt) {
  for (let i = 0; i < LM.sails.length; i++) LM.sails[i].obj.rotation.z += LM.sails[i].speed * dt;
}

export { buildLandmarks, removeLandmarks, updateLandmarks };
