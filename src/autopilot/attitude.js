import * as THREE from 'three';
import { clamp, wrapPi, sqrtController, shapeAngle, shapeRate } from './control.js';

// Attitude controller in the style of ArduPilot's AC_AttitudeControl.
//
// Angles are those of a "vehicle frame": the body itself for a multirotor (or
// a tail-sitter hanging on its props), or the airplane frame of a tail-sitter
// in wing flight (forward = nose, up = top of the wing). The vehicle frame is
// q_vehicle = Ry(yaw) * Rx(pitch) * Rz(-roll):
//   yaw   + = nose to the left (counter-clockwise from above)
//   pitch + = nose up
//   roll  + = right wing down
//
// The pilot's (or the navigation's) demand is not followed directly: the
// target attitude moves toward it with a smooth, acceleration-limited rate
// (input shaping). The body rates sent to the rate PID are the target's own
// rate (feedforward) plus a sqrt-controller correction of the attitude error.

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const _f = new THREE.Vector3();
const _r = new THREE.Vector3();
const _u = new THREE.Vector3();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _qc = new THREE.Quaternion();
const _qt = new THREE.Quaternion();
const _qe = new THREE.Quaternion();
const _qi = new THREE.Quaternion();

export function quatFromEuler(yaw, pitch, roll, out) {
  out.setFromAxisAngle(Y, yaw);
  out.multiply(_qa.setFromAxisAngle(X, pitch));
  return out.multiply(_qa.setFromAxisAngle(Z, -roll));
}

// Heading of the body's own forward axis (-Z), from its twist about world up.
export function bodyYaw(q) {
  return 2 * Math.atan2(q.y, q.w);
}

// { yaw, pitch, roll } of a vehicle-frame attitude. With the nose (almost)
// straight up the heading is taken from `yawIfVertical` and roll is zero.
export function eulerOf(q, out, yawIfVertical = 0) {
  _f.set(0, 0, -1).applyQuaternion(q);
  out.pitch = Math.asin(clamp(_f.y, -1, 1));
  if (Math.abs(_f.y) > 0.98) {
    out.yaw = yawIfVertical;
    out.roll = 0;
    return out;
  }
  out.yaw = Math.atan2(-_f.x, -_f.z);
  _r.set(1, 0, 0).applyQuaternion(q);
  _u.set(0, 1, 0).applyQuaternion(q);
  out.roll = Math.atan2(-_r.y, _u.y);
  return out;
}

// Rotation vector (body frame) that turns attitude qFrom onto qTo.
export function attitudeError(qFrom, qTo, out) {
  _qe.copy(qFrom).invert().multiply(qTo);
  if (_qe.w < 0) _qe.set(-_qe.x, -_qe.y, -_qe.z, -_qe.w);
  const w = Math.min(_qe.w, 1);
  const angle = 2 * Math.acos(w);
  const sinHalf = Math.sqrt(1 - w * w);
  const k = sinHalf > 1e-6 ? angle / sinHalf : 2;
  return out.set(_qe.x * k, _qe.y * k, _qe.z * k);
}

const _e = { yaw: 0, pitch: 0, roll: 0 };

export class AttitudeControl {
  constructor() {
    this.roll = this.pitch = this.yaw = 0;
    this.rollRate = this.pitchRate = this.yawRate = 0;
    this.target = new THREE.Quaternion(); // vehicle-frame target
  }

  // Start from the current attitude (mode change / frame change)
  reset(qVehicle, yawIfVertical = 0) {
    eulerOf(qVehicle, _e, yawIfVertical);
    this.roll = _e.roll;
    this.pitch = _e.pitch;
    this.yaw = _e.yaw;
    this.rollRate = this.pitchRate = this.yawRate = 0;
  }

  // p: { inputTc, accel: [roll/pitch, yaw] (rad/s²), maxRate (rad/s),
  //      angP, accBody: [x, y, z] (rad/s²), yawLeash (rad) }
  // dem: { roll, pitch, yawRate } or { roll, pitch, yaw } (heading given)
  // qEst: body attitude estimate; off: body -> vehicle frame rotation
  //   (q_vehicle = q_body * off). Writes body rate targets into out.
  update(dt, p, dem, qEst, off, out) {
    const [accRP, accY] = p.accel;
    this.rollRate = shapeAngle(dem.roll - this.roll, p.inputTc, accRP, this.rollRate, p.maxRate, dt);
    this.pitchRate = shapeAngle(dem.pitch - this.pitch, p.inputTc, accRP, this.pitchRate, p.maxRate, dt);
    this.roll += this.rollRate * dt;
    this.pitch += this.pitchRate * dt;

    _qc.copy(qEst).multiply(off); // vehicle-frame estimate
    if (dem.yaw != null) {
      // Heading is given (fixed-wing: it simply follows the turn)
      this.yaw = dem.yaw;
      this.yawRate = 0;
    } else {
      this.yawRate = shapeRate(this.yawRate, dem.yawRate, accY, dt);
      this.yaw = wrapPi(this.yaw + this.yawRate * dt);
      // Leash: never let the heading target run away from the aircraft
      eulerOf(_qc, _e, this.yaw);
      const err = wrapPi(this.yaw - _e.yaw);
      if (Math.abs(err) > p.yawLeash) this.yaw = wrapPi(_e.yaw + Math.sign(err) * p.yawLeash);
    }

    quatFromEuler(this.yaw, this.pitch, this.roll, this.target);
    _qt.copy(this.target).multiply(_qi.copy(off).invert()); // body-frame target
    attitudeError(qEst, _qt, _v);
    const [ax, ay, az] = p.accBody;
    out.set(
      sqrtController(_v.x, p.angP, ax, dt),
      sqrtController(_v.y, p.angP, ay, dt),
      sqrtController(_v.z, p.angP, az, dt),
    );

    // Feedforward: the target's own angular velocity, in the target frame
    // w = Rz(roll) * (Rx(-pitch) * (0, yawRate, 0) + (pitchRate, 0, 0)) + (0, 0, -rollRate)
    _w.set(0, this.yawRate, 0).applyQuaternion(_qb.setFromAxisAngle(X, -this.pitch));
    _w.x += this.pitchRate;
    _w.applyQuaternion(_qb.setFromAxisAngle(Z, this.roll));
    _w.z -= this.rollRate;
    _w.applyQuaternion(off); // vehicle frame -> body frame
    out.add(_w);
    const m = p.maxRate * 1.5;
    return out.set(clamp(out.x, -m, m), clamp(out.y, -m, m), clamp(out.z, -m, m));
  }
}
