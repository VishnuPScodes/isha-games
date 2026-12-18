import * as THREE from 'three';

// ===== SECTION: FIGURES (rider rig, poses, figure animation) =====
// The generated riders (models.js) are a small jointed rig of named groups: rig_pelvis > rig_torso > rig_head,
// rig_uarmL > rig_farmL > rig_handL (and R), rig_thighL > rig_shinL > rig_footL (and R). Each limb segment
// hangs along its local -Y. A pose is described in the rider's root frame (origin = seat contact point,
// +Z forward, +X = the figure's left): torso lean, head look, and wrist / ankle targets that a two-bone IK
// turns into joint rotations. Poses blend by slerping local joint rotations, so limbs always stay connected.
// A GLB rider (no rig) plays clips named like sit / idle / walk through an AnimationMixer, or stays static.
// This module only imports three, so models.js can use it at build time.

const RIG = {
  hip: [0.1, 0.08, 0.02], thigh: 0.42, shin: 0.42, ankleH: 0.1,
  torsoBase: [0, 0.14, 0], torsoLen: 0.4, shoulder: [0.2, 0.36, 0], neck: [0, 0.44, 0.02],
  upperArm: 0.31, foreArm: 0.29,
};
const JOINTS = ['pelvis', 'torso', 'head', 'uarmL', 'farmL', 'handL', 'uarmR', 'farmR', 'handR',
  'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR'];

// Pose specs. hand / ankle / elbow / knee are given for the left side (+X) and mirrored for the right,
// unless handR / ankleR / ... are given. elbow / knee = pole vectors (which way the joint bends).
// rootY = pelvis height above the ground the figure stands on (ignored on the bike). head = [pitch up, yaw].
// foot = [yaw outwards, pitch].
const POSES = {
  ride:     { rootY: 0, lean: 0.45, head: [0, 0], hand: [0.4, 0.2, 0.63], elbow: [0.6, -0.4, -0.45],
              ankle: [0.22, -0.42, 0.2], knee: [0.2, 1, 0.6], foot: [0.05, 0] },
  stand:    { rootY: 0.85, lean: 0.02, head: [0, 0], hand: [0.25, -0.03, 0.05], elbow: [0.25, 0, -1],
              ankle: [0.12, -0.75, 0.02], knee: [0, 0, 1], foot: [0.12, 0] },
  sitBench: { rootY: 0.49, lean: -0.06, head: [-0.06, 0], hand: [0.2, 0.15, 0.32], elbow: [0.5, -0.4, -0.6],
              ankle: [0.15, -0.39, 0.46], knee: [0, 0.6, 1], foot: [0.1, 0] },
  // cross-legged on the ground, hands resting on the knees
  sitGround: { rootY: 0.08, lean: 0.1, head: [0, 0], hand: [0.3, 0.13, 0.32], elbow: [0.5, -0.3, -0.6],
               ankleL: [-0.12, -0.01, 0.3], kneeL: [1, -0.1, 0.35], ankleR: [-0.12, 0.05, 0.37], kneeR: [-1, -0.1, 0.35],
               footL: [-1.3, 0], footR: [1.3, 0] },
  // cross-legged, leaning back on the hands, looking up
  stargaze: { rootY: 0.08, lean: -0.3, head: [0.7, 0], hand: [0.28, -0.05, -0.3], elbow: [0.3, 0, -1],
              ankleL: [-0.12, -0.01, 0.3], kneeL: [1, -0.1, 0.35], ankleR: [-0.12, 0.05, 0.37], kneeR: [-1, -0.1, 0.35],
              footL: [-1.3, 0], footR: [1.3, 0] },
  // ---- crash (crash.js places and rotates the whole figure; these are the limb shapes) ----
  // curled up for the tumble: chin down, knees to the chest, arms wrapped round the shins
  tuck:     { rootY: 0.35, lean: 0.95, head: [-0.5, 0], hand: [0.13, -0.12, 0.38], elbow: [0.7, -0.2, -0.2],
              ankle: [0.12, -0.18, 0.05], knee: [0.1, 0.6, 1], foot: [0.1, 0.4] },
  // lying on the back (the figure is pitched back 90°): legs a little apart, arms loose at the sides
  lie:      { rootY: 0.13, lean: 0, head: [0.15, 0.35], hand: [0.36, -0.06, 0.04], elbow: [0.4, 0, -1],
              ankle: [0.17, -0.8, 0.04], knee: [0, 0, 1], foot: [0.25, 0] },
  // sitting on the ground after the spill: legs out in front, propped up on the hands, catching a breath
  sitUp:    { rootY: 0.1, lean: -0.28, head: [0.05, 0.15], hand: [0.27, -0.08, -0.3], elbow: [0.3, 0, -1],
              ankleL: [0.16, -0.05, 0.78], kneeL: [0.1, 1, 0.3], ankleR: [-0.12, 0.02, 0.6], kneeR: [-0.1, 1, 0.5],
              foot: [0.15, 0] },
  // bent over the fallen bike, both hands on the bars, lifting it upright
  lift:     { rootY: 0.78, lean: 0.75, head: [0.35, 0], hand: [0.24, -0.08, 0.58], elbow: [0.5, -0.3, -0.4],
              ankleL: [0.2, -0.7, 0.12], ankleR: [-0.16, -0.72, -0.12], knee: [0, 0, 1], foot: [0.12, 0] },
};
const WALK_STRIDE = 0.88;       // metres per full walk cycle

