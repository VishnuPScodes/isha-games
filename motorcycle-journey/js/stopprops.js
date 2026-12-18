import * as THREE from 'three';
import { mulberry32 } from './util.js';

// ===== SECTION: STOP PROPS (generated set pieces for the stop moments) =====
// Everything here is built on demand (never at load time) and owned by the moment that builds it:
// stops.js disposes geometry, materials and textures when the moment is cleaned up.
// Each builder returns a THREE.Group; animated pieces return { group, update(dt, t) }.

const lam = (color, extra) => new THREE.MeshLambertMaterial({ color, ...(extra || {}) });
function box(parent, w, h, d, mat, x, y, z, ry = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.rotation.y = ry;
  parent.add(m);
  return m;
}
function mesh(parent, geo, mat, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  parent.add(m);
  return m;
}

// Soft radial glow texture (flames, burner, lamps).
function glowTexture(inner = 'rgba(255,240,200,1)', mid = 'rgba(255,150,50,0.55)', size = 128, stretch = 1) {
  const c = document.createElement('canvas');
  c.width = size; c.height = Math.round(size * stretch);
  const g = c.getContext('2d');
  g.save();
  g.scale(1, stretch);
  const r = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  r.addColorStop(0, inner); r.addColorStop(0.35, mid); r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, size, size);
  g.restore();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
function glowSprite(tex, color, scale, opacity = 1) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  }));
  s.scale.set(scale, scale, 1);
  return s;
}

// ---- London skyline: generic towers, a domed cathedral-like building and a riverside wheel ----
// Built along local X (about 640 m wide), facing -Z (towards the viewer). Bases sink 45 m so hills hide them.
function buildSkyline(seed = 7) {
  const rnd = mulberry32(seed);
  const g = new THREE.Group();
  g.name = 'skyline';
  const far = lam(0x66768a), mid = lam(0x56657a), near = lam(0x4a586b), glass = lam(0x7d8ea3);
  const sink = 45;
  // low and mid-rise blocks
  for (let i = 0; i < 70; i++) {
    const x = (rnd() - 0.5) * 640, z = (rnd() - 0.3) * 90;
    const central = Math.exp(-((x - 60) * (x - 60)) / (2 * 120 * 120));
    const h = 14 + rnd() * 26 + central * rnd() * 55;
    const w = 14 + rnd() * 26, d = 14 + rnd() * 24;
    const mat = z > 30 ? far : z > 0 ? mid : near;
    box(g, w, h + sink, d, mat, x, (h - sink) / 2, z, (rnd() - 0.5) * 0.3);
  }
  // the city cluster: tall towers
  const towers = [[40, 150, 'spire'], [85, 132, 'box'], [118, 118, 'round'], [5, 105, 'box'], [150, 96, 'box'], [-30, 88, 'stepped']];
  for (const [x, h, type] of towers) {
    const z = 20 + rnd() * 25;
    if (type === 'spire') {
      const geo = new THREE.ConeGeometry(26, h + sink, 4, 1);
      mesh(g, geo, glass, x, (h - sink) / 2, z, 0, Math.PI / 4 + 0.2);
    } else if (type === 'round') {
      const pts = [];
      for (let i = 0; i <= 12; i++) { const u = i / 12; pts.push(new THREE.Vector2(Math.max(0.5, 15 * Math.sin(Math.PI * (0.15 + 0.8 * u)) * (1 - u * 0.3)), u * h)); }
      mesh(g, new THREE.LatheGeometry(pts, 20), glass, x, 0, z);
      box(g, 22, sink, 22, glass, x, -sink / 2, z);
    } else if (type === 'stepped') {
      box(g, 30, h * 0.6 + sink, 30, mid, x, (h * 0.6 - sink) / 2, z);
      box(g, 22, h * 0.3, 22, mid, x, h * 0.6 + h * 0.15, z);
      box(g, 12, h * 0.1, 12, mid, x, h * 0.9 + h * 0.05, z);
    } else {
      box(g, 24 + rnd() * 10, h + sink, 24 + rnd() * 10, rnd() < 0.5 ? glass : mid, x, (h - sink) / 2, z);
    }
  }
  // domed building
  {
    const x = -140, z = 5, stone = lam(0x6c7686);
    box(g, 70, 26 + sink, 40, stone, x, (26 - sink) / 2, z);
    mesh(g, new THREE.CylinderGeometry(17, 18, 16, 24), stone, x, 34, z);
    mesh(g, new THREE.CylinderGeometry(19, 19, 3, 24), stone, x, 27.5, z);
    mesh(g, new THREE.SphereGeometry(16.5, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), stone, x, 42, z);
    mesh(g, new THREE.CylinderGeometry(2.6, 3.2, 8, 10), stone, x, 61, z);
    mesh(g, new THREE.ConeGeometry(2.4, 6, 10), stone, x, 68, z);
    for (const sx of [-1, 1]) {
      box(g, 9, 30 + sink, 9, stone, x + sx * 30, (30 - sink) / 2 + 8, z - 18);
      mesh(g, new THREE.ConeGeometry(4.5, 10, 8), stone, x + sx * 30, 43, z - 18);
    }
  }
  // riverside wheel (rim, spokes, capsules, A-frame legs), turned a little to read as an ellipse
  {
    const w = new THREE.Group();
    const steel = lam(0x8a95a3), R = 60;
    mesh(w, new THREE.TorusGeometry(R, 1.1, 6, 72), steel);
    mesh(w, new THREE.TorusGeometry(R - 4, 0.5, 4, 72), steel);
    mesh(w, new THREE.CylinderGeometry(3, 3, 6, 12), steel, 0, 0, 0, Math.PI / 2, 0, 0);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const sp = mesh(w, new THREE.CylinderGeometry(0.25, 0.25, R, 4), steel, Math.cos(a) * R / 2, Math.sin(a) * R / 2, 0);
      sp.rotation.z = a - Math.PI / 2;
    }
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      mesh(w, new THREE.CapsuleGeometry(1.6, 2.4, 2, 6), steel, Math.cos(a) * (R + 2), Math.sin(a) * (R + 2), 0, 0, 0, Math.PI / 2);
    }
    for (const sz of [-1, 1]) {
      const leg = mesh(w, new THREE.CylinderGeometry(1, 1.4, R * 1.25, 6), steel, R * 0.35, -R * 0.55, sz * 6);
      leg.rotation.z = 0.55;
    }
    w.position.set(-250, R + 4, -10);
    w.rotation.y = 0.55;
    g.add(w);
    box(g, 60, sink, 30, near, -250, -sink / 2, -10);
  }
  return g;
}

