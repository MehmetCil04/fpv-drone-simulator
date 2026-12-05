const $ = (id) => document.getElementById(id);

export function fmtTime(t) {
  if (t === null || t === undefined) return '-:--.--';
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}

function placeDot(el, x, y) {
  el.style.left = 50 + x * 40 + '%';
  el.style.top = 50 - y * 40 + '%';
}

// Betaflight-style OSD drawn with DOM elements over the canvas.
export class Hud {
  constructor() {
    this.root = $('hud');
    this.els = {};
    for (const id of ['mode', 'arm', 'lap', 'laptime', 'batt', 'time', 'thr', 'spd', 'alt', 'laps', 'msg', 'mdist', 'warn', 'wind', 'lq', 'cur', 'spdt']) {
      this.els[id] = $('o-' + id);
    }
    this.thrFill = $('o-thrfill');
    this.horizon = $('o-horizon');
    this.marker = $('o-marker');
    this.sticks = $('o-sticks');
    this.stickL = $('o-stickL');
    this.stickR = $('o-stickR');
    this.cache = {};
    this.msgTime = 0;
  }

  show(v) {
    this.root.classList.toggle('hidden', !v);
  }

  set(key, text) {
    if (this.cache[key] === text) return;
    this.cache[key] = text;
    this.els[key].textContent = text;
  }

  flash(text, seconds = 1.5, cls = '') {
    this.msgTime = seconds;
    this.els.msg.textContent = text;
    this.els.msg.className = 'show ' + cls;
  }

  update(dt, d) {
    this.set('mode', d.mode + (d.hoverMode ? ' · OTO GAZ' : '') + (d.gcs ? ' · GCS' : ''));
    this.set('arm', d.crashed ? 'CRASH' : d.armed ? 'ARMED' : 'DISARMED');
    this.els.arm.className = d.crashed ? 'bad' : d.armed ? 'good' : 'dim';

    this.set('batt', `${d.voltage.toFixed(1)}V`);
    this.els.batt.className = d.voltage / d.cells < 3.5 ? 'bad blink' : '';
    const ft = Math.floor(d.flightTime);
    this.set('time', `${String(Math.floor(ft / 60)).padStart(2, '0')}:${String(ft % 60).padStart(2, '0')}`);

    const thr = Math.round(d.throttle * 100);
    this.set('thr', `THR ${String(thr).padStart(3, ' ')}%`);
    this.thrFill.style.width = thr + '%';
    this.set('spd', `${Math.round(d.speed * 3.6)} KM/H`);
    this.set('spdt', d.speedTarget != null ? `HEDEF HIZ ${Math.round(d.speedTarget * 3.6)}` : '');
    this.set('alt', `${d.alt.toFixed(1)} M`);

    // Warnings
    let warn = '';
    if (d.crashed) warn = 'R ILE SIFIRLA';
    else if (!d.armed) warn = d.throttle > 0.05 ? 'THROTTLE YUKSEK' : 'SPACE ILE ARM';
    else if (d.health && Math.min(...d.health) < 0.9) {
      const i = d.health.indexOf(Math.min(...d.health));
      warn = `PERVANE ${i + 1} HASARLI %${Math.round(d.health[i] * 100)}`;
    } else if (d.voltage / d.cells < 3.5) warn = 'BATARYA DUSUK';
    this.set('wind', d.wind > 0.3 ? `RUZGAR ${d.wind.toFixed(1)} M/S` : '');
    this.set('lq', `LQ ${String(d.lq).padStart(3, ' ')}`);
    this.els.lq.className = d.lq < 40 ? 'small bad blink' : d.lq < 70 ? 'small bad' : 'small';
    this.set('cur', `${d.current.toFixed(1)}A ${Math.round(d.mah)}MAH`);
    if (!warn && d.lq < 35) warn = 'ZAYIF SINYAL';
    this.set('warn', warn);

    // Artificial horizon
    this.horizon.style.transform = `translate(-50%, -50%) rotate(${-d.roll}deg) translateY(${d.pitch * 4}px)`;
    this.horizon.style.opacity = Math.abs(d.pitch) > 80 ? 0 : 1;

    // Race info
    if (d.course) {
      this.set('lap', `KAPI ${d.course.next + 1}/${d.course.count}`);
      this.set('laptime', fmtTime(d.course.current));
      const lines = d.course.laps.map((t, i) => `${i === 0 ? 'SON ' : '    '}${fmtTime(t)}`);
      lines.unshift(`EN IYI ${fmtTime(d.course.best)}`);
      this.set('laps', lines.join('\n'));
    } else if (d.targets) {
      const t = d.targets;
      this.set('lap', `HEDEF ${t.hit}/${t.total}`);
      this.set('laptime', fmtTime(t.time));
      this.set('laps', `EN IYI ${fmtTime(t.best)}`);
    } else {
      this.set('lap', d.mapName.toUpperCase());
      this.set('laptime', '');
      this.set('laps', '');
    }

    // Stick gauges (Mode 2): left = yaw / throttle, right = roll / pitch
    this.sticks.classList.toggle('hidden', !d.showSticks);
    if (d.showSticks) {
      const st = d.sticks;
      placeDot(this.stickL, st.yaw, st.throttle * 2 - 1);
      placeDot(this.stickR, st.roll, st.pitch);
    }

    // Next gate marker
    if (d.marker) {
      this.marker.style.display = 'block';
      this.marker.style.transform = `translate(${d.marker.x}px, ${d.marker.y}px)`;
      this.marker.classList.toggle('off', !d.marker.onScreen);
      this.set('mdist', `${Math.round(d.marker.dist)}m`);
    } else {
      this.marker.style.display = 'none';
    }

    if (this.msgTime > 0) {
      this.msgTime -= dt;
      if (this.msgTime <= 0) this.els.msg.className = '';
    }
  }
}
