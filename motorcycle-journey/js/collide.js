// ===== SECTION: SOLID WORLD (collision shapes) =====
// Cheap 2D collision shapes on the ground plane (x, z) with a vertical extent (y0..y1), kept in a spatial hash so a
// physics step only looks at nearby shapes. Shapes are registered when scenery / props / landmarks are placed
// (scenery.js registerSceneryCollider, factmarkers.js, landmarks.js) and removed with their owner (a chunk, or the
// per-leg landmark owner): addCircle / addBox push onto owner.colShapes, removeOwner(owner) takes them all out.
//   circle: tree trunks, poles, posts, rocks, cairns, hay bales      box: buildings, walls, fences, landmark parts
// flags: SOLID (bike, rider and wreck collide), SOFT (passable but slows: garden hedges), CAM (the chase camera is
// kept out of it: big shapes only, so thin posts never make the camera jump).
// Queries never allocate: results go into caller-owned objects, and a query stamp skips shapes seen twice.
// Pure maths: imports nothing but config, so the headless sim can test it.
import { TUNING } from './config.js';

const SOLID = 1, SOFT = 2, CAM = 4;
const CELL = 8;
const _cells = new Map();
let _stamp = 1;
const stats = { shapes: 0 };

function cellKey(ix, iz) { return (ix + 32768) * 65536 + (iz + 32768); }

function makeShape(type, x, z, flags, y0, y1) {
  return { type, x, z, r: 0, hx: 0, hz: 0, c: 1, s: 0, br: 0, y0, y1, flags, mark: 0, ix0: 0, ix1: 0, iz0: 0, iz1: 0 };
}
function insert(owner, sh) {
  sh.ix0 = Math.floor((sh.x - sh.br) / CELL); sh.ix1 = Math.floor((sh.x + sh.br) / CELL);
  sh.iz0 = Math.floor((sh.z - sh.br) / CELL); sh.iz1 = Math.floor((sh.z + sh.br) / CELL);
  for (let ix = sh.ix0; ix <= sh.ix1; ix++) {
    for (let iz = sh.iz0; iz <= sh.iz1; iz++) {
      const k = cellKey(ix, iz);
      let list = _cells.get(k);
      if (!list) { list = []; _cells.set(k, list); }
      list.push(sh);
    }
  }
  if (!owner.colShapes) owner.colShapes = [];
  owner.colShapes.push(sh);
  stats.shapes++;
  return sh;
}

// Circle of radius r centred at (x, z), from height y0 to y1.
function addCircle(owner, x, z, r, y0, y1, flags = SOLID) {
  const sh = makeShape(0, x, z, flags, y0, y1);
  sh.r = r; sh.br = r;
  return insert(owner, sh);
}
// Oriented box: centre (x, z), half extents hx along the box's local X and hz along its local Z, turned by yaw the
// three.js way (rotation.y = yaw: local X -> world (cos yaw, -sin yaw), local Z -> world (sin yaw, cos yaw)).
function addBox(owner, x, z, hx, hz, yaw, y0, y1, flags = SOLID) {
  const sh = makeShape(1, x, z, flags, y0, y1);
  sh.hx = hx; sh.hz = hz; sh.c = Math.cos(yaw); sh.s = Math.sin(yaw); sh.br = Math.hypot(hx, hz);
  return insert(owner, sh);
}

function removeOwner(owner) {
  const list = owner && owner.colShapes;
  if (!list) return;
  for (let i = 0; i < list.length; i++) {
    const sh = list[i];
    for (let ix = sh.ix0; ix <= sh.ix1; ix++) {
      for (let iz = sh.iz0; iz <= sh.iz1; iz++) {
        const k = cellKey(ix, iz), cell = _cells.get(k);
        if (!cell) continue;
        const j = cell.indexOf(sh);
        if (j >= 0) { cell[j] = cell[cell.length - 1]; cell.pop(); }
        if (!cell.length) _cells.delete(k);
      }
    }
  }
  stats.shapes -= list.length;
  list.length = 0;
}
function clearAllShapes() { _cells.clear(); stats.shapes = 0; }

