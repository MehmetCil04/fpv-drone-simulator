import * as THREE from 'three';
import { bfRate } from '../physics/rates.js';
import { AttitudeControl, eulerOf, bodyYaw } from './attitude.js';
import { PosControl, accelToLean } from './posControl.js';
import { Tecs } from './tecs.js';
import { G, DEG, clamp, wrapPi, sqrtController } from './control.js';
import { MissionRunner } from './mission.js';

const RHO = 1.225;

// Flight modes, named as in ArduCopter / ArduPlane (QuadPlane tail-sitter).
//   thr: 'stick'  = pilot throttle (manual)
//        'gimbal' = pilot throttle, always a gimbal-style stick (FBWA)
//        'climb'  = W / S ask for climb / descent, released = hold altitude
//                   (FBWB / CRUISE: W / S change the target airspeed)
//        'auto'   = the autopilot flies the throttle
//   hold: holds position (GPS); pilotXY: sticks move the held position
//   fw: flown on the wing (tail-sitter): needs a forward transition first
//   nav: flown to targets from a mission / the ground station (AUTO, GUIDED);
//        the tail-sitter picks hover or wing flight itself
//   armable: can be armed in this mode although the throttle is automatic
export const MODES = {
  acro: { name: 'ACRO', acro: true, thr: 'stick' },
  stabilize: { name: 'STABILIZE', thr: 'stick' },
  althold: { name: 'ALT HOLD', thr: 'climb' },
  loiter: { name: 'LOITER', thr: 'climb', hold: true, pilotXY: true },
  rtl: { name: 'RTL', thr: 'auto', hold: true },
  land: { name: 'LAND', thr: 'auto', hold: true, pilotXY: true, land: true },
  qstabilize: { name: 'QSTABILIZE', thr: 'stick' },
  qhover: { name: 'QHOVER', thr: 'climb' },
  qloiter: { name: 'QLOITER', thr: 'climb', hold: true, pilotXY: true },
  qland: { name: 'QLAND', thr: 'auto', hold: true, pilotXY: true, land: true },
  fbwa: { name: 'FBWA', fw: true, thr: 'gimbal' },
  fbwb: { name: 'FBWB', fw: true, thr: 'climb' },
  cruise: { name: 'CRUISE', fw: true, thr: 'climb' },
  auto: { name: 'AUTO', thr: 'auto', hold: true, nav: true, armable: true },
  guided: { name: 'GUIDED', thr: 'auto', hold: true, nav: true, armable: true },
};
// Selectable from the keyboard (E / number keys), in this order
export const COPTER_MODES = ['acro', 'stabilize', 'althold', 'loiter', 'rtl', 'land', 'auto'];
export const VTOL_MODES = ['acro', 'qstabilize', 'qhover', 'qloiter', 'qland', 'fbwa', 'fbwb', 'cruise', 'rtl', 'auto'];
// Only from the ground station (GUIDED: "fly to here", take-off command)
const GCS_ONLY = ['guided'];
// Hover mode <-> matching wing mode (transition key)
const PAIRS = { qstabilize: 'fbwa', qhover: 'fbwb', qloiter: 'cruise', fbwa: 'qstabilize', fbwb: 'qhover', cruise: 'qloiter' };
const ALIASES = { angle: ['stabilize', 'qstabilize'] };

export const modeList = (vehicle) => (vehicle.wing ? VTOL_MODES : COPTER_MODES);
export const transitionPair = (mode) => PAIRS[mode] || null;
export function validMode(vehicle, mode) {
  const list = modeList(vehicle);
  if (list.includes(mode) || GCS_ONLY.includes(mode)) return mode;
  const alias = ALIASES[mode]?.find((m) => list.includes(m));
  return alias || 'acro';
}

const IDENT = new THREE.Quaternion();
// Body -> airplane frame of the tail-sitter (forward = nose, up = top of wing)
export const TO_PLANE = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

const _q = new THREE.Quaternion();
const _qi = new THREE.Quaternion();
const _u = new THREE.Vector3();
const _w = new THREE.Vector3();
const _vd = new THREE.Vector3();
const _a = new THREE.Vector3();
const _e = { yaw: 0, pitch: 0, roll: 0 };
const _lean = { roll: 0, pitch: 0 };
const _nav = { vel: new THREE.Vector3(), climb: 0, yawRate: 0 };
// Tail-sitter: lowest height (above home) for a forward transition in AUTO
const TRANS_MIN_ALT = 8;

