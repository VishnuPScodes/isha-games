import * as THREE from 'three';
import { addBox, addEllipsoid, addLimb, addMesh, jitterGeometry, lamMat, tintMesh } from './models.js';

// ===== SECTION: FAUNA (M5) =====
// Grazing animals built from simple shapes, registered as scenery models (main.js init -> registerBuilders) and
// placed in groups by scenery.js: sheep and cows in England and the Alps, goats in the dry hills, camels in the
// desert, cows in India. Each faces +Z and stands on y = 0; the body takes the instance colour ('abs'), so one
// model gives white / cream sheep, brown / black / white cows, and so on. Two poses per animal (head up, grazing)
// break up the herds. ANIMAL_COLOURS lists the coat colours scenery picks from.
const ANIMAL_COLOURS = {
  sheep: [0xe8e2d2, 0xddd5c0, 0xefeadf, 0xcfc6b2, 0x4a423a],
  cow: [0x5a3a26, 0x2a2420, 0xe6e0d4, 0x8a5634, 0xb08860, 0x3b2e26],
  goat: [0x6a5644, 0xe4dccb, 0x2f2924, 0x9c7a56, 0xc9b79c],
  camel: [0xc19a68, 0xb08656, 0xd0ad7c, 0x9c7448],
};

function legs(g, mat, x, z, top, r) {
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) addLimb(g, [sx * x, top, sz * z], [sx * x * 1.05, 0.02, sz * z], r, mat, false);
}

function buildSheep(grazing) {
  const g = new THREE.Group();
  const wool = lamMat(0xe8e2d2, true), dark = lamMat(0x2c2622, true);
  const body = new THREE.IcosahedronGeometry(1, 1);
  jitterGeometry(body, 0.12, 401);
  body.scale(0.42, 0.36, 0.62).translate(0, 0.72, 0);
  tintMesh(addMesh(g, body, wool), 'abs');
  legs(g, dark, 0.2, 0.36, 0.55, 0.045);
  const hy = grazing ? 0.42 : 0.86, hz = grazing ? 0.72 : 0.68;
  addEllipsoid(g, 0.12, 0.13, 0.2, dark, 0, hy, hz, 10).rotation.x = grazing ? 0.9 : 0.2;
  for (const sx of [-1, 1]) addBox(g, 0.12, 0.04, 0.06, dark, sx * 0.13, hy + 0.06, hz - 0.08);
  return g;
}

function buildCow(grazing) {
  const g = new THREE.Group();
  const hide = lamMat(0x5a3a26, true), dark = lamMat(0x221c18, true), horn = lamMat(0xd9d0bc, true), pale = lamMat(0xd8cfbf, true);
  tintMesh(addEllipsoid(g, 0.5, 0.56, 1.05, hide, 0, 1.08, 0, 14), 'abs');
  tintMesh(addEllipsoid(g, 0.4, 0.44, 0.5, hide, 0, 1.12, -0.62, 12), 'abs');
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    addLimb(g, [sx * 0.28, 0.9, sz * 0.62], [sx * 0.3, 0.06, sz * 0.62], 0.085, hide, false).userData.tint = 'abs';
    addBox(g, 0.17, 0.12, 0.2, dark, sx * 0.3, 0.06, sz * 0.62);
  }
  const hy = grazing ? 0.45 : 1.25, hz = grazing ? 1.2 : 1.2;
  const head = addEllipsoid(g, 0.2, 0.24, 0.36, hide, 0, hy, hz, 10);
  head.rotation.x = grazing ? 1.0 : 0.35;
  head.userData.tint = 'abs';
  addLimb(g, [0, 1.15, 0.85], [0, hy + 0.1, hz - 0.15], 0.2, hide, false).userData.tint = 'abs';
  addEllipsoid(g, 0.15, 0.11, 0.1, pale, 0, hy - (grazing ? 0.22 : 0.12), hz + (grazing ? 0.12 : 0.28), 8);
  for (const sx of [-1, 1]) {
    addLimb(g, [sx * 0.12, hy + 0.2, hz - 0.05], [sx * 0.3, hy + 0.32, hz - 0.08], 0.03, horn, false);
    addBox(g, 0.18, 0.06, 0.1, hide, sx * 0.24, hy + 0.12, hz - 0.12).userData.tint = 'abs';
  }
  addLimb(g, [0, 1.3, -1.0], [0, 0.6, -1.12], 0.03, dark, false);
  return g;
}

