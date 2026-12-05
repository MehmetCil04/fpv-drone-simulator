import * as THREE from 'three';
import { bfRate } from './rates.js';
import { VEHICLES } from './vehicles.js';
import { rng, gauss, ouStep } from './random.js';
import { Autopilot, validMode } from '../autopilot/autopilot.js';

const G = 9.81;
const RHO = 1.225;
const DEG = Math.PI / 180;
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

const _up = new THREE.Vector3();
const _force = new THREE.Vector3();
const _torque = new THREE.Vector3();
const _air = new THREE.Vector3();
const _drag = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _target = new THREE.Vector3();
const _err = new THREE.Vector3();
const _ff = new THREE.Vector3();
const _tauCmd = new THREE.Vector3();
const _tauSurf = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _tmp2 = new THREE.Vector3();
const _r = new THREE.Vector3();
const _c = new THREE.Vector3();
const _vp = new THREE.Vector3();
const _vt = new THREE.Vector3();
const _w = new THREE.Vector3();
const _imp = new THREE.Vector3();
const _mix = new THREE.Vector4();
const _dq = new THREE.Quaternion();
const _qi = new THREE.Quaternion();
const _qx = new THREE.Quaternion();
const _qe = new THREE.Quaternion();
const _thr = [0, 0, 0, 0];
const _wWorld = new THREE.Vector3();
const _raw = new THREE.Vector3();
const _upEst = new THREE.Vector3();
const _pn = new THREE.Vector3();
const _pr = new THREE.Vector3();
const _pr2 = new THREE.Vector3();

