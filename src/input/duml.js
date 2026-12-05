// DJI DUML protocol, just enough to read the sticks of an RC-N1 / RC-N2
// remote. Over USB the remote is a virtual serial port ("DJI USB VCOM For
// Protocol"); we ask it for the stick positions over and over and each
// answer is a 38-byte packet. Shared by the PC (Web Serial) and the phone
// page (WebUSB).
// Protocol details come from the community tool
// github.com/IvanYaky/DJI_RC-N1_SIMULATOR_FLY_DCL (reverse-engineered).

export const DJI_VENDOR_ID = 0x2ca3;
const STICK_CENTER = 1024;
const STICK_SPAN = 660; // raw range is 364..1684

const CRC8_TABLE = makeTable(0x8c, 8); // header check, seed 0x77
const CRC16_TABLE = makeTable(0x8408, 16); // whole packet, seed 0x3692

// Reflected CRC lookup table (same values as the tables in the DJI tools)
function makeTable(poly, bits) {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ poly : c >>> 1;
    t[i] = bits === 8 ? c & 0xff : c & 0xffff;
  }
  return t;
}

export function crc8(bytes, len = bytes.length) {
  let c = 0x77;
  for (let i = 0; i < len; i++) c = CRC8_TABLE[(bytes[i] ^ c) & 0xff];
  return c;
}

export function crc16(bytes, len = bytes.length) {
  let c = 0x3692;
  for (let i = 0; i < len; i++) c = (c >>> 8) ^ CRC16_TABLE[(bytes[i] ^ c) & 0xff];
  return c;
}

// Build one DUML packet: 55 | len+ver | hdr crc | src dst | seq | type set id | payload | crc16
export function buildPacket({ src = 0x0a, dst = 0x06, seq, type = 0x40, set, id, payload = [] }) {
  const len = 13 + payload.length;
  const p = new Uint8Array(len);
  p[0] = 0x55;
  p[1] = len & 0xff;
  p[2] = (len >> 8) | 0x04; // protocol version 1 in the top bits
  p[3] = crc8(p, 3);
  p[4] = src;
  p[5] = dst;
  p[6] = seq & 0xff;
  p[7] = (seq >> 8) & 0xff;
  p[8] = type;
  p[9] = set;
  p[10] = id;
  p.set(payload, 11);
  const c = crc16(p, len - 2);
  p[len - 2] = c & 0xff;
  p[len - 1] = c >> 8;
  return p;
}

const stickAxis = (lo, hi) => {
  const v = ((lo | (hi << 8)) - STICK_CENTER) / STICK_SPAN;
  return v < -1 ? -1 : v > 1 ? 1 : v;
};

// Pull complete, valid packets out of a byte buffer.
// Returns { packets, rest } where rest is the unused tail.
export function splitPackets(buf) {
  const packets = [];
  let i = 0;
  while (i < buf.length) {
    if (buf[i] !== 0x55) {
      i++;
      continue;
    }
    if (buf.length - i < 4) break;
    if (crc8(buf.subarray(i, i + 3)) !== buf[i + 3]) {
      i++;
      continue;
    }
    const len = (buf[i + 1] | (buf[i + 2] << 8)) & 0x3ff;
    if (len < 13) {
      i++;
      continue;
    }
    if (buf.length - i < len) break;
    const p = buf.subarray(i, i + len);
    if (crc16(p, len - 2) !== (p[len - 2] | (p[len - 1] << 8))) {
      i++;
      continue;
    }
    packets.push(p.slice());
    i += len;
  }
  return { packets, rest: buf.slice(i) };
}

// Stick answer → axes in [-1, 1]; up / right are positive. null if the packet
// isn't a stick answer.
export function parseSticks(p) {
  if (p.length !== 38 || p[9] !== 0x06 || p[10] !== 0x01) return null;
  return {
    rh: stickAxis(p[13], p[14]), // right stick, left-right  → roll
    rv: stickAxis(p[16], p[17]), // right stick, up-down     → pitch
    lv: stickAxis(p[19], p[20]), // left stick, up-down      → throttle / climb
    lh: stickAxis(p[22], p[23]), // left stick, left-right   → yaw
    cam: stickAxis(p[25], p[26]), // left shoulder dial (gimbal)
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Talks to the remote over any byte pipe: give it a write(bytes) function,
// hand it everything read from the remote with feed(), and it calls
// onSticks(sticks) for every stick answer.
export class StickPoller {
  constructor(write, onSticks) {
    this.write = write;
    this.onSticks = onSticks;
    this.buf = new Uint8Array(0);
    this.seq = 0x34eb;
    this.frames = 0;
    this.running = false;
  }

  feed(bytes) {
    const merged = new Uint8Array(this.buf.length + bytes.length);
    merged.set(this.buf);
    merged.set(bytes, this.buf.length);
    const { packets, rest } = splitPackets(merged);
    this.buf = rest.length > 4096 ? new Uint8Array(0) : rest;
    for (const p of packets) {
      const s = parseSticks(p);
      if (!s) continue;
      this.frames++;
      this.onSticks(s);
    }
  }

  send(set, id, payload) {
    const p = buildPacket({ seq: this.seq, set, id, payload });
    this.seq = (this.seq + 1) & 0xffff;
    return this.write(p);
  }

  // Simulator mode first (without it the remote answers very slowly), then
  // ask for the sticks again as soon as each answer is back (or after a
  // short wait if one got lost); ~100 Hz at most. Resolves when stopped or
  // when a write fails (the error is passed on).
  async start() {
    this.running = true;
    await this.send(0x06, 0x24, [0x01]);
    let seen = this.frames;
    while (this.running) {
      await this.send(0x06, 0x01);
      const t0 = performance.now();
      while (this.running && this.frames === seen && performance.now() - t0 < 50) await sleep(4);
      seen = this.frames;
      await sleep(8);
    }
  }

  stop() {
    this.running = false;
  }

  // Wait up to ms for the first stick answer
  async waitForSticks(ms) {
    const t0 = performance.now();
    while (this.running && this.frames === 0 && performance.now() - t0 < ms) await sleep(50);
    return this.frames > 0;
  }
}
