import * as THREE from 'three';

const RANGES = [60, 150, 400]; // metres from centre to rim
const _corner = new THREE.Vector3();
const hex = (c) => '#' + (c ?? 0xffffff).toString(16).padStart(6, '0');

// Round heading-up radar in the OSD: buildings, gates, targets and the other pilots.
export class Minimap {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.rangeIdx = 1;
    this.on = true;
    this.layer = null; // top-down drawing of the static world
  }

  get range() {
    return RANGES[this.rangeIdx];
  }

  // 60 → 150 → 400 → off → 60 ...; returns a label for the OSD message
  cycle() {
    if (!this.on) {
      this.on = true;
      this.rangeIdx = 0;
    } else if (this.rangeIdx === RANGES.length - 1) {
      this.on = false;
    } else {
      this.rangeIdx++;
    }
    this.canvas.classList.toggle('hidden', !this.on);
    return this.on ? `HARITA ${this.range}M` : 'HARITA KAPALI';
  }

  // Draws every collider from above once per map
  setWorld(colliders) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const c of colliders) {
      if (Math.abs(c.c.x) > 3000 || Math.abs(c.c.z) > 3000) continue;
      x0 = Math.min(x0, c.c.x - c.br);
      x1 = Math.max(x1, c.c.x + c.br);
      z0 = Math.min(z0, c.c.z - c.br);
      z1 = Math.max(z1, c.c.z + c.br);
    }
    if (!isFinite(x0)) {
      this.layer = null;
      return;
    }
    x0 -= 10; z0 -= 10; x1 += 10; z1 += 10;
    const ext = Math.max(x1 - x0, z1 - z0);
    const ppm = Math.min(4, 2048 / ext);
    const cv = document.createElement('canvas');
    cv.width = Math.ceil((x1 - x0) * ppm);
    cv.height = Math.ceil((z1 - z0) * ppm);
    const g = cv.getContext('2d');
    g.setTransform(ppm, 0, 0, ppm, -x0 * ppm, -z0 * ppm);

    // Low things first so towers are drawn on top
    const items = colliders
      .map((c) => ({ c, top: c.type === 'cyl' ? c.y1 : c.type === 'box' ? c.c.y + (c.q ? c.br : c.h.y) : c.c.y + c.r }))
      .sort((a, b) => a.top - b.top);
    for (const { c, top } of items) {
      if (top < 0.35) continue; // flat ground pieces
      const k = Math.min(top / 35, 1);
      const shade = Math.round(120 + 110 * k);
      g.fillStyle = `rgba(${shade}, ${shade + 8}, ${shade + 20}, ${0.35 + 0.5 * k})`;
      if (c.type === 'box') {
        g.beginPath();
        for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          _corner.set(sx * c.h.x, 0, sz * c.h.z);
          if (c.q) _corner.applyQuaternion(c.q);
          g.lineTo(c.c.x + _corner.x, c.c.z + _corner.z);
        }
        g.closePath();
        g.fill();
      } else if (c.type === 'cyl') {
        if (c.r < 0.35) continue;
        g.beginPath();
        g.arc(c.x, c.z, c.r, 0, Math.PI * 2);
        g.fill();
      }
    }
    this.layer = { canvas: cv, x0, z0, w: x1 - x0, h: z1 - z0 };
  }

  // d: { me: {x, y, z, fx, fz}, peers: [{x, y, z, vx, vz, color, name, crashed}],
  //      gates: [Vector3], next: index, targets: [Vector3],
  //      route: [{x, z, seq}] mission waypoints, routeNext: seq, goal: {x, z} }
  draw(d) {
    if (!this.on) return;
    const cv = this.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = Math.round(cv.clientWidth * dpr);
    if (!size) return;
    if (cv.width !== size) cv.width = cv.height = size;
    const g = this.ctx;
    const R = size / 2;
    const k = (R - 4 * dpr) / this.range; // px per metre
    const me = d.me;

    // Heading-up: rotate the world so the drone's forward points up
    if (me.fx * me.fx + me.fz * me.fz > 0.04) this.rot = -Math.PI / 2 - Math.atan2(me.fz, me.fx);
    const rot = this.rot ?? 0;
    const cos = Math.cos(rot), sin = Math.sin(rot);
    const toScreen = (x, z) => {
      const dx = x - me.x, dz = z - me.z;
      return [(dx * cos - dz * sin) * k, (dx * sin + dz * cos) * k];
    };

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, size, size);
    g.save();
    g.beginPath();
    g.arc(R, R, R - dpr, 0, Math.PI * 2);
    g.clip();
    g.fillStyle = 'rgba(8, 12, 18, 0.58)';
    g.fillRect(0, 0, size, size);

    if (this.layer) {
      const L = this.layer;
      g.save();
      g.translate(R, R);
      g.rotate(rot);
      g.scale(k, k);
      g.translate(-me.x, -me.z);
      g.globalAlpha = 0.9;
      g.drawImage(L.canvas, L.x0, L.z0, L.w, L.h);
      g.restore();
    }

    g.translate(R, R);
    // Half-range ring
    g.strokeStyle = 'rgba(255, 255, 255, 0.15)';
    g.lineWidth = dpr;
    g.beginPath();
    g.arc(0, 0, (R - 4 * dpr) / 2, 0, Math.PI * 2);
    g.stroke();

    const inside = (sx, sy, margin) => {
      const r = Math.hypot(sx, sy);
      const max = R - margin;
      return r <= max ? [sx, sy, true] : [(sx / r) * max, (sy / r) * max, false];
    };

    // Mission route (ground station) and the GUIDED target
    if (d.route?.length) {
      g.strokeStyle = 'rgba(255, 210, 63, 0.7)';
      g.lineWidth = 1.5 * dpr;
      g.setLineDash([4 * dpr, 3 * dpr]);
      g.beginPath();
      d.route.forEach((p, i) => {
        const [sx, sy] = toScreen(p.x, p.z);
        if (i) g.lineTo(sx, sy);
        else g.moveTo(sx, sy);
      });
      g.stroke();
      g.setLineDash([]);
      for (const p of d.route) {
        const next = p.seq === d.routeNext;
        const [sx, sy, inRange] = inside(...toScreen(p.x, p.z), 6 * dpr);
        if (!inRange && !next) continue;
        g.fillStyle = next ? '#ffd23f' : 'rgba(255, 210, 63, 0.75)';
        g.fillRect(sx - (next ? 4 : 2.5) * dpr, sy - (next ? 4 : 2.5) * dpr, (next ? 8 : 5) * dpr, (next ? 8 : 5) * dpr);
      }
    }
    if (d.goal) {
      const [sx, sy] = inside(...toScreen(d.goal.x, d.goal.z), 6 * dpr);
      g.strokeStyle = '#3dffd8';
      g.lineWidth = 2 * dpr;
      g.beginPath();
      g.arc(sx, sy, 4.5 * dpr, 0, Math.PI * 2);
      g.stroke();
    }

    // Gates and targets
    if (d.gates) {
      d.gates.forEach((p, i) => {
        const next = i === d.next;
        const [sx, sy, inRange] = inside(...toScreen(p.x, p.z), 6 * dpr);
        if (!inRange && !next) return;
        g.fillStyle = next ? '#ff9a2e' : 'rgba(255, 255, 255, 0.7)';
        g.beginPath();
        g.arc(sx, sy, (next ? 4 : 2.5) * dpr, 0, Math.PI * 2);
        g.fill();
      });
    }
    if (d.targets) {
      g.fillStyle = '#ff5a4e';
      for (const p of d.targets) {
        const [sx, sy] = toScreen(p.x, p.z);
        if (sx * sx + sy * sy > R * R) continue;
        g.beginPath();
        g.arc(sx, sy, 2 * dpr, 0, Math.PI * 2);
        g.fill();
      }
    }

    // Other pilots
    g.font = `700 ${Math.round(10 * dpr)}px "JetBrains Mono", monospace`;
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    for (const p of d.peers) {
      const [sx, sy, inRange] = inside(...toScreen(p.x, p.z), 7 * dpr);
      const col = hex(p.color);
      g.globalAlpha = inRange ? 1 : 0.75;
      g.lineWidth = 2 * dpr;
      g.strokeStyle = '#000';
      if (p.crashed) {
        const r = 4 * dpr;
        g.strokeStyle = '#000';
        g.lineWidth = 4 * dpr;
        g.beginPath();
        g.moveTo(sx - r, sy - r); g.lineTo(sx + r, sy + r);
        g.moveTo(sx + r, sy - r); g.lineTo(sx - r, sy + r);
        g.stroke();
        g.strokeStyle = '#ff4a3d';
        g.lineWidth = 2 * dpr;
        g.stroke();
      } else {
        g.fillStyle = col;
        g.beginPath();
        g.arc(sx, sy, 4.5 * dpr, 0, Math.PI * 2);
        g.fill();
        g.stroke();
        // Direction of travel
        const sp = Math.hypot(p.vx, p.vz);
        if (sp > 1.5) {
          const [hx, hy] = [(p.vx * cos - p.vz * sin) / sp, (p.vx * sin + p.vz * cos) / sp];
          g.strokeStyle = col;
          g.lineWidth = 2 * dpr;
          g.beginPath();
          g.moveTo(sx + hx * 5 * dpr, sy + hy * 5 * dpr);
          g.lineTo(sx + hx * 11 * dpr, sy + hy * 11 * dpr);
          g.stroke();
        }
      }
      // Name (+ arrow if well above / below us)
      const dy = p.y - me.y;
      const label = p.name + (dy > 4 ? ' ▲' : dy < -4 ? ' ▼' : '');
      const right = sx < R * 0.35;
      g.textAlign = right ? 'left' : 'right';
      const tx = sx + (right ? 8 : -8) * dpr;
      g.lineWidth = 3 * dpr;
      g.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      g.strokeText(label, tx, sy);
      g.fillStyle = col;
      g.fillText(label, tx, sy);
    }
    g.globalAlpha = 1;

    // North marker on the rim
    const [nx, ny] = toScreen(me.x, me.z - 1);
    const nl = Math.hypot(nx, ny) || 1;
    const nr = R - 10 * dpr;
    g.textAlign = 'center';
    g.font = `800 ${Math.round(10 * dpr)}px "JetBrains Mono", monospace`;
    g.lineWidth = 3 * dpr;
    g.strokeStyle = '#000';
    g.strokeText('K', (nx / nl) * nr, (ny / nl) * nr);
    g.fillStyle = '#ff9a2e';
    g.fillText('K', (nx / nl) * nr, (ny / nl) * nr);

    // Us: arrow in the middle
    const a = 7 * dpr;
    g.beginPath();
    g.moveTo(0, -a);
    g.lineTo(a * 0.7, a * 0.75);
    g.lineTo(0, a * 0.35);
    g.lineTo(-a * 0.7, a * 0.75);
    g.closePath();
    g.fillStyle = hex(d.myColor ?? 0xffffff);
    g.strokeStyle = '#000';
    g.lineWidth = 2 * dpr;
    g.fill();
    g.stroke();
    g.restore();

    // Rim and range
    g.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    g.lineWidth = 2 * dpr;
    g.beginPath();
    g.arc(R, R, R - dpr, 0, Math.PI * 2);
    g.stroke();
    g.font = `700 ${Math.round(9 * dpr)}px "JetBrains Mono", monospace`;
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.lineWidth = 3 * dpr;
    g.strokeStyle = '#000';
    g.strokeText(`${this.range}m`, R, size - 6 * dpr);
    g.fillStyle = 'rgba(255, 255, 255, 0.85)';
    g.fillText(`${this.range}m`, R, size - 6 * dpr);
  }
}