// ---- math scratch ----
const DOWN = new THREE.Vector3(0, -1, 0), UP = new THREE.Vector3(0, 1, 0);
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _torsoW = new THREE.Quaternion(), _inv = new THREE.Quaternion(), _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion();
const _qc = new THREE.Quaternion();
const _sh = new THREE.Vector3(), _tg = new THREE.Vector3(), _pole = new THREE.Vector3(), _mid = new THREE.Vector3();
const _end = new THREE.Vector3(), _d = new THREE.Vector3(), _p = new THREE.Vector3(), _tmp = new THREE.Vector3();

function makePose() {
  const q = {};
  for (const j of JOINTS) q[j] = new THREE.Quaternion();
  return { rootY: 0, q };
}
function copyPose(dst, src) {
  dst.rootY = src.rootY;
  for (const j of JOINTS) dst.q[j].copy(src.q[j]);
  return dst;
}

// Two-bone IK: root, target, segment lengths a, b, pole hint. Writes the middle joint to outMid and the
// reachable end point to outEnd.
function solveIK(root, target, a, b, pole, outMid, outEnd) {
  _d.subVectors(target, root);
  let dist = _d.length();
  if (dist < 1e-6) { _d.set(0, -1, 0); dist = 1e-6; } else _d.divideScalar(dist);
  dist = Math.min(Math.max(dist, Math.abs(a - b) + 1e-3), a + b - 1e-3);
  const cosA = (a * a + dist * dist - b * b) / (2 * a * dist);
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  _p.copy(pole).addScaledVector(_d, -pole.dot(_d));
  if (_p.lengthSq() < 1e-8) _p.set(0, 0, 1).addScaledVector(_d, -_d.z);
  _p.normalize();
  outMid.copy(root).addScaledVector(_d, a * cosA).addScaledVector(_p, a * sinA);
  outEnd.copy(root).addScaledVector(_d, dist);
}
function fromDown(q, from, to) {
  _tmp.subVectors(to, from).normalize();
  return q.setFromUnitVectors(DOWN, _tmp);
}
const side3 = (arr, s, out) => out.set(arr[0] * s, arr[1], arr[2]);

function computePose(spec, out) {
  const q = out.q;
  out.rootY = spec.rootY;
  q.pelvis.identity();
  _torsoW.setFromEuler(_e.set(spec.lean || 0, spec.twist || 0, 0, 'YXZ'));
  q.torso.copy(_torsoW);
  _inv.copy(_torsoW).invert();
  const head = spec.head || [0, 0];
  _qa.setFromEuler(_e.set(-head[0], head[1], 0, 'YXZ'));
  q.head.copy(_inv).multiply(_qa);
  for (const s of [1, -1]) {
    const k = s > 0 ? 'L' : 'R';
    // arm
    _sh.set(RIG.shoulder[0] * s, RIG.shoulder[1], RIG.shoulder[2]).applyQuaternion(_torsoW);
    _sh.x += RIG.torsoBase[0]; _sh.y += RIG.torsoBase[1]; _sh.z += RIG.torsoBase[2];
    const hand = spec['hand' + k], elbow = spec['elbow' + k];
    if (hand) _tg.fromArray(hand); else side3(spec.hand, s, _tg);
    if (elbow) _pole.fromArray(elbow); else side3(spec.elbow, s, _pole);
    solveIK(_sh, _tg, RIG.upperArm, RIG.foreArm, _pole, _mid, _end);
    fromDown(_qa, _sh, _mid);
    fromDown(_qb, _mid, _end);
    q['uarm' + k].copy(_inv).multiply(_qa);
    q['farm' + k].copy(_qa).invert().multiply(_qb);
    q['hand' + k].identity();
    // leg
    _sh.set(RIG.hip[0] * s, RIG.hip[1], RIG.hip[2]);
    const ankle = spec['ankle' + k], knee = spec['knee' + k];
    if (ankle) _tg.fromArray(ankle); else side3(spec.ankle, s, _tg);
    if (knee) _pole.fromArray(knee); else side3(spec.knee, s, _pole);
    solveIK(_sh, _tg, RIG.thigh, RIG.shin, _pole, _mid, _end);
    fromDown(_qa, _sh, _mid);
    fromDown(_qb, _mid, _end);
    q['thigh' + k].copy(_qa);
    q['shin' + k].copy(_qa).invert().multiply(_qb);
    const foot = spec['foot' + k] || (spec.foot ? [spec.foot[0] * s, spec.foot[1]] : [0, 0]);
    _qc.setFromEuler(_e.set(-foot[1], foot[0], 0, 'YXZ'));
    q['foot' + k].copy(_qb).invert().multiply(_qc);
  }
  return out;
}

