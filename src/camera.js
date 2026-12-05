import * as THREE from 'three';

const DEG = Math.PI / 180;
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const _lookQ = new THREE.Quaternion();
const _tilt = new THREE.Quaternion();
const _shake = new THREE.Quaternion();
const _att = new THREE.Quaternion();
const _view = new THREE.Quaternion();
const _off = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _want = new THREE.Vector3();
const _look = new THREE.Vector3();
const _e = new THREE.Euler();

const CHASE = {
  quad: { dist: 1.8, height: 0.6 },
  vtol: { dist: 3.4, height: 1.0 },
  minivtol: { dist: 1.9, height: 0.65 },
  xvtol: { dist: 2.0, height: 0.7 },
};

// FPV camera fixed to the frame with uptilt, plus a smooth chase camera.
export class CameraRig {
  constructor() {
    this.fpv = new THREE.PerspectiveCamera(75, 1, 0.03, 4000);
    this.chase = new THREE.PerspectiveCamera(70, 1, 0.05, 4000);
    this.mode = 'fpv';
    this.hfov = 110;
    this.aspect = 1;
    this.chaseOffset = new THREE.Vector3(0, 0.6, 1.8);
    this.chaseHeading = new THREE.Vector3(0, 0, -1);
    this.time = 0;
    // Free-look offset in radians (yaw > 0 = left, pitch > 0 = up)
    this.look = { yaw: 0, pitch: 0 };
  }

  get active() {
    return this.mode === 'fpv' ? this.fpv : this.chase;
  }

  toggle() {
    this.mode = this.mode === 'fpv' ? 'chase' : 'fpv';
    this.snap = true;
  }

  // FOV setting is horizontal; three.js wants vertical.
  setFov(hfov) {
    this.hfov = hfov;
    const half = Math.min(hfov, 170) / 2;
    this.fpv.fov = (2 * Math.atan(Math.tan(half * DEG) / this.aspect)) / DEG;
    this.fpv.updateProjectionMatrix();
  }

  resize(aspect) {
    this.aspect = aspect;
    this.chase.aspect = aspect;
    this.chase.updateProjectionMatrix();
    this.fpv.aspect = aspect;
    this.setFov(this.hfov);
  }

  update(dt, pos, quat, drone, s) {
    this.time += dt;
    // Camera looks along the pilot's attitude frame (the tail-sitter's view
    // swings from belly to nose as it pitches over into wing flight)
    drone.attitudeQuat(_att, quat);
    const tilt = drone.v.camTilt ?? s.uptilt;
    _view.copy(_att).multiply(_tilt.setFromAxisAngle(X_AXIS, tilt * DEG));

    if (this.mode === 'fpv') {
      // Small vibration that grows with throttle and speed
      const amp = (drone.armed ? 0.0008 + drone.motor * 0.0018 : 0) + Math.min(drone.vel.length(), 40) * 0.00004;
      const t = this.time * 60;
      _e.set(Math.sin(t * 1.7) * amp, Math.sin(t * 2.3 + 1) * amp * 0.5, Math.sin(t * 2.9 + 2) * amp);
      _shake.setFromEuler(_e);
      drone.cameraQuat(_att, quat);
      _att.multiply(_tilt.setFromAxisAngle(X_AXIS, tilt * DEG));
      _att.multiply(_lookQ.setFromAxisAngle(Y_AXIS, this.look.yaw));
      _att.multiply(_lookQ.setFromAxisAngle(X_AXIS, this.look.pitch));
      this.fpv.quaternion.copy(_att).multiply(_shake);
      _off.fromArray(drone.v.camOffset).applyQuaternion(quat);
      this.fpv.position.copy(pos).add(_off);
      return;
    }

    // Chase: follow the horizontal view heading. The offset (not the absolute
    // position) is smoothed, so the camera keeps up at any speed.
    _fwd.set(0, 0, -1).applyQuaternion(_view);
    _fwd.y = 0;
    if (_fwd.lengthSq() > 0.01) {
      _fwd.normalize();
      this.chaseHeading.lerp(_fwd, 1 - Math.exp(-dt * 4)).normalize();
    }
    const c = CHASE[drone.type] || CHASE.quad;
    _want.copy(this.chaseHeading).multiplyScalar(-c.dist);
    _want.y += c.height;
    if (this.snap) {
      this.chaseOffset.copy(_want);
      this.snap = false;
    } else {
      this.chaseOffset.lerp(_want, 1 - Math.exp(-dt * 6));
    }
    // Free look orbits the camera around the drone
    _off.copy(this.chaseOffset);
    if (this.look.yaw || this.look.pitch) {
      _off.applyAxisAngle(Y_AXIS, this.look.yaw);
      const r = _off.length();
      const h = Math.hypot(_off.x, _off.z) || 1e-6;
      const el = Math.max(-1.2, Math.min(1.45, Math.atan2(_off.y, h) - this.look.pitch));
      const k = (r * Math.cos(el)) / h;
      _off.set(_off.x * k, r * Math.sin(el), _off.z * k);
    }
    this.chase.position.copy(pos).add(_off);
    this.chase.position.y = Math.max(this.chase.position.y, 0.25);
    _look.copy(pos);
    _look.y += 0.15;
    this.chase.lookAt(_look);
  }
}
