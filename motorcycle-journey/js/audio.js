import { TUNING } from './config.js';
import { game, world } from './state.js';
import { player } from './bike.js';
import { lead } from './rider.js';
import { landscapeAt } from './terrain.js';
import { IDLE_RPM, driveTrain, resetDrive } from './drivetrain.js';

// ===== SECTION: AUDIO =====
// Everything is synthesised with Web Audio; there are no sound files. The graph is built once, on the
// first user gesture (audio.init), and every node is reused: per-frame work only moves AudioParams.
// One-shot sounds (birds, bells, cues) create short-lived nodes per event, never per frame.
//
//   uiBus ──────────────────────────────────────────────┐
//   envBus (engine, Sadhguru's bike, wind, tyres, ambience) ─┐   │
//   sfxBus (cues: one-shots and loops) ──────────────────┤   │
//   reverb (generated impulse) ──────────────────────────┴ gameBus (pause) ─┴ master (volume, hidden) → compressor → out
//
// Public API (called by the game): init, setLeg, update, onCrash, pause, resume, stopAll,
// cue(name, on), setVolume(v), getVolume(). audio.rpm / audio.gear feed the HUD tachometer.
// M6: the player's gearbox lives on player.drive (drivetrain.js, stepped by the physics so engine braking and the
// engine note agree); tyre roar follows the surface (asphalt, patches, rumble bars, gravel), a squeal layer follows
// the grip use, 'thump' plays on big suspension hits, and closing the throttle at high rpm crackles (overrun).
// Journey facts: one-shot 'factChime' when a roadside soil marker is collected (factmarkers.js).
// Solid world: one-shots 'impact' (crunch; arg 0..1 strength), 'engineCut' (the engine sputters out after a spill),
// 'startle' (hooves scattering; arg 0..1); loop 'scrape' (metal / plastic grinding on the ground or along a wall)
// whose level follows audio.scrape (0..1), set every step by bike.js / crash.js.

const KIT_LIST = ['temperate', 'alpine', 'desert', 'forest'];
const CUE_DEDUPE = 0.35;                       // the same one-shot within this many seconds plays once

const audio = { ctx: null, rpm: 880, gear: 1, scrape: 0 };      // rpm starts at idle (drivetrain.js IDLE_RPM)
// Methods are attached with Object.assign so nothing in them is evaluated, or looks evaluated, at load.
Object.assign(audio, {
  init() { initAudio(); },
  setLeg(leg) { setLegAudio(leg); },
  update(dt) { updateAudio(dt); },
  onCrash() { playCue('impact', 1); playCue('engineCut'); },
  pause() { A.paused = true; if (A.n) to(A.n.gameBus.gain, 0, 0.06); },
  resume() { A.paused = false; if (A.n) to(A.n.gameBus.gain, 1, 0.12); },
  stopAll() { stopAllAudio(); },
  cue(name, on) { cueAudio(name, on); },
  setVolume(v) { setVolume(v); },
  getVolume() { return A.volume; },
});

const A = {
  n: null,                 // nodes (built on first init)
  volume: 0.8, paused: false, t: 0,
  leg: null, night: false, dawn: false,
  prevState: '', stateT: 0, lastTick: -1, startAt: 0, stopped: true,
  leadDrive: { gear: 1, rpm: 880, load: 0, cool: 0, shift: 0, lastV: 0 },   // Sadhguru's gearbox (drivetrain.js shape)
  overrun: 0, offT: 0, popNext: 0, blip: 0,      // M6 overrun crackle: level, time since the throttle closed, next pop time
  engOn: 0, leadOn: 0,
  land: { a: null, b: null, t: 0, nameA: '', nameB: '', kitW: null },
  bedW: { temperate: 0, alpine: 0, desert: 0, forest: 0 },
  timers: { bird: 1, bell: 2, cricket: 1, koel: 6 },
  loops: new Map(), lastCue: Object.create(null),
};

// ---------- small helpers ----------
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];
function smooth01(a, b, x) { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); }
function to(param, v, tc = 0.05) { param.setTargetAtTime(v, audio.ctx.currentTime, tc); }
function gainNode(v, dest) { const g = audio.ctx.createGain(); g.gain.value = v; if (dest) g.connect(dest); return g; }
function filt(type, f, Q, dest) {
  const b = audio.ctx.createBiquadFilter();
  b.type = type; b.frequency.value = f; if (Q !== undefined) b.Q.value = Q;
  if (dest) b.connect(dest);
  return b;
}
function pan(p, dest) { const s = audio.ctx.createStereoPanner(); s.pan.value = p; if (dest) s.connect(dest); return s; }
function osc(type, f, dest) {
  const o = audio.ctx.createOscillator();
  if (typeof type === 'string') o.type = type; else o.setPeriodicWave(type);
  o.frequency.value = f;
  if (dest) o.connect(dest);
  return o;
}
function loopNoise(buf, dest) {
  const s = audio.ctx.createBufferSource();
  s.buffer = buf; s.loop = true;
  s.connect(dest);
  s.start(0, Math.random() * (buf.duration - 0.1));
  return s;
}
// Disconnect a one-shot's output node after it has finished.
function retire(node, seconds) { setTimeout(() => { try { node.disconnect(); } catch (e) { /* already gone */ } }, seconds * 1000 + 200); }

function makeNoise(ctx, seconds, kind) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    if (kind === 'pink') {                       // Paul Kellet's pink filter
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    } else if (kind === 'brown') {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    } else d[i] = w;
  }
  // short crossfade at the loop point so looping never clicks
  const fade = Math.min(2048, len >> 4);
  for (let i = 0; i < fade; i++) { const k = i / fade; d[len - fade + i] = d[len - fade + i] * (1 - k) + d[i] * k; }
  return buf;
}

function makeImpulse(ctx, seconds, decay) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      lp += (Math.random() * 2 - 1 - lp) * (0.55 - 0.4 * t);    // darker as it decays
      d[i] = lp * Math.pow(1 - t, decay) * (i < 90 ? i / 90 : 1);
    }
  }
  return buf;
}

// Engine waveform built on the half order (rpm / 120 × 3 / 2): a six fires 3 times per crank turn, the
// even partials carry the firing order and its harmonics, the odd ones add the uneven exhaust pulses.
function makeEngineWave(ctx) {
  const N = 48;
  const re = new Float32Array(N), im = new Float32Array(N);
  const amp = [0, 0.32, 1, 0.26, 0.55, 0.16, 0.42, 0.1, 0.27, 0.08, 0.2, 0.05, 0.15];
  for (let n = 1; n < N; n++) {
    const a = n < amp.length ? amp[n] : (n % 2 === 0 ? 1.1 : 0.4) / n;
    const ph = n * 2.17;                         // spread phases for a smooth crest factor
    re[n] = a * Math.cos(ph); im[n] = a * Math.sin(ph);
  }
  return ctx.createPeriodicWave(re, im);
}

