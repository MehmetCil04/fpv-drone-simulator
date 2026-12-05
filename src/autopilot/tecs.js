import { G, clamp } from './control.js';

// Total Energy Control System, after ArduPilot's AP_TECS: wing-borne flight
// with throttle and pitch working together on height and airspeed.
//
//   throttle  -> total energy        (height + speed: "how much energy")
//   pitch     -> energy balance      (height vs speed: "where it goes")
//
// Rates are expressed in m/s of climb (energy rate / g). The pitch output is a
// flight-path angle; the autopilot adds the angle of attack the wing needs.

// Level-flight throttle at a given airspeed (measured on the VTOL model);
// the integrator trims out the rest (other airframes, sag, wind, damage)
const FF = [
  [0, 0], [20.3, 0.04], [25, 0.06], [28.6, 0.08], [31.7, 0.1], [37.5, 0.15], [42.5, 0.2],
  [50.8, 0.3], [57.8, 0.4], [63.6, 0.5], [73.3, 0.7], [84.4, 1],
];
export function cruiseThrottle(v) {
  if (v >= FF[FF.length - 1][0]) return 1;
  for (let i = 1; i < FF.length; i++) {
    if (v <= FF[i][0]) {
      const [v0, t0] = FF[i - 1], [v1, t1] = FF[i];
      return t0 + ((t1 - t0) * (v - v0)) / (v1 - v0);
    }
  }
  return 1;
}

export class Tecs {
  constructor() {
    this.reset(0, 20, 0);
  }

  reset(h, v, throttle) {
    this.hDem = h;
    this.vDem = v;
    this.prevV = v;
    this.vEst = v; // airspeed estimate (complementary filter)
    this.vdot = 0;
    this.thrI = clamp(throttle - cruiseThrottle(v), -0.3, 0.3);
    this.throttle = throttle;
    this.gamma = 0;
    this.underspeed = false;
    this.thrSat = false;
  }

  // p: { kH, kV, climbMax, sinkMax, accMax, kThr, kThrClimb, kiThr, kSeb,
  //      spdOmega, vMin, vMax }
  // nav: { h, hdot, v (airspeed), acc (inertial acceleration along the
  // flight path, m/s²) }; climb: pilot climb-rate demand (m/s); vTarget:
  // airspeed demand (m/s). Returns { throttle, gamma }.
  update(dt, p, nav, climb, vTarget) {
    const { h, hdot } = nav;
    // Speed and its rate, as ArduPilot does: the rate from the inertial
    // acceleration, the airspeed only pulls the estimate slowly (TECS_SPD_OMEGA).
    // A gust changes the airspeed without the aircraft speeding up or slowing
    // down; differentiating the airspeed reads every gust as an acceleration
    // and the energy balance chases it (pitch see-saw).
    let acc = nav.acc;
    if (acc == null) {
      acc = (nav.v - this.prevV) / dt;
      this.prevV = nav.v;
    }
    this.vdot += (acc - this.vdot) * (1 - Math.exp(-dt / 0.1));
    this.vEst += (this.vdot + p.spdOmega * (nav.v - this.vEst)) * dt;
    const v = Math.max(this.vEst, 0);

    // Demands: the height target moves with the climb command, within reach
    this.hDem = clamp(this.hDem + climb * dt, h - 25, h + 25);
    this.vDem = clamp(vTarget, p.vMin, p.vMax);
    let hdotDem = clamp(p.kH * (this.hDem - h) + climb, -p.sinkMax, p.climbMax);
    // Speed up only as fast as spare power allows (ArduPilot: half of the
    // climb-rate energy budget). Asking for more makes the balance loop trade
    // height for speed: the aircraft dives.
    const accUp = Math.min(p.accMax, (0.5 * p.climbMax * G) / Math.max(v, 5));
    let vdotDem = clamp(p.kV * (this.vDem - v), -p.accMax, accUp);
    // Full power and still too slow: that speed can't be had in level flight
    // (e.g. a target above top speed); keep the height, take what speed comes
    if (this.throttle > 0.99) this.thrSat = true;
    else if (this.throttle < 0.95) this.thrSat = false;
    if (this.thrSat && vdotDem > 0) vdotDem = 0;

    // Underspeed protection: too slow on full power -> give up height first
    this.underspeed = v < p.vMin * 0.9 && this.throttle > 0.95;
    if (this.underspeed) hdotDem = Math.min(hdotDem, -1);

    const k = v / G;
    const steDem = hdotDem + k * vdotDem, ste = hdot + k * this.vdot;
    const sebDem = hdotDem - k * vdotDem, seb = hdot - k * this.vdot;

    // Throttle: feedforward for the speed and the climb, PI on the energy rate
    const raw = cruiseThrottle(this.vDem) + p.kThrClimb * hdotDem + p.kThr * (steDem - ste);
    const next = clamp(this.thrI + p.kiThr * (steDem - ste) * dt, -0.3, 0.3);
    const out = raw + next;
    // Anti-windup: don't integrate further into a saturated throttle
    if ((out < 1 || steDem < ste) && (out > 0 || steDem > ste)) this.thrI = next;
    this.throttle = clamp(raw + this.thrI, 0, 1);

    // Pitch: energy balance -> flight path angle
    const vSafe = Math.max(v, 5);
    this.gamma = Math.asin(clamp((sebDem + p.kSeb * (sebDem - seb)) / vSafe, -0.5, 0.5));
    return this;
  }
}
