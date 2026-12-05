import * as THREE from 'three';
import { encode, Parser, MSG } from './protocol.js';
import { toGeo, toLocal, toAmsl, fromAmsl } from './geo.js';
import { paramList, setParam } from './params.js';
import { MODES } from '../autopilot/autopilot.js';
import { eulerOf, bodyYaw } from '../autopilot/attitude.js';
import { wrapPi } from '../autopilot/control.js';

// The simulated vehicle as an ArduPilot autopilot on a MAVLink link: what a
// ground station (Mission Planner, QGroundControl, MAVProxy) sees and can
// command. Transport-agnostic: bytes go out through `this.out(bytes)` and
// come in through `receive(bytes)` (see link.js for the browser socket).
//
// hooks: { drone, settings,
//   canCommand(): bool          the sim is running (not in a menu / paused)
//   arm(): error | null         same pre-arm checks as the keyboard
//   disarm(force): error | null
//   setMode(id): error | null
//   flash(text, cls) }          on-screen message

const SYSID = 1, COMPID = 1;

// ArduPilot custom_mode numbers
const COPTER_MODES = { stabilize: 0, acro: 1, althold: 2, auto: 3, guided: 4, loiter: 5, rtl: 6, land: 9 };
const PLANE_MODES = {
  fbwa: 5, fbwb: 6, cruise: 7, auto: 10, rtl: 11, guided: 15,
  qstabilize: 17, qhover: 18, qloiter: 19, qland: 20, acro: 23,
};
const PLANE_EXTRA = { 21: 'rtl' }; // QRTL: our RTL also comes home in hover

const RESULT = { ACCEPTED: 0, TEMPORARILY_REJECTED: 1, DENIED: 2, UNSUPPORTED: 3, FAILED: 4 };
const MISSION = { ACCEPTED: 0, ERROR: 1, UNSUPPORTED: 3, INVALID_SEQUENCE: 13, DENIED: 14 };
const SEVERITY = { CRITICAL: 2, ERROR: 3, WARNING: 4, NOTICE: 5, INFO: 6 };

// MAV_SYS_STATUS_SENSOR bits: gyro, accel, mag, baro, GPS, rate / attitude /
// yaw / altitude / position control, motor outputs, AHRS, battery, pre-arm
const SENSORS = 1 | 2 | 4 | 8 | 32 | 1024 | 2048 | 4096 | 8192 | 16384 | 32768 | 2097152 | 33554432 | 268435456;

// Telemetry streams: message, period (ms)
const STREAMS = [
  ['HEARTBEAT', 1000],
  ['SYS_STATUS', 1000],
  ['SYSTEM_TIME', 1000],
  ['ATTITUDE', 100],
  ['GLOBAL_POSITION_INT', 200],
  ['GPS_RAW_INT', 500],
  ['VFR_HUD', 200],
  ['NAV_CONTROLLER_OUTPUT', 500],
  ['MISSION_CURRENT', 1000],
  ['SERVO_OUTPUT_RAW', 500],
  ['EKF_STATUS_REPORT', 1000],
  ['HOME_POSITION', 5000],
];

const _q = new THREE.Quaternion();
const _qi = new THREE.Quaternion();
const _w = new THREE.Vector3();
const _e = { yaw: 0, pitch: 0, roll: 0 };
const _g = {};
const _l = {};
const deg7 = (v) => Math.round(v * 1e7);
const cdeg = (rad) => Math.round((((rad * 18000) / Math.PI) % 36000 + 36000) % 36000);
const ascii = (s) => String(s).replace(/—/g, '-').normalize('NFD').replace(/[^\x20-\x7e]/g, '');

export class MavlinkVehicle {
  constructor(hooks) {
    this.h = hooks;
    this.out = () => {};
    this.seq = 0;
    this.t0 = performance.now();
    this.parser = new Parser((m) => this.handle(m));
    this.next = new Map(); // stream -> next send time
    this.lastGcs = -Infinity;
    this.gcsSys = 255;
    this.gcsComp = 190;
    this.paramQueue = [];
    this.upload = null; // mission upload in progress
    this.raw = []; // the mission as the ground station sent it (MAV items)
  }

  get drone() {
    return this.h.drone;
  }

  get ap() {
    return this.h.drone.ap;
  }

