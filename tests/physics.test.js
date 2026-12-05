import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Drone } from '../src/physics/drone.js';
import { CollisionWorld } from '../src/physics/collision.js';
import { RaceCourse } from '../src/world/gates.js';
import { DEFAULTS } from '../src/settings.js';
import { Wind, buildShelter } from '../src/physics/wind.js';
import { VideoLink } from '../src/video/link.js';
import { sqrtController } from '../src/autopilot/control.js';
import { cruiseThrottle } from '../src/autopilot/tecs.js';

const DT = 1 / 240;
const s = { ...DEFAULTS };
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log('  ok  ' + name);
  } catch (e) {
    failed++;
    console.log('  FAIL ' + name + '\n       ' + e.message);
  }
}

function run(drone, input, seconds, world = null) {
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) drone.step(DT, input, s, world);
}

// Pre-spin all motors to the output for a throttle value
function spin(d, thr) {
  for (const m of d.motors) m.m = m.u = d.idle + (1 - d.idle) * thr;
  d.motor = d.motors[0].m;
}

function airborne(y = 10) {
  const d = new Drone();
  d.reset(new THREE.Vector3(0, y, 0), 0);
  d.armed = true;
  return d;
}

const rollOf = (q) => {
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  return Math.atan2(-right.y, up.y) * 180 / Math.PI;
};

test('hover throttle holds altitude', () => {
  const d = airborne();
  const thr = d.hoverThrottle();
  spin(d, thr);
  for (let i = 0; i < 3 / DT; i++) d.step(DT, { roll: 0, pitch: 0, yaw: 0, throttle: d.hoverThrottle() }, s, null);
  assert.ok(Math.abs(d.pos.y - 10) < 0.5, `y = ${d.pos.y.toFixed(2)}`);
  assert.ok(thr > 0.2 && thr < 0.45, `hover throttle ${thr.toFixed(2)}`);
});

test('zero throttle falls', () => {
  const d = airborne();
  run(d, { roll: 0, pitch: 0, yaw: 0, throttle: 0 }, 1);
  assert.ok(d.pos.y < 7, `y = ${d.pos.y.toFixed(2)}`);
});

test('full throttle climbs fast', () => {
  const d = airborne();
  run(d, { roll: 0, pitch: 0, yaw: 0, throttle: 1 }, 1);
  // Voltage sag eats into a full-throttle punch, but it still climbs hard
  assert.ok(d.pos.y > 17, `y = ${d.pos.y.toFixed(2)}`);
});

test('acro keeps attitude after stick release', () => {
  const d = airborne(50);
  const thr = d.hoverThrottle();
  run(d, { roll: 0.5, pitch: 0, yaw: 0, throttle: thr }, 0.15);
  run(d, { roll: 0, pitch: 0, yaw: 0, throttle: thr }, 0.1);
  const r0 = rollOf(d.quat);
  run(d, { roll: 0, pitch: 0, yaw: 0, throttle: thr }, 1);
  const r1 = rollOf(d.quat);
  assert.ok(Math.abs(r0) > 10, `rolled ${r0.toFixed(1)} deg`);
  assert.ok(r0 > 0, 'roll right stick rolls right');
  // A little drift is real: rotor drag / flapping push back until the I-term catches up
  assert.ok(Math.abs(r1 - r0) < 3, `roll drifted ${r0.toFixed(1)} -> ${r1.toFixed(1)}`);
});

test('STABILIZE levels itself', () => {
  const d = airborne(50);
  d.mode = 'stabilize';
  d.quat.setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.6);
  d.qEst.copy(d.quat);
  run(d, { roll: 0, pitch: 0, yaw: 0, throttle: d.hoverThrottle() }, 1);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(d.quat);
  assert.ok(up.y > 0.995, `up.y = ${up.y.toFixed(3)}`);
});

test('STABILIZE holds stick tilt', () => {
  const d = airborne(50);
  d.mode = 'stabilize';
  run(d, { roll: 0, pitch: 1, yaw: 0, throttle: d.hoverThrottle() }, 1);
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(d.quat);
  const pitch = Math.asin(fwd.y) * 180 / Math.PI;
  // The accelerometer reads thrust while accelerating, so the estimate drifts a little
  assert.ok(Math.abs(pitch + s.maxAngle) < 8, `pitch ${pitch.toFixed(1)}`);
});

test('pitch forward moves forward (-Z)', () => {
  const d = airborne(50);
  d.mode = 'stabilize';
  run(d, { roll: 0, pitch: 0.5, yaw: 0, throttle: 0.5 }, 2);
  assert.ok(d.pos.z < -5, `z = ${d.pos.z.toFixed(2)}`);
});

test('fast wall hit crashes, slow landing does not', () => {
  const world = new CollisionWorld();
  world.addBox(new THREE.Vector3(0, 5, -5), new THREE.Vector3(5, 5, 0.5));
  const d = airborne(3);
  d.vel.set(0, 0, -15);
  run(d, { roll: 0, pitch: 0, yaw: 0, throttle: d.hoverThrottle() }, 0.5, world);
  assert.ok(d.crashed, 'should crash');

  const l = airborne(1);
  run(l, { roll: 0, pitch: 0, yaw: 0, throttle: 0.15 }, 3, world);
  assert.ok(!l.crashed, 'gentle landing should not crash');
  assert.ok(Math.abs(l.pos.y - l.radius) < 0.02, `rests on ground y=${l.pos.y.toFixed(3)}`);
});

test('race course counts gates in order and times laps', () => {
  const mk = (z) => ({
    inv: new THREE.Matrix4().makeTranslation(0, 1, z).invert(),
    w: 3, h: 3, setState() {},
  });
  const course = new RaceCourse([mk(0), mk(-10)], 'test');
  const p = (z) => new THREE.Vector3(0, 1, z);
  assert.equal(course.check(p(1), p(-1), 0).type, 'start');
  assert.equal(course.check(p(1), p(-1), 1), null, 'gate 0 again is ignored');
  assert.equal(course.check(p(-9), p(-11), 2).type, 'gate');
  const lap = course.check(p(1), p(-1), 5);
  assert.equal(lap.type, 'lap');
  assert.equal(lap.time, 5);
  // Backwards crossing does not count
  assert.equal(course.check(p(-11), p(-9), 6), null);
});