// The autopilot: mode logic on top of the attitude, position and energy
// controllers. It turns the pilot's sticks into body-rate targets (for the
// rate PID in the Drone) and a collective throttle. It only uses what a real
// autopilot knows: the attitude estimate, the GNSS / baro navigation estimate
// and the airspeed sensor.
export class Autopilot {
  constructor(drone) {
    this.d = drone;
    this.att = new AttitudeControl();
    this.pos = new PosControl();
    this.tecs = new Tecs();
    this.home = new THREE.Vector3();
    this.homeSet = false;
    this.accel = new THREE.Vector3(); // inertial acceleration (filtered), m/s²
    this.prevVel = null;
    this.mission = new MissionRunner(this);
    this.reset();
  }

  reset() {
    this.mode = null;
    this.active = false;
    this.frame = 'hover'; // 'hover' | 'fw' (tail-sitter)
    this.trans = null; // { dir: 'fwd' | 'back', e, t, h0 }
    this.landed = true;
    this.landT = 0;
    this.collective = 0;
    this.vTarget = null;
    this.course = null;
    this.rollIdle = 0;
    this.rtl = null;
    this.pathI = 0;
    this.groundWarned = false;
    this.navT = null; // AUTO / GUIDED navigation target (see mission.js)
    this.guided = null; // GUIDED: { x, z, y } target, or null = hold
    this.guidedTakeoff = null; // GUIDED: take-off height (world y)
    this.guidedHold = null;
    this.guidedSpeed = null;
    this.mission.setItems(this.mission.items); // start over, keep the mission
  }

  // ---------- Info for the HUD / controls ----------

  label() {
    const id = this.active ? this.mode : this.d.mode;
    const name = MODES[id]?.name || this.d.mode.toUpperCase();
    if (!this.active) return name;
    if (this.trans) return `${name} · GECIS ${this.trans.dir === 'fwd' ? '→ UCAK' : '→ HOVER'}`;
    if (this.rtl) return `${name === 'RTL' ? '' : name + ' · '}RTL · ${{ climb: 'TIRMANIS', return: 'DONUS', fw: 'DONUS', land: 'INIS' }[this.rtl.phase]}`;
    if (this.mode === 'auto') return `AUTO · ${this.mission.label()}`;
    if (this.mode === 'guided') return this.guidedTakeoff != null ? 'GUIDED · KALKIS' : this.guided ? 'GUIDED · HEDEF' : 'GUIDED';
    return name;
  }

  isAcro() {
    return !!MODES[this.d.mode]?.acro;
  }

  // How the throttle keys are used in the selected mode (see MODES). Follows
  // the pilot's selection at once, so a manual throttle can pick up from the
  // collective the previous mode was still flying.
  throttleStyle() {
    if (this.trans && this.d.mode === this.mode) return 'auto';
    const m = MODES[this.d.mode];
    return m ? m.thr : 'stick';
  }

  // Airspeed the energy controller is holding (wing flight), m/s
  speedTarget() {
    return this.frame === 'fw' && !this.trans && this.mode !== 'fbwa' && MODES[this.mode] ? this.tecs.vDem : null;
  }

  // Attitude frame the autopilot is flying in (body -> vehicle frame)
  attitudeFrame() {
    return this.d.v.wing && (this.frame === 'fw' || this.trans) ? TO_PLANE : IDENT;
  }

  // Home: where it was armed (until then: right here, as with a GPS fix)
  homePos() {
    return this.homeSet ? this.home : this.d.nav.pos;
  }

  msg(text, cls = '') {
    this.d.events.push({ type: 'ap', text, cls });
  }

  // ---------- Lifecycle ----------

  idle() {
    this.active = false;
    this.collective = 0;
    this.trans = null;
  }

  enter(mode) {
    const d = this.d;
    const prev = this.mode;
    this.mode = mode;
    this.frame = d.v.wing && d.flightBlend(d.qEst) > 0.5 ? 'fw' : 'hover';
    this.trans = null;
    this.resetAttitude();
    this.pos.resetZ(d.nav.pos.y);
    this.pos.resetXY(d.nav.pos, d.nav.vel);
    this.landed = d.onGround;
    this.landT = 0;
    this.course = null;
    this.pathI = 0;
    this.groundWarned = false;
    this.vTarget = null;
    if (d.v.wing) this.tecs.reset(d.nav.pos.y, Math.max(d.vbAir.y, 0), this.collective);
    this.rtl = mode === 'rtl' ? this.planRtl() : null;
    this.navT = null;
    if (mode === 'guided') {
      this.guided = null;
      this.guidedTakeoff = null;
      this.guidedSpeed = null;
      this.guidedHold = { x: d.nav.pos.x, z: d.nav.pos.z, y: d.nav.pos.y };
    }
    if (mode === 'auto' && !this.mission.begin()) {
      // ArduPilot refuses AUTO without a mission
      this.msg('GOREV YOK', 'bad');
      const back = prev && prev !== 'auto' ? prev : d.v.wing ? (this.frame === 'fw' ? 'cruise' : 'qloiter') : 'loiter';
      d.mode = back;
      this.enter(back);
    }
  }

