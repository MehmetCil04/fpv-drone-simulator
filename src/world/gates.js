import * as THREE from 'three';

const T = 0.2; // frame bar thickness
const SIZES = {
  ground: { w: 2.8, h: 2.2, bottom: 0.35 },
  high: { w: 3, h: 2.4 },
  dive: { w: 3.2, h: 3.2 },
  ring: { w: 3.4, h: 3.4 },
};
const Y = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
const ONE = new THREE.Vector3(1, 1, 1);

// Builds one gate. The opening lies in the gate's local XY plane and must be
// crossed toward local -Z. `dir` is the horizontal direction of travel.
// spec: { x, z, type: 'ground' | 'high' | 'dive', y? }
//   high: y = height of the opening's bottom edge
//   dive: y = height of the (horizontal) opening, crossed downward
//   ring: y = height of the centre of a floating hoop (r = radius, default 1.7)
export function buildGate(builder, spec, dir, mats) {
  const size = SIZES[spec.type];
  let { w, h } = size;
  if (spec.type === 'ring' && spec.r) w = h = spec.r * 2;
  const q = new THREE.Quaternion().setFromAxisAngle(Y, Math.atan2(-dir.x, -dir.z));
  let center;
  if (spec.type === 'dive') {
    q.multiply(new THREE.Quaternion().setFromAxisAngle(X, -Math.PI / 2));
    center = new THREE.Vector3(spec.x, spec.y, spec.z);
  } else if (spec.type === 'ring') {
    center = new THREE.Vector3(spec.x, spec.y, spec.z);
  } else {
    const bottom = spec.type === 'ground' ? size.bottom : spec.y;
    center = new THREE.Vector3(spec.x, bottom + h / 2, spec.z);
  }
  const frame = new THREE.Matrix4().compose(center, q, ONE);

  if (spec.type === 'ring') {
    const R = w / 2 + T / 2;
    const torus = new THREE.Mesh(new THREE.TorusGeometry(R, T * 0.7, 10, 48), mats.idle);
    torus.position.copy(center);
    torus.quaternion.copy(q);
    builder.add(torus, true, true);
    const v = new THREE.Vector3();
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      v.set(Math.cos(a) * R, Math.sin(a) * R, 0).applyMatrix4(frame);
      builder.coll.addSphere(v, T * 0.75);
    }
    return {
      center,
      inv: frame.clone().invert(),
      w,
      h,
      round: true,
      setState(state) {
        torus.material = mats[state];
      },
    };
  }

  const frameMeshes = [];
  const add = (lx, ly, lz, sx, sy, sz, mat, list) => {
    const c = new THREE.Vector3(lx, ly, lz).applyMatrix4(frame);
    const m = builder.obb(c, new THREE.Vector3(sx, sy, sz), q, mat, { tile: 0.5, dynamic: !!list });
    if (list) list.push(m);
  };

  // Frame
  add(-(w / 2 + T / 2), 0, 0, T, h + 2 * T, T, mats.idle, frameMeshes);
  add(w / 2 + T / 2, 0, 0, T, h + 2 * T, T, mats.idle, frameMeshes);
  add(0, h / 2 + T / 2, 0, w, T, T, mats.idle, frameMeshes);
  add(0, -(h / 2 + T / 2), 0, w, T, T, mats.idle, frameMeshes);

  // Supports
  if (spec.type === 'dive') {
    // Two posts under the side bars (local Z is world up here)
    const len = spec.y + 0.6;
    const cz = (-spec.y + 0.6) / 2;
    add(-(w / 2 + T / 2), 0, cz, T * 0.8, T * 0.8, len, mats.support);
    add(w / 2 + T / 2, 0, cz, T * 0.8, T * 0.8, len, mats.support);
  } else {
    const legLen = center.y - h / 2 - T;
    if (legLen > 0.05) {
      const ly = -(h / 2 + T) - legLen / 2;
      add(-(w / 2 + T / 2), ly, 0, T * 0.8, legLen, T * 0.8, mats.support);
      add(w / 2 + T / 2, ly, 0, T * 0.8, legLen, T * 0.8, mats.support);
    }
  }

  return {
    center,
    inv: frame.clone().invert(),
    w,
    h,
    setState(state) {
      for (const m of frameMeshes) m.material = mats[state];
    },
  };
}

// Builds every gate of a closed course, facing each one from the previous
// gate toward the next.
export function buildCourseGates(builder, specs, mats) {
  const n = specs.length;
  return specs.map((s, i) => {
    const prev = specs[(i - 1 + n) % n];
    const next = specs[(i + 1) % n];
    const dir = new THREE.Vector3(next.x - prev.x, 0, next.z - prev.z).normalize();
    return buildGate(builder, s, dir, mats);
  });
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

// Sequential gate passing and lap timing. Gate 0 is start/finish.
export class RaceCourse {
  constructor(gates, mapId) {
    this.gates = gates;
    this.key = 'fpvsim.best.' + mapId;
    this.best = loadBest(this.key);
    this.laps = [];
    this.reset();
  }

  // Best laps are kept per vehicle
  setBestKey(key) {
    this.key = key;
    this.best = loadBest(key);
  }

  reset() {
    this.next = 0;
    this.lapStart = null;
    this.updateVisuals();
  }

  check(p0, p1, time) {
    const g = this.gates[this.next];
    _a.copy(p0).applyMatrix4(g.inv);
    _b.copy(p1).applyMatrix4(g.inv);
    if (_a.z > 0 && _b.z <= 0) {
      const t = _a.z / (_a.z - _b.z);
      const x = _a.x + (_b.x - _a.x) * t;
      const y = _a.y + (_b.y - _a.y) * t;
      const inside = g.round ? x * x + y * y <= (g.w / 2) * (g.w / 2) : Math.abs(x) <= g.w / 2 && Math.abs(y) <= g.h / 2;
      if (inside) return this.pass(time);
    }
    return null;
  }

  pass(time) {
    let ev = { type: 'gate', index: this.next };
    if (this.next === 0) {
      if (this.lapStart !== null) {
        const lap = time - this.lapStart;
        this.laps.unshift(lap);
        if (this.laps.length > 5) this.laps.pop();
        const isBest = this.best === null || lap < this.best;
        if (isBest) {
          this.best = lap;
          saveBest(this.key, lap);
        }
        ev = { type: 'lap', time: lap, best: isBest };
      } else {
        ev = { type: 'start' };
      }
      this.lapStart = time;
    }
    this.next = (this.next + 1) % this.gates.length;
    this.updateVisuals();
    return ev;
  }

  currentLap(time) {
    return this.lapStart === null ? null : time - this.lapStart;
  }

  updateVisuals() {
    const n = this.gates.length;
    this.gates.forEach((g, i) => {
      g.setState(i === this.next ? 'next' : i === (this.next + 1) % n ? 'upcoming' : 'idle');
    });
  }
}

export function bestKey(mapId, vehicle) {
  return 'fpvsim.best.' + mapId + (vehicle && vehicle !== 'quad' ? '.' + vehicle : '');
}

export function loadBest(key) {
  try {
    const v = parseFloat(globalThis.localStorage?.getItem(key));
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

export function saveBest(key, v) {
  try {
    globalThis.localStorage?.setItem(key, String(v));
  } catch {
    // ignore
  }
}