// ---------- VTOL tail-sitter ----------
function vtol(y = 50, type = 'vtol') {
  const d = new Drone();
  d.setVehicle(type);
  d.reset(new THREE.Vector3(0, y, 0), 0);
  d.armed = true;
  return d;
}
const VTOL_SPEED = DEFAULTS.vtolSpeed / 3.6;
// Nose pointing at the horizon (toward -Z), pitched up by `up` degrees
const noseElevDeg = (d) => Math.asin(new THREE.Vector3(0, 1, 0).applyQuaternion(d.quat).y) * 180 / Math.PI;
const levelFlight = (d, up = 0) => {
  d.quat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), (-90 + up) * Math.PI / 180);
  d.qEst.copy(d.quat);
};

test('vtol hovers on its tail', () => {
  const d = vtol(10);
  spin(d, d.hoverThrottle());
  for (let i = 0; i < 3 / DT; i++) d.step(DT, { roll: 0, pitch: 0, yaw: 0, throttle: d.hoverThrottle() }, s, null);
  // Open-loop hover throttle drifts slowly (sensor noise, sag); within a metre in 3 s
  assert.ok(Math.abs(d.pos.y - 10) < 1, `y = ${d.pos.y.toFixed(2)}`);
  assert.equal(d.flightBlend(), 0);
});

test('vtol glides on its wing (lift supports it)', () => {
  const d = vtol(100);
  levelFlight(d, 4);
  d.vel.set(0, 0, -35);
  spin(d, 0.35);
  run(d, { roll: 0, pitch: 0, yaw: 0, throttle: 0.35 }, 3);
  const sink = 100 - d.pos.y;
  assert.ok(d.flightBlend() > 0.9, 'in wing-flight frame');
  assert.ok(sink < 15, `lost ${sink.toFixed(1)} m in 3 s`);
  assert.ok(d.vel.length() > 25, `speed ${d.vel.length().toFixed(1)}`);
});

test('vtol top speed is ~250 km/h class', () => {
  const d = vtol(500);
  levelFlight(d, 1);
  d.vel.set(0, 0, -60);
  run(d, { roll: 0, pitch: 0, yaw: 0, throttle: 1 }, 25);
  const kmh = d.vel.length() * 3.6;
  assert.ok(kmh > 220 && kmh < 290, `${kmh.toFixed(0)} km/h`);
});

// Steps with the autopilot's messages collected (and the event list cleared)
function fly(d, input, seconds, world = null, wind = null) {
  const msgs = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    if (wind) wind.step(DT);
    d.step(DT, { roll: 0, pitch: 0, yaw: 0, throttle: 0, climb: 0, ...input }, s, world, wind);
    for (const e of d.events) if (e.type === 'ap') msgs.push(e.text);
    d.events.length = 0;
  }
  return msgs;
}

test('vtol forward transition (QHOVER -> FBWB): wing flight, altitude held', () => {
  const d = vtol(80);
  d.mode = 'qhover';
  spin(d, d.hoverThrottle());
  fly(d, {}, 1);
  d.mode = 'fbwb';
  const msgs = fly(d, {}, 4);
  assert.ok(msgs.includes('UCAK MODU'), `messages: ${msgs.join(', ')}`);
  assert.equal(d.ap.frame, 'fw');
  assert.ok(d.flightBlend() > 0.9, `blend ${d.flightBlend().toFixed(2)}`);
  fly(d, {}, 6);
  const nose = noseElevDeg(d);
  assert.ok(Math.abs(d.pos.y - 80) < 4, `altitude ${d.pos.y.toFixed(1)}`);
  assert.ok(nose > -2 && nose < 12, `nose ${nose.toFixed(1)} deg`);
  assert.ok(Math.abs(d.vel.length() - VTOL_SPEED) < 2, `speed ${(d.vel.length() * 3.6).toFixed(0)} km/h`);
});

test('vtol back transition (FBWB -> QLOITER): zooms, stops and holds position', () => {
  const { d } = wingCruise(5);
  d.mode = 'qloiter';
  const msgs = fly(d, {}, 6);
  assert.ok(msgs.includes('HOVER MODU'), `messages: ${msgs.join(', ')}`);
  assert.ok(noseElevDeg(d) > 80, `nose ${noseElevDeg(d).toFixed(1)} deg`);
  const p0 = d.pos.clone();
  fly(d, {}, 4);
  assert.ok(Math.hypot(d.vel.x, d.vel.z) < 0.8, `horizontal speed ${Math.hypot(d.vel.x, d.vel.z).toFixed(2)}`);
  assert.ok(d.pos.distanceTo(p0) < 2, `drifted ${d.pos.distanceTo(p0).toFixed(1)} m`);
});

test('vtol wing modes need flying speed: not on the ground', () => {
  const world = new CollisionWorld();
  const d = vtol(0);
  d.mode = 'fbwb';
  const msgs = fly(d, { throttle: 1, climb: 1 }, 1, world);
  assert.ok(msgs.includes('ONCE Q MODUNDA KALK'), `messages: ${msgs.join(', ')}`);
  assert.ok(d.pos.y < 0.5 && d.ap.frame === 'hover', `y ${d.pos.y.toFixed(2)}`);
});

test('vtol FBWA: roll banks and the aircraft turns', () => {
  const d = vtol(150);
  d.mode = 'fbwa';
  levelFlight(d, 4);
  d.vel.set(0, 0, -40);
  fly(d, { roll: 0.6, throttle: 0.3 }, 3);
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(d.quat);
  assert.ok(right.y < -0.3, `banked right, right wing y ${right.y.toFixed(2)}`);
  assert.ok(d.vel.x > 5, `turned right, vx ${d.vel.x.toFixed(1)}`);
});

test('vtol acro: roll stays roll when the nose is vertical (loop)', () => {
  const d = vtol(200);
  levelFlight(d, 80);
  d.vel.set(0, 30, -10);
  const q0 = d.quat.clone();
  run(d, { roll: 0.5, pitch: 0, yaw: 0, throttle: 0.8 }, 0.2);
  const rel = q0.clone().invert().multiply(d.quat);
  const axis = new THREE.Vector3(rel.x, rel.y, rel.z).normalize();
  assert.ok(axis.y > 0.95, `rotation axis ${axis.toArray().map((v) => v.toFixed(2))}`);
});

test('vtol unpowered: nose weathervanes into the airflow', () => {
  const d = vtol(300);
  levelFlight(d, 35);
  d.vel.set(0, 0, -40);
  d.armed = false;
  run(d, { roll: 0, pitch: 0, yaw: 0, throttle: 0 }, 2);
  const vb = d.vel.clone().applyQuaternion(d.quat.clone().invert());
  const aoa = Math.atan2(-vb.z, vb.y) * 180 / Math.PI;
  assert.ok(Math.abs(aoa) < 6, `AoA ${aoa.toFixed(1)} deg`);
});

