import * as THREE from 'three';

function shadowed(mesh) {
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// Spinning prop: two blades plus a translucent disc that shows at high rpm.
function makeProp(radius, bladeWidth, mat, discMat) {
  const hub = new THREE.Group();
  const blades = new THREE.Group();
  for (const r of [0, Math.PI]) {
    const blade = shadowed(new THREE.Mesh(new THREE.BoxGeometry(radius, 0.002, bladeWidth), mat));
    blade.position.x = Math.cos(r) * radius / 2;
    blade.rotation.y = r;
    blades.add(blade);
  }
  hub.add(blades);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(radius, 28), discMat);
  disc.rotation.x = -Math.PI / 2;
  disc.position.y = 0.002;
  hub.add(disc);
  return { hub, blades };
}

// 5" freestyle quad, roughly to scale. Forward is -Z.
function buildQuad(discMat) {
  const g = new THREE.Group();
  const carbon = new THREE.MeshStandardMaterial({ color: 0x1b1b1d, roughness: 0.55, metalness: 0.3 });
  const accent = new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.5 });
  const metal = new THREE.MeshStandardMaterial({ color: 0x8c9399, roughness: 0.35, metalness: 0.8 });
  const propMat = new THREE.MeshStandardMaterial({ color: 0xff7a2a, roughness: 0.5 });
  const add = (geo, mat, x = 0, y = 0, z = 0) => {
    const m = shadowed(new THREE.Mesh(geo, mat));
    m.position.set(x, y, z);
    g.add(m);
    return m;
  };

  add(new THREE.BoxGeometry(0.075, 0.004, 0.15), carbon);
  add(new THREE.BoxGeometry(0.06, 0.03, 0.09), carbon, 0, 0.018, 0.005);
  add(new THREE.BoxGeometry(0.062, 0.004, 0.11), accent, 0, 0.035, 0.005);
  for (const s of [1, -1]) add(new THREE.BoxGeometry(0.33, 0.005, 0.026), carbon).rotation.y = (s * Math.PI) / 4;
  add(new THREE.BoxGeometry(0.022, 0.022, 0.02), carbon, 0, 0.018, -0.07);
  add(new THREE.CylinderGeometry(0.007, 0.008, 0.01, 12), metal, 0, 0.018, -0.083).rotation.x = Math.PI / 2;
  add(new THREE.CylinderGeometry(0.002, 0.002, 0.07, 6), carbon, 0, 0.05, 0.065).rotation.x = -0.6;
  add(new THREE.BoxGeometry(0.03, 0.006, 0.006), new THREE.MeshBasicMaterial({ color: 0x00e5ff }), 0, 0.01, 0.08);

  const props = [];
  const d = 0.117;
  for (const [x, z, dir] of [[-d, -d, 1], [d, -d, -1], [-d, d, -1], [d, d, 1]]) {
    add(new THREE.CylinderGeometry(0.014, 0.014, 0.018, 14), metal, x, 0.011, z);
    const p = makeProp(0.064, 0.012, propMat, discMat);
    p.hub.position.set(x, 0.024, z);
    g.add(p.hub);
    props.push({ ...p, dir, angle: Math.random() * 6 });
  }
  return { group: g, props, tint: [accent, propMat] };
}

