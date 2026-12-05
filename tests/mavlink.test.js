import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Drone } from '../src/physics/drone.js';
import { CollisionWorld } from '../src/physics/collision.js';
import { DEFAULTS } from '../src/settings.js';
import { MSG, encode, Parser } from '../src/mavlink/protocol.js';
import { MavlinkVehicle } from '../src/mavlink/vehicle.js';
import { ORIGIN, toGeo, toLocal } from '../src/mavlink/geo.js';

// A scripted ground station talking MAVLink bytes to the simulated vehicle.

const DT = 1 / 240;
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

// ArduPilot's generated CRC_EXTRA values: if a field were misspelled, typed or
// ordered wrongly here, its computed seed would differ
const KNOWN_CRC = {
  HEARTBEAT: 50, SYS_STATUS: 124, SYSTEM_TIME: 137, SET_MODE: 89, PARAM_REQUEST_READ: 214, PARAM_REQUEST_LIST: 159,
  PARAM_VALUE: 220, PARAM_SET: 168, GPS_RAW_INT: 24, ATTITUDE: 39, GLOBAL_POSITION_INT: 104, SERVO_OUTPUT_RAW: 222,
  MISSION_ITEM: 254, MISSION_REQUEST: 230, MISSION_SET_CURRENT: 28, MISSION_CURRENT: 28, MISSION_REQUEST_LIST: 132,
  MISSION_COUNT: 221, MISSION_CLEAR_ALL: 232, MISSION_ITEM_REACHED: 11, MISSION_ACK: 153, MISSION_REQUEST_INT: 196,
  NAV_CONTROLLER_OUTPUT: 183, REQUEST_DATA_STREAM: 148, MISSION_ITEM_INT: 38, VFR_HUD: 20, COMMAND_INT: 158,
  COMMAND_LONG: 152, COMMAND_ACK: 143, SET_POSITION_TARGET_GLOBAL_INT: 5, AUTOPILOT_VERSION: 178,
  EKF_STATUS_REPORT: 71, HOME_POSITION: 104, STATUSTEXT: 83,
};

test('message definitions match ArduPilot (CRC_EXTRA, lengths)', () => {
  for (const [name, crc] of Object.entries(KNOWN_CRC)) assert.equal(MSG.byName[name].crcExtra, crc, name);
  assert.equal(MSG.byName.HEARTBEAT.length, 9);
  assert.equal(MSG.byName.MISSION_ITEM_INT.length, 38);
  assert.equal(MSG.byName.HOME_POSITION.length, 52);
});

