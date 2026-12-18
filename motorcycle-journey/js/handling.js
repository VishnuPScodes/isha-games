import { TUNING } from './config.js';
import { DEG, approach, clamp, damp, smoothstep, valueNoise2 } from './util.js';
import { driveTrain, gearLeverage, makeDrive, rpmNorm } from './drivetrain.js';

// ===== SECTION: HANDLING (M6) =====
// The pure riding model: longitudinal (throttle lag, power and traction limits, gear-dependent engine braking,
// asymptotic aero drag, ramped brakes with ABS at the grip limit), lean-led steering (steer -> target lean -> roll
// spring -> yaw rate from the lean, r = v² / (g tan θ)), a friction-circle grip limit (run wide + rear step-out
// visual + squeal level, never a crash), and a spring-damper suspension (heave + pitch) driven by load transfer,
// cornering load, vertical curvature and a road-roughness profile.
// No DOM, no three.js, no world access: bike.js (player) and rider.js (Sadhguru, suspension and roll only) feed it,
// and the headless sanity sim imports it directly. All numbers live in TUNING.bike (and TUNING.bike.susp).

// Fields the model keeps on a rider object (the player, or a test object in the sim).
function initRide(o) {
  o.thr = 0; o.brk = 0; o.hard = 0;               // effective (lagged / ramped) throttle and brakes, 0..1
  o.leanV = 0;                                     // roll rate (rad/s)
  o.aLong = 0; o.aLat = 0;                         // accelerations actually achieved (m/s²); + = forward / left
  o.gripUse = 0;                                   // lateral demand ÷ lateral grip available (> 1 = running wide)
  o.slipLat = 0;                                   // outward slide velocity along the bike's right (m/s)
  o.slideYaw = 0; o.slideYawV = 0;                 // visual rear step-out (rad), added to the drawn heading only
  o.squeal = 0; o.engBrake = 0; o.rideT = 0;
  if (!o.drive) o.drive = makeDrive();
  if (!o.susp) o.susp = makeSusp();
  return o;
}
function resetRide(o) {
  o.thr = 0; o.brk = 0; o.hard = 0; o.leanV = 0; o.aLong = 0; o.aLat = 0; o.gripUse = 0;
  o.slipLat = 0; o.slideYaw = 0; o.slideYawV = 0; o.squeal = 0; o.engBrake = 0;
  resetSusp(o.susp);
}

// Aero drag coefficient (per metre) derived from the power and the top speed: drive = drag at topSpeed × balance,
// so the bike creeps up to its top speed instead of hitting a wall, then the speed cap holds it there.
function aeroCoef() {
  const B = TUNING.bike, vb = (B.topSpeedKmh / 3.6) * B.topSpeedBalance;
  return Math.max(0, (B.powerPerKg / vb - B.rollDrag) / (vb * vb));
}