test('vtol props lose thrust at speed', () => {
  const d = vtol(500);
  levelFlight(d, 0);
  spin(d, 1);
  const force = (speed) => {
    d.vel.set(0, 0, -speed);
    const v0 = d.vel.clone();
    d.pos.set(0, 500, 0);
    d.step(1 / 240, { roll: 0, pitch: 0, yaw: 0, throttle: 1 }, s, null);
    return d.vel.clone().sub(v0).length();
  };
  assert.ok(force(80) < force(5) * 0.6, 'thrust at 80 m/s well below static');
});

test('vtol acro roll stick banks around the fuselage in wing flight', () => {
  const d = vtol(200);
  levelFlight(d, 3);
  d.vel.set(0, 0, -40);
  run(d, { roll: 0.4, pitch: 0, yaw: 0, throttle: 0.4 }, 0.2);
  // Right wing (+X body) should drop
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(d.quat);
  const nose = new THREE.Vector3(0, 1, 0).applyQuaternion(d.quat);
  assert.ok(right.y < -0.15, `right wing y ${right.y.toFixed(2)}`);
  assert.ok(Math.abs(nose.y) < 0.3, `nose stays near horizon ${nose.y.toFixed(2)}`);
});

// ---------- Realism: controller, motors, rotor aerodynamics, wind, contacts ----------
const still = (thr) => ({ roll: 0, pitch: 0, yaw: 0, throttle: thr });
const totalThrust = (d) => d.motors.reduce((a, m) => a + m.thrust, 0);
function hovering(y = 50) {
  const d = airborne(y);
  spin(d, d.hoverThrottle());
  return d;
}

test('rate response is limited by inertia and motor lag', () => {
  const d = hovering();
  const target = 200 * s.rcRate / (1 - s.superRate) * Math.PI / 180;
  let t63 = null;
  for (let i = 0; i < 96; i++) {
    d.step(DT, { roll: 1, pitch: 0, yaw: 0, throttle: d.hoverThrottle() }, s, null);
    if (t63 === null && -d.omega.z > 0.63 * target) t63 = (i + 1) * DT;
  }
  assert.ok(t63 !== null && t63 > 0.03 && t63 < 0.1, `63% rise time ${t63}`);
});

test('airmode: full roll authority even at zero throttle', () => {
  const d = hovering();
  spin(d, 0);
  run(d, { roll: 1, pitch: 0, yaw: 0, throttle: 0 }, 0.3);
  assert.ok(-d.omega.z > 6, `roll rate ${(-d.omega.z * 57.3).toFixed(0)} deg/s`);
});

test('motors saturate: a full-throttle roll costs total thrust', () => {
  const d = hovering();
  spin(d, 1);
  let min = Infinity;
  for (let i = 0; i < 36; i++) {
    d.step(DT, { roll: 1, pitch: 0, yaw: 0, throttle: 1 }, s, null);
    min = Math.min(min, totalThrust(d));
  }
  assert.ok(min < 0.95 * d.maxThrust(), `min thrust ${(min / d.maxThrust()).toFixed(2)} of max`);
});

test('propwash shakes the quad when sinking into its own wash', () => {
  const rms = (sink) => {
    const d = hovering();
    let sum = 0, n = 0;
    for (let i = 0; i < 144; i++) {
      d.vel.set(0, -sink, 0);
      d.step(DT, still(d.hoverThrottle()), s, null);
      sum += d.omega.lengthSq();
      n++;
    }
    return Math.sqrt(sum / n) * 180 / Math.PI;
  };
  const calm = rms(0), wash = rms(4);
  assert.ok(calm < 1, `calm hover shake ${calm.toFixed(1)} deg/s`);
  assert.ok(wash > 10, `propwash shake ${wash.toFixed(1)} deg/s`);
});

test('vortex ring state: thrust collapses when sinking at about the induced velocity', () => {
  const d = hovering();
  let sum = 0;
  const n = 72; // average over 0.3 s: propwash makes the instantaneous value noisy
  for (let i = 0; i < n; i++) {
    d.vel.set(0, -d.vHover, 0);
    d.step(DT, still(d.hoverThrottle()), s, null);
    sum += totalThrust(d);
  }
  const ratio = sum / n / (d.mass * 9.81);
  assert.ok(ratio < 0.75, `thrust ${(ratio * 100).toFixed(0)}% of weight`);
});

test('ground effect: more thrust close to the ground', () => {
  const thrustAt = (h) => {
    const world = new CollisionWorld();
    const d = hovering(h);
    const thr = d.hoverThrottle();
    run(d, still(thr), 0.03, world);
    return totalThrust(d);
  };
  const ratio = thrustAt(0.15) / thrustAt(5);
  assert.ok(ratio > 1.02, `thrust near the ground ${(ratio * 100).toFixed(1)}% of free air`);
});

test('wind: a hands-off hover drifts downwind', () => {
  const wind = new Wind(1);
  wind.configure(5, 90, 0); // from the east -> blows toward -X
  const d = hovering(20);
  d.mode = 'stabilize';
  for (let i = 0; i < 4 / DT; i++) {
    wind.step(DT);
    d.step(DT, still(d.hoverThrottle()), s, null, wind);
  }
  assert.ok(d.pos.x < -3, `drift x ${d.pos.x.toFixed(1)}`);
});

test('quad props lose thrust at speed: top speed 120-190 km/h', () => {
  const d = hovering(500);
  d.quat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -65 * Math.PI / 180);
  d.qEst.copy(d.quat);
  run(d, still(1), 15);
  const kmh = Math.hypot(d.vel.x, d.vel.z) * 3.6;
  assert.ok(kmh > 120 && kmh < 190, `${kmh.toFixed(0)} km/h`);
});

test('contacts: a dropped quad settles on its four motors, motionless', () => {
  const world = new CollisionWorld();
  const d = new Drone();
  d.reset(new THREE.Vector3(0, 0.6, 0), 0);
  run(d, still(0), 2, world);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(d.quat);
  assert.ok(Math.abs(d.pos.y - d.restHeight) < 0.002, `y ${d.pos.y.toFixed(4)}`);
  assert.ok(d.vel.length() < 1e-3 && d.omega.length() < 1e-3, 'at rest');
  assert.ok(up.y > 0.999 && !d.crashed, 'upright, not crashed');
});

