// Browser side of the ground-station link: MAVLink bytes over a WebSocket to
// the game's server (server/mavlink.js), which passes them on to Mission
// Planner / QGroundControl over UDP and TCP. Reconnects by itself; quietly
// does nothing when the game is served without that server (plain files).

export const MAV_PATH = '/mavlink';

export class MavlinkSocket {
  constructor(vehicle) {
    this.vehicle = vehicle;
    this.ws = null;
    this.info = null; // { udp: [...], tcp } from the server
    this.delay = 2000;
    this.stopped = false;
    vehicle.out = (bytes) => {
      if (this.ws?.readyState === 1) this.ws.send(bytes);
    };
  }

  get connected() {
    return this.ws?.readyState === 1;
  }

  connect() {
    if (this.stopped || typeof WebSocket === 'undefined') return;
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${MAV_PATH}`;
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => (this.delay = 2000);
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') {
        try {
          this.info = JSON.parse(e.data);
        } catch {}
        return;
      }
      this.vehicle.receive(new Uint8Array(e.data));
    };
    ws.onclose = (e) => {
      this.ws = null;
      // 4000: another tab took the link; 4001: not allowed from this machine
      if (e.code === 4000 || e.code === 4001) {
        this.stopped = true;
        return;
      }
      setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 2, 30000);
    };
  }
}
