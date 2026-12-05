import * as THREE from 'three';
import { G, clamp, sqrtController } from './control.js';

// Position controller in the style of ArduPilot's AC_PosControl, for
// multirotor flight (and the tail-sitter hanging on its props).
//
// Vertical:   altitude target -> sqrt controller -> climb rate -> PI -> accel
// Horizontal: position target -> sqrt controller -> velocity -> PI -> accel
//             -> lean angles
// The targets move with the pilot's (or navigation's) demanded velocity, so a
// released stick stops on a smooth, acceleration-limited braking curve.

const _d = new THREE.Vector3();
const _v = new THREE.Vector3();
const _a = new THREE.Vector3();

export class PosControl {
  constructor() {
    this.hT = 0; // altitude target (m)
    this.iZ = 0; // vertical velocity integrator (m/s²)
    this.pT = new THREE.Vector3(); // horizontal position target (y unused)
    this.vCmd = new THREE.Vector3(); // shaped horizontal velocity demand
    this.iXY = new THREE.Vector3();
    this.accel = new THREE.Vector3(); // last horizontal accel demand
  }

  resetZ(h) {
    this.hT = h;
    this.iZ = 0;
  }

  resetXY(pos, vel) {
    this.pT.set(pos.x, 0, pos.z);
    this.vCmd.set(vel.x, 0, vel.z);
    this.iXY.set(0, 0, 0);
  }

  // p: { posZP, velZP, velZI, climbMax, sinkMax, accZ }. climb: demanded
  // climb rate (m/s). Returns the vertical acceleration demand (m/s²).
  updateZ(dt, p, h, vz, climb) {
    this.hT += climb * dt;
    // Leash: the target stays within reach (it doesn't wind up while the
    // aircraft can't follow, e.g. sitting on the ground)
    const leash = (p.climbMax * p.climbMax) / (2 * p.accZ) + 1;
    this.hT = clamp(this.hT, h - leash, h + leash);
    const vzDem = clamp(sqrtController(this.hT - h, p.posZP, p.accZ, dt) + climb, -p.sinkMax, p.climbMax);
    const err = vzDem - vz;
    this.iZ = clamp(this.iZ + err * p.velZI * dt, -4, 4);
    return clamp(p.velZP * err + this.iZ, -0.8 * G, 2 * G);
  }

  // p: { posXYP, velXYP, velXYI, speed, accel, leanMax }. velDem: demanded
  // horizontal velocity (world x/z); it is shaped by p.accel here and the
  // position target moves along with it. Returns the accel demand (world).
  updateXY(dt, p, pos, vel, velDem) {
    // Accel-limited velocity demand (braking when the sticks are released)
    _d.set(velDem.x - this.vCmd.x, 0, velDem.z - this.vCmd.z);
    const step = p.accel * dt;
    if (_d.length() > step) _d.setLength(step);
    const vPrevX = this.vCmd.x, vPrevZ = this.vCmd.z;
    this.vCmd.add(_d);
    this.pT.x += this.vCmd.x * dt;
    this.pT.z += this.vCmd.z * dt;

    // Position error -> velocity correction (sqrt controller on its length)
    _d.set(this.pT.x - pos.x, 0, this.pT.z - pos.z);
    const leash = (p.speed * p.speed) / (2 * p.accel) + 2;
    const dist = _d.length();
    if (dist > leash) {
      _d.multiplyScalar(leash / dist);
      this.pT.set(pos.x + _d.x, 0, pos.z + _d.z);
    }
    const len = _d.length();
    const corr = len > 1e-6 ? sqrtController(len, p.posXYP, p.accel, dt) / len : 0;
    _v.set(this.vCmd.x + _d.x * corr, 0, this.vCmd.z + _d.z * corr);

    // Velocity error -> acceleration (PI) + feedforward of the shaped demand
    _v.x -= vel.x;
    _v.z -= vel.z;
    this.iXY.x = clamp(this.iXY.x + _v.x * p.velXYI * dt, -3, 3);
    this.iXY.z = clamp(this.iXY.z + _v.z * p.velXYI * dt, -3, 3);
    _a.set(
      p.velXYP * _v.x + this.iXY.x + (this.vCmd.x - vPrevX) / dt,
      0,
      p.velXYP * _v.z + this.iXY.z + (this.vCmd.z - vPrevZ) / dt,
    );
    const aMax = G * Math.tan(p.leanMax);
    if (_a.length() > aMax) _a.setLength(aMax);
    return this.accel.copy(_a);
  }
}

// Horizontal accel (world) -> { roll, pitch } lean angles (rad) for a
// multirotor with heading yaw, thrust along its body up axis.
export function accelToLean(a, yaw, out) {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw); // forward
  const rx = Math.cos(yaw), rz = -Math.sin(yaw); // right
  const aFwd = a.x * fx + a.z * fz;
  const aRight = a.x * rx + a.z * rz;
  out.pitch = Math.atan(-aFwd / G);
  out.roll = Math.atan((aRight * Math.cos(out.pitch)) / G);
  return out;
}