test('contacts: clipping a pole damages that prop and spins the quad (repeatably)', () => {
  const clip = () => {
    const world = new CollisionWorld();
    world.addBox(new THREE.Vector3(0.3, 2, -2), new THREE.Vector3(0.25, 2, 0.1));
    const d = hovering(2);
    d.vel.set(0, 0, -6);
    run(d, still(d.hoverThrottle()), 0.6, world);
    return d;
  };
  const a = clip(), b = clip();
  const health = a.motors.map((m) => m.health);
  assert.ok(health[1] < 0.8 && health[0] === 1 && health[2] === 1, `health ${health.map((h) => h.toFixed(2))}`);
  assert.ok(a.omega.length() > 3, 'the hit makes it spin');
  assert.ok(a.pos.distanceTo(b.pos) < 1e-9, 'same hit, same result (no random spin)');
});

// ---------- Gusts, shelter, sensors, battery, rotor details, video link ----------
function rotationRms(windSpeed, turbulence) {
  const wind = new Wind(2);
  wind.configure(windSpeed, 90, turbulence);
  const d = hovering(15);
  d.mode = 'stabilize';
  let sum = 0, n = 0;
  for (let i = 0; i < 5 / DT; i++) {
    wind.step(DT);
    d.step(DT, still(d.hoverThrottle()), s, null, wind);
    if (i > 240) { sum += d.omega.lengthSq(); n++; }
  }
  return (Math.sqrt(sum / n) * 180) / Math.PI;
}

test('gusts rock the drone; steady wind only pushes it', () => {
  const steady = rotationRms(8, 0), gusty = rotationRms(8, 0.8);
  assert.ok(steady < 3, `steady wind rotation ${steady.toFixed(1)} deg/s`);
  assert.ok(gusty > 8, `gusty wind rotation ${gusty.toFixed(1)} deg/s`);
});

test('wind shadow behind a building, full wind above it', () => {
  const world = new CollisionWorld();
  world.addBox(new THREE.Vector3(0, 10, 0), new THREE.Vector3(10, 10, 10));
  const wind = new Wind(1);
  wind.configure(8, 0, 0); // from the north (-Z): the lee is +Z
  wind.setShelter(buildShelter(world.colliders, 0));
  const v = new THREE.Vector3();
  const lee = wind.at(new THREE.Vector3(0, 5, 25), v).length();
  const open = wind.at(new THREE.Vector3(0, 5, -30), v).length();
  const roof = wind.at(new THREE.Vector3(0, 30, 25), v).length();
  assert.ok(lee < 0.5 * open, `lee ${lee.toFixed(1)} vs open ${open.toFixed(1)} m/s`);
  assert.ok(roof > open, 'above the roof the wind is back (and stronger with height)');
});

test('battery: voltage sag under load cuts thrust, a flat pack is weaker', () => {
  const d = hovering();
  for (let i = 0; i < 0.5 / DT; i++) d.step(DT, still(1), s, null);
  assert.ok(d.current > 30, `full-throttle current ${d.current.toFixed(0)} A`);
  assert.ok(d.voltFactor < 0.92, `thrust factor under load ${d.voltFactor.toFixed(2)}`);
  const flat = hovering();
  flat.battery = 0.15;
  flat.step(DT, still(0.5), s, null);
  flat.step(DT, still(0.5), s, null);
  assert.ok(flat.voltFactor < 0.85, `flat pack thrust factor ${flat.voltFactor.toFixed(2)}`);
  assert.ok(d.mahUsed > 0, 'counts mAh');
});

test('translational lift and blade flapping', () => {
  const thrustAt = (speed) => {
    const d = hovering();
    d.vel.set(0, 0, -speed);
    d.step(DT, still(d.hoverThrottle()), s, null);
    return { T: totalThrust(d), flap: d.flapTorque.x };
  };
  const hover = thrustAt(0), fwd = thrustAt(8);
  assert.ok(fwd.T > hover.T * 1.04, `thrust gain ${(fwd.T / hover.T).toFixed(3)}`);
  assert.ok(fwd.flap > 0.005 && Math.abs(hover.flap) < 1e-6, `flapping pitches the nose up (${fwd.flap.toFixed(4)} N m)`);
});

test('D-term damps the rate overshoot', () => {
  const overshoot = (kd) => {
    const d = hovering();
    const saved = d.v.pid.kd;
    d.v.pid.kd = [kd, 0, kd];
    const target = (200 * s.rcRate) / (1 - s.superRate) * Math.PI / 180;
    let peak = 0;
    for (let i = 0; i < 0.4 / DT; i++) {
      d.step(DT, { roll: 1, pitch: 0, yaw: 0, throttle: d.hoverThrottle() }, s, null);
      peak = Math.max(peak, -d.omega.z);
    }
    d.v.pid.kd = saved;
    return peak / target - 1;
  };
  const withD = overshoot(0.8), noD = overshoot(0);
  assert.ok(withD < 0.12 && noD > withD + 0.08, `overshoot ${(withD * 100).toFixed(0)}% with D, ${(noD * 100).toFixed(0)}% without`);
});

test('the flight controller only knows a noisy estimate of its attitude', () => {
  const d = hovering();
  for (let i = 0; i < 10 / DT; i++) d.step(DT, still(d.hoverThrottle()), s, null);
  const a = new THREE.Vector3(0, 1, 0).applyQuaternion(d.quat);
  const b = new THREE.Vector3(0, 1, 0).applyQuaternion(d.qEst);
  const err = (a.angleTo(b) * 180) / Math.PI;
  assert.ok(err > 0.01 && err < 3, `estimate tilt error ${err.toFixed(2)} deg`);
  assert.ok(d.gyro.distanceTo(d.omega) > 0, 'gyro reading differs from the true rate');
});

test('video link fades with distance and behind buildings', () => {
  const world = new CollisionWorld();
  world.addBox(new THREE.Vector3(0, 10, -60), new THREE.Vector3(15, 10, 5));
  const pilot = new THREE.Vector3(0, 1.6, 0);
  const settle = (pos) => {
    const link = new VideoLink(1);
    let sum = 0;
    for (let i = 0; i < 240; i++) {
      const q = link.update(1 / 60, pos, pilot, world, 'analog');
      if (i >= 60) sum += q; // average out multipath flutter
    }
    return sum / 180;
  };
  const near = settle(new THREE.Vector3(30, 10, 0));
  const behind = settle(new THREE.Vector3(0, 5, -100));
  const far = settle(new THREE.Vector3(500, 30, 0));
  assert.ok(near > 0.9, `near ${near.toFixed(2)}`);
  assert.ok(behind < 0.6, `behind a building ${behind.toFixed(2)}`);
  assert.ok(far < 0.4, `far away ${far.toFixed(2)}`);
});