function makeSoftClip() {
  const n = 1024, curve = new Float32Array(n), k = 1.6, norm = Math.tanh(k);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(k * x) / norm; }
  return curve;
}

// ---------- build ----------
function initAudio() {
  if (audio.ctx) {
    if (audio.ctx.state === 'suspended' && !document.hidden) audio.ctx.resume().catch(() => {});
    return;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  let ctx;
  try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { return; }
  audio.ctx = ctx;
  buildGraph(ctx);
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (!audio.ctx) return;
    if (document.hidden) { to(A.n.master.gain, 0, 0.02); setTimeout(() => { if (document.hidden) audio.ctx.suspend().catch(() => {}); }, 120); }
    else { audio.ctx.resume().catch(() => {}); to(A.n.master.gain, masterLevel(), 0.1); }
  });
  if (A.leg) setLegAudio(A.leg);
}

function masterLevel() { return A.volume * A.volume * 0.9; }

function buildGraph(ctx) {
  const n = {};
  A.n = n;
  n.white = makeNoise(ctx, 3.1, 'white');
  n.white2 = makeNoise(ctx, 2.7, 'white');
  n.pink = makeNoise(ctx, 4.3, 'pink');
  n.pink2 = makeNoise(ctx, 3.7, 'pink');
  n.brown = makeNoise(ctx, 4.1, 'brown');
  n.wave = makeEngineWave(ctx);

  n.comp = ctx.createDynamicsCompressor();
  n.comp.threshold.value = -12; n.comp.knee.value = 10; n.comp.ratio.value = 5;
  n.comp.attack.value = 0.004; n.comp.release.value = 0.22;
  n.comp.connect(ctx.destination);
  n.master = gainNode(document.hidden ? 0 : masterLevel(), n.comp);
  n.uiBus = gainNode(0.9, n.master);
  n.gameBus = gainNode(A.paused ? 0 : 1, n.master);
  n.envBus = gainNode(0, n.gameBus);
  n.sfxBus = gainNode(1, n.gameBus);
  n.verb = ctx.createConvolver();
  n.verb.buffer = makeImpulse(ctx, 2.6, 2.4);
  n.verbIn = gainNode(1, n.verb);
  n.verbOut = gainNode(0.55, n.gameBus);
  n.verb.connect(n.verbOut);

  buildEngine(ctx, n);
  buildLeadEngine(ctx, n);
  buildWindAndTyres(ctx, n);
  buildAmbience(ctx, n);
}

function buildEngine(ctx, n) {
  const E = {};
  n.eng = E;
  E.out = gainNode(0, n.envBus);
  E.burble = gainNode(1, E.out);
  E.body = filt('peaking', 115, 1.1, E.burble); E.body.gain.value = 4;
  E.lp2 = filt('lowpass', 5200, 0.5, E.body);
  E.lp = filt('lowpass', 400, 0.9, E.lp2);
  E.shaper = ctx.createWaveShaper(); E.shaper.curve = makeSoftClip(); E.shaper.oversample = '2x';
  E.shaper.connect(E.lp);
  E.mix = gainNode(0.42, E.shaper);
  E.oA = osc(n.wave, 22, pan(-0.2, E.mix)); E.oA.detune.value = -6;
  E.oB = osc(n.wave, 22, pan(0.2, E.mix)); E.oB.detune.value = 5;
  E.raspG = gainNode(0.05, E.mix);
  E.rasp = osc('sawtooth', 44, E.raspG); E.rasp.detune.value = 3;
  E.subG = gainNode(0.22, E.lp2);                // clean low end, bypasses the shaper
  E.sub = osc('sine', 22, E.subG);
  E.mechG = gainNode(0, E.burble);
  E.mechBp = filt('bandpass', 1400, 0.9, E.mechG);
  E.mechSrc = loopNoise(n.white, E.mechBp);
  // idle burble: two slow LFOs wobble the level a little when the bike is standing
  E.lfoDepth = gainNode(0, E.burble.gain);
  E.lfo1 = osc('sine', 4.3, E.lfoDepth);
  E.lfo2 = osc('sine', 6.9, E.lfoDepth);
  for (const o of [E.oA, E.oB, E.rasp, E.sub, E.lfo1, E.lfo2]) o.start();
}

function buildLeadEngine(ctx, n) {
  const L = {};
  n.lead = L;
  L.pan = pan(0, n.envBus);
  L.out = gainNode(0, L.pan);
  L.lp = filt('lowpass', 500, 0.8, L.out);
  L.mix = gainNode(0.4, L.lp);
  L.o = osc(n.wave, 22, L.mix); L.o.detune.value = 9;
  L.raspG = gainNode(0.06, L.mix);
  L.rasp = osc('sawtooth', 44, L.raspG);
  L.o.start(); L.rasp.start();
}

function buildWindAndTyres(ctx, n) {
  const W = {};
  n.wind = W;
  const side = (buf, p) => {
    const g = gainNode(0, pan(p, n.envBus));
    const bp = filt('bandpass', 500, 0.6, g);
    const hp = filt('highpass', 140, 0.7, bp);
    loopNoise(buf, hp);
    return { g, bp };
  };
  W.L = side(n.pink, -0.55);
  W.R = side(n.pink2, 0.55);
  W.buffetG = gainNode(0, n.envBus);
  W.buffetLp = filt('lowpass', 150, 0.8, W.buffetG);
  loopNoise(n.brown, W.buffetLp);

  const T = {};
  n.tyre = T;
  T.rollG = gainNode(0, n.envBus);
  T.rollLp = filt('lowpass', 200, 0.7, T.rollG);
  loopNoise(n.brown, T.rollLp);
  T.gravelG = gainNode(0, n.envBus);
  T.gravelBp = filt('bandpass', 2300, 0.7, T.gravelG);
  loopNoise(n.white2, T.gravelBp);
  T.scrubG = gainNode(0, n.envBus);
  T.scrubBp = filt('bandpass', 1300, 1.6, T.scrubG);
  loopNoise(n.white, T.scrubBp);
  // M6: coarse-surface roar (patches, shoulder, kerbs), rumble-bar drone, tyre squeal
  T.roughG = gainNode(0, n.envBus);
  T.roughBp = filt('bandpass', 420, 0.8, T.roughG);
  loopNoise(n.pink2, T.roughBp);
  T.rumbleG = gainNode(0, n.envBus);
  T.rumbleLp = filt('lowpass', 260, 0.9, T.rumbleG);
  T.rumbleO = osc('square', 40, T.rumbleLp);
  T.squealG = gainNode(0, n.envBus);
  T.squealBp = filt('bandpass', 1150, 5, T.squealG);
  T.squealO = osc('sawtooth', 1080, T.squealBp);
  T.squealO2 = osc('triangle', 1630, T.squealBp);
  T.squealLfo = osc('sine', 7.3, gainNode(28, T.squealO.frequency));
  T.squealNG = gainNode(0.5, T.squealG);
  loopNoise(n.white2, filt('bandpass', 2300, 2.5, T.squealNG));
  for (const o of [T.rumbleO, T.squealO, T.squealO2, T.squealLfo]) o.start();
}

