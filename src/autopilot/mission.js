import { clamp } from './control.js';

// AUTO mode: runs a mission the way ArduPilot does. Items are MAV_CMD
// commands already converted to the local frame by the ground-station link:
//   { cmd, p1, p2, p3, p4, x, z (world m), alt (m above home), hasPos }
// Item 0 is home and is never flown. NAV commands are flown one after the
// other; the DO commands between them run as soon as they are reached.
//
// Each step `update()` hands the autopilot a navigation target:
//   { kind: 'goto' | 'loiter' | 'circle' | 'hold' | 'takeoff' | 'land',
//     x, z, y (world height), radius, dir (+1 clockwise from above), stop,
//     fw (tail-sitter: fly it on the wing), prev: { x, z } (leg start) }

export const CMD = {
  WAYPOINT: 16,
  LOITER_UNLIM: 17,
  LOITER_TURNS: 18,
  LOITER_TIME: 19,
  RTL: 20,
  LAND: 21,
  TAKEOFF: 22,
  SPLINE_WAYPOINT: 82,
  VTOL_TAKEOFF: 84,
  VTOL_LAND: 85,
  DELAY: 93,
  DO_JUMP: 177,
  DO_CHANGE_SPEED: 178,
  DO_SET_HOME: 179,
  DO_VTOL_TRANSITION: 3000,
};
const NAV = new Set([16, 17, 18, 19, 20, 21, 22, 82, 84, 85, 93]);
export const isNavCmd = (cmd) => NAV.has(cmd);

const NAMES = {
  16: 'WP', 17: 'LOITER', 18: 'LOITER TURNS', 19: 'LOITER TIME', 20: 'RTL', 21: 'LAND',
  22: 'TAKEOFF', 82: 'WP', 84: 'VTOL TAKEOFF', 85: 'VTOL LAND', 93: 'DELAY',
};

export class MissionRunner {
  constructor(ap) {
    this.ap = ap;
    this.items = [];
    this.idx = 0; // current NAV item (0 = not started)
    this.done = false;
    this.cur = null;
    this.speed = null; // DO_CHANGE_SPEED: ground speed (hover), m/s
    this.airspeed = null; // DO_CHANGE_SPEED: airspeed (wing), m/s
  }

  get count() {
    return this.items.length;
  }

  setItems(items) {
    this.items = items;
    this.idx = 0;
    this.done = false;
    this.cur = null;
  }

  label() {
    if (this.done) return 'BITTI';
    return this.cur ? `${this.idx} ${NAMES[this.cur.cmd] || ''}` : '';
  }

  // Entering AUTO: carry on with the current command, or start over
  begin() {
    if (this.items.length < 2) return false;
    if (this.done || this.idx < 1 || this.idx >= this.items.length) this.idx = 1;
    this.done = false;
    this.jumps = new Map();
    this.vtolHover = false;
    this.speed = this.airspeed = null;
    this.hold = null;
    this.advance(this.idx);
    return true;
  }

  // MISSION_SET_CURRENT: jump there now (in AUTO) or start there next time
  setCurrent(seq, inAuto) {
    if (seq < 0 || seq >= this.items.length) return false;
    this.done = false;
    this.idx = Math.max(seq, 1);
    if (inAuto) this.advance(this.idx);
    else this.event('current', this.idx);
    return true;
  }

  event(kind, seq) {
    this.ap.d.events.push({ type: 'mission', kind, seq });
  }

  // Runs the DO commands from item i on and starts the next NAV command
  advance(i) {
    let guard = 0;
    while (i < this.items.length && guard++ < 100) {
      const it = this.items[i];
      if (isNavCmd(it.cmd)) {
        this.startNav(i);
        return;
      }
      const jump = this.doCommand(it, i);
      i = jump ?? i + 1;
    }
    this.finish();
  }