  // A ground station has been heard from in the last few seconds
  gcsActive(now = performance.now()) {
    return now - this.lastGcs < 3500;
  }

  // ---------- Sending ----------

  send(name, fields) {
    this.out(encode(name, fields, this.seq++ & 0xff, SYSID, COMPID));
  }

  text(msg, severity = SEVERITY.INFO) {
    this.send('STATUSTEXT', { severity, text: ascii(msg).slice(0, 50) });
  }

  ack(command, result) {
    this.send('COMMAND_ACK', { command, result, target_system: this.gcsSys, target_component: this.gcsComp });
  }

  missionAck(type, missionType = 0) {
    this.send('MISSION_ACK', { target_system: this.gcsSys, target_component: this.gcsComp, type, mission_type: missionType });
  }

  // Called every frame
  update(now = performance.now()) {
    for (const [name, period] of STREAMS) {
      const due = this.next.get(name) ?? 0;
      if (now < due) continue;
      this.next.set(name, now + period);
      this.sendTelemetry(name, now);
    }
    // Parameter list: a few per frame so the link isn't flooded
    for (let i = 0; i < 25 && this.paramQueue.length; i++) this.sendParam(this.paramQueue.shift());
    // Mission upload: ask again if an item didn't come
    const u = this.upload;
    if (u && now - u.asked > 1500) {
      if (++u.retries > 5) {
        this.upload = null;
        this.missionAck(MISSION.ERROR, u.type);
        this.text('Mission upload timed out', SEVERITY.WARNING);
      } else this.requestItem(u, now);
    }
  }

  modeNumber() {
    const d = this.drone;
    const id = this.ap.active ? this.ap.mode : d.mode;
    return (d.v.wing ? PLANE_MODES : COPTER_MODES)[id] ?? 0;
  }

  modeFromNumber(n) {
    const table = this.drone.v.wing ? PLANE_MODES : COPTER_MODES;
    for (const [id, num] of Object.entries(table)) if (num === n) return id;
    return this.drone.v.wing ? PLANE_EXTRA[n] ?? null : null;
  }

  // Vehicle attitude as ArduPilot reports it (NED: yaw clockwise from north)
  attitude() {
    const d = this.drone, off = this.ap.attitudeFrame();
    _q.copy(d.qEst).multiply(off);
    eulerOf(_q, _e, bodyYaw(d.qEst));
    _w.copy(d.gyro).applyQuaternion(_qi.copy(off).invert());
    return { roll: _e.roll, pitch: _e.pitch, yaw: wrapPi(-_e.yaw), p: -_w.z, q: _w.x, r: -_w.y };
  }