function buildAmbience(ctx, n) {
  const B = {};
  n.amb = B;
  B.bus = gainNode(0.9, n.envBus);
  B.send = gainNode(0.22, n.verbIn);
  B.bus.connect(B.send);
  B.bed = {};
  for (const k of KIT_LIST) B.bed[k] = gainNode(0, B.bus);
  // temperate / city: low traffic hum, faint distant road wash
  B.humG = gainNode(0.05, B.bed.temperate);
  loopNoise(n.brown, filt('lowpass', 170, 0.7, B.humG));
  B.washG = gainNode(0.012, B.bed.temperate);
  loopNoise(n.pink, filt('bandpass', 520, 0.5, B.washG));
  // alpine: gentle wind
  B.alpG = gainNode(0.03, B.bed.alpine);
  B.alpBp = filt('bandpass', 620, 0.6, B.alpG);
  loopNoise(n.pink2, B.alpBp);
  // desert: low wind gusts
  B.desG = gainNode(0.03, B.bed.desert);
  B.desLp = filt('lowpass', 380, 0.6, B.desG);
  loopNoise(n.pink, B.desLp);
  // forest: insects (bright, gently pulsing), and a distant stream
  B.insG = gainNode(0.0, B.bed.forest);
  B.insAm = gainNode(0.6, B.insG);
  loopNoise(n.white2, filt('bandpass', 6200, 4, B.insAm));
  B.insLfoD = gainNode(0.4, B.insAm.gain);
  B.insLfo = osc('sine', 23, B.insLfoD); B.insLfo.start();
  B.streamG = gainNode(0.028, pan(0.35, B.bed.forest));
  const sLp = filt('lowpass', 2200, 0.5, B.streamG);
  loopNoise(n.pink2, filt('bandpass', 1000, 0.45, sLp));
  B.streamLfoD = gainNode(0.008, B.streamG.gain);
  B.streamLfo = osc('sine', 0.17, B.streamLfoD); B.streamLfo.start();
}

// ---------- leg / state ----------
function setLegAudio(leg) {
  A.leg = leg;
  A.night = leg.timeOfDay === 'night';
  A.dawn = leg.timeOfDay === 'dawn';
  if (player.drive) resetDrive(player.drive);
  resetDrive(A.leadDrive); A.leadDrive.lastV = 0;
  A.overrun = 0; A.offT = 0;
  A.engOn = 1; A.leadOn = 1; A.startAt = 0;
  A.lastTick = -1; A.prevState = ''; A.stateT = 0;
  A.timers.bird = rnd(0.5, 2); A.timers.bell = rnd(1, 4); A.timers.cricket = rnd(0.3, 1); A.timers.koel = rnd(4, 10);
  A.stopped = false;
  A.paused = false;
  stopLoop('campfire');
  if (!A.n) return;
  to(A.n.gameBus.gain, 1, 0.05);
  // ambience weights start where the leg starts, instead of fading in from the previous leg
  if (world.road) {
    const w = landscapeAt(player.s, A.land).kitW;
    for (const k of KIT_LIST) { A.bedW[k] = w[k]; A.n.amb.bed[k].gain.cancelScheduledValues(0); A.n.amb.bed[k].gain.value = bedLevel(k, w[k]); }
  }
  const B = A.n.amb;
  B.insG.gain.value = A.night ? 0.004 : 0.01;
}

function bedLevel(k, w) {
  // night: the desert and the forest keep their beds; birds give way to crickets (events)
  if (k === 'temperate') return w * (A.night ? 0.6 : 1);
  return w;
}

function stopAllAudio() {
  A.stopped = true;
  A.paused = false;
  for (const name of [...A.loops.keys()]) stopLoop(name);
  if (!A.n) return;
  to(A.n.envBus.gain, 0, 0.15);
  to(A.n.gameBus.gain, 1, 0.05);
}

function setVolume(v) {
  A.volume = clamp01(Number.isFinite(v) ? v : 0.8);
  if (A.n && !document.hidden) to(A.n.master.gain, masterLevel(), 0.05);
}

// (the gearbox, driveTrain(), moved to drivetrain.js in M6: shared with the physics)

// ---------- per frame ----------
function updateAudio(dt) {
  A.t += dt;
  const kmh = Math.abs(player.v) * 3.6;
  const state = game.state;
  if (state !== A.prevState) { onStateChange(A.prevState, state); A.prevState = state; A.stateT = 0; }
  A.stateT += dt;

  const st = player.drive;                        // stepped by the physics (bike.js / handling.js)
  if (A.blip && st) { st.rpm = A.blip; A.blip = 0; }
  if (st) { audio.rpm = st.rpm; audio.gear = st.gear; }

  if (!A.n || A.paused || A.stopped || dt <= 0) return;
  const n = A.n, t = A.t;

  // countdown ticks in the final 10 s
  if (state === 'waiting') {
    const secs = Math.ceil(game.countdown);
    if (secs !== A.lastTick) { if (secs <= 10 && secs > 0 && A.lastTick > 0) playCue('countdownTick', secs <= 3); A.lastTick = secs; }
  } else A.lastTick = -1;

  // world level follows the screen fades, silent behind the sea card
  const fade = game.fade.v;
  const envT = state === 'seacard' ? 0 : 1 - 0.85 * fade;
  to(n.envBus.gain, envT, 0.12);

  if (st) updatePlayerEngine(n, kmh, dt, state);
  updateLeadEngine(n, dt);
  updateWindTyres(n, kmh, t);
  updateAmbience(n, dt, t);
  for (const lp of A.loops.values()) if (lp.tick) lp.tick();
}

function onStateChange(prev, state) {
  // (the sea card's waves and horn are cued by seacard.js)
  if (prev === 'waiting' && state === 'stop') playCue('arrive');
  else if (state === 'missed') playCue('fail');
  else if (prev === 'stop' && state === 'transition') playCue('engineStart');
}