// Walk cycle at phase ph (radians), written into a reusable spec.
const _walkSpec = {
  rootY: 0.85, lean: 0.06, head: [0, 0], handL: [0, 0, 0], handR: [0, 0, 0], elbow: [0.2, 0, -1],
  ankleL: [0, 0, 0], ankleR: [0, 0, 0], knee: [0, 0, 1], foot: [0.08, 0],
};
function walkSpec(ph) {
  const w = _walkSpec;
  w.rootY = 0.84 + 0.016 * Math.cos(2 * ph);
  for (const s of [1, -1]) {
    const p = s > 0 ? ph : ph + Math.PI;
    const a = s > 0 ? w.ankleL : w.ankleR, h = s > 0 ? w.handL : w.handR;
    a[0] = 0.11 * s; a[1] = -0.74 + Math.max(0, Math.cos(p)) * 0.09 + (0.84 - w.rootY); a[2] = 0.02 + 0.21 * Math.sin(p);
    h[0] = 0.24 * s; h[1] = -0.02 + 0.03 * Math.abs(Math.sin(p)); h[2] = 0.05 - 0.17 * Math.sin(p);
  }
  w.twist = 0.06 * Math.sin(ph);
  return w;
}

const _poseCache = new Map();
function staticPose(name) {
  let p = _poseCache.get(name);
  if (!p) { p = computePose(POSES[name] || POSES.stand, makePose()); _poseCache.set(name, p); }
  return p;
}

// Rig lookup on a rider object (generated fallback). Cached per object; null for a GLB rider.
const _rigs = new WeakMap();
function getRig(obj) {
  if (_rigs.has(obj)) return _rigs.get(obj);
  let rig = null;
  if (obj.getObjectByName('rig_pelvis')) {
    rig = {};
    for (const j of JOINTS) rig[j] = obj.getObjectByName('rig_' + j);
  }
  _rigs.set(obj, rig);
  return rig;
}
function applyPose(rig, pose) {
  for (const j of JOINTS) if (rig[j]) rig[j].quaternion.copy(pose.q[j]);
}
// Used by models.js: put a freshly built rig into the riding pose.
function applyRidePose(obj) {
  const rig = getRig(obj);
  if (rig) applyPose(rig, staticPose('ride'));
}

// ---- GLB clips ----
const CLIP_MATCH = {
  ride: /ride|sit|drive|idle/i, stand: /idle|stand|breath/i, walk: /walk/i,
  sitBench: /sit/i, sitGround: /sit/i, stargaze: /sit|idle/i,
  tuck: /fall|roll|crouch/i, lie: /lie|fall|down/i, sitUp: /sit/i, lift: /lift|crouch|idle/i,
};
function findClip(clips, name) {
  const re = CLIP_MATCH[name];
  if (!re || !clips || !clips.length) return null;
  return clips.find((c) => re.test(c.name)) || null;
}

// ---- Figure: one rider in a scene (on the bike or on foot) ----
const _fq = new THREE.Quaternion(), _fv = new THREE.Vector3(), _fv2 = new THREE.Vector3();
const _headW = new THREE.Quaternion(), _torsoNow = new THREE.Quaternion();
const smooth01 = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

