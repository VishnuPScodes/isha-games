import * as THREE from 'three';
import { LANDSCAPES, TUNING } from './config.js';
import { DEG, clamp, fbm2, hexToLinear, lerp, smoothstep, valueNoise2 } from './util.js';
import { ROAD_TEX_LEN, ROAD_TEX_MEAN, ROAD_TEX_WIDTH } from './textures.js';
import { world } from './state.js';

// ===== SECTION: ROAD =====
// Road built by integrating a smooth, seeded curvature function: exact arc length, radius >= minRadius,
// heading kept within ±64° of +Z so the road is a monotonic function of z (no loops).
// road.sample(s, out) gives position, tangent (tx,tz), right vector (rx,rz), curvature, height and grade.
function makeSample() {
  return { s: 0, x: 0, y: 0, z: 0, theta: 0, tx: 0, tz: 1, rx: -1, rz: 0, kappa: 0, grade: 0, lat: 0, along: 0 };
}

// ---- M5: per-landscape road character, blended over the landscape transitions ----
// LANDSCAPES[*].shape: curve (curvature ×), wave (bend wavelength ×), roll (× hillAmp), rollB (m), climb (m per km).
function shapeAt(leg, s, key) {
  const list = leg.landscapes, blend = TUNING.terrain.landscapeBlend;
  let idx = 0;
  for (let i = 1; i < list.length; i++) if (s >= list[i].at) idx = i;
  const v1 = LANDSCAPES[list[idx].name].shape[key];
  if (idx > 0 && s < list[idx].at + blend) {
    const v0 = LANDSCAPES[list[idx - 1].name].shape[key];
    return lerp(v0, v1, smoothstep(list[idx].at, list[idx].at + blend, s));
  }
  return v1;
}

// Height profile for the current leg (filled by buildRoad): rolling-hill amplitudes and the cumulative climb,
// indexed by road distance. Terrain passes the road distance of its row (road.sAtZ(z)), and on the road itself
// sAtZ(z) = s, so the road and the ground beside it read the same field.
const HP = { leg: null, sMin: 0, ds: 2, n: 0, rollA: null, rollB: null, climb: null };
function buildHeightProfile(leg, sMin, ds, n) {
  HP.leg = leg; HP.sMin = sMin; HP.ds = ds; HP.n = n;
  HP.rollA = new Float32Array(n); HP.rollB = new Float32Array(n); HP.climb = new Float32Array(n);
  let c = 0;
  const i0 = Math.round(-sMin / ds);
  for (let i = 0; i < n; i++) {
    const s = sMin + i * ds;
    HP.rollA[i] = shapeAt(leg, s, 'roll');
    HP.rollB[i] = shapeAt(leg, s, 'rollB');
    HP.climb[i] = c;
    c += (shapeAt(leg, s, 'climb') / 1000) * ds;
  }
  const c0 = HP.climb[Math.min(n - 1, Math.max(0, i0))];
  for (let i = 0; i < n; i++) HP.climb[i] -= c0;          // height 0 at s = 0
}

// Gentle base height field shared by the road and the terrain (so they agree). s: road distance of the point's
// row (terrain) or of the road sample (road).
function baseHeight(x, z, s = 0) {
  const leg = world.leg;
  let ra = 1, rb = 0, cl = 0;
  if (HP.leg === leg && HP.n > 1) {
    let f = (s - HP.sMin) / HP.ds;
    if (f < 0) f = 0; else if (f > HP.n - 1.000001) f = HP.n - 1.000001;
    const i = f | 0, t = f - i;
    ra = HP.rollA[i] + (HP.rollA[i + 1] - HP.rollA[i]) * t;
    rb = HP.rollB[i] + (HP.rollB[i + 1] - HP.rollB[i]) * t;
    cl = HP.climb[i] + (HP.climb[i + 1] - HP.climb[i]) * t;
  }
  return leg.road.hillAmp * ra * fbm2(x / 700, z / 700, leg.seed + 7, 2) + rb * fbm2(x / 420, z / 420, leg.seed + 8, 2) + cl;
}