function updatePlayerEngine(n, kmh, dt, state) {
  const E = n.eng, st = player.drive;
  let want = (state === 'riding' || state === 'waiting' || state === 'missed' || state === 'seacard') && !player.crashed;
  if (state === 'stop' && A.stateT < 2.6) want = true;                  // idle a moment, then switch off
  if (state === 'transition' && A.startAt > 0) want = true;              // restarted for the ride on
  if (A.startAt > 0 && audio.ctx.currentTime < A.startAt) want = false;  // still cranking
  A.engOn += ((want ? 1 : 0) - A.engOn) * (1 - Math.exp(-(want ? 6 : 1.6) * dt));
  const on = A.engOn;
  const idle = clamp01(1 - kmh / 12) * (1 - st.load);
  const jitter = idle * (22 * Math.sin(A.t * 2.3) + 14 * Math.sin(A.t * 5.1 + 1.3));
  const rpm = (st.rpm + jitter) * (0.3 + 0.7 * on);                       // winds down when switched off
  const rn = clamp01((rpm - IDLE_RPM) / 5500), load = st.load;
  const base = rpm / 40;                                                 // half order (firing = rpm/60 × 3)
  to(E.oA.frequency, base, 0.02); to(E.oB.frequency, base, 0.02);
  to(E.sub.frequency, base, 0.02); to(E.rasp.frequency, base * 2, 0.02);
  to(E.lp.frequency, 230 + rpm * 0.16 + load * (420 + rpm * 0.22), 0.04);
  to(E.raspG.gain, 0.04 + 0.2 * load * rn, 0.06);
  to(E.out.gain, on * (0.1 + 0.07 * rn + 0.08 * load), 0.05);
  to(E.mechG.gain, on * (0.004 + 0.016 * rn), 0.08);
  to(E.mechBp.frequency, 900 + rpm * 0.35, 0.08);
  // M6 overrun: throttle closed at high rpm -> a burble (the idle LFOs) and random crackles / pops that fade
  // over a few seconds after the throttle shuts
  const thr = player.thr || 0;
  A.offT = thr < 0.15 ? A.offT + dt : 0;
  const live = (state === 'riding' || state === 'waiting' || state === 'missed') && !player.crashed && st.shift <= 0;
  const ov = live ? on * (1 - thr) * smooth01(2500, 5200, st.rpm) * (0.25 + 0.75 * Math.exp(-A.offT / 2.2)) : 0;
  A.overrun += (ov - A.overrun) * (1 - Math.exp(-(ov > A.overrun ? 10 : 3) * dt));
  to(E.lfoDepth.gain, on * 0.22 * idle + 0.12 * A.overrun, 0.08);
  if (A.overrun > 0.06) {
    const now = audio.ctx.currentTime;
    if (A.popNext < now) A.popNext = now + 0.01;
    while (A.popNext < now + 0.1) {
      overrunPop(A.popNext, A.overrun);
      A.popNext += -Math.log(1 - Math.random()) / (3 + 15 * A.overrun);   // Poisson, up to ~18 pops a second
    }
  }
}

// One overrun pop: a short band-passed crack plus a low exhaust thud.
function overrunPop(t, level) {
  const v = voice(1, 0.06);
  const big = Math.random() < 0.18;
  const pk = (big ? 0.11 : 0.05) * (0.5 + 0.5 * level) * rnd(0.6, 1);
  noiseHit(v, A.n.white, t, 0.001, pk, big ? rnd(0.025, 0.05) : rnd(0.006, 0.018), 'bandpass', big ? rnd(500, 900) : rnd(900, 2200), rnd(0.8, 2));
  const o = envTone(v, 'sine', big ? 78 : 110, t, 0.002, pk * 0.8, big ? 0.07 : 0.035);
  o.frequency.exponentialRampToValueAtTime(45, t + 0.06);
  retire(v, 0.3);
}

function updateLeadEngine(n, dt) {
  const L = n.lead, st = A.leadDrive;
  const v = Math.max(0, lead.v);
  const acc = (v - st.lastV) / dt;
  st.lastV = v;
  const loadIn = clamp01(0.3 + acc / 2.6);
  driveTrain(st, v * 3.6, loadIn, dt);
  const want = lead.phase !== 'parked';
  A.leadOn += ((want ? 1 : 0) - A.leadOn) * (1 - Math.exp(-(want ? 4 : 0.9) * dt));
  const dx = lead.x - player.x, dz = lead.z - player.z;
  const d = Math.hypot(dx, dz);
  const h = player.heading;
  const right = (dx * -Math.cos(h) + dz * Math.sin(h)) / Math.max(d, 1);
  const fwd = (dx * Math.sin(h) + dz * Math.cos(h)) / Math.max(d, 1);
  const att = 9 / (9 + d);
  const rpm = st.rpm * (0.35 + 0.65 * A.leadOn);
  const base = rpm / 40;
  to(L.o.frequency, base, 0.03); to(L.rasp.frequency, base * 2, 0.03);
  to(L.lp.frequency, (250 + 1500 * att + rpm * 0.12 * att) * (fwd < 0 ? 0.75 : 1), 0.08);
  to(L.out.gain, A.leadOn * 0.16 * att * (0.75 + 0.35 * st.load), 0.08);
  to(L.pan.pan, Math.max(-0.85, Math.min(0.85, right * 0.85)), 0.08);
}

function updateWindTyres(n, kmh, t) {
  const W = n.wind, T = n.tyre;
  const s = Math.min(kmh / TUNING.bike.topSpeedKmh, 1.1);
  const gl = 0.5 + 0.5 * Math.sin(t * 0.71 + 2 * Math.sin(t * 0.23));
  const gr = 0.5 + 0.5 * Math.sin(t * 0.63 + 1.7 + 2 * Math.sin(t * 0.19));
  const fc = 380 + 2300 * s;
  to(W.L.bp.frequency, fc + gl * 220, 0.1); to(W.R.bp.frequency, fc * 1.07 + gr * 220, 0.1);
  to(W.L.g.gain, 0.3 * s * s * (0.8 + 0.35 * gl), 0.1);
  to(W.R.g.gain, 0.3 * s * s * (0.8 + 0.35 * gr), 0.1);
  to(W.buffetG.gain, 0.24 * Math.pow(s, 2.6) * (0.7 + 0.5 * gl * gr), 0.08);

  const crashed = player.crashed;
  const off = player.offroad || 0, rough = crashed ? 0 : player.rough || 0, rumble = crashed ? 0 : player.rumble || 0;
  const roll = crashed ? 0 : Math.min(kmh / 100, 1.3);
  // tyre roar: rises with speed; coarser surfaces are louder and brighter
  to(T.rollG.gain, 0.065 * roll * (1 + 1.4 * off + 0.5 * rough), 0.08);
  to(T.rollLp.frequency, 110 + kmh * 4 + off * 500 + rough * 260, 0.08);
  to(T.roughG.gain, 0.05 * rough * Math.min(kmh / 60, 1.2), 0.06);
  to(T.roughBp.frequency, 300 + kmh * 2.2, 0.1);
  to(T.gravelG.gain, crashed ? 0 : 0.05 * off * Math.min(kmh / 50, 1), 0.08);
  // rumble bars every 1.4 m: a drone at speed / 1.4 Hz
  to(T.rumbleO.frequency, Math.max(8, kmh / 3.6 / 1.4), 0.03);
  to(T.rumbleG.gain, 0.07 * rumble * smooth01(8, 40, kmh), 0.03);
  // squeal near / over the grip limit
  const sq = crashed ? 0 : player.squeal || 0;
  to(T.squealG.gain, 0.045 * sq * sq, 0.05);
  to(T.squealBp.frequency, 1000 + 300 * sq + kmh * 0.6, 0.08);
  const br = player.controlsLocked ? 0 : (player.brk || 0) * 0.45 + (player.hard || 0) * 0.85;   // M6: ramped brakes
  to(T.scrubG.gain, crashed ? 0 : 0.045 * br * smooth01(3, 22, kmh), 0.06);
}

