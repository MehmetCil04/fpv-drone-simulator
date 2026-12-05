// Phone page (rc.html): read a DJI RC-N1 / RC-N2 plugged into this phone
// over WebUSB and send its sticks to the game through the server (/rc).
import { DJI_VENDOR_ID, StickPoller } from '../input/duml.js';

const $ = (id) => document.getElementById(id);
const SEND_EVERY = 8; // ms between stick messages at most (~120 Hz)

const logLines = [];
function log(msg) {
  const t = new Date().toLocaleTimeString('tr-TR');
  logLines.push(`${t}  ${msg}`);
  if (logLines.length > 60) logLines.shift();
  $('log').textContent = logLines.join('\n');
  $('log').scrollTop = 1e9;
}
function usbStatus(text, cls = '') {
  const el = $('st-usb');
  el.textContent = text;
  el.className = cls;
}

// ---------- Socket to the game ----------

let ws = null;
function connectGame() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/rc?role=remote`);
  ws.onopen = () => log('Sunucuya bağlandı');
  ws.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data);
      if (m.t === 'sims') {
        $('st-game').textContent = m.n > 0 ? `Bağlı (${m.n} oyun)` : 'Oyun açık değil';
        $('st-game').className = m.n > 0 ? 'ok' : '';
      }
    } catch {}
  };
  ws.onclose = () => {
    $('st-game').textContent = 'Sunucu yok — bilgisayarda sim açık mı?';
    $('st-game').className = 'bad';
    setTimeout(connectGame, 2000);
  };
}

let lastSend = 0;
let sent = 0;
function sendSticks(s) {
  placeDot($('dotL'), s.lh, s.lv);
  placeDot($('dotR'), s.rh, s.rv);
  const t = performance.now();
  if (t - lastSend < SEND_EVERY || ws?.readyState !== 1) return;
  lastSend = t;
  const r = (v) => Math.round(v * 1000) / 1000;
  ws.send(JSON.stringify({ t: 's', a: [r(s.rh), r(s.rv), r(s.lv), r(s.lh), r(s.cam)] }));
  sent++;
}
function placeDot(el, x, y) {
  el.style.left = 50 + x * 40 + '%';
  el.style.top = 50 - y * 40 + '%';
}

// ---------- Remote over WebUSB ----------

let dev = null;
let poller = null;
let busy = false;

// Bulk in/out pairs the remote offers; the DUML one is usually the CDC data
// interface named "...For Protocol"
function candidates(d) {
  const out = [];
  for (const itf of d.configuration.interfaces) {
    const alt = itf.alternate || itf.alternates[0];
    const inEp = alt.endpoints.find((e) => e.direction === 'in' && e.type === 'bulk');
    const outEp = alt.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
    log(`Arayüz ${itf.interfaceNumber}: sınıf 0x${alt.interfaceClass.toString(16)} ${alt.interfaceName || ''}${inEp && outEp ? ' [veri]' : ''}`);
    if (inEp && outEp) out.push({ itf, alt, inEp, outEp });
  }
  const score = (c) => (/protocol/i.test(c.alt.interfaceName || '') ? 2 : 0) + (c.alt.interfaceClass === 0x0a ? 1 : 0);
  return out.sort((a, b) => score(b) - score(a));
}

// CDC serial setup on the matching control interface: 115200 8N1, DTR+RTS on.
// Some remotes only talk once DTR is set; failures here are not fatal.
async function cdcSetup(d, dataNum) {
  const comm = d.configuration.interfaces.find((i) => i.interfaceNumber === dataNum - 1 && (i.alternate || i.alternates[0]).interfaceClass === 0x02);
  if (!comm) return;
  try {
    await d.claimInterface(comm.interfaceNumber);
    const lineCoding = new Uint8Array([0x00, 0xc2, 0x01, 0x00, 0x00, 0x00, 0x08]);
    const setup = { requestType: 'class', recipient: 'interface', index: comm.interfaceNumber };
    await d.controlTransferOut({ ...setup, request: 0x20, value: 0 }, lineCoding);
    await d.controlTransferOut({ ...setup, request: 0x22, value: 0x03 });
  } catch (e) {
    log('CDC ayarı atlandı: ' + e.message);
  }
}

async function tryInterface(d, c) {
  const n = c.itf.interfaceNumber;
  try {
    await d.claimInterface(n);
  } catch (e) {
    log(`Arayüz ${n} alınamadı: ${e.message}`);
    return false;
  }
  await cdcSetup(d, n);
  log(`Arayüz ${n} deneniyor…`);
  const p = new StickPoller((b) => d.transferOut(c.outEp.endpointNumber, b), sendSticks);
  poller = p;
  (async () => {
    try {
      while (poller === p) {
        const r = await d.transferIn(c.inEp.endpointNumber, 1024);
        if (r.data?.byteLength) p.feed(new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength));
      }
    } catch (e) {
      if (poller === p) lost('Okuma hatası: ' + e.message);
    }
  })();
  p.start().catch((e) => poller === p && lost('Yazma hatası: ' + e.message));
  if (await p.waitForSticks(2000)) {
    log(`Arayüz ${n}: çubuk verisi geliyor`);
    return true;
  }
  log(`Arayüz ${n}: cevap yok`);
  poller = null;
  p.stop();
  try {
    await d.releaseInterface(n);
  } catch {}
  return false;
}

async function connect(d) {
  if (busy) return;
  busy = true;
  try {
    usbStatus('Bağlanıyor…');
    log(`Cihaz: ${d.productName || '?'} (${d.vendorId.toString(16)}:${d.productId.toString(16)})`);
    await d.open();
    if (!d.configuration) await d.selectConfiguration(1);
    dev = d;
    for (const c of candidates(d)) {
      if (await tryInterface(d, c)) {
        usbStatus('Bağlı', 'ok');
        $('btn').textContent = 'Bağlantıyı Kes';
        keepAwake();
        return;
      }
    }
    usbStatus('Çubuk verisi gelmedi', 'bad');
    log('Hiçbir arayüzden cevap gelmedi. Tanılama satırlarını gönder.');
    await close();
  } catch (e) {
    usbStatus('Açılamadı', 'bad');
    log('Hata: ' + e.message);
    await close();
  } finally {
    busy = false;
  }
}

async function close() {
  poller?.stop();
  poller = null;
  const d = dev;
  dev = null;
  $('btn').textContent = 'Kumandayı Bağla';
  try {
    await d?.close();
  } catch {}
}

function lost(why) {
  log(why);
  usbStatus('Bağlantı koptu', 'bad');
  close();
}

// Keep the screen on while forwarding (the page stops when the phone sleeps)
let wakeLock = null;
async function keepAwake() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen');
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && dev && (!wakeLock || wakeLock.released)) keepAwake();
});

// ---------- Start ----------

connectGame();

if (!navigator.usb) {
  $('warn').classList.remove('hidden');
  $('warn-why').textContent = window.isSecureContext
    ? 'Bu tarayıcı WebUSB desteklemiyor. Android\'de Chrome kullan.'
    : 'Chrome, USB erişimine sadece https adreslerinde izin veriyor. Bu sayfayı şu adresten aç:';
  const https = `https://${location.hostname}:${(Number(location.port) || 80) + 270}/rc.html`;
  $('https-link').textContent = https;
  $('https-link').href = https;
  if (window.isSecureContext) $('warn-steps').classList.add('hidden');
  $('btn').disabled = true;
  $('btn-all').disabled = true;
  log('WebUSB yok (güvenli bağlam: ' + window.isSecureContext + ')');
} else {
  $('btn').addEventListener('click', async () => {
    if (dev) {
      await close();
      usbStatus('Bağlı değil');
      return;
    }
    let d;
    try {
      d = await navigator.usb.requestDevice({ filters: [{ vendorId: DJI_VENDOR_ID }] });
    } catch {
      log('Cihaz seçilmedi (listede DJI yoksa OTG açık mı, kumanda açık mı?)');
      return;
    }
    connect(d);
  });
  // Diagnosis: list every USB device the phone sees (no DJI filter). If the
  // remote isn't there either, the phone isn't seeing it at all (OTG, cable,
  // port); if it is there with another vendor id, the filter is wrong.
  $('btn-all').addEventListener('click', async () => {
    let d;
    try {
      d = await navigator.usb.requestDevice({ filters: [] });
    } catch {
      log('Tüm cihazlar listesi boştu ya da seçim yapılmadı → telefon hiçbir USB cihazı görmüyor (OTG / kablo / port)');
      return;
    }
    const id = (n) => n.toString(16).padStart(4, '0');
    log(`Görülen: ${d.manufacturerName || '?'} ${d.productName || '?'} — ${id(d.vendorId)}:${id(d.productId)}`);
    if (d.vendorId !== DJI_VENDOR_ID) log('Bu bir DJI kimliği değil; yine de deneniyor…');
    if (!dev) connect(d);
  });
  navigator.usb.addEventListener('disconnect', (e) => {
    if (e.device === dev) lost('Kumanda çıkarıldı');
  });
  // Already allowed once: connect by itself when plugged in / page opens
  navigator.usb.addEventListener('connect', (e) => {
    if (!dev && e.device.vendorId === DJI_VENDOR_ID) connect(e.device);
  });
  navigator.usb.getDevices().then((list) => {
    const d = list.find((x) => x.vendorId === DJI_VENDOR_ID);
    if (d && !dev) connect(d);
  });
}

// Data rate readout
setInterval(() => {
  $('st-rate').textContent = dev ? `${sent} mesaj/sn` : '—';
  sent = 0;
}, 1000);