// One physics step of the player's bike. ctl: { throttle 0..1, brake, hard, steer -1..1 (+ = left), locked }.
// surf: { grip (multiplier on TUNING.bike.grip), offW (0..1 off-road weight, adds drag) }.
// Updates p.v, p.steer, p.lean, p.leanV, p.yawRate, p.slipLat, p.slideYaw, the gearbox and the grip readouts.
function stepRide(p, ctl, surf, dt) {
  const B = TUNING.bike, g = B.gravity;
  const locked = ctl.locked;
  const thrIn = locked ? 0 : ctl.throttle;
  const brIn = !locked && ctl.brake ? 1 : 0, hdIn = !locked && ctl.hard ? 1 : 0;
  const steerIn = locked ? 0 : ctl.steer;
  p.rideT += dt;

  // controls: the steer input ramps in and centres; the throttle opens with a slight lag; brakes build up
  p.steer = approach(p.steer, steerIn, (steerIn !== 0 ? B.steerRate : B.steerReturn) * dt);
  p.thr += (thrIn - p.thr) * damp(1 / (thrIn > p.thr ? B.throttleLag : B.throttleOffLag), dt);
  if (thrIn === 0 && p.thr < 1e-3) p.thr = 0;
  p.brk = approach(p.brk, brIn, dt / B.brakeRamp);
  p.hard = approach(p.hard, hdIn, dt / B.brakeRamp);

  // ---- longitudinal ----
  const vTop = B.topSpeedKmh / 3.6;
  const v0 = p.v, sp = Math.abs(v0);
  const muG = B.grip * g * surf.grip;               // total tyre force available (m/s²)
  driveTrain(p.drive, sp * 3.6, p.thr, dt);         // gear and rpm first: shift cut and engine braking need them
  let drive = 0, decel = 0, brakeA = 0;
  if (p.thr > 0 && v0 >= -0.05) {
    // traction-limited launch, then power-limited (a = P / (m v)); the drive dips while a gear changes
    drive = Math.min(B.accel, B.powerPerKg / Math.max(v0, 1), muG) * p.thr * (p.drive.shift > 0 ? B.shiftCut : 1);
  } else if (thrIn > 0 && v0 < -0.05) decel += B.brake;   // throttle while rolling back acts as a brake
  if (v0 > 0.2) brakeA = B.brake * p.brk;
  else if (brIn && thrIn === 0) drive -= B.reverseAccel;   // S at a standstill walks the bike backwards
  if (sp > 0.05) brakeA = Math.max(brakeA, B.hardBrake * p.hard);
  // engine braking: off throttle with the clutch engaged; stronger in low gears (leverage) and at high rpm
  const clutch = smoothstep(B.engineBrakeKmh[0] / 3.6, B.engineBrakeKmh[1] / 3.6, v0);
  p.engBrake = Math.min(B.engineBrakeMax, B.engineBrake * gearLeverage(p.drive.gear) * rpmNorm(p.drive.rpm)) * (1 - p.thr) * clutch;
  brakeA = Math.min(brakeA, Math.max(0, muG - p.engBrake));   // ABS: brakes + engine never exceed the grip
  decel += brakeA + p.engBrake;
  if (locked) decel += B.autoStopDecel;
  decel += B.rollDrag + aeroCoef() * v0 * v0 + surf.offW * (B.offroadDrag + B.offroadDragPerSpeed * sp);
  let v = v0 + drive * dt;
  const dv = decel * dt;
  if (v > 0) v = Math.max(0, v - dv); else if (v < 0) v = Math.min(0, v + dv);
  v = clamp(v, -B.reverseMax, vTop);
  p.v = v;
  p.aLong = dt > 0 ? (v - v0) / dt : 0;
  const tyreLong = Math.max(brakeA + p.engBrake, Math.max(0, drive));   // longitudinal tyre force (m/s²)

  // ---- lean-led steering ----
  // steer -> target lean (capped so the turn is never tighter than minTurnRadius); lean follows on a roll spring
  // that is quicker at low speed; the yaw rate comes from the lean: r = v² / (g tan θ) -> yawRate = g tan θ / v.
  const maxLean = B.maxLeanDeg * DEG;
  const leanCap = Math.min(maxLean, Math.atan((sp * sp) / (g * B.minTurnRadius)));
  const target = p.steer * leanCap;
  const wn = B.leanOmegaLow + (B.leanOmegaHigh - B.leanOmegaLow) * smoothstep(B.leanOmegaKmh[0] / 3.6, B.leanOmegaKmh[1] / 3.6, sp);
  p.leanV += (wn * wn * (target - p.lean) - 2 * B.leanDamping * wn * p.leanV) * dt;
  p.lean += p.leanV * dt;
  if (Math.abs(p.lean) > maxLean) { p.lean = Math.sign(p.lean) * maxLean; p.leanV = 0; }

  // ---- grip: friction circle ----
  const aDemand = g * Math.tan(p.lean);             // lateral acceleration the lean asks for (+ = left)
  const ad = Math.abs(aDemand), sgn = aDemand >= 0 ? 1 : -1;
  // (arcade: a share of the lateral grip is always kept, so braking mid-corner runs wide but still turns)
  const latAvail = Math.max(muG * B.cornerGripKeep, Math.sqrt(Math.max(0, muG * muG - tyreLong * tyreLong)));
  const aAch = Math.min(ad, latAvail);
  const moving = smoothstep(B.slideMinKmh / 3.6, B.slideMinKmh / 3.6 + 3, sp);
  const excess = (ad - aAch) * moving;
  p.gripUse = Math.min(3, ad / Math.max(latAvail, 0.05)) * moving;
  const w = smoothstep(B.directSteerKmh[0] / 3.6, B.directSteerKmh[1] / 3.6, sp);   // parking blend
  p.yawRate = w * (sgn * aAch) / Math.max(sp, 0.5) + (1 - w) * p.steer * v / B.minTurnRadius;
  p.aLat = w * sgn * aAch;

  // over the limit: the bike runs wide (yaw already limited above, plus an outward slide) and the rear steps out
  p.slipLat += (sgn * excess * B.slipGain - p.slipLat) * damp(B.slipRate, dt);
  const over = Math.min(1, excess / 4);
  const syT = sgn * Math.min(B.slideYawMax * DEG, excess * B.slideYawGain * DEG) +
    over * B.slideWobble * DEG * valueNoise2(p.rideT * 5.3, 0.7, 4441);
  const ws = 11;
  p.slideYawV += (ws * ws * (syT - p.slideYaw) - 2 * 0.32 * ws * p.slideYawV) * dt;   // lightly damped: it wobbles
  p.slideYaw += p.slideYawV * dt;
  p.squeal = smoothstep(B.squealFrom, 1.04, p.gripUse) * (1 - surf.offW) * smoothstep(3, 9, sp);
}