function updateAmbience(n, dt, t) {
  if (!world.road) return;
  const B = n.amb;
  const w = landscapeAt(player.s, A.land).kitW;
  for (const k of KIT_LIST) {
    A.bedW[k] = w[k];
    to(B.bed[k].gain, bedLevel(k, w[k]), 0.4);
  }
  // gusts for the alpine and desert beds
  const g1 = 0.5 + 0.5 * Math.sin(t * 0.37 + Math.sin(t * 0.11) * 3);
  to(B.alpG.gain, 0.02 + 0.025 * g1, 0.3);
  to(B.alpBp.frequency, 480 + 260 * g1, 0.3);
  to(B.desG.gain, (A.night ? 0.012 : 0.02) + 0.05 * g1 * g1, 0.3);
  to(B.desLp.frequency, 260 + 260 * g1, 0.3);

  // events
  const T = A.timers;
  const wT = w.temperate, wA = w.alpine, wD = w.desert, wF = w.forest;
  if (!A.night) {
    const birdRate = wT * 0.45 + wF * 1.6 + wA * 0.18 + wD * 0.05 + (A.dawn ? 0.3 : 0);
    if ((T.bird -= dt) <= 0) {
      if (birdRate > 0.04) birdCall(weightedKit(w, { temperate: 0.45, forest: 1.6, alpine: 0.18, desert: 0.05 }));
      T.bird = rnd(0.6, 1.6) / Math.max(birdRate, 0.15);
    }
    if ((T.koel -= dt) <= 0) {
      if (wF > 0.3) koel();
      T.koel = rnd(9, 18);
    }
  }
  if ((T.bell -= dt) <= 0) {
    if (wA > 0.25) cowbells();
    T.bell = rnd(3.5, 9);
  }
  if (A.night) {
    if ((T.cricket -= dt) <= 0) {
      crickets(weightedKit(w, { temperate: 0.6, alpine: 0.4, desert: 1, forest: 1 }));
      T.cricket = rnd(0.25, 0.9);
    }
  }
}

function weightedKit(w, mul) {
  let sum = 0;
  for (const k of KIT_LIST) sum += w[k] * (mul[k] ?? 1);
  let r = Math.random() * sum;
  for (const k of KIT_LIST) { r -= w[k] * (mul[k] ?? 1); if (r <= 0) return k; }
  return 'temperate';
}

// ---------- ambience events ----------
function eventOut(kit, p, level) {
  const g = gainNode(level, pan(p, A.n.amb.bed[kit]));
  return g;
}

function birdCall(kit) {
  const ctx = audio.ctx, t0 = ctx.currentTime + 0.02;
  const dist = rnd(0.35, 1);
  const out = eventOut(kit, rnd(-0.85, 0.85), 0.05 * dist * (kit === 'forest' ? 0.8 : 1));
  const lp = filt('lowpass', 3500 + 5000 * dist, 0.7, out);
  const o = osc('sine', 3000, null);
  const env = gainNode(0, lp);
  o.connect(env);
  const kind = kit === 'forest' ? pick(['trill', 'whistle', 'chirps', 'bulbul']) : pick(['chirps', 'chirps', 'whistle', 'trill']);
  let t = t0;
  const f0 = rnd(2600, 4800);
  if (kind === 'chirps') {
    const count = 2 + ((Math.random() * 5) | 0);
    for (let i = 0; i < count; i++) {
      const d = rnd(0.04, 0.09), f = f0 * rnd(0.9, 1.15);
      o.frequency.setValueAtTime(f * 1.25, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.8, t + d);
      env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(1, t + 0.008); env.gain.linearRampToValueAtTime(0, t + d);
      t += d + rnd(0.04, 0.12);
    }
  } else if (kind === 'whistle') {
    const d = rnd(0.25, 0.5), f = f0 * 0.6;
    o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * rnd(1.3, 1.7), t + d);
    env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(0.8, t + 0.05); env.gain.linearRampToValueAtTime(0, t + d);
    t += d + 0.12;
    o.frequency.setValueAtTime(f * 1.5, t); o.frequency.exponentialRampToValueAtTime(f * 1.1, t + d * 0.6);
    env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(0.7, t + 0.03); env.gain.linearRampToValueAtTime(0, t + d * 0.6);
    t += d * 0.6;
  } else if (kind === 'bulbul') {                  // a liquid, bubbling phrase
    const notes = [1, 1.26, 0.94, 1.12, 1.4];
    for (const m of notes) {
      const d = rnd(0.07, 0.12), f = f0 * 0.55 * m;
      o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 1.18, t + d);
      env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(0.9, t + 0.015); env.gain.linearRampToValueAtTime(0, t + d);
      t += d + 0.03;
    }
  } else {                                         // trill: fast frequency wobble
    const d = rnd(0.5, 1.1);
    const fm = osc('sine', rnd(28, 45), null), fmG = gainNode(rnd(250, 500), o.frequency);
    fm.connect(fmG);
    o.frequency.setValueAtTime(f0, t);
    env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(0.7, t + 0.05);
    env.gain.setValueAtTime(0.7, t + d - 0.08); env.gain.linearRampToValueAtTime(0, t + d);
    fm.start(t); fm.stop(t + d + 0.05);
    t += d;
  }
  o.start(t0); o.stop(t + 0.05);
  retire(out, t - ctx.currentTime + 0.1);
}

function koel() {                                  // Indian koel: rising "ku-oo" calls
  const ctx = audio.ctx;
  let t = ctx.currentTime + 0.02;
  const out = eventOut('forest', rnd(-0.7, 0.7), 0.035);
  const o = osc('sine', 700, null), env = gainNode(0, filt('lowpass', 2600, 0.7, out));
  o.connect(env);
  const reps = 3 + ((Math.random() * 3) | 0);
  let f = rnd(620, 720);
  for (let i = 0; i < reps; i++) {
    o.frequency.setValueAtTime(f, t); o.frequency.exponentialRampToValueAtTime(f * 1.45, t + 0.32);
    env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(1, t + 0.06);
    env.gain.setValueAtTime(1, t + 0.26); env.gain.linearRampToValueAtTime(0, t + 0.36);
    t += 0.62; f *= 1.07;
  }
  o.start(); o.stop(t);
  retire(out, t - ctx.currentTime);
}

function cowbells() {
  const ctx = audio.ctx;
  const out = eventOut('alpine', rnd(-0.8, 0.8), 0.03);
  const lp = filt('lowpass', 2600, 0.7, out);
  const f0 = pick([560, 610, 690, 740]);
  const clinks = 1 + ((Math.random() * 3) | 0);
  let t = ctx.currentTime + 0.02, end = t;
  for (let c = 0; c < clinks; c++) {
    const v = rnd(0.5, 1);
    for (const [m, a, d] of [[1, 1, 1.1], [2.68, 0.5, 0.6], [4.1, 0.3, 0.35], [5.9, 0.15, 0.25]]) {
      const o = osc('sine', f0 * m * rnd(0.995, 1.005), null), g = gainNode(0, lp);
      o.connect(g);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a * v, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.start(t); o.stop(t + d + 0.02);
      end = Math.max(end, t + d);
    }
    t += rnd(0.22, 0.6);
  }
  retire(out, end - ctx.currentTime);
}

