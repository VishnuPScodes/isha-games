import * as THREE from 'three';
import { TIME_OF_DAY, TUNING } from './config.js';
import { fbm2, lerp, mulberry32, ridged2 } from './util.js';
import { world } from './state.js';
import { landscapeAt } from './terrain.js';
import { player, setHeadlight } from './bike.js';

// ===== SECTION: SCENE =====
// Renderer, scene, camera and lights (shared by every leg).
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);
scene.fog = new THREE.Fog(0x000000, 150, 600);

const camera = new THREE.PerspectiveCamera(TUNING.camera.fovBase, window.innerWidth / window.innerHeight, 0.3, 2600);
camera.rotation.order = 'YXZ';

const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
scene.add(hemi);

const sun = new THREE.DirectionalLight(0xffffff, 2.5);
sun.castShadow = true;
sun.shadow.mapSize.set(TUNING.lights.shadowMapSize, TUNING.lights.shadowMapSize);
{
  const sc = sun.shadow.camera, e = TUNING.lights.shadowExtent;
  sc.left = -e; sc.right = e; sc.top = e; sc.bottom = -e; sc.near = 1; sc.far = 420;
}
sun.shadow.bias = TUNING.lights.shadowBias;
sun.shadow.normalBias = TUNING.lights.shadowNormalBias;
scene.add(sun, sun.target);
const sunDir = new THREE.Vector3(0, 1, 0);
// light-space basis for texel snapping of the shadow frustum (set per time of day)
const _lsRight = new THREE.Vector3(1, 0, 0), _lsUp = new THREE.Vector3(0, 0, 1), _camFwd = new THREE.Vector3();

// applyTimeOfDay(name): per-leg lighting, sky, stars and fog base. The landscape tint on top of it is
// applied every frame by updateAtmosphere() (SKY section), so views change smoothly while riding.
function applyTimeOfDay(name) {
  const tod = TIME_OF_DAY[name] || TIME_OF_DAY.day;
  atmo.tod = tod;
  atmo.horizon.setHex(tod.horizon ?? tod.sky);
  atmo.away.setHex(tod.away ?? tod.horizon ?? tod.sky);
  atmo.zenith.setHex(tod.zenith ?? tod.sky);
  atmo.hemiGround.setHex(tod.hemiGround);
  hemi.color.setHex(tod.hemiSky);
  hemi.groundColor.setHex(tod.hemiGround);
  hemi.intensity = tod.hemiIntensity;
  sun.color.setHex(tod.sunColor);
  sun.intensity = tod.sunIntensity;
  sunDir.set(tod.sunDir[0], tod.sunDir[1], tod.sunDir[2]).normalize();
  _lsRight.set(0, 1, 0).cross(sunDir).normalize();
  _lsUp.copy(sunDir).cross(_lsRight).normalize();
  skyUniforms.uCloud.value = tod.clouds ?? 0.3;
  skyUniforms.uCloudCol.value.setHex(tod.cloudCol ?? 0xffffff);
  skyUniforms.uCloudShade.value.setHex(tod.cloudShade ?? 0x8090a0);
  skyUniforms.uSunDir.value.copy(sunDir);
  skyUniforms.uSunColor.value.setHex(tod.sunColor);
  skyUniforms.uGlow.value = tod.glow ?? 0.3;
  skyUniforms.uDisc.value = tod.disc ?? 4;
  const ds = tod.discSize ?? 0.025;
  skyUniforms.uDiscCos0.value = Math.cos(ds);
  skyUniforms.uDiscCos1.value = Math.cos(ds * 0.72);
  starMaterial.opacity = tod.stars ?? 0;
  stars.visible = starMaterial.opacity > 0.01;
  renderer.toneMappingExposure = tod.exposure;
  setHeadlight(!!tod.headlight);
  updateAtmosphere(0);
  rebuildEnvironment();
}

// The shadow frustum is centred a little ahead of the player along the view (most of the shadow map lands on what
// the chase camera sees: a tight, cascade-like near frustum), and snapped to whole shadow texels in light space so
// shadow edges don't shimmer while riding.
function updateSunFollow(x, y, z) {
  const d = 160, L = TUNING.lights, e = L.shadowExtent;
  camera.getWorldDirection(_camFwd);
  _camFwd.y = 0;
  const fl = _camFwd.length();
  if (fl > 1e-4) _camFwd.multiplyScalar((e * L.shadowForward) / fl);
  let cx = x + _camFwd.x, cy = y, cz = z + _camFwd.z;
  const texel = (2 * e) / L.shadowMapSize;
  const a = cx * _lsRight.x + cy * _lsRight.y + cz * _lsRight.z, b = cx * _lsUp.x + cy * _lsUp.y + cz * _lsUp.z;
  const da = Math.round(a / texel) * texel - a, db = Math.round(b / texel) * texel - b;
  cx += _lsRight.x * da + _lsUp.x * db; cy += _lsRight.y * da + _lsUp.y * db; cz += _lsRight.z * da + _lsUp.z * db;
  sun.position.set(cx + sunDir.x * d, cy + sunDir.y * d, cz + sunDir.z * d);
  sun.target.position.set(cx, cy, cz);
  sun.target.updateMatrixWorld();
}

