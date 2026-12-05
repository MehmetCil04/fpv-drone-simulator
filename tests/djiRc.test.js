import assert from 'node:assert/strict';
import { buildPacket, splitPackets, parseSticks, crc16 } from '../src/input/duml.js';

// DJI RC-N1 / RC-N2 DUML packets: build, split from a byte stream, decode sticks.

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
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join(' ');

console.log('DJI remote');

test('stick request matches the packet from the reference tool', () => {
  const p = buildPacket({ seq: 0x34eb, set: 0x06, id: 0x01 });
  assert.equal(hex(p), '55 0d 04 33 0a 06 eb 34 40 06 01 74 24');
});

// A fake 38-byte stick answer from the remote
function stickAnswer({ rh, rv, lv, lh, cam }) {
  const p = new Uint8Array(38);
  p[0] = 0x55;
  p[1] = 38;
  p[2] = 0x04;
  p.set([0x06, 0x0a, 0x01, 0x00, 0x80, 0x06, 0x01], 4);
  const put = (i, v) => {
    p[i] = v & 0xff;
    p[i + 1] = v >> 8;
  };
  put(13, rh);
  put(16, rv);
  put(19, lv);
  put(22, lh);
  put(25, cam);
  return p;
}
function seal(p) {
  // header crc8 over the first 3 bytes, crc16 over all but the last 2
  const hdr = buildPacket({ seq: 0, set: 0, id: 0, payload: new Array(p.length - 13).fill(0) });
  p[3] = hdr[3];
  const c = crc16(p, p.length - 2);
  p[p.length - 2] = c & 0xff;
  p[p.length - 1] = c >> 8;
  return p;
}

test('decodes stick positions (centre, full up, full left)', () => {
  const p = seal(stickAnswer({ rh: 1024, rv: 1684, lv: 364, lh: 1354, cam: 1024 }));
  const s = parseSticks(p);
  assert.equal(s.rh, 0);
  assert.equal(s.rv, 1);
  assert.equal(s.lv, -1);
  assert.equal(s.lh, 0.5);
  assert.equal(s.cam, 0);
});

test('finds packets in a noisy stream split across reads', () => {
  const a = seal(stickAnswer({ rh: 1100, rv: 1024, lv: 1024, lh: 1024, cam: 1024 }));
  const b = seal(stickAnswer({ rh: 900, rv: 1024, lv: 1024, lh: 1024, cam: 1024 }));
  const stream = new Uint8Array([0x00, 0x55, 0x12, ...a, ...b.subarray(0, 20)]);
  let { packets, rest } = splitPackets(stream);
  assert.equal(packets.length, 1);
  assert.ok(Math.abs(parseSticks(packets[0]).rh - 76 / 660) < 1e-9);
  const more = new Uint8Array([...rest, ...b.subarray(20)]);
  ({ packets, rest } = splitPackets(more));
  assert.equal(packets.length, 1);
  assert.ok(parseSticks(packets[0]).rh < 0);
  assert.equal(rest.length, 0);
});

test('rejects a packet with a bad checksum', () => {
  const p = seal(stickAnswer({ rh: 1024, rv: 1024, lv: 1024, lh: 1024, cam: 1024 }));
  p[15] ^= 0xff;
  assert.equal(splitPackets(p).packets.length, 0);
});

if (failed) {
  console.log(`\n${failed} test(s) failed`);
  process.exit(1);
}