  resetAttitude() {
    const d = this.d;
    _q.copy(d.qEst).multiply(this.frame === 'fw' || this.trans ? TO_PLANE : IDENT);
    this.att.reset(_q, bodyYaw(d.qEst));
  }

  // ---------- Main entry: called by the Drone's flight controller ----------

  // input: { roll, pitch, yaw, throttle, climb, cut }; writes body rate
  // targets (rad/s) into out and returns the collective throttle (0..1).
  update(dt, input, s, out) {
    const d = this.d;
    this.sync();
    this.trackAccel(dt);
    if (MODES[this.mode].nav) this.navT = this.mode === 'auto' ? this.mission.update(dt) : this.guidedNav();

    let thr;
    if (MODES[this.mode].acro) {
      d.acroRates(input, s, out);
      thr = input.throttle;
      this.frame = d.v.wing && d.flightBlend(d.qEst) > 0.5 ? 'fw' : 'hover';
    } else if (d.v.wing) thr = this.updateTailsitter(dt, input, s, out);
    else thr = this.hover(dt, input, s, out);
    if (input.cut) thr = 0;
    this.collective = clamp(thr, 0, 1);
    return this.collective;
  }

  // Inertial acceleration from the navigation velocity (what an autopilot
  // gets from its accelerometers): it doesn't see gusts, only real speed changes
  trackAccel(dt) {
    const v = this.d.nav.vel;
    if (this.prevVel) {
      _a.copy(v).sub(this.prevVel).divideScalar(dt);
      this.accel.lerp(_a, 1 - Math.exp(-dt / 0.1));
    } else this.prevVel = new THREE.Vector3();
    this.prevVel.copy(v);
  }

  // ... along the nose (the tail-sitter's body +Y in wing flight), as the
  // autopilot's forward accelerometer reads it. Along the ground track it
  // would be wrong in wind: turning, the ground speed swings while the
  // airspeed doesn't, and part of the turn's pull would read as speeding up.
  pathAccel() {
    _u.set(0, 1, 0).applyQuaternion(this.d.qEst);
    return this.accel.dot(_u);
  }

  // Armed: start up (home is set here). A newly selected mode is entered.
  sync() {
    const d = this.d;
    if (!this.active) {
      this.active = true;
      this.home.copy(d.nav.pos);
      this.homeSet = true;
      this.mode = null;
    }
    const want = validMode(d.v, d.mode);
    if (want !== d.mode) d.mode = want;
    if (d.mode !== this.mode) this.enter(d.mode);
  }

  pilotYawRate(input, s, maxRate) {
    return clamp(bfRate(input.yaw, s.yawRcRate, s.yawSuperRate, s.yawExpo) * DEG, -maxRate, maxRate);
  }

  // ---------- Multirotor flight (quad, and the tail-sitter on its props) ----------

  hover(dt, input, s, out) {
    const d = this.d, p = d.v.ap, m = MODES[this.mode], nav = d.nav;
    const yaw = bodyYaw(d.qEst);
    let yawRate = -this.pilotYawRate(input, s, p.att.maxRate);
    let roll, pitch;
    let climb = this.pilotClimb(input, p.z);

    if (m.hold) {
      _vd.set(0, 0, 0);
      if (m.pilotXY) {
        // Sticks ask for a velocity in the heading frame
        const fwd = input.pitch * p.xy.speed, right = input.roll * p.xy.speed;
        _vd.set(-Math.sin(yaw) * fwd + Math.cos(yaw) * right, 0, -Math.cos(yaw) * fwd - Math.sin(yaw) * right);
      }
      if (this.rtl) {
        const r = this.rtlHover(dt, yaw);
        _vd.copy(r.vel);
        climb = r.climb;
        yawRate = r.yawRate;
      } else if (m.nav) {
        const r = this.navHover(dt, yaw);
        _vd.copy(r.vel);
        climb = r.climb;
        yawRate = r.yawRate;
      }
      if (m.land) climb = this.landClimb();
      const a = this.pos.updateXY(dt, p.xy, nav.pos, nav.vel, _vd);
      accelToLean(a, yaw, _lean);
      roll = _lean.roll;
      pitch = _lean.pitch;
    } else {
      const max = Math.min(s.maxAngle * DEG, p.angleMax);
      roll = input.roll * max;
      pitch = -input.pitch * max;
      this.pos.resetXY(nav.pos, nav.vel);
    }
    if (this.landed && m.thr !== 'stick') roll = pitch = 0;
    this.att.update(dt, p.att, { roll, pitch, yawRate }, d.qEst, IDENT, out);

    if (m.thr === 'stick') {
      this.pos.resetZ(nav.pos.y);
      this.landed = false;
      return input.throttle;
    }
    _u.set(0, 1, 0).applyQuaternion(d.qEst);
    const thr = this.altHold(dt, input, climb, p, _u.y);
    if (m.land || this.rtl?.phase === 'land' || (m.nav && this.landDescend)) {
      if (this.landed) {
        d.armed = false;
        if (this.mode === 'auto') this.mission.landed();
        this.msg('INIS TAMAM — DISARM', 'good');
      }
    }
    return thr;
  }

