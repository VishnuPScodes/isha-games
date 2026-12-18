import * as THREE from 'three';
import { mulberry32 } from './util.js';
import { atmo, hemi, renderer, skyUniforms, stars, sun } from './scene.js';
import { setHeadlight } from './bike.js';
import { getTemplate } from './models.js';
import { buildBalloon, buildCampfire, buildGate, buildHills, buildRug, buildSkyline, buildTent } from './stopprops.js';

// ===== SECTION: MOMENTS (the five stop scripts) =====
// Each script is a generator taking the moment context `c` from stops.js. `yield` waits one frame;
// `yield* c.wait(s)`, `yield* c.until(fn, max)` and `yield* c.line(s)` (next DIALOGUE line) wait longer.
// Positions use the stop frame: c.P(ds, k, h) = ds metres along the road from where Sadhguru parked,
// k metres towards the kerb (his bike stands at k 6.2, the player's 4.4 m behind it), h above the ground.

// Offset a point in a figure's frame: x = to its left, z = forwards, for a figure facing `yaw`.
function off(p, yaw, x, z, out = new THREE.Vector3()) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return out.set(p.x + c * x + s * z, p.y, p.z - s * x + c * z);
}
const HEAD = 1.62;   // standing eye height for look targets
function headOf(fig, h = HEAD) { return new THREE.Vector3(fig.anchor.x, fig.anchor.y + h, fig.anchor.z); }

// Both riders get off: Sadhguru first, then the player, each stepping to the kerb side of their bike.
function* dismountBoth(c, leadYaw = null, meYaw = null) {
  const ls = c.P(0.3, 7.3), ms = c.P(-4.1, 7.3);
  c.lead.dismount(c.group, ls, leadYaw ?? c.yawTo(ls, ms));
  yield* c.wait(0.9);
  c.me.dismount(c.group, ms, meYaw ?? c.yawTo(ms, ls));
  yield* c.until(() => !c.lead.tween && !c.me.tween, 2.5);
  yield* c.wait(0.3);
}

// ---------- 1. Greenwich, London: greeting, the skyline, first photo ----------
function* greenwich(c) {
  const sky = c.P(70, 430);
  yield* c.begin(() => {
    const s = buildSkyline(11);
    s.position.copy(c.P(60, 440));
    s.position.y = Math.min(s.position.y, sky.y) + 6;
    s.rotation.y = c.kerbYaw;                      // local +Z points away from the road (built facing -Z)
    c.add(s);
    c.shot(c.P(10, 0.8, 1.2), c.P(-2, 6.6, 0.95), c.P(7.5, 1.8, 1.35), c.P(-2, 6.6, 1.05), 13, { fov: 42 });
  });
  yield* c.wait(0.6);
  c.title();
  yield* dismountBoth(c);
  c.lead.lookAt(headOf(c.me)); c.me.lookAt(headOf(c.lead));
  yield* c.line(5);                                  // greeting
  yield* c.line(6);
  // turn to the city: both walk out to the grass edge and stand side by side
  const skyLook = c.P(70, 430, 70);
  const la = c.P(-0.6, 9.8), ma = c.P(-2.1, 9.8);
  c.lead.lookAt(null); c.me.lookAt(null);
  c.lead.walkTo([la], c.yawTo(la, skyLook));
  yield* c.wait(0.4);
  c.me.walkTo([ma], c.yawTo(ma, skyLook));
  c.shot(c.P(-4.2, 4.4, 2.6), c.P(50, 300, 55), c.P(-2.6, 5.0, 2.9), c.P(56, 300, 62), 30, { fov: 40, fov1: 37, blend: 3.5 });
  yield* c.until(() => !c.lead.busy && !c.me.busy, 7);
  yield* c.line(6);                                  // look back at the city
  // photo tutorial: wait for the first photo, or move on after ~20 s
  const n0 = c.photoCount();
  c.hint('Press P to take a photo.', 6);
  c.prompt('Press <kbd>P</kbd> to take a photo');
  yield* c.until(() => c.photoCount() > n0, 20);
  c.prompt(null);
  if (c.photoCount() > n0) {
    yield* c.wait(1.4);
    c.lead.lookAt(headOf(c.me));
    yield* c.line(5);                                // about the photo
  } else c.skipLine();
  // a wide, slow closing shot of the two of them, the bikes and the city
  c.lead.lookAt(headOf(c.me));
  c.shot(c.P(-9, 2.2, 1.7), c.P(-1, 9, 1.3), c.P(-6, 1.4, 2.4), c.P(10, 30, 6), 40, { fov: 44, blend: 3 });
  yield* c.wait(2);
  yield* c.line(6);                                  // ride at your own pace
  c.lead.lookAt(null);
  c.ready();
}