  sendTelemetry(name, now) {
    const d = this.drone, ap = this.ap, nav = d.nav;
    const boot = Math.round(now - this.t0);
    const armed = d.armed && !d.crashed;
    switch (name) {
      case 'HEARTBEAT': {
        const m = MODES[ap.active ? ap.mode : d.mode] || {};
        let base = 1 | 64 | 16; // custom mode, manual input, stabilise
        if (armed) base |= 128;
        if (m.nav) base |= 8;
        if (ap.mode === 'auto' && ap.active) base |= 4;
        this.send('HEARTBEAT', {
          type: d.v.wing ? 1 : 2, // ArduPlane QuadPlane reports FIXED_WING; quad = QUADROTOR
          autopilot: 3, // ArduPilot
          base_mode: base,
          custom_mode: this.modeNumber(),
          system_status: d.crashed ? 5 : armed ? 4 : 3, // critical / active / standby
          mavlink_version: 3,
        });
        break;
      }
      case 'SYS_STATUS':
        this.send('SYS_STATUS', {
          onboard_control_sensors_present: SENSORS,
          onboard_control_sensors_enabled: SENSORS,
          onboard_control_sensors_health: d.crashed ? SENSORS & ~32768 : SENSORS,
          load: 150,
          voltage_battery: d.voltage() * 1000,
          current_battery: d.current * 100,
          battery_remaining: d.battery * 100,
        });
        break;
      case 'SYSTEM_TIME':
        this.send('SYSTEM_TIME', { time_unix_usec: Date.now() * 1000, time_boot_ms: boot });
        break;
      case 'ATTITUDE': {
        const a = this.attitude();
        this.send('ATTITUDE', { time_boot_ms: boot, roll: a.roll, pitch: a.pitch, yaw: a.yaw, rollspeed: a.p, pitchspeed: a.q, yawspeed: a.r });
        break;
      }
      case 'GLOBAL_POSITION_INT': {
        toGeo(nav.pos.x, nav.pos.z, _g);
        this.send('GLOBAL_POSITION_INT', {
          time_boot_ms: boot,
          lat: deg7(_g.lat),
          lon: deg7(_g.lon),
          alt: toAmsl(nav.pos.y) * 1000,
          relative_alt: (nav.pos.y - ap.homePos().y) * 1000,
          vx: -nav.vel.z * 100,
          vy: nav.vel.x * 100,
          vz: -nav.vel.y * 100,
          hdg: cdeg(this.attitude().yaw),
        });
        break;
      }
      case 'GPS_RAW_INT': {
        toGeo(nav.pos.x, nav.pos.z, _g);
        const gs = Math.hypot(nav.vel.x, nav.vel.z);
        this.send('GPS_RAW_INT', {
          time_usec: Math.round(now * 1000),
          fix_type: 3,
          lat: deg7(_g.lat),
          lon: deg7(_g.lon),
          alt: toAmsl(nav.pos.y) * 1000,
          eph: 70,
          epv: 110,
          vel: gs * 100,
          cog: gs > 0.5 ? cdeg(Math.atan2(nav.vel.x, -nav.vel.z)) : 0,
          satellites_visible: 16,
        });
        break;
      }
      case 'VFR_HUD': {
        const gs = Math.hypot(nav.vel.x, nav.vel.z);
        const wingFlight = d.v.wing && ap.frame === 'fw';
        this.send('VFR_HUD', {
          airspeed: wingFlight ? Math.max(d.vbAir.y, 0) : d.airspeed,
          groundspeed: gs,
          heading: Math.round(cdeg(this.attitude().yaw) / 100) % 360,
          throttle: armed ? ap.collective * 100 : 0,
          alt: toAmsl(nav.pos.y),
          climb: nav.vel.y,
        });
        break;
      }
      case 'NAV_CONTROLLER_OUTPUT': {
        const t = ap.active ? ap.navT : null;
        const target = t || (ap.rtl ? { x: ap.home.x, z: ap.home.z, y: ap.rtl.alt } : null);
        if (!target) break;
        const dx = target.x - nav.pos.x, dz = target.z - nav.pos.z;
        const brg = Math.round(cdeg(Math.atan2(dx, -dz)) / 100);
        const a = this.attitude();
        this.send('NAV_CONTROLLER_OUTPUT', {
          nav_roll: (a.roll * 180) / Math.PI,
          nav_pitch: (a.pitch * 180) / Math.PI,
          nav_bearing: brg,
          target_bearing: brg,
          wp_dist: Math.hypot(dx, dz),
          alt_error: target.y - nav.pos.y,
          aspd_error: 0,
          xtrack_error: 0,
        });
        break;
      }
      case 'MISSION_CURRENT': {
        const ms = ap.mission;
        const n = this.raw.length;
        this.send('MISSION_CURRENT', {
          seq: ms.idx,
          total: Math.max(n - 1, 0),
          mission_state: n < 2 ? 1 : ms.done ? 5 : ap.mode === 'auto' && ap.active ? 3 : ms.idx > 0 ? 4 : 2,
          mission_mode: ap.mode === 'auto' && ap.active ? 1 : 0,
        });
        break;
      }
      case 'SERVO_OUTPUT_RAW': {
        const pwm = d.motors.map((m) => (armed ? 1000 + 1000 * m.m : 1000));
        this.send('SERVO_OUTPUT_RAW', {
          time_usec: Math.round(now * 1000) % 4294967295,
          port: 0,
          servo1_raw: pwm[0],
          servo2_raw: pwm[1],
          servo3_raw: pwm[2],
          servo4_raw: pwm[3],
        });
        break;
      }
      case 'EKF_STATUS_REPORT':
        this.send('EKF_STATUS_REPORT', {
          flags: 1 | 2 | 4 | 8 | 16 | 32 | 64 | 256 | 512,
          velocity_variance: 0.05,
          pos_horiz_variance: 0.05,
          pos_vert_variance: 0.05,
          compass_variance: 0.02,
          terrain_alt_variance: 0,
        });
        break;
      case 'HOME_POSITION': {
        const h = ap.homePos();
        toGeo(h.x, h.z, _g);
        this.send('HOME_POSITION', {
          latitude: deg7(_g.lat),
          longitude: deg7(_g.lon),
          altitude: toAmsl(h.y) * 1000,
          q: [1, 0, 0, 0],
        });
        break;
      }
      case 'AUTOPILOT_VERSION':
        this.send('AUTOPILOT_VERSION', {
          // MISSION_FLOAT | PARAM_FLOAT | MISSION_INT | COMMAND_INT |
          // SET_POSITION_TARGET_GLOBAL_INT | MAVLINK2
          capabilities: 1 | 2 | 4 | 8 | 256 | 8192,
          flight_sw_version: (4 << 24) | (5 << 16) | (0 << 8) | 255,
          flight_custom_version: [0x66, 0x70, 0x76, 0x73, 0x69, 0x6d, 0, 0], // "fpvsim"
        });
        break;
    }
  }

