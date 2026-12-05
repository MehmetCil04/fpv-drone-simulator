// Flyable vehicles. Body frame for all: +Y = thrust axis, -Z = forward in
// hover, +X = right. Drag coefficients k are 0.5 * rho * CdA (N per (m/s)^2).
//
// motors: position in body frame, dir = prop spin seen from above
//   (+1 counter-clockwise, -1 clockwise); diagonal pairs share a direction.
// hull: spheres used for collisions. part 'prop' spheres damage that motor.
// pid: per body axis [x = pitch, y = yaw (quad) / roll (tail-sitter), z].
//   kp (1/s) and ki (1/s^2) act on rate error and produce angular
//   acceleration; kd damps the measured angular acceleration (D-term);
//   ff scales the stick rate change (feedforward).
// battery: capacity (Ah), internal resistance (ohm, whole pack), overall
//   electrical->thrust efficiency, avionics power (W).
// sensors: gyro / D-term low-pass cutoffs (Hz), gyro white noise and
//   motor-vibration noise (rad/s), gyro bias (rad/s), accelerometer gain of
//   the attitude estimate (1/s), gps = GNSS-aided estimate.
// flap: blade flapping moment and rotor drag (H-force) coefficients.

// ap: autopilot (ArduPilot-style) parameters, see src/autopilot/:
//   att / attFw: attitude controller (hover / wing flight): input shaping
//     time constant (s), accel limits [roll+pitch, yaw] (rad/s²), max rate
//     (rad/s), angle P (1/s), per body axis accel limits, heading leash (rad)
//   z / xy: vertical / horizontal position controller (PSC_*): gains, speed
//     (m/s) and acceleration (m/s²) limits, max lean (rad)
//   tecs: wing-borne energy controller (TECS_*), fw: wing modes (LIM_*, FBWB,
//     CRUISE, RTL, WP_RADIUS, WP_LOITER_RAD), trans: tail-sitter transitions
//     (Q_TAILSIT_*); wpSpeed / wpRadius: multirotor waypoints (WPNAV_*)
// The ground-station link exposes these as ArduPilot parameters
// (src/mavlink/params.js), so they can be tuned live from Mission Planner.

const DEG = Math.PI / 180;

const Q = 0.117; // quad motor offset from centre on X and Z (~235 mm wheelbase)
const V = 0.17; // VTOL motor offset (pods at 0.24 m radius, 45° X tail)
const M = 0.088; // mini VTOL motor offset (rods to 0.125 m radius)
const X = 0.092; // X-wing VTOL motor offset (rods to 0.13 m radius)

// Tail-sitter autopilot (ArduPlane QuadPlane-style), shared by both VTOLs
const VTOL_AP = {
  att: { inputTc: 0.2, accel: [10, 4], maxRate: 3, angP: 5, accBody: [20, 10, 20], yawLeash: 0.5 },
  attFw: { inputTc: 0.25, accel: [8, 3], maxRate: 3, angP: 5, accBody: [15, 15, 10], yawLeash: 0.5 },
  angleMax: 35 * DEG, // Q_ANGLE_MAX
  z: { posZP: 1, velZP: 3, velZI: 1.5, climbMax: 3, sinkMax: 2, accZ: 3 },
  xy: { posXYP: 0.8, velXYP: 1.5, velXYI: 0.4, speed: 6, accel: 2.5, leanMax: 25 * DEG },
  tecs: {
    kH: 0.4, kV: 0.5, climbMax: 5, sinkMax: 4, accMax: 3,
    kThr: 0.04, kThrClimb: 0.03, kiThr: 0.02, kSeb: 0.5, spdOmega: 2,
    vMin: 60 / 3.6, vMax: 330 / 3.6,
  },
  fw: { rollLim: 50 * DEG, pitchLim: 25 * DEG, speedRate: 3, kCourse: 0.6, rtlAlt: 40, rtlRadius: 50, wpRadius: 30, loiterRadius: 60 },
  trans: { fwdRate: 80 * DEG, fwdThrust: 1.7, backRate: 90 * DEG, backSpeed: 3, timeout: 8 },
  rtlAlt: 15,
  wpSpeed: 6,
  wpRadius: 2,
  landSpeed: 0.8,
  landFast: 2,
};