class Figure {
  constructor(obj) {
    this.obj = obj;
    this.rig = getRig(obj);
    this.clips = obj.animations || [];
    this.mixer = null;
    this.action = null;
    if (!this.rig && this.clips.length) this.mixer = new THREE.AnimationMixer(obj);
    this.cur = makePose(); this.from = makePose(); this.dyn = makePose();
    if (this.rig) copyPose(this.cur, staticPose('ride'));
    this.poseName = 'ride';
    this.blendT = 1; this.blendDur = 0;
    this.walkPhase = 0;
    this.rootY = 0;
    // world placement (when dismounted)
    this.inWorld = false;
    this.home = null;
    this.anchor = new THREE.Vector3();
    this.yaw = 0; this.yawTarget = null;
    this.ground = null;            // (x, z) => ground height
    this.tween = null;
    this.path = []; this.speed = 1.05; this.finalYaw = null; this.walking = false;
    this.slide = null;
    // head look
    this.lookTarget = null; this.lookW = 0; this.headYaw = 0; this.headPitch = 0;
  }

  get busy() { return !!(this.tween || this.walking || this.slide || this.yawTarget !== null); }

  setPose(name, dur = 0.6) {
    if (this.mixer) this.playClip(name, dur);
    if (name === this.poseName && this.blendT >= 1) return;
    copyPose(this.from, this.cur);
    this.poseName = name;
    this.blendDur = Math.max(0, dur);
    this.blendT = this.blendDur > 0 ? 0 : 1;
  }

  playClip(name, dur) {
    const clip = findClip(this.clips, name);
    if (!clip) { if (this.action) { this.action.fadeOut(dur); this.action = null; } return; }
    const act = this.mixer.clipAction(clip);
    if (act === this.action) return;
    act.reset().fadeIn(Math.max(0.01, dur)).play();
    if (this.action) this.action.fadeOut(Math.max(0.01, dur));
    this.action = act;
  }

  lookAt(v) { this.lookTarget = v ? (this.lookTarget || new THREE.Vector3()).copy(v) : null; if (!v) this.lookTarget = null; }

  // Leave the bike: keep the current world transform, then step off to `anchor` facing `yaw`.
  dismount(group, anchor, yaw, dur = 1.7) {
    if (this.inWorld) return;
    this.home = { parent: this.obj.parent, pos: this.obj.position.clone(), quat: this.obj.quaternion.clone() };
    group.attach(this.obj);
    this.inWorld = true;
    this.anchor.copy(anchor);
    this.yaw = yaw;
    this.tween = { t: 0, dur, p0: this.obj.position.clone(), q0: this.obj.quaternion.clone() };
    this.setPose('stand', dur * 0.85);
  }

  // Put the rider back on its bike in the riding pose (moment clean-up).
  restore() {
    if (!this.inWorld || !this.home) return;
    this.home.parent.add(this.obj);
    this.obj.position.copy(this.home.pos);
    this.obj.quaternion.copy(this.home.quat);
    this.inWorld = false;
    this.tween = null; this.walking = false; this.path.length = 0; this.slide = null; this.yawTarget = null;
    this.lookTarget = null; this.lookW = 0;
    this.setPose('ride', 0);
    this.update(0);
  }

  // Walk through world points (Vector3, y ignored), then turn to finalYaw (or keep the walking heading).
  walkTo(points, finalYaw = null, speed = 1.05) {
    this.path = points.map((p) => p.clone());
    this.finalYaw = finalYaw;
    this.speed = speed;
    this.walking = this.path.length > 0;
    this.yawTarget = null;
    if (this.walking) this.setPose('walk', 0.35);
  }
  faceYaw(yaw) { this.yawTarget = yaw; }
  // Glide the anchor to p over dur seconds (sitting down onto a seat, shuffling).
  slideTo(p, dur) { this.slide = { t: 0, dur, a: this.anchor.clone(), b: p.clone() }; }

