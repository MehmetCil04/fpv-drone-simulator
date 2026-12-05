import * as THREE from 'three';

const _l = new THREE.Vector3();
const _m = new THREE.Vector3();
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function isIdentity(q) {
  return !q || (Math.abs(q.x) + Math.abs(q.y) + Math.abs(q.z) < 1e-9);
}

// Static colliders (boxes, vertical cylinders, spheres) plus a flat ground.
// Only sphere-vs-world queries are needed: the drone is a sphere.
export class CollisionWorld {
  constructor() {
    this.colliders = [];
    this.groundY = 0;
    this._pool = Array.from({ length: 24 }, () => ({ n: new THREE.Vector3(), d: 0 }));
    this._out = [];
    this._cand = [];
  }

  clear() {
    this.colliders.length = 0;
  }

  addBox(center, half, quat = null) {
    const q = isIdentity(quat) ? null : quat.clone();
    this.colliders.push({
      type: 'box',
      c: center.clone(),
      h: half.clone(),
      q,
      qi: q ? q.clone().invert() : null,
      br: half.length(),
    });
  }

  addCylinder(x, z, y0, y1, r) {
    this.colliders.push({
      type: 'cyl', x, z, y0, y1, r,
      c: new THREE.Vector3(x, (y0 + y1) / 2, z),
      br: Math.hypot(r, (y1 - y0) / 2),
    });
  }

  addSphere(center, r) {
    this.colliders.push({ type: 'sph', c: center.clone(), r, br: r });
  }

  // How much the obstacles between two points block a radio signal: solid
  // boxes by the distance the signal travels through them (a ~12 m building
  // ~0.4, a thin parapet almost nothing), tree / cylinder ~0.12, poles ~0.03.
  segmentLoss(a, b) {
    let loss = 0;
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len2 = dx * dx + dy * dy + dz * dz || 1e-9;
    const len = Math.sqrt(len2);
    for (const col of this.colliders) {
      const t = clamp(((col.c.x - a.x) * dx + (col.c.y - a.y) * dy + (col.c.z - a.z) * dz) / len2, 0, 1);
      const ex = a.x + dx * t - col.c.x, ey = a.y + dy * t - col.c.y, ez = a.z + dz * t - col.c.z;
      if (ex * ex + ey * ey + ez * ez > col.br * col.br) continue;
      if (col.type === 'box') {
        const span = this._segBox(col, a, b);
        if (span > 0) loss += Math.min(0.45, span * len * 0.035);
      } else if (col.type === 'cyl') {
        if (this._segCyl(col, a, dx, dy, dz)) loss += col.r < 0.3 ? 0.03 : 0.12;
      }
    }
    return loss;
  }