// ---- suspension: heave (m, + = up) and pitch (rad, + = nose up) of the body over the wheels ----
function makeSusp() { return { h: 0, hv: 0, p: 0, pv: 0, cf: 0, cr: 0, uf: 0, ur: 0, thump: 0, cool: 0, aVert: 0 }; }
function resetSusp(su) {
  su.h = 0; su.hv = 0; su.p = 0; su.pv = 0; su.cf = 0; su.cr = 0; su.uf = 0; su.ur = 0; su.thump = 0; su.cool = 0; su.aVert = 0;
}
// aLong: longitudinal acceleration (m/s², + = speeding up). aVert: vertical path acceleration (+ = dip / compress,
// - = crest / extend). lean: rad. uf / ur: road bump height under the front / rear wheel (m).
// After the step: su.cf / su.cr = front / rear compression beyond static (m); su.thump = compression speed (m/s) on
// a big hit (0 otherwise), for the 'thump' sound.
function stepSusp(su, aLong, aVert, lean, uf, ur, dt) {
  const S = TUNING.bike.susp, g = TUNING.bike.gravity;
  if (dt <= 0) return;
  const wb = S.frontZ - S.rearZ;
  su.aVert += (clamp(aVert, -S.maxVertAccel, S.maxVertAccel) - su.aVert) * damp(12, dt);
  const load = su.aVert + g * (1 / Math.cos(clamp(lean, -1.2, 1.2)) - 1);   // extra load: dips + cornering
  const hT = (uf + ur) * 0.5 - S.sag * load;
  const pT = (uf - ur) / wb + (aLong >= 0 ? aLong * S.squat : aLong * S.dive);
  const wh = S.heaveHz * 2 * Math.PI, wp = S.pitchHz * 2 * Math.PI;
  su.hv += (wh * wh * (hT - su.h) - 2 * S.heaveDamping * wh * su.hv) * dt;
  su.h += su.hv * dt;
  su.pv += (wp * wp * (pT - su.p) - 2 * S.pitchDamping * wp * su.pv) * dt;
  su.p += su.pv * dt;
  if (Math.abs(su.h) > S.maxHeave) { su.h = Math.sign(su.h) * S.maxHeave; su.hv *= -0.2; }
  if (Math.abs(su.p) > S.maxPitch) { su.p = Math.sign(su.p) * S.maxPitch; su.pv *= -0.2; }
  const cf = uf - (su.h + su.p * S.frontZ), cr = ur - (su.h + su.p * S.rearZ);
  const rate = Math.max(cf - su.cf, cr - su.cr) / dt;
  su.cf = cf; su.cr = cr; su.uf = uf; su.ur = ur;
  su.cool = Math.max(0, su.cool - dt);
  su.thump = 0;
  if (rate > S.thumpVel && su.cool <= 0) { su.thump = rate; su.cool = S.thumpCool; }
}
// A sharp hit (kerb, bridge joint): pushes the body (m/s down) and pitches it (front hit: nose up first).
function kickSusp(su, down, front) {
  su.hv -= down;
  su.pv += down * front * 1.6;
}

// Road surface height under a wheel (m), from procedural noise along the road distance s (so the bump frequency
// follows the speed). sf: { offW 0..1 (gravel / off-road), rumble 0..1 (on the rumble bars), patch (on a patched
// repair, 0/1) }. Asphalt: small, fairly high frequency; long gentle swells; patches sit a few mm proud;
// rumble bars every 1.4 m; off-road large and lumpy.
function roadBump(s, lat, sf) {
  const S = TUNING.bike.susp;
  let u = S.asphalt * (valueNoise2(s / 2.9, lat * 0.35, 7311) * 0.6 + valueNoise2(s / 8.3, lat * 0.15, 7313) * 0.4) +
    S.swell * valueNoise2(s / 37, 0.5, 7317);
  if (sf.patch) u += S.patch;
  if (sf.rumble > 0) u += S.rumble * sf.rumble * (0.5 + 0.5 * Math.sin(s * 4.488));   // 2π / 1.4 m
  if (sf.offW > 0) u += sf.offW * S.offroad * (valueNoise2(s / 3.3, lat / 2.7, 7321) * 0.65 + valueNoise2(s / 1.1, lat, 7323) * 0.35);
  return u;
}

export { aeroCoef, initRide, kickSusp, makeSusp, resetRide, resetSusp, roadBump, stepRide, stepSusp };