// ---- Hot-air balloon: lathe envelope with coloured gores, basket, ropes, burner glow ----
// Origin at the basket floor. Envelope mouth at y 4.6, crown at ~22.7.
const BALLOON_PALETTES = [
  [0xd8402f, 0xf2c14e], [0x2f6fb5, 0xf3efe4], [0x3f9a5b, 0xf2c14e, 0xe0783a], [0x8a4fa8, 0xef8fb0],
  [0xe8742f, 0xf6efe0], [0x2c9a9a, 0xf1e3c0], [0xc9334f, 0x2d4f8f, 0xf3efe4], [0xf2b632, 0x8c3b2a],
];
let _glowTex = null;
function getGlowTex() { if (!_glowTex) _glowTex = glowTexture(); return _glowTex; }

function buildBalloon(paletteIndex, seed = 1) {
  const rnd = mulberry32(seed);
  const pal = BALLOON_PALETTES[paletteIndex % BALLOON_PALETTES.length];
  const g = new THREE.Group();
  const prof = [[1.5, 0], [2.4, 1.4], [4.3, 3.4], [6.3, 5.9], [7.5, 8.4], [7.9, 10.9], [7.5, 13.4], [6.3, 15.5], [4.4, 17.1], [2.2, 17.9], [0.01, 18.1]];
  const pts = prof.map(([r, y]) => new THREE.Vector2(r, y));
  const geo = new THREE.LatheGeometry(pts, 36).toNonIndexed();
  const pos = geo.attributes.position, n = pos.count, col = new Float32Array(n * 3);
  const gores = 12, banded = rnd() < 0.5, c = new THREE.Color();
  for (let i = 0; i < n; i += 3) {
    const cx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
    const cy = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3;
    const cz = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    const a = Math.atan2(cx, cz) + Math.PI;
    const gi = Math.floor((a / (Math.PI * 2)) * gores) % gores;
    let hex = pal[gi % pal.length];
    if (banded && cy > 9.5 && cy < 12) hex = pal[(gi + 1) % pal.length];
    if (cy < 2.2) hex = 0x3a2a20;                         // scoop near the mouth
    c.setHex(hex);                                        // setHex converts sRGB to the linear working space
    for (let k = 0; k < 3; k++) { col[(i + k) * 3] = c.r; col[(i + k) * 3 + 1] = c.g; col[(i + k) * 3 + 2] = c.b; }
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const envMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, emissive: 0xff8a30, emissiveIntensity: 0 });
  const env = mesh(g, geo, envMat, 0, 4.6, 0);
  env.castShadow = true;
  // basket and burner frame
  const wicker = lam(0x7a5530), dark = lam(0x2a2622);
  box(g, 1.3, 1.0, 1.3, wicker, 0, 0.5, 0);
  box(g, 1.38, 0.08, 1.38, dark, 0, 1.02, 0);
  mesh(g, new THREE.CylinderGeometry(0.28, 0.32, 0.45, 10), dark, 0, 3.3, 0);
  const lines = [];
  for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    lines.push(sx * 0.62, 1.05, sz * 0.62, sx * 0.25, 3.2, sz * 0.25);
    lines.push(sx * 0.25, 3.2, sz * 0.25, sx * 1.1, 4.7, sz * 1.1);
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
  g.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x2a2420 })));
  const flame = glowSprite(getGlowTex(), 0xffb060, 2.4, 0);
  flame.position.set(0, 4.0, 0);
  g.add(flame);
  // burner bursts
  const st = { next: 1 + rnd() * 6, burn: 0 };
  function update(dt) {
    st.next -= dt;
    if (st.next <= 0) { st.burn = 1.4 + rnd() * 1.8; st.next = st.burn + 5 + rnd() * 9; }
    if (st.burn > 0) st.burn -= dt;
    const on = st.burn > 0 ? 0.75 + 0.25 * Math.sin(performance.now() * 0.03 + seed) : 0;
    const k = flame.material.opacity + (on - flame.material.opacity) * Math.min(1, dt * 10);
    flame.material.opacity = k;
    flame.scale.setScalar(2 + k * 1.4);
    envMat.emissiveIntensity = k * 0.22;
  }
  return { group: g, update, isBurning: () => st.burn > 0 };
}