  // ---------- Receiving ----------

  receive(bytes) {
    this.parser.push(bytes);
  }

  forUs(f) {
    return f.target_system == null || f.target_system === 0 || f.target_system === SYSID;
  }

  handle(m) {
    const f = m.fields;
    if (m.name === 'HEARTBEAT') {
      if (f.type === 6 || m.sysid >= 200) {
        // MAV_TYPE_GCS
        const was = this.gcsActive();
        this.lastGcs = performance.now();
        this.gcsSys = m.sysid;
        this.gcsComp = m.compid;
        if (!was) {
          this.h.flash?.('GCS BAGLANDI', 'good');
          this.text(`FPV Sim ${this.drone.v.wing ? 'ArduPlane QuadPlane' : 'ArduCopter'} uyumlu`);
        }
      }
      return;
    }
    if (!this.forUs(f)) return;
    switch (m.name) {
      case 'PARAM_REQUEST_LIST':
        this.paramQueue = paramList(this.drone).map((_, i) => i);
        break;
      case 'PARAM_REQUEST_READ': {
        const list = paramList(this.drone);
        const i = f.param_index >= 0 ? f.param_index : list.findIndex((p) => p.name === f.param_id);
        if (i >= 0 && i < list.length) this.sendParam(i);
        break;
      }
      case 'PARAM_SET': {
        const list = paramList(this.drone);
        const i = list.findIndex((p) => p.name === f.param_id);
        if (i < 0) {
          this.text(`Unknown parameter ${f.param_id}`, SEVERITY.WARNING);
          break;
        }
        if (!setParam(list[i], this.ctx(), f.param_value)) this.text(`${f.param_id}: not set`, SEVERITY.WARNING);
        this.sendParam(i);
        break;
      }
      case 'COMMAND_LONG':
        this.command({
          command: f.command,
          p: [f.param1, f.param2, f.param3, f.param4, f.param5, f.param6, f.param7],
          lat: f.param5,
          lon: f.param6,
          alt: f.param7,
          frame: 3, // COMMAND_LONG positions: relative altitude
        });
        break;
      case 'COMMAND_INT':
        this.command({
          command: f.command,
          p: [f.param1, f.param2, f.param3, f.param4, f.x, f.y, f.z],
          lat: f.x / 1e7,
          lon: f.y / 1e7,
          alt: f.z,
          frame: f.frame,
        });
        break;
      case 'SET_MODE':
        this.ack(11, this.changeMode(f.custom_mode));
        break;
      case 'MISSION_COUNT':
        this.startUpload(f.count, f.mission_type || 0);
        break;
      case 'MISSION_ITEM':
      case 'MISSION_ITEM_INT':
        this.missionItem(f, m.name === 'MISSION_ITEM_INT');
        break;
      case 'MISSION_REQUEST_LIST': {
        const type = f.mission_type || 0;
        this.send('MISSION_COUNT', {
          target_system: this.gcsSys,
          target_component: this.gcsComp,
          count: type === 0 ? Math.max(this.raw.length, 1) : 0,
          mission_type: type,
        });
        break;
      }
      case 'MISSION_REQUEST':
      case 'MISSION_REQUEST_INT':
        if ((f.mission_type || 0) === 0) this.sendItem(f.seq, m.name === 'MISSION_REQUEST_INT');
        break;
      case 'MISSION_CLEAR_ALL':
        if ((f.mission_type || 0) === 0) this.setMission([]);
        this.missionAck(MISSION.ACCEPTED, f.mission_type || 0);
        break;
      case 'MISSION_SET_CURRENT':
        this.setCurrent(f.seq);
        break;
      case 'SET_POSITION_TARGET_GLOBAL_INT':
        // Position targets only (velocity / acceleration targets ignored)
        if ((f.type_mask & 7) === 0) {
          const err = this.flyTo(f.lat_int / 1e7, f.lon_int / 1e7, f.alt, f.coordinate_frame);
          if (err) this.text(err, SEVERITY.WARNING);
        }
        break;
    }
  }

