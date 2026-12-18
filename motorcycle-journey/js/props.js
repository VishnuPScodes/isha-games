import * as THREE from 'three';
import { lerp } from './util.js';
import {
  addBox, addMesh, addSlabRoof, addWindow, fromPositions, gablePrism, hipRoof, jitterGeometry, lamMat,
  shadeGeometry, stdMat, tintMesh,
} from './models.js';

// ===== SECTION: PROPS (M5) =====
// Generated models for the realism pass, registered by name with models.js (registerBuilders, from main.js init)
// and drawn as instanced scenery (scenery.js / roadside.js): more house types, shops, a church, barns and sheds,
// hay bales, hedges and garden walls, grass tufts and flowers, and roadside furniture (reflector posts, lamp posts,
// signs, crash barriers). Everything faces +Z (towards the road, or towards oncoming riders for signs) and stands on
// y = 0. Tint modes as in models.js: 'abs' takes the instance colour, 'mul' multiplies it, 'jit' brightness jitter.
//
// Glowing parts (lamp heads) use GLOW materials, flagged userData.shared so scenery draws them with the very same
// material object; setPropGlow(level) changes them for the time of day (dim by day, bright for bloom at night).
const GLOW = {
  lamp: new THREE.MeshBasicMaterial({ color: 0xffe2b0 }),
  reflector: new THREE.MeshBasicMaterial({ color: 0xff8a2a }),
  reflectorW: new THREE.MeshBasicMaterial({ color: 0xf2f2f2 }),
  window: new THREE.MeshBasicMaterial({ color: 0xffc070 }),
};
for (const m of Object.values(GLOW)) m.userData.shared = true;
const GLOW_BASE = { lamp: [1.0, 0.88, 0.69], reflector: [1.0, 0.54, 0.16], reflectorW: [0.95, 0.95, 0.95], window: [1.0, 0.75, 0.44] };
// level 0 (day) .. 1 (night)
function setPropGlow(level) {
  const k = {
    lamp: lerp(0.5, 3.2, level), reflector: lerp(0.75, 1.6, level), reflectorW: lerp(0.85, 1.5, level), window: lerp(0.35, 2.4, level),
  };
  for (const key of Object.keys(GLOW)) {
    const b = GLOW_BASE[key];
    GLOW[key].color.setRGB(b[0] * k[key], b[1] * k[key], b[2] * k[key]);
  }
}