  doCommand(it, seq) {
    const ap = this.ap, d = ap.d;
    switch (it.cmd) {
      case CMD.DO_JUMP: {
        const n = this.jumps.get(seq) || 0;
        if (it.p2 < 0 || n < it.p2) {
          this.jumps.set(seq, n + 1);
          return clamp(Math.round(it.p1), 1, this.items.length - 1);
        }
        return null;
      }
      case CMD.DO_CHANGE_SPEED:
        if (it.p2 > 0) {
          if (d.v.wing && it.p1 !== 1) this.airspeed = it.p2;
          else this.speed = it.p2;
        }
        return null;
      case CMD.DO_VTOL_TRANSITION:
        if (it.p1 === 3) this.vtolHover = true;
        else if (it.p1 === 4) this.vtolHover = false;
        return null;
      case CMD.DO_SET_HOME:
        if (it.p1 === 1) ap.home.copy(d.nav.pos);
        else if (it.hasPos) ap.home.set(it.x, ap.home.y, it.z);
        return null;
      default:
        return null; // camera, servo, ... : nothing to do in the sim
    }
  }

  startNav(i) {
    const ap = this.ap, d = ap.d, nav = d.nav;
    const it = this.items[i];
    const here = !it.hasPos;
    const relNow = nav.pos.y - ap.home.y;
    this.idx = i;
    this.t = 0;
    this.arrived = false;
    this.turned = 0;
    this.lastAngle = null;
    this.descending = false;
    this.cur = {
      ...it,
      x: here ? nav.pos.x : it.x,
      z: here ? nav.pos.z : it.z,
      // No position and no altitude: right here, at this height
      alt: here && it.alt === 0 && it.cmd !== CMD.LAND && it.cmd !== CMD.VTOL_LAND ? relNow : it.alt,
      prev: { x: nav.pos.x, z: nav.pos.z },
      // Landing: the approach keeps the current height
      approachY: Math.max(nav.pos.y, ap.home.y + 10),
    };
    if (it.cmd === CMD.TAKEOFF || it.cmd === CMD.VTOL_TAKEOFF) {
      this.cur.x = nav.pos.x;
      this.cur.z = nav.pos.z;
    }
    if (it.cmd === CMD.RTL) ap.rtl = ap.planRtl();
    this.event('current', i);
    ap.msg(`GOREV: ${i} ${NAMES[it.cmd] || it.cmd}`);
  }

  next() {
    this.event('reached', this.idx);
    this.advance(this.idx + 1);
  }

  finish() {
    const ap = this.ap;
    this.done = true;
    this.cur = null;
    this.event('done', this.idx);
    // Copter: hold position. Tail-sitter on the wing: come home (ArduPlane)
    if (ap.d.v.wing && ap.frame === 'fw') {
      ap.rtl = ap.planRtl();
      ap.msg('GOREV TAMAM — RTL', 'good');
    } else {
      this.hold = { x: ap.d.nav.pos.x, z: ap.d.nav.pos.z, y: ap.pos.hT };
      ap.msg('GOREV TAMAM', 'good');
    }
  }

  // Called by the autopilot after a landing in AUTO (it disarms)
  landed() {
    this.done = true;
    this.cur = null;
    this.event('done', this.idx);
  }

  // ---------- Navigation target for this step ----------