// Two drones fly into each other: each one simulates itself and sees the
// other through a peer snapshot, like the multiplayer client does.
function peerOf(d, id) {
  return {
    id,
    pos: d.pos.clone(),
    vel: d.vel.clone(),
    quat: d.quat.clone(),
    omega: d.omega.clone().applyQuaternion(d.quat),
    mass: d.mass,
    hull: d.hull,
    boundRadius: d.boundRadius,
  };
}

function headOn(speed) {
  const a = airborne(10), b = airborne(10);
  a.pos.set(-0.5, 10, 0);
  b.pos.set(0.5, 10, 0);
  a.vel.set(speed, 0, 0);
  b.vel.set(-speed, 0, 0);
  const hits = [];
  for (let i = 0; i < Math.round(0.4 / DT); i++) {
    a.peers = [peerOf(b, 2)];
    b.peers = [peerOf(a, 1)];
    a.step(DT, { throttle: 0, roll: 0, pitch: 0, yaw: 0 }, s, null);
    b.step(DT, { throttle: 0, roll: 0, pitch: 0, yaw: 0 }, s, null);
    for (const d of [a, b]) {
      for (const ev of d.events) if (ev.type === 'peerHit') hits.push(ev);
      d.events.length = 0;
    }
  }
  return { a, b, hits };
}

test('drones bounce off each other', () => {
  const { a, b, hits } = headOn(3);
  assert.ok(hits.length >= 1, 'no hit event');
  assert.ok(a.vel.x < 0 && b.vel.x > 0, `a ${a.vel.x.toFixed(2)} b ${b.vel.x.toFixed(2)}`);
  assert.ok(Math.abs(a.vel.x + b.vel.x) < 0.3, `momentum kept: a ${a.vel.x.toFixed(2)} b ${b.vel.x.toFixed(2)}`);
  assert.ok(!a.crashed && !b.crashed, 'slow bump should not crash');
});

test('hard drone collision crashes both', () => {
  const { a, b } = headOn(8);
  assert.ok(a.crashed && b.crashed);
});

test('remote hit is applied once', () => {
  const d = airborne(10);
  assert.ok(d.applyPeerHit(7, [0.65, 0, 0], [0, 0, 0], 0, 1));
  assert.ok(Math.abs(d.vel.x - 1) < 1e-6, `vel ${d.vel.x}`);
  assert.ok(!d.applyPeerHit(7, [0.65, 0, 0], [0, 0, 0], 0, 1), 'duplicate within cooldown');
});

// FBWB from level wing flight; the energy controller (TECS) flies the throttle.
// Returns the aircraft and its mean throttle over the second half.
function wingCruise(seconds, sticks = {}, d = null, type = 'vtol') {
  if (!d) {
    d = vtol(200, type);
    d.mode = 'fbwb';
    levelFlight(d, 3);
    d.vel.set(0, 0, -30);
    spin(d, 0.1);
  }
  let thr = 0, n = 0;
  for (let i = 0; i < seconds; i++) {
    fly(d, sticks, 1);
    if (i >= seconds / 2) {
      thr += d.ap.collective;
      n++;
    }
  }
  return { d, thr: thr / Math.max(n, 1) };
}

test('vtol FBWB holds the set airspeed and altitude on little throttle', () => {
  const { d, thr } = wingCruise(40);
  const kmh = d.vel.length() * 3.6;
  assert.equal(d.ap.frame, 'fw');
  assert.ok(Math.abs(kmh - DEFAULTS.vtolSpeed) < 6, `${kmh.toFixed(0)} km/h`);
  assert.ok(thr < 0.2, `throttle ${(thr * 100).toFixed(0)} %`);
  assert.ok(Math.abs(d.pos.y - 200) < 3, `altitude ${d.pos.y.toFixed(1)}`);
});

test('vtol FBWB: banked turn holds altitude, TECS pays for it with throttle', () => {
  const r = wingCruise(20);
  const y0 = r.d.pos.y;
  const level = r.d.ap.collective;
  wingCruise(8, { roll: 0.8 }, r.d);
  const kmh = r.d.vel.length() * 3.6;
  assert.ok(Math.abs(r.d.pos.y - y0) < 3, `altitude change ${(r.d.pos.y - y0).toFixed(1)} m`);
  assert.ok(kmh > DEFAULTS.vtolSpeed - 8, `${kmh.toFixed(0)} km/h`);
  assert.ok(r.d.ap.collective > level, `throttle ${level.toFixed(2)} -> ${r.d.ap.collective.toFixed(2)}`);
});

test('vtol FBWB: pitch stick climbs, W raises the target airspeed', () => {
  const { d } = wingCruise(10);
  const y0 = d.pos.y;
  wingCruise(4, { pitch: -1 }, d);
  assert.ok(d.pos.y - y0 > 10, `climbed ${(d.pos.y - y0).toFixed(1)} m`);
  const t0 = d.ap.speedTarget();
  wingCruise(3, { climb: 1 }, d);
  assert.ok(d.ap.speedTarget() - t0 > 7, `target ${(t0 * 3.6).toFixed(0)} -> ${(d.ap.speedTarget() * 3.6).toFixed(0)} km/h`);
  wingCruise(15, {}, d);
  assert.ok(Math.abs(d.vbAir.y - d.ap.speedTarget()) < 2, `airspeed ${(d.vbAir.y * 3.6).toFixed(0)} km/h`);
});

test('vtol CRUISE: holds the ground course in a crosswind', () => {
  const wind = new Wind(2);
  wind.configure(6, 90, 0); // blows toward -X, across the -Z course
  const d = vtol(200);
  d.mode = 'cruise';
  levelFlight(d, 3);
  d.vel.set(0, 0, -22);
  spin(d, 0.1);
  fly(d, {}, 20, null, wind);
  const course = Math.atan2(-d.vel.x, -d.vel.z) * 180 / Math.PI;
  assert.ok(Math.abs(course) < 4, `course ${course.toFixed(1)} deg`);
  assert.ok(Math.abs(d.pos.y - 200) < 4, `altitude ${d.pos.y.toFixed(1)}`);
});

test('vtol RTL: flies home on the wing, hovers and lands', () => {
  const world = new CollisionWorld();
  const d = vtol(0);
  d.mode = 'qhover';
  fly(d, {}, 0.5, world);
  fly(d, { climb: 1 }, 6, world);
  d.mode = 'fbwb';
  fly(d, {}, 15, world); // ~300 m out
  assert.ok(d.pos.length() > 200, `distance ${d.pos.length().toFixed(0)}`);
  d.mode = 'rtl';
  const msgs = fly(d, {}, 90, world);
  assert.ok(msgs.includes('HOVER MODU') && msgs.includes('INIS TAMAM — DISARM'), `messages: ${msgs.join(', ')}`);
  assert.ok(!d.armed && !d.crashed, 'landed and disarmed');
  assert.ok(Math.hypot(d.pos.x, d.pos.z) < 3, `landed ${Math.hypot(d.pos.x, d.pos.z).toFixed(1)} m from home`);
});

