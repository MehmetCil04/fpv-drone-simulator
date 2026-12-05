// Small building blocks shared by the ArduPilot-style controllers.

export const G = 9.81;
export const DEG = Math.PI / 180;
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export function wrapPi(a) {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
}

// ArduPilot's sqrt_controller: linear (gain p) close to the target, and a
// square-root curve further out so the correction never asks for more than
// accMax of deceleration. The result is also capped so one step can't jump
// past the target.
export function sqrtController(error, p, accMax, dt) {
  let rate;
  if (accMax <= 0) rate = error * p;
  else if (p === 0) rate = Math.sign(error) * Math.sqrt(2 * accMax * Math.abs(error));
  else {
    const linear = accMax / (p * p);
    if (error > linear) rate = Math.sqrt(2 * accMax * (error - linear / 2));
    else if (error < -linear) rate = -Math.sqrt(2 * accMax * (-error - linear / 2));
    else rate = error * p;
  }
  if (dt > 0) rate = clamp(rate, -Math.abs(error) / dt, Math.abs(error) / dt);
  return rate;
}

// Moves a rate toward a desired rate, limited to accMax (rad/s² or m/s²).
export function shapeRate(rate, desired, accMax, dt) {
  const step = accMax * dt;
  return rate + clamp(desired - rate, -step, step);
}

// ArduPilot's input_shaping_angle: the rate that carries a target angle
// smoothly onto the pilot's demand (time constant tc, acceleration accMax).
export function shapeAngle(error, tc, accMax, rate, maxRate, dt) {
  let desired = sqrtController(error, 1 / Math.max(tc, 0.01), accMax, dt);
  if (maxRate > 0) desired = clamp(desired, -maxRate, maxRate);
  return shapeRate(rate, desired, accMax, dt);
}