  update(dt) {
    if (this.mixer) this.mixer.update(dt);
    // place in the world
    if (this.inWorld) this.updatePlacement(dt);
    if (!this.rig) { this.rootY = 0; return; }
    // pose
    let target;
    if (this.poseName === 'walk') target = computePose(walkSpec(this.walkPhase), this.dyn);
    else target = staticPose(this.poseName);
    const cur = this.cur;
    if (this.blendT < 1) {
      this.blendT = this.blendDur > 0 ? Math.min(1, this.blendT + dt / this.blendDur) : 1;
      const w = smooth01(this.blendT);
      cur.rootY = this.from.rootY + (target.rootY - this.from.rootY) * w;
      for (const j of JOINTS) cur.q[j].slerpQuaternions(this.from.q[j], target.q[j], w);
    } else copyPose(cur, target);
    // head look (root frame), blended over the pose's own head
    const wantLook = this.lookTarget && this.inWorld ? 1 : 0;
    this.lookW += (wantLook - this.lookW) * Math.min(1, dt * 2.2);
    if (this.lookW > 0.002 && this.lookTarget) {
      _fv.copy(this.lookTarget).sub(this.obj.position);
      _fv.applyAxisAngle(UP, -this.yaw);
      const hy = Math.max(-1.1, Math.min(1.1, Math.atan2(_fv.x, _fv.z)));
      const hp = Math.max(-0.5, Math.min(0.6, Math.atan2(_fv.y - 0.75, Math.hypot(_fv.x, _fv.z))));
      const k = Math.min(1, dt * 3);
      this.headYaw += (hy - this.headYaw) * k;
      this.headPitch += (hp - this.headPitch) * k;
      _torsoNow.copy(cur.q.pelvis).multiply(cur.q.torso).invert();
      _headW.setFromEuler(_e.set(-this.headPitch, this.headYaw, 0, 'YXZ'));
      _fq.copy(_torsoNow).multiply(_headW);
      cur.q.head.slerp(_fq, smooth01(this.lookW));
    }
    this.rootY = cur.rootY;
    applyPose(this.rig, cur);
    if (this.inWorld && !this.tween) this.obj.position.y = this.anchor.y + this.rootY;
  }

  updatePlacement(dt) {
    const o = this.obj;
    if (this.slide) {
      const s = this.slide;
      s.t += dt;
      const w = smooth01(s.t / s.dur);
      this.anchor.lerpVectors(s.a, s.b, w);
      if (this.ground) this.anchor.y = this.ground(this.anchor.x, this.anchor.z);
      if (s.t >= s.dur) this.slide = null;
    }
    if (this.walking) {
      const tgt = this.path[0];
      _fv.set(tgt.x - this.anchor.x, 0, tgt.z - this.anchor.z);
      const dist = _fv.length();
      const ramp = Math.min(1, 0.35 + dist / 0.6);                 // ease into the last step
      const step = Math.min(dist, this.speed * ramp * dt);
      if (dist > 1e-4) {
        const want = Math.atan2(_fv.x, _fv.z);
        let dy = want - this.yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        this.yaw += dy * Math.min(1, dt * 5);
        // walk only once roughly facing the way (turn on the spot first)
        const go = Math.abs(dy) < 1.2 ? step : step * 0.25;
        this.anchor.addScaledVector(_fv.normalize(), go);
        this.walkPhase += (go / WALK_STRIDE) * Math.PI * 2;
      }
      if (this.ground) this.anchor.y = this.ground(this.anchor.x, this.anchor.z);
      if (dist <= 0.02) {
        this.path.shift();
        if (!this.path.length) {
          this.walking = false;
          this.setPose('stand', 0.45);
          if (this.finalYaw !== null) this.yawTarget = this.finalYaw;
        }
      }
    }
    if (this.yawTarget !== null && !this.walking) {
      let dy = this.yawTarget - this.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      const stepY = Math.sign(dy) * Math.min(Math.abs(dy), dt * 2.4 * Math.min(1, 0.25 + Math.abs(dy)));
      this.yaw += stepY;
      if (Math.abs(dy) < 0.01) { this.yaw = this.yawTarget; this.yawTarget = null; }
    }
    _fq.setFromAxisAngle(UP, this.yaw);
    if (this.tween) {
      const tw = this.tween;
      tw.t += dt;
      const u = Math.min(1, tw.t / tw.dur), w = smooth01(u);
      const endY = this.anchor.y + (this.rig ? POSES.stand.rootY : 0);
      _fv2.set(this.anchor.x, endY, this.anchor.z);
      o.position.lerpVectors(tw.p0, _fv2, w);
      o.position.y += Math.sin(Math.PI * u) * 0.12;
      o.quaternion.slerpQuaternions(tw.q0, _fq, smooth01(Math.min(1, u * 1.3)));
      if (u >= 1) this.tween = null;
    } else {
      o.position.x = this.anchor.x;
      o.position.z = this.anchor.z;
      o.quaternion.copy(_fq);
    }
  }
}

export { Figure, POSES, RIG, applyRidePose, getRig };
