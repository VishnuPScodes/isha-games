import { TUNING } from './config.js';

// ===== SECTION: DRIVETRAIN (M6) =====
// The six-speed gear model shared by the physics (engine braking, shift cuts in bike.js / handling.js) and the
// sound (audio.js: engine pitch, HUD tachometer). Moved verbatim from audio.js so both read the same gear and rpm.
// Pure: no DOM, no three.js objects.
const GEAR = [0, 112, 80, 60, 47, 38, 31];    // rpm per km/h in gears 1..6 (six-cylinder tourer)
const IDLE_RPM = 880;
const MAX_RPM = 7400;

function makeDrive() { return { gear: 1, rpm: IDLE_RPM, load: 0, cool: 0, shift: 0 }; }
function resetDrive(st) { st.gear = 1; st.rpm = IDLE_RPM; st.load = 0; st.cool = 0; st.shift = 0; }

// Gear ratios were tuned for a 160 km/h bike; above ~190 km/h top speed they are stretched so 6th gear tops out
// at ~6,000 rpm instead of hitting the limiter.
function gearScale() { return Math.min(1, 190 / Math.max(1, TUNING.bike.topSpeedKmh)); }

// How much more the engine multiplies torque at the wheel in gear g than in top gear (1 in 6th, ~3.6 in 1st).
function gearLeverage(g) { return GEAR[g] / GEAR[6]; }

// 0..1 engine speed above idle.
function rpmNorm(rpm) { const t = (rpm - IDLE_RPM) / (MAX_RPM - IDLE_RPM); return t < 0 ? 0 : t > 1 ? 1 : t; }

// Advance the gearbox: automatic shifts with load-dependent shift points and hysteresis, a brief load cut on
// shifts (st.shift > 0), clutch slip when pulling away. loadIn 0..1 (throttle). Returns rpm.
function driveTrain(st, kmh, loadIn, dt) {
  if (dt <= 0) return st.rpm;
  st.cool = Math.max(0, st.cool - dt);
  st.shift = Math.max(0, st.shift - dt);
  st.load += ((st.shift > 0 ? loadIn * 0.2 : loadIn) - st.load) * (1 - Math.exp(-8 * dt));
  let g = st.gear;
  kmh *= gearScale();                          // M5: ratios stretched so top gear suits TUNING's top speed
  if (kmh < 4) g = 1;
  else if (st.cool <= 0) {
    const up = 3300 + 2200 * st.load, down = 1650 + 650 * st.load;
    if (g < 6 && kmh * GEAR[g] > up) { g++; st.cool = 0.5; st.shift = 0.17; }
    else if (g > 1 && kmh * GEAR[g] < down) { g--; st.cool = 0.5; st.shift = 0.12; }
  }
  st.gear = g;
  const slip = IDLE_RPM + st.load * 1900 * Math.max(0, 1 - kmh / 22);    // clutch slip when pulling away
  const target = Math.min(MAX_RPM, Math.max(kmh * GEAR[g], slip, IDLE_RPM));
  const k = st.shift > 0 ? 16 : target > st.rpm ? 5 : 7;
  st.rpm += (target - st.rpm) * (1 - Math.exp(-k * dt));
  return st.rpm;
}

export { GEAR, IDLE_RPM, MAX_RPM, driveTrain, gearLeverage, gearScale, makeDrive, resetDrive, rpmNorm };