  pilotClimb(input, z) {
    const c = input.climb || 0;
    if (Math.abs(c) < 0.05) return 0;
    return c > 0 ? c * z.climbMax : c * z.sinkMax;
  }

  landClimb() {
    const p = this.d.v.ap;
    const above = this.d.nav.pos.y - this.home.y;
    return -(above > 10 ? p.landFast : p.landSpeed);
  }

  // Altitude hold through the vertical position controller. lift = how much
  // of the thrust points up (cosine of the tilt). Includes take-off from and
  // detection of the ground.
  altHold(dt, input, climb, p, lift) {
    const d = this.d, nav = d.nav, h = nav.pos.y;
    if (input.cut) {
      this.pos.resetZ(h);
      return 0;
    }
    // No ground contact: not landed (e.g. armed in the air), hold this height
    if (this.landed && !d.onGround) {
      this.landed = false;
      this.pos.resetZ(h);
    }
    if (this.landed) {
      if (climb > 0.3) {
        this.landed = false;
        this.landT = 0;
        this.pos.resetZ(h);
      } else {
        this.pos.resetZ(h);
        this.pos.resetXY(nav.pos, nav.vel);
        return 0;
      }
    }
    const az = this.pos.updateZ(dt, p.z, h, nav.vel.y, climb);
    // Land detector: resting on the ground, not asked to climb, for a moment
    if (d.onGround && climb <= 0 && Math.abs(nav.vel.y) < 0.5) {
      this.landT += dt;
      if (this.landT > 0.8) this.landed = true;
    } else this.landT = 0;
    return d.hoverThrottle(Math.max(0, 1 + az / G) / Math.max(lift, 0.5));
  }

  // ---------- AUTO / GUIDED navigation ----------

  wpSpeed() {
    return this.mode === 'guided' ? this.guidedSpeed ?? this.d.v.ap.wpSpeed : this.mission.speed ?? this.d.v.ap.wpSpeed;
  }

  airspeedTarget(s) {
    const v = this.mode === 'guided' ? this.guidedSpeed : this.mission.airspeed;
    return v ?? s.vtolSpeed / 3.6;
  }

  // GUIDED target for this step
  guidedNav() {
    const d = this.d, nav = d.nav;
    if (this.guidedTakeoff != null) {
      if (!this.landed && nav.pos.y >= this.guidedTakeoff - 0.5) {
        this.guidedHold = { x: nav.pos.x, z: nav.pos.z, y: this.guidedTakeoff };
        this.guidedTakeoff = null;
        this.msg('KALKIS TAMAM', 'good');
      } else {
        const h = this.guidedHold;
        return { kind: 'takeoff', x: h.x, z: h.z, y: this.guidedTakeoff, fw: false };
      }
    }
    const g = this.guided;
    if (g) {
      // Tail-sitter: ArduPlane flies there on the wing and circles the point
      if (d.v.wing) return { kind: 'loiter', x: g.x, z: g.z, y: g.y, radius: d.v.ap.fw.loiterRadius, dir: 1, fw: true };
      return { kind: 'goto', x: g.x, z: g.z, y: g.y, radius: d.v.ap.wpRadius, stop: true, fw: false };
    }
    const h = this.guidedHold;
    if (d.v.wing && this.frame === 'fw') return { kind: 'loiter', x: h.x, z: h.z, y: h.y, radius: d.v.ap.fw.loiterRadius, dir: 1, fw: true };
    return { kind: 'hold', x: h.x, z: h.z, y: h.y, fw: false };
  }

  // Ground station commands (GUIDED). Positions in world metres, y = height.
  // Each returns an error text, or null when accepted.
  setGuidedTarget(x, z, y) {
    const d = this.d;
    if (d.mode !== 'guided') return 'GUIDED MODU DEGIL';
    if (!d.armed || d.crashed) return 'ARM DEGIL';
    this.sync();
    if (this.guidedTakeoff != null || !this.active || this.landed) return 'ONCE KALKIS';
    this.guided = { x, z, y };
    return null;
  }

  setGuidedAlt(y) {
    if (this.d.mode !== 'guided') return 'GUIDED MODU DEGIL';
    if (this.d.armed && !this.d.crashed) this.sync();
    if (this.guided) this.guided.y = y;
    else if (this.guidedHold) this.guidedHold.y = y;
    return null;
  }