// Generic four-motor tail-sitter: long fuselage, tapered wing, X tail with a
// motor pod on each fin tip. Body +Y is the
// nose; it stands on its tail fins (fin tips at y = -0.4).
function buildVtol(discMat) {
  const g = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: 0x2c3036, roughness: 0.55, metalness: 0.15 });
  const panel = new THREE.MeshStandardMaterial({ color: 0x3a3f46, roughness: 0.6, metalness: 0.1 });
  const motorMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.4, metalness: 0.6 });
  const bell = new THREE.MeshStandardMaterial({ color: 0xb8892e, roughness: 0.35, metalness: 0.8 });
  const propMat = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.5 });
  const add = (geo, mat, x = 0, y = 0, z = 0) => {
    const m = shadowed(new THREE.Mesh(geo, mat));
    m.position.set(x, y, z);
    g.add(m);
    return m;
  };

  // Fuselage
  add(new THREE.CapsuleGeometry(0.06, 0.8, 8, 20), skin, 0, 0.06, 0);

  // Tapered wing (planform in X/Y, thickness along Z): 1.3 m span,
  // 0.23 m root and 0.14 m tip chord, both edges taper equally (no sweep)
  const shape = new THREE.Shape();
  shape.moveTo(-0.65, 0.07);
  shape.lineTo(0, 0.115);
  shape.lineTo(0.65, 0.07);
  shape.lineTo(0.65, -0.07);
  shape.lineTo(0, -0.115);
  shape.lineTo(-0.65, -0.07);
  shape.closePath();
  const wingGeo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.014,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.008,
    bevelSegments: 2,
    curveSegments: 40,
  });
  wingGeo.translate(0, 0, -0.007);
  add(wingGeo, skin, 0, 0.12, 0);
  // Lighter centre panel (player colour in multiplayer). Its 0.2 m chord
  // stays inside the tapered wing out to its +-0.21 m ends.
  add(new THREE.BoxGeometry(0.42, 0.2, 0.03), panel, 0, 0.12, 0);

  // X tail: four fins with motor pods at the tips
  const props = [];
  const R = 0.24;
  [45, 135, 225, 315].forEach((deg, i) => {
    const a = (deg * Math.PI) / 180;
    const cx = Math.cos(a), cz = Math.sin(a);
    const fin = add(new THREE.BoxGeometry(R - 0.04, 0.17, 0.012), skin, cx * (R / 2 + 0.02), -0.315, cz * (R / 2 + 0.02));
    fin.rotation.y = -a;
    add(new THREE.CylinderGeometry(0.024, 0.02, 0.15, 14), motorMat, cx * R, -0.325, cz * R);
    add(new THREE.CylinderGeometry(0.027, 0.027, 0.03, 16), bell, cx * R, -0.236, cz * R);
    const p = makeProp(0.13, 0.022, propMat, discMat);
    p.hub.position.set(cx * R, -0.218, cz * R);
    g.add(p.hub);
    props.push({ ...p, dir: i % 2 ? 1 : -1, angle: Math.random() * 6 });
  });

  // Wide-angle FPV camera in the nose tip: glass dome on a dark ring
  add(new THREE.CylinderGeometry(0.034, 0.042, 0.03, 20), motorMat, 0, 0.5, 0);
  const glass = new THREE.MeshStandardMaterial({ color: 0x0a1a2a, roughness: 0.05, metalness: 0.9 });
  add(new THREE.SphereGeometry(0.03, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), glass, 0, 0.515, 0);
  return { group: g, props, tint: [panel] };
}

// Mini tail-sitter: 0.5 m span, 0.6 m from pod feet to camera dome. Same
// layout as the big one, but the motors sit on carbon rods instead of fins.
function buildMiniVtol(discMat) {
  const g = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: 0x2c3036, roughness: 0.55, metalness: 0.15 });
  const panel = new THREE.MeshStandardMaterial({ color: 0x3a3f46, roughness: 0.6, metalness: 0.1 });
  const carbon = new THREE.MeshStandardMaterial({ color: 0x151517, roughness: 0.45, metalness: 0.35 });
  const motorMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.4, metalness: 0.6 });
  const bell = new THREE.MeshStandardMaterial({ color: 0xb8892e, roughness: 0.35, metalness: 0.8 });
  const propMat = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.5 });
  const add = (geo, mat, x = 0, y = 0, z = 0) => {
    const m = shadowed(new THREE.Mesh(geo, mat));
    m.position.set(x, y, z);
    g.add(m);
    return m;
  };

  // Fuselage: 6.6 cm diameter, y -0.20 .. 0.32
  add(new THREE.CapsuleGeometry(0.033, 0.459, 8, 20), skin, 0, 0.06, 0);

  // Elliptical wing: 0.50 m span, 10.7 cm root chord, 1.1 cm thick (10 %)
  const shape = new THREE.Shape();
  shape.absellipse(0, 0, 0.244, 0.0475, 0, Math.PI * 2, false, 0);
  const wingGeo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.005,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.006,
    bevelSegments: 2,
    curveSegments: 40,
  });
  wingGeo.translate(0, 0, -0.0025);
  add(wingGeo, skin, 0, 0.075, 0);
  add(new THREE.BoxGeometry(0.16, 0.085, 0.015), panel, 0, 0.075, 0);

  // Four carbon rods from the tail of the fuselage out to the motor pods
  const props = [];
  const R = 0.125;
  const rodY = -0.19;
  [45, 135, 225, 315].forEach((deg, i) => {
    const a = (deg * Math.PI) / 180;
    const cx = Math.cos(a), cz = Math.sin(a);
    const len = R - 0.022;
    const rod = add(new THREE.CylinderGeometry(0.0045, 0.0045, len, 10), carbon, cx * (0.022 + len / 2), rodY, cz * (0.022 + len / 2));
    rod.rotation.set(0, -a, Math.PI / 2);
    // Rod clamp on the pod
    add(new THREE.CylinderGeometry(0.014, 0.014, 0.014, 14), carbon, cx * R, rodY, cz * R);
    // Motor pod (its bottom is the landing foot) + bell + prop
    add(new THREE.CylinderGeometry(0.012, 0.01, 0.0825, 14), motorMat, cx * R, -0.21, cz * R);
    add(new THREE.CylinderGeometry(0.014, 0.014, 0.015, 16), bell, cx * R, -0.161, cz * R);
    const p = makeProp(0.0635, 0.012, propMat, discMat);
    p.hub.position.set(cx * R, -0.152, cz * R);
    g.add(p.hub);
    props.push({ ...p, dir: i % 2 ? 1 : -1, angle: Math.random() * 6 });
  });
  // Collar where the rods meet the fuselage
  add(new THREE.CylinderGeometry(0.037, 0.037, 0.022, 20), carbon, 0, rodY, 0);

  // Camera in the nose tip (dome top at y = 0.349)
  add(new THREE.CylinderGeometry(0.019, 0.024, 0.019, 20), motorMat, 0, 0.3225, 0);
  const glass = new THREE.MeshStandardMaterial({ color: 0x0a1a2a, roughness: 0.05, metalness: 0.9 });
  add(new THREE.SphereGeometry(0.017, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), glass, 0, 0.332, 0);
  return { group: g, props, tint: [panel] };
}