// ---------- houses and shops ----------
// Semi-detached pair: hipped red-tile roof, two bay windows, porches, a shared chimney.
function buildHouseSemi() {
  const g = new THREE.Group();
  const walls = lamMat(0xb8644a), roof = lamMat(0x8a4634, true), glass = lamMat(0x253039), frame = lamMat(0xefebe2);
  const W = 11, D = 7.5, H = 5.4;
  tintMesh(addBox(g, W, H + 1.2, D, walls, 0, (H - 1.2) / 2, 0), 'abs');
  tintMesh(addMesh(g, hipRoof(W + 0.8, D + 0.8, 2.8), roof, 0, H, 0), 'jit');
  tintMesh(addBox(g, 0.9, 2.4, 1.1, walls, 0, H + 2.2, 0), 'abs');
  for (const sx of [-1, 1]) {
    const bx = sx * 3.0;
    tintMesh(addBox(g, 2.4, 2.7, 0.8, walls, bx, 1.35, D / 2 + 0.4), 'abs');
    addWindow(g, bx, 1.5, D / 2 + 0.8, 1.8, 1.5, 0, glass, frame, false);
    tintMesh(addMesh(g, hipRoof(2.6, 1.0, 0.5), roof, bx, 2.7, D / 2 + 0.4), 'jit');
    addWindow(g, bx, 4.0, D / 2, 1.5, 1.2, 0, glass, frame);
    addWindow(g, sx * 0.9, 1.05, D / 2, 0.95, 2.1, 0, lamMat(sx < 0 ? 0x2c3e5a : 0x6a2a2a), frame, false);
    addBox(g, 1.4, 0.12, 0.9, roof, sx * 0.9, 2.45, D / 2 + 0.45);
    addWindow(g, sx * 1.1, 4.0, D / 2, 0.7, 1.0, 0, glass, frame);
    addWindow(g, sx * 3, 1.5, -D / 2, 1.4, 1.2, Math.PI, glass, frame);
    addWindow(g, sx * 3, 4.0, -D / 2, 1.2, 1.1, Math.PI, glass, frame);
  }
  return g;
}
// Detached cottage: rendered walls, steep dark roof with two dormers and end chimneys.
function buildHouseCottage() {
  const g = new THREE.Group();
  const walls = lamMat(0xe8dfc8), roof = lamMat(0x3f3a36, true), glass = lamMat(0x232b33), frame = lamMat(0xf3efe6);
  const W = 8.5, D = 6, H = 3.4;
  tintMesh(addBox(g, W, H + 1.2, D, walls, 0, (H - 1.2) / 2, 0), 'abs');
  tintMesh(addMesh(g, gablePrism(W, D, 3.4), walls, 0, H, 0), 'abs');
  addSlabRoof(g, W, D, 3.4, 0.4, roof, H, false);
  for (const sx of [-1, 1]) {
    tintMesh(addBox(g, 0.8, 2.6, 0.9, walls, sx * (W / 2 - 0.3), H + 3.0, 0), 'abs');
    addBox(g, 1.6, 1.3, 1.6, walls, sx * 2.0, H + 1.1, D / 2 - 0.5).userData.tint = 'abs';
    addWindow(g, sx * 2.0, H + 1.0, D / 2 + 0.31, 0.8, 0.8, 0, glass, frame, false);
    addMesh(g, gablePrism(1.9, 1.9, 0.8).rotateY(Math.PI / 2), roof, sx * 2.0, H + 1.75, D / 2 - 0.5);
    addWindow(g, sx * 2.4, 1.4, D / 2, 1.2, 1.1, 0, glass, frame);
    addWindow(g, sx * 2.2, 1.4, -D / 2, 1.0, 1.0, Math.PI, glass, frame);
  }
  addWindow(g, 0, 1.0, D / 2, 0.95, 2.0, 0, lamMat(0x3b5a3a), frame, false);
  return g;
}
// Indian two-storey house: flat roof with parapet, balcony, stair head, pastel walls.
function buildHouseIndian2() {
  const g = new THREE.Group();
  const walls = lamMat(0xe9d9a8), trim = lamMat(0xf4f1ea), dark = lamMat(0x22282a), rail = lamMat(0x4a5a58), plinth = lamMat(0x7d6a58);
  const W = 7.5, D = 7, H = 6.4;
  tintMesh(addBox(g, W, H + 0.8, D, walls, 0, (H - 0.8) / 2, 0), 'abs');
  tintMesh(addBox(g, W + 0.1, 0.6, D + 0.1, plinth, 0, 0.0, 0), 'jit');
  addBox(g, W + 0.3, 0.18, D + 0.3, trim, 0, 3.2, 0);
  for (const [x, z, w, d] of [[0, D / 2 - 0.1, W, 0.2], [0, -D / 2 + 0.1, W, 0.2], [W / 2 - 0.1, 0, 0.2, D], [-W / 2 + 0.1, 0, 0.2, D]]) addBox(g, w, 0.9, d, trim, x, H + 0.45, z);
  tintMesh(addBox(g, 2.4, 2.4, 2.6, walls, -2.2, H + 1.2, -1.6), 'abs');
  addBox(g, W - 1.6, 0.15, 1.3, trim, 0.4, 3.15, D / 2 + 0.65);
  addBox(g, W - 1.6, 0.8, 0.06, rail, 0.4, 3.65, D / 2 + 1.28);
  addWindow(g, -2.1, 1.05, D / 2, 1.1, 2.1, 0, lamMat(0x7a4a2a), trim, false);
  addWindow(g, 1.6, 1.5, D / 2, 1.6, 1.2, 0, dark, trim, false);
  addWindow(g, -1.0, 4.6, D / 2, 1.1, 2.0, 0, dark, trim, false);
  addWindow(g, 2.0, 4.7, D / 2, 1.4, 1.1, 0, dark, trim, false);
  for (const sx of [-1, 1]) addWindow(g, sx * W / 2, 4.7, 0, 1.0, 1.0, sx * Math.PI / 2, dark, trim, false);
  return g;
}
// High-street shop: glazed shopfront, fascia board, striped awning, flat above.
function buildShop() {
  const g = new THREE.Group();
  const walls = lamMat(0xc9b79a), roof = lamMat(0x474b53, true), glass = lamMat(0x2c3a44), frame = lamMat(0x26302c);
  const fascia = lamMat(0x1f4d3a), letters = lamMat(0xd8cfa8), awnA = lamMat(0xb83a32), awnB = lamMat(0xf0ebe0);
  const W = 7.5, D = 8, H = 6.8;
  tintMesh(addBox(g, W, H + 1.2, D, walls, 0, (H - 1.2) / 2, 0), 'abs');
  tintMesh(addMesh(g, gablePrism(W, D, 2.2), walls, 0, H, 0), 'abs');
  addSlabRoof(g, W, D, 2.2, 0.3, roof, H, false);
  addBox(g, W - 0.6, 2.5, 0.12, frame, 0, 1.45, D / 2 + 0.02);
  addBox(g, W - 1.0, 2.2, 0.1, glass, 0.4, 1.5, D / 2 + 0.07);
  addBox(g, 1.0, 2.2, 0.1, lamMat(0x3a2a20), -W / 2 + 1.1, 1.3, D / 2 + 0.08);
  tintMesh(addBox(g, W - 0.2, 0.75, 0.18, fascia, 0, 3.15, D / 2 + 0.06), 'jit');
  for (let i = 0; i < 5; i++) addBox(g, 0.55, 0.32, 0.04, letters, -1.6 + i * 0.8, 3.15, D / 2 + 0.16);
  for (let i = 0; i < 6; i++) addBox(g, (W - 0.6) / 6, 0.08, 1.3, i % 2 ? awnB : awnA, -W / 2 + 0.3 + (i + 0.5) * (W - 0.6) / 6, 2.6, D / 2 + 0.65, 0.32, 0, 0);
  for (const x of [-2, 0, 2]) addWindow(g, x, 4.9, D / 2, 1.0, 1.3, 0, glass, lamMat(0xefebe2));
  return g;
}
// Indian roadside shop: rolling shutter, bright painted board, tin awning on poles.
function buildShopIndian() {
  const g = new THREE.Group();
  const walls = lamMat(0xe3d7b8), shutter = lamMat(0x9aa0a2, true), board = lamMat(0x1d6fa8), paint = [lamMat(0xf2c53d), lamMat(0xd8402e), lamMat(0xf4f1ea)];
  const tin = lamMat(0x7f8c86, true), pole = lamMat(0x3b3f40);
  const W = 6, D = 6, H = 3.6;
  tintMesh(addBox(g, W, H + 0.6, D, walls, 0, (H - 0.6) / 2, 0), 'abs');
  addBox(g, W - 0.8, 2.6, 0.1, shutter, 0, 1.3, D / 2 + 0.05);
  for (let i = 0; i < 9; i++) addBox(g, W - 0.8, 0.04, 0.04, lamMat(0x6d7375), 0, 0.2 + i * 0.28, D / 2 + 0.11);
  tintMesh(addBox(g, W + 0.4, 1.0, 0.12, board, 0, H + 0.3, D / 2 + 0.1), 'jit');
  for (let i = 0; i < 4; i++) addBox(g, 0.9, 0.35, 0.04, paint[i % 3], -1.9 + i * 1.25, H + 0.3, D / 2 + 0.18);
  addBox(g, W + 0.6, 0.08, 2.2, tin, 0, 2.95, D / 2 + 1.1, 0.12, 0, 0);
  for (const sx of [-1, 1]) addBox(g, 0.1, 2.9, 0.1, pole, sx * (W / 2 + 0.1), 1.45, D / 2 + 2.1);
  return g;
}
// English parish church: west tower with a spire, nave with a steep roof, lancet windows, a porch.
function buildChurch() {
  const g = new THREE.Group();
  const stone = lamMat(0xa49d8c, true), roof = lamMat(0x4b4f57, true), dark = lamMat(0x1e2228), trim = lamMat(0xbdb6a4);
  const nW = 8, nD = 18, nH = 7;
  tintMesh(addBox(g, nW, nH + 1, nD, stone, 0, (nH - 1) / 2, -nD / 2 + 1), 'jit');
  tintMesh(addMesh(g, gablePrism(nD, nW, 4.6).rotateY(Math.PI / 2), stone, 0, nH, -nD / 2 + 1), 'jit');
  addSlabRoof(g, nD, nW, 4.6, 0.35, roof, nH, true);
  g.children[g.children.length - 1].position.z += -nD / 2 + 1;
  g.children[g.children.length - 2].position.z += -nD / 2 + 1;
  const T = 4.6, tH = 15;
  tintMesh(addBox(g, T, tH + 1, T, stone, 0, (tH - 1) / 2, 2.6), 'jit');
  addBox(g, T + 0.5, 0.5, T + 0.5, trim, 0, tH, 2.6);
  for (const [x, z] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) addBox(g, 0.45, 1.2, 0.45, trim, x * (T / 2), tH + 0.8, 2.6 + z * (T / 2));
  const spire = new THREE.ConeGeometry(T * 0.62, 12, 4, 1).rotateY(Math.PI / 4).translate(0, tH + 6.2, 2.6);
  addMesh(g, spire, roof);
  addBox(g, 0.12, 1.6, 0.12, dark, 0, tH + 13, 2.6);
  addBox(g, 0.9, 0.12, 0.12, dark, 0, tH + 13.3, 2.6);
  addWindow(g, 0, 1.5, 2.6 + T / 2, 1.4, 3.0, 0, dark, trim, false);
  addWindow(g, 0, 8.5, 2.6 + T / 2, 0.8, 2.0, 0, dark, trim, false);
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 4; i++) addWindow(g, sx * nW / 2, 3.6, -2.5 - i * 4, 1.0, 3.0, sx * Math.PI / 2, dark, trim, false);
    addWindow(g, sx * T / 2, 12.2, 2.6, 0.9, 1.6, sx * Math.PI / 2, dark, trim, false);
  }
  // churchyard: a few headstones
  const hs = lamMat(0x8f8b80, true);
  for (let i = 0; i < 8; i++) addBox(g, 0.6, 0.8 + (i % 3) * 0.15, 0.12, hs, (i % 4 - 1.5) * 1.6 + 7.5, 0.35, -2 - Math.floor(i / 4) * 2.2, 0.06 * ((i % 2) - 0.5), 0, 0);
  return g;
}
// Farm barn: tall timber walls (tinted), steep two-pitch roof, big doors.
function buildBarn() {
  const g = new THREE.Group();
  const wood = lamMat(0x8a3a2c, true), roof = lamMat(0x55595c, true), trim = lamMat(0xe9e4d6), dark = lamMat(0x2a2522);
  const W = 9, D = 15, H = 5;
  tintMesh(addBox(g, W, H + 1, D, wood, 0, (H - 1) / 2, 0), 'abs');
  tintMesh(addMesh(g, gablePrism(D, W, 3.8).rotateY(Math.PI / 2), wood, 0, H, 0), 'abs');
  addSlabRoof(g, D, W, 3.8, 0.5, roof, H, true);
  addBox(g, 3.6, 4.0, 0.12, dark, 0, 2.0, D / 2 + 0.02);
  for (const sx of [-1, 1]) addBox(g, 0.16, 4.1, 0.16, trim, sx * 1.85, 2.0, D / 2 + 0.08);
  addBox(g, 3.8, 0.16, 0.16, trim, 0, 4.05, D / 2 + 0.08);
  addBox(g, 4.6, 0.12, 0.1, trim, 0, 2.0, D / 2 + 0.1, 0, 0, 0.72);
  addBox(g, 1.2, 1.0, 0.1, dark, 0, 6.4, D / 2 + 0.02);
  return g;
}
// Open-sided Dutch barn: steel posts, curved roof, a stack of bales inside.
function buildFarmShed() {
  const g = new THREE.Group();
  const steel = lamMat(0x5d6660, true), roofM = lamMat(0x6f7f74, true, { side: THREE.DoubleSide }), hay = lamMat(0xc9b26a, true);
  const W = 9, D = 14, H = 5.5;
  for (const sx of [-1, 1]) for (let i = 0; i < 4; i++) addBox(g, 0.22, H, 0.22, steel, sx * W / 2, H / 2, -D / 2 + i * D / 3);
  const roof = new THREE.CylinderGeometry(W / 2 + 0.4, W / 2 + 0.4, D + 0.6, 12, 1, true, -Math.PI / 2, Math.PI);
  roof.rotateX(-Math.PI / 2).scale(1, 0.45, 1).translate(0, H, 0);
  tintMesh(addMesh(g, roof, roofM), 'jit');
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) {
    tintMesh(addBox(g, 2.1, 0.95, D * 0.8 / 4 - 0.1, hay, -1.1 + (r % 2) * 2.2 - (r === 2 ? 1.1 : 0), 0.5 + r * 0.95, -D * 0.4 + (c + 0.5) * D * 0.8 / 4), 'jit');
  }
  return g;
}