// ---- Campfire: logs, stone ring, layered flame sprites, rising embers, flickering warm light ----
function buildCampfire(seed = 3) {
  const rnd = mulberry32(seed);
  const g = new THREE.Group();
  const log = lam(0x3a2a1c), charred = lam(0x1c1612), stone = lam(0x6d6660, { flatShading: true });
  mesh(g, new THREE.CircleGeometry(0.75, 20), lam(0x15110e), 0, 0.02, 0, -Math.PI / 2);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const m = mesh(g, new THREE.CylinderGeometry(0.06, 0.075, 0.95, 7), i % 2 ? log : charred, Math.cos(a) * 0.16, 0.2, Math.sin(a) * 0.16);
    m.rotation.set(0, -a, 1.05);
    m.rotation.order = 'YZX';
  }
  for (let i = 0; i < 11; i++) {
    const a = (i / 11) * Math.PI * 2;
    const s = 0.09 + rnd() * 0.06;
    mesh(g, new THREE.DodecahedronGeometry(s, 0), stone, Math.cos(a) * 0.62, s * 0.6, Math.sin(a) * 0.62, rnd(), rnd(), rnd());
  }
  const tex = glowTexture('rgba(255,250,220,1)', 'rgba(255,140,40,0.6)', 128, 1);
  const flames = [];
  const layers = [[0xff7a20, 1.5, 0.55, 0.85], [0xffa040, 1.1, 0.5, 0.95], [0xffe0a0, 0.6, 0.38, 1.0]];
  for (const [color, h, y, op] of layers) {
    for (let k = 0; k < 2; k++) {
      const s = glowSprite(tex, color, h, op);
      s.position.set((k - 0.5) * 0.12, y, 0);
      s.userData = { base: h, y, ph: rnd() * 10, op };
      g.add(s);
      flames.push(s);
    }
  }
  const halo = glowSprite(tex, 0xff8a30, 4.2, 0.18);
  halo.position.y = 0.5;
  g.add(halo);
  const light = new THREE.PointLight(0xff8a3c, 26, 26, 2);
  light.position.set(0, 0.9, 0);
  g.add(light);
  // embers
  const N = 48, epos = new Float32Array(N * 3), life = new Float32Array(N), vel = new Float32Array(N * 3);
  const respawn = (i) => {
    epos[i * 3] = (rnd() - 0.5) * 0.4; epos[i * 3 + 1] = 0.3 + rnd() * 0.3; epos[i * 3 + 2] = (rnd() - 0.5) * 0.4;
    vel[i * 3] = (rnd() - 0.5) * 0.25; vel[i * 3 + 1] = 0.7 + rnd() * 0.9; vel[i * 3 + 2] = (rnd() - 0.5) * 0.25;
    life[i] = 1.2 + rnd() * 2.2;
  };
  for (let i = 0; i < N; i++) { respawn(i); life[i] *= rnd(); }
  const eg = new THREE.BufferGeometry();
  eg.setAttribute('position', new THREE.BufferAttribute(epos, 3));
  const embers = new THREE.Points(eg, new THREE.PointsMaterial({
    color: 0xffa040, size: 0.05, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  embers.frustumCulled = false;
  g.add(embers);
  let t = 0;
  function update(dt) {
    t += dt;
    const n = 0.5 + 0.5 * Math.sin(t * 7.3) * Math.sin(t * 3.1 + 1.7) + 0.25 * Math.sin(t * 17.0);
    light.intensity = 20 + 12 * n;
    for (const s of flames) {
      const u = s.userData, f = Math.sin(t * 9 + u.ph) * 0.12 + Math.sin(t * 15.7 + u.ph * 2) * 0.08;
      s.scale.set(u.base * (0.85 + f), u.base * (1.25 + f * 1.6), 1);
      s.position.y = u.y + u.base * 0.18 * (1 + f);
      s.material.opacity = u.op * (0.8 + 0.2 * n);
    }
    halo.material.opacity = 0.14 + 0.08 * n;
    for (let i = 0; i < N; i++) {
      life[i] -= dt;
      if (life[i] <= 0) { respawn(i); continue; }
      epos[i * 3] += (vel[i * 3] + Math.sin(t * 2 + i) * 0.15) * dt;
      epos[i * 3 + 1] += vel[i * 3 + 1] * dt;
      epos[i * 3 + 2] += vel[i * 3 + 2] * dt;
    }
    eg.attributes.position.needsUpdate = true;
  }
  return { group: g, update };
}

// Woven rug (canvas pattern). w x d metres, lying on the ground.
function buildRug(w, d, colors = ['#8a2f25', '#d9a441', '#2f3f5f', '#efe2c4'], seed = 5) {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const x = c.getContext('2d');
  x.fillStyle = colors[0]; x.fillRect(0, 0, 128, 128);
  x.fillStyle = colors[3]; x.fillRect(6, 6, 116, 116);
  x.fillStyle = colors[0]; x.fillRect(10, 10, 108, 108);
  for (let i = 0; i < 6; i++) {
    x.fillStyle = colors[1 + (i % 2)];
    x.fillRect(16, 18 + i * 16, 96, 6);
  }
  x.fillStyle = colors[3];
  for (let i = 0; i < 3; i++) { x.beginPath(); x.moveTo(64, 30 + i * 30); x.lineTo(76, 42 + i * 30); x.lineTo(64, 54 + i * 30); x.lineTo(52, 42 + i * 30); x.fill(); }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const g = new THREE.Group();
  const m = mesh(g, new THREE.BoxGeometry(w, 0.02, d), new THREE.MeshLambertMaterial({ map: tex }), 0, 0.012, 0);
  m.receiveShadow = true;
  return g;
}

// ---- Desert camp tent: sagging woven roof on poles, back and side walls, open front, rug and cushions ----
// Faces +Z (open side). About 6 m wide, 4 m deep.
function buildTent() {
  const g = new THREE.Group();
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const x = c.getContext('2d');
  x.fillStyle = '#2b2320'; x.fillRect(0, 0, 64, 64);
  for (let i = 0; i < 64; i += 8) { x.fillStyle = i % 16 ? '#3a2f29' : '#c9b48e'; x.fillRect(0, i, 64, i % 16 ? 3 : 1); }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  const cloth = new THREE.MeshLambertMaterial({ map: tex, side: THREE.DoubleSide });
  const roof = new THREE.PlaneGeometry(6.4, 4.4, 8, 6);
  const rp = roof.attributes.position;
  for (let i = 0; i < rp.count; i++) {
    const u = rp.getX(i) / 3.2, v = rp.getY(i) / 2.2;
    rp.setZ(i, -0.25 * (1 - u * u) * (1 - v * v) * 1.6 + 0.0);
  }
  roof.computeVertexNormals();
  const r = mesh(g, roof, cloth, 0, 0, 0, -Math.PI / 2 + 0.1, 0, 0);
  r.position.set(0, 1.95, 0);
  r.castShadow = true;
  const back = mesh(g, new THREE.PlaneGeometry(6.2, 1.75), cloth, 0, 0.88, -2.1);
  back.castShadow = true;
  for (const sx of [-1, 1]) mesh(g, new THREE.PlaneGeometry(4.2, 1.8), cloth, sx * 3.1, 0.9, 0, 0, Math.PI / 2, 0);
  const pole = lam(0x5a4430);
  for (const [px, pz, h] of [[-3, 2.1, 2.2], [0, 2.1, 2.35], [3, 2.1, 2.2], [-3, -2.1, 1.75], [3, -2.1, 1.75], [0, 0, 2.35]]) {
    mesh(g, new THREE.CylinderGeometry(0.04, 0.05, h, 6), pole, px, h / 2, pz);
  }
  const rug = buildRug(4.6, 2.8, ['#6e2a22', '#c99a3e', '#2c3550', '#e8d9b8']);
  rug.position.set(0, 0, -0.4);
  g.add(rug);
  const cushion = [lam(0x8c3324), lam(0x3c4f7a), lam(0xb8862f)];
  for (let i = 0; i < 6; i++) {
    const cm = new THREE.Mesh(new THREE.SphereGeometry(0.3, 12, 8), cushion[i % 3]);
    cm.scale.set(1.3, 0.55, 0.8);
    cm.position.set(-2.2 + i * 0.88, 0.17, -1.7);
    g.add(cm);
  }
  // lantern
  const lantern = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.24, 0.16), new THREE.MeshBasicMaterial({ color: 0xffc070 }));
  lantern.position.set(1.8, 0.14, -1.2);
  g.add(lantern);
  const lg = glowSprite(getGlowTex(), 0xffa050, 1.4, 0.55);
  lg.position.copy(lantern.position);
  g.add(lg);
  return g;
}