// ---- M5: global environment map from the current sky (PMREM), rebuilt per leg / time of day ----
// Every MeshStandardMaterial without its own envMap (road, riders, traffic, guardrails) gets sky-coloured ambient
// light and reflections from it. The ground half takes a darkened hemisphere-ground colour.
let _pmrem = null, _envRT = null, _envScene = null;
const _envUniforms = { uGroundCol: { value: new THREE.Color() } };
function rebuildEnvironment() {
  try {
    if (!_pmrem) _pmrem = new THREE.PMREMGenerator(renderer);
    if (!_envScene) {
      _envScene = new THREE.Scene();
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...skyUniforms, ..._envUniforms },
        vertexShader: /* glsl */`
          varying vec3 vDir;
          void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */`
          uniform vec3 uGroundCol;
          varying vec3 vDir;
          ${SKY_GLSL}
          void main() {
            vec3 d = normalize(vDir);
            vec3 sky = skyColour(vec3(d.x, max(d.y, 0.0), d.z));
            vec3 col = mix(uGroundCol, sky, smoothstep(-0.08, 0.02, d.y));
            gl_FragColor = vec4(col, 1.0);
          }`,
        side: THREE.BackSide, depthWrite: false,
      });
      _envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), mat));
    }
    _envUniforms.uGroundCol.value.copy(hemi.groundColor).multiplyScalar(0.6 * hemi.intensity);
    const rt = _pmrem.fromScene(_envScene, 0, 0.1, 200);
    if (_envRT) _envRT.dispose();
    _envRT = rt;
    scene.environment = rt.texture;
  } catch (e) {
    console.warn('Environment map unavailable', e);
  }
}

function onResize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', onResize);

// ===== SECTION: SKY =====
// Gradient sky dome with a sun (or moon) glow, a star layer for night, and two distant ridge layers that
// stand beyond the terrain corridor. All three follow the camera. updateAtmosphere() runs every frame:
// it blends the landscape kits' fog / sky tints and far-mountain settings at the player's road position
// over the time-of-day base, with no allocations.
const SKYC = TUNING.sky;
const atmo = {
  tod: TIME_OF_DAY.day, time: 0, fogScale: 1,   // fogScale: graphics setting (menu.js), < 1 shortens the view
  horizon: new THREE.Color(), away: new THREE.Color(), zenith: new THREE.Color(), hemiGround: new THREE.Color(),
};
const skyUniforms = {
  uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uAway: { value: new THREE.Color() },
  uSunColor: { value: new THREE.Color() }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uGlow: { value: 0.3 }, uDisc: { value: 4 }, uDiscCos0: { value: 0.9997 }, uDiscCos1: { value: 0.9999 },
  // M5 clouds (sky dome only)
  uTime: { value: 0 }, uCloud: { value: 0.3 }, uCloudCol: { value: new THREE.Color(1, 1, 1) }, uCloudShade: { value: new THREE.Color(0.5, 0.55, 0.6) },
};
// Shared sky colour function (also used by the lake to reflect the sky).
const SKY_GLSL = /* glsl */`
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uAway;
uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform float uGlow;
vec3 skyColour(vec3 d) {
  float h = d.y;
  vec2 sxz = uSunDir.xz; float sl = length(sxz); sxz = sl > 1e-4 ? sxz / sl : vec2(0.0, 1.0);
  vec2 dxz = d.xz; float dl = length(dxz); dxz = dl > 1e-4 ? dxz / dl : vec2(0.0, 1.0);
  float toward = dot(sxz, dxz) * 0.5 + 0.5;
  vec3 hor = mix(uAway, uHorizon, smoothstep(0.0, 1.0, toward));
  vec3 col = mix(hor, uZenith, pow(clamp(h, 0.0, 1.0), 0.45));
  float sd = max(dot(d, uSunDir), 0.0);
  col += uSunColor * uGlow * (0.30 * pow(sd, 5.0) + 0.55 * pow(sd, 40.0));
  col += uSunColor * uGlow * 0.30 * pow(sd, 2.5) * (1.0 - smoothstep(0.0, 0.3, abs(h)));
  return col;
}
`;
// Fog note: three applies fog after tone mapping, with fogColor already in output space, so these shaders
// blend towards fogColor at the very end too; the horizon then matches fully fogged terrain exactly.
const fogUniforms = () => THREE.UniformsUtils.clone(THREE.UniformsLib.fog);
const skyMaterial = new THREE.ShaderMaterial({
  uniforms: { ...fogUniforms(), ...skyUniforms },
  vertexShader: /* glsl */`
    varying vec3 vDir;
    #include <fog_pars_vertex>
    void main() {
      vDir = position;
      vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`,
  fragmentShader: /* glsl */`
    #include <fog_pars_fragment>
    uniform float uDisc;
    uniform float uDiscCos0;
    uniform float uDiscCos1;
    uniform float uTime;
    uniform float uCloud;
    uniform vec3 uCloudCol;
    uniform vec3 uCloudShade;
    varying vec3 vDir;
    ${SKY_GLSL}
    float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
    float vn(vec2 p) {
      vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
    }
    float cfbm(vec2 p) {
      float s = 0.0, a = 0.5;
      for (int i = 0; i < 5; i++) { s += a * vn(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
      return s;
    }
    void main() {
      vec3 d = normalize(vDir);
      vec3 col = skyColour(d);
      float c = dot(d, uSunDir);
      col += uSunColor * uDisc * smoothstep(uDiscCos0, uDiscCos1, c) * smoothstep(-0.01, 0.02, d.y);
      // soft procedural clouds on a flat layer, thinning towards the horizon; lit towards the sun
      if (d.y > 0.0 && uCloud > 0.0) {
        vec2 uv = d.xz / (d.y + 0.18) * 1.35 + vec2(uTime * 0.006, uTime * 0.0025);
        float n = cfbm(uv);
        float n2 = cfbm(uv * 2.7 + 5.1);
        float cov = smoothstep(1.02 - uCloud, 1.32 - uCloud * 0.6, n * 0.85 + n2 * 0.3);
        cov *= smoothstep(0.015, 0.16, d.y);
        float sunF = pow(max(c, 0.0), 6.0);
        vec3 cc = mix(uCloudShade, uCloudCol, smoothstep(0.35, 0.95, n2 + (1.0 - cov) * 0.4));
        cc += uSunColor * uGlow * (0.15 + 0.85 * sunF) * 0.35;
        col = mix(col, cc, cov * 0.88);
      }
      // horizon haze (aerial perspective): a brighter, flatter band just above the horizon
      col = mix(col, uHorizon * 1.04, exp(-max(d.y, 0.0) * 14.0) * 0.3);
      gl_FragColor = vec4(col, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      gl_FragColor.rgb = mix(fogColor, gl_FragColor.rgb, smoothstep(-0.03, 0.09, d.y));   // melt into the fog
    }`,
  side: THREE.BackSide, depthWrite: false, fog: true,
});
const skyDome = new THREE.Mesh(new THREE.SphereGeometry(SKYC.domeRadius, 40, 20), skyMaterial);
skyDome.frustumCulled = false;
skyDome.renderOrder = -10;
skyDome.name = 'skyDome';
scene.add(skyDome);

// Stars: a fixed random field plus a faint band, upper hemisphere only.
const starMaterial = new THREE.PointsMaterial({
  size: 1.8, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, fog: false,
});
const stars = (() => {
  const n = SKYC.starCount, R = SKYC.starRadius, rnd = mulberry32(90210);
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  const band = new THREE.Euler(1.05, 0, 0.42), v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    if (rnd() < 0.35) {
      const a = rnd() * Math.PI * 2, off = (rnd() + rnd() + rnd() - 1.5) * 0.1;
      v.set(Math.cos(a), off, Math.sin(a)).applyEuler(band);
    } else {
      const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      v.set(r * Math.cos(a), u, r * Math.sin(a));
    }
    if (v.y < 0) v.y = -v.y;
    v.y = 0.04 + v.y * 0.96;
    v.normalize().multiplyScalar(R);
    pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z;
    const b = 0.35 + Math.pow(rnd(), 3) * 1.5, warm = rnd() - 0.5;
    col[i * 3] = b * (1 + warm * 0.25); col[i * 3 + 1] = b; col[i * 3 + 2] = b * (1 - warm * 0.3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const p = new THREE.Points(geo, starMaterial);
  p.frustumCulled = false;
  p.renderOrder = -9;
  p.visible = false;
  p.name = 'stars';
  scene.add(p);
  return p;
})();

// Distant ridges: a ring of columns whose height profile lives in attributes (rolling and jagged
// variants), shaped in the vertex shader from blended kit settings. Base colour melts into the fog.
const RIDGE_VERT = /* glsl */`
  attribute float aRound;
  attribute float aSharp;
  attribute float aSlope;
  attribute float aRow;
  uniform float uHeight;
  uniform float uSharp;
  uniform float uMesa;
  varying float vRow;
  #include <fog_pars_vertex>
  varying float vH;
  varying float vShade;
  void main() {
    float p = mix(aRound, aSharp, uSharp);
    p = mix(p, 0.15 + 0.75 * smoothstep(0.36, 0.5, p), uMesa);
    vH = aRow * p;
    vRow = aRow;
    vShade = 1.0 + clamp(aSlope * 6.0, -1.0, 1.0) * 0.16;
    vec3 pos = position;
    pos.y = aRow * p * uHeight;
    vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }`;
const RIDGE_FRAG = /* glsl */`
  uniform vec3 uCol;
  uniform vec3 uSnowCol;
  uniform float uSnow;
  #include <fog_pars_fragment>
  uniform float uHazeAmt;
  varying float vRow;
  varying float vH;
  varying float vShade;
  void main() {
    vec3 col = uCol * vShade;
    col = mix(col, uSnowCol, uSnow * smoothstep(0.56, 0.64, vH));
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    float haze = mix(1.0, uHazeAmt, smoothstep(0.0, 0.4, vRow));
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, haze);
  }`;
function makeRidgeLayer(radius, heightMul, hazeAmt) {
  const N = SKYC.ridgeSegments, cols = N + 1;
  const pos = new Float32Array(cols * 2 * 3), row = new Float32Array(cols * 2);
  for (let i = 0; i < cols; i++) {
    const a = (i / N) * Math.PI * 2, x = Math.cos(a) * radius, z = Math.sin(a) * radius;
    for (let r = 0; r < 2; r++) {
      const v = i * 2 + r;
      pos[v * 3] = x; pos[v * 3 + 1] = 0; pos[v * 3 + 2] = z;
      row[v] = r;
    }
  }
  const idx = [];
  for (let i = 0; i < N; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    idx.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aRow', new THREE.BufferAttribute(row, 1));
  for (const k of ['aRound', 'aSharp', 'aSlope']) geo.setAttribute(k, new THREE.BufferAttribute(new Float32Array(cols * 2), 1));
  geo.setIndex(idx);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      ...fogUniforms(),
      uHeight: { value: 100 }, uSharp: { value: 0 }, uMesa: { value: 0 }, uSnow: { value: 0 }, uHazeAmt: { value: hazeAmt },
      uCol: { value: new THREE.Color() }, uSnowCol: { value: new THREE.Color() },
    },
    vertexShader: RIDGE_VERT, fragmentShader: RIDGE_FRAG, side: THREE.DoubleSide, fog: true,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -8;
  mesh.name = 'ridges';
  mesh.userData.heightMul = heightMul;
  scene.add(mesh);
  return mesh;
}
const ridgeLayers = [
  makeRidgeLayer(SKYC.ridgeNear, 0.8, 0.3),
  makeRidgeLayer(SKYC.ridgeFar, 1.1, 0.58),
];

// New ridge silhouettes per leg (seeded), periodic around the ring.
function rebuildRidges(seed) {
  const N = SKYC.ridgeSegments;
  const round = new Float32Array(N + 1), sharp = new Float32Array(N + 1);
  ridgeLayers.forEach((layer, li) => {
    const sd = seed * 13 + li * 977;
    let r0 = Infinity, r1 = -Infinity, s0 = Infinity, s1 = -Infinity;
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      round[i] = fbm2(c * 2.6 + 9.1, s * 2.6 - 3.3, sd, 4);
      sharp[i] = ridged2(c * 3.6 + 1.7, s * 3.6 + 5.2, sd + 5, 5);
      r0 = Math.min(r0, round[i]); r1 = Math.max(r1, round[i]);
      s0 = Math.min(s0, sharp[i]); s1 = Math.max(s1, sharp[i]);
    }
    const g = layer.geometry;
    const aR = g.attributes.aRound, aS = g.attributes.aSharp, aL = g.attributes.aSlope;
    for (let i = 0; i <= N; i++) {
      const pr = 0.12 + 0.88 * (round[i] - r0) / Math.max(1e-6, r1 - r0);
      const ps = 0.08 + 0.92 * Math.pow((sharp[i] - s0) / Math.max(1e-6, s1 - s0), 1.35);
      const ip = i === 0 ? N - 1 : i - 1, inx = i === N ? 1 : i + 1;
      const slope = ((round[inx] - round[ip]) / Math.max(1e-6, r1 - r0) + (sharp[inx] - sharp[ip]) / Math.max(1e-6, s1 - s0)) * 0.5;
      for (let r = 0; r < 2; r++) {
        aR.array[i * 2 + r] = pr; aS.array[i * 2 + r] = ps; aL.array[i * 2 + r] = slope;
      }
    }
    aR.needsUpdate = aS.needsUpdate = aL.needsUpdate = true;
  });
}
rebuildRidges(1);

const _atLand = { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null };
const _atFogTint = new THREE.Color(), _atSkyTint = new THREE.Color(), _atFar = new THREE.Color(), _atGround = new THREE.Color();
const _atSnow = new THREE.Color();
// Called every frame (and from applyTimeOfDay). dt advances the water shimmer clock.
function updateAtmosphere(dt) {
  const tod = atmo.tod;
  atmo.time += dt;
  let fogMix = 0, skyMix = 0, farMul = 1, H = 40, sharp = 0, mesa = 0, snow = 0;
  _atFogTint.copy(atmo.horizon); _atSkyTint.copy(atmo.zenith); _atFar.setHex(0x7b93a4); _atGround.copy(atmo.hemiGround);
  if (world.road && world.leg) {
    const L = landscapeAt(player.s, _atLand), a = L.a, b = L.b, t = L.t;
    fogMix = lerp(a.atmo.fogMix, b.atmo.fogMix, t) * tod.tint;
    skyMix = lerp(a.atmo.skyMix, b.atmo.skyMix, t) * tod.tint;
    farMul = lerp(a.atmo.fogFar, b.atmo.fogFar, t);
    _atFogTint.copy(a._fogTint).lerp(b._fogTint, t);
    _atSkyTint.copy(a._skyTint).lerp(b._skyTint, t);
    H = lerp(a.far.height, b.far.height, t);
    sharp = lerp(a.far.sharp, b.far.sharp, t);
    mesa = lerp(a.far.mesa, b.far.mesa, t);
    snow = lerp(a.far.snow, b.far.snow, t);
    _atFar.copy(a._farCol).lerp(b._farCol, t);
    const p0 = a._pal[0], p1 = b._pal[0];
    _atGround.setRGB(lerp(p0[0], p1[0], t) * 0.6, lerp(p0[1], p1[1], t) * 0.6, lerp(p0[2], p1[2], t) * 0.6);
  }
  // fog = time-of-day horizon (mean of both sides) tinted by the landscape
  const fog = scene.fog;
  fog.color.copy(atmo.horizon).lerp(atmo.away, 0.5).lerp(_atFogTint, fogMix);
  fog.near = tod.fogNear * farMul * atmo.fogScale;
  fog.far = tod.fogFar * farMul * atmo.fogScale;
  scene.background.copy(fog.color);
  skyUniforms.uHorizon.value.copy(atmo.horizon).lerp(_atFogTint, fogMix * 0.7);
  skyUniforms.uAway.value.copy(atmo.away).lerp(_atFogTint, fogMix * 0.7);
  skyUniforms.uZenith.value.copy(atmo.zenith).lerp(_atSkyTint, skyMix);
  hemi.groundColor.copy(atmo.hemiGround).lerp(_atGround, 0.3 * tod.tint);

  // ridges
  _atFar.lerp(fog.color, tod.ridgeTint ?? 0.2).multiplyScalar(tod.ridgeLight ?? 1);
  _atSnow.setRGB(0.9, 0.93, 0.97).lerp(fog.color, 0.25).multiplyScalar(Math.min(1.1, (tod.ridgeLight ?? 1) * 1.1));
  const cp = camera.position;
  for (let i = 0; i < ridgeLayers.length; i++) {
    const m = ridgeLayers[i], u = m.material.uniforms;
    u.uHeight.value = H * m.userData.heightMul + SKYC.ridgeBelow * 0.9;
    u.uSharp.value = sharp;
    u.uMesa.value = mesa;
    u.uSnow.value = snow;
    u.uCol.value.copy(_atFar);
    u.uSnowCol.value.copy(_atSnow);
    m.position.set(cp.x, cp.y - SKYC.ridgeBelow, cp.z);
  }
  skyUniforms.uTime.value = atmo.time;
  skyDome.position.copy(cp);
  stars.position.copy(cp);
  if (world.water) world.water.material.uniforms.uTime.value = atmo.time;
}

export { SKY_GLSL, applyTimeOfDay, atmo, camera, fogUniforms, hemi, rebuildRidges, renderer, scene, skyUniforms, stars, sun, updateAtmosphere, updateSunFollow };