function boxBlur(src, dst, radius) {
  const n = src.length;
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + src[i];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - radius), b = Math.min(n - 1, i + radius);
    dst[i] = (prefix[b + 1] - prefix[a]) / (b - a + 1);
  }
}

function buildRoad(leg) {
  const R = TUNING.road;
  const ds = R.sampleStep;
  const L = leg.rideKm * 1000;
  const sMin = -R.prefix, sMax = L + R.postfix;
  const n = Math.round((sMax - sMin) / ds) + 1;
  const X = new Float64Array(n), Z = new Float64Array(n), Y = new Float64Array(n);
  const TH = new Float64Array(n), K = new Float64Array(n), G = new Float64Array(n);
  const kMax = 1 / Math.max(leg.road.minRadius, R.minRadius);
  const curv = leg.road.curviness;
  const seed = leg.seed;
  const soft = R.headingSoftDeg * DEG, hard = R.headingHardDeg * DEG;

  // M5: bend wavelength and curvature vary with the landscape (phase integrated, so wavelength changes stay smooth);
  // the road is straight across bridges. Hard limits unchanged: |k| <= kMax, heading within ±headingHardDeg.
  const bridges = leg.bridges || [];
  let x = 0, z = 0, th = 0, ph1 = 0, ph2 = 0;
  for (let i = 0; i < n; i++) {
    const s = sMin + i * ds;
    const wave = Math.max(0.3, shapeAt(leg, s, 'wave'));
    ph1 += ds / (430 * wave); ph2 += ds / (160 * wave);
    const nz = valueNoise2(ph1, 3.7, seed) * 0.7 + valueNoise2(ph2, 11.3, seed + 1) * 0.3;
    let k = Math.sign(nz) * smoothstep(0.08, 0.55, Math.abs(nz)) * curv * shapeAt(leg, s, 'curve') * kMax;
    // straight at the start and around the stop (parking)
    const easeIn = smoothstep(40, 260, s);
    const stopStraight = smoothstep(L - 320, L - 160, s) * (1 - smoothstep(L + 80, L + 240, s));
    k *= easeIn * (1 - stopStraight);
    for (const b of bridges) {
      const hs = b.half + b.bank + 30;
      k *= 1 - smoothstep(b.at - hs - 110, b.at - hs, s) * (1 - smoothstep(b.at + hs, b.at + hs + 110, s));
    }
    if (k * th > 0) k *= 1 - smoothstep(soft, hard, Math.abs(th));
    k -= th * R.headingRestore;
    k = clamp(k, -kMax, kMax);
    X[i] = x; Z[i] = z; TH[i] = th; K[i] = k;
    const thMid = th + k * ds * 0.5;
    x += Math.sin(thMid) * ds;
    z += Math.cos(thMid) * ds;
    th += k * ds;
  }
  // put s = 0 at the world origin
  const i0 = Math.round(-sMin / ds);
  const ox = X[i0], oz = Z[i0];
  for (let i = 0; i < n; i++) { X[i] -= ox; Z[i] -= oz; }

  // heights: base field along the path, smoothed twice for gentle grades, then limited to maxGrade (forward and
  // backward passes) and lightly smoothed again to round the limiter's kinks
  buildHeightProfile(leg, sMin, ds, n);
  const raw = new Float64Array(n), tmp = new Float64Array(n);
  for (let i = 0; i < n; i++) raw[i] = baseHeight(X[i], Z[i], sMin + i * ds);
  const blurR = Math.round(80 / ds);
  boxBlur(raw, tmp, blurR);
  boxBlur(tmp, Y, blurR);
  const gMax = (R.maxGrade ?? 0.09) * ds;
  for (let i = 1; i < n; i++) Y[i] = clamp(Y[i], Y[i - 1] - gMax, Y[i - 1] + gMax);
  for (let i = n - 2; i >= 0; i--) Y[i] = clamp(Y[i], Y[i + 1] - gMax, Y[i + 1] + gMax);
  boxBlur(Y, tmp, Math.round(12 / ds));
  for (let i = 0; i < n; i++) Y[i] = tmp[i];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
    G[i] = (Y[b] - Y[a]) / ((b - a) * ds);
  }

  const road = {
    leg, length: L, sMin, sMax, ds, n, X, Z, Y, TH, K, G,

    sample(s, out) {
      let f = (s - sMin) / ds;
      if (f < 0) f = 0; else if (f > n - 1.000001) f = n - 1.000001;
      const i = f | 0, t = f - i, j = i + 1;
      out.s = s;
      out.x = X[i] + (X[j] - X[i]) * t;
      out.y = Y[i] + (Y[j] - Y[i]) * t;
      out.z = Z[i] + (Z[j] - Z[i]) * t;
      const th2 = TH[i] + (TH[j] - TH[i]) * t;
      out.theta = th2;
      const sn = Math.sin(th2), cs = Math.cos(th2);
      out.tx = sn; out.tz = cs;          // forward
      out.rx = -cs; out.rz = sn;         // right
      out.kappa = K[i] + (K[j] - K[i]) * t;
      out.grade = G[i] + (G[j] - G[i]) * t;
      return out;
    },

    kappaAt(s) {
      let i = Math.round((s - sMin) / ds);
      if (i < 0) i = 0; else if (i > n - 1) i = n - 1;
      return K[i];
    },

    // Nearest road distance to (x, z), refined from a guess (Newton steps with curvature correction).
    // Fills `out` (sample at s, plus lat = signed offset to the right, along = residual along tangent).
    project(x, z, sGuess, out) {
      let s = clamp(sGuess, sMin, sMax);
      for (let it = 0; it < 6; it++) {
        this.sample(s, out);
        const dx = x - out.x, dz = z - out.z;
        const along = dx * out.tx + dz * out.tz;
        const lat = dx * out.rx + dz * out.rz;
        let step = along / Math.max(0.25, 1 + out.kappa * lat);
        step = clamp(step, -150, 150);
        const ns = clamp(s + step, sMin, sMax);
        const done = Math.abs(ns - s) < 0.005;
        s = ns;
        if (done) break;
      }
      this.sample(s, out);
      const dx = x - out.x, dz = z - out.z;
      out.lat = dx * out.rx + dz * out.rz;
      out.along = dx * out.tx + dz * out.tz;
      return s;
    },

    // Road distance where the road crosses world z (z is monotonic along the road).
    sAtZ(zq) {
      if (zq <= Z[0]) return sMin;
      if (zq >= Z[n - 1]) return sMax;
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (Z[mid] <= zq) lo = mid; else hi = mid;
      }
      const t = (zq - Z[lo]) / Math.max(1e-9, Z[hi] - Z[lo]);
      return sMin + (lo + t) * ds;
    },
  };
  return road;
}