  takeoff(relAlt) {
    const d = this.d;
    if (!d.armed || d.crashed) return 'ARM DEGIL';
    if (d.mode !== 'guided') return 'GUIDED MODU DEGIL';
    this.sync();
    if (!this.landed) return 'ZATEN HAVADA';
    const h = this.homePos();
    this.guidedHold = { x: d.nav.pos.x, z: d.nav.pos.z, y: h.y + relAlt };
    this.guidedTakeoff = h.y + Math.max(relAlt, 1);
    this.guided = null;
    return null;
  }

  // Tail-sitter: wing flight wanted for this target? Not before it has
  // climbed clear of the ground in hover.
  navWantFw() {
    const n = this.navT;
    if (!n || !n.fw) return n ? false : this.frame === 'fw';
    if (this.frame === 'fw') return true;
    const above = this.d.nav.pos.y - this.home.y;
    const need = Math.max(Math.min(TRANS_MIN_ALT, n.y - this.home.y) - 1, 2);
    return !this.landed && above >= need;
  }

  // Close enough, slow and at height: a stop at a target is complete
  navArrived(t, radius) {
    const nav = this.d.nav, pT = this.pos.pT;
    const d = Math.hypot(t.x - nav.pos.x, t.z - nav.pos.z);
    const dT = Math.hypot(t.x - pT.x, t.z - pT.z);
    return dT < 0.3 && d < radius && Math.abs(nav.pos.y - t.y) < 1.5 && Math.hypot(nav.vel.x, nav.vel.z) < 1.5;
  }

  // Flying through: the moving position target has reached the waypoint
  navTargetNear(t, radius) {
    const pT = this.pos.pT, nav = this.d.nav;
    return Math.hypot(t.x - pT.x, t.z - pT.z) < Math.max(radius, 1) && Math.abs(nav.pos.y - t.y) < Math.max(radius, 2);
  }

  // Multirotor flight to the target: the position target glides there on a
  // braking curve (or at full speed through a waypoint), height on the way
  navHover(dt, yaw) {
    const d = this.d, p = d.v.ap, nav = d.nav, n = this.navT;
    const res = _nav;
    res.vel.set(0, 0, 0);
    res.climb = 0;
    res.yawRate = 0;
    if (!n || n.kind !== 'land') this.landDescend = false;
    if (!n) return res;
    let ty = n.y;
    let kind = n.kind;
    // Tail-sitter climbing to transition height before it goes on the wing
    if (d.v.wing && n.fw) {
      kind = 'hold';
      ty = Math.max(n.y, this.home.y + 3);
    }
    res.climb = clamp(ty - this.pos.hT, -p.z.sinkMax, p.z.climbMax);
    if (kind === 'goto' || kind === 'land') {
      const dx = n.x - this.pos.pT.x, dz = n.z - this.pos.pT.z;
      const dist = Math.hypot(dx, dz);
      const spd = this.wpSpeed();
      const v = n.stop === false ? spd : Math.min(spd, sqrtController(dist, p.xy.posXYP, p.xy.accel * 0.5, dt));
      if (dist > 1e-3) res.vel.set((dx / dist) * v, 0, (dz / dist) * v);
      const toT = Math.hypot(n.x - nav.pos.x, n.z - nav.pos.z);
      // Face the way it is going (WP_YAW_BEHAVIOR)
      if (toT > 5) res.yawRate = clamp(2 * wrapPi(Math.atan2(-(n.x - nav.pos.x), -(n.z - nav.pos.z)) - yaw), -1.5, 1.5);
      if (kind === 'land') {
        if (!this.landDescend && toT < 1.5 && Math.hypot(nav.vel.x, nav.vel.z) < 1) this.landDescend = true;
        res.climb = this.landDescend ? this.landClimb() : 0;
      }
    } else if (kind === 'circle') {
      // Copter LOITER_TURNS: fly round the centre, facing along the circle
      const ex = nav.pos.x - n.x, ez = nav.pos.z - n.z;
      const r = Math.max(Math.hypot(ex, ez), 0.1);
      const rx = ex / r, rz = ez / r;
      const spd = Math.min(this.wpSpeed(), Math.sqrt(p.xy.accel * 0.8 * n.radius));
      const tx = -rz * n.dir, tz = rx * n.dir;
      const corr = clamp(1.2 * (n.radius - r), -spd, spd);
      res.vel.set(tx * spd + rx * corr, 0, tz * spd + rz * corr);
      this.pos.pT.set(nav.pos.x, 0, nav.pos.z); // velocity-driven: no position target
      res.yawRate = clamp(2 * wrapPi(Math.atan2(-tx, -tz) - yaw), -1.5, 1.5);
    }
    return res;
  }

