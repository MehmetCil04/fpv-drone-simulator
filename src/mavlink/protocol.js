// Minimal MAVLink v2 (sends v2, reads v1 and v2) for the messages a ground
// station such as Mission Planner or QGroundControl uses with ArduPilot.
//
// Messages are written as in the MAVLink XML (common.xml / ardupilotmega.xml):
// fields in XML order, '|' starts the extension fields. Wire order and the
// CRC_EXTRA seed are worked out from that, exactly as mavgen does.

const DEFS = `
0 HEARTBEAT: uint8_t type, uint8_t autopilot, uint8_t base_mode, uint32_t custom_mode, uint8_t system_status, uint8_t mavlink_version
1 SYS_STATUS: uint32_t onboard_control_sensors_present, uint32_t onboard_control_sensors_enabled, uint32_t onboard_control_sensors_health, uint16_t load, uint16_t voltage_battery, int16_t current_battery, int8_t battery_remaining, uint16_t drop_rate_comm, uint16_t errors_comm, uint16_t errors_count1, uint16_t errors_count2, uint16_t errors_count3, uint16_t errors_count4
2 SYSTEM_TIME: uint64_t time_unix_usec, uint32_t time_boot_ms
11 SET_MODE: uint8_t target_system, uint8_t base_mode, uint32_t custom_mode
20 PARAM_REQUEST_READ: uint8_t target_system, uint8_t target_component, char[16] param_id, int16_t param_index
21 PARAM_REQUEST_LIST: uint8_t target_system, uint8_t target_component
22 PARAM_VALUE: char[16] param_id, float param_value, uint8_t param_type, uint16_t param_count, uint16_t param_index
23 PARAM_SET: uint8_t target_system, uint8_t target_component, char[16] param_id, float param_value, uint8_t param_type
24 GPS_RAW_INT: uint64_t time_usec, uint8_t fix_type, int32_t lat, int32_t lon, int32_t alt, uint16_t eph, uint16_t epv, uint16_t vel, uint16_t cog, uint8_t satellites_visible
30 ATTITUDE: uint32_t time_boot_ms, float roll, float pitch, float yaw, float rollspeed, float pitchspeed, float yawspeed
33 GLOBAL_POSITION_INT: uint32_t time_boot_ms, int32_t lat, int32_t lon, int32_t alt, int32_t relative_alt, int16_t vx, int16_t vy, int16_t vz, uint16_t hdg
36 SERVO_OUTPUT_RAW: uint32_t time_usec, uint8_t port, uint16_t servo1_raw, uint16_t servo2_raw, uint16_t servo3_raw, uint16_t servo4_raw, uint16_t servo5_raw, uint16_t servo6_raw, uint16_t servo7_raw, uint16_t servo8_raw
39 MISSION_ITEM: uint8_t target_system, uint8_t target_component, uint16_t seq, uint8_t frame, uint16_t command, uint8_t current, uint8_t autocontinue, float param1, float param2, float param3, float param4, float x, float y, float z | uint8_t mission_type
40 MISSION_REQUEST: uint8_t target_system, uint8_t target_component, uint16_t seq | uint8_t mission_type
41 MISSION_SET_CURRENT: uint8_t target_system, uint8_t target_component, uint16_t seq
42 MISSION_CURRENT: uint16_t seq | uint16_t total, uint8_t mission_state, uint8_t mission_mode
43 MISSION_REQUEST_LIST: uint8_t target_system, uint8_t target_component | uint8_t mission_type
44 MISSION_COUNT: uint8_t target_system, uint8_t target_component, uint16_t count | uint8_t mission_type
45 MISSION_CLEAR_ALL: uint8_t target_system, uint8_t target_component | uint8_t mission_type
46 MISSION_ITEM_REACHED: uint16_t seq
47 MISSION_ACK: uint8_t target_system, uint8_t target_component, uint8_t type | uint8_t mission_type
51 MISSION_REQUEST_INT: uint8_t target_system, uint8_t target_component, uint16_t seq | uint8_t mission_type
62 NAV_CONTROLLER_OUTPUT: float nav_roll, float nav_pitch, int16_t nav_bearing, int16_t target_bearing, uint16_t wp_dist, float alt_error, float aspd_error, float xtrack_error
66 REQUEST_DATA_STREAM: uint8_t target_system, uint8_t target_component, uint8_t req_stream_id, uint16_t req_message_rate, uint8_t start_stop
73 MISSION_ITEM_INT: uint8_t target_system, uint8_t target_component, uint16_t seq, uint8_t frame, uint16_t command, uint8_t current, uint8_t autocontinue, float param1, float param2, float param3, float param4, int32_t x, int32_t y, float z | uint8_t mission_type
74 VFR_HUD: float airspeed, float groundspeed, int16_t heading, uint16_t throttle, float alt, float climb
75 COMMAND_INT: uint8_t target_system, uint8_t target_component, uint8_t frame, uint16_t command, uint8_t current, uint8_t autocontinue, float param1, float param2, float param3, float param4, int32_t x, int32_t y, float z
76 COMMAND_LONG: uint8_t target_system, uint8_t target_component, uint16_t command, uint8_t confirmation, float param1, float param2, float param3, float param4, float param5, float param6, float param7
77 COMMAND_ACK: uint16_t command, uint8_t result | uint8_t progress, int32_t result_param2, uint8_t target_system, uint8_t target_component
86 SET_POSITION_TARGET_GLOBAL_INT: uint32_t time_boot_ms, uint8_t target_system, uint8_t target_component, uint8_t coordinate_frame, uint16_t type_mask, int32_t lat_int, int32_t lon_int, float alt, float vx, float vy, float vz, float afx, float afy, float afz, float yaw, float yaw_rate
148 AUTOPILOT_VERSION: uint64_t capabilities, uint32_t flight_sw_version, uint32_t middleware_sw_version, uint32_t os_sw_version, uint32_t board_version, uint8_t[8] flight_custom_version, uint8_t[8] middleware_custom_version, uint8_t[8] os_custom_version, uint16_t vendor_id, uint16_t product_id, uint64_t uid
193 EKF_STATUS_REPORT: uint16_t flags, float velocity_variance, float pos_horiz_variance, float pos_vert_variance, float compass_variance, float terrain_alt_variance
242 HOME_POSITION: int32_t latitude, int32_t longitude, int32_t altitude, float x, float y, float z, float[4] q, float approach_x, float approach_y, float approach_z
253 STATUSTEXT: uint8_t severity, char[50] text
`;