function laneSign() { return world.leg && world.leg.driveSide === 'left' ? -1 : 1; }
function laneLateral() { return laneSign() * TUNING.road.laneOffset; }

// Ribbon mesh builder: strips that follow the road between two lateral offsets, with vertex colours and UVs
// (u from the lateral offset across ROAD_TEX_WIDTH, v along the road per ROAD_TEX_LEN; textures.js).
// strip(road, s0, s1, step, o): o = { latA, latB, yA, yB, col: [r,g,b] or (s, side) => [r,g,b], colB (outer side,
// default col), jitter, uA / uB (lateral offsets used for u; default latA / latB), face: 0 = surface normal,
// ±1 = horizontal normal pointing along ±right (vertical faces) }.
class StripBuilder {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.uv = []; this.idx = []; }
  strip(road, s0, s1, step, o) {
    const rows = Math.max(1, Math.ceil((s1 - s0) / step));
    const base = this.pos.length / 3;
    const smp = _stripSample;
    const latA = o.latA, latB = o.latB, uA = o.uA ?? latA, uB = o.uB ?? latB;
    const colA = o.col, colB = o.colB ?? o.col, jitter = o.jitter || 0, face = o.face || 0;
    for (let r = 0; r <= rows; r++) {
      const s = s0 + ((s1 - s0) * r) / rows;
      road.sample(s, smp);
      let nx, ny, nz;
      if (face) { nx = smp.rx * face; ny = 0; nz = smp.rz * face; }
      else {
        const g = smp.grade;
        nx = -g * smp.tx; ny = 1; nz = -g * smp.tz;
        const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx *= inv; ny *= inv; nz *= inv;
      }
      const j = jitter ? 1 + jitter * valueNoise2(s / 6, latA * 0.37, 977) : 1;
      for (let side = 0; side < 2; side++) {
        const lat = side === 0 ? latA : latB;
        const yo = side === 0 ? o.yA : o.yB;
        let c = side === 0 ? colA : colB;
        if (typeof c === 'function') c = c(s, side);
        this.pos.push(smp.x + smp.rx * lat, smp.y + yo, smp.z + smp.rz * lat);
        this.nor.push(nx, ny, nz);
        this.col.push(c[0] * j, c[1] * j, c[2] * j);
        this.uv.push(0.5 + (side === 0 ? uA : uB) / ROAD_TEX_WIDTH, s / ROAD_TEX_LEN);
      }
    }
    for (let r = 0; r < rows; r++) {
      const l0 = base + r * 2, r0 = l0 + 1, l1 = l0 + 2, r1 = l0 + 3;
      if (latB >= latA) this.idx.push(l0, r0, l1, r0, r1, l1);
      else this.idx.push(l0, l1, r0, r0, l1, r1);
    }
  }
  get empty() { return this.idx.length === 0; }
  toMesh(material) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, material);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    return mesh;
  }
}
const _stripSample = makeSample();

