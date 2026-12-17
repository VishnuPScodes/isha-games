import * as THREE from 'three';
import { TUNING } from './config.js';
import { DEG, clamp, fbm2, hexToLinear, smoothstep, valueNoise2 } from './util.js';
import { world } from './state.js';

// ===== SECTION: ROAD =====
// Road built by integrating a smooth, seeded curvature function: exact arc length, radius >= minRadius,
// heading kept within ±64° of +Z so the road is a monotonic function of z (no loops).
// road.sample(s, out) gives position, tangent (tx,tz), right vector (rx,rz), curvature, height and grade.
function makeSample() {
  return { s: 0, x: 0, y: 0, z: 0, theta: 0, tx: 0, tz: 1, rx: -1, rz: 0, kappa: 0, grade: 0, lat: 0, along: 0 };
}

// Gentle base height field shared by the road and the terrain (so they agree).
function baseHeight(x, z) {
  const leg = world.leg;
  return leg.road.hillAmp * fbm2(x / 700, z / 700, leg.seed + 7, 2);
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

  let x = 0, z = 0, th = 0;
  for (let i = 0; i < n; i++) {
    const s = sMin + i * ds;
    const nz = valueNoise2(s / 430, 3.7, seed) * 0.7 + valueNoise2(s / 160, 11.3, seed + 1) * 0.3;
    let k = Math.sign(nz) * smoothstep(0.08, 0.55, Math.abs(nz)) * curv * kMax;
    // straight at the start and around the stop (parking)
    const easeIn = smoothstep(40, 260, s);
    const stopStraight = smoothstep(L - 320, L - 160, s) * (1 - smoothstep(L + 80, L + 240, s));
    k *= easeIn * (1 - stopStraight);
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

  // heights: base field along the path, smoothed twice for gentle grades
  const raw = new Float64Array(n), tmp = new Float64Array(n);
  for (let i = 0; i < n; i++) raw[i] = baseHeight(X[i], Z[i]);
  const blurR = Math.round(80 / ds);
  boxBlur(raw, tmp, blurR);
  boxBlur(tmp, Y, blurR);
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

// Ribbon mesh builder: flat-coloured strips that follow the road between two lateral offsets.
class StripBuilder {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.idx = []; }
  strip(road, s0, s1, step, latA, latB, yA, yB, rgb, jitter) {
    const rows = Math.max(1, Math.ceil((s1 - s0) / step));
    const base = this.pos.length / 3;
    const smp = _stripSample;
    for (let r = 0; r <= rows; r++) {
      const s = s0 + ((s1 - s0) * r) / rows;
      road.sample(s, smp);
      const g = smp.grade;
      let nx = -g * smp.tx, ny = 1, nz = -g * smp.tz;
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= inv; ny *= inv; nz *= inv;
      const j = jitter ? 1 + jitter * valueNoise2(s / 6, latA * 0.37, 977) : 1;
      for (let side = 0; side < 2; side++) {
        const lat = side === 0 ? latA : latB;
        const yo = side === 0 ? yA : yB;
        this.pos.push(smp.x + smp.rx * lat, smp.y + yo, smp.z + smp.rz * lat);
        this.nor.push(nx, ny, nz);
        this.col.push(rgb[0] * j, rgb[1] * j, rgb[2] * j);
      }
    }
    for (let r = 0; r < rows; r++) {
      const l0 = base + r * 2, r0 = l0 + 1, l1 = l0 + 2, r1 = l0 + 3;
      this.idx.push(l0, r0, l1, r0, r1, l1);
    }
  }
  toMesh(material) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, material);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    return mesh;
  }
}
const _stripSample = makeSample();

function buildRoadMeshes(chunk) {
  const road = world.road, R = TUNING.road, leg = world.leg;
  const s0 = chunk.s0, s1 = chunk.s1;
  const hw = R.width / 2, sh = R.shoulder;
  const asphalt = hexToLinear(leg.road.asphalt);
  const shoulder = hexToLinear(leg.road.shoulder);
  const white = hexToLinear(0xe6e4dc);

  const rb = new StripBuilder();
  rb.strip(road, s0, s1, R.rowStep, -hw, hw, 0.03, 0.03, asphalt, 0.06);
  rb.strip(road, s0, s1, R.rowStep, -hw - sh, -hw, 0.0, 0.03, shoulder, 0.08);
  rb.strip(road, s0, s1, R.rowStep, hw, hw + sh, 0.03, 0.0, shoulder, 0.08);
  const roadMesh = rb.toMesh(world.materials.road);
  roadMesh.receiveShadow = true;
  chunk.group.add(roadMesh);

  const mb = new StripBuilder();
  mb.strip(road, s0, s1, R.rowStep, -hw + 0.2, -hw + 0.35, 0.035, 0.035, white, 0);
  mb.strip(road, s0, s1, R.rowStep, hw - 0.35, hw - 0.2, 0.035, 0.035, white, 0);
  const P = R.dashPeriod, D = R.dashLength;
  for (let d0 = Math.ceil(s0 / P) * P; d0 < s1; d0 += P) {
    mb.strip(road, d0, d0 + D, D / 2, -0.07, 0.07, 0.035, 0.035, white, 0);
  }
  const marks = mb.toMesh(world.materials.marks);
  marks.receiveShadow = true;
  chunk.group.add(marks);
}

export { baseHeight, buildRoad, buildRoadMeshes, laneLateral, laneSign, makeSample };