// Swept-wing tail-sitter: 600 mm fuselage (nose y = +0.29, tail y = -0.31, CG
// at the origin), two swept wing panels between four X carbon rods that carry
// the motors at the tail and double as landing legs.
function buildXVtol(discMat) {
  const g = new THREE.Group();
  const skin = new THREE.MeshStandardMaterial({ color: 0xd9dde2, roughness: 0.5, metalness: 0.1 });
  const panel = new THREE.MeshStandardMaterial({ color: 0xff5a1f, roughness: 0.55, metalness: 0.1 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x2c3036, roughness: 0.55, metalness: 0.15 });
  const carbon = new THREE.MeshStandardMaterial({ color: 0x151517, roughness: 0.45, metalness: 0.35 });
  const motorMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.4, metalness: 0.6 });
  const bell = new THREE.MeshStandardMaterial({ color: 0xb8892e, roughness: 0.35, metalness: 0.8 });
  const propMat = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.5 });
  const add = (geo, mat, x = 0, y = 0, z = 0, parent = g) => {
    const m = shadowed(new THREE.Mesh(geo, mat));
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };

  // Fuselage: 7 cm diameter, y -0.31 .. +0.29
  add(new THREE.CapsuleGeometry(0.035, 0.53, 8, 20), skin, 0, -0.01, 0);
  // Nose bay (camera + FC, 0-130 mm) and battery bay (130-310 mm)
  add(new THREE.CylinderGeometry(0.0365, 0.0365, 0.1, 20), dark, 0, 0.21, 0);
  add(new THREE.CylinderGeometry(0.0365, 0.0365, 0.18, 20), panel, 0, 0.07, 0);

  // Wing panel planform in (radial u, y): root 150 mm, tip 80 mm, swept back
  const te = (u) => -0.11 - ((u - 0.03) * 0.07) / 0.205; // trailing edge
  const panelShape = new THREE.Shape();
  panelShape.moveTo(0.03, 0.04);
  panelShape.lineTo(0.235, -0.1);
  panelShape.lineTo(0.235, -0.18);
  panelShape.lineTo(0.03, -0.11);
  panelShape.closePath();
  const panelGeo = new THREE.ExtrudeGeometry(panelShape, {
    depth: 0.004,
    bevelEnabled: true,
    bevelThickness: 0.002,
    bevelSize: 0.003,
    bevelSegments: 2,
  });
  panelGeo.translate(0, 0, -0.002);
  // Trailing-edge control surface
  const flapShape = new THREE.Shape();
  flapShape.moveTo(0.05, te(0.05) + 0.026);
  flapShape.lineTo(0.222, te(0.222) + 0.026);
  flapShape.lineTo(0.222, te(0.222) + 0.002);
  flapShape.lineTo(0.05, te(0.05) + 0.002);
  flapShape.closePath();
  const flapGeo = new THREE.ExtrudeGeometry(flapShape, { depth: 0.0095, bevelEnabled: false });
  flapGeo.translate(0, 0, -0.00475);
  for (const side of [0, Math.PI]) {
    const wing = new THREE.Group();
    wing.rotation.y = side;
    add(panelGeo, skin, 0, 0, 0, wing);
    add(flapGeo, panel, 0, 0, 0, wing);
    g.add(wing);
  }

  // Four carbon rods at the tail, between the wing panels, out to the pods
  const props = [];
  const R = 0.13;
  const rodY = -0.285;
  [45, 135, 225, 315].forEach((deg, i) => {
    const a = (deg * Math.PI) / 180;
    const cx = Math.cos(a), cz = Math.sin(a);
    const len = R - 0.024;
    const rod = add(new THREE.CylinderGeometry(0.005, 0.005, len, 10), carbon, cx * (0.024 + len / 2), rodY, cz * (0.024 + len / 2));
    rod.rotation.set(0, -a, Math.PI / 2);
    add(new THREE.CylinderGeometry(0.014, 0.014, 0.014, 14), carbon, cx * R, rodY, cz * R);
    // Motor pod (its bottom is the landing foot) + bell + prop
    add(new THREE.CylinderGeometry(0.012, 0.01, 0.075, 14), motorMat, cx * R, -0.29, cz * R);
    add(new THREE.CylinderGeometry(0.014, 0.014, 0.015, 16), bell, cx * R, -0.244, cz * R);
    const p = makeProp(0.0635, 0.012, propMat, discMat);
    p.hub.position.set(cx * R, -0.235, cz * R);
    g.add(p.hub);
    props.push({ ...p, dir: i % 2 ? 1 : -1, angle: Math.random() * 6 });
  });
  add(new THREE.CylinderGeometry(0.039, 0.039, 0.024, 20), carbon, 0, rodY, 0);

  // Camera in the nose tip
  add(new THREE.CylinderGeometry(0.02, 0.026, 0.02, 20), motorMat, 0, 0.27, 0);
  const glass = new THREE.MeshStandardMaterial({ color: 0x0a1a2a, roughness: 0.05, metalness: 0.9 });
  add(new THREE.SphereGeometry(0.018, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), glass, 0, 0.28, 0);
  return { group: g, props, tint: [panel] };
}