// ---- Entrance gate (generic, no branding): stone pillars with stepped base and capital, lintel with a
// cornice and a stepped crown, low flanking walls and two lamps. Spans the road (inner width ~13 m), faces ±Z.
function buildGate() {
  const g = new THREE.Group();
  const stone = lam(0xcfc2a8), dark = lam(0xa8987a), trim = lam(0x8c6b45);
  for (const sx of [-1, 1]) {
    const x = sx * 7.4;
    box(g, 2.4, 0.5, 2.4, dark, x, 0.25, 0);
    box(g, 2.0, 0.5, 2.0, stone, x, 0.75, 0);
    box(g, 1.6, 6.4, 1.6, stone, x, 4.2, 0);
    box(g, 1.75, 0.18, 1.75, trim, x, 2.0, 0);
    box(g, 2.0, 0.35, 2.0, dark, x, 7.55, 0);
    box(g, 2.2, 0.3, 2.2, stone, x, 7.85, 0);
    // lamp
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffd090 }));
    lamp.position.set(x, 8.35, 0);
    g.add(lamp);
    const glow = glowSprite(getGlowTex(), 0xffa860, 2.6, 0.5);
    glow.position.copy(lamp.position);
    g.add(glow);
    // low wall
    box(g, 9, 1.2, 0.6, stone, x + sx * 5.3, 0.6, 0);
    box(g, 9.2, 0.15, 0.75, dark, x + sx * 5.3, 1.25, 0);
  }
  box(g, 17.2, 1.1, 1.9, stone, 0, 8.6, 0);
  box(g, 17.8, 0.25, 2.2, dark, 0, 9.25, 0);
  box(g, 15.8, 0.3, 1.4, trim, 0, 7.9, 0);
  box(g, 6, 0.6, 1.5, stone, 0, 9.65, 0);
  box(g, 3.6, 0.5, 1.2, stone, 0, 10.2, 0);
  box(g, 1.6, 0.45, 0.9, dark, 0, 10.65, 0);
  g.traverse((o) => { if (o.isMesh && o.material !== undefined && !o.material.isMeshBasicMaterial) { o.castShadow = true; o.receiveShadow = true; } });
  return g;
}