  ctx() {
    return { drone: this.drone, settings: this.h.settings };
  }

  sendParam(i) {
    const list = paramList(this.drone);
    const p = list[i];
    if (!p) return;
    this.send('PARAM_VALUE', {
      param_id: p.name,
      param_value: p.get(this.ctx()),
      param_type: 9, // REAL32
      param_count: list.length,
      param_index: i,
    });
  }

  // ---------- Commands ----------

  changeMode(num) {
    const id = this.modeFromNumber(Math.round(num));
    if (!id) {
      this.text('Mode not supported in the sim', SEVERITY.WARNING);
      return RESULT.UNSUPPORTED;
    }
    if (!this.h.canCommand()) return RESULT.TEMPORARILY_REJECTED;
    if (id === 'auto' && this.raw.length < 2) {
      this.text('Mode change to AUTO failed: no mission', SEVERITY.WARNING);
      return RESULT.FAILED;
    }
    const err = this.h.setMode(id);
    if (err) {
      this.text(err, SEVERITY.WARNING);
      return RESULT.FAILED;
    }
    return RESULT.ACCEPTED;
  }

  command(c) {
    const run = (fn) => {
      if (!this.h.canCommand()) return this.ack(c.command, RESULT.TEMPORARILY_REJECTED);
      const err = fn();
      if (err) this.text(err, SEVERITY.WARNING);
      this.ack(c.command, err ? RESULT.FAILED : RESULT.ACCEPTED);
    };
    const d = this.drone, ap = this.ap, p = c.p;
    switch (c.command) {
      case 400: // COMPONENT_ARM_DISARM
        return run(() => {
          if (p[0] >= 0.5) {
            const err = this.h.arm();
            return err ? `PreArm: ${err}` : null;
          }
          return this.h.disarm(Math.round(p[1]) === 21196);
        });
      case 176: // DO_SET_MODE
        return this.ack(c.command, this.changeMode(p[1]));
      case 22: // NAV_TAKEOFF
      case 84: // NAV_VTOL_TAKEOFF
        return run(() => {
          if (d.mode !== 'guided') {
            const err = this.h.setMode('guided');
            if (err) return err;
          }
          return ap.takeoff(c.alt > 0 ? c.alt : p[6]);
        });
      case 20: // NAV_RETURN_TO_LAUNCH
        return run(() => this.h.setMode('rtl'));
      case 21: // NAV_LAND
      case 85: // NAV_VTOL_LAND
        return run(() => this.h.setMode(d.v.wing ? 'qland' : 'land'));
      case 300: // MISSION_START
        return run(() => {
          if (this.raw.length < 2) return 'No mission';
          if (p[0] >= 1) ap.mission.setCurrent(Math.round(p[0]), false);
          return this.h.setMode('auto');
        });
      case 178: // DO_CHANGE_SPEED
        return run(() => {
          const v = p[1];
          if (!(v > 0)) return null;
          if (ap.mode === 'guided') ap.guidedSpeed = v;
          else if (d.v.wing && Math.round(p[0]) !== 1) ap.mission.airspeed = v;
          else ap.mission.speed = v;
          return null;
        });
      case 179: // DO_SET_HOME
        return run(() => {
          if (Math.round(p[0]) === 1) ap.home.copy(d.nav.pos);
          else {
            toLocal(c.lat, c.lon, _l);
            ap.home.set(_l.x, fromAmsl(c.alt), _l.z);
          }
          ap.homeSet = true;
          this.sendTelemetry('HOME_POSITION', performance.now());
          return null;
        });
      case 192: // DO_REPOSITION (QGroundControl "go to location")
        return run(() => this.flyTo(c.lat, c.lon, c.alt, c.frame === 3 || c.frame === 6 ? 3 : c.frame));
      case 224: // DO_SET_MISSION_CURRENT
        return run(() => (this.setCurrent(Math.round(p[0])) ? null : 'Bad mission item'));
      case 3000: // DO_VTOL_TRANSITION: 3 = hover, 4 = wing
        return run(() => {
          if (!d.v.wing) return 'Not a VTOL';
          const toFw = Math.round(p[0]) === 4;
          const pair = { qstabilize: 'fbwa', qhover: 'fbwb', qloiter: 'cruise', fbwa: 'qstabilize', fbwb: 'qhover', cruise: 'qloiter' };
          const fwMode = !!MODES[d.mode]?.fw;
          if (fwMode === toFw) return null;
          if (!pair[d.mode]) return 'Transition: not in this mode';
          return this.h.setMode(pair[d.mode]);
        });
      case 512: {
        // REQUEST_MESSAGE
        const def = MSG.byId[Math.round(p[0])];
        const ok = def && (def.name === 'AUTOPILOT_VERSION' || STREAMS.some(([n]) => n === def.name));
        if (ok) this.sendTelemetry(def.name, performance.now());
        return this.ack(c.command, ok ? RESULT.ACCEPTED : RESULT.UNSUPPORTED);
      }
      case 520: // REQUEST_AUTOPILOT_CAPABILITIES
        this.sendTelemetry('AUTOPILOT_VERSION', performance.now());
        return this.ack(c.command, RESULT.ACCEPTED);
      case 410: // GET_HOME_POSITION
        this.sendTelemetry('HOME_POSITION', performance.now());
        return this.ack(c.command, RESULT.ACCEPTED);
      case 511: // SET_MESSAGE_INTERVAL: fixed rates here
        return this.ack(c.command, RESULT.ACCEPTED);
      default:
        return this.ack(c.command, RESULT.UNSUPPORTED);
    }
  }