// ---------- farm and garden ----------
function buildHayBale() {
  const g = new THREE.Group();
  const geo = new THREE.CylinderGeometry(0.75, 0.75, 1.2, 14, 2);
  jitterGeometry(geo, 0.05, 61);
  geo.rotateZ(Math.PI / 2).translate(0, 0.72, 0);
  const p = geo.attributes.position, n = p.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const endCap = Math.abs(p.getX(i)) > 0.55 ? 1.12 : 0.92;
    const v = endCap * (0.85 + 0.15 * (p.getY(i) / 1.45));
    col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = v;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  tintMesh(addMesh(g, geo, lamMat(0xd6bf74, false, { vertexColors: true })), 'abs');
  return g;
}
// Hedge span (4 m along Z), clipped and slightly irregular; the instance colour multiplies (foliage).
function buildHedge() {
  const g = new THREE.Group();
  const geo = new THREE.BoxGeometry(1.2, 1.9, 4.1, 2, 3, 5);
  jitterGeometry(geo, 0.16, 77, 0.6);
  geo.translate(0, 0.88, 0);
  shadeGeometry(geo, 0.55, 1.12, 0, 1.9, 0.3, 3);
  tintMesh(addMesh(g, geo, lamMat(0x3f6a2c, true, { vertexColors: true })), 'mul');
  return g;
}
// Low brick front-garden wall span (4 m along Z) with a coping.
function buildGardenWall() {
  const g = new THREE.Group();
  tintMesh(addBox(g, 0.3, 1.0, 4.02, lamMat(0x9c5540, true), 0, 0.3, 0), 'abs');
  addBox(g, 0.4, 0.1, 4.04, lamMat(0xb9b2a4, true), 0, 0.85, 0);
  return g;
}
// Gravel driveway / farm track patch (3 × 8 m).
function buildDriveway() {
  const g = new THREE.Group();
  const geo = new THREE.BoxGeometry(3, 0.16, 8, 3, 1, 6);
  jitterGeometry(geo, 0.03, 81, 0.5);
  tintMesh(addMesh(g, geo.translate(0, 0.0, 0), lamMat(0x8d887c, true)), 'jit');
  return g;
}
// Grass tuft: a fan of thin blades, dark at the root; the instance colour multiplies.
function tuftGeometry(blades, h, spread, seed) {
  const pos = [], col = [];
  for (let i = 0; i < blades; i++) {
    const a = (i / blades) * Math.PI * 2 + Math.sin(seed + i * 2.3) * 0.5;
    const lean = spread * (0.4 + 0.6 * Math.abs(Math.sin(seed * 1.7 + i))), hh = h * (0.65 + 0.35 * Math.abs(Math.cos(seed + i * 1.3)));
    const ca = Math.cos(a), sa = Math.sin(a), w = 0.035;
    pos.push(-sa * w, 0, ca * w, sa * w, 0, -ca * w, ca * lean, hh, sa * lean);
    col.push(0.45, 0.45, 0.45, 0.45, 0.45, 0.45, 1.15, 1.15, 1.15);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  const nrm = geo.attributes.normal;
  for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, nrm.getX(i) * 0.3, 0.95, nrm.getZ(i) * 0.3);   // soft, sky-facing shading
  return geo;
}
function buildGrassTuft() {
  const g = new THREE.Group();
  const mat = lamMat(0x6f8f45, false, { vertexColors: true, side: THREE.DoubleSide });
  tintMesh(addMesh(g, tuftGeometry(9, 0.55, 0.22, 3), mat), 'mul');
  return g;
}
function buildFlowers() {
  const g = new THREE.Group();
  const mat = lamMat(0x6f8f45, false, { vertexColors: true, side: THREE.DoubleSide });
  tintMesh(addMesh(g, tuftGeometry(7, 0.45, 0.18, 7), mat), 'mul');
  const cols = [0xf4f1e4, 0xf2d03a, 0x9d6fd0, 0xe2506a];
  for (let i = 0; i < 7; i++) {
    const a = i * 2.39, r = 0.08 + (i % 3) * 0.09;
    addMesh(g, new THREE.IcosahedronGeometry(0.06, 0), lamMat(cols[i % cols.length], true), Math.cos(a) * r, 0.38 + (i % 2) * 0.12, Math.sin(a) * r);
  }
  return g;
}