// ---------- Mini VTOL (0.5 m span) ----------
test('mini vtol hovers on its tail', () => {
  const d = vtol(10, 'minivtol');
  spin(d, d.hoverThrottle());
  for (let i = 0; i < 3 / DT; i++) d.step(DT, { roll: 0, pitch: 0, yaw: 0, throttle: d.hoverThrottle() }, s, null);
  assert.ok(Math.abs(d.pos.y - 10) < 1, `y = ${d.pos.y.toFixed(2)}`);
  assert.ok(d.omega.length() < 0.2, `spinning ${d.omega.length().toFixed(2)} rad/s`);
});

test('mini vtol FBWB holds the set airspeed level on little throttle', () => {
  const { d, thr } = wingCruise(40, {}, null, 'minivtol');
  const kmh = d.vel.length() * 3.6;
  assert.ok(Math.abs(kmh - DEFAULTS.vtolSpeed) < 6, `${kmh.toFixed(0)} km/h`);
  assert.ok(thr < 0.2, `throttle ${(thr * 100).toFixed(0)} %`);
  assert.ok(Math.abs(d.pos.y - 200) < 3, `altitude ${d.pos.y.toFixed(1)}`);
});

test('mini vtol: QHOVER -> FBWB transition and back to QHOVER', () => {
  const d = vtol(80, 'minivtol');
  d.mode = 'qhover';
  spin(d, d.hoverThrottle());
  fly(d, {}, 1);
  d.mode = 'fbwb';
  fly(d, {}, 6);
  assert.ok(d.ap.frame === 'fw' && d.flightBlend() > 0.9, `blend ${d.flightBlend().toFixed(2)}`);
  assert.ok(d.vel.length() > 18, `speed ${d.vel.length().toFixed(1)}`);
  assert.ok(Math.abs(d.pos.y - 80) < 5, `altitude ${d.pos.y.toFixed(1)}`);
  d.mode = 'qhover';
  fly(d, {}, 6);
  assert.ok(d.ap.frame === 'hover' && noseElevDeg(d) > 80, `nose ${noseElevDeg(d).toFixed(1)}`);
});

// ---------- Swept-wing VTOL (0.6 m fuselage) ----------
test('swept-wing vtol hovers on its tail and stands on its rods', () => {
  const d = vtol(10, 'xvtol');
  spin(d, d.hoverThrottle());
  for (let i = 0; i < 3 / DT; i++) d.step(DT, { roll: 0, pitch: 0, yaw: 0, throttle: d.hoverThrottle() }, s, null);
  assert.ok(Math.abs(d.pos.y - 10) < 1, `y = ${d.pos.y.toFixed(2)}`);
  assert.ok(d.omega.length() < 0.2, `spinning ${d.omega.length().toFixed(2)} rad/s`);
  // Resting on the four pod feet, not on the wing tips or the fuselage
  const low = d.hull.reduce((a, h) => (h.pos.y - h.r < a.pos.y - a.r ? h : a));
  assert.equal(low.r, 0.018);
});

test('swept-wing vtol FBWB holds the set airspeed level on little throttle', () => {
  const { d, thr } = wingCruise(40, {}, null, 'xvtol');
  const kmh = d.vel.length() * 3.6;
  assert.ok(Math.abs(kmh - DEFAULTS.vtolSpeed) < 6, `${kmh.toFixed(0)} km/h`);
  assert.ok(thr < 0.25, `throttle ${(thr * 100).toFixed(0)} %`);
  assert.ok(Math.abs(d.pos.y - 200) < 3, `altitude ${d.pos.y.toFixed(1)}`);
});

test('swept-wing vtol: QHOVER -> FBWB transition and back to QHOVER', () => {
  const d = vtol(80, 'xvtol');
  d.mode = 'qhover';
  spin(d, d.hoverThrottle());
  fly(d, {}, 1);
  d.mode = 'fbwb';
  fly(d, {}, 6);
  assert.ok(d.ap.frame === 'fw' && d.flightBlend() > 0.9, `blend ${d.flightBlend().toFixed(2)}`);
  assert.ok(d.vel.length() > 18, `speed ${d.vel.length().toFixed(1)}`);
  assert.ok(Math.abs(d.pos.y - 80) < 5, `altitude ${d.pos.y.toFixed(1)}`);
  d.mode = 'qhover';
  fly(d, {}, 6);
  assert.ok(d.ap.frame === 'hover' && noseElevDeg(d) > 80, `nose ${noseElevDeg(d).toFixed(1)}`);
});

test('swept-wing vtol RTL: flies home on the wing, hovers and lands', () => {
  const world = new CollisionWorld();
  const d = vtol(0, 'xvtol');
  d.mode = 'qhover';
  fly(d, {}, 0.5, world);
  fly(d, { climb: 1 }, 6, world);
  d.mode = 'fbwb';
  fly(d, {}, 15, world);
  assert.ok(d.pos.length() > 150, `distance ${d.pos.length().toFixed(0)}`);
  d.mode = 'rtl';
  const msgs = fly(d, {}, 90, world);
  assert.ok(msgs.includes('INIS TAMAM — DISARM'), `messages: ${msgs.join(', ')}`);
  assert.ok(!d.armed && !d.crashed, 'landed and disarmed');
  assert.ok(Math.hypot(d.pos.x, d.pos.z) < 3, `landed ${Math.hypot(d.pos.x, d.pos.z).toFixed(1)} m from home`);
});

// ---------- Autopilot (ArduPilot-style modes) ----------
test('sqrt controller: linear near the target, sqrt-limited far away, never overshoots', () => {
  assert.equal(sqrtController(0.1, 2, 10, 0.01), 0.2);
  // Far out: the rate that still stops in time at accMax
  const far = sqrtController(100, 2, 10, 0.01);
  assert.ok(Math.abs(far - Math.sqrt(2 * 10 * (100 - 10 / 4 / 2))) < 1e-9, `far ${far}`);
  // One step can't jump past the target
  assert.equal(sqrtController(0.001, 1000, 0, 0.01), 0.1);
  assert.ok(cruiseThrottle(VTOL_SPEED) > 0.03 && cruiseThrottle(VTOL_SPEED) < 0.1);
});