// LiPo open-circuit voltage per cell vs state of charge
const OCV = [[0, 3.3], [0.05, 3.5], [0.1, 3.6], [0.2, 3.7], [0.5, 3.8], [0.8, 3.95], [0.9, 4.05], [1, 4.2]];
function cellOcv(soc) {
  for (let i = 1; i < OCV.length; i++) {
    if (soc <= OCV[i][0]) {
      const [s0, v0] = OCV[i - 1], [s1, v1] = OCV[i];
      return v0 + ((v1 - v0) * (soc - s0)) / (s1 - s0);
    }
  }
  return 4.2;
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// Rotation of q around world Y only (swing-twist decomposition).
export function yawOnly(q, out) {
  const len = Math.hypot(q.y, q.w);
  if (len < 1e-5) return out.set(0, 0, 0, 1);
  return out.set(0, q.y / len, 0, q.w / len);
}

// Wing lift coefficient: linear up to stall, a drop, then flat-plate behaviour.
export function liftCoef(a) {
  const x = Math.abs(a);
  if (x < 0.24) return 5 * a;
  if (x < 0.45) {
    const post = 0.9 * Math.sin(0.9);
    return Math.sign(a) * (1.2 + ((post - 1.2) * (x - 0.24)) / 0.21);
  }
  return 0.9 * Math.sin(2 * a);
}

// Normalised thrust (0..1) for motor command m, and its inverse.
const thrustCurve = (m) => 0.4 * m + 0.6 * m * m;
const thrustCurveInv = (k) => (-0.4 + Math.sqrt(0.16 + 2.4 * clamp(k, 0, 1))) / 1.2;

// Rigid-body multirotor / tail-sitter with four individually simulated motors,
// a PID rate controller + mixer (Betaflight style, with airmode) that only sees
// noisy, filtered gyro data and an estimated attitude, an ArduPilot-style
// autopilot on top of it for the self-levelling / position / wing modes, a LiPo electrical model
// (sag cuts thrust), propwash, vortex ring state, ground effect, translational
// lift, blade flapping, wind sampled at every prop, and impulse-based
// multi-point collisions with prop damage.
//
// Body frame: +Y thrust axis, -Z forward (in hover), +X right. For the
// tail-sitter +Y is also the nose and +Z the top of the wing in forward flight.
export class Drone {
  constructor(seed = 1) {
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.omega = new THREE.Vector3(); // body-frame angular velocity, rad/s
    this.prevPos = new THREE.Vector3();
    this.prevQuat = new THREE.Quaternion();
    this.windVel = new THREE.Vector3();
    this.vbAir = new THREE.Vector3(); // air-relative velocity in body frame
    this.iTerm = new THREE.Vector3();
    this.prevTarget = new THREE.Vector3();
    this.spLp = new THREE.Vector3(); // low-passed setpoint, for I-term relax
    // What the flight controller knows: gyro (noisy, filtered) and an attitude
    // estimate built from gyro + accelerometer
    this.qEst = new THREE.Quaternion();
    this.gyro = new THREE.Vector3();
    this.gyroPrev = new THREE.Vector3();
    this.dTerm = new THREE.Vector3();
    this.gyroBias = new THREE.Vector3();
    this.accBody = new THREE.Vector3(0, G, 0);
    this.velPrev = new THREE.Vector3();
    this.flapTorque = new THREE.Vector3();
    // Navigation estimate (GNSS + baro): position and velocity with the slow
    // wander of a real GPS fix. Used by the autopilot's position modes.
    this.nav = { pos: new THREE.Vector3(), vel: new THREE.Vector3() };
    this.navErr = new THREE.Vector3();
    this.navVelErr = new THREE.Vector3();
    this.rand = rng(seed);
    this.navRand = rng(seed + 7919); // own stream: GNSS noise doesn't reshuffle the gyro's
    this.ap = new Autopilot(this);

    this.armed = false;
    this.crashed = false;
    this.mode = 'acro';
    this.battery = 1;
    this.flightTime = 0;
    this.onGround = true;
    this.motor = 0; // average motor output, for sound / visuals
    this.airspeed = 0;
    this.propwash = 0;
    this.vrs = 0;
    this.events = [];
    // Other players' drones (multiplayer): [{ id, pos, vel, quat, omega (world),
    // mass, hull, boundRadius }]. Set from outside; null = alone.
    this.peers = null;
    // id -> seconds. local: we resolved a contact with that peer ourselves
    // (ignore its report of the same contact); remote: we applied its report
    // (our copy of its velocity is stale, don't resolve the contact again)
    this.peerLocalCd = new Map();
    this.peerRemoteCd = new Map();
    this.setVehicle('quad');
  }

  setVehicle(type) {
    const v = VEHICLES[type] || VEHICLES.quad;
    this.type = VEHICLES[type] ? type : 'quad';
    this.v = v;
    this.mass = v.mass;
    this.idle = v.idle;
    this.twr = v.twr;
    this.cells = v.cells;
    this.I = new THREE.Vector3().fromArray(v.inertia);
    this.motors = v.motors.map((m) => ({
      pos: new THREE.Vector3().fromArray(m.pos),
      dir: m.dir,
      u: 0, // commanded output 0..1
      m: 0, // actual output (lags behind u)
      rpm: 0, // rad/s
      thrust: 0, // N
      health: 1, // 1 = intact prop, 0 = destroyed
      noise: 0,
    }));
    this.hull = v.hull.map((h) => ({ pos: new THREE.Vector3().fromArray(h.pos), r: h.r, part: h.part, motor: h.motor }));
    // Height of the centre of mass when resting upright on the ground
    this.restHeight = Math.max(...this.hull.map((h) => h.r - h.pos.y));
    this.radius = this.restHeight;
    this.boundRadius = Math.max(...this.hull.map((h) => h.pos.length() + h.r));
    // Induced velocity of one prop in hover (sets the propwash / VRS scale)
    const disk = Math.PI * v.propRadius * v.propRadius;
    this.vHover = Math.sqrt((this.mass * G) / 4 / (2 * RHO * disk));
    this.buildMixer();
    this.mode = validMode(v, this.mode);
  }

  // Thrusts [T0..T3] -> [total force, torque x, torque y, torque z]; we keep
  // the inverse to turn a force/torque demand into four motor thrusts.
  buildMixer() {
    const m = this.motors;
    const kq = this.v.kq;
    const M = new THREE.Matrix4().set(
      1, 1, 1, 1,
      -m[0].pos.z, -m[1].pos.z, -m[2].pos.z, -m[3].pos.z,
      -m[0].dir * kq, -m[1].dir * kq, -m[2].dir * kq, -m[3].dir * kq,
      m[0].pos.x, m[1].pos.x, m[2].pos.x, m[3].pos.x,
    );
    this.mixInv = M.clone().invert();
  }

  reset(pos, yaw = 0) {
    this.pos.copy(pos);
    this.pos.y = Math.max(this.pos.y, this.restHeight);
    this.vel.set(0, 0, 0);
    this.quat.setFromAxisAngle(Y_AXIS, yaw);
    this.omega.set(0, 0, 0);
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
    for (const m of this.motors) {
      m.u = m.m = m.rpm = m.thrust = m.noise = 0;
      m.health = 1;
    }
    this.iTerm.set(0, 0, 0);
    this.prevTarget.set(0, 0, 0);
    this.spLp.set(0, 0, 0);
    this.motor = 0;
    this.armed = false;
    this.crashed = false;
    this.battery = 1; // state of charge 0..1
    this.mahUsed = 0;
    this.current = 0;
    this.vLoaded = this.vDisplay = cellOcv(1) * this.cells;
    this.voltFactor = 1;
    this.flightTime = 0;
    this.onGround = true;
    this.events.length = 0;
    this.peerLocalCd.clear();
    this.peerRemoteCd.clear();
    // Sensors
    const bias = this.v.sensors.bias;
    this.gyroBias.set(gauss(this.rand) * bias, gauss(this.rand) * bias, gauss(this.rand) * bias);
    this.gyro.set(0, 0, 0);
    this.gyroPrev.set(0, 0, 0);
    this.dTerm.set(0, 0, 0);
    this.qEst.copy(this.quat);
    this.accBody.set(0, G, 0);
    this.velPrev.set(0, 0, 0);
    this.nav.pos.copy(this.pos);
    this.nav.vel.set(0, 0, 0);
    this.navErr.set(0, 0, 0);
    this.navVelErr.set(0, 0, 0);
    this.ap.reset();
  }

  thrustCurve(m) {
    return thrustCurve(m);
  }

  // Thrust scale from battery voltage: rpm ~ voltage, thrust ~ rpm^2.
  // 1.0 = full pack with no load; sag under load and a flat pack reduce it.
  battFactor() {
    return this.voltFactor;
  }

  maxThrust() {
    return this.twr * this.mass * G;
  }

  motorMax() {
    return this.maxThrust() / 4;
  }

  // Throttle needed for thrust = mult x weight (mult 1 = hover when level)
  hoverThrottle(mult = 1) {
    const m = thrustCurveInv(mult / (this.twr * this.battFactor()));
    return Math.min(1, (m - this.idle) / (1 - this.idle));
  }

  // Pack voltage under load (lightly smoothed, like an OSD reading)
  voltage() {
    return this.vDisplay;
  }

  // Weakest prop (1 = undamaged)
  minHealth() {
    return Math.min(...this.motors.map((m) => m.health));
  }

  // Tail-sitter only: 0 = hovering (nose up), 1 = flying on the wing.
  flightBlend(q = this.quat) {
    if (!this.v.wing) return 0;
    const ny = _fwd.set(0, 1, 0).applyQuaternion(q).y;
    const p = clamp(1 - Math.asin(clamp(ny, -1, 1)) / (Math.PI / 2), 0, 1);
    return smoothstep(0.2, 0.8, p);
  }

  // Orientation the pilot "sees": the body for the quad; for the tail-sitter
  // it turns from hover frame (forward = belly) to plane frame (forward = nose).
  attitudeQuat(out, q = this.quat) {
    out.copy(q);
    const s = this.flightBlend(q);
    if (s > 0) out.multiply(_qx.setFromAxisAngle(X_AXIS, (Math.PI / 2) * s));
    return out;
  }

  // Orientation of the FPV camera (before uptilt). A nose-mounted camera looks
  // along body +Y with the wing's top surface (+Z) as "up".
  cameraQuat(out, q = this.quat) {
    if (this.v.camMount !== 'nose') return this.attitudeQuat(out, q);
    return out.copy(q).multiply(_qx.setFromAxisAngle(X_AXIS, Math.PI / 2));
  }

  // How wing-borne the tail-sitter is, from airspeed along the nose:
  // 0 below ~7 m/s (hanging on the props), 1 above ~15 m/s (flying the wing).
  wingBlend() {
    if (!this.v.wing) return 0;
    return smoothstep(7, 15, this.vbAir.y);
  }

  // ---------- Outer loop ----------
  // Every mode except ACRO is flown by the autopilot (src/autopilot/), which
  // returns body-rate targets for the rate PID below.

  // ACRO: sticks are body rates (Betaflight rates). The tail-sitter uses
  // fixed airplane axes, matching the nose camera: pitch about the span,
  // roll about the fuselage, yaw about the wing normal.
  acroRates(input, s, out) {
    const rollR = bfRate(input.roll, s.rcRate, s.superRate, s.expo) * DEG;
    const pitchR = bfRate(input.pitch, s.rcRate, s.superRate, s.expo) * DEG;
    const yawR = bfRate(input.yaw, s.yawRcRate, s.yawSuperRate, s.yawExpo) * DEG;
    if (this.v.wing) return out.set(-pitchR, rollR, -yawR);
    return out.set(-pitchR, -yawR, -rollR);
  }

  // ---------- Inner loop: rate PID -> torque -> surfaces + motor mixer ----------

  flightController(dt, input, s) {
    const v = this.v;
    const pid = v.pid;
    const throttle = this.ap.update(dt, input, s, _target);

    _err.copy(_target).sub(this.gyro);
    // I-term relax (Betaflight style): while the stick setpoint is moving fast,
    // stop the I-term winding up, so flips and rolls stop without bounce-back
    this.spLp.lerp(_target, 1 - Math.exp(-dt * 2 * Math.PI * 15));
    const relax = (sp, lp) => Math.max(0, 1 - Math.abs(sp - lp) / (40 * DEG));
    if (this.onGround && throttle < 0.05) this.iTerm.set(0, 0, 0);
    else {
      this.iTerm.x += _err.x * dt * relax(_target.x, this.spLp.x);
      this.iTerm.y += _err.y * dt * relax(_target.y, this.spLp.y);
      this.iTerm.z += _err.z * dt * relax(_target.z, this.spLp.z);
    }
    const il = pid.iLimit;
    this.iTerm.set(clamp(this.iTerm.x, -il, il), clamp(this.iTerm.y, -il, il), clamp(this.iTerm.z, -il, il));
    _ff.copy(_target).sub(this.prevTarget).multiplyScalar(pid.ff / dt);
    _ff.set(clamp(_ff.x, -300, 300), clamp(_ff.y, -300, 300), clamp(_ff.z, -300, 300));
    this.prevTarget.copy(_target);

    // Desired angular acceleration -> torque through the inertia
    // D-term on measurement: damps the filtered angular acceleration
    const d = this.dTerm;
    _tauCmd.set(
      (pid.kp[0] * _err.x + pid.ki[0] * this.iTerm.x - pid.kd[0] * d.x + _ff.x) * this.I.x,
      (pid.kp[1] * _err.y + pid.ki[1] * this.iTerm.y - pid.kd[1] * d.y + _ff.y) * this.I.y,
      (pid.kp[2] * _err.z + pid.ki[2] * this.iTerm.z - pid.kd[2] * d.z + _ff.z) * this.I.z,
    );

    // Control surfaces take what they can; they need airflow over the wing
    _tauSurf.set(0, 0, 0);
    if (v.surfaces) {
      const vy = Math.max(this.vbAir.y, 0);
      const q = 0.5 * RHO * vy * vy;
      const k = v.surfaces;
      _tauSurf.set(
        clamp(_tauCmd.x, -k[0] * q, k[0] * q),
        clamp(_tauCmd.y, -k[1] * q, k[1] * q),
        clamp(_tauCmd.z, -k[2] * q, k[2] * q),
      );
      _tauCmd.sub(_tauSurf);
    }

    // Mixer: collective from throttle, differential thrust for the torques.
    // The FC mixes in nominal thrust; it doesn't know about voltage sag.
    const tMax = this.motorMax();
    const tMin = tMax * thrustCurve(this.idle);
    const total = 4 * tMax * thrustCurve(this.idle + (1 - this.idle) * throttle);
    _mix.set(total, _tauCmd.x, _tauCmd.y, _tauCmd.z).applyMatrix4(this.mixInv);
    _thr[0] = _mix.x; _thr[1] = _mix.y; _thr[2] = _mix.z; _thr[3] = _mix.w;
    const mean = total / 4;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 4; i++) {
      _thr[i] -= mean;
      lo = Math.min(lo, _thr[i]);
      hi = Math.max(hi, _thr[i]);
    }
    // Not enough range for the differential: scale it down (authority limit)
    const span = tMax - tMin;
    let saturated = false;
    if (hi - lo > span) {
      const k = span / (hi - lo);
      for (let i = 0; i < 4; i++) _thr[i] *= k;
      lo *= k;
      hi *= k;
      saturated = true;
    }
    // Airmode: shift the collective so the differential fits between idle and max
    const coll = clamp(mean, tMin - lo, tMax - hi);
    for (let i = 0; i < 4; i++) this.motors[i].u = thrustCurveInv((coll + _thr[i]) / tMax);
    // Anti-windup
    if (saturated) this.iTerm.addScaledVector(_err, -dt);
  }

  // ---------- Sensors ----------

  // Gyro = true rate + bias + white noise + motor vibration (much worse with a
  // damaged prop), then a low-pass filter (adds delay). The D-term uses a
  // further filtered derivative. The attitude estimate integrates the raw gyro
  // and leans toward the accelerometer's gravity vector, so long hard turns
  // pull it off a little, just like a real flight controller.
  updateSensors(dt) {
    const sn = this.v.sensors;
    const sigma = sn.noise + sn.vib * this.motor * (1 + 8 * (1 - this.minHealth()));
    _raw.set(gauss(this.rand), gauss(this.rand), gauss(this.rand)).multiplyScalar(sigma).add(this.omega).add(this.gyroBias);

    const wl = _raw.length();
    if (wl > 1e-9) this.qEst.multiply(_dq.setFromAxisAngle(_axis.copy(_raw).divideScalar(wl), wl * dt)).normalize();
    // Gravity reference. Plain accelerometer (Betaflight): it measures thrust +
    // drag, not just gravity, so it is only trusted near 1 g and while not
    // rotating fast. With GNSS (the VTOL's autopilot), the vehicle's own
    // acceleration is removed using GPS velocity, leaving a clean gravity vector.
    let weight;
    if (sn.gps) {
      _tmp.set(0, G, 0).applyQuaternion(_qe.copy(this.quat).invert());
      _tmp.x += gauss(this.rand) * 0.3;
      _tmp.y += gauss(this.rand) * 0.3;
      _tmp.z += gauss(this.rand) * 0.3;
      weight = 1;
    } else {
      _tmp.copy(this.accBody);
      const g = _tmp.length();
      weight = Math.max(0, 1 - Math.abs(g - G) / (0.15 * G)) * Math.max(0, 1 - wl / 2);
    }
    const g = _tmp.length();
    if (weight > 0 && g > 1e-6) {
      _upEst.set(0, 1, 0).applyQuaternion(_qe.copy(this.qEst).invert());
      _axis.copy(_tmp).divideScalar(g).cross(_upEst);
      const e = _axis.length();
      const k = sn.accGain * weight * dt;
      if (e > 1e-9) this.qEst.multiply(_dq.setFromAxisAngle(_axis.divideScalar(e), Math.min(e, 1) * k)).normalize();
    }

    this.gyro.lerp(_raw, 1 - Math.exp(-dt * 2 * Math.PI * sn.gyroLpf));
    _tmp.copy(this.gyro).sub(this.gyroPrev).divideScalar(dt);
    this.gyroPrev.copy(this.gyro);
    this.dTerm.lerp(_tmp, 1 - Math.exp(-dt * 2 * Math.PI * sn.dLpf));

    // GNSS / baro: position wanders slowly (~0.3 m horizontally, ~0.15 m in
    // height), velocity has a little filtered noise
    const e = this.navErr, ev = this.navVelErr;
    const r = this.navRand;
    e.set(ouStep(e.x, 8, dt, r), ouStep(e.y, 4, dt, r), ouStep(e.z, 8, dt, r));
    ev.set(ouStep(ev.x, 0.3, dt, r), ouStep(ev.y, 0.3, dt, r), ouStep(ev.z, 0.3, dt, r));
    this.nav.pos.set(this.pos.x + 0.3 * e.x, this.pos.y + 0.15 * e.y, this.pos.z + 0.3 * e.z);
    this.nav.vel.copy(this.vel).addScaledVector(ev, 0.05);
  }

  // ---------- Physics step ----------

  step(dt, input, s, world, wind = null) {
    this.prevPos.copy(this.pos);
    this.prevQuat.copy(this.quat);
    const v = this.v;
    const active = this.armed && !this.crashed;

    // Air-relative velocity: everything aerodynamic uses this
    if (wind) wind.at(this.pos, this.windVel);
    else this.windVel.set(0, 0, 0);
    _air.copy(this.vel).sub(this.windVel);
    this.airspeed = _air.length();
    _qi.copy(this.quat).invert();
    this.vbAir.copy(_air).applyQuaternion(_qi);
    this.updateSensors(dt);

    if (active) {
      this.flightController(dt, input, s);
    } else {
      for (const m of this.motors) m.u = 0;
      this.iTerm.set(0, 0, 0);
      this.prevTarget.set(0, 0, 0);
      this.ap.idle();
      _tauSurf.set(0, 0, 0);
    }

    const vb = this.vbAir;
    _up.set(0, 1, 0).applyQuaternion(this.quat);
    _qi.copy(this.quat).invert();
    _wWorld.copy(this.omega).applyQuaternion(this.quat);
    const groundY = world ? world.groundY : -1e9;
    const tMax = this.motorMax() * this.voltFactor;
    const [tauUp, tauDown] = v.motorTau;
    const R = v.propRadius;
    const disk = Math.PI * R * R;
    const bat = v.battery;

    // ----- Motors: each rotor sees its own air (own motion + local wind) -----
    _force.set(0, 0, 0);
    _torque.set(0, 0, 0);
    this.flapTorque.set(0, 0, 0);
    let hProps = 0; // net prop angular momentum along body Y
    let avg = 0, washSum = 0, vrsSum = 0;
    let power = bat.avionics;
    for (const m of this.motors) {
      const tau = m.u > m.m ? tauUp : tauDown;
      m.m += (m.u - m.m) * (1 - Math.exp(-dt / tau));
      const rpmPrev = m.rpm;
      m.rpm = m.m * v.maxRpm * (0.6 + 0.4 * m.health);
      avg += m.m;

      _r.copy(m.pos).applyQuaternion(this.quat);
      _vp.crossVectors(_wWorld, _r).add(this.vel);
      if (wind) _vp.sub(wind.at(_c.copy(this.pos).add(_r), _tmp2));
      _vp.applyQuaternion(_qi);
      const ax = _vp.y; // axial inflow (+ = air coming through from above)
      const ve = Math.hypot(_vp.x, _vp.z); // edgewise flow

      // Props lose thrust as the inflow speed approaches their pitch speed
      const inflow = clamp(1 - Math.max(ax, 0) / v.propPitchSpeed, 0.1, 1);
      // Sinking into your own downwash: propwash turbulence and vortex ring state
      const ratio = -ax / this.vHover;
      const lateral = 1 - smoothstep(0.6, 1.6, ve / this.vHover);
      const wash = smoothstep(0.3, 1.0, ratio) * lateral;
      const vrs = 0.35 * Math.exp(-(((ratio - 1) / 0.45) ** 2)) * smoothstep(0.1, 0.4, ratio) * lateral;
      washSum += wash;
      vrsSum += vrs;
      // Translational lift: edgewise flow feeds the rotor clean air
      const tl = 1 + 0.15 * (1 - Math.exp(-((ve / this.vHover) ** 2)));
      // Ground effect: extra thrust when the prop disk is close to the ground
      const hp = this.pos.y + _r.y - groundY;
      const ge = _up.y > 0 ? 1 + 0.25 * Math.exp(-Math.max(hp, 0) / (1.5 * R)) * _up.y : 1;
      // Propwash: each prop sees its own chunk of turbulent air
      m.noise = ouStep(m.noise, 0.02, dt, this.rand);
      const shake = 1 + (0.25 * wash + 0.12 * vrs) * m.noise;

      const T = Math.max(0, tMax * thrustCurve(m.m) * inflow * tl * m.health * (1 - vrs) * ge * shake);
      m.thrust = T;
      _force.y += T;
      _torque.x += -m.pos.z * T;
      _torque.z += m.pos.x * T;
      // Prop drag torque and the reaction to spinning the prop up/down
      _torque.y += -m.dir * (v.kq * T + (v.propInertia * (m.rpm - rpmPrev)) / dt);
      hProps += m.dir * v.propInertia * m.rpm;

      // Blade flapping: the advancing blade lifts more, tilting the disk away
      // from the edgewise flow -> a moment (nose up into forward flight / away
      // from a gust) and a rotor drag force (H-force)
      const vtip = Math.max(m.rpm * R, 20);
      const kf = (v.flap.moment * T * R) / vtip;
      const kh = (v.flap.hforce * T) / vtip;
      this.flapTorque.x += -kf * _vp.z;
      this.flapTorque.z += kf * _vp.x;
      _force.x += -kh * _vp.x;
      _force.z += -kh * _vp.z;
      // A chipped prop is unbalanced: it shakes the frame
      if (m.health < 1) {
        const k = (1 - m.health) * T * 0.02 * m.noise;
        _torque.x += k;
        _torque.z -= k;
      }

      // Electrical power (momentum theory, with axial inflow)
      const vax = Math.max(ax, 0);
      const vi = -vax / 2 + Math.sqrt((vax * vax) / 4 + T / (2 * RHO * disk));
      power += (T * (vax + vi)) / bat.eff;
    }
    this.motor = avg / 4;
    this.propwash = washSum / 4;
    this.vrs = vrsSum / 4;
    _torque.add(this.flapTorque);

    // ----- Battery: current draw, internal resistance sag, charge used -----
    this.current = power / Math.max(this.vLoaded, 1);
    this.vLoaded = Math.max(cellOcv(this.battery) * this.cells - this.current * bat.rInt, this.cells * 2.8);
    this.voltFactor = (this.vLoaded / (4.2 * this.cells)) ** 2;
    this.vDisplay += (this.vLoaded - this.vDisplay) * (1 - Math.exp(-dt / 0.15));
    this.battery = Math.max(0, this.battery - (this.current * dt) / (bat.capacity * 3600));
    this.mahUsed += (this.current * dt) / 3.6;

    // Control surfaces, aerodynamic stability, wing
    _torque.add(_tauSurf);
    if (v.stability) this.aeroMoments(_torque);
    _drag.set(0, 0, 0);
    const [kx, ky, kz] = v.dragQuad;
    const lin = v.dragLin;
    _drag.set(
      -(kx * Math.abs(vb.x) + lin) * vb.x,
      -(ky * Math.abs(vb.y) + lin) * vb.y,
      -(kz * Math.abs(vb.z) + lin) * vb.z,
    );
    if (v.wing) this.wingForce(vb, _drag);
    _force.add(_drag);

    // ----- Rigid body rotation (Euler's equations, with prop gyroscopics) -----
    const I = this.I, w = this.omega;
    // Turbulence rocks the airframe
    if (wind) {
      wind.angular(this.pos, _tmp);
      const k = v.gustCoupling;
      _torque.x += I.x * k * _tmp.x;
      _torque.y += I.y * k * _tmp.y;
      _torque.z += I.z * k * _tmp.z;
    }
    _tmp.set(I.x * w.x, I.y * w.y + hProps, I.z * w.z); // angular momentum
    _tmp2.crossVectors(w, _tmp);
    _torque.sub(_tmp2);
    _torque.addScaledVector(w, -1e-4); // a touch of rotational air drag
    w.x += (_torque.x / I.x) * dt;
    w.y += (_torque.y / I.y) * dt;
    w.z += (_torque.z / I.z) * dt;
    const wl = w.length();
    if (wl > 1e-9) {
      _axis.copy(w).divideScalar(wl);
      _dq.setFromAxisAngle(_axis, wl * dt);
      this.quat.multiply(_dq).normalize();
    }

    // ----- Translation -----
    _force.applyQuaternion(this.quat);
    _force.y -= this.mass * G;
    this.vel.addScaledVector(_force, dt / this.mass);
    this.pos.addScaledVector(this.vel, dt);

    if (world) this.collide(dt, world);
    else this.onGround = false;
    if (this.peers?.length) this.collidePeers(dt);

    // Accelerometer reading for the next step: specific force in body frame
    _tmp.copy(this.vel).sub(this.velPrev).divideScalar(dt);
    _tmp.y += G;
    this.accBody.copy(_tmp).applyQuaternion(_qi.copy(this.quat).invert());
    this.velPrev.copy(this.vel);
    if (this.armed) this.flightTime += dt;
  }

  // Tail-sitter aerodynamics: the tail makes it statically stable (the nose
  // swings into the airflow in pitch and yaw) and the wing damps rotation.
  aeroMoments(out) {
    const st = this.v.stability;
    const vb = this.vbAir;
    const V = vb.length();
    if (V < 0.5) return;
    const q = 0.5 * RHO * V * V;
    const alpha = Math.atan2(-vb.z, Math.abs(vb.y) + 0.5);
    const beta = Math.atan2(vb.x, Math.abs(vb.y) + 0.5);
    const w = this.omega;
    out.x += -st.pitch * q * (alpha - st.trimAoa) - st.damp[0] * V * w.x;
    out.y += -st.damp[1] * V * w.y;
    out.z += -st.yaw * q * beta - st.damp[2] * V * w.z;
  }

  // Adds wing lift + drag (body frame) for air velocity vb. The wing chord runs
  // along body Y, its top surface faces body +Z.
  wingForce(vb, out) {
    const { area, cd0, aspect, e } = this.v.wing;
    const vy = vb.y, vz = vb.z;
    const v2 = vy * vy + vz * vz;
    if (v2 < 0.01) return;
    const V = Math.sqrt(v2);
    const alpha = Math.atan2(-vz, vy);
    const cl = liftCoef(alpha);
    const sa = Math.sin(alpha);
    const cd = cd0 + (cl * cl) / (Math.PI * e * aspect) + 1.28 * sa * sa;
    const q = 0.5 * RHO * v2 * area;
    const uy = vy / V, uz = vz / V;
    out.y += q * (-cl * uz - cd * uy);
    out.z += q * (cl * uy - cd * uz);
  }

  // Applies inverse world inertia to a world vector (in place).
  invInertiaWorld(vec) {
    vec.applyQuaternion(_qi.copy(this.quat).invert());
    vec.set(vec.x / this.I.x, vec.y / this.I.y, vec.z / this.I.z);
    return vec.applyQuaternion(this.quat);
  }

  // Impulse-based collisions for every hull sphere. All contacts are found
  // first, then solved together with accumulated (clamped) normal and friction
  // impulses so several feet touching at once settle without jitter. Angular
  // response follows from where each hit lands. Fast prop strikes chip props;
  // very hard hits crash.
  collide(dt, world) {
    const v = this.v;
    const cand = world.gather(this.pos, this.boundRadius + 0.3);
    const mu = 0.6;
    const invM = 1 / this.mass;
    const list = this._contacts || (this._contacts = []);
    let count = 0;

    // 1. Find contacts
    for (const h of this.hull) {
      _r.copy(h.pos).applyQuaternion(this.quat);
      _c.copy(this.pos).add(_r);
      for (const ct of world.contacts(_c, h.r, cand)) {
        if (count === list.length) list.push({ r: new THREE.Vector3(), n: new THREE.Vector3(), jt: new THREE.Vector3() });
        const c = list[count++];
        c.r.copy(_r);
        c.n.copy(ct.n);
        c.d = ct.d;
        c.h = h;
        c.jn = 0;
        c.jt.set(0, 0, 0);
      }
    }
    this.onGround = false;
    if (!count) return;

    // 2. Push out of penetration (shared displacement, no double counting)
    _imp.set(0, 0, 0);
    for (let i = 0; i < count; i++) {
      const c = list[i];
      const need = c.d - _imp.dot(c.n);
      if (need > 0) _imp.addScaledVector(c.n, need);
      if (c.n.y > 0.7) this.onGround = true;
    }
    this.pos.add(_imp);

    // 3. Impact speeds (damage / crash), restitution targets, effective masses
    _w.copy(this.omega).applyQuaternion(this.quat); // world angular velocity
    let worst = 0;
    for (let i = 0; i < count; i++) {
      const c = list[i];
      _vp.crossVectors(_w, c.r).add(this.vel);
      const impact = -_vp.dot(c.n);
      c.target = impact > 1.5 ? 0.3 * impact : 0;
      _tmp.crossVectors(c.r, c.n);
      this.invInertiaWorld(_tmp);
      c.kn = invM + c.n.dot(_tmp2.crossVectors(_tmp, c.r));
      if (impact <= 0) continue;
      worst = Math.max(worst, impact);
      if (c.h.part === 'prop' && impact > v.propDamageSpeed) {
        const m = this.motors[c.h.motor];
        const before = m.health;
        m.health = Math.max(0, m.health - (impact - v.propDamageSpeed) * 0.15);
        if (before - m.health > 0.01) this.events.push({ type: 'damage', motor: c.h.motor, health: m.health });
      }
    }

    // 4. Sequential impulses with accumulation
    const applyImpulse = (r, imp) => {
      this.vel.addScaledVector(imp, invM);
      _w.add(this.invInertiaWorld(_tmp.crossVectors(r, imp)));
    };
    for (let iter = 0; iter < 8; iter++) {
      for (let i = 0; i < count; i++) {
        const c = list[i];
        _vp.crossVectors(_w, c.r).add(this.vel);
        const vn = _vp.dot(c.n);
        const acc = Math.max(c.jn + (c.target - vn) / c.kn, 0);
        const dj = acc - c.jn;
        c.jn = acc;
        if (dj !== 0) applyImpulse(c.r, _imp.copy(c.n).multiplyScalar(dj));

        // Friction, capped by mu * accumulated normal impulse
        _vp.crossVectors(_w, c.r).add(this.vel);
        _vt.copy(_vp).addScaledVector(c.n, -_vp.dot(c.n));
        const vtl = _vt.length();
        if (vtl < 1e-7) continue;
        _fwd.copy(_vt).divideScalar(vtl);
        _tmp.crossVectors(c.r, _fwd);
        this.invInertiaWorld(_tmp);
        const kt = invM + _fwd.dot(_tmp2.crossVectors(_tmp, c.r));
        _imp.copy(c.jt).addScaledVector(_fwd, -vtl / kt); // new accumulated
        const cap = mu * c.jn;
        if (_imp.length() > cap) _imp.setLength(cap);
        _vt.copy(_imp).sub(c.jt); // delta
        c.jt.copy(_imp);
        applyImpulse(c.r, _vt);
      }
    }
    this.omega.copy(_w).applyQuaternion(_qi.copy(this.quat).invert());

    if (worst > v.crashSpeed && !this.crashed) {
      this.crashed = true;
      this.armed = false;
      this.events.push({ type: 'crash', speed: worst });
    } else if (worst > 2) {
      this.events.push({ type: 'bump', speed: worst });
    }

    // Resting contact: bleed off the tiny rocking that sequential impulses leave
    const weight = this.mass * G;
    const lift = this.motors.reduce((a, m) => a + m.thrust, 0);
    if (this.onGround && lift < 0.8 * weight && this.vel.lengthSq() < 0.09 && this.omega.lengthSq() < 2.25) {
      const k = Math.exp(-dt * 12);
      this.vel.multiplyScalar(k);
      this.omega.multiplyScalar(k);
    }
  }

  // ---------- Drone vs drone (multiplayer) ----------

  // Impulse at world offset r from the centre of mass
  applyImpulseAt(r, imp) {
    this.vel.addScaledVector(imp, 1 / this.mass);
    _w.copy(this.omega).applyQuaternion(this.quat);
    _w.add(this.invInertiaWorld(_tmp.crossVectors(r, imp)));
    this.omega.copy(_w).applyQuaternion(_qi.copy(this.quat).invert());
  }

  // A hit at `speed` on hull sphere h: chips that prop, very hard hits crash.
  peerDamage(h, speed, by) {
    const v = this.v;
    if (h?.part === 'prop' && speed > v.propDamageSpeed) {
      const m = this.motors[h.motor];
      const before = m.health;
      m.health = Math.max(0, m.health - (speed - v.propDamageSpeed) * 0.15);
      if (before - m.health > 0.01) this.events.push({ type: 'damage', motor: h.motor, health: m.health });
    }
    if (speed > v.crashSpeed && !this.crashed) {
      this.crashed = true;
      this.armed = false;
      this.events.push({ type: 'crash', speed, by });
    } else if (speed > 1) {
      this.events.push({ type: 'bump', speed, by });
    }
  }

  // Hull spheres against every peer's hull spheres. Each side resolves its own
  // half of the contact (the peer is treated as a point mass) and reports the
  // opposite impulse in a 'peerHit' event, so a peer that missed the contact
  // (network delay) can still apply it.
  collidePeers(dt) {
    for (const cd of [this.peerLocalCd, this.peerRemoteCd]) {
      for (const [id, t] of cd) {
        if (t - dt <= 0) cd.delete(id);
        else cd.set(id, t - dt);
      }
    }
    for (const p of this.peers) {
      const reach = this.boundRadius + p.boundRadius;
      if (this.pos.distanceToSquared(p.pos) > reach * reach) continue;
      let pen = 0, hit = null, hitK = -1;
      for (const h of this.hull) {
        _r.copy(h.pos).applyQuaternion(this.quat);
        _c.copy(this.pos).add(_r);
        for (let k = 0; k < p.hull.length; k++) {
          const ph = p.hull[k];
          _tmp2.copy(ph.pos).applyQuaternion(p.quat).add(p.pos);
          const d = _c.distanceTo(_tmp2);
          const pd = h.r + ph.r - d;
          if (pd <= pen) continue;
          pen = pd;
          hit = h;
          hitK = k;
          _pn.copy(_c).sub(_tmp2);
          if (d > 1e-6) _pn.divideScalar(d);
          else _pn.set(0, 1, 0);
          _pr.copy(_r);
          _pr2.copy(_tmp2).sub(p.pos);
        }
      }
      if (!hit) continue;
      // Each side pushes itself out by half the overlap
      this.pos.addScaledVector(_pn, pen * 0.5);
      if (this.peerRemoteCd.has(p.id)) continue;

      _w.copy(this.omega).applyQuaternion(this.quat);
      _vp.crossVectors(_w, _pr).add(this.vel);
      _vt.crossVectors(p.omega, _pr2).add(p.vel);
      const vn = _vp.sub(_vt).dot(_pn);
      if (vn >= -0.05) continue; // already separating
      _tmp.crossVectors(_pr, _pn);
      this.invInertiaWorld(_tmp);
      const kMe = 1 / this.mass + _pn.dot(_tmp2.crossVectors(_tmp, _pr));
      const j = (-(1 + 0.3) * vn) / (kMe + 1 / p.mass);
      _imp.copy(_pn).multiplyScalar(j);
      this.applyImpulseAt(_pr, _imp);
      this.peerLocalCd.set(p.id, 0.25);
      this.peerDamage(hit, -vn, p.id);
      this.events.push({
        type: 'peerHit',
        id: p.id,
        impulse: [-_imp.x, -_imp.y, -_imp.z],
        r: [_pr2.x, _pr2.y, _pr2.z],
        hull: hitK,
        speed: -vn,
      });
    }
  }

  // A hit reported by another player. Ignored if we already resolved a contact
  // with that player ourselves a moment ago. Returns true if applied.
  applyPeerHit(from, impulse, r, hullIndex, speed) {
    if (this.peerLocalCd.has(from) || this.peerRemoteCd.has(from)) return false;
    _imp.fromArray(impulse);
    _pr.fromArray(r);
    if (!Number.isFinite(_imp.lengthSq()) || _imp.length() > 50 || _pr.length() > 2) return false;
    this.applyImpulseAt(_pr, _imp);
    this.peerRemoteCd.set(from, 0.15);
    this.peerDamage(this.hull[hullIndex], Math.min(+speed || 0, 60), from);
    return true;
  }
}