  update(dt) {
    const ap = this.ap, d = ap.d, nav = d.nav, p = d.v.ap;
    if (ap.rtl) return null; // RTL command: flown by the RTL logic
    if (!this.cur) {
      const h = this.hold || { x: nav.pos.x, z: nav.pos.z, y: nav.pos.y };
      this.hold = h;
      return { kind: 'hold', x: h.x, z: h.z, y: h.y, fw: false };
    }
    const c = this.cur, wing = !!d.v.wing;
    const y = ap.home.y + c.alt;
    const fw = wing && !this.vtolHover;
    const fwp = p.fw || {};
    const hdist = Math.hypot(c.x - nav.pos.x, c.z - nav.pos.z);
    this.t += dt;

    switch (c.cmd) {
      case CMD.TAKEOFF:
      case CMD.VTOL_TAKEOFF:
        // Already flying on the wing: nothing to take off from
        if (ap.frame === 'fw' || (!ap.landed && nav.pos.y >= y - 0.5)) {
          this.next();
          return this.update(0);
        }
        return { kind: 'takeoff', x: c.x, z: c.z, y, fw: false };

      case CMD.WAYPOINT:
      case CMD.SPLINE_WAYPOINT: {
        const wingLeg = fw && ap.frame === 'fw';
        const radius = c.p2 > 0 ? c.p2 : wingLeg ? fwp.wpRadius : p.wpRadius;
        const stop = !wingLeg && (c.p1 > 0 || !this.passThrough());
        const t = { kind: 'goto', x: c.x, z: c.z, y, radius, stop, fw, prev: c.prev };
        if (!this.arrived) {
          if (wingLeg) this.arrived = hdist < radius || this.passed(c);
          else if (stop) this.arrived = ap.navArrived(t, radius);
          else this.arrived = ap.navTargetNear(t, radius);
          if (this.arrived) this.t = 0;
        }
        // Copters wait out the hold time (param 1)
        if (this.arrived && (wingLeg || this.t >= c.p1)) {
          this.next();
          return this.update(0);
        }
        return t;
      }

      case CMD.LOITER_UNLIM:
      case CMD.LOITER_TIME:
      case CMD.LOITER_TURNS:
      case CMD.DELAY: {
        let t;
        if (fw) {
          const r = Math.abs(c.p3) > 1 && c.cmd !== CMD.DELAY ? Math.abs(c.p3) : fwp.loiterRadius;
          t = { kind: 'loiter', x: c.x, z: c.z, y, radius: r, dir: c.p3 < 0 ? -1 : 1, fw: true };
          if (!this.arrived && ap.frame === 'fw' && Math.abs(hdist - r) < r * 0.3) this.arrived = true;
        } else if (c.cmd === CMD.LOITER_TURNS && Math.abs(c.p3) > 0.5) {
          t = { kind: 'circle', x: c.x, z: c.z, y, radius: Math.abs(c.p3), dir: c.p3 < 0 ? -1 : 1, fw: false };
          if (!this.arrived && Math.abs(hdist - t.radius) < 1.5) this.arrived = true;
        } else {
          t = { kind: 'goto', x: c.x, z: c.z, y, radius: p.wpRadius, stop: true, fw: false, prev: c.prev };
          if (!this.arrived) this.arrived = ap.navArrived(t, p.wpRadius);
        }
        if (c.cmd === CMD.DELAY) this.arrived = true;
        if (!this.arrived) {
          this.t = 0;
          return t;
        }
        if (c.cmd === CMD.LOITER_TIME || c.cmd === CMD.DELAY) {
          if (this.t >= c.p1) {
            this.next();
            return this.update(0);
          }
        } else if (c.cmd === CMD.LOITER_TURNS) {
          // Count the turns flown around the centre
          const a = Math.atan2(nav.pos.x - c.x, nav.pos.z - c.z);
          if (this.lastAngle != null) {
            let da = a - this.lastAngle;
            if (da > Math.PI) da -= 2 * Math.PI;
            if (da < -Math.PI) da += 2 * Math.PI;
            this.turned += Math.abs(da);
          }
          this.lastAngle = a;
          if (this.turned >= Math.max(c.p1, 0) * 2 * Math.PI) {
            this.next();
            return this.update(0);
          }
        }
        return t;
      }

      case CMD.LAND:
      case CMD.VTOL_LAND: {
        // Tail-sitter: fly the approach on the wing, hover the last bit
        const far = ap.frame === 'fw' ? hdist > fwp.rtlRadius : hdist > 2 * fwp.rtlRadius && !ap.landed;
        if (wing && !this.vtolHover && !this.descending && far) {
          return { kind: 'goto', x: c.x, z: c.z, y: c.approachY, radius: fwp.rtlRadius, stop: false, fw: true, prev: c.prev };
        }
        this.descending = true;
        return { kind: 'land', x: c.x, z: c.z, y: ap.pos.hT, fw: false };
      }
    }
    // Unknown NAV command: skip it
    this.next();
    return this.update(0);
  }

  // A waypoint is flown through (not stopped at) when the next NAV command is
  // another plain waypoint
  passThrough() {
    for (let i = this.idx + 1; i < this.items.length; i++) {
      const it = this.items[i];
      if (it.cmd === CMD.DO_JUMP) return false;
      if (isNavCmd(it.cmd)) return it.cmd === CMD.WAYPOINT || it.cmd === CMD.SPLINE_WAYPOINT;
    }
    return false;
  }

  // Wing: past the line through the waypoint, square to the leg
  passed(c) {
    const pos = this.ap.d.nav.pos;
    const lx = c.x - c.prev.x, lz = c.z - c.prev.z;
    if (lx * lx + lz * lz < 1) return false;
    return (pos.x - c.x) * lx + (pos.z - c.z) * lz > 0;
  }
}