const SIZE = { char: 1, uint8_t: 1, int8_t: 1, uint16_t: 2, int16_t: 2, uint32_t: 4, int32_t: 4, float: 4, uint64_t: 8, int64_t: 8, double: 8 };

// CRC-16/MCRF4XX ("x25"), as MAVLink uses it
export function crcAccumulate(crc, byte) {
  let tmp = byte ^ (crc & 0xff);
  tmp = (tmp ^ (tmp << 4)) & 0xff;
  return ((crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) & 0xffff;
}
function crcString(crc, str) {
  for (let i = 0; i < str.length; i++) crc = crcAccumulate(crc, str.charCodeAt(i));
  return crc;
}

function parseDefs(text) {
  const byName = {}, byId = {};
  for (const line of text.trim().split('\n')) {
    const m = line.match(/^(\d+) (\w+): (.*)$/);
    const id = +m[1], name = m[2];
    const [base, ext = ''] = m[3].split('|');
    const field = (s, extension) => {
      const [, type, len, fname] = s.trim().match(/^(\w+)(?:\[(\d+)\])? (\w+)$/);
      return { type, len: len ? +len : 0, name: fname, size: SIZE[type], extension };
    };
    const fields = base.split(',').map((f) => field(f, false));
    const exts = ext.trim() ? ext.split(',').map((f) => field(f, true)) : [];
    // Wire order: largest types first (stable), extensions after
    const wire = [...fields].sort((a, b) => b.size - a.size).concat(exts);
    let crc = crcString(0xffff, name + ' ');
    for (const f of wire) {
      if (f.extension) continue;
      crc = crcString(crc, f.type + ' ');
      crc = crcString(crc, f.name + ' ');
      if (f.len) crc = crcAccumulate(crc, f.len);
    }
    let offset = 0;
    for (const f of wire) {
      f.offset = offset;
      offset += f.size * (f.len || 1);
    }
    const def = { id, name, wire, length: offset, crcExtra: (crc & 0xff) ^ (crc >> 8) };
    byName[name] = byId[id] = def;
  }
  return { byName, byId };
}

export const MSG = parseDefs(DEFS);

function writeValue(dv, off, type, v) {
  switch (type) {
    case 'uint8_t':
    case 'char':
      return dv.setUint8(off, v);
    case 'int8_t':
      return dv.setInt8(off, v);
    case 'uint16_t':
      return dv.setUint16(off, v, true);
    case 'int16_t':
      return dv.setInt16(off, v, true);
    case 'uint32_t':
      return dv.setUint32(off, v, true);
    case 'int32_t':
      return dv.setInt32(off, v, true);
    case 'float':
      return dv.setFloat32(off, v, true);
    case 'double':
      return dv.setFloat64(off, v, true);
    case 'uint64_t':
      return dv.setBigUint64(off, BigInt(v), true);
    case 'int64_t':
      return dv.setBigInt64(off, BigInt(v), true);
  }
}

function readValue(dv, off, type) {
  switch (type) {
    case 'uint8_t':
    case 'char':
      return dv.getUint8(off);
    case 'int8_t':
      return dv.getInt8(off);
    case 'uint16_t':
      return dv.getUint16(off, true);
    case 'int16_t':
      return dv.getInt16(off, true);
    case 'uint32_t':
      return dv.getUint32(off, true);
    case 'int32_t':
      return dv.getInt32(off, true);
    case 'float':
      return dv.getFloat32(off, true);
    case 'double':
      return dv.getFloat64(off, true);
    case 'uint64_t':
      return Number(dv.getBigUint64(off, true));
    case 'int64_t':
      return Number(dv.getBigInt64(off, true));
  }
}

// Integer fields: round and keep inside the type's range (no wrap-around)
const RANGE = {
  uint8_t: [0, 255], int8_t: [-128, 127], uint16_t: [0, 65535], int16_t: [-32768, 32767],
  uint32_t: [0, 4294967295], int32_t: [-2147483648, 2147483647], char: [0, 255],
};
function fit(type, v) {
  const r = RANGE[type];
  if (!r) return v;
  v = Math.round(Number(v) || 0);
  return v < r[0] ? r[0] : v > r[1] ? r[1] : v;
}

export function encodePayload(def, fields) {
  const buf = new Uint8Array(def.length);
  const dv = new DataView(buf.buffer);
  for (const f of def.wire) {
    const v = fields[f.name];
    if (v == null) continue;
    if (f.type === 'char') {
      const s = String(v);
      for (let i = 0; i < Math.min(s.length, f.len); i++) buf[f.offset + i] = s.charCodeAt(i) & 0x7f;
    } else if (f.len) {
      for (let i = 0; i < Math.min(v.length, f.len); i++) writeValue(dv, f.offset + i * f.size, f.type, fit(f.type, v[i]));
    } else writeValue(dv, f.offset, f.type, fit(f.type, v));
  }
  return buf;
}

export function decodePayload(def, payload) {
  // MAVLink 2 trims trailing zero bytes: pad back to full length
  const buf = new Uint8Array(def.length);
  buf.set(payload.subarray(0, def.length));
  const dv = new DataView(buf.buffer);
  const out = {};
  for (const f of def.wire) {
    if (f.type === 'char') {
      let s = '';
      for (let i = 0; i < f.len; i++) {
        const c = buf[f.offset + i];
        if (!c) break;
        s += String.fromCharCode(c);
      }
      out[f.name] = s;
    } else if (f.len) {
      out[f.name] = Array.from({ length: f.len }, (_, i) => readValue(dv, f.offset + i * f.size, f.type));
    } else out[f.name] = readValue(dv, f.offset, f.type);
  }
  return out;
}

// One MAVLink 2 frame
export function encode(name, fields, seq, sysid, compid) {
  const def = MSG.byName[name];
  if (!def) throw new Error('unknown MAVLink message ' + name);
  let payload = encodePayload(def, fields);
  let len = payload.length;
  while (len > 1 && payload[len - 1] === 0) len--;
  payload = payload.subarray(0, len);
  const out = new Uint8Array(10 + len + 2);
  out[0] = 0xfd;
  out[1] = len;
  out[2] = 0; // incompat flags
  out[3] = 0; // compat flags
  out[4] = seq & 0xff;
  out[5] = sysid;
  out[6] = compid;
  out[7] = def.id & 0xff;
  out[8] = (def.id >> 8) & 0xff;
  out[9] = (def.id >> 16) & 0xff;
  out.set(payload, 10);
  let crc = 0xffff;
  for (let i = 1; i < 10 + len; i++) crc = crcAccumulate(crc, out[i]);
  crc = crcAccumulate(crc, def.crcExtra);
  out[10 + len] = crc & 0xff;
  out[11 + len] = crc >> 8;
  return out;
}

// Stream parser: feed it bytes as they arrive (TCP chunks or UDP datagrams),
// it calls onMessage({ name, id, sysid, compid, fields, v2 }) for every frame
// with a valid checksum. Messages it doesn't know are skipped.
export class Parser {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.buf = new Uint8Array(0);
  }

  push(bytes) {
    const joined = new Uint8Array(this.buf.length + bytes.length);
    joined.set(this.buf);
    joined.set(bytes, this.buf.length);
    let i = 0;
    while (i < joined.length) {
      const stx = joined[i];
      if (stx !== 0xfd && stx !== 0xfe) {
        i++;
        continue;
      }
      const v2 = stx === 0xfd;
      const head = v2 ? 10 : 6;
      if (joined.length - i < head) break;
      const len = joined[i + 1];
      const signed = v2 && joined[i + 2] & 0x01;
      const total = head + len + 2 + (signed ? 13 : 0);
      if (joined.length - i < total) break;
      const id = v2 ? joined[i + 7] | (joined[i + 8] << 8) | (joined[i + 9] << 16) : joined[i + 5];
      const def = MSG.byId[id];
      if (def) {
        let crc = 0xffff;
        for (let k = i + 1; k < i + head + len; k++) crc = crcAccumulate(crc, joined[k]);
        crc = crcAccumulate(crc, def.crcExtra);
        const got = joined[i + head + len] | (joined[i + head + len + 1] << 8);
        if (got !== crc) {
          i++; // not a real frame start (or corrupted): resync
          continue;
        }
        const payload = joined.subarray(i + head, i + head + len);
        this.onMessage({
          name: def.name,
          id,
          sysid: joined[i + (v2 ? 5 : 3)],
          compid: joined[i + (v2 ? 6 : 4)],
          fields: decodePayload(def, payload),
          v2,
        });
      } else {
        // Can't check the CRC of a message we don't know: trust the length
        // only if another frame (or the end of the data) follows it
        const after = joined[i + total];
        if (i + total < joined.length && after !== 0xfd && after !== 0xfe) {
          i++;
          continue;
        }
      }
      i += total;
    }
    this.buf = joined.slice(i);
  }
}
