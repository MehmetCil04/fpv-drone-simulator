const KEY = 'fpvsim.settings.v3';

export const DEFAULTS = {
  // Roll / pitch rates (Betaflight style)
  rcRate: 0.9,
  superRate: 0.65,
  expo: 0.1,
  // Yaw rates
  yawRcRate: 0.9,
  yawSuperRate: 0.5,
  yawExpo: 0.2,
  // Flight
  maxAngle: 55,
  twr: 5,
  // VTOL: airspeed target in FBWB / CRUISE / RTL (km/h)
  vtolSpeed: 75,
  // Camera
  uptilt: 25,
  fov: 160,
  lens: 0.55,
  // Vehicle: 'quad' | 'vtol' | 'minivtol' | 'xvtol'
  vehicle: 'quad',
  // Controls
  mouseSens: 1,
  mouseRecenter: 0.15,
  invertY: false,
  mouseX: 'roll',
  throttleSpeed: 0.6,
  throttleMode: 'gimbal',
  // Weather: wind speed at 10 m (m/s), direction it blows from (deg), gustiness 0..1
  windSpeed: 3,
  windDir: 60,
  turbulence: 0.35,
  // FPV video: 'analog' | 'digital' | 'clean', glass-to-glass latency (ms)
  videoMode: 'analog',
  latency: 25,
  // Graphics / audio: quality 'low' | 'medium' | 'high'
  quality: 'high',
  shadows: true,
  showSticks: true,
  volume: 0.5,
};

function load() {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

export const settings = {
  values: load(),
  listeners: [],
  set(key, value) {
    this.values[key] = value;
    this.save();
    for (const f of this.listeners) f(key, value);
  },
  reset() {
    Object.assign(this.values, DEFAULTS);
    this.save();
    for (const f of this.listeners) f(null);
  },
  save() {
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify(this.values));
    } catch {
      // storage blocked: settings just won't persist
    }
  },
  onChange(f) {
    this.listeners.push(f);
  },
};