// ---------- 2. Lake Lucerne: the bench by the water, a slow drift over the lake ----------
function* lucerne(c) {
  const yaw = c.kerbYaw;                             // the bench faces the water
  const bench = c.P(2.0, 10.4);
  const seatL = off(bench, yaw, -0.45, 0.04), seatM = off(bench, yaw, 0.45, 0.04);
  yield* c.begin(() => {
    const b = c.model('bench');
    b.position.copy(bench);
    b.rotation.y = yaw;
    c.add(b);
    c.shot(c.P(-14, -2.6, 1.7), c.P(1.2, 9, 0.8), c.P(-11.5, -2.0, 1.8), c.P(1.8, 9.5, 0.9), 14, { fov: 44 });
  });
  yield* c.wait(0.5);
  c.title();
  yield* dismountBoth(c, yaw, yaw);
  // round the bench ends, stand in front of the seat, turn to the lake, sit
  c.lead.walkTo([off(bench, yaw, -1.3, -0.3), off(bench, yaw, -0.45, 0.45)], yaw);
  yield* c.wait(0.5);
  c.me.walkTo([off(bench, yaw, 1.3, -0.3), off(bench, yaw, 0.45, 0.45)], yaw);
  yield* c.until(() => !c.lead.busy, 10);
  c.lead.setPose('sitBench', 1.3); c.lead.slideTo(seatL, 1.2);
  yield* c.until(() => !c.me.busy, 6);
  c.me.setPose('sitBench', 1.3); c.me.slideTo(seatM, 1.2);
  yield* c.wait(1.4);
  // over the shoulders, then rise and drift out over the water towards the peaks (~45 s)
  c.shot(off(bench, yaw, 0, -3.0).setY(bench.y + 1.45), off(bench, yaw, 0, 40).setY(bench.y + 0.3),
    c.P(4.5, 15, 5), c.P(40, 300, 75), 46, { fov: 42, fov1: 50, blend: 3 });
  yield* c.wait(6);
  c.lead.lookAt(c.P(20, 120, 20));
  yield* c.line(7);                                  // the one short line
  yield* c.wait(18);
  c.ready();
  yield* c.wait(18);
  c.shot(c.P(4.5, 15, 5), c.P(40, 300, 75), c.P(1, 15.5, 6), c.P(-20, 300, 70), 60, { fov: 50, ease: 'linear' });
}

