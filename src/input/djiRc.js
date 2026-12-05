// DJI RC-N1 / RC-N2 remote as a flight stick. Two ways in:
//  - USB straight into this computer, read in Chrome through Web Serial
//  - USB into an Android phone that opens /rc.html; the phone reads the
//    remote (WebUSB) and sends the sticks here through the server (/rc)
import { DJI_VENDOR_ID, StickPoller } from './duml.js';

const DEADZONE = 0.03;
const FRAME_TIMEOUT = 0.3; // s without data = sticks count as gone
const RC_PATH = '/rc';

const now = () => performance.now() / 1000;
const centred = () => ({ rh: 0, rv: 0, lv: 0, lh: 0, cam: 0 });

class DjiRc {
  constructor() {
    this.supported = typeof navigator !== 'undefined' && 'serial' in navigator;
    this.port = null;
    this.reader = null;
    this.writer = null;
    this.poller = null;
    this.sticks = centred();
    this.lastFrame = -1;
    this.source = null; // 'usb' | 'phone' — where the last sticks came from
    this.busy = false;
    this.usbStatus = this.supported ? 'Bağlı değil' : 'Kapalı';
    this.phoneStatus = 'Bekleniyor';

    if (this.supported) {
      navigator.serial.addEventListener('connect', () => this.autoConnect());
      navigator.serial.addEventListener('disconnect', (e) => {
        if (e.target === this.port) this.disconnect('Kumanda çıkarıldı');
      });
      this.autoConnect();
    }
    this.listenPhone();
  }

  // Sticks are live (a frame arrived recently)
  get active() {
    return this.lastFrame >= 0 && now() - this.lastFrame < FRAME_TIMEOUT;
  }

  // Why USB on this computer can't work here (null = it can)
  get usbBlocker() {
    if (this.supported) return null;
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      const port = (Number(location.port) || 80) + 270;
      return `Bu adres güvenli değil, Chrome USB'ye izin vermiyor. Oyunu https://${location.hostname}:${port}/ adresinden aç (uyarıda Gelişmiş → ilerle).`;
    }
    return 'Bu tarayıcı USB seri portu desteklemiyor. Google Chrome kullan (Firefox olmaz).';
  }

  get status() {
    if (this.active) return this.source === 'phone' ? 'Bağlı — telefon üzerinden' : 'Bağlı — USB';
    return `USB: ${this.usbStatus} · Telefon: ${this.phoneStatus}`;
  }

  // Axis with a small dead zone around centre, rescaled back to full range
  axis(name) {
    const v = this.sticks[name];
    const a = Math.abs(v);
    return a <= DEADZONE ? 0 : (Math.sign(v) * (a - DEADZONE)) / (1 - DEADZONE);
  }

  setSticks(s, source) {
    // A remote plugged into this computer wins over the phone
    if (source === 'phone' && this.source === 'usb' && this.active) return;
    this.sticks = s;
    this.source = source;
    this.lastFrame = now();
  }

  // ---------- Phone relay ----------

  // Keep a socket to the server open; the phone page's sticks arrive here.
  // Reconnects quietly (also when the game runs without our server).
  listenPhone() {
    if (typeof WebSocket === 'undefined' || typeof location === 'undefined') return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let ws;
    try {
      ws = new WebSocket(`${proto}://${location.host}${RC_PATH}?role=sim`);
    } catch {
      return;
    }
    ws.onopen = () => (this.phoneStatus = 'Bekleniyor');
    ws.onmessage = (e) => {
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      if (m.t === 's' && Array.isArray(m.a) && m.a.length === 5) {
        const [rh, rv, lv, lh, cam] = m.a.map((v) => Math.max(-1, Math.min(1, Number(v) || 0)));
        this.setSticks({ rh, rv, lv, lh, cam }, 'phone');
      } else if (m.t === 'phone') {
        this.phoneStatus = m.on ? 'Telefon sayfası açık' : 'Bekleniyor';
      }
    };
    ws.onclose = () => {
      this.phoneStatus = 'Sunucu yok';
      setTimeout(() => this.listenPhone(), 3000);
    };
  }

  // ---------- USB on this computer (Web Serial) ----------

  // Ports the user has already allowed: try them without asking again
  async autoConnect(skip = null) {
    if (!this.supported || this.port || this.busy) return;
    const ports = (await navigator.serial.getPorts()).filter((p) => p !== skip && p.getInfo().usbVendorId === DJI_VENDOR_ID);
    for (const p of ports) if (await this.tryPort(p)) return;
  }

  // Button: let the user pick the port (needs a click)
  async request() {
    if (!this.supported) return;
    if (this.port) await this.disconnect();
    let port;
    try {
      port = await navigator.serial.requestPort({ filters: [{ usbVendorId: DJI_VENDOR_ID }] });
    } catch {
      this.usbStatus = 'Port seçilmedi';
      return;
    }
    // The remote has two serial ports; if this one is silent try the other
    if (!(await this.tryPort(port))) await this.autoConnect(port);
  }

  // Open a port and check that it answers with stick data
  async tryPort(port) {
    this.busy = true;
    try {
      this.usbStatus = 'Bağlanıyor…';
      try {
        await port.open({ baudRate: 115200 });
      } catch (e) {
        this.usbStatus = 'Port açılamadı: ' + e.message;
        return false;
      }
      this.port = port;
      this.writer = port.writable.getWriter();
      this.reader = port.readable.getReader();
      const poller = (this.poller = new StickPoller(
        (b) => this.writer.write(b),
        (s) => this.setSticks(s, 'usb'),
      ));
      this.readLoop(port, poller);
      poller.start().catch(() => this.port === port && this.disconnect('Bağlantı koptu'));
      if (await poller.waitForSticks(2000)) {
        this.usbStatus = 'Bağlı';
        return true;
      }
      if (this.port === port) await this.disconnect('Bu porttan çubuk verisi gelmedi');
      return false;
    } finally {
      this.busy = false;
    }
  }

  async readLoop(port, poller) {
    try {
      while (this.port === port) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) poller.feed(value);
      }
    } catch {
      if (this.port === port) this.disconnect('Bağlantı koptu');
    }
  }

  async disconnect(msg = 'Bağlı değil') {
    const port = this.port;
    if (!port) return;
    this.port = null;
    this.poller?.stop();
    this.poller = null;
    if (this.source === 'usb') {
      this.lastFrame = -1;
      this.sticks = centred();
    }
    try {
      await this.reader?.cancel();
    } catch {}
    try {
      this.reader?.releaseLock();
    } catch {}
    try {
      this.writer?.releaseLock();
    } catch {}
    this.reader = this.writer = null;
    try {
      await port.close();
    } catch {}
    this.usbStatus = msg;
  }
}

// One shared remote for the whole app (also handy from the console: djiRc)
export const djiRc = typeof window !== 'undefined' ? (window.djiRc = new DjiRc()) : null;
