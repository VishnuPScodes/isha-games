import { TUNING } from './config.js';
import { DEG, approach, clamp, damp, smoothstep } from './util.js';
import { world } from './state.js';
import { laneLateral, laneSign, makeSample } from './road.js';
import { player } from './bike.js';
import { onLeadParked } from './main.js';
import { oncomingClear, trafficAhead } from './traffic.js';
import { makeSusp, resetSusp, roadBump, stepSusp } from './handling.js';

// ===== SECTION: LEAD RIDER =====
// Steered along the centre of the correct lane. Phases: ready -> riding -> arriving -> parked (-> leaving).
const lead = {
  unit: null, s: 0, lat: 0, v: 0, phase: 'ready', readyT: 0,
  lean: 0, yawOff: 0, x: 0, y: 0, z: 0, heading: 0, pitch: 0, wheelAngle: 0, parkS: 0,
  ov: null, ovCool: 0, ovBack: 0,           // M5: vehicle being overtaken, retry cooldown, fast lane-return timer
  leanV: 0, vPrev: 0, gradePrev: 0, susp: null,   // M6 visual only: roll spring, suspension (handling.js)
};
const _ls = makeSample();
const _lbump = { offW: 0, rumble: 0, patch: 0 };

function resetLead(s) {
  lead.s = s; lead.lat = laneLateral(); lead.v = 0;
  lead.phase = 'ready'; lead.readyT = 0;
  lead.lean = 0; lead.yawOff = 0; lead.wheelAngle = 0;
  lead.parkS = world.road.length;
  lead.ov = null; lead.ovCool = 0; lead.ovBack = 0;
  lead.leanV = 0; lead.vPrev = 0;
  if (!lead.susp) lead.susp = makeSusp(); else resetSusp(lead.susp);
  syncLeadPose();
  lead.gradePrev = _ls.grade;
}

function leadDistanceToPlayer() { return Math.hypot(lead.x - player.x, lead.z - player.z); }

// Highest speed that still lets him brake comfortably for every bend within the lookahead.
function cornerLimit(s, v) {
  const Lc = TUNING.lead, road = world.road;
  const look = (v * v) / (2 * Lc.cornerDecel) + Lc.cornerLookMin;
  let lim = Infinity;
  for (let d = 0; d <= look; d += Lc.cornerLookStep) {
    const k = Math.abs(road.kappaAt(s + d));
    if (k > 1e-5) {
      const va = Math.sqrt(Lc.cornerLatAccel / k);
      const vr = Math.sqrt(va * va + 2 * Lc.cornerDecel * d);
      if (vr < lim) lim = vr;
    }
  }
  return lim;
}

function updateLead(dt) {
  const Lc = TUNING.lead, B = TUNING.bike, road = world.road;
  const cruise = world.leg.cruiseKmh / 3.6;
  let vt = 0;
  switch (lead.phase) {
    case 'ready':
      lead.readyT += dt;
      if (player.v > 1.5 || lead.readyT > Lc.startDelay) lead.phase = 'riding';
      break;
    case 'riding':
    case 'arriving': {
      const gap = lead.s - player.s;
      if (gap < Lc.gapNear) {
        // player is close (or ahead): keep the gap open
        vt = clamp(player.v + (Lc.gapNear - gap) * Lc.catchUpGain, cruise, cruise * Lc.catchUpMax);
      } else {
        // 150–400 m behind: ease to 75 %; beyond 400 m he does not wait
        const wait = smoothstep(Lc.gapFar, Lc.gapFar + 25, gap) * (1 - smoothstep(Lc.gapGiveUp, Lc.gapGiveUp + 25, gap));
        vt = cruise * (1 - (1 - Lc.slowFactor) * wait);
      }
      vt = Math.min(vt, cornerLimit(lead.s, lead.v));
      if (lead.phase === 'riding') vt = trafficPlan(vt, dt);
      else lead.ov = null;
      const toPark = lead.parkS - lead.s;
      if (toPark < Lc.arriveDistance) lead.phase = 'arriving';
      vt = Math.min(vt, Math.sqrt(2 * Lc.stopDecel * Math.max(0, toPark - 0.3)));
      break;
    }
    case 'leaving':
      vt = Math.min(cruise * 0.7, cornerLimit(lead.s, lead.v));
      break;
    case 'parked':
    default:
      vt = 0;
  }
  lead.v += clamp(vt - lead.v, -Lc.decel * dt, Lc.accel * dt);
  if (lead.phase === 'parked') lead.v = 0;
  lead.s = Math.min(lead.s + lead.v * dt, road.sMax - 5);

  if (lead.phase === 'arriving') {
    const toPark = lead.parkS - lead.s;
    if (toPark <= 0.3 || (toPark < 1.2 && lead.v < 1.2)) {
      lead.phase = 'parked';
      lead.v = 0;
      onLeadParked();
    }
  }

  // lateral: lane centre, or the kerb when arriving
  const latTarget = (lead.phase === 'arriving' || lead.phase === 'parked') ? laneSign() * Lc.parkLateral : lead.ov ? -laneLateral() : laneLateral();
  const prevLat = lead.lat;
  lead.ovBack = Math.max(0, lead.ovBack - dt);
  const latRate = lead.ov || lead.ovBack > 0 ? Lc.overtakeLatSpeed : Lc.latSpeed;
  lead.lat = approach(lead.lat, latTarget, latRate * dt * clamp(lead.v / 4, 0, 1));
  const latVel = dt > 0 ? (lead.lat - prevLat) / dt : 0;

  road.sample(lead.s, _ls);
  const maxLean = B.maxLeanDeg * DEG;
  const tl = lead.phase === 'parked'
    ? Lc.standLean                                         // resting on the side stand
    : clamp(Math.atan((lead.v * lead.v * _ls.kappa) / B.gravity), -maxLean, maxLean);
  if (lead.phase === 'parked') { lead.lean += (tl - lead.lean) * damp(2.5, dt); lead.leanV = 0; }
  else {
    // M6: the same roll spring as the player's bike (visual only: his path is unchanged), so he tips into bends
    // with a little weight and stands back up the same way
    const sp = Math.max(0, lead.v);
    const wn = B.leanOmegaLow + (B.leanOmegaHigh - B.leanOmegaLow) * smoothstep(B.leanOmegaKmh[0] / 3.6, B.leanOmegaKmh[1] / 3.6, sp);
    lead.leanV += (wn * wn * (tl - lead.lean) - 2 * B.leanDamping * wn * lead.leanV) * dt;
    lead.lean = clamp(lead.lean + lead.leanV * dt, -maxLean, maxLean);
  }
  const yo = -Math.atan2(latVel, Math.max(lead.v, 2));
  lead.yawOff += (yo - lead.yawOff) * damp(8, dt);
  lead.wheelAngle = (lead.wheelAngle + (lead.v / B.wheelRadius) * dt) % (Math.PI * 2);
  updateLeadSuspension(dt);
  syncLeadPose();
}