// ---------- 3. Cappadocia: dawn, balloons rising over the valley ----------
const DAWN_TO = { horizon: 0xf8d6b4, zenith: 0x6f93c8, away: 0xcac4d2, hemi: 1.25, sun: 2.9, exposure: 1.12 };
function* cappadocia(c) {
  const yaw = c.kerbYaw;
  const spot = c.P(2.2, 9.8);
  const seatL = off(spot, yaw, -0.55, 0), seatM = off(spot, yaw, 0.55, 0);
  const rnd = mulberry32(3307);
  const balloons = [];
  yield* c.begin(() => {
    const rug = buildRug(2.4, 1.6);
    rug.position.copy(spot); rug.rotation.y = yaw;
    c.add(rug);
    for (let i = 0; i < 13; i++) {
      const k = 70 + Math.pow(rnd(), 0.8) * 330, ds = -80 + rnd() * 380;
      const b = buildBalloon(i, 100 + i);
      const p = c.P(ds, k);
      b.group.position.copy(p);
      b.group.rotation.y = rnd() * 6.28;
      const s = 0.9 + rnd() * 0.35;
      b.group.scale.setScalar(s);
      c.add(b.group);
      balloons.push({
        b, y0: p.y, delay: i < 3 ? -40 - rnd() * 30 : 2 + rnd() * 28, speed: 0.9 + rnd() * 1.1,
        top: 50 + rnd() * 130, drift: 0.25 + rnd() * 0.25, ph: rnd() * 6.28, near: k < 160,
      });
    }
    // dawn brightening over ~65 s
    const tod = atmo.tod;
    const h0 = new THREE.Color(tod.horizon), z0 = new THREE.Color(tod.zenith), a0 = new THREE.Color(tod.away);
    const h1 = new THREE.Color(DAWN_TO.horizon), z1 = new THREE.Color(DAWN_TO.zenith), a1 = new THREE.Color(DAWN_TO.away);
    const hemi0 = tod.hemiIntensity, sun0 = tod.sunIntensity, exp0 = tod.exposure, stars0 = stars.material.opacity;
    const sd = skyUniforms.uSunDir.value, sy0 = sd.y;
    const wind = new THREE.Vector3(Math.sin(c.roadYaw), 0, Math.cos(c.roadYaw));
    let lastBurn = 0;
    c.anim((dt, t) => {
      const u = Math.min(1, t / 65), e = u * u * (3 - 2 * u);
      atmo.horizon.copy(h0).lerp(h1, e); atmo.zenith.copy(z0).lerp(z1, e); atmo.away.copy(a0).lerp(a1, e);
      hemi.intensity = hemi0 + (DAWN_TO.hemi - hemi0) * e;
      sun.intensity = sun0 + (DAWN_TO.sun - sun0) * e;
      renderer.toneMappingExposure = exp0 + (DAWN_TO.exposure - exp0) * e;
      stars.material.opacity = stars0 * (1 - e);
      sd.y = sy0 + 0.12 * e; sd.normalize();
      for (const B of balloons) {
        B.b.update(dt);
        const tt = t - B.delay;
        const rise = tt <= 0 ? 0 : Math.min(B.top, B.speed * (tt - 4 * (1 - Math.exp(-tt / 4))));
        const g = B.b.group;
        g.position.y = B.y0 + rise;
        if (tt > 0) g.position.addScaledVector(wind, B.drift * dt);
        g.rotation.z = Math.sin(t * 0.4 + B.ph) * 0.02;
        if (B.near && B.b.isBurning() && t - lastBurn > 6) { lastBurn = t; c.cue('balloonBurner'); }
      }
    });
    c.shot(c.P(-9, 1.8, 1.5), c.P(2, 9.5, 1.2), c.P(-7, 2.4, 1.6), c.P(3, 10, 1.6), 13, { fov: 46 });
  });
  yield* c.wait(0.5);
  c.title();
  yield* dismountBoth(c, yaw, yaw);
  c.lead.walkTo([off(seatL, yaw, 0, -0.35)], yaw);
  yield* c.wait(0.4);
  c.me.walkTo([off(seatM, yaw, 0, -0.35)], yaw);
  yield* c.until(() => !c.lead.busy && !c.me.busy, 9);
  c.lead.setPose('sitGround', 1.6); c.lead.slideTo(seatL, 1.4);
  c.me.setPose('sitGround', 1.6); c.me.slideTo(seatM, 1.4);
  yield* c.wait(1.2);
  // low behind the pair on the ridge, watching the balloons climb
  const cluster = c.P(90, 170, 30);
  c.shot(off(spot, yaw, 0.3, -3.6).setY(spot.y + 1.2), cluster.clone(), off(spot, yaw, 0.6, -3.2).setY(spot.y + 1.45),
    cluster.clone().setY(cluster.y + 35), 26, { fov: 48, blend: 2.5 });
  yield* c.wait(3);
  c.lead.lookAt(cluster);
  yield* c.line(6);                                  // they are rising
  yield* c.wait(3);
  c.hint('Press P to take a photo.', 5);
  c.prompt('Press <kbd>P</kbd> to take a photo');
  yield* c.wait(10);
  c.prompt(null);
  // a slow crane up over the valley: balloons, chimneys and the sun
  c.shot(off(spot, yaw, -1.5, -2.5).setY(spot.y + 2.2), c.P(120, 200, 50), off(spot, yaw, -6, -8).setY(spot.y + 11),
    c.P(160, 260, 90), 32, { fov: 46, fov1: 52, blend: 3 });
  yield* c.wait(6);
  c.me.lookAt(headOf(c.lead, 0.85));
  yield* c.line(6);                                  // mornings like this
  c.me.lookAt(cluster);
  yield* c.wait(4);
  c.ready();
}

