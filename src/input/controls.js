import { djiRc } from './djiRc.js';

const clamp = (v, a = -1, b = 1) => (v < a ? a : v > b ? b : v);

const ACTION_KEYS = {
  Space: 'arm',
  KeyE: 'mode',
  KeyT: 'transition',
  KeyC: 'camera',
  KeyR: 'reset',
  KeyG: 'throttleMode',
  KeyM: 'map',
  Escape: 'pause',
};
// 1..9, 0: pick a flight mode directly (0 = the 10th)
for (let i = 1; i <= 9; i++) ACTION_KEYS['Digit' + i] = 'mode:' + i;
ACTION_KEYS.Digit0 = 'mode:10';
const GAME_KEYS = new Set([
  'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'KeyC', 'KeyR', 'KeyG', 'KeyM', 'KeyX', 'KeyT', 'ShiftLeft', 'ShiftRight',
  'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0',
]);
const MOUSE_GAIN = 0.005; // stick deflection per pixel at sensitivity 1
const LOOK_GAIN = 0.004; // free-look radians per pixel at sensitivity 1
const LOOK_PITCH_MAX = 1.45;

// Keyboard + mouse → stick values. roll/pitch/yaw in [-1, 1], throttle in [0, 1].
// pitch > 0 = nose down (stick forward), roll > 0 = right, yaw > 0 = right.
// climb in [-1, 1]: W / S as a climb / descend command for the autopilot's
// altitude-holding modes (and the airspeed target in FBWB / CRUISE).
export class Controls {
  constructor(el, settings) {
    this.el = el;
    this.s = settings.values;
    this.keys = new Set();
    this.actions = [];
    this.mouse = { x: 0, y: 0 };
    // Free look (hold right mouse button): camera offset in radians
    this.freeLook = false;
    this.look = { yaw: 0, pitch: 0 };
    this.kb = { roll: 0, pitch: 0, yaw: 0, climb: 0 };
    this.state = { roll: 0, pitch: 0, yaw: 0, throttle: 0, climb: 0 };
    this.locked = false;
    this.hoverEngaged = false;
    this.enabled = false;
    this.rcArmHold = 0; // how long the DJI arm gesture has been held (s); -1 = used

    window.addEventListener('keydown', (e) => this.onKey(e, true));
    window.addEventListener('keyup', (e) => this.onKey(e, false));
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.freeLook = false;
    });

    document.addEventListener('mousemove', (e) => {
      if (!this.locked || !this.enabled) return;
      const mx = clamp(e.movementX, -200, 200);
      const my = clamp(e.movementY, -200, 200);
      if (this.freeLook) {
        const lk = LOOK_GAIN * this.s.mouseSens;
        this.look.yaw = clamp(this.look.yaw - mx * lk, -Math.PI, Math.PI);
        this.look.pitch = clamp(this.look.pitch - my * lk, -LOOK_PITCH_MAX, LOOK_PITCH_MAX);
        return;
      }
      const k = MOUSE_GAIN * this.s.mouseSens;
      this.mouse.x = clamp(this.mouse.x + mx * k);
      this.mouse.y = clamp(this.mouse.y + my * k * (this.s.invertY ? -1 : 1));
    });
    // Hold right click to look around; the mouse stick is centred meanwhile
    document.addEventListener('mousedown', (e) => {
      if (!this.enabled || e.button !== 2) return;
      this.mouse.x = this.mouse.y = 0;
      this.freeLook = true;
    });
    document.addEventListener('mouseup', (e) => {
      if (e.button === 2) this.freeLook = false;
    });
    document.addEventListener('contextmenu', (e) => {
      if (this.enabled) e.preventDefault();
    });
    window.addEventListener('wheel', (e) => {
      if (!this.enabled || this.s.throttleMode === 'hover') return;
      this.state.throttle = clamp(this.state.throttle - e.deltaY * 0.0005, 0, 1);
    }, { passive: true });
  }

  onKey(e, down) {
    const tag = e.target?.tagName;
    if ((tag === 'INPUT' || tag === 'SELECT') && e.code !== 'Escape') return;
    if (this.enabled && GAME_KEYS.has(e.code)) e.preventDefault();
    if (down) {
      if (!e.repeat && ACTION_KEYS[e.code]) this.actions.push(ACTION_KEYS[e.code]);
      this.keys.add(e.code);
    } else {
      this.keys.delete(e.code);
    }
  }

  consumeActions() {
    const a = this.actions;
    this.actions = [];
    return a;
  }

  resetSticks() {
    this.mouse.x = this.mouse.y = 0;
    this.kb.roll = this.kb.pitch = this.kb.yaw = this.kb.climb = 0;
    this.state.throttle = this.state.climb = 0;
    this.hoverEngaged = false;
    this.freeLook = false;
    this.look.yaw = this.look.pitch = 0;
  }

  // mode: 'acro' (fast mouse recentre) or 'angle'
  // ctx: { hover: throttle that holds altitude, armed, onGround,
  //        throttleStyle: 'stick' | 'gimbal' | 'climb' | 'auto' (see the
  //        autopilot's MODES) }
  update(dt, mode, ctx = { hover: 0, armed: false, onGround: true }) {
    const k = this.keys, s = this.s;
    const axis = (pos, neg) => (k.has(pos) ? 1 : 0) - (k.has(neg) ? 1 : 0);

    let tRoll = axis('ArrowRight', 'ArrowLeft');
    let tYaw = 0;
    const ad = axis('KeyD', 'KeyA');
    if (s.mouseX === 'yaw') tRoll = clamp(tRoll + ad);
    else tYaw = ad;
    const tPitch = axis('ArrowUp', 'ArrowDown');

    // Keys ramp in and out instead of jumping straight to full deflection
    const ramp = (cur, target) => {
      const rate = target !== 0 && (cur === 0 || Math.sign(target) === Math.sign(cur)) ? 4 : 8;
      const d = target - cur;
      const step = rate * dt;
      return Math.abs(d) <= step ? target : cur + Math.sign(d) * step;
    };
    this.kb.roll = ramp(this.kb.roll, tRoll);
    this.kb.pitch = ramp(this.kb.pitch, tPitch);
    this.kb.yaw = ramp(this.kb.yaw, tYaw);
    this.kb.climb = ramp(this.kb.climb, axis('KeyW', 'KeyS'));
    // DJI remote (mode 2): left stick = throttle / yaw, right = pitch / roll.
    // Its throttle stick springs back to centre, so centre means "hold".
    const rc = djiRc?.active ? djiRc : null;
    const rcThr = rc ? rc.axis('lv') : null;
    this.state.climb = clamp(this.kb.climb + (rcThr ?? 0));
    if (rc) this.rcArmGesture(dt, ctx);
    else this.rcArmHold = 0;

    // Mouse stick springs back to centre (slower in angle mode)
    const tau = s.mouseRecenter <= 0 ? 0 : mode === 'angle' ? Math.max(s.mouseRecenter, 0.6) : s.mouseRecenter;
    if (tau > 0) {
      const f = Math.exp(-dt / tau);
      this.mouse.x *= f;
      this.mouse.y *= f;
    }

    // Free look eases back to straight ahead once the button is released
    if (!this.freeLook) {
      const f = Math.exp(-dt * 8);
      this.look.yaw = Math.abs(this.look.yaw) < 1e-4 ? 0 : this.look.yaw * f;
      this.look.pitch = Math.abs(this.look.pitch) < 1e-4 ? 0 : this.look.pitch * f;
    }

    // Altitude-holding / automatic modes: the autopilot flies the throttle
    // (W / S are the climb command). Keep the stick value where it was; X
    // still cuts.
    const style = ctx.throttleStyle || 'stick';
    if (style === 'climb' || style === 'auto') {
      if (k.has('KeyX')) this.state.throttle = 0;
    } else if (style === 'stick' && (rc || s.throttleMode === 'hover')) this.updateHoverThrottle(dt, ctx, rcThr);
    else {
      // Throttle stays where you leave it, like a real gimbal
      const boost = k.has('ShiftLeft') || k.has('ShiftRight') ? 2.5 : 1;
      const tr = s.throttleSpeed * boost * dt;
      let thr = this.state.throttle;
      if (k.has('KeyW')) thr += tr;
      if (k.has('KeyS')) thr -= tr;
      // Centred DJI stick: push to open / close the throttle gradually
      if (rc) thr += rcThr * s.throttleSpeed * dt;
      if (k.has('KeyX')) thr = 0;
      this.state.throttle = clamp(thr, 0, 1);
    }

    const mx = this.mouse.x, my = this.mouse.y;
    this.state.pitch = clamp(this.kb.pitch + my + (rc ? rc.axis('rv') : 0));
    this.state.roll = clamp(this.kb.roll + (s.mouseX === 'roll' ? mx : 0) + (rc ? rc.axis('rh') : 0));
    this.state.yaw = clamp(this.kb.yaw + (s.mouseX === 'yaw' ? mx : 0) + (rc ? rc.axis('lh') : 0));
  }

  // DJI style motor start / stop: both sticks down and to the inside (or the
  // outside), held briefly. Only on the ground so it can't stop motors in flight.
  rcArmGesture(dt, ctx) {
    const lv = djiRc.sticks.lv, rv = djiRc.sticks.rv, lh = djiRc.sticks.lh, rh = djiRc.sticks.rh;
    const held = lv < -0.85 && rv < -0.85 && Math.abs(lh) > 0.85 && Math.abs(rh) > 0.85 && lh * rh < 0;
    if (!held) {
      this.rcArmHold = 0;
      return;
    }
    if (this.rcArmHold < 0) return;
    this.rcArmHold += dt;
    if (this.rcArmHold >= 0.4) {
      this.rcArmHold = -1;
      if (!ctx.armed || ctx.onGround) this.actions.push('arm');
    }
  }

  // Auto-hover throttle: W = full, released = just enough to hover, S = cut.
  // Hover only kicks in after the first W press, so the drone stays on the
  // ground after arming, and landing with S keeps it down.
  // rcThr (DJI stick, -1..1, null = none): centre = hover, up = more, down =
  // less; pushing it up starts the hover, full down on the ground ends it.
  updateHoverThrottle(dt, ctx, rcThr = null) {
    const k = this.keys;
    const up = k.has('KeyW');
    const cut = k.has('KeyS') || k.has('KeyX');
    const rc = rcThr ?? 0;
    if (!ctx.armed) this.hoverEngaged = false;
    else if (up || rc > 0.1) this.hoverEngaged = true;
    else if ((cut || rc < -0.9) && ctx.onGround) this.hoverEngaged = false;

    let target = 0;
    if (cut) target = 0;
    else if (up) target = 1;
    else if (this.hoverEngaged) target = rc >= 0 ? ctx.hover + rc * (1 - ctx.hover) : ctx.hover * (1 + rc);

    const thr = this.state.throttle;
    const d = target - thr;
    const step = 6 * dt;
    this.state.throttle = clamp(Math.abs(d) <= step ? target : thr + Math.sign(d) * step, 0, 1);
  }
}