test('ALT HOLD: holds altitude hands-off, W climbs, released it stops', () => {
  const d = airborne(10);
  d.mode = 'althold';
  spin(d, d.hoverThrottle());
  fly(d, {}, 3);
  assert.ok(Math.abs(d.pos.y - 10) < 0.5, `y ${d.pos.y.toFixed(2)}`);
  fly(d, { climb: 1 }, 2);
  assert.ok(d.pos.y > 17, `climbed to ${d.pos.y.toFixed(1)}`);
  fly(d, {}, 1.5);
  const y = d.pos.y;
  fly(d, {}, 3);
  assert.ok(Math.abs(d.pos.y - y) < 0.5 && Math.abs(d.vel.y) < 0.3, `y ${y.toFixed(1)} -> ${d.pos.y.toFixed(1)}`);
});

test('ALT HOLD: armed on the ground stays put, W takes off, S lands and idles', () => {
  const world = new CollisionWorld();
  const d = airborne(0);
  d.mode = 'althold';
  fly(d, {}, 1, world);
  assert.ok(d.ap.landed && d.ap.collective === 0, 'idle on the ground');
  fly(d, { climb: 1 }, 1.5, world);
  assert.ok(d.pos.y > 3, `took off to ${d.pos.y.toFixed(1)}`);
  fly(d, { climb: -1 }, 6, world);
  assert.ok(d.ap.landed && d.ap.collective === 0 && !d.crashed, `landed ${d.ap.landed} thr ${d.ap.collective}`);
});

test('LOITER: sticks fly, released it brakes to a stop and holds there in wind', () => {
  const wind = new Wind(3);
  wind.configure(5, 90, 0.2);
  const d = airborne(30);
  d.mode = 'loiter';
  spin(d, d.hoverThrottle());
  fly(d, { pitch: 1 }, 3, null, wind);
  assert.ok(d.pos.z < -20, `flew forward to z ${d.pos.z.toFixed(1)}`);
  fly(d, {}, 4, null, wind);
  const p0 = d.pos.clone();
  fly(d, {}, 6, null, wind);
  assert.ok(d.pos.distanceTo(p0) < 1.5, `drifted ${d.pos.distanceTo(p0).toFixed(2)} m in wind`);
  assert.ok(Math.abs(d.pos.y - 30) < 1, `y ${d.pos.y.toFixed(2)}`);
});

test('RTL: climbs, flies home, lands and disarms', () => {
  const world = new CollisionWorld();
  const d = airborne(0);
  d.mode = 'loiter';
  fly(d, {}, 0.5, world);
  fly(d, { climb: 1 }, 1.5, world);
  fly(d, { pitch: 1, roll: 0.5 }, 5, world);
  const out = Math.hypot(d.pos.x, d.pos.z);
  assert.ok(out > 30, `flew out ${out.toFixed(0)} m`);
  d.mode = 'rtl';
  let maxY = 0;
  for (let i = 0; i < 60 && d.armed; i++) {
    fly(d, {}, 1, world);
    maxY = Math.max(maxY, d.pos.y);
  }
  assert.ok(maxY > 14, `return altitude ${maxY.toFixed(1)}`);
  assert.ok(!d.armed && !d.crashed, 'landed and disarmed');
  assert.ok(Math.hypot(d.pos.x, d.pos.z) < 1.5, `landed ${Math.hypot(d.pos.x, d.pos.z).toFixed(2)} m from home`);
});

test('vtol QLOITER: holds position on its tail in wind', () => {
  const wind = new Wind(4);
  wind.configure(4, 0, 0.2);
  const d = vtol(30);
  d.mode = 'qloiter';
  spin(d, d.hoverThrottle());
  fly(d, {}, 4, null, wind);
  const p0 = d.pos.clone();
  fly(d, {}, 8, null, wind);
  assert.ok(d.pos.distanceTo(p0) < 1.5, `drifted ${d.pos.distanceTo(p0).toFixed(2)} m`);
  assert.equal(d.ap.frame, 'hover');
});

// ---------- AUTO / GUIDED (missions from a ground station) ----------
const item = (cmd, x, z, alt, p = {}) => ({ cmd, p1: 0, p2: 0, p3: 0, p4: 0, x, z, alt, hasPos: x != null, ...p });
const HOME = item(16, 0, 0, 0);

// Flies until disarmed (or time is up); returns messages and mission events
function flyMission(d, seconds, world) {
  const out = { msgs: [], reached: [], minDist: new Map(), maxY: 0 };
  for (let t = 0; t < seconds && d.armed; t += 0.25) {
    for (let i = 0; i < 60; i++) {
      d.step(DT, { roll: 0, pitch: 0, yaw: 0, throttle: 0, climb: 0 }, s, world);
      for (const e of d.events) {
        if (e.type === 'ap') out.msgs.push(e.text);
        if (e.type === 'mission' && e.kind === 'reached') out.reached.push(e.seq);
      }
      d.events.length = 0;
    }
    out.maxY = Math.max(out.maxY, d.pos.y);
    d.ap.mission.items.forEach((it, i) => {
      if (!it.hasPos) return;
      const dist = Math.hypot(d.pos.x - it.x, d.pos.z - it.z);
      out.minDist.set(i, Math.min(out.minDist.get(i) ?? Infinity, dist));
    });
  }
  return out;
}

test('AUTO (quad): takes off, flies the waypoints, lands at the end and disarms', () => {
  const world = new CollisionWorld();
  const d = airborne(0);
  d.ap.mission.setItems([HOME, item(22, null, null, 10), item(16, 0, -40, 15), item(16, 30, -40, 15), item(21, null, null, 0)]);
  d.mode = 'auto';
  const r = flyMission(d, 60, world);
  assert.ok(!d.armed && !d.crashed, `armed ${d.armed} crashed ${d.crashed}; ${r.msgs.join(', ')}`);
  assert.deepEqual(r.reached, [1, 2, 3], `reached ${r.reached}`);
  assert.ok(r.maxY > 14 && r.maxY < 17.5, `max height ${r.maxY.toFixed(1)}`);
  assert.ok(Math.hypot(d.pos.x - 30, d.pos.z + 40) < 2, `landed at ${d.pos.x.toFixed(1)}, ${d.pos.z.toFixed(1)}`);
});

test('AUTO (quad): no mission -> refused, stays in the previous mode', () => {
  const d = airborne(20);
  d.mode = 'loiter';
  spin(d, d.hoverThrottle());
  fly(d, {}, 0.5);
  d.mode = 'auto';
  const msgs = fly(d, {}, 0.5);
  assert.ok(msgs.includes('GOREV YOK') && d.mode === 'loiter', `mode ${d.mode}`);
});