// ---------- 4. Wadi Rum: campfire under the stars, a short conversation ----------
function* wadirum(c) {
  const fire = c.P(5, 12.5);
  const faceIn = (a) => a + Math.PI;
  const ring = (a, r) => new THREE.Vector3(fire.x + Math.sin(a) * r, fire.y, fire.z + Math.cos(a) * r);
  const base = c.yawTo(fire, c.P(-2, 6.2));          // from the fire towards the bikes
  const aL = base - 0.55, aM = base + 0.75;
  const seatL = ring(aL, 1.9), seatM = ring(aM, 1.9);
  seatL.y = c.ground(seatL.x, seatL.z); seatM.y = c.ground(seatM.x, seatM.z);
  yield* c.begin(() => {
    const f = buildCampfire();
    f.group.position.copy(fire);
    c.add(f.group);
    c.anim((dt) => f.update(dt));
    const tent = buildTent();
    const tp = c.P(11, 19.5);
    tent.position.copy(tp);
    tent.rotation.y = c.yawTo(tp, fire);
    c.add(tent);
    for (const [a, s] of [[aL, seatL], [aM, seatM]]) {
      const rug = buildRug(1.3, 1.0, ['#5a2420', '#c99a3e', '#2c3550', '#e8d9b8']);
      rug.position.copy(s); rug.rotation.y = faceIn(a);
      c.add(rug);
    }
    setHeadlight(false);
    c.cue('campfire', true);
    c.shot(c.P(-8, 1.2, 2.4), fire.clone().setY(fire.y + 0.8), c.P(-5.5, 2.2, 2.1), fire.clone().setY(fire.y + 0.7), 15, { fov: 46 });
  });
  yield* c.wait(0.5);
  c.title();
  yield* dismountBoth(c);
  c.lead.walkTo([ring(aL, 2.25)], faceIn(aL));
  yield* c.wait(0.5);
  c.me.walkTo([ring(aM, 2.25)], faceIn(aM));
  yield* c.until(() => !c.lead.busy && !c.me.busy, 12);
  c.lead.setPose('sitGround', 1.6); c.lead.slideTo(seatL, 1.4);
  c.me.setPose('sitGround', 1.6); c.me.slideTo(seatM, 1.4);
  yield* c.wait(1.6);
  // a low two-shot across the fire
  const mid = seatL.clone().lerp(seatM, 0.5);
  const camA = base + Math.PI + 0.1;                 // across the fire from the pair
  const across = ring(camA + 0.1, 4.6).setY(fire.y + 1.0);
  c.shot(across, mid.clone().setY(mid.y + 0.75), ring(camA + 0.02, 3.7).setY(fire.y + 0.95), mid.clone().setY(mid.y + 0.8), 22,
    { fov: 44, fov1: 40, blend: 2.5 });
  c.lead.lookAt(fire.clone().setY(fire.y + 0.4)); c.me.lookAt(fire.clone().setY(fire.y + 0.4));
  yield* c.wait(1.5);
  c.lead.lookAt(headOf(c.me, 0.85));
  yield* c.line(6);                                  // conversation, line 1
  c.me.lookAt(c.P(30, 60, 120));
  yield* c.line(5);                                  // line 2 (you)
  c.lead.lookAt(c.P(30, 60, 120));
  yield* c.line(6);                                  // line 3
  // stargazing: they lean back, the camera tilts up to the sky
  c.lead.lookAt(null); c.me.lookAt(null);
  c.lead.setPose('stargaze', 2.2); c.me.setPose('stargaze', 2.2);
  const behind = off(mid, c.yawTo(mid, fire), 0.4, -3.0).setY(mid.y + 1.1);
  const skyPt = fire.clone().add(new THREE.Vector3(Math.sin(c.yawTo(mid, fire)) * 90, 170, Math.cos(c.yawTo(mid, fire)) * 90));
  c.shot(behind, fire.clone().setY(fire.y + 0.6), behind.clone().setY(behind.y - 0.2), skyPt, 11,
    { fov: 50, fov1: 62, blend: 2, ease: 'inout' });
  yield* c.wait(13);
  c.ready();
  c.shot(behind.clone().setY(behind.y - 0.2), skyPt, behind.clone().setY(behind.y - 0.1), skyPt.clone().add(new THREE.Vector3(25, 10, 0)), 50,
    { fov: 62, ease: 'linear' });
}