  // Altitude in a MAV_FRAME -> metres above home
  relAlt(alt, frame) {
    if (frame === 0 || frame === 5) return fromAmsl(alt) - this.ap.homePos().y; // AMSL
    return alt; // relative to home (3, 6) or terrain (10, 11): flat ground here
  }

  // GUIDED "fly to here" (switches to GUIDED as Mission Planner expects)
  flyTo(lat, lon, alt, frame) {
    if (!this.h.canCommand()) return 'Sim paused';
    const d = this.drone, ap = this.ap;
    if (d.mode !== 'guided') {
      const err = this.h.setMode('guided');
      if (err) return err;
    }
    toLocal(lat, lon, _l);
    const h = ap.homePos();
    let rel = this.relAlt(alt, frame);
    if (!(rel > 0)) rel = d.nav.pos.y - h.y; // no height given: keep this one
    const err = ap.setGuidedTarget(_l.x, _l.z, h.y + rel);
    return err ? `Guided: ${err}` : null;
  }

  setCurrent(seq) {
    const ap = this.ap;
    const ok = ap.mission.setCurrent(seq, ap.mode === 'auto' && ap.active);
    if (ok) this.sendTelemetry('MISSION_CURRENT', performance.now());
    return ok;
  }

  // ---------- Mission upload / download ----------

  startUpload(count, type) {
    if (count === 0) {
      if (type === 0) this.setMission([]);
      this.missionAck(MISSION.ACCEPTED, type);
      return;
    }
    this.upload = { count, type, items: [], asked: 0, retries: 0 };
    this.requestItem(this.upload, performance.now());
  }

  requestItem(u, now) {
    u.asked = now;
    this.send('MISSION_REQUEST_INT', {
      target_system: this.gcsSys,
      target_component: this.gcsComp,
      seq: u.items.length,
      mission_type: u.type,
    });
  }