// ---- circle vs one shape: penetration depth and the push-out normal (from the shape towards the circle) ----
function circleVsShape(sh, x, z, r, out) {
  const dx = x - sh.x, dz = z - sh.z;
  if (sh.type === 0) {
    const rr = r + sh.r, d2 = dx * dx + dz * dz;
    if (d2 >= rr * rr) return false;
    const d = Math.sqrt(d2);
    if (d > 1e-6) { out.nx = dx / d; out.nz = dz / d; } else { out.nx = 1; out.nz = 0; }
    out.depth = rr - d;
    return true;
  }
  const c = sh.c, s = sh.s;
  const lx = dx * c - dz * s, lz = dx * s + dz * c;          // into the box's frame
  const qx = lx < -sh.hx ? -sh.hx : lx > sh.hx ? sh.hx : lx;
  const qz = lz < -sh.hz ? -sh.hz : lz > sh.hz ? sh.hz : lz;
  let nlx, nlz;
  if (qx !== lx || qz !== lz) {                              // centre outside: nearest point on the box
    const ex = lx - qx, ez = lz - qz, d2 = ex * ex + ez * ez;
    if (d2 >= r * r) return false;
    const d = Math.sqrt(d2);
    nlx = ex / d; nlz = ez / d;
    out.depth = r - d;
  } else {                                                   // centre inside: out through the nearest face
    const px = sh.hx - Math.abs(lx), pz = sh.hz - Math.abs(lz);
    if (px < pz) { nlx = lx >= 0 ? 1 : -1; nlz = 0; out.depth = px + r; }
    else { nlx = 0; nlz = lz >= 0 ? 1 : -1; out.depth = pz + r; }
  }
  out.nx = nlx * c + nlz * s;                                // back to world
  out.nz = -nlx * s + nlz * c;
  return true;
}

// Deepest contact of a circle (x, z, radius r, standing from y to y + h) against shapes with any of `mask`'s flags.
// out: { hit, nx, nz, depth, shape }. Returns out.hit.
const _tmp = { nx: 0, nz: 0, depth: 0 };
function contactCircle(x, z, r, y, h, mask, out) {
  out.hit = false; out.depth = 0; out.shape = null;
  const st = ++_stamp;
  const ix0 = Math.floor((x - r) / CELL), ix1 = Math.floor((x + r) / CELL);
  const iz0 = Math.floor((z - r) / CELL), iz1 = Math.floor((z + r) / CELL);
  for (let ix = ix0; ix <= ix1; ix++) {
    for (let iz = iz0; iz <= iz1; iz++) {
      const cell = _cells.get(cellKey(ix, iz));
      if (!cell) continue;
      for (let i = 0; i < cell.length; i++) {
        const sh = cell[i];
        if (sh.mark === st) continue;
        sh.mark = st;
        if (!(sh.flags & mask) || sh.y1 < y + 0.05 || sh.y0 > y + h) continue;
        const ddx = x - sh.x, ddz = z - sh.z, rr = r + sh.br;
        if (ddx * ddx + ddz * ddz >= rr * rr) continue;
        if (circleVsShape(sh, x, z, r, _tmp) && _tmp.depth > out.depth) {
          out.hit = true; out.nx = _tmp.nx; out.nz = _tmp.nz; out.depth = _tmp.depth; out.shape = sh;
        }
      }
    }
  }
  return out.hit;
}

// Push a circle out of every solid shape it overlaps (a few relaxation passes). Writes the new centre to out.x / z;
// out.moved = how far it went. For placing things (the bike's get-up spot, fleeing animals).
const _pc = { hit: false, nx: 0, nz: 0, depth: 0, shape: null };
function pushOutCircle(x, z, r, y, h, mask, out) {
  let moved = 0;
  for (let k = 0; k < 4; k++) {
    if (!contactCircle(x, z, r, y, h, mask, _pc)) break;
    x += _pc.nx * (_pc.depth + 0.01); z += _pc.nz * (_pc.depth + 0.01);
    moved += _pc.depth;
  }
  out.x = x; out.z = z; out.moved = moved;
  return out;
}