// Is s on a bridge deck (world.bridges: sA..sB)?
function onBridge(s, margin = 0) {
  const bs = world.bridges;
  for (let i = 0; i < bs.length; i++) if (s > bs[i].sA - margin && s < bs[i].sB + margin) return true;
  return false;
}

// Splits [s0, s1) into runs of one kind: 'bridge' (deck), 'town' (kerbs and pavements) or 'rural' (verge blend
// strips and rumble bars). info(s) -> { town: 0..1, verge: [r,g,b] linear } comes from terrain.js.
function roadRuns(s0, s1, info) {
  const runs = [];
  const step = 10;
  let cur = null;
  for (let s = s0; s < s1; s += step) {
    const kind = onBridge(s + step / 2, 2) ? 'bridge' : info(s + step / 2).town > 0.5 ? 'town' : 'rural';
    if (cur && cur.kind === kind) cur.sb = Math.min(s1, s + step);
    else { cur = { kind, sa: s, sb: Math.min(s1, s + step) }; runs.push(cur); }
  }
  return runs;
}

const KERB_COL = hexToLinear(0xb3afa6), PAVE_COL = hexToLinear(0x96928b), FACE_COL = hexToLinear(0x8a867e);
function buildRoadMeshes(chunk, info) {
  const road = world.road, R = TUNING.road, leg = world.leg;
  const s0 = chunk.s0, s1 = chunk.s1;
  const hw = R.width / 2, sh = R.shoulder, edge = hw + sh, M = ROAD_TEX_MEAN;
  const div = (c) => [c[0] / M, c[1] / M, c[2] / M];
  const asphalt = div(hexToLinear(leg.road.asphalt));
  const shoulderLin = hexToLinear(leg.road.shoulder), shoulder = div(shoulderLin);
  const white = hexToLinear(0xe6e4dc);
  const vergeIn = [0, 0, 0], vergeOut = [0, 0, 0];
  const vIn = (s) => { const v = info(s).verge; for (let c = 0; c < 3; c++) vergeIn[c] = (shoulderLin[c] * 0.55 + v[c] * 0.45) * 0.92 / M; return vergeIn; };
  const vOut = (s) => { const v = info(s).verge; for (let c = 0; c < 3; c++) vergeOut[c] = v[c] / M; return vergeOut; };

  const rb = new StripBuilder();
  rb.strip(road, s0, s1, R.rowStep, { latA: -hw, latB: hw, yA: 0.03, yB: 0.03, col: asphalt, jitter: 0.06 });
  rb.strip(road, s0, s1, R.rowStep, { latA: -edge, latB: -hw, yA: 0.0, yB: 0.03, col: shoulder, jitter: 0.08 });
  rb.strip(road, s0, s1, R.rowStep, { latA: hw, latB: edge, yA: 0.03, yB: 0.0, col: shoulder, jitter: 0.08 });
  const runs = roadRuns(s0, s1, info);
  const mb = new StripBuilder();
  for (const run of runs) {
    const a = run.sa, b = run.sb;
    if (run.kind === 'rural') {
      // the shoulder fades into the verge: a textured dirt strip sloping down to the ground
      rb.strip(road, a, b, R.rowStep * 2, { latA: -edge - 2, latB: -edge, yA: -0.045, yB: 0.0, col: vOut, colB: vIn, uA: -7.2, uB: -5.2 });
      rb.strip(road, a, b, R.rowStep * 2, { latA: edge, latB: edge + 2, yA: 0.0, yB: -0.045, col: vIn, colB: vOut, uA: 5.2, uB: 7.2 });
      // rumble bars over the edge lines
      for (let d0 = Math.ceil(a / 1.4) * 1.4; d0 < b; d0 += 1.4) {
        mb.strip(road, d0, d0 + 0.2, 0.2, { latA: -hw - 0.3, latB: -hw + 0.16, yA: 0.04, yB: 0.04, col: white });
        mb.strip(road, d0, d0 + 0.2, 0.2, { latA: hw - 0.16, latB: hw + 0.3, yA: 0.04, yB: 0.04, col: white });
      }
    } else if (run.kind === 'town') {
      // kerb (face + top) and pavement, both sides
      for (const sd of [-1, 1]) {
        const k0 = sd * edge, k1 = sd * (edge + 0.3), p1 = sd * (edge + 3.0);
        rb.strip(road, a, b, R.rowStep * 2, sd > 0
          ? { latA: k0, latB: k0, yA: 0.0, yB: 0.15, col: div(FACE_COL), face: -1, uA: 4.6, uB: 4.9 }
          : { latA: k0, latB: k0, yA: 0.15, yB: 0.0, col: div(FACE_COL), face: 1, uA: -4.9, uB: -4.6 });
        rb.strip(road, a, b, R.rowStep * 2, sd > 0
          ? { latA: k0, latB: k1, yA: 0.15, yB: 0.15, col: div(KERB_COL), uA: 4.4, uB: 4.7 }
          : { latA: k1, latB: k0, yA: 0.15, yB: 0.15, col: div(KERB_COL), uA: -4.7, uB: -4.4 });
        rb.strip(road, a, b, R.rowStep * 2, sd > 0
          ? { latA: k1, latB: p1, yA: 0.14, yB: 0.14, col: div(PAVE_COL), jitter: 0.05, uA: 4.3, uB: 5.15 }
          : { latA: p1, latB: k1, yA: 0.14, yB: 0.14, col: div(PAVE_COL), jitter: 0.05, uA: -5.15, uB: -4.3 });
        rb.strip(road, a, b, R.rowStep * 2, sd > 0
          ? { latA: p1, latB: p1, yA: 0.14, yB: -0.12, col: div(FACE_COL), face: 1, uA: 5.0, uB: 5.1 }
          : { latA: p1, latB: p1, yA: -0.12, yB: 0.14, col: div(FACE_COL), face: -1, uA: -5.1, uB: -5.0 });
      }
    }
  }
  const roadMesh = rb.toMesh(world.materials.road);
  roadMesh.receiveShadow = true;
  chunk.group.add(roadMesh);

  mb.strip(road, s0, s1, R.rowStep, { latA: -hw + 0.2, latB: -hw + 0.35, yA: 0.035, yB: 0.035, col: white });
  mb.strip(road, s0, s1, R.rowStep, { latA: hw - 0.35, latB: hw - 0.2, yA: 0.035, yB: 0.035, col: white });
  const P = R.dashPeriod, D = R.dashLength;
  for (let d0 = Math.ceil(s0 / P) * P; d0 < s1; d0 += P) {
    mb.strip(road, d0, d0 + D, D / 2, { latA: -0.07, latB: 0.07, yA: 0.035, yB: 0.035, col: white });
  }
  const marks = mb.toMesh(world.materials.marks);
  marks.receiveShadow = true;
  chunk.group.add(marks);
}

export { StripBuilder, baseHeight, buildRoad, buildRoadMeshes, laneLateral, laneSign, makeSample, onBridge, shapeAt };
