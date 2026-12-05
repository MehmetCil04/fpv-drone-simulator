import * as THREE from 'three';
import { textures } from './textures.js';
import { loadBest, saveBest } from './gates.js';

const R = 1.1; // disc radius
const HIT_R = 1.45; // hit sphere around the centre
const SHARDS = 240;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _d = new THREE.Vector3();
const _e = new THREE.Euler();
const Y = new THREE.Vector3(0, 1, 0);

// Floating bullseye targets. Fly through one to smash it; the clock starts at
// the first hit and stops when the last one is gone.
// specs: [{ x, y, z, move?: 'bob' | 'orbit' | 'slide', amp?, speed?, axis?: 'x' | 'z' }]
export class TargetField {
  constructor(builder, specs, mapId) {
    this.specs = specs.map((s, i) => ({ amp: 3, speed: 0.5, axis: 'x', phase: i * 1.7, ...s }));
    this.key = 'fpvsim.best.' + mapId;
    this.best = loadBest(this.key);
    this.group = new THREE.Group();
    builder.group.add(this.group);
    const n = specs.length;

    const face = new THREE.MeshStandardMaterial({ map: textures.bullseye(), roughness: 0.55 });
    const rim = new THREE.MeshStandardMaterial({ color: 0xff6a1f, emissive: 0xff4a00, emissiveIntensity: 0.9, roughness: 0.4 });
    const disc = new THREE.CylinderGeometry(R, R, 0.1, 40).rotateX(Math.PI / 2);
    this.discs = new THREE.InstancedMesh(disc, [rim, face, face], n);
    const ring = new THREE.TorusGeometry(R + 0.22, 0.06, 8, 48);
    this.rings = new THREE.InstancedMesh(ring, rim, n);
    // Small hover-pod under each target (reads as a hovering drone holding it)
    const pod = new THREE.CylinderGeometry(0.18, 0.28, 0.25, 12).translate(0, -R - 0.45, 0);
    this.pods = new THREE.InstancedMesh(pod, new THREE.MeshStandardMaterial({ color: 0x2a2d31, roughness: 0.5, metalness: 0.6 }), n);
    for (const im of [this.discs, this.rings, this.pods]) {
      im.castShadow = true;
      im.frustumCulled = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.group.add(im);
    }

    // Shards
    const shardGeo = new THREE.BoxGeometry(0.28, 0.28, 0.06);
    this.shards = new THREE.InstancedMesh(shardGeo, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 }), SHARDS);
    this.shards.frustumCulled = false;
    this.shards.castShadow = true;
    this.shards.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const shardCols = [0xf5f5f0, 0xd8261c, 0xffcc11, 0xff6a1f];
    const c = new THREE.Color();
    this.shardState = Array.from({ length: SHARDS }, (_, i) => {
      this.shards.setColorAt(i, c.setHex(shardCols[i % shardCols.length]));
      return { life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Vector3(), w: new THREE.Vector3() };
    });
    this.shardHead = 0;
    this.group.add(this.shards);

    this.alive = new Array(n).fill(true);
    this.pos = this.specs.map(() => new THREE.Vector3());
    this.spin = 0;
    this.reset();
    this.update(0, 0);
  }

  setBestKey(key) {
    this.key = key;
    this.best = loadBest(key);
  }

  get total() {
    return this.specs.length;
  }

  get hit() {
    return this.alive.reduce((n, a) => n + (a ? 0 : 1), 0);
  }

  reset() {
    this.alive.fill(true);
    this.startTime = null;
    this.endTime = null;
    for (const s of this.shardState) s.life = 0;
  }

  elapsed(time) {
    if (this.startTime === null) return null;
    return (this.endTime ?? time) - this.startTime;
  }

  posAt(i, t, out) {
    const s = this.specs[i];
    out.set(s.x, s.y, s.z);
    const ph = t * s.speed + s.phase;
    if (s.move === 'bob') out.y += Math.sin(ph) * s.amp;
    else if (s.move === 'orbit') {
      out.x += Math.cos(ph) * s.amp;
      out.z += Math.sin(ph) * s.amp;
    } else if (s.move === 'slide') {
      out[s.axis] += Math.sin(ph) * s.amp;
    }
    return out;
  }

  // Segment p0 -> p1 of the drone this physics step
  check(p0, p1, time) {
    let ev = null;
    _d.copy(p1).sub(p0);
    const len2 = _d.lengthSq() || 1e-9;
    for (let i = 0; i < this.specs.length; i++) {
      if (!this.alive[i]) continue;
      const c = this.posAt(i, time, _p);
      const t = Math.max(0, Math.min(1, ((c.x - p0.x) * _d.x + (c.y - p0.y) * _d.y + (c.z - p0.z) * _d.z) / len2));
      const dx = p0.x + _d.x * t - c.x, dy = p0.y + _d.y * t - c.y, dz = p0.z + _d.z * t - c.z;
      if (dx * dx + dy * dy + dz * dz > HIT_R * HIT_R) continue;
      this.alive[i] = false;
      this.burst(c, _d, len2);
      if (this.startTime === null) this.startTime = time;
      const left = this.total - this.hit;
      ev = { type: 'target', left, hit: this.hit, total: this.total };
      if (left === 0) {
        this.endTime = time;
        const tt = time - this.startTime;
        const isBest = this.best === null || tt < this.best;
        if (isBest) {
          this.best = tt;
          saveBest(this.key, tt);
        }
        ev = { type: 'targetsDone', time: tt, best: isBest };
      }
    }
    return ev;
  }

  burst(c, dir, len2) {
    const speed = Math.sqrt(len2) * 240; // step length -> m/s
    const fwd = _s.copy(dir).normalize().multiplyScalar(Math.min(speed, 40) * 0.35);
    for (let k = 0; k < 28; k++) {
      const s = this.shardState[this.shardHead];
      this.shardHead = (this.shardHead + 1) % SHARDS;
      s.life = 2.2 + Math.random() * 0.8;
      const a = Math.random() * Math.PI * 2, rr = Math.random() * R;
      s.p.set(c.x + Math.cos(a) * rr, c.y + Math.sin(a) * rr, c.z + (Math.random() - 0.5) * 0.2);
      s.v.set((Math.random() - 0.5) * 9, Math.random() * 6 + 1, (Math.random() - 0.5) * 9).add(fwd);
      s.r.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
      s.w.set((Math.random() - 0.5) * 20, (Math.random() - 0.5) * 20, (Math.random() - 0.5) * 20);
    }
  }

  nearest(from, time, out) {
    let best = Infinity, found = false;
    for (let i = 0; i < this.specs.length; i++) {
      if (!this.alive[i]) continue;
      this.posAt(i, time, _p);
      const d = _p.distanceToSquared(from);
      if (d < best) {
        best = d;
        out.copy(_p);
        found = true;
      }
    }
    return found ? out : null;
  }

  update(dt, time) {
    this.spin += dt * 0.6;
    for (let i = 0; i < this.specs.length; i++) {
      const p = this.posAt(i, time, this.pos[i]);
      if (!this.alive[i]) {
        _m.makeScale(0, 0, 0);
      } else {
        _q.setFromAxisAngle(Y, this.spin + this.specs[i].phase);
        _m.compose(p, _q, _s.set(1, 1, 1));
      }
      this.discs.setMatrixAt(i, _m);
      this.rings.setMatrixAt(i, _m);
      this.pods.setMatrixAt(i, _m);
    }
    this.discs.instanceMatrix.needsUpdate = true;
    this.rings.instanceMatrix.needsUpdate = true;
    this.pods.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < SHARDS; i++) {
      const s = this.shardState[i];
      if (s.life > 0) {
        s.life -= dt;
        s.v.y -= 9.81 * dt;
        s.v.multiplyScalar(1 - 0.6 * dt);
        s.p.addScaledVector(s.v, dt);
        if (s.p.y < 0.03) {
          s.p.y = 0.03;
          s.v.set(s.v.x * 0.3, -s.v.y * 0.2, s.v.z * 0.3);
          s.w.multiplyScalar(0.5);
        }
        s.r.addScaledVector(s.w, dt);
        _e.set(s.r.x, s.r.y, s.r.z);
        _q.setFromEuler(_e);
        const k = Math.min(1, s.life * 2);
        _m.compose(s.p, _q, _s.set(k, k, k));
      } else {
        _m.makeScale(0, 0, 0);
      }
      this.shards.setMatrixAt(i, _m);
    }
    this.shards.instanceMatrix.needsUpdate = true;
  }
}