test('frames: v2 round trip with trimmed payload, resync after garbage, split chunks, v1', () => {
  const got = [];
  const p = new Parser((m) => got.push(m));
  const a = encode('COMMAND_LONG', { target_system: 1, target_component: 1, command: 400, param1: 1 }, 7, 255, 190);
  assert.ok(a.length < 10 + 33 + 2, 'trailing zeros trimmed');
  const b = encode('PARAM_VALUE', { param_id: 'WPNAV_SPEED', param_value: 1000, param_type: 9, param_count: 3, param_index: 2 }, 8, 1, 1);
  // A frame with a broken checksum first: dropped, the parser resyncs
  const bad = encode('COMMAND_LONG', { target_system: 1, target_component: 1, command: 999 }, 6, 255, 190);
  bad[bad.length - 1] ^= 0xff;
  const all = new Uint8Array([0x00, 0x55, ...bad, ...a, 0x00, ...b]);
  p.push(all.subarray(0, 20));
  p.push(all.subarray(20));
  assert.equal(got.length, 2);
  assert.equal(got[0].fields.command, 400);
  assert.equal(got[0].fields.param1, 1);
  assert.equal(got[0].sysid, 255);
  assert.equal(got[1].fields.param_id, 'WPNAV_SPEED');
  assert.equal(got[1].fields.param_value, 1000);
  // MAVLink 1 heartbeat from an old ground station
  const hb = MSG.byName.HEARTBEAT;
  const v1 = [0xfe, 9, 0, 255, 190, 0, 0, 0, 0, 0, 6, 8, 0, 0, 3];
  let crc = 0xffff;
  const acc = (c, x) => {
    let t = x ^ (c & 0xff);
    t = (t ^ (t << 4)) & 0xff;
    return ((c >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xffff;
  };
  for (const x of v1.slice(1)) crc = acc(crc, x);
  crc = acc(crc, hb.crcExtra);
  p.push(new Uint8Array([...v1, crc & 0xff, crc >> 8]));
  assert.equal(got.length, 3);
  assert.equal(got[2].name, 'HEARTBEAT');
  assert.equal(got[2].fields.type, 6);
  assert.equal(got[2].v2, false);
});

test('geo: world metres <-> lat / lon around the origin', () => {
  const g = toGeo(100, -200);
  assert.ok(g.lat > ORIGIN.lat && g.lon > ORIGIN.lon, 'north-east of the origin');
  const l = toLocal(g.lat, g.lon);
  assert.ok(Math.abs(l.x - 100) < 1e-6 && Math.abs(l.z + 200) < 1e-6);
});

// ---------- A ground station session ----------
function session(type = 'quad', y = 0) {
  const d = new Drone();
  d.setVehicle(type);
  d.reset(new THREE.Vector3(0, y, 0), 0);
  const settings = { values: { ...DEFAULTS }, set(k, v) { this.values[k] = v; } };
  const hooks = {
    drone: d,
    settings,
    canCommand: () => true,
    arm: () => {
      if (d.mode === 'auto' && d.ap.mission.count < 2) return 'GOREV YOK';
      d.armed = true;
      return null;
    },
    disarm: (force) => {
      if (!force && !d.onGround) return 'IN AIR';
      d.armed = false;
      return null;
    },
    setMode: (id) => {
      d.mode = id;
      return null;
    },
  };
  const v = new MavlinkVehicle(hooks);
  const inbox = [];
  const parser = new Parser((m) => inbox.push(m));
  v.out = (bytes) => parser.push(bytes);
  let seq = 0;
  const gcs = (name, fields) => v.receive(encode(name, { target_system: 1, target_component: 1, ...fields }, seq++, 255, 190));
  gcs('HEARTBEAT', { type: 6, autopilot: 8, mavlink_version: 3 });
  const s = { d, v, inbox, gcs, settings, now: 0 };
  // Steps the sim (and the link's clock) for `seconds`, the GCS answering
  // mission requests from `upload`
  s.run = (seconds, world = null, upload = null) => {
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      d.step(DT, { roll: 0, pitch: 0, yaw: 0, throttle: 0, climb: 0 }, settings.values, world);
      for (const e of d.events) v.onEvent(e);
      d.events.length = 0;
      s.now += DT * 1000;
      if (i % 4 === 0) v.update(s.now);
      if (upload) answerUploads(s, upload);
    }
  };
  s.take = (name) => {
    const out = inbox.filter((m) => m.name === name);
    for (let i = inbox.length - 1; i >= 0; i--) if (inbox[i].name === name) inbox.splice(i, 1);
    return out;
  };
  s.ack = (command) => s.take('COMMAND_ACK').find((m) => m.fields.command === command)?.fields.result;
  return s;
}

function answerUploads(s, items) {
  for (const r of s.take('MISSION_REQUEST_INT')) {
    const it = items[r.fields.seq];
    s.gcs('MISSION_ITEM_INT', { seq: r.fields.seq, frame: 3, current: 0, autocontinue: 1, ...it });
  }
}

// Mission Planner style item: lat / lon of a point `north`, `east` metres from the origin
function wp(command, north, east, alt, extra = {}) {
  const g = north == null ? { lat: 0, lon: 0 } : toGeo(east, -north);
  return { command, x: Math.round(g.lat * 1e7), y: Math.round(g.lon * 1e7), z: alt, ...extra };
}

function upload(s, items) {
  s.gcs('MISSION_COUNT', { count: items.length, mission_type: 0 });
  for (let i = 0; i < items.length + 2; i++) {
    s.v.update((s.now += 10));
    answerUploads(s, items);
  }
  return s.take('MISSION_ACK');
}

test('telemetry: heartbeat (ArduCopter, mode), position on the map, attitude', () => {
  const s = session('quad', 0);
  s.d.mode = 'loiter';
  s.v.update(0);
  const hb = s.take('HEARTBEAT')[0].fields;
  assert.equal(hb.autopilot, 3);
  assert.equal(hb.type, 2);
  assert.equal(hb.custom_mode, 5); // LOITER
  assert.equal(hb.base_mode & 128, 0, 'disarmed');
  const gp = s.take('GLOBAL_POSITION_INT')[0].fields;
  assert.ok(Math.abs(gp.lat / 1e7 - ORIGIN.lat) < 1e-5 && Math.abs(gp.lon / 1e7 - ORIGIN.lon) < 1e-5);
  const att = s.take('ATTITUDE')[0].fields;
  assert.ok(Math.abs(att.roll) < 0.05 && Math.abs(att.pitch) < 0.05 && Math.abs(att.yaw) < 0.05, 'level, facing north');
});

test('telemetry: tail-sitter reports as an ArduPlane, Q-mode numbers', () => {
  const s = session('vtol', 0);
  s.d.mode = 'qhover';
  s.v.update(0);
  const hb = s.take('HEARTBEAT')[0].fields;
  assert.equal(hb.type, 1);
  assert.equal(hb.custom_mode, 18);
});

test('parameters: full list, then a PARAM_SET changes the autopilot live', () => {
  const s = session('quad', 0);
  s.gcs('PARAM_REQUEST_LIST', {});
  for (let i = 0; i < 10; i++) s.v.update((s.now += 20));
  const list = s.take('PARAM_VALUE');
  const count = list[0].fields.param_count;
  assert.equal(list.length, count);
  assert.deepEqual(list.map((m) => m.fields.param_index), [...Array(count).keys()]);
  const speed = list.find((m) => m.fields.param_id === 'WPNAV_SPEED');
  assert.ok(Math.abs(speed.fields.param_value - s.d.v.ap.wpSpeed * 100) < 1e-3);
  const old = s.d.v.ap.wpSpeed;
  s.gcs('PARAM_SET', { param_id: 'WPNAV_SPEED', param_value: 750, param_type: 9 });
  const back = s.take('PARAM_VALUE')[0].fields;
  assert.equal(back.param_value, 750);
  assert.equal(s.d.v.ap.wpSpeed, 7.5);
  s.d.v.ap.wpSpeed = old;
});

test('mission upload and download (item 0 = home)', () => {
  const s = session('quad', 0);
  const items = [wp(16, 0, 0, 0, { frame: 0 }), wp(22, null, null, 10), wp(16, 40, 0, 15), wp(21, null, null, 0)];
  const acks = upload(s, items);
  assert.equal(acks.length, 1);
  assert.equal(acks[0].fields.type, 0);
  const local = s.d.ap.mission.items;
  assert.equal(local.length, 4);
  assert.ok(Math.abs(local[2].z + 40) < 0.05 && Math.abs(local[2].x) < 0.05, `wp at ${local[2].x}, ${local[2].z}`);
  assert.equal(local[2].alt, 15);
  assert.ok(!local[1].hasPos);
  s.gcs('MISSION_REQUEST_LIST', { mission_type: 0 });
  assert.equal(s.take('MISSION_COUNT')[0].fields.count, 4);
  s.gcs('MISSION_REQUEST_INT', { seq: 2, mission_type: 0 });
  const it = s.take('MISSION_ITEM_INT')[0].fields;
  assert.equal(it.x, items[2].x);
  assert.equal(it.command, 16);
  s.gcs('MISSION_REQUEST_INT', { seq: 0, mission_type: 0 });
  assert.equal(s.take('MISSION_ITEM_INT')[0].fields.frame, 0); // home, absolute
});

test('AUTO from the ground station: mode, arm, flies the mission, reports progress, lands', () => {
  const world = new CollisionWorld();
  const s = session('quad', 0);
  upload(s, [wp(16, 0, 0, 0), wp(22, null, null, 10), wp(16, 30, 0, 12), wp(16, 30, 20, 12), wp(21, null, null, 0)]);
  s.gcs('COMMAND_LONG', { command: 176, param1: 1, param2: 3 }); // DO_SET_MODE AUTO
  assert.equal(s.ack(176), 0);
  s.gcs('COMMAND_LONG', { command: 400, param1: 1 });
  assert.equal(s.ack(400), 0);
  assert.ok(s.d.armed);
  let maxAlt = 0;
  for (let t = 0; t < 70 && s.d.armed; t++) {
    s.run(1, world);
    const gp = s.take('GLOBAL_POSITION_INT').pop();
    if (gp) maxAlt = Math.max(maxAlt, gp.fields.relative_alt / 1000);
  }
  const reached = s.take('MISSION_ITEM_REACHED').map((m) => m.fields.seq);
  assert.deepEqual(reached, [1, 2, 3]);
  assert.ok(!s.d.armed && !s.d.crashed, 'landed and disarmed');
  assert.ok(maxAlt > 11 && maxAlt < 14, `max relative alt ${maxAlt.toFixed(1)}`);
  const end = toGeo(s.d.pos.x, s.d.pos.z);
  const target = toGeo(20, -30);
  assert.ok(Math.abs(end.lat - target.lat) < 2e-5 && Math.abs(end.lon - target.lon) < 2e-5, 'landed on the last waypoint');
  assert.ok(s.take('STATUSTEXT').some((m) => m.fields.text.startsWith('INIS TAMAM')), 'landing reported');
});

test('GUIDED: take-off command, "fly to here" (MISSION_ITEM_INT current=2), unsupported mode refused', () => {
  const world = new CollisionWorld();
  const s = session('quad', 0);
  s.gcs('SET_MODE', { base_mode: 1, custom_mode: 4 }); // GUIDED
  assert.equal(s.ack(11), 0);
  s.gcs('COMMAND_LONG', { command: 400, param1: 1 });
  s.run(0.5, world);
  s.gcs('COMMAND_LONG', { command: 22, param7: 8 }); // NAV_TAKEOFF 8 m
  assert.equal(s.ack(22), 0);
  s.run(7, world);
  assert.ok(Math.abs(s.d.pos.y - s.d.ap.home.y - 8) < 0.7, `height ${s.d.pos.y.toFixed(1)}`);
  const g = toGeo(25, -15);
  s.gcs('MISSION_ITEM_INT', { seq: 0, frame: 3, command: 16, current: 2, autocontinue: 1, x: Math.round(g.lat * 1e7), y: Math.round(g.lon * 1e7), z: 10 });
  assert.equal(s.take('MISSION_ACK')[0].fields.type, 0);
  s.run(12, world);
  assert.ok(Math.hypot(s.d.pos.x - 25, s.d.pos.z + 15) < 1, `at ${s.d.pos.x.toFixed(1)}, ${s.d.pos.z.toFixed(1)}`);
  assert.ok(Math.abs(s.d.pos.y - s.d.ap.home.y - 10) < 0.7, `height ${s.d.pos.y.toFixed(1)}`);
  s.gcs('COMMAND_LONG', { command: 176, param1: 1, param2: 7 }); // CIRCLE: not in the sim
  assert.equal(s.ack(176), 3);
  assert.equal(s.d.mode, 'guided');
  // Disarm in the air needs force
  s.gcs('COMMAND_LONG', { command: 400, param1: 0 });
  assert.equal(s.ack(400), 4);
  assert.ok(s.d.armed);
});

test('arming in AUTO without a mission is refused with a PreArm message', () => {
  const s = session('quad', 0);
  s.d.mode = 'auto';
  s.gcs('COMMAND_LONG', { command: 400, param1: 1 });
  assert.equal(s.ack(400), 4);
  assert.ok(!s.d.armed);
  assert.ok(s.take('STATUSTEXT').some((m) => m.fields.text.startsWith('PreArm')));
});

console.log(failed ? `\n${failed} test(s) failed` : '\nall mavlink tests passed');
process.exit(failed ? 1 : 0);