  // Wing flight to the target: along the leg (aiming at a point ahead on
  // the line), or round a loiter circle; TECS flies the height
  navWing(V, fw, p) {
    const nav = this.d.nav, n = this.navT;
    let course, ff = 0;
    if (!n) return { roll: 0, climb: 0 };
    const ex = nav.pos.x - n.x, ez = nav.pos.z - n.z;
    const dist = Math.max(Math.hypot(ex, ez), 0.1);
    if (n.kind === 'loiter' || n.kind === 'hold' || n.kind === 'circle') {
      const R = n.radius || fw.loiterRadius, dir = n.dir || 1;
      if (dist > 2.5 * R) course = Math.atan2(ex, ez); // head for the centre
      else {
        const rx = ex / dist, rz = ez / dist;
        const tx = -rz * dir, tz = rx * dir; // along the circle
        const L = Math.max(0.6 * R, 2 * V);
        const vx = tx * L - rx * (dist - R), vz = tz * L - rz * (dist - R);
        course = Math.atan2(-vx, -vz);
        ff = (-dir * Math.max(V, 5) / R) * clamp(1 - Math.abs(dist - R) / R, 0, 1);
      }
    } else {
      const pr = n.prev || { x: nav.pos.x, z: nav.pos.z };
      const lx = n.x - pr.x, lz = n.z - pr.z;
      const len = Math.hypot(lx, lz);
      let ax = n.x, az = n.z;
      if (len > 1) {
        const ux = lx / len, uz = lz / len;
        const along = (nav.pos.x - pr.x) * ux + (nav.pos.z - pr.z) * uz;
        const ahead = along + Math.max(3 * V, 30);
        if (ahead < len) {
          ax = pr.x + ux * ahead;
          az = pr.z + uz * ahead;
        }
      }
      course = Math.atan2(-(ax - nav.pos.x), -(az - nav.pos.z));
    }
    return {
      roll: this.courseRoll(course, V, fw, ff),
      climb: clamp(0.3 * (n.y - this.tecs.hDem), -p.tecs.sinkMax, p.tecs.climbMax),
    };
  }

  // ---------- Return to launch ----------

  planRtl() {
    const d = this.d, p = d.v.ap;
    const dist = Math.hypot(this.home.x - d.nav.pos.x, this.home.z - d.nav.pos.z);
    const alt = Math.max(d.nav.pos.y, this.home.y + p.rtlAlt);
    if (d.v.wing && !d.onGround && (this.frame === 'fw' || dist > p.fw.rtlRadius * 2)) {
      return { phase: 'fw', alt: Math.max(d.nav.pos.y, this.home.y + p.fw.rtlAlt) };
    }
    return { phase: d.nav.pos.y < alt - 1 ? 'climb' : 'return', alt };
  }

  // Multirotor RTL: climb to the return altitude, fly home facing it, land
  rtlHover(dt, yaw) {
    const d = this.d, p = d.v.ap, r = this.rtl;
    const res = { vel: _w.set(0, 0, 0), climb: 0, yawRate: 0 };
    if (r.phase === 'fw') r.phase = 'return';
    if (r.phase === 'climb') {
      res.climb = p.z.climbMax;
      if (d.nav.pos.y >= r.alt - 0.5) r.phase = 'return';
      return res;
    }
    if (r.phase === 'return') {
      res.climb = clamp(r.alt - this.pos.hT, -p.z.sinkMax, p.z.climbMax);
      // The position target glides home on a braking curve
      const dx = this.home.x - this.pos.pT.x, dz = this.home.z - this.pos.pT.z;
      const dist = Math.hypot(dx, dz);
      const speed = Math.min(p.wpSpeed, sqrtController(dist, p.xy.posXYP, p.xy.accel * 0.5, dt));
      if (dist > 1e-3) res.vel.set((dx / dist) * speed, 0, (dz / dist) * speed);
      const toHome = Math.hypot(this.home.x - d.nav.pos.x, this.home.z - d.nav.pos.z);
      if (toHome > 5) res.yawRate = clamp(2 * wrapPi(Math.atan2(-dx, -dz) - yaw), -1.5, 1.5);
      if (dist < 0.3 && toHome < 1.5 && Math.hypot(d.nav.vel.x, d.nav.vel.z) < 0.7) {
        r.phase = 'land';
        this.msg('RTL: INIS');
      }
      return res;
    }
    // land: hold the home position, the vertical comes from landClimb
    res.climb = this.landClimb();
    return res;
  }

  // ---------- Tail-sitter ----------