// ---------- roadside furniture ----------
function buildReflectorPost() {
  const g = new THREE.Group();
  addBox(g, 0.1, 1.05, 0.13, lamMat(0xeeeeea), 0, 0.5, 0);
  addBox(g, 0.104, 0.2, 0.134, lamMat(0x1a1a1a), 0, 0.82, 0);
  addBox(g, 0.05, 0.12, 0.02, GLOW.reflector, 0, 0.82, 0.068);
  addBox(g, 0.05, 0.12, 0.02, GLOW.reflectorW, 0, 0.82, -0.068);
  return g;
}
// Street lamp: steel column, arm over the road (+Z), lamp head with a glowing underside.
function buildLampPost() {
  const g = new THREE.Group();
  const steel = stdMat(0x6c7075, 0.5, 0.6);
  addMesh(g, new THREE.CylinderGeometry(0.08, 0.13, 7.6, 8).translate(0, 3.8, 0), steel);
  addMesh(g, new THREE.CylinderGeometry(0.22, 0.26, 0.6, 8).translate(0, 0.3, 0), steel);
  addBox(g, 0.09, 0.09, 1.7, steel, 0, 7.55, 0.8, -0.12, 0, 0);
  addBox(g, 0.34, 0.16, 0.75, steel, 0, 7.6, 1.65);
  addBox(g, 0.26, 0.05, 0.6, GLOW.lamp, 0, 7.5, 1.65);
  return g;
}
function postMesh(g, h, x = 0) {
  addMesh(g, new THREE.CylinderGeometry(0.045, 0.045, h, 6).translate(x, h / 2, -0.04), stdMat(0x9a9ea2, 0.45, 0.6));
}
// Chevron board (bend warning): white chevrons on black... read from the front (+Z).
function buildSignChevron() {
  const g = new THREE.Group();
  postMesh(g, 1.6, -0.35); postMesh(g, 1.6, 0.35);
  addBox(g, 1.0, 0.75, 0.04, lamMat(0x1a1a1c), 0, 1.4, 0);
  for (const dx of [-0.22, 0.12]) {
    addBox(g, 0.1, 0.34, 0.02, GLOW.reflectorW, dx, 1.5, 0.03, 0, 0, -0.75);
    addBox(g, 0.1, 0.34, 0.02, GLOW.reflectorW, dx, 1.3, 0.03, 0, 0, 0.75);
  }
  return g;
}
function triGeo(r) {
  const pos = [];
  for (let i = 0; i < 3; i++) {
    const a0 = Math.PI / 2 + (i / 3) * Math.PI * 2, a1 = Math.PI / 2 + ((i + 1) / 3) * Math.PI * 2;
    pos.push(0, 0, 0, Math.cos(a0) * r, Math.sin(a0) * r, 0, Math.cos(a1) * r, Math.sin(a1) * r, 0);
  }
  return fromPositions(pos);
}
// Warning triangle (red border, white face, a dark pictogram bar).
function buildSignWarning() {
  const g = new THREE.Group();
  postMesh(g, 2.1);
  addMesh(g, triGeo(0.62), lamMat(0xc0262a), 0, 1.95, 0.0);
  addMesh(g, triGeo(0.44), lamMat(0xf2f2ee), 0, 1.92, 0.01);
  addBox(g, 0.06, 0.26, 0.01, lamMat(0x1a1a1a), 0, 1.92, 0.02, 0, 0, 0.35);
  addMesh(g, triGeo(0.62).rotateY(Math.PI), lamMat(0x8a8e92), 0, 1.95, -0.01);
  return g;
}
// Round regulatory sign (red ring, white disc); generic, no numbers.
function buildSignRound() {
  const g = new THREE.Group();
  postMesh(g, 2.2);
  addMesh(g, new THREE.CircleGeometry(0.4, 20), lamMat(0xc4262b), 0, 2.0, 0.0);
  addMesh(g, new THREE.CircleGeometry(0.31, 20), lamMat(0xf3f3ef), 0, 2.0, 0.01);
  addBox(g, 0.32, 0.07, 0.01, lamMat(0x1a1a1a), 0, 2.0, 0.02);
  addMesh(g, new THREE.CircleGeometry(0.4, 20).rotateY(Math.PI), lamMat(0x8a8e92), 0, 2.0, -0.01);
  return g;
}
// Direction board on two posts: coloured panel with white border and white "text" bars (no words).
function buildSignDirection() {
  const g = new THREE.Group();
  postMesh(g, 2.6, -0.9); postMesh(g, 2.6, 0.9);
  tintMesh(addBox(g, 2.5, 1.3, 0.06, lamMat(0x1f5b3c), 0, 2.05, 0), 'abs');
  const w = lamMat(0xf2f2ee);
  addBox(g, 2.38, 0.04, 0.02, w, 0, 2.64, 0.04); addBox(g, 2.38, 0.04, 0.02, w, 0, 1.46, 0.04);
  addBox(g, 0.04, 1.18, 0.02, w, -1.19, 2.05, 0.04); addBox(g, 0.04, 1.18, 0.02, w, 1.19, 2.05, 0.04);
  addBox(g, 1.3, 0.14, 0.02, w, -0.3, 2.3, 0.04); addBox(g, 0.9, 0.14, 0.02, w, -0.5, 1.95, 0.04);
  addBox(g, 0.3, 0.3, 0.02, w, 0.75, 2.12, 0.04, 0, 0, Math.PI / 4);
  return g;
}
// Steel W-beam crash barrier, 4 m span along Z, post at the span start; reflects the sky.
function buildGuardrail() {
  const g = new THREE.Group();
  const steel = stdMat(0xb4b9bd, 0.38, 0.75);
  addBox(g, 0.05, 0.16, 4.04, steel, 0.0, 0.66, 0);
  addBox(g, 0.05, 0.16, 4.04, steel, 0.0, 0.5, 0);
  addBox(g, 0.1, 0.05, 4.04, steel, -0.03, 0.58, 0);
  addBox(g, 0.12, 0.85, 0.16, stdMat(0x7d8287, 0.6, 0.5), -0.12, 0.42, -2);
  addBox(g, 0.02, 0.06, 0.12, GLOW.reflectorW, 0.04, 0.58, -1.9);
  return g;
}

const PROP_BUILDERS = {
  house_semi: buildHouseSemi,
  house_cottage: buildHouseCottage,
  house_indian2: buildHouseIndian2,
  shop: buildShop,
  shop_indian: buildShopIndian,
  church: buildChurch,
  barn: buildBarn,
  farm_shed: buildFarmShed,
  hay_bale: buildHayBale,
  hedge: buildHedge,
  garden_wall: buildGardenWall,
  driveway: buildDriveway,
  grass_tuft: buildGrassTuft,
  flowers: buildFlowers,
  reflector_post: buildReflectorPost,
  lamp_post: buildLampPost,
  sign_chevron: buildSignChevron,
  sign_warning: buildSignWarning,
  sign_round: buildSignRound,
  sign_direction: buildSignDirection,
  guardrail: buildGuardrail,
};

export { GLOW, PROP_BUILDERS, setPropGlow };