function crickets(kit) {
  const ctx = audio.ctx;
  const t0 = ctx.currentTime + 0.02;
  const out = eventOut(kit, rnd(-0.9, 0.9), rnd(0.008, 0.02));
  const o = osc('sine', rnd(4200, 4900), null), env = gainNode(0, out);
  o.connect(env);
  const pulses = 3 + ((Math.random() * 3) | 0);
  let t = t0;
  for (let i = 0; i < pulses; i++) {
    env.gain.setValueAtTime(0, t); env.gain.linearRampToValueAtTime(1, t + 0.006);
    env.gain.setValueAtTime(1, t + 0.014); env.gain.linearRampToValueAtTime(0, t + 0.022);
    t += 0.04;
  }
  o.start(t0); o.stop(t + 0.02);
  retire(out, t - ctx.currentTime);
}

// ---------- cues ----------
// one-shot output: dry to a bus, plus an optional reverb send
function voice(level, wet = 0, bus) {
  const n = A.n;
  const g = gainNode(level, bus || n.sfxBus);
  if (wet > 0) g.connect(gainNode(wet, n.verbIn));
  return g;
}
function envTone(dest, type, f, t, a, peak, d) {
  const o = osc(type, f, null), g = gainNode(0, dest);
  o.connect(g);
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  o.start(t); o.stop(t + a + d + 0.05);
  return o;
}
function noiseHit(dest, buf, t, a, peak, d, type, f, Q) {
  const s = audio.ctx.createBufferSource();
  s.buffer = buf;
  const g = gainNode(0, dest);
  s.connect(filt(type, f, Q, g));
  g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  s.start(t, Math.random() * (buf.duration - a - d - 0.1)); s.stop(t + a + d + 0.05);
  return s;
}
function chime(dest, f, t, peak, d) {                 // soft bell: fundamental, octave, a faint twelfth
  envTone(dest, 'sine', f, t, 0.012, peak, d);
  envTone(dest, 'sine', f * 2, t, 0.008, peak * 0.28, d * 0.55);
  envTone(dest, 'sine', f * 3.01, t, 0.005, peak * 0.08, d * 0.3);
}