export const VEHICLES = {
  quad: {
    name: '5" FPV Quad',
    mass: 0.65,
    inertia: [0.0028, 0.005, 0.0028],
    idle: 0.04,
    twr: 5, // overridden by the TWR setting
    cells: 4,
    // Average (not brand-new) 4S 1300 mAh pack; real-world electrical efficiency
    battery: { capacity: 1.3, rInt: 0.04, eff: 0.33, avionics: 3 },
    sensors: { gyroLpf: 90, dLpf: 70, noise: 0.004, vib: 0.03, bias: 0.0015, accGain: 0.25 },
    gustCoupling: 4, // how hard turbulence rocks it (rad/s² per m/s of gustiness)
    flap: { moment: 0.3, hforce: 0.6 },
    motors: [
      { pos: [-Q, 0.012, -Q], dir: 1 },
      { pos: [Q, 0.012, -Q], dir: -1 },
      { pos: [-Q, 0.012, Q], dir: -1 },
      { pos: [Q, 0.012, Q], dir: 1 },
    ],
    propRadius: 0.0635, // 5"
    kq: 0.016, // prop drag torque per newton of thrust (m)
    propInertia: 4e-6, // prop + bell (kg m^2)
    maxRpm: 3600, // rad/s at full throttle (~34k rpm)
    motorTau: [0.025, 0.045], // spool up / down time constants (s)
    propPitchSpeed: 55, // m/s: thrust falls off toward this inflow speed
    // Racing-style tune: high P for a crisp response, D to stop the overshoot
    pid: { kp: [50, 10, 50], ki: [70, 30, 70], kd: [1.0, 0, 1.0], ff: 0.6, iLimit: 1.2 },
    // ArduCopter-style modes (ACRO stays Betaflight-like)
    ap: {
      att: { inputTc: 0.12, accel: [60, 20], maxRate: 12, angP: 8, accBody: [80, 25, 80], yawLeash: 0.5 },
      angleMax: 80 * DEG,
      z: { posZP: 1, velZP: 4, velZI: 2, climbMax: 5, sinkMax: 3, accZ: 6 },
      xy: { posXYP: 1, velXYP: 2, velXYI: 0.5, speed: 12, accel: 6, leanMax: 35 * DEG },
      rtlAlt: 15,
      wpSpeed: 10,
      wpRadius: 2,
      landSpeed: 0.8,
      landFast: 2.5,
    },
    dragLin: 0.01,
    dragQuad: [0.006, 0.008, 0.005],
    hull: [
      { pos: [0, 0.018, 0], r: 0.045, part: 'frame' },
      { pos: [-Q, 0.0, -Q], r: 0.07, part: 'prop', motor: 0 },
      { pos: [Q, 0.0, -Q], r: 0.07, part: 'prop', motor: 1 },
      { pos: [-Q, 0.0, Q], r: 0.07, part: 'prop', motor: 2 },
      { pos: [Q, 0.0, Q], r: 0.07, part: 'prop', motor: 3 },
    ],
    crashSpeed: 12, // frame survives up to this impact speed
    propDamageSpeed: 3, // prop hits above this chip the prop
    camOffset: [0, 0.02, -0.07],
  },

  // Generic four-motor tail-sitter (a common QuadPlane layout): takes off
  // standing on its tail, pitches over to fly on its wing. 1.3 m tapered wing,
  // X tail with a motor pod on each fin tip, 3 kg, ~250 km/h top speed.
  vtol: {
    name: 'Kuyruk Üstü VTOL (1,3 m)',
    mass: 3.0,
    inertia: [0.17, 0.13, 0.26],
    idle: 0.05,
    twr: 3,
    cells: 6,
    // 6S 6000 mAh pack
    battery: { capacity: 6, rInt: 0.015, eff: 0.7, avionics: 8 },
    // GNSS-aided attitude estimate
    sensors: { gyroLpf: 90, dLpf: 70, noise: 0.004, vib: 0.02, bias: 0.0015, accGain: 0.6, gps: true },
    gustCoupling: 2,
    flap: { moment: 0.3, hforce: 0.6 },
    motors: [
      { pos: [V, -0.218, V], dir: -1 },
      { pos: [-V, -0.218, V], dir: 1 },
      { pos: [-V, -0.218, -V], dir: -1 },
      { pos: [V, -0.218, -V], dir: 1 },
    ],
    propRadius: 0.13, // ~10"
    kq: 0.02,
    propInertia: 4e-5,
    maxRpm: 1300,
    motorTau: [0.05, 0.08],
    propPitchSpeed: 130,
    pid: { kp: [12, 9, 12], ki: [25, 25, 25], kd: [0.3, 0, 0.3], ff: 0.6, iLimit: 1.0 },
    ap: VTOL_AP,
    dragLin: 0.01,
    // Side (fuselage + fins) and along the fuselage. The wing handles body Z.
    dragQuad: [0.0123, 0.0016, 0],
    // Tapered wing: 1.3 m span, 0.23 m root / 0.14 m tip chord -> 0.24 m², AR ~7
    wing: { area: 0.24, cd0: 0.024, aspect: 7, e: 0.8 },
    // Elevons / fin surfaces: max torque per pascal of dynamic pressure
    surfaces: [0.016, 0.037, 0.008],
    // Tail makes it statically stable: restoring moment per pascal per radian
    // (around a 3° trim angle of attack) and rate damping per m/s of airspeed
    stability: { pitch: 0.0044, yaw: 0.003, trimAoa: 0.05, damp: [0.02, 0.015, 0.02] },
    hull: [
      { pos: [0, 0.05, 0], r: 0.07, part: 'frame' },
      { pos: [0, 0.27, 0], r: 0.06, part: 'frame' },
      { pos: [0, 0.48, 0], r: 0.06, part: 'frame' },
      // Mid-span and tip of each wing half (no gaps a pole could slip through)
      { pos: [0.33, 0.12, 0], r: 0.05, part: 'frame' },
      { pos: [-0.33, 0.12, 0], r: 0.05, part: 'frame' },
      { pos: [0.62, 0.12, 0], r: 0.05, part: 'frame' },
      { pos: [-0.62, 0.12, 0], r: 0.05, part: 'frame' },
      { pos: [V, -0.37, V], r: 0.035, part: 'frame' },
      { pos: [-V, -0.37, V], r: 0.035, part: 'frame' },
      { pos: [-V, -0.37, -V], r: 0.035, part: 'frame' },
      { pos: [V, -0.37, -V], r: 0.035, part: 'frame' },
      { pos: [V, -0.218, V], r: 0.1, part: 'prop', motor: 0 },
      { pos: [-V, -0.218, V], r: 0.1, part: 'prop', motor: 1 },
      { pos: [-V, -0.218, -V], r: 0.1, part: 'prop', motor: 2 },
      { pos: [V, -0.218, -V], r: 0.1, part: 'prop', motor: 3 },
    ],
    crashSpeed: 9,
    propDamageSpeed: 3,
    // Wide-angle FPV camera in the nose tip, looking along the fuselage
    camMount: 'nose',
    camOffset: [0, 0.56, 0],
    camTilt: 0,
    weathervane: 2.5, // wing modes: rudder gain steering out sideslip
  },

  // Small version of the same tail-sitter: 0.5 m span, 0.6 m long, motors on
  // carbon rods instead of tail fins (no fins: less tail stability / yaw
  // surface, the motors do more of the work). 5" props, 4S 1500 mAh, 5:1 TWR.
  minivtol: {
    name: 'Mini VTOL (0.5 m)',
    mass: 0.6,
    inertia: [0.014, 0.0043, 0.018],
    idle: 0.05,
    twr: 5, // ~750 g per motor: efficient 5" motors on 4S
    cells: 4,
    battery: { capacity: 1.5, rInt: 0.03, eff: 0.6, avionics: 4 },
    sensors: { gyroLpf: 90, dLpf: 70, noise: 0.004, vib: 0.025, bias: 0.0015, accGain: 0.6, gps: true },
    gustCoupling: 4,
    flap: { moment: 0.3, hforce: 0.6 },
    motors: [
      { pos: [M, -0.152, M], dir: -1 },
      { pos: [-M, -0.152, M], dir: 1 },
      { pos: [-M, -0.152, -M], dir: -1 },
      { pos: [M, -0.152, -M], dir: 1 },
    ],
    propRadius: 0.0635, // 5"
    kq: 0.016,
    propInertia: 4e-6,
    maxRpm: 2800,
    motorTau: [0.03, 0.05],
    propPitchSpeed: 100,
    pid: { kp: [12, 9, 12], ki: [25, 25, 25], kd: [0.3, 0, 0.3], ff: 0.6, iLimit: 1.0 },
    ap: VTOL_AP,
    dragLin: 0.004,
    dragQuad: [0.0028, 0.0006, 0],
    // Elliptical wing: 0.5 m span, 10.7 cm root chord -> 0.042 m², AR ~5.9
    wing: { area: 0.042, cd0: 0.018, aspect: 5.9, e: 0.85 },
    surfaces: [0.00156, 0.0031, 0.00036],
    stability: { pitch: 0.00036, yaw: 0.00022, trimAoa: 0.05, damp: [0.0014, 0.0008, 0.0011] },
    hull: [
      { pos: [0, 0.04, 0], r: 0.037, part: 'frame' },
      { pos: [0, 0.3, 0], r: 0.033, part: 'frame' },
      { pos: [0.235, 0.075, 0], r: 0.022, part: 'frame' },
      { pos: [-0.235, 0.075, 0], r: 0.022, part: 'frame' },
      { pos: [M, -0.232, M], r: 0.019, part: 'frame' },
      { pos: [-M, -0.232, M], r: 0.019, part: 'frame' },
      { pos: [-M, -0.232, -M], r: 0.019, part: 'frame' },
      { pos: [M, -0.232, -M], r: 0.019, part: 'frame' },
      { pos: [M, -0.152, M], r: 0.05, part: 'prop', motor: 0 },
      { pos: [-M, -0.152, M], r: 0.05, part: 'prop', motor: 1 },
      { pos: [-M, -0.152, -M], r: 0.05, part: 'prop', motor: 2 },
      { pos: [M, -0.152, -M], r: 0.05, part: 'prop', motor: 3 },
    ],
    crashSpeed: 9,
    propDamageSpeed: 3,
    camMount: 'nose',
    camOffset: [0, 0.34, 0],
    camTilt: 0,
    weathervane: 2.5,
  },

  // Aft-propelled, swept mid-wing tail-sitter. 600 mm fuselage, body
  // origin = CG at 290 mm from the nose (body +Y = nose):
  //   0-130 mm   camera + flight controller   y +0.29 .. +0.16
  //   130-310 mm battery block                 y +0.16 .. -0.02
  //   250-470 mm two swept wing panels         y +0.04 .. -0.18
  //   520-600 mm four motors on X carbon rods  y -0.23 .. -0.31 (also the legs)
  // The wing panels sit between the motor rods (clean wing, no propwash on
  // them). CP ~28 mm behind the CG.
  xvtol: {
    name: 'Ok Kanatlı VTOL (0,6 m)',
    mass: 0.82,
    inertia: [0.023, 0.0042, 0.024],
    idle: 0.05,
    twr: 5,
    cells: 4,
    battery: { capacity: 2.2, rInt: 0.025, eff: 0.6, avionics: 4 },
    sensors: { gyroLpf: 90, dLpf: 70, noise: 0.004, vib: 0.025, bias: 0.0015, accGain: 0.6, gps: true },
    gustCoupling: 3.5,
    flap: { moment: 0.3, hforce: 0.6 },
    motors: [
      { pos: [X, -0.235, X], dir: -1 },
      { pos: [-X, -0.235, X], dir: 1 },
      { pos: [-X, -0.235, -X], dir: -1 },
      { pos: [X, -0.235, -X], dir: 1 },
    ],
    propRadius: 0.0635, // 5"
    kq: 0.016,
    propInertia: 4e-6,
    maxRpm: 2800,
    motorTau: [0.03, 0.05],
    propPitchSpeed: 100,
    pid: { kp: [12, 9, 12], ki: [25, 25, 25], kd: [0.3, 0, 0.3], ff: 0.6, iLimit: 1.0 },
    ap: VTOL_AP,
    dragLin: 0.004,
    dragQuad: [0.0025, 0.0007, 0],
    // 0.47 m span, 150 mm root / 80 mm tip chord, 35° leading edge sweep
    // -> 0.056 m², AR ~3.9
    wing: { area: 0.056, cd0: 0.016, aspect: 3.9, e: 0.8 },
    // Elevons on the two panels; no fin, so little yaw authority / stability
    // (the swept wing gives some, the motors do the rest)
    surfaces: [0.003, 0.004, 0.0008],
    stability: { pitch: 0.003, yaw: 0.0006, trimAoa: 0.05, damp: [0.002, 0.0012, 0.0012] },
    hull: [
      { pos: [0, 0.255, 0], r: 0.035, part: 'frame' },
      { pos: [0, 0.07, 0], r: 0.037, part: 'frame' },
      { pos: [0, -0.12, 0], r: 0.036, part: 'frame' },
      { pos: [0, -0.275, 0], r: 0.035, part: 'frame' },
      { pos: [0.225, -0.14, 0], r: 0.02, part: 'frame' },
      { pos: [-0.225, -0.14, 0], r: 0.02, part: 'frame' },
      { pos: [X, -0.31, X], r: 0.018, part: 'frame' },
      { pos: [-X, -0.31, X], r: 0.018, part: 'frame' },
      { pos: [-X, -0.31, -X], r: 0.018, part: 'frame' },
      { pos: [X, -0.31, -X], r: 0.018, part: 'frame' },
      { pos: [X, -0.235, X], r: 0.05, part: 'prop', motor: 0 },
      { pos: [-X, -0.235, X], r: 0.05, part: 'prop', motor: 1 },
      { pos: [-X, -0.235, -X], r: 0.05, part: 'prop', motor: 2 },
      { pos: [X, -0.235, -X], r: 0.05, part: 'prop', motor: 3 },
    ],
    crashSpeed: 9,
    propDamageSpeed: 3,
    camMount: 'nose',
    camOffset: [0, 0.3, 0],
    camTilt: 0,
    weathervane: 2.5,
  },

};
