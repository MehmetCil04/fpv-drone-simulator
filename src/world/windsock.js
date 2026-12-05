import * as THREE from 'three';

const POLE_H = 5;
const _wind = new THREE.Vector3();

// Orange/white windsock on a pole: swings downwind, droops in calm air.
export class Windsock {
  constructor() {
    this.group = new THREE.Group();
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.04, 0.06, POLE_H, 8),
      new THREE.MeshStandardMaterial({ color: 0xc8ccd0, metalness: 0.5, roughness: 0.4 }),
    );
    pole.position.y = POLE_H / 2;
    pole.castShadow = true;
    this.group.add(pole);

    // Sock along local +X from the pivot at the pole top, in 5 stripes
    this.pivot = new THREE.Group();
    this.pivot.position.y = POLE_H - 0.15;
    this.group.add(this.pivot);
    const orange = new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.8, side: THREE.DoubleSide });
    const white = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.8, side: THREE.DoubleSide });
    const len = 1.7, seg = 5;
    for (let i = 0; i < seg; i++) {
      const r0 = 0.26 - (0.14 * i) / seg, r1 = 0.26 - (0.14 * (i + 1)) / seg;
      const g = new THREE.CylinderGeometry(r1, r0, len / seg, 16, 1, true);
      g.rotateZ(-Math.PI / 2); // axis along +X, wide end at the pole
      const m = new THREE.Mesh(g, i % 2 ? white : orange);
      m.position.x = (len / seg) * (i + 0.5);
      m.castShadow = true;
      this.pivot.add(m);
    }
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.015, 6, 20), white);
    ring.rotation.y = Math.PI / 2;
    this.pivot.add(ring);
    this.yaw = 0;
    this.droop = 1.2;
  }

  place(x, z, collision) {
    this.group.position.set(x, 0, z);
    collision.addCylinder(x, z, 0, POLE_H, 0.08);
  }

  update(dt, wind) {
    if (!wind) return;
    wind.at(_wind.set(this.group.position.x, POLE_H, this.group.position.z), _wind);
    const hs = Math.hypot(_wind.x, _wind.z);
    const k = 1 - Math.exp(-dt * 3);
    if (hs > 0.2) {
      const target = Math.atan2(-_wind.z, _wind.x);
      let d = target - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * k;
    }
    // Full sock at ~7 m/s, hanging limp when calm
    const droopTarget = (1 - Math.min(hs / 7, 1)) * 1.3;
    this.droop += (droopTarget - this.droop) * k;
    this.pivot.rotation.set(0, this.yaw, -this.droop, 'YZX');
  }
}