const CUES = {
  uiClick: { play(t) {
    const v = voice(1, 0, A.n.uiBus);
    const o = envTone(v, 'sine', 1150, t, 0.003, 0.07, 0.05);
    o.frequency.setValueAtTime(1150, t); o.frequency.exponentialRampToValueAtTime(760, t + 0.04);
    envTone(v, 'triangle', 2300, t, 0.002, 0.015, 0.025);
    return 0.2;
  } },
  shutter: { play(t) {
    const v = voice(1, 0.08);
    noiseHit(v, A.n.white, t, 0.002, 0.22, 0.025, 'highpass', 2600, 0.7);
    const o = envTone(v, 'sine', 190, t, 0.003, 0.12, 0.06);
    o.frequency.exponentialRampToValueAtTime(90, t + 0.06);
    noiseHit(v, A.n.white2, t + 0.085, 0.002, 0.16, 0.035, 'bandpass', 2100, 1.2);
    envTone(v, 'sine', 140, t + 0.085, 0.003, 0.08, 0.05);
    return 0.4;
  } },
  countdownTick: { play(t, urgent) {
    const v = voice(1, 0.05);
    const f = urgent ? 1175 : 880;
    envTone(v, 'sine', f, t, 0.003, 0.11, 0.12);
    envTone(v, 'triangle', f * 2, t, 0.002, 0.025, 0.04);
    return 0.4;
  } },
  arrive: { play(t) {
    const v = voice(0.9, 0.45);
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => chime(v, f, t + i * 0.13, 0.06, 2.6));
    const pad = gainNode(0, v);
    const o = osc('triangle', 261.63, pad);
    pad.gain.setValueAtTime(0, t); pad.gain.linearRampToValueAtTime(0.035, t + 0.4);
    pad.gain.exponentialRampToValueAtTime(0.0001, t + 3.2);
    o.start(t); o.stop(t + 3.3);
    return 3.6;
  } },
  fail: { play(t) {
    const v = voice(1, 0.35);
    const lp = filt('lowpass', 900, 0.7, v);
    envTone(lp, 'triangle', 220, t, 0.05, 0.1, 0.9);
    envTone(lp, 'triangle', 174.61, t + 0.45, 0.05, 0.1, 1.4);
    envTone(lp, 'sine', 87.31, t + 0.45, 0.1, 0.06, 1.4);
    return 2.2;
  } },
  rideOn: { play(t) {
    const v = voice(0.9, 0.4);
    chime(v, 392, t, 0.05, 1.4);
    chime(v, 587.33, t + 0.18, 0.05, 1.8);
    return 2.2;
  } },
  // Journey facts: a roadside soil marker collected. Gentle and warm: a rising G-major arpeggio of soft bells over a
  // low, lowpassed triangle pad, with plenty of reverb.
  factChime: { play(t) {
    const v = voice(0.8, 0.5);
    [587.33, 783.99, 987.77].forEach((f, i) => chime(v, f, t + i * 0.09, 0.045 - i * 0.006, 1.9));
    const pad = gainNode(0, filt('lowpass', 700, 0.6, v));
    const o1 = osc('triangle', 196, pad), o2 = osc('triangle', 293.66, pad);
    pad.gain.setValueAtTime(0, t); pad.gain.linearRampToValueAtTime(0.03, t + 0.25);
    pad.gain.exponentialRampToValueAtTime(0.0001, t + 2.4);
    o1.start(t); o1.stop(t + 2.5); o2.start(t); o2.stop(t + 2.5);
    return 2.8;
  } },
  balloonBurner: { play(t) {
    const v = voice(1, 0.3);
    const dur = rnd(1.4, 2.0);
    const g = gainNode(0, v);
    const s1 = audio.ctx.createBufferSource(); s1.buffer = A.n.pink; s1.connect(filt('lowpass', 1400, 0.5, filt('bandpass', 520, 0.6, g)));
    const s2 = audio.ctx.createBufferSource(); s2.buffer = A.n.brown; s2.connect(filt('lowpass', 220, 0.7, g));
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.22, t + 0.18);
    g.gain.setValueAtTime(0.22, t + dur); g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.9);
    const fl = osc('sine', 16, null), flG = gainNode(0.05, g.gain); fl.connect(flG);    // flame flutter
    for (const s of [s1, s2]) { s.start(t, Math.random()); s.stop(t + dur + 1); }
    fl.start(t); fl.stop(t + dur + 1);
    return dur + 1.2;
  } },
  shipHorn: { play(t) {
    const v = voice(1, 0.7);
    const g = gainNode(0, filt('lowpass', 520, 1.2, v));
    const os = [osc('sawtooth', 73.4, g), osc('sawtooth', 110, g), osc('sawtooth', 73.9, g)];
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.09, t + 0.35);
    g.gain.setValueAtTime(0.09, t + 2.5); g.gain.exponentialRampToValueAtTime(0.0001, t + 3.6);
    for (const o of os) { o.start(t); o.stop(t + 3.7); }
    return 4.5;
  } },
  crash: { play(t) {
    const v = voice(1, 0.15);
    const o = envTone(v, 'sine', 95, t, 0.005, 0.28, 0.35);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.3);
    noiseHit(v, A.n.brown, t, 0.005, 0.2, 0.5, 'lowpass', 420, 0.7);
    noiseHit(v, A.n.white, t + 0.05, 0.05, 0.06, 0.9, 'bandpass', 1300, 0.8);
    return 1.4;
  } },
  engineStart: { play(t) {
    const v = voice(1, 0.05);
    const g = gainNode(0, filt('lowpass', 1100, 0.8, v));
    const o = osc('sawtooth', 150, g);
    o.frequency.setValueAtTime(110, t); o.frequency.linearRampToValueAtTime(170, t + 0.5);
    const am = osc('sine', 9, null), amG = gainNode(0.025, g.gain); am.connect(amG);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.04, t + 0.05);
    g.gain.setValueAtTime(0.04, t + 0.5); g.gain.linearRampToValueAtTime(0, t + 0.6);
    o.start(t); o.stop(t + 0.65); am.start(t); am.stop(t + 0.65);
    A.startAt = t + 0.52;
    A.blip = 2100;                              // catches with a blip (applied in updateAudio), then settles to idle
    return 1;
  } },
  // M5 traffic pass-by: a filtered-noise whoosh whose pitch drops as it passes (doppler-ish), panned to the side;
  // lorries and buses add a low engine growl. arg: { speed (relative, m/s), pan (-1..1), big }.
  passBy: { play(t, arg) {
    const o = arg && typeof arg === 'object' ? arg : {};
    const sp = Math.min(1.6, (o.speed || 25) / 40), big = !!o.big;
    const dur = (big ? 1.2 : 0.75) / Math.max(0.65, sp);
    const p = pan(Math.max(-1, Math.min(1, o.pan || 0)) * 0.8, A.n.sfxBus);
    const g = gainNode(0, p);
    const bp = filt('bandpass', 1000, 0.7, g);
    const src = audio.ctx.createBufferSource(); src.buffer = A.n.pink; src.connect(bp);
    const f0 = (big ? 950 : 1600) * (0.8 + sp * 0.3), f1 = big ? 240 : 450;
    bp.frequency.setValueAtTime(f0, t); bp.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const peak = (big ? 0.3 : 0.2) * Math.min(1, 0.45 + sp * 0.55);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak * 0.45, t + dur * 0.35);
    g.gain.linearRampToValueAtTime(peak, t + dur * 0.48); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.start(t, Math.random() * Math.max(0.01, src.buffer.duration - dur - 0.2)); src.stop(t + dur + 0.05);
    if (big) {
      const lg = gainNode(0, filt('lowpass', 380, 0.7, p));
      const eo = osc('sawtooth', 110, null); eo.connect(lg);
      eo.frequency.setValueAtTime(118, t); eo.frequency.exponentialRampToValueAtTime(72, t + dur);
      lg.gain.setValueAtTime(0, t); lg.gain.linearRampToValueAtTime(0.06, t + dur * 0.45); lg.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      eo.start(t); eo.stop(t + dur + 0.05);
    }
    retire(p, dur + 0.3);
    return dur + 0.4;
  } },
  // M6 suspension thump on a big hit (kerb, bridge joint, pothole-ish bumps, off-road). arg: compression speed (m/s).
  thump: { play(t, arg) {
    const k = Math.min(1, Math.max(0.25, ((typeof arg === 'number' ? arg : 0.8) - 0.3) / 1.2));
    const v = voice(1, 0.04);
    const o = envTone(v, 'sine', 72, t, 0.004, 0.16 * k, 0.16);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
    noiseHit(v, A.n.brown, t, 0.003, 0.12 * k, 0.12, 'lowpass', 300, 0.8);
    noiseHit(v, A.n.white2, t, 0.001, 0.025 * k, 0.03, 'bandpass', 1800, 1.2);    // a faint metallic clack
    retire(v, 0.5);
    return 0.5;
  } },
  // Solid world: a hit. A deep body thud, a crunch of plastic and metal (two noise bands with a jittered gate), a
  // couple of metallic pings and a short gravel skitter. arg: strength 0..1 (bumps ~0.2-0.5, a spill 0.4-1).
  impact: { play(t, arg) {
    const k = Math.max(0.15, Math.min(1, typeof arg === 'number' ? arg : 1));
    const v = voice(1, 0.12 + 0.1 * k);
    const o = envTone(v, 'sine', 80 + 30 * k, t, 0.003, 0.3 * k + 0.06, 0.28);
    o.frequency.exponentialRampToValueAtTime(36, t + 0.26);
    noiseHit(v, A.n.brown, t, 0.003, 0.24 * k + 0.04, 0.35, 'lowpass', 500, 0.7);
    for (let i = 0; i < 3 + Math.round(4 * k); i++) {                       // the crunch: short broken bursts
      const ti = t + 0.004 + i * rnd(0.012, 0.035);
      noiseHit(v, i & 1 ? A.n.white : A.n.white2, ti, 0.001, rnd(0.05, 0.12) * k, rnd(0.02, 0.06), 'bandpass', rnd(900, 3200), rnd(0.8, 2.2));
    }
    for (let i = 0; i < 2; i++) envTone(v, 'triangle', rnd(1700, 3400), t + rnd(0.01, 0.08), 0.002, 0.02 * k, rnd(0.18, 0.4));
    noiseHit(v, A.n.pink, t + 0.06, 0.02, 0.05 * k, 0.4 + 0.4 * k, 'bandpass', 2400, 0.9);   // skitter of grit
    retire(v, 1.6);
    return 1.6;
  } },
  // the engine sputters and dies: a few uneven low coughs, falling in pitch and level
  engineCut: { play(t) {
    const v = voice(1, 0.05);
    const lp = filt('lowpass', 700, 0.8, v);
    let ti = t + 0.08;
    for (let i = 0; i < 5; i++) {
      const o = envTone(lp, 'sawtooth', 62 - i * 6, ti, 0.004, 0.06 * (1 - i * 0.17), 0.09);
      o.frequency.exponentialRampToValueAtTime(30, ti + 0.08);
      noiseHit(lp, A.n.brown, ti, 0.002, 0.05 * (1 - i * 0.15), 0.07, 'lowpass', 260, 0.8);
      ti += rnd(0.11, 0.2) + i * 0.04;
    }
    retire(v, 1.8);
    return 1.8;
  } },
  // animals startled: a quick patter of hooves on soft ground. arg 0..1 = how many
  startle: { play(t, arg) {
    const k = Math.max(0.3, Math.min(1, typeof arg === 'number' ? arg : 0.5));
    const v = voice(0.9, 0.08);
    const n = 6 + Math.round(10 * k);
    for (let i = 0; i < n; i++) {
      const ti = t + i * rnd(0.035, 0.07);
      noiseHit(v, A.n.brown, ti, 0.002, rnd(0.03, 0.06) * k, 0.04, 'lowpass', rnd(260, 420), 0.9);
      noiseHit(v, A.n.white2, ti, 0.001, 0.008 * k, 0.015, 'bandpass', rnd(1400, 2200), 1.5);
    }
    retire(v, 1.5);
    return 1.5;
  } },
  pageTurn: { play(t) {
    const v = voice(1, 0.05, A.n.uiBus);
    noiseHit(v, A.n.pink, t, 0.04, 0.05, 0.2, 'bandpass', 3000, 0.8);
    return 0.4;
  } },
  // ----- loops -----
  // Solid world: grinding along the ground / a wall. A rough band-passed noise (wobbling centre) plus a low grind;
  // the level follows audio.scrape every frame (tick), brighter and louder with speed.
  scrape: { loop: true, start() {
    const out = gainNode(0, A.n.sfxBus);
    const mod = gainNode(1, out), hi = gainNode(0, mod), lo = gainNode(0, out);
    const bp = filt('bandpass', 2600, 1.4, hi);
    const srcs = [loopNoise(A.n.white, bp), loopNoise(A.n.brown, filt('lowpass', 380, 0.8, lo))];
    const wob = osc('sine', 13, gainNode(520, bp.frequency));
    const rasp = osc('sine', 37, gainNode(0.4, mod.gain));        // a rough flutter, silent when the level is 0
    wob.start(); rasp.start();
    srcs.push(wob, rasp);
    out.gain.value = 1;
    const tick = () => {
      const l = Math.max(0, Math.min(1, audio.scrape || 0));
      to(hi.gain, 0.16 * l, 0.05); to(lo.gain, 0.2 * l, 0.05);
      to(bp.frequency, 1800 + 1600 * l, 0.1);
    };
    tick();
    return { out, srcs, tick };
  } },
  campfire: { loop: true, scope: 'stop', start() {
    const out = gainNode(0, A.n.sfxBus);
    out.connect(gainNode(0.15, A.n.verbIn));
    out.gain.setTargetAtTime(1, audio.ctx.currentTime, 0.5);
    const roarG = gainNode(0.07, out);
    const srcs = [loopNoise(A.n.brown, filt('lowpass', 280, 0.7, roarG))];
    const hissG = gainNode(0.006, out);
    srcs.push(loopNoise(A.n.pink2, filt('bandpass', 2600, 0.5, hissG)));
    let next = audio.ctx.currentTime + 0.05;
    const tick = () => {
      const now = audio.ctx.currentTime;
      if (next < now) next = now + 0.01;
      while (next < now + 0.25) {
        const big = Math.random() < 0.12;
        const p = pan(rnd(-0.35, 0.35), out);
        const d = big ? rnd(0.02, 0.05) : rnd(0.003, 0.014);
        noiseHit(p, A.n.white, next, 0.001, big ? rnd(0.12, 0.22) : rnd(0.03, 0.1), d, 'bandpass', big ? rnd(900, 2200) : rnd(1800, 5200), rnd(1, 3));
        retire(p, next - now + d + 0.1);
        next += -Math.log(1 - Math.random()) / 7;   // ~7 crackles a second, Poisson
      }
    };
    const timer = setInterval(tick, 120);
    tick();
    return { out, srcs, stop() { clearInterval(timer); } };
  } },
  seaWaves: { loop: true, start() {
    const out = gainNode(0, A.n.sfxBus);
    out.gain.setTargetAtTime(1, audio.ctx.currentTime, 0.8);
    const wash = gainNode(0.05, pan(-0.3, out));
    const srcs = [loopNoise(A.n.pink, filt('lowpass', 650, 0.4, wash))];
    const hiss = gainNode(0.008, pan(0.35, out));
    srcs.push(loopNoise(A.n.white2, filt('highpass', 2400, 0.5, filt('lowpass', 7000, 0.5, hiss))));
    const l1 = osc('sine', 0.11, gainNode(0.042, wash.gain));
    const l2 = osc('sine', 0.137, gainNode(0.007, hiss.gain));
    l1.start(); l2.start();
    srcs.push(l1, l2);
    return { out, srcs };
  } },
  creditsPad: { loop: true, start() {
    const out = gainNode(0, A.n.sfxBus);
    out.connect(gainNode(0.5, A.n.verbIn));
    out.gain.setTargetAtTime(1, audio.ctx.currentTime, 1.2);
    const lp = filt('lowpass', 900, 0.6, out);
    const lfo = osc('sine', 0.07, gainNode(260, lp.frequency));
    const srcs = [lfo];
    [146.83, 220, 293.66, 369.99, 440].forEach((f, i) => {
      const g = gainNode(0.018, pan((i - 2) * 0.25, lp));
      srcs.push(osc('sawtooth', f, g), osc('triangle', f * 1.003, g));
    });
    for (const o of srcs) o.start();
    return { out, srcs };
  } },
};