  missionItem(f, isInt) {
    const lat = isInt ? f.x / 1e7 : f.x, lon = isInt ? f.y / 1e7 : f.y;
    // Mission Planner's "fly to here" (2) / "change altitude" (3)
    if (f.current === 2 || f.current === 3) {
      let err;
      if (f.current === 2) err = this.flyTo(lat, lon, f.z, f.frame);
      else {
        const rel = this.relAlt(f.z, f.frame);
        err = this.h.canCommand() ? this.ap.setGuidedAlt(this.ap.homePos().y + rel) : 'Sim paused';
      }
      if (err) this.text(err, SEVERITY.WARNING);
      this.missionAck(err ? MISSION.DENIED : MISSION.ACCEPTED, f.mission_type || 0);
      return;
    }
    const u = this.upload;
    if (!u || (f.mission_type || 0) !== u.type) return;
    if (f.seq !== u.items.length) {
      // Out of order (a retry crossed with our request): ask for the right one
      this.requestItem(u, performance.now());
      return;
    }
    u.items.push({
      seq: f.seq,
      frame: f.frame,
      command: f.command,
      autocontinue: f.autocontinue,
      param1: f.param1,
      param2: f.param2,
      param3: f.param3,
      param4: f.param4,
      lat,
      lon,
      alt: f.z,
    });
    u.retries = 0;
    if (u.items.length < u.count) {
      this.requestItem(u, performance.now());
      return;
    }
    this.upload = null;
    if (u.type === 0) {
      this.setMission(u.items);
      this.text(`Flight plan received: ${u.count - 1} items`);
      this.h.flash?.(`GOREV YUKLENDI: ${u.count - 1} ADIM`, 'good');
    }
    this.missionAck(MISSION.ACCEPTED, u.type); // fence / rally points: accepted, not used
  }

  // Hands the mission to the autopilot in world coordinates
  setMission(items) {
    this.raw = items;
    const ap = this.ap, ms = ap.mission;
    const idx = ms.idx;
    ms.setItems(
      items.map((it) => {
        const hasPos = it.lat !== 0 || it.lon !== 0;
        toLocal(it.lat, it.lon, _l);
        return {
          cmd: it.command,
          p1: it.param1,
          p2: it.param2,
          p3: it.param3,
          p4: it.param4,
          x: hasPos ? _l.x : 0,
          z: hasPos ? _l.z : 0,
          alt: this.relAlt(it.alt, it.frame),
          hasPos,
        };
      }),
    );
    // Changed while flying it: carry on from the same item
    if (ap.mode === 'auto' && ap.active && this.drone.armed) {
      ms.idx = Math.min(Math.max(idx, 1), items.length - 1);
      if (!ms.begin()) this.h.setMode(this.drone.v.wing ? 'qloiter' : 'loiter');
    }
  }

  sendItem(seq, asInt) {
    const ap = this.ap;
    let it = this.raw[seq];
    if (seq === 0) {
      // Item 0 is always the current home
      const h = ap.homePos();
      toGeo(h.x, h.z, _g);
      it = { frame: 0, command: 16, autocontinue: 1, param1: 0, param2: 0, param3: 0, param4: 0, lat: _g.lat, lon: _g.lon, alt: toAmsl(h.y) };
    }
    if (!it) return;
    const fields = {
      target_system: this.gcsSys,
      target_component: this.gcsComp,
      seq,
      frame: it.frame,
      command: it.command,
      current: seq === ap.mission.idx ? 1 : 0,
      autocontinue: it.autocontinue ?? 1,
      param1: it.param1,
      param2: it.param2,
      param3: it.param3,
      param4: it.param4,
      x: asInt ? deg7(it.lat) : it.lat,
      y: asInt ? deg7(it.lon) : it.lon,
      z: it.alt,
      mission_type: 0,
    };
    this.send(asInt ? 'MISSION_ITEM_INT' : 'MISSION_ITEM', fields);
  }

  // ---------- Events from the simulation ----------

  onEvent(ev) {
    if (ev.type === 'ap') this.text(ev.text, ev.cls === 'bad' ? SEVERITY.WARNING : SEVERITY.INFO);
    else if (ev.type === 'crash') this.text('CRASH', SEVERITY.CRITICAL);
    else if (ev.type === 'damage') this.text(`Motor ${ev.motor + 1} damaged`, SEVERITY.ERROR);
    else if (ev.type === 'mission') {
      if (ev.kind === 'reached') this.send('MISSION_ITEM_REACHED', { seq: ev.seq });
      this.sendTelemetry('MISSION_CURRENT', performance.now());
    }
  }
}
