import { settings, DEFAULTS } from '../settings.js';
import { maxRate } from '../physics/rates.js';
import { fmtTime } from './hud.js';
import { loadBest, bestKey } from '../world/gates.js';
import { djiRc } from '../input/djiRc.js';

const $ = (id) => document.getElementById(id);

const SCHEMA = [
  { group: 'Uçuş' },
  { key: 'twr', label: 'İtki / ağırlık oranı', min: 2.5, max: 9, step: 0.1, fmt: (v) => v.toFixed(1) + ':1' },
  { key: 'maxAngle', label: 'Angle modu maks. eğim', min: 20, max: 80, step: 1, fmt: (v) => v + '°' },
  { key: 'vtolSpeed', label: 'VTOL yatay uçuş hızı (FBWB / CRUISE hedefi)', min: 60, max: 330, step: 5, fmt: (v) => v + ' km/h' },
  { group: 'Rates — Roll / Pitch', rate: ['rcRate', 'superRate', 'expo'] },
  { key: 'rcRate', label: 'RC Rate', min: 0.3, max: 2.5, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: 'superRate', label: 'Super Rate', min: 0, max: 0.95, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: 'expo', label: 'Expo', min: 0, max: 1, step: 0.01, fmt: (v) => v.toFixed(2) },
  { group: 'Rates — Yaw', rate: ['yawRcRate', 'yawSuperRate', 'yawExpo'] },
  { key: 'yawRcRate', label: 'RC Rate', min: 0.3, max: 2.5, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: 'yawSuperRate', label: 'Super Rate', min: 0, max: 0.95, step: 0.01, fmt: (v) => v.toFixed(2) },
  { key: 'yawExpo', label: 'Expo', min: 0, max: 1, step: 0.01, fmt: (v) => v.toFixed(2) },
  { group: 'Kamera' },
  { key: 'uptilt', label: 'Kamera açısı (uptilt)', min: 0, max: 60, step: 1, fmt: (v) => v + '°' },
  { key: 'fov', label: 'FPV görüş açısı (yatay)', min: 90, max: 220, step: 1, fmt: (v) => v + '°' },
  { key: 'lens', label: 'Balık gözü bükülmesi', min: 0, max: 1, step: 0.01, fmt: (v) => (v <= 0 ? 'Düz lens' : Math.round(v * 100) + '%') },
  { group: 'Kontroller' },
  { key: 'mouseSens', label: 'Fare hassasiyeti', min: 0.2, max: 4, step: 0.05, fmt: (v) => v.toFixed(2) + 'x' },
  { key: 'mouseRecenter', label: 'Fare merkeze dönüş süresi', min: 0, max: 1, step: 0.01, fmt: (v) => (v <= 0 ? 'Kapalı (sabit)' : v.toFixed(2) + ' sn') },
  { key: 'mouseX', label: 'Fare yatay ekseni', type: 'select', options: [['roll', 'Roll (A/D = yaw)'], ['yaw', 'Yaw (A/D = roll)']] },
  { key: 'invertY', label: 'Fare dikey ekseni ters', type: 'check' },
  { key: 'throttleMode', label: 'Gaz modu (G)', type: 'select', options: [['gimbal', 'Klasik: W/S artır-azalt, sabit kalır'], ['hover', 'Otomatik hover: W tam gaz, bırak = havada dur, S kes']] },
  { key: 'throttleSpeed', label: 'Throttle tuş hızı', min: 0.2, max: 2, step: 0.05, fmt: (v) => v.toFixed(2) + '/sn' },
  { group: 'DJI Kumanda (RC-N1 / RC-N2)' },
  { type: 'djiRc' },
  { group: 'Hava' },
  { key: 'windSpeed', label: 'Rüzgar hızı (10 m)', min: 0, max: 15, step: 0.5, fmt: (v) => (v <= 0 ? 'Rüzgarsız' : v.toFixed(1) + ' m/sn') },
  { key: 'windDir', label: 'Rüzgar yönü (nereden)', min: 0, max: 359, step: 1, fmt: (v) => v + '° ' + ['K', 'KD', 'D', 'GD', 'G', 'GB', 'B', 'KB'][Math.round(v / 45) % 8] },
  { key: 'turbulence', label: 'Türbülans / hamle', min: 0, max: 1, step: 0.01, fmt: (v) => Math.round(v * 100) + '%' },
  { group: 'FPV Görüntü Yayını' },
  { key: 'videoMode', label: 'Yayın tipi', type: 'select', options: [['analog', 'Analog: karlanma, kırılma'], ['digital', 'Dijital: bloklaşma, donma'], ['clean', 'Temiz (efektsiz)']] },
  { key: 'latency', label: 'Görüntü gecikmesi', min: 0, max: 150, step: 1, fmt: (v) => v + ' ms' },
  { group: 'Grafik & Ses' },
  { key: 'quality', label: 'Grafik kalitesi', type: 'select', options: [['high', 'Yüksek (çimen, keskin gölge)'], ['medium', 'Orta'], ['low', 'Düşük (hızlı)']] },
  { key: 'shadows', label: 'Gölgeler', type: 'check' },
  { key: 'showSticks', label: 'Stick göstergeleri', type: 'check' },
  { key: 'volume', label: 'Ses seviyesi', min: 0, max: 1, step: 0.01, fmt: (v) => Math.round(v * 100) + '%' },
];