function playCue(name, arg) {
  if (!A.n) return;
  const c = CUES[name];
  if (!c || c.loop) return;
  const t = audio.ctx.currentTime;
  if (A.lastCue[name] !== undefined && t - A.lastCue[name] < CUE_DEDUPE) return;
  A.lastCue[name] = t;
  try { c.play(t + 0.005, arg); } catch (e) { /* a sound must never break the game */ }
}

function startLoop(name) {
  if (!A.n || A.loops.has(name)) return;
  try { A.loops.set(name, CUES[name].start()); } catch (e) { /* ignore */ }
}
function stopLoop(name) {
  const lp = A.loops.get(name);
  if (!lp) return;
  A.loops.delete(name);
  if (lp.stop) lp.stop();
  const t = audio.ctx.currentTime;
  lp.out.gain.cancelScheduledValues(t);
  lp.out.gain.setTargetAtTime(0, t, 0.35);
  for (const s of lp.srcs) { try { s.stop(t + 2); } catch (e) { /* not started */ } }
  retire(lp.out, 2.2);
}

// cue(name): one-shot. cue(name, true / false): start / stop a loop (true is also fine for one-shots).
// Unknown names are ignored. Before the first user gesture there is no AudioContext, so cues are skipped.
function cueAudio(name, on) {
  const c = CUES[name];
  if (!c || !A.n) return;
  if (c.loop) { if (on === false) stopLoop(name); else startLoop(name); }
  else if (on !== false) playCue(name, on);
}

export { audio };