// Segment (ax, az) -> (bx, bz), inflated by pad, against CAM shapes that reach above the segment's lower end height.
// Returns the first hit as a fraction 0..1 along the segment (1 = clear).
function segVsShape(sh, ax, az, dx, dz, pad) {
  if (sh.type === 0) {
    const fx = ax - sh.x, fz = az - sh.z, R = sh.r + pad;
    const a = dx * dx + dz * dz, b = 2 * (fx * dx + fz * dz), c = fx * fx + fz * fz - R * R;
    if (c <= 0) return 0;                                    // starts inside
    if (a < 1e-9) return 1;
    const disc = b * b - 4 * a * c;
    if (disc < 0) return 1;
    const t = (-b - Math.sqrt(disc)) / (2 * a);
    return t >= 0 && t <= 1 ? t : 1;
  }
  // slab test in the box's frame
  const c = sh.c, s = sh.s;
  const ox = (ax - sh.x) * c - (az - sh.z) * s, oz = (ax - sh.x) * s + (az - sh.z) * c;
  const vx = dx * c - dz * s, vz = dx * s + dz * c;
  const hx = sh.hx + pad, hz = sh.hz + pad;
  let t0 = 0, t1 = 1;
  if (Math.abs(vx) < 1e-9) { if (ox < -hx || ox > hx) return 1; }
  else {
    let ta = (-hx - ox) / vx, tb = (hx - ox) / vx;
    if (ta > tb) { const q = ta; ta = tb; tb = q; }
    if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
    if (t0 > t1) return 1;
  }
  if (Math.abs(vz) < 1e-9) { if (oz < -hz || oz > hz) return 1; }
  else {
    let ta = (-hz - oz) / vz, tb = (hz - oz) / vz;
    if (ta > tb) { const q = ta; ta = tb; tb = q; }
    if (ta > t0) t0 = ta; if (tb < t1) t1 = tb;
    if (t0 > t1) return 1;
  }
  return t0;
}
function segmentHit(ax, ay, az, bx, by, bz, pad, mask = CAM) {
  const dx = bx - ax, dz = bz - az;
  const st = ++_stamp;
  const ix0 = Math.floor((Math.min(ax, bx) - pad) / CELL), ix1 = Math.floor((Math.max(ax, bx) + pad) / CELL);
  const iz0 = Math.floor((Math.min(az, bz) - pad) / CELL), iz1 = Math.floor((Math.max(az, bz) + pad) / CELL);
  let best = 1;
  for (let ix = ix0; ix <= ix1; ix++) {
    for (let iz = iz0; iz <= iz1; iz++) {
      const cell = _cells.get(cellKey(ix, iz));
      if (!cell) continue;
      for (let i = 0; i < cell.length; i++) {
        const sh = cell[i];
        if (sh.mark === st) continue;
        sh.mark = st;
        if (!(sh.flags & mask)) continue;
        const t = segVsShape(sh, ax, az, dx, dz, pad);
        if (t >= best) continue;
        // only if the shape is tall enough where the segment meets it
        const yAt = ay + (by - ay) * t;
        if (sh.y1 + pad < yAt || sh.y0 - pad > yAt) continue;
        best = t;
      }
    }
  }
  return best;
}

// The shape (with any of mask's flags) whose footprint, grown by pad, holds the point at height y; null if none.
const _in = { nx: 0, nz: 0, depth: 0 };
function shapeAt(x, y, z, pad, mask = CAM) {
  const st = ++_stamp;
  const cell = _cells.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
  if (!cell) return null;
  for (let i = 0; i < cell.length; i++) {
    const sh = cell[i];
    if (sh.mark === st) continue;
    sh.mark = st;
    if (!(sh.flags & mask) || y > sh.y1 + pad || y < sh.y0 - pad) continue;
    if (circleVsShape(sh, x, z, pad, _in)) return sh;
  }
  return null;
}

// Closing-speed rules for any hit (bike against an object, a barrier line or a vehicle). closing = speed into the
// surface (m/s), speed = total speed (m/s), soft = passable (hedge). Returns 'none' | 'scrape' | 'bump' | 'crash'.
function classifyHit(closing, speed, soft) {
  const C = TUNING.crash;
  if (closing <= 0.05) return 'none';
  if (soft) return 'scrape';
  const angle = Math.asin(Math.min(1, closing / Math.max(1e-3, speed))) * 180 / Math.PI;
  if (angle < C.scrapeAngleDeg && closing * 3.6 < C.scrapeMaxClosingKmh) return 'scrape';
  if (closing * 3.6 >= C.crashKmh) return 'crash';
  return 'bump';
}

export { CAM, SOFT, SOLID, addBox, addCircle, circleVsShape, classifyHit, clearAllShapes, contactCircle, pushOutCircle, removeOwner, segmentHit, shapeAt, stats as collideStats };