export class Menu {
  constructor(handlers) {
    this.h = handlers;
    this.map = 'race';
    this.settingsOpen = false;

    document.querySelectorAll('.map[data-map]').forEach((el) => {
      el.addEventListener('click', () => this.selectMap(el.dataset.map));
      el.addEventListener('dblclick', () => this.h.start(this.map));
    });
    document.querySelectorAll('.map[data-vehicle]').forEach((el) => {
      el.addEventListener('click', () => this.selectVehicle(el.dataset.vehicle));
    });
    this.markVehicle(settings.values.vehicle);
    $('btn-fly').addEventListener('click', () => this.h.start(this.map));
    $('btn-settings').addEventListener('click', () => this.openSettings());
    $('btn-settings2').addEventListener('click', () => this.openSettings());
    $('btn-resume').addEventListener('click', () => this.h.resume());
    $('btn-reset').addEventListener('click', () => this.h.reset());
    $('btn-main').addEventListener('click', () => this.h.mainMenu());
    $('btn-close-settings').addEventListener('click', () => this.closeSettings());
    $('btn-defaults').addEventListener('click', () => {
      settings.reset();
      this.buildSettings();
      this.markVehicle(settings.values.vehicle);
    });
    $('settings').addEventListener('mousedown', (e) => {
      if (e.target.id === 'settings') this.closeSettings();
    });

    // Multiplayer: pilot name (remembered) and the address others should open
    const nameEl = $('mp-name');
    try {
      nameEl.value = localStorage.getItem('fpvsim.pilotName') || '';
    } catch {}
    nameEl.addEventListener('input', () => {
      try {
        localStorage.setItem('fpvsim.pilotName', nameEl.value.trim());
      } catch {}
    });
    nameEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.h.start(this.map);
    });
    $('mp-url').textContent = location.origin;
    fetch('./mp-info')
      .then((r) => (r.ok ? r.json() : null))
      .then((info) => {
        if (info?.urls?.length) $('mp-url').textContent = info.urls.join('  ·  ');
      })
      .catch(() => {});

    this.buildSettings();
    this.refreshBest();
  }

  get pilotName() {
    return $('mp-name').value.trim();
  }

  selectMap(id) {
    this.map = id;
    document.querySelectorAll('.map[data-map]').forEach((el) => el.classList.toggle('selected', el.dataset.map === id));
    $('mp-setup').classList.toggle('hidden', id !== 'arena');
    this.h.preview(id);
  }

  selectVehicle(id) {
    settings.set('vehicle', id);
    this.markVehicle(id);
    this.refreshBest();
  }

  markVehicle(id) {
    document.querySelectorAll('.map[data-vehicle]').forEach((el) => el.classList.toggle('selected', el.dataset.vehicle === id));
  }

  refreshBest() {
    const v = settings.values.vehicle;
    for (const id of ['race', 'city', 'arena']) {
      const best = loadBest(bestKey(id, v));
      $('best-' + id).textContent = best ? 'En iyi tur: ' + fmtTime(best) : 'Henüz tur yok';
    }
    for (const id of ['hunt', 'freestyle']) {
      const best = loadBest(bestKey(id + '-targets', v));
      $('best-' + id).textContent = best ? 'Tüm hedefler: ' + fmtTime(best) : id === 'hunt' ? '25 hedef — henüz süre yok' : '20 hava hedefi';
    }
  }

  showMain(v) {
    $('menu').classList.toggle('hidden', !v);
    if (v) this.refreshBest();
  }

  showPause(v) {
    $('pause').classList.toggle('hidden', !v);
  }

  openSettings() {
    this.settingsOpen = true;
    $('settings').classList.remove('hidden');
  }

  closeSettings() {
    this.settingsOpen = false;
    $('settings').classList.add('hidden');
  }

  buildSettings() {
    const form = $('settings-form');
    form.innerHTML = '';
    const v = settings.values;
    let rateLabels = [];

    const updateRates = () => {
      for (const { el, keys } of rateLabels) {
        el.textContent = `maks. ${maxRate(v[keys[0]], v[keys[1]], v[keys[2]])}°/sn`;
      }
    };

    for (const item of SCHEMA) {
      if (item.group) {
        const h = document.createElement('div');
        h.className = 'set-group';
        h.textContent = item.group;
        if (item.rate) {
          const r = document.createElement('span');
          r.className = 'rate-max';
          h.appendChild(r);
          rateLabels.push({ el: r, keys: item.rate });
        }
        form.appendChild(h);
        continue;
      }
      if (item.type === 'djiRc') {
        form.appendChild(this.buildRcPanel());
        continue;
      }
      const row = document.createElement('label');
      row.className = 'set-row';
      const name = document.createElement('span');
      name.className = 'set-name';
      name.textContent = item.label;
      row.appendChild(name);

      if (item.type === 'check') {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !!v[item.key];
        input.addEventListener('change', () => settings.set(item.key, input.checked));
        row.appendChild(input);
      } else if (item.type === 'select') {
        const sel = document.createElement('select');
        for (const [val, text] of item.options) {
          const o = document.createElement('option');
          o.value = val;
          o.textContent = text;
          sel.appendChild(o);
        }
        sel.value = v[item.key];
        sel.addEventListener('change', () => settings.set(item.key, sel.value));
        row.appendChild(sel);
      } else {
        const input = document.createElement('input');
        input.type = 'range';
        input.min = item.min;
        input.max = item.max;
        input.step = item.step;
        input.value = v[item.key] ?? DEFAULTS[item.key];
        const out = document.createElement('span');
        out.className = 'set-val';
        out.textContent = item.fmt(Number(input.value));
        input.addEventListener('input', () => {
          const val = Number(input.value);
          out.textContent = item.fmt(val);
          settings.set(item.key, val);
          updateRates();
        });
        row.appendChild(input);
        row.appendChild(out);
      }
      form.appendChild(row);
    }
    updateRates();
  }

  // Connect button, status and live sticks for the DJI remote
  buildRcPanel() {
    const panel = document.createElement('div');
    panel.className = 'rc-panel';
    panel.innerHTML = `
      <div class="rc-top">
        <button type="button" class="rc-btn"></button>
        <span class="rc-status"></span>
      </div>
      <div class="rc-sticks">
        <div class="stick"><div class="ring"></div><div class="dot"></div><span>GAZ · YAW</span></div>
        <div class="stick"><div class="ring"></div><div class="dot"></div><span>PITCH · ROLL</span></div>
      </div>
      <p class="rc-help"><b>Bilgisayara USB ile:</b> kumandayı aç, alt USB-C portunu bilgisayara tak (USB-A → C kablo olur),
      <b>Kumandayı Bağla</b>'ya bas. İki port görünürse "For Protocol" olanı seç.</p>
      <p class="rc-help"><b>Telefon üzerinden (Android):</b> kumandayı telefona tak, telefonda Chrome ile
      <b class="rc-url">…/rc.html</b> adresini aç ("Bağlantınız gizli değil" uyarısında Gelişmiş → Devam et).
      Telefon ve bilgisayar aynı Wi-Fi'de olmalı.</p>
      <p class="rc-help">Sol çubuk gaz / yaw, sağ çubuk pitch / roll. Sol çubuk ortası = havada dur; ALT HOLD / LOITER'da
      yukarı-aşağı = tırman / alçal. Motorları çalıştırmak için iki çubuğu aşağı-içe çek (Space de olur).</p>`;
    const btn = panel.querySelector('.rc-btn');
    const status = panel.querySelector('.rc-status');
    const [dotL, dotR] = panel.querySelectorAll('.dot');
    const urlEl = panel.querySelector('.rc-url');
    urlEl.textContent = `https://${location.hostname}:${(Number(location.port) || 80) + 270}/rc.html`;
    fetch('/mp-info')
      .then((r) => r.json())
      .then((info) => {
        if (info?.phoneUrls?.length) urlEl.textContent = info.phoneUrls.join('  ·  ');
      })
      .catch(() => {});
    btn.addEventListener('click', () => {
      if (!djiRc?.supported) {
        status.textContent = djiRc?.usbBlocker ?? 'Desteklenmiyor';
        status.classList.add('bad');
        blockerShown = performance.now();
        return;
      }
      if (djiRc.port) djiRc.disconnect();
      else djiRc.request();
    });
    const place = (el, x, y) => {
      el.style.left = 50 + x * 40 + '%';
      el.style.top = 50 - y * 40 + '%';
    };
    let blockerShown = -1e9;
    const tick = () => {
      if (!panel.isConnected) return;
      requestAnimationFrame(tick);
      if (!this.settingsOpen) return;
      btn.textContent = djiRc?.port ? 'Bağlantıyı Kes' : 'Kumandayı Bağla';
      // Keep the "why not" message up for a while after a click
      if (performance.now() - blockerShown > 15000) {
        status.textContent = djiRc?.status ?? 'Desteklenmiyor';
        status.classList.remove('bad');
      }
      status.classList.toggle('ok', !!djiRc?.active);
      const st = djiRc?.sticks ?? { lh: 0, lv: 0, rh: 0, rv: 0 };
      place(dotL, st.lh, st.lv);
      place(dotR, st.rh, st.rv);
    };
    requestAnimationFrame(tick);
    return panel;
  }
}
