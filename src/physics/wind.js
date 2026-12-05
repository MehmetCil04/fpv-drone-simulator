import * as THREE from 'three';
import { rng, gauss, ouStep } from './random.js';

const Z0 = 0.05; // ground roughness length (m), short grass
const REF_H = 10; // wind speed setting is measured at 10 m
const smoothstep = (a, b, x) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

// Wind field: steady wind with a log-law height profile, sheltered behind
// buildings and trees, plus turbulence. Turbulence has a time part (slow gusts
// and fast chop) and a spatial part: a "frozen" eddy field carried along by
// the mean wind, so two props a few centimetres apart feel slightly different
// air. That difference, plus blade flapping, is what makes gusts rock a drone.
export class Wind {
  constructor(seed = 7) {
    this.r = rng(seed);
    this.base = new THREE.Vector3();
    this.dir = new THREE.Vector3(0, 0, 1);
    this.speed = 0;
    this.turbulence = 0;
    this.time = 0;
    this.gust = [0, 0, 0];
    this.chop = [0, 0, 0];
    this.rot = [0, 0, 0]; // rotational gusts (small vehicles feel these strongly)
    this.shelter = null;
    // Random plane waves with 1.5-20 m wavelengths form the eddy field
    this.waves = Array.from({ length: 12 }, () => {
      const k = (2 * Math.PI) / (1.5 + this.r() * 18.5);
      const th = this.r() * Math.PI * 2;
      const el = (this.r() - 0.5) * 0.8;
      return {
        kx: Math.cos(th) * Math.cos(el) * k,
        ky: Math.sin(el) * k,
        kz: Math.sin(th) * Math.cos(el) * k,
        w: (this.r() - 0.5) * 2, // slow evolution of each eddy (rad/s)
        ph: this.r() * Math.PI * 2,
        a: [gauss(this.r), gauss(this.r) * 0.6, gauss(this.r)],
      };
    });
    this.norm = Math.sqrt(2 / this.waves.length);
  }

  // speed m/s at 10 m, fromDeg = direction the wind blows FROM (0 = north = -Z,
  // 90 = east = +X), turbulence 0..1
  configure(speed, fromDeg, turbulence) {
    const a = (fromDeg * Math.PI) / 180;
    this.speed = speed;
    this.turbulence = turbulence;
    this.fromDeg = fromDeg;
    this.dir.set(-Math.sin(a), 0, Math.cos(a)); // blows toward
    this.base.copy(this.dir).multiplyScalar(speed);
  }

  setShelter(shelter) {
    this.shelter = shelter;
  }

  step(dt) {
    this.time += dt;
    for (let i = 0; i < 3; i++) {
      this.gust[i] = ouStep(this.gust[i], i === 1 ? 1.2 : 2.5, dt, this.r);
      this.chop[i] = ouStep(this.chop[i], 0.12, dt, this.r);
      this.rot[i] = ouStep(this.rot[i], 0.09, dt, this.r);
    }
  }

  // 0 = open air, 1 = fully sheltered (in the lee of an obstacle)
  shelterAt(pos) {
    return this.shelter ? this.shelter.sample(pos) : 0;
  }

  heightProfile(pos) {
    const h = Math.max(pos.y, 0.3);
    return Math.min(Math.max(Math.log(h / Z0) / Math.log(REF_H / Z0), 0.25), 1.35);
  }

  // Gustiness (m/s): open-air turbulence plus the churned-up wake behind obstacles
  sigmaAt(pos, profile = this.heightProfile(pos), sh = this.shelterAt(pos)) {
    return this.turbulence * (0.2 * this.speed + 0.6) * (0.5 + 0.5 * profile) + sh * 0.3 * this.speed;
  }

  // Rotational gust at a position (scaled by gustiness): the uneven push of
  // turbulent air across the airframe, which rocks it rather than moving it.
  angular(pos, out) {
    const sigma = this.sigmaAt(pos);
    return out.set(this.rot[0], this.rot[1] * 0.4, this.rot[2]).multiplyScalar(sigma);
  }

  // Wind velocity at a world position.
  at(pos, out) {
    const profile = this.heightProfile(pos);
    const sh = this.shelterAt(pos);
    const sigma = this.sigmaAt(pos, profile, sh);

    // Eddy field, carried downwind with the mean flow (Taylor's hypothesis)
    const t = this.time;
    const px = pos.x - this.base.x * t, py = pos.y, pz = pos.z - this.base.z * t;
    let sx = 0, sy = 0, sz = 0;
    for (const w of this.waves) {
      const s = Math.sin(w.kx * px + w.ky * py + w.kz * pz + w.ph + w.w * t);
      sx += w.a[0] * s;
      sy += w.a[1] * s;
      sz += w.a[2] * s;
    }
    const n = this.norm;
    out.copy(this.base).multiplyScalar(profile * (1 - 0.85 * sh));
    out.x += sigma * (0.6 * this.gust[0] + 0.7 * sx * n + 0.3 * this.chop[0]);
    out.y += sigma * 0.5 * (0.6 * this.gust[1] + 0.7 * sy * n + 0.3 * this.chop[1]);
    out.z += sigma * (0.6 * this.gust[2] + 0.7 * sz * n + 0.3 * this.chop[2]);
    return out;
  }
}

// Precomputes where obstacles shelter the ground from the wind: a wake behind
// each building / tree, ~8x its height long, widening downwind. Trees are
// porous (weaker shelter). Stored on a 2 m grid with the obstacle top height.
export function buildShelter(colliders, fromDeg) {
  const CELL = 2, HALF = 300, N = (2 * HALF) / CELL;
  const strength = new Float32Array(N * N);
  const top = new Float32Array(N * N);
  const a = (fromDeg * Math.PI) / 180;
  const dx = -Math.sin(a), dz = Math.cos(a); // downwind
  const px = -dz, pz = dx; // across the wind

  for (const col of colliders) {
    let H, bottom, rf, porous;
    if (col.type === 'box') {
      H = col.c.y + col.h.y;
      bottom = col.c.y - col.h.y;
      rf = col.q ? Math.hypot(col.h.x, col.h.z) * 0.8 : Math.max(col.h.x, col.h.z);
      porous = 1;
    } else if (col.type === 'cyl') {
      H = col.y1;
      bottom = col.y0;
      rf = col.r;
      porous = 0.55;
    } else continue;
    if (H < 1.5 || rf <= 0.3 || bottom > 4) continue;

    const L = 8 * H;
    for (let t = 0; t <= L; t += CELL) {
      const s = porous * Math.pow(1 - t / L, 1.5);
      const w = rf + 0.15 * t;
      const cx = col.c.x + dx * (t + rf), cz = col.c.z + dz * (t + rf);
      for (let o = -w; o <= w; o += CELL * 0.7) {
        const i = Math.floor((cx + px * o + HALF) / CELL);
        const j = Math.floor((cz + pz * o + HALF) / CELL);
        if (i < 0 || j < 0 || i >= N || j >= N) continue;
        const k = j * N + i;
        if (s > strength[k]) strength[k] = s;
        if (H > top[k]) top[k] = H;
      }
    }
  }

  return {
    sample(pos) {
      const i = Math.floor((pos.x + HALF) / CELL);
      const j = Math.floor((pos.z + HALF) / CELL);
      if (i < 0 || j < 0 || i >= N || j >= N) return 0;
      const k = j * N + i;
      const s = strength[k];
      if (!s) return 0;
      return s * (1 - smoothstep(top[k] * 0.7, top[k] * 1.25, pos.y));
    },
  };
}
