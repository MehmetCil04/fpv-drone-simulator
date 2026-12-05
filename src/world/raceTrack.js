import * as THREE from 'three';
import { textures, rng, mats, paint } from './common.js';
import { buildCourseGates, RaceCourse } from './gates.js';
import { grandstand, hangar, block, cars, streetLight } from './buildings.js';

// Gate 0 is start/finish, right in front of the start pad.
const GATES = [
  { x: 0, z: -20, type: 'ground' },
  { x: 22, z: -58, type: 'ground' },
  { x: 58, z: -82, type: 'high', y: 3.5 },
  { x: 98, z: -60, type: 'ground' },
  { x: 108, z: -15, type: 'dive', y: 9 },
  { x: 88, z: 30, type: 'ground' },
  { x: 48, z: 56, type: 'ground' },
  { x: 5, z: 72, type: 'high', y: 4 },
  { x: -42, z: 55, type: 'ground' },
  { x: -62, z: 12, type: 'ground' },
  { x: -28, z: 28, type: 'ground' },
];

export function gateMaterials() {
  const tex = textures.checker();
  return {
    idle: new THREE.MeshStandardMaterial({ map: tex, color: 0x8fb4ff, roughness: 0.6 }),
    upcoming: new THREE.MeshStandardMaterial({ map: tex, color: 0xffe066, emissive: 0x6b5200, emissiveMap: tex, roughness: 0.5 }),
    next: new THREE.MeshStandardMaterial({ map: tex, color: 0xff7a1a, emissive: 0xff5a00, emissiveIntensity: 1.4, emissiveMap: tex, roughness: 0.4 }),
    support: new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.7, metalness: 0.3 }),
  };
}

export function distToSegment(px, pz, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (a.x + dx * t), pz - (a.z + dz * t));
}

function controlTower(b, x, z) {
  b.cyl(x, z, 0, 16, 2.2, mats.concreteLight(), { seg: 20, tile: 4 });
  b.cyl(x, z, 16, 16.4, 4.2, mats.concrete(), { seg: 24 });
  // Glass cab
  b.cyl(x, z, 16.4, 19.6, 3.6, mats.glassDark(), { rTop: 3.9, seg: 16 });
  b.cyl(x, z, 19.6, 20.1, 4.3, mats.concrete(), { seg: 24 });
  b.cyl(x, z, 20.1, 23, 0.08, mats.steel(), { seg: 6, colR: 0.1 });
}

function parkingLot(b, x0, x1, z0, z1, r) {
  b.decal(x0, x1, z0, z1, 0.015, mats.asphalt(), { tile: 8 });
  const list = [];
  for (let x = x0 + 2; x < x1 - 2; x += 2.8) {
    b.decal(x - 0.06, x + 0.06, z0 + 1, z0 + 6, 0.02, mats.lineWhite());
    b.decal(x - 0.06, x + 0.06, z1 - 6, z1 - 1, 0.02, mats.lineWhite());
    if (x + 2.8 < x1 - 2) {
      if (r() < 0.7) list.push({ x: x + 1.4, z: z0 + 3.6, rot: Math.PI / 2 + (r() - 0.5) * 0.08 });
      if (r() < 0.6) list.push({ x: x + 1.4, z: z1 - 3.6, rot: -Math.PI / 2 + (r() - 0.5) * 0.08 });
    }
  }
  cars(b, list, 3);
}

export function buildRaceTrack(b) {
  // Start pad
  b.decal(-1.5, 1.5, -1.5, 1.5, 0.02, new THREE.MeshStandardMaterial({ map: textures.startPad(), roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2 }));

  const gm = gateMaterials();
  const gates = buildCourseGates(b, GATES, gm);
  const course = new RaceCourse(gates, 'race');

  // Flags beside gates
  const flagColors = [0xff4d4d, 0x2ec4ff, 0xffd23f, 0x7cff6b];
  GATES.forEach((g, i) => {
    if (g.type === 'dive') return;
    b.flag(g.x + 3.2, g.z + 1.5, flagColors[i % flagColors.length], 3.6);
  });

  // Pit tent near the start
  const tentMat = mats.whitePaint();
  const roofMat = paint(0xff5a1f, 0.7, 0);
  for (const [x, z] of [[-16, 2], [-10, 2], [-16, 8], [-10, 8]]) b.cyl(x, z, 0, 2.6, 0.05, mats.steel(), { seg: 6 });
  b.box(-16.2, -9.8, 2.6, 2.75, 1.8, 8.2, roofMat, { tile: 2 });
  const roof = b.add(new THREE.Mesh(new THREE.ConeGeometry(4.6, 1.4, 4), roofMat));
  roof.position.set(-13, 3.45, 5);
  roof.rotation.y = Math.PI / 4;
  b.coll.addBox(new THREE.Vector3(-13, 3.3, 5), new THREE.Vector3(3.2, 0.7, 3.2));
  b.box(-15, -11, 0, 0.8, 6.5, 7.5, tentMat, { tile: 2 });

  const r = rng(7);
  // Spectators' grandstand behind the start, facing the field
  grandstand(b, { x: 22, z: 14, w: 36, rows: 8 });
  // Pit building with offices
  block(b, { x0: -52, x1: -34, z0: -14, z1: -4, h: 7, style: 'ribbon', r });
  b.decal(-56, -30, -22, -14, 0.015, mats.asphalt(), { tile: 8 });
  controlTower(b, -45, -32);
  hangar(b, { x: -22, z: -58, w: 22, d: 28, h: 10 });
  b.decal(-34, -10, -76, -72, 0.015, mats.asphalt(), { tile: 8 });
  parkingLot(b, -78, -52, -46, -24, r);
  for (const [x, z] of [[-52, -20], [-34, -20], [-78, -35], [-52, -35]]) streetLight(b, x, z, Math.PI / 2, 8);

  // Trees, bushes and rocks away from the racing line and buildings
  const keepOut = [[-82, -28, -80, -2], [-32, -8, -75, -40], [2, 42, 10, 28], [-18, -8, 0, 10]];
  const trees = [];
  let tries = 0;
  while (trees.length < 190 && tries < 6000) {
    tries++;
    const a = r() * Math.PI * 2;
    const d = 20 + r() * 260;
    const x = 30 + Math.cos(a) * d, z = Math.sin(a) * d;
    let ok = Math.hypot(x, z) > 18 && !keepOut.some(([a0, a1, b0, b1]) => x > a0 - 4 && x < a1 + 4 && z > b0 - 4 && z < b1 + 4);
    for (let i = 0; ok && i < GATES.length; i++) {
      if (distToSegment(x, z, GATES[i], GATES[(i + 1) % GATES.length]) < 14) ok = false;
    }
    for (const t of trees) if (ok && Math.hypot(t.x - x, t.z - z) < 5) ok = false;
    if (!ok) continue;
    const k = r();
    const kind = k < 0.5 ? 'pine' : k < 0.85 ? 'leafy' : k < 0.95 ? 'bush' : 'rock';
    const h = kind === 'pine' ? 9 + r() * 9 : kind === 'leafy' ? 7 + r() * 6 : kind === 'bush' ? 1.2 + r() * 1.2 : 0.8 + r() * 1.4;
    trees.push({ x, z, h, kind, rot: r() * 6, hue: r(), light: r() });
  }
  b.trees(trees);

  return {
    name: 'Yarış Parkuru',
    spawn: { pos: new THREE.Vector3(0, 0, 0), yaw: 0 },
    course,
    orbit: { center: new THREE.Vector3(20, 0, -5), radius: 110, height: 45 },
  };
}