// ---- Distant hills as layered silhouettes (no fog, flat colour) ----
// Arc of `span` radians around local +Z at radius dist. heights: function(u 0..1) -> metres.
function buildHillLayer(dist, span, heightFn, color, below = 80) {
  const seg = 120, pos = [], idx = [];
  for (let i = 0; i <= seg; i++) {
    const u = i / seg, a = (u - 0.5) * span;
    const x = Math.sin(a) * dist, z = Math.cos(a) * dist;
    pos.push(x, -below, z, x, heightFn(u), z);
  }
  for (let i = 0; i < seg; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, fog: false, side: THREE.DoubleSide }));
  m.frustumCulled = false;
  return m;
}
// Velliangiri-like range: seven rounded hills in the far layer, softer ridges in front.
function buildHills(horizonColor) {
  const g = new THREE.Group();
  const hz = new THREE.Color(horizonColor);
  const col = (k, tint) => new THREE.Color(tint).lerp(hz, k);
  const peaks = (u, list, base) => {
    let h = base;
    for (const [c, w, a] of list) h = Math.max(h, a * Math.exp(-((u - c) * (u - c)) / (2 * w * w)));
    return h;
  };
  const seven = [[0.2, 0.05, 210], [0.3, 0.045, 250], [0.39, 0.04, 280], [0.47, 0.05, 330], [0.56, 0.045, 300], [0.64, 0.04, 260], [0.74, 0.05, 230]];
  g.add(buildHillLayer(1750, 1.5, (u) => peaks(u, seven, 70 + 30 * Math.sin(u * 20)), col(0.45, 0x5e5a7c)));
  const midL = [[0.1, 0.08, 150], [0.33, 0.07, 120], [0.6, 0.09, 165], [0.88, 0.07, 140]];
  g.add(buildHillLayer(1250, 1.7, (u) => peaks(u, midL, 50 + 20 * Math.sin(u * 31)), col(0.3, 0x47435e)));
  const nearL = [[0.05, 0.07, 90], [0.25, 0.06, 70], [0.78, 0.07, 95], [0.95, 0.05, 80]];
  g.add(buildHillLayer(850, 1.9, (u) => peaks(u, nearL, 30 + 12 * Math.sin(u * 47)), col(0.18, 0x343447)));
  return g;
}

export { BALLOON_PALETTES, buildBalloon, buildCampfire, buildGate, buildHills, buildRug, buildSkyline, buildTent, glowSprite, glowTexture };