// M6 visual: dive into his braking zones, squat pulling away, the road's bumps and crests, like the player's bike.
function updateLeadSuspension(dt) {
  if (!lead.susp || dt <= 0) return;
  const S = TUNING.bike.susp, R = TUNING.road;
  const aLong = lead.phase === 'parked' ? 0 : (lead.v - lead.vPrev) / dt;
  lead.vPrev = lead.v;
  const aVert = lead.v * lead.v * (_ls.grade - lead.gradePrev) / Math.max(0.05, lead.v * dt);
  lead.gradePrev = _ls.grade;
  _lbump.offW = smoothstep(R.width / 2 + R.shoulder, R.width / 2 + R.shoulder + 2.5, Math.abs(lead.lat));
  const moving = lead.phase === 'parked' ? 0 : 1;
  const uf = roadBump(lead.s + S.frontZ, lead.lat, _lbump) * moving, ur = roadBump(lead.s + S.rearZ, lead.lat, _lbump) * moving;
  stepSusp(lead.susp, aLong, lead.v > 0.5 ? aVert : 0, lead.lean, uf, ur, dt);
}

// M5 traffic: follow a slower vehicle in his lane, or overtake it (briefly in the oncoming lane) when the road
// ahead is clear of oncoming traffic for the whole pass plus a margin, and fairly straight.
function trafficPlan(vt, dt) {
  const Lc = TUNING.lead, road = world.road, lane = laneLateral();
  lead.ovCool = Math.max(0, lead.ovCool - dt);
  const ONCOMING = 34;                                     // assumed oncoming speed (m/s) for the clearance check
  if (lead.ov) {
    const o = lead.ov;
    if (!o.active || o.dir < 0 || lead.s > o.s + o.len / 2 + 12) { lead.ov = null; lead.ovBack = 2.5; }
    else if (lead.s < o.s - o.len / 2 - 3 && !oncomingClear(lead.s, lead.s + (lead.v + ONCOMING) * 2.2 + 50)) {
      lead.ov = null; lead.ovCool = 2.5; lead.ovBack = 2.5;   // abort: drop back into the lane behind it
    } else return Math.max(vt, o.v + 6);
  }
  const look = Math.max(60, lead.v * Lc.overtakeLook);
  const ahead = trafficAhead(lead.s, lane, look);
  if (!ahead || ahead.v > vt - 1) return vt;
  const gap = ahead.s - ahead.len / 2 - lead.s;
  const tPass = (Math.max(0, gap) + ahead.len + 24) / Math.max(4, vt - ahead.v);
  if (lead.ovCool <= 0 && tPass < 7) {
    let straight = true;
    const dist = Math.min(400, vt * tPass + 40);
    for (let d = 0; d <= dist; d += 20) if (Math.abs(road.kappaAt(lead.s + d)) > 1 / 230) { straight = false; break; }
    if (straight && oncomingClear(lead.s, lead.s + (vt + ONCOMING) * tPass + Lc.overtakeMargin)) { lead.ov = ahead; return vt; }
  }
  return Math.min(vt, Math.max(0, ahead.v + (gap - Lc.followGap) * 0.6));
}

function syncLeadPose() {
  const R = TUNING.road;
  world.road.sample(lead.s, _ls);
  lead.x = _ls.x + _ls.rx * lead.lat;
  lead.z = _ls.z + _ls.rz * lead.lat;
  lead.y = Math.abs(lead.lat) <= R.width / 2 + R.shoulder ? _ls.y + 0.03 : _ls.y - TUNING.terrain.underRoad;
  lead.heading = _ls.theta + lead.yawOff;
  lead.pitch = Math.atan(_ls.grade);
}

export { lead, leadDistanceToPlayer, resetLead, updateLead };