// ---------- 5. Isha Yoga Center: sunset arrival, a short walk to the gate ----------
function* isha(c) {
  const gateP = c.P(30, 0);
  yield* c.begin(() => {
    const g = getTemplate('isha_gate').fromFile ? c.model('isha_gate') : buildGate();   // models/isha_gate.glb wins
    g.position.copy(gateP);
    g.rotation.y = c.roadYaw;
    c.add(g);
    const hills = buildHills(atmo.horizon);
    hills.position.copy(gateP).setY(gateP.y - 10);
    hills.rotation.y = c.roadYaw;
    c.add(hills);
    for (const [ds, k] of [[24, 9.5], [36, 10], [24, -9.5], [36, -10], [14, -11]]) {
      const t = c.model(Math.abs(ds) % 12 ? 'tree_palm' : 'tree_broadleaf');
      t.position.copy(c.P(ds, k));
      t.rotation.y = ds * 1.7;
      c.add(t);
    }
    c.shot(c.P(-13, 2.6, 1.6), gateP.clone().setY(gateP.y + 5), c.P(-10.5, 2.4, 1.7), gateP.clone().setY(gateP.y + 5.5), 12, { fov: 46 });
  });
  yield* c.wait(0.6);
  c.title();
  yield* dismountBoth(c);
  c.lead.lookAt(headOf(c.me)); c.me.lookAt(headOf(c.lead));
  yield* c.line(5);                                  // we are here
  // walk together towards the gate, side by side on the road
  c.lead.lookAt(null); c.me.lookAt(null);
  const fwd = c.roadYaw;
  c.lead.walkTo([c.P(1.9, 7.3), c.P(3.2, 3.8), c.P(8, 0.75), c.P(21, 0.75)], fwd, 1.0);
  yield* c.wait(0.3);
  c.me.walkTo([c.P(-0.5, 3.8), c.P(7, -0.75), c.P(20, -0.75)], fwd, 1.0);
  const _m = new THREE.Vector3(), _cam = new THREE.Vector3(), _lk = new THREE.Vector3();
  let init = false;
  c.follow((t, outP, outL) => {
    _m.copy(c.lead.anchor).lerp(c.me.anchor, 0.5);
    off(_m, fwd, -2.2 * c.side, -6.2, outP).setY(_m.y + 1.9);
    off(_m, fwd, 0, 9, outL).setY(_m.y + 1.4);
    if (!init) { _cam.copy(outP); _lk.copy(outL); init = true; }
    _cam.lerp(outP, Math.min(1, c.dt * 1.6)); _lk.lerp(outL, Math.min(1, c.dt * 1.6));
    outP.copy(_cam); outL.copy(_lk);
  }, { fov: 44, blend: 3 });
  yield* c.wait(4);
  yield* c.line(6);                                  // thank you
  yield* c.until(() => !c.lead.busy && !c.me.busy, 30);
  // crane up over them: the gate, the hills and the sunset
  c.lead.lookAt(gateP.clone().setY(gateP.y + 6)); c.me.lookAt(gateP.clone().setY(gateP.y + 6));
  c.shot(c.P(14, 2.2, 1.8), gateP.clone().setY(gateP.y + 5), c.P(7, 3.5, 7.5), c.P(260, 0, 110), 18, { fov: 46, fov1: 50, blend: 2.5 });
  yield* c.wait(5);
  yield* c.line(6);                                  // closing line
  c.ready('Press <kbd>E</kbd> to see your photos and finish the journey');
}

// Fallback for a stop without a script.
function* generic(c) {
  yield* c.begin(() => {
    c.shot(c.P(9, 1, 1.3), c.P(-2, 6.4, 1), c.P(7, 1.6, 1.4), c.P(-2, 6.4, 1.1), 14, { fov: 44 });
  });
  c.title();
  yield* dismountBoth(c);
  yield* c.line(5);
  yield* c.line(5);
  c.ready();
}

const MOMENTS = { greenwich, lucerne, cappadocia, wadirum, isha, generic };

export { MOMENTS };