export class DroneModel {
  constructor() {
    this.group = new THREE.Group();
    this.discMat = new THREE.MeshBasicMaterial({ color: 0xbfc7d0, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
    this.builds = { quad: buildQuad(this.discMat), vtol: buildVtol(this.discMat), minivtol: buildMiniVtol(this.discMat), xvtol: buildXVtol(this.discMat) };
    for (const b of Object.values(this.builds)) this.group.add(b.group);
    this.setVehicle('quad');
  }

  setVehicle(type) {
    this.type = this.builds[type] ? type : 'quad';
    for (const [k, b] of Object.entries(this.builds)) b.group.visible = k === this.type;
  }

  // Player colour (multiplayer): frame accent + props on the quad, centre panels on the VTOL
  setColor(hex) {
    for (const b of Object.values(this.builds)) for (const m of b.tint) m.color.setHex(hex);
  }

  dispose() {
    this.group.traverse((o) => {
      o.geometry?.dispose();
      if (o.material) for (const m of [].concat(o.material)) m.dispose();
    });
  }

  update(pos, quat, motor, dt, visible) {
    this.group.visible = visible;
    if (!visible) return;
    this.group.position.copy(pos);
    this.group.quaternion.copy(quat);
    const speed = motor * 400; // visual rad/s, slowed to avoid ugly strobing
    for (const p of this.builds[this.type].props) {
      p.angle += speed * p.dir * dt;
      p.hub.rotation.y = p.angle;
      p.blades.visible = motor < 0.3;
    }
    this.discMat.opacity = Math.min(0.45, Math.max(0, (motor - 0.05) * 1.5));
  }
}