test('AUTO: DO_JUMP repeats, DO_CHANGE_SPEED speeds up, LOITER_TURNS circles', () => {
  const d = airborne(20);
  spin(d, d.hoverThrottle());
  d.ap.mission.setItems([
    HOME,
    item(178, null, null, 0, { p1: 1, p2: 4 }),
    item(16, 0, -10, 20),
    item(16, 10, -10, 20),
    item(177, null, null, 0, { p1: 2, p2: 1 }),
    item(18, 0, 0, 20, { p1: 1, p3: 6 }),
  ]);
  d.mode = 'auto';
  const r = flyMission(d, 70, null);
  assert.deepEqual(r.reached.slice(0, 5), [2, 3, 2, 3, 5], `reached ${r.reached}`);
  assert.equal(d.ap.wpSpeed(), 4);
  assert.ok(r.msgs.includes('GOREV TAMAM'), r.msgs.join(', '));
});

test('GUIDED (quad): take-off command, then "fly to here" and hold', () => {
  const world = new CollisionWorld();
  const d = airborne(0);
  d.mode = 'guided';
  fly(d, {}, 0.5, world);
  assert.equal(d.ap.setGuidedTarget(20, -20, 12), 'ONCE KALKIS');
  assert.equal(d.ap.takeoff(8), null);
  fly(d, {}, 6, world);
  assert.ok(Math.abs(d.pos.y - d.ap.home.y - 8) < 0.7, `height ${d.pos.y.toFixed(1)}`);
  assert.equal(d.ap.setGuidedTarget(20, -20, d.ap.home.y + 12), null);
  fly(d, {}, 12, world);
  assert.ok(Math.hypot(d.pos.x - 20, d.pos.z + 20) < 1, `at ${d.pos.x.toFixed(1)}, ${d.pos.z.toFixed(1)}`);
  assert.ok(Math.abs(d.pos.y - d.ap.home.y - 12) < 0.7, `height ${d.pos.y.toFixed(1)}`);
});

test('AUTO (vtol): VTOL take-off, wing flight round the waypoints, VTOL landing at home', () => {
  const world = new CollisionWorld();
  const d = vtol(0);
  d.ap.mission.setItems([HOME, item(84, null, null, 20), item(16, 0, -400, 40), item(16, 300, -400, 40), item(85, 0, 0, 0)]);
  d.mode = 'auto';
  const r = flyMission(d, 180, world);
  assert.ok(r.msgs.includes('UCAK MODU') && r.msgs.includes('HOVER MODU'), r.msgs.join(', '));
  assert.ok(!d.armed && !d.crashed, `armed ${d.armed} crashed ${d.crashed}; ${r.msgs.join(', ')}`);
  assert.deepEqual(r.reached, [1, 2, 3], `reached ${r.reached}`);
  assert.ok(r.minDist.get(2) < 35 && r.minDist.get(3) < 35, `passed ${r.minDist.get(2).toFixed(0)} / ${r.minDist.get(3).toFixed(0)} m from the waypoints`);
  assert.ok(Math.hypot(d.pos.x, d.pos.z) < 3, `landed ${Math.hypot(d.pos.x, d.pos.z).toFixed(1)} m from home`);
});

// Strong, gusty wind: the gusts shake the airspeed, but the aircraft must
// neither chase them with pitch nor wander off its height (straight or turning)
function gustyWing(roll) {
  const wind = new Wind(7);
  wind.configure(8, 60, 0.6);
  const d = vtol(150);
  d.mode = 'fbwb';
  levelFlight(d, 3);
  d.vel.set(0, 0, -22);
  spin(d, 0.1);
  fly(d, { roll }, 12, null, wind);
  const ys = [], ps = [];
  for (let i = 0; i < 20 * 4; i++) {
    fly(d, { roll }, 0.25, null, wind);
    ys.push(d.pos.y);
    ps.push(noseElevDeg(d));
  }
  const sd = (a) => {
    const m = a.reduce((x, y) => x + y) / a.length;
    return [m, Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length)];
  };
  return { d, alt: sd(ys), pitch: sd(ps) };
}

test('vtol FBWB in strong gusty wind: holds its height, no pitch see-saw', () => {
  for (const roll of [0, 0.6]) {
    const { d, alt, pitch } = gustyWing(roll);
    assert.ok(!d.crashed);
    assert.ok(Math.abs(alt[0] - 150) < 2 && alt[1] < 1.5, `roll ${roll}: height ${alt[0].toFixed(1)} ± ${alt[1].toFixed(2)} m`);
    assert.ok(pitch[1] < 5, `roll ${roll}: pitch ± ${pitch[1].toFixed(1)} deg`);
  }
});

test('vtol: a speed target above top speed is flown level, not dived for (TECS)', () => {
  const { d } = wingCruise(5);
  d.mode = 'guided';
  fly(d, {}, 0.2);
  assert.equal(d.ap.setGuidedTarget(0, -20000, 200), null);
  d.ap.guidedSpeed = 90; // 324 km/h: more than it can do level
  let minY = Infinity;
  for (let i = 0; i < 40; i++) {
    fly(d, {}, 1);
    minY = Math.min(minY, d.pos.y);
  }
  assert.ok(!d.crashed, 'crashed');
  assert.ok(minY > 194, `sank to ${minY.toFixed(1)} m (from 200)`);
  assert.ok(d.vbAir.y > 60, `airspeed ${(d.vbAir.y * 3.6).toFixed(0)} km/h`);
});

test('GUIDED (vtol): flies to the point on the wing and circles it', () => {
  const { d } = wingCruise(5);
  d.mode = 'guided';
  fly(d, {}, 0.2);
  assert.equal(d.ap.setGuidedTarget(400, -300, 220), null);
  fly(d, {}, 60);
  const R = d.vel.length() > 0 ? Math.hypot(d.pos.x - 400, d.pos.z + 300) : 0;
  const loiter = d.v.ap.fw.loiterRadius;
  assert.equal(d.ap.frame, 'fw');
  assert.ok(Math.abs(R - loiter) < 15, `circling at ${R.toFixed(0)} m (loiter radius ${loiter})`);
  assert.ok(Math.abs(d.pos.y - 220) < 6, `height ${d.pos.y.toFixed(1)}`);
});

console.log(failed ? `\n${failed} test(s) failed` : '\nall tests passed');
process.exit(failed ? 1 : 0);