  updateTailsitter(dt, input, s, out) {
    const d = this.d;
    const m = MODES[this.mode];
    const wantFw = this.rtl ? this.rtl.phase === 'fw' : m.nav ? this.navWantFw() : !!m.fw;
    if (!this.trans) {
      if (wantFw && this.frame === 'hover') {
        if (d.onGround) {
          // Wing modes need flying speed: take off in a hover mode first
          if (!this.groundWarned) this.msg('ONCE Q MODUNDA KALK', 'bad');
          this.groundWarned = true;
          this.landed = true;
          this.att.update(dt, d.v.ap.att, { roll: 0, pitch: 0, yawRate: 0 }, d.qEst, IDENT, out);
          return 0;
        }
        this.startTransition('fwd');
      } else if (!wantFw && this.frame === 'fw') this.startTransition('back');
    }
    if (this.trans) return this.transition(dt, input, s, out);
    if (this.frame === 'hover') return this.hover(dt, input, s, out);
    return this.wing(dt, input, s, out);
  }

  startTransition(dir) {
    const d = this.d;
    this.trans = { dir, t: 0, h0: d.nav.pos.y, e: 0 };
    this.resetAttitude();
    this.trans.e = this.att.pitch;
    this.att.roll = 0;
    this.pathI = 0;
    this.pos.resetZ(d.nav.pos.y);
    this.msg(dir === 'fwd' ? 'GECIS: UCAK MODUNA' : 'GECIS: HOVER MODUNA');
  }

  // Tail-sitter transitions, flown in the airplane frame with wings level:
  // forward = pitch the nose down at a fixed rate with climb power until the
  // wing flies; back = pitch up to vertical (the speed bleeds off in a zoom)
  // and catch the hover.
  transition(dt, input, s, out) {
    const d = this.d, p = d.v.ap, tr = this.trans, nav = d.nav;
    tr.t += dt;
    if (tr.dir === 'fwd') {
      const gammaDem = clamp(0.1 * (tr.h0 - nav.pos.y), -0.1, 0.15);
      const fwPitch = this.pathPitch(dt, gammaDem);
      tr.e = Math.max(tr.e - p.trans.fwdRate * dt, fwPitch);
      this.att.update(dt, p.attFw, { roll: 0, pitch: tr.e, yawRate: 0 }, d.qEst, TO_PLANE, out);
      const thr = Math.min(d.hoverThrottle(p.trans.fwdThrust), 0.95);
      if ((d.vbAir.y >= p.tecs.vMin && tr.e <= fwPitch + DEG) || tr.t > p.trans.timeout) {
        this.trans = null;
        this.frame = 'fw';
        this.resetAttitude();
        this.tecs.reset(tr.h0, d.vbAir.y, thr);
        this.msg('UCAK MODU', 'good');
      }
      return thr;
    }
    tr.e = Math.min(tr.e + p.trans.backRate * dt, 90 * DEG);
    this.att.update(dt, p.attFw, { roll: 0, pitch: tr.e, yawRate: 0 }, d.qEst, TO_PLANE, out);
    // Don't fight the zoom climb, but stop the aircraft sinking
    this.pos.hT = Math.max(this.pos.hT, nav.pos.y);
    const az = this.pos.updateZ(dt, p.z, nav.pos.y, nav.vel.y, 0);
    _u.set(0, 1, 0).applyQuaternion(d.qEst);
    const thr = d.hoverThrottle(Math.max(0, 1 + az / G) / Math.max(_u.y, 0.5));
    const hs = Math.hypot(nav.vel.x, nav.vel.z);
    if ((_u.y > Math.sin(75 * DEG) && hs < p.trans.backSpeed) || tr.t > p.trans.timeout) {
      this.trans = null;
      this.frame = 'hover';
      this.resetAttitude();
      this.pos.resetXY(nav.pos, nav.vel);
      this.pos.resetZ(nav.pos.y);
      this.landed = false;
      this.msg('HOVER MODU', 'good');
    }
    return thr;
  }

  // Angle of attack the wing needs to carry the weight at this airspeed. In a
  // bank the wing must also pull the turn (load factor 1 / cos(bank)).
  aoaTrim() {
    const d = this.d;
    const wb = d.wingBlend();
    const air = Math.max(d.vbAir.y, 1);
    const upY = _u.set(0, 0, 1).applyQuaternion(d.qEst).y; // top of the wing
    const load = 1 / clamp(upY, 0.5, 1);
    const clNeeded = (load * d.mass * G) / (0.5 * RHO * air * air * d.v.wing.area);
    return clamp(clNeeded / 5, 0, 0.2) * load * wb;
  }

  // Pitch attitude that flies flight-path angle gammaDem: the wing's angle of
  // attack plus a correction from the measured path (with an integrator).
  pathPitch(dt, gammaDem) {
    const d = this.d, nav = d.nav;
    const wb = d.wingBlend();
    let corr = 0;
    const vLen = nav.vel.length();
    if (wb > 0.5 && vLen > 5) {
      const err = gammaDem - Math.asin(clamp(nav.vel.y / vLen, -1, 1));
      this.pathI = clamp(this.pathI + err * 1.5 * dt, -0.1, 0.1);
      corr = clamp(1.5 * err + this.pathI, -0.15, 0.15) * wb;
    } else this.pathI = 0;
    return Math.min(gammaDem + this.aoaTrim() + corr, 90 * DEG);
  }

