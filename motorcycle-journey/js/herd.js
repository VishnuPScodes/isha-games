import { TUNING } from './config.js';
import { world } from './state.js';
import { makeSample } from './road.js';
import { terrainHeight } from './terrain.js';
import { player } from './bike.js';
import { SOLID, pushOutCircle } from './collide.js';
import { audio } from './audio.js';

// ===== SECTION: HERD (animals get out of the way) =====
// Sheep, cows, goats and camels are instanced scenery (scenery.js), each remembered here with its slot in the
// chunk's shared instance-matrix buffer. Nobody ever hits an animal: when the bike (or a sliding wreck) comes at one
// fast, it startles with a little hop and trots off sideways out of the bike's path, then stops and stays there.
// If contact still happens, the bike is gently blocked (bike.js resolveShapes via herdContact): no crash, no harm.
// Only fleeing animals rewrite their matrix (and the buffer upload), so a quiet herd costs a distance check.
const RADIUS = { sheep: 0.55, goat: 0.5, cow: 0.95, camel: 1.05 };
const TROT = { sheep: 1, goat: 1.1, cow: 0.85, camel: 1.05 };
const animals = [];
const _hs = makeSample();
const _po = { x: 0, z: 0, moved: 0 };
const EDGE = () => TUNING.road.width / 2 + TUNING.road.shoulder + 1.5;

// Called by scenery.js scenePut for every animal instance (bt: the batch record; its .attr is set at flush).
function registerAnimal(chunk, bt, idx, name, x, y, z, yaw, sx, sy, sz) {
  if (!chunk.herd) { chunk.herd = []; chunk.disposers.push(() => dropChunk(chunk)); }
  const type = name.endsWith('_g') ? name.slice(0, -2) : name;
  const a = {
    bt, idx, type, x, y, z, yaw, sx, sy, sz, r: (RADIUS[type] || 0.6) * sx,
    vx: 0, vz: 0, t: 0, ht: 0, state: 0, cool: 0, dead: false, turn: yaw,
  };
  chunk.herd.push(a);
  animals.push(a);
}
function dropChunk(chunk) {
  for (const a of chunk.herd) a.dead = true;
  chunk.herd.length = 0;
  let j = 0;
  for (let i = 0; i < animals.length; i++) if (!animals[i].dead) animals[j++] = animals[i];
  animals.length = j;
}
function clearHerd() { animals.length = 0; }

function writeMatrix(a, lift) {
  const attr = a.bt.attr;
  if (!attr) return;
  const e = attr.array, o = a.idx * 16, c = Math.cos(a.yaw), s = Math.sin(a.yaw);
  e[o] = c * a.sx; e[o + 1] = 0; e[o + 2] = -s * a.sx;
  e[o + 4] = 0; e[o + 5] = a.sy; e[o + 6] = 0;
  e[o + 8] = s * a.sz; e[o + 9] = 0; e[o + 10] = c * a.sz;
  e[o + 12] = a.x; e[o + 13] = a.y + lift; e[o + 14] = a.z;
  attr.needsUpdate = true;
}

function updateHerd(dt) {
  if (!world.road || dt <= 0 || !animals.length) return;
  const H = TUNING.herd, road = world.road;
  const px = player.x, pz = player.z, vx = player.vx || 0, vz = player.vz || 0;
  const sp = Math.hypot(vx, vz);
  const range = Math.min(H.fleeMax, H.fleeDist + sp * H.fleePerSpeed);
  let startled = 0;
  for (let i = 0; i < animals.length; i++) {
    const a = animals[i];
    if (!a.bt.attr) continue;                                   // its chunk is still being built
    if (a.cool > 0) a.cool -= dt;
    const dx = a.x - px, dz = a.z - pz;
    if (a.state === 0) {
      if (sp < H.minSpeed || a.cool > 0) continue;
      const d2 = dx * dx + dz * dz;
      if (d2 > (range + 3) * (range + 3)) continue;
      // in (or near) the bike's path?
      const along = (dx * vx + dz * vz) / sp, perp = (dx * vz - dz * vx) / sp;
      if (!(d2 < 16 || (along > -2 && along < range && Math.abs(perp) < 3.5 + a.r + along * 0.2))) continue;
      // trot off sideways (away from the path), a little ahead, with some randomness
      const sd = perp >= 0 ? 1 : -1;
      let fx = (vz / sp) * sd + (vx / sp) * 0.35, fz = (-vx / sp) * sd + (vz / sp) * 0.35;
      const j = (Math.random() - 0.5) * 0.7, cj = Math.cos(j), sj = Math.sin(j);
      const rx = fx * cj - fz * sj, rz = fx * sj + fz * cj;
      fx = rx; fz = rz;
      // never onto the road: if the way out heads for the asphalt, go the other way
      road.project(a.x, a.z, road.sAtZ(a.z), _hs);
      const towardRoad = (fx * _hs.rx + fz * _hs.rz) * Math.sign(_hs.lat) < 0;
      if (towardRoad && Math.abs(_hs.lat) < EDGE() + 8) { fx = -fx; fz = -fz; }
      const v = H.trot * (TROT[a.type] || 1) * (0.85 + Math.random() * 0.3);
      a.vx = fx * v; a.vz = fz * v;
      a.state = 1; a.t = H.trotSeconds * (0.8 + Math.random() * 0.5); a.ht = 0;
      startled++;
    }
    // trotting
    a.t -= dt; a.ht += dt;
    let nx = a.x + a.vx * dt, nz = a.z + a.vz * dt;
    road.project(nx, nz, road.sAtZ(nz), _hs);
    if (Math.abs(_hs.lat) < EDGE()) { nx = a.x; nz = a.z; a.vx = -a.vx; a.vz = -a.vz; }
    pushOutCircle(nx, nz, a.r, a.y, 1.5, SOLID, _po);
    a.x = _po.x; a.z = _po.z;
    a.y = terrainHeight(a.x, a.z, _hs.s) - 0.03;
    const want = Math.atan2(a.vx, a.vz);
    let dy = want - a.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    a.yaw += dy * Math.min(1, dt * 9);
    // startled hop first, then a light trotting bounce
    const lift = a.ht < 0.32 ? TUNING.herd.hop * Math.sin(Math.PI * a.ht / 0.32) : 0.05 * Math.abs(Math.sin(a.ht * 11));
    if (a.t <= 0) { a.state = 0; a.cool = 1.2; a.vx = a.vz = 0; writeMatrix(a, 0); continue; }
    writeMatrix(a, lift);
  }
  if (startled) audio.cue?.('startle', Math.min(1, startled / 4));
}

// Gentle block: the deepest overlap of a circle with an animal (out: nx, nz towards the circle, depth).
function herdContact(x, z, r, out) {
  out.hit = false; out.depth = 0;
  for (let i = 0; i < animals.length; i++) {
    const a = animals[i], dx = x - a.x, dz = z - a.z, rr = r + a.r;
    if (Math.abs(dx) > rr || Math.abs(dz) > rr) continue;
    const d2 = dx * dx + dz * dz;
    if (d2 >= rr * rr) continue;
    const d = Math.sqrt(d2) || 1e-3, depth = rr - d;
    if (depth > out.depth) { out.hit = true; out.depth = depth; out.nx = dx / d; out.nz = dz / d; }
  }
  return out.hit;
}

export { clearHerd, herdContact, registerAnimal, updateHerd };
