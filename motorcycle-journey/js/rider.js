import { TUNING } from './config.js';
import { DEG, approach, clamp, damp, smoothstep } from './util.js';
import { world } from './state.js';
import { laneLateral, laneSign, makeSample } from './road.js';
import { player } from './bike.js';
import { onLeadParked } from './main.js';

// ===== SECTION: LEAD RIDER =====
// Steered along the centre of the correct lane. Phases: ready -> riding -> arriving -> parked (-> leaving).
const lead = {
  unit: null, s: 0, lat: 0, v: 0, phase: 'ready', readyT: 0,
  lean: 0, yawOff: 0, x: 0, y: 0, z: 0, heading: 0, pitch: 0, wheelAngle: 0, parkS: 0,
};
const _ls = makeSample();

function resetLead(s) {
  lead.s = s; lead.lat = laneLateral(); lead.v = 0;
  lead.phase = 'ready'; lead.readyT = 0;
  lead.lean = 0; lead.yawOff = 0; lead.wheelAngle = 0;
  lead.parkS = world.road.length;
  syncLeadPose();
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
  const latTarget = (lead.phase === 'arriving' || lead.phase === 'parked') ? laneSign() * Lc.parkLateral : laneLateral();
  const prevLat = lead.lat;
  lead.lat = approach(lead.lat, latTarget, Lc.latSpeed * dt * clamp(lead.v / 4, 0, 1));
  const latVel = dt > 0 ? (lead.lat - prevLat) / dt : 0;

  road.sample(lead.s, _ls);
  const maxLean = B.maxLeanDeg * DEG;
  const tl = lead.phase === 'parked'
    ? Lc.standLean                                         // resting on the side stand
    : clamp(Math.atan((lead.v * lead.v * _ls.kappa) / B.gravity), -maxLean, maxLean);
  lead.lean += (tl - lead.lean) * damp(lead.phase === 'parked' ? 2.5 : 6, dt);
  const yo = -Math.atan2(latVel, Math.max(lead.v, 2));
  lead.yawOff += (yo - lead.yawOff) * damp(8, dt);
  lead.wheelAngle = (lead.wheelAngle + (lead.v / B.wheelRadius) * dt) % (Math.PI * 2);
  syncLeadPose();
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
