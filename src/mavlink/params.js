// The autopilot's settings as ArduPilot parameters, so Mission Planner's
// parameter list can read and tune them live (ArduCopter names for the quad,
// ArduPlane QuadPlane names for the tail-sitters). Units are ArduPilot's
// (centidegrees, cm/s, ...); values are converted to the sim's on the way.
// Changes last until the page is reloaded.

const CD = 18000 / Math.PI; // rad -> centidegrees
const DEGS = 180 / Math.PI; // rad -> degrees

// Parameter on a live config object: value = obj[key] * scale
const f = (name, obj, key, scale = 1) => ({
  name,
  get: (c) => obj(c)[key] * scale,
  set: (c, v) => (obj(c)[key] = v / scale),
});
const fixed = (name, value) => ({ name, get: () => value, readonly: true });
// One sim value behind several ArduPilot names (e.g. roll and pitch accel)
const alias = (names, obj, key, scale = 1) => names.map((n) => f(n, obj, key, scale));

const ap = (c) => c.drone.v.ap;
const att = (c) => c.drone.v.ap.att;
const acc = (c) => c.drone.v.ap.att.accel;
const z = (c) => c.drone.v.ap.z;
const xy = (c) => c.drone.v.ap.xy;

const COPTER = [
  fixed('SYSID_THISMAV', 1),
  fixed('FRAME_CLASS', 1), // quad
  fixed('FRAME_TYPE', 1), // X
  f('ANGLE_MAX', ap, 'angleMax', CD),
  f('ATC_INPUT_TC', att, 'inputTc'),
  ...alias(['ATC_ACCEL_R_MAX', 'ATC_ACCEL_P_MAX'], acc, 0, CD),
  f('ATC_ACCEL_Y_MAX', acc, 1, CD),
  ...alias(['ATC_ANG_RLL_P', 'ATC_ANG_PIT_P', 'ATC_ANG_YAW_P'], att, 'angP'),
  f('PSC_POSZ_P', z, 'posZP'),
  f('PSC_VELZ_P', z, 'velZP'),
  f('PSC_VELZ_I', z, 'velZI'),
  f('PSC_POSXY_P', xy, 'posXYP'),
  f('PSC_VELXY_P', xy, 'velXYP'),
  f('PSC_VELXY_I', xy, 'velXYI'),
  f('PILOT_SPEED_UP', z, 'climbMax', 100),
  f('PILOT_SPEED_DN', z, 'sinkMax', 100),
  f('PILOT_ACCEL_Z', z, 'accZ', 100),
  f('LOIT_SPEED', xy, 'speed', 100),
  f('LOIT_ACC_MAX', xy, 'accel', 100),
  f('LOIT_ANG_MAX', xy, 'leanMax', DEGS),
  f('WPNAV_SPEED', ap, 'wpSpeed', 100),
  f('WPNAV_RADIUS', ap, 'wpRadius', 100),
  f('RTL_ALT', ap, 'rtlAlt', 100),
  f('LAND_SPEED', ap, 'landSpeed', 100),
  f('LAND_SPEED_HIGH', ap, 'landFast', 100),
];

const attFw = (c) => c.drone.v.ap.attFw;
const tecs = (c) => c.drone.v.ap.tecs;
const fw = (c) => c.drone.v.ap.fw;
const trans = (c) => c.drone.v.ap.trans;

const PLANE = [
  fixed('SYSID_THISMAV', 1),
  fixed('Q_ENABLE', 1),
  fixed('Q_FRAME_CLASS', 10), // tail-sitter
  fixed('Q_TAILSIT_ENABLE', 1),
  f('Q_ANGLE_MAX', ap, 'angleMax', CD),
  f('Q_A_INPUT_TC', att, 'inputTc'),
  ...alias(['Q_A_ACCEL_R_MAX', 'Q_A_ACCEL_P_MAX'], acc, 0, CD),
  f('Q_A_ACCEL_Y_MAX', acc, 1, CD),
  ...alias(['Q_A_ANG_RLL_P', 'Q_A_ANG_PIT_P', 'Q_A_ANG_YAW_P'], att, 'angP'),
  f('Q_P_POSZ_P', z, 'posZP'),
  f('Q_P_VELZ_P', z, 'velZP'),
  f('Q_P_VELZ_I', z, 'velZI'),
  f('Q_P_POSXY_P', xy, 'posXYP'),
  f('Q_P_VELXY_P', xy, 'velXYP'),
  f('Q_P_VELXY_I', xy, 'velXYI'),
  f('Q_VELZ_MAX', z, 'climbMax', 100),
  f('Q_VELZ_MAX_DN', z, 'sinkMax', 100),
  f('Q_ACCEL_Z', z, 'accZ', 100),
  f('Q_LOIT_SPEED', xy, 'speed', 100),
  f('Q_LOIT_ACC_MAX', xy, 'accel', 100),
  f('Q_LOIT_ANG_MAX', xy, 'leanMax', DEGS),
  f('Q_WP_SPEED', ap, 'wpSpeed', 100),
  f('Q_WP_RADIUS', ap, 'wpRadius', 100),
  f('Q_WP_SPEED_DN', ap, 'landFast', 100),
  f('Q_LAND_SPEED', ap, 'landSpeed', 100),
  f('Q_RTL_ALT', ap, 'rtlAlt'),
  f('Q_TAILSIT_RAT_FW', trans, 'fwdRate', DEGS),
  f('Q_TAILSIT_RAT_VT', trans, 'backRate', DEGS),
  f('Q_TRANSITION_MS', trans, 'timeout', 1000),
  f('PTCH_RATE_TC', attFw, 'inputTc'),
  f('TECS_CLMB_MAX', tecs, 'climbMax'),
  f('TECS_SINK_MAX', tecs, 'sinkMax'),
  {
    name: 'TECS_TIME_CONST',
    get: (c) => 1 / tecs(c).kH,
    set: (c, v) => (tecs(c).kH = 1 / Math.max(v, 0.5)),
  },
  f('AIRSPEED_MIN', tecs, 'vMin'),
  f('AIRSPEED_MAX', tecs, 'vMax'),
  {
    name: 'AIRSPEED_CRUISE',
    get: (c) => c.settings.values.vtolSpeed / 3.6,
    set: (c, v) => c.settings.set('vtolSpeed', Math.round(Math.min(Math.max(v * 3.6, 60), 330))),
  },
  f('LIM_ROLL_CD', fw, 'rollLim', CD),
  f('LIM_PITCH_MAX', fw, 'pitchLim', CD),
  f('RTL_RADIUS', fw, 'rtlRadius'),
  f('ALT_HOLD_RTL', fw, 'rtlAlt', 100),
  f('WP_RADIUS', fw, 'wpRadius'),
  f('WP_LOITER_RAD', fw, 'loiterRadius'),
];

export function paramList(drone) {
  return drone.v.wing ? PLANE : COPTER;
}

// Sets a parameter; returns false if it can't be (unknown, read-only, bad value)
export function setParam(p, ctx, value) {
  if (!p || p.readonly || !Number.isFinite(value) || value < 0) return false;
  p.set(ctx, value);
  return true;
}