  // Wing-borne flight: FBWA / FBWB / CRUISE / RTL (return leg)
  wing(dt, input, s, out) {
    const d = this.d, p = d.v.ap, fw = p.fw, nav = d.nav, m = MODES[this.mode];
    _q.copy(d.qEst).multiply(TO_PLANE);
    eulerOf(_q, _e, bodyYaw(d.qEst));
    const V = d.vbAir.y;
    let roll = input.roll * fw.rollLim;
    let pitch, thr;

    if (this.mode === 'fbwa') {
      pitch = -input.pitch * fw.pitchLim + this.aoaTrim();
      thr = input.throttle;
      this.tecs.reset(nav.pos.y, Math.max(V, 0), thr);
    } else {
      if (this.vTarget == null) this.vTarget = s.vtolSpeed / 3.6;
      let climb = 0;
      let vTarget;
      if (this.rtl) {
        // Fly home on the wing at the return altitude, then hover the last bit
        const dx = this.home.x - nav.pos.x, dz = this.home.z - nav.pos.z;
        const dist = Math.hypot(dx, dz);
        roll = this.courseRoll(Math.atan2(-dx, -dz), V, fw);
        climb = clamp(0.3 * (this.rtl.alt - this.tecs.hDem), -p.tecs.sinkMax, p.tecs.climbMax);
        vTarget = s.vtolSpeed / 3.6;
        if (dist < fw.rtlRadius) this.rtl.phase = 'return';
      } else if (m.nav) {
        const r = this.navWing(V, fw, p);
        roll = r.roll;
        climb = r.climb;
        vTarget = this.airspeedTarget(s);
      } else {
        // W / S: target airspeed up / down; pitch stick: climb / descend
        const c = input.climb || 0;
        if (Math.abs(c) > 0.05) this.vTarget += c * fw.speedRate * dt;
        this.vTarget = clamp(this.vTarget, p.tecs.vMin, p.tecs.vMax);
        vTarget = this.vTarget;
        if (Math.abs(input.pitch) > 0.05) climb = -input.pitch * (input.pitch < 0 ? p.tecs.climbMax : p.tecs.sinkMax);
        if (this.mode === 'cruise') roll = this.cruiseRoll(dt, input, V, fw);
      }
      this.tecs.update(dt, p.tecs, { h: nav.pos.y, hdot: nav.vel.y, v: V, acc: this.pathAccel() }, climb, vTarget);
      pitch = this.pathPitch(dt, this.tecs.gamma);
      thr = this.tecs.throttle;
    }

    this.att.update(dt, p.attFw, { roll, pitch, yaw: _e.yaw }, d.qEst, TO_PLANE, out);
    // Coordinated turn: the heading follows the bank (r = g tan(bank) / V)
    const wb = d.wingBlend();
    const turn = ((G * Math.tan(clamp(_e.roll, -1.3, 1.3))) / Math.max(V, 8)) * wb;
    _w.set(0, -turn, 0).applyQuaternion(_qi.copy(d.qEst).invert());
    out.add(_w);
    // Rudder: pilot yaw, and steering the nose into the airflow (no sideslip)
    const beta = Math.atan2(d.vbAir.x, Math.abs(d.vbAir.y) + 1);
    out.z -= d.v.weathervane * beta * wb + this.pilotYawRate(input, s, p.attFw.maxRate);
    return thr;
  }

  // Bank angle that turns onto a ground course (rad); ff = turn rate the
  // path itself needs (circling), rad/s, + = to the left
  courseRoll(course, V, fw, ff = 0) {
    const v = this.d.nav.vel;
    const now = Math.atan2(-v.x, -v.z);
    const lim = 0.35 + Math.abs(ff);
    const turnRate = clamp(ff + fw.kCourse * wrapPi(course - now), -lim, lim);
    return clamp(-Math.atan((turnRate * Math.max(V, 5)) / G), -fw.rollLim, fw.rollLim);
  }

  // CRUISE: roll stick banks; centred, the current ground course is locked
  cruiseRoll(dt, input, V, fw) {
    const v = this.d.nav.vel;
    if (Math.abs(input.roll) > 0.05) {
      this.course = null;
      this.rollIdle = 0;
      return input.roll * fw.rollLim;
    }
    this.rollIdle += dt;
    if (this.course == null) {
      if (this.rollIdle < 0.5) return 0;
      this.course = Math.atan2(-v.x, -v.z);
    }
    return this.courseRoll(this.course, V, fw);
  }
}
