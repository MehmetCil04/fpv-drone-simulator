import { rng, ouStep } from '../physics/random.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// Video link quality between the pilot's goggles and the drone's VTX:
// distance, obstacles in the way (buildings block a lot, trees a little),
// the ground eating the signal when the drone is low and far, and multipath
// flutter. Returns 0 (no picture) .. 1 (perfect).
export class VideoLink {
  constructor(seed = 5) {
    this.r = rng(seed);
    this.fade = 0;
    this.signal = 1;
  }

  // lossScale: how strongly obstacles block the signal on this map
  update(dt, dronePos, pilotPos, collision, mode, lossScale = 1) {
    const d = dronePos.distanceTo(pilotPos);
    const range = mode === 'digital' ? 700 : 550;
    let q = 1 - smoothstep(range * 0.35, range, d);
    q *= Math.exp(-3 * lossScale * (collision ? collision.segmentLoss(pilotPos, dronePos) : 0));
    if (d > 40) q *= 1 - 0.35 * (1 - smoothstep(0.5, 4, dronePos.y));
    this.fade = ouStep(this.fade, 0.3, dt, this.r);
    q = clamp(q + this.fade * 0.35 * q * (1 - q), 0, 1);
    this.signal += (q - this.signal) * (1 - Math.exp(-dt / 0.08));
    return this.signal;
  }
}

// Picture artefacts for a given signal level.
export function videoEffects(mode, s) {
  if (mode === 'analog') {
    return {
      // ~0.5 light snow, ~0.3 heavy snow + tearing, <0.1 nearly all static
      snow: 0.03 + 0.92 * Math.pow(1 - smoothstep(0.02, 0.7, s), 1.6),
      tear: 1 - smoothstep(0.08, 0.5, s),
      desat: 0.85 * (1 - smoothstep(0.1, 0.5, s)),
      blocky: 0,
      scan: 1,
    };
  }
  if (mode === 'digital') {
    return { snow: 0, tear: 0, desat: 0, blocky: 1 - smoothstep(0.15, 0.4, s), scan: 0 };
  }
  return { snow: 0, tear: 0, desat: 0, blocky: 0, scan: 0 };
}