function buildGoat(grazing) {
  const g = new THREE.Group();
  const coat = lamMat(0x6a5644, true), dark = lamMat(0x241e1a, true), horn = lamMat(0x6f6458, true);
  tintMesh(addEllipsoid(g, 0.24, 0.27, 0.52, coat, 0, 0.66, 0, 12), 'abs');
  legs(g, dark, 0.14, 0.32, 0.5, 0.035);
  const hy = grazing ? 0.32 : 0.92, hz = grazing ? 0.62 : 0.6;
  addLimb(g, [0, 0.78, 0.4], [0, hy + 0.05, hz - 0.08], 0.09, coat, false).userData.tint = 'abs';
  const head = addEllipsoid(g, 0.1, 0.12, 0.2, coat, 0, hy, hz, 10);
  head.rotation.x = grazing ? 1.0 : 0.4;
  head.userData.tint = 'abs';
  for (const sx of [-1, 1]) addLimb(g, [sx * 0.05, hy + 0.1, hz - 0.08], [sx * 0.1, hy + 0.26, hz - 0.22], 0.02, horn, false);
  addBox(g, 0.04, 0.12, 0.04, dark, 0, hy - 0.14, hz + 0.08);
  return g;
}

function buildCamel(grazing) {
  const g = new THREE.Group();
  const coat = lamMat(0xc19a68, true), dark = lamMat(0x6a5038, true);
  tintMesh(addEllipsoid(g, 0.48, 0.5, 1.1, coat, 0, 1.75, 0, 14), 'abs');
  tintMesh(addEllipsoid(g, 0.36, 0.42, 0.5, coat, 0, 2.2, -0.05, 12), 'abs');
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    addLimb(g, [sx * 0.26, 1.55, sz * 0.66], [sx * 0.24, 0.85, sz * 0.7], 0.1, coat, false).userData.tint = 'abs';
    addLimb(g, [sx * 0.24, 0.85, sz * 0.7], [sx * 0.24, 0.05, sz * 0.66], 0.07, coat, false).userData.tint = 'abs';
    addBox(g, 0.2, 0.08, 0.26, dark, sx * 0.24, 0.04, sz * 0.66);
  }
  const top = grazing ? [0, 0.7, 1.9] : [0, 2.55, 1.65];
  addLimb(g, [0, 1.8, 0.95], [0, grazing ? 1.2 : 2.1, 1.45], 0.16, coat, false).userData.tint = 'abs';
  addLimb(g, [0, grazing ? 1.2 : 2.1, 1.45], top, 0.12, coat, false).userData.tint = 'abs';
  const head = addEllipsoid(g, 0.15, 0.17, 0.34, coat, top[0], top[1], top[2] + 0.15, 10);
  head.rotation.x = grazing ? 0.9 : -0.1;
  head.userData.tint = 'abs';
  addLimb(g, [0, 1.85, -1.05], [0, 1.1, -1.15], 0.04, dark, false);
  return g;
}

const FAUNA_BUILDERS = {
  sheep: () => buildSheep(false), sheep_g: () => buildSheep(true),
  cow: () => buildCow(false), cow_g: () => buildCow(true),
  goat: () => buildGoat(false), goat_g: () => buildGoat(true),
  camel: () => buildCamel(false), camel_g: () => buildCamel(true),
};

export { ANIMAL_COLOURS, FAUNA_BUILDERS };