  // Fraction of segment a-b inside the box (0 = misses it)
  _segBox(col, a, b) {
    _l.copy(a).sub(col.c);
    _m.copy(b).sub(col.c);
    if (col.qi) {
      _l.applyQuaternion(col.qi);
      _m.applyQuaternion(col.qi);
    }
    let t0 = 0, t1 = 1;
    for (const k of ['x', 'y', 'z']) {
      const o = _l[k], d = _m[k] - _l[k], h = col.h[k];
      if (Math.abs(d) < 1e-9) {
        if (o < -h || o > h) return 0;
        continue;
      }
      let ta = (-h - o) / d, tb = (h - o) / d;
      if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta);
      t1 = Math.min(t1, tb);
      if (t0 > t1) return 0;
    }
    return t1 - t0;
  }

  _segCyl(col, a, dx, dy, dz) {
    const ox = a.x - col.x, oz = a.z - col.z;
    const A = dx * dx + dz * dz, B = 2 * (ox * dx + oz * dz), C = ox * ox + oz * oz - col.r * col.r;
    if (A < 1e-9) return C <= 0;
    const disc = B * B - 4 * A * C;
    if (disc < 0) return false;
    const sq = Math.sqrt(disc);
    const ta = Math.max((-B - sq) / (2 * A), 0), tb = Math.min((-B + sq) / (2 * A), 1);
    if (ta > tb) return false;
    const y = a.y + dy * ((ta + tb) / 2);
    return y >= col.y0 && y <= col.y1;
  }

  _push(nx, ny, nz, d) {
    const out = this._out;
    if (out.length >= this._pool.length) return null;
    const c = this._pool[out.length];
    c.n.set(nx, ny, nz);
    c.d = d;
    out.push(c);
    return c;
  }

  // Collects colliders near a bounding sphere; pass the result to contacts()
  // to test many small spheres of one body without scanning the whole world.
  gather(p, r) {
    const out = this._cand;
    out.length = 0;
    for (const col of this.colliders) {
      const dx = p.x - col.c.x, dy = p.y - col.c.y, dz = p.z - col.c.z;
      const reach = col.br + r;
      if (dx * dx + dy * dy + dz * dz <= reach * reach) out.push(col);
    }
    return out;
  }

  // Returns contacts {n: outward normal, d: penetration depth} for sphere (p, r).
  // The returned array and its objects are reused between calls.
  contacts(p, r, candidates = this.colliders) {
    this._out.length = 0;

    if (p.y - r < this.groundY) this._push(0, 1, 0, this.groundY + r - p.y);

    for (const col of candidates) {
      const dx0 = p.x - col.c.x, dy0 = p.y - col.c.y, dz0 = p.z - col.c.z;
      const reach = col.br + r;
      if (dx0 * dx0 + dy0 * dy0 + dz0 * dz0 > reach * reach) continue;

      if (col.type === 'box') this._box(col, p, r);
      else if (col.type === 'cyl') this._cyl(col, p, r);
      else this._sph(col, p, r);
    }
    return this._out;
  }

  _box(col, p, r) {
    _l.copy(p).sub(col.c);
    if (col.qi) _l.applyQuaternion(col.qi);
    const { x: hx, y: hy, z: hz } = col.h;
    const cx = clamp(_l.x, -hx, hx), cy = clamp(_l.y, -hy, hy), cz = clamp(_l.z, -hz, hz);
    const dx = _l.x - cx, dy = _l.y - cy, dz = _l.z - cz;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r * r) return;

    let nx, ny, nz, depth;
    if (d2 > 1e-12) {
      const d = Math.sqrt(d2);
      nx = dx / d; ny = dy / d; nz = dz / d;
      depth = r - d;
    } else {
      // Centre inside the box: push out along the shallowest axis.
      const px = hx - Math.abs(_l.x), py = hy - Math.abs(_l.y), pz = hz - Math.abs(_l.z);
      nx = ny = nz = 0;
      if (px < py && px < pz) { nx = Math.sign(_l.x) || 1; depth = px + r; }
      else if (py < pz) { ny = Math.sign(_l.y) || 1; depth = py + r; }
      else { nz = Math.sign(_l.z) || 1; depth = pz + r; }
    }
    const c = this._push(nx, ny, nz, depth);
    if (c && col.q) c.n.applyQuaternion(col.q);
  }

  _cyl(col, p, r) {
    const dx = p.x - col.x, dz = p.z - col.z;
    const rd = Math.hypot(dx, dz);
    const R = col.r;
    const cy = clamp(p.y, col.y0, col.y1);
    let qx = p.x, qz = p.z;
    if (rd > R) { qx = col.x + (dx / rd) * R; qz = col.z + (dz / rd) * R; }
    const ex = p.x - qx, ey = p.y - cy, ez = p.z - qz;
    const d2 = ex * ex + ey * ey + ez * ez;
    if (d2 > r * r) return;

    if (d2 > 1e-12) {
      const d = Math.sqrt(d2);
      this._push(ex / d, ey / d, ez / d, r - d);
      return;
    }
    const penR = R - rd, penDown = p.y - col.y0, penUp = col.y1 - p.y;
    if (penR < penDown && penR < penUp) {
      if (rd > 1e-6) this._push(dx / rd, 0, dz / rd, penR + r);
      else this._push(1, 0, 0, penR + r);
    } else if (penUp < penDown) this._push(0, 1, 0, penUp + r);
    else this._push(0, -1, 0, penDown + r);
  }

  _sph(col, p, r) {
    const dx = p.x - col.c.x, dy = p.y - col.c.y, dz = p.z - col.c.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const sum = r + col.r;
    if (d >= sum) return;
    if (d > 1e-6) this._push(dx / d, dy / d, dz / d, sum - d);
    else this._push(0, 1, 0, sum);
  }
}
