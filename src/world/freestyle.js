import * as THREE from 'three';
import { rng, mats, paint } from './common.js';
import { tower, block, parkingGarage, crane, house, cars, streetLight } from './buildings.js';
import { TargetField } from './targets.js';

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);

// Wall running along X at depth z. openings: [{ a, b, lo, hi }] in x / y.
function wallX(b, mat, z, x0, x1, y0, y1, t, openings = []) {
  let x = x0;
  for (const o of [...openings].sort((p, q) => p.a - q.a)) {
    b.box(x, o.a, y0, y1, z - t / 2, z + t / 2, mat);
    b.box(o.a, o.b, y0, o.lo, z - t / 2, z + t / 2, mat);
    b.box(o.a, o.b, o.hi, y1, z - t / 2, z + t / 2, mat);
    x = o.b;
  }
  b.box(x, x1, y0, y1, z - t / 2, z + t / 2, mat);
}

// Wall running along Z at x. openings: [{ a, b, lo, hi }] in z / y.
function wallZ(b, mat, x, z0, z1, y0, y1, t, openings = []) {
  let z = z0;
  for (const o of [...openings].sort((p, q) => p.a - q.a)) {
    b.box(x - t / 2, x + t / 2, y0, y1, z, o.a, mat);
    b.box(x - t / 2, x + t / 2, y0, o.lo, o.a, o.b, mat);
    b.box(x - t / 2, x + t / 2, o.hi, y1, o.a, o.b, mat);
    z = o.b;
  }
  b.box(x - t / 2, x + t / 2, y0, y1, z, z1, mat);
}

// Floor slab with a rectangular hole.
function slab(b, mat, y, t, [x0, x1, z0, z1], hole) {
  if (!hole) return b.box(x0, x1, y, y + t, z0, z1, mat);
  const [hx0, hx1, hz0, hz1] = hole;
  b.box(x0, hx0, y, y + t, z0, z1, mat);
  b.box(hx1, x1, y, y + t, z0, z1, mat);
  b.box(hx0, hx1, y, y + t, z0, hz0, mat);
  b.box(hx0, hx1, y, y + t, hz1, z1, mat);
}

function buildBando(b, concrete, dark) {
  const X0 = -15, X1 = 15, Z0 = -52, Z1 = -24, ST = 0.35;
  const outer = [X0, X1, Z0, Z1];

  // Columns
  for (const x of [-15, -5, 5, 15]) {
    for (const z of [-52, -38, -24]) {
      const top = x > 2 ? 8.35 : 12.35;
      b.box(x - 0.3, x + 0.3, 0, top, z - 0.3, z + 0.3, concrete, { tile: 2 });
    }
  }

  // Floors: an atrium hole on level 1, a hole near the edge on level 2, half a roof
  slab(b, concrete, 4, ST, outer, [-5, 5, -44, -32]);
  slab(b, concrete, 8, ST, outer, [5, 15, -52, -42]);
  slab(b, concrete, 12, ST, [X0, 2, Z0, Z1], [-11, -6, -46, -40]);

  // Back wall (z = Z0), window openings
  wallX(b, concrete, Z0, X0, X1, 0, 4, 0.4, [
    { a: -12, b: -8, lo: 1, hi: 3 }, { a: -2, b: 2, lo: 1, hi: 3 }, { a: 8, b: 12, lo: 1, hi: 3 },
  ]);
  wallX(b, concrete, Z0, X0, X1, 4.35, 8, 0.4, [
    { a: -13, b: -7, lo: 5, hi: 7.6 }, { a: -3, b: 3, lo: 5, hi: 7.6 }, { a: 7, b: 13, lo: 5, hi: 7.6 },
  ]);
  wallX(b, concrete, Z0, X0, 2, 8.35, 12, 0.4, [{ a: -10, b: -4, lo: 9, hi: 11.4 }]);

  // Left side: door + window, right side: big garage opening
  wallZ(b, concrete, X0, Z0, Z1, 0, 4, 0.4, [
    { a: -48, b: -44, lo: 1.2, hi: 3 }, { a: -40, b: -34, lo: 0, hi: 3.2 },
  ]);
  wallZ(b, concrete, X0, Z0, Z1, 4.35, 8, 0.4, [{ a: -47, b: -29, lo: 5.2, hi: 7.4 }]);
  wallZ(b, concrete, X1, Z0, Z1, 0, 4, 0.4, [{ a: -49, b: -27, lo: 0, hi: 3.5 }]);

  // Parapets on the open front
  wallX(b, concrete, Z1, X0, X1, 4.35, 5.3, 0.25, [{ a: -3, b: 3, lo: 4.35, hi: 5.3 }]);
  wallX(b, concrete, Z1, X0, X1, 8.35, 9.2, 0.25, [{ a: 6, b: 15, lo: 8.35, hi: 9.2 }]);

  // Stair tower outside the back corner
  b.box(15.3, 20, 0, 15, -52, -46, dark, { tile: 3 });
}

function buildTowers(b, r) {
  tower(b, { x0: 30, x1: 42, z0: -45, z1: -25, h: 32, style: 'office', crown: 'mech', r });
  tower(b, { x0: 48, x1: 60, z0: -45, z1: -25, h: 24, style: 'glass', crown: 'antenna', r });
  // Sky bridge across the 6 m gap
  b.box(42, 48, 17, 18.6, -36.5, -33.5, mats.facade('glass'), { tile: 6, tileY: 3.2 });
  b.box(42, 48, 16.8, 17, -36.7, -33.3, mats.concreteLight(), { tile: 2 });
}

function buildWaterTower(b) {
  const steel = mats.steel();
  const tank = paint(0xd8dde0, 0.45, 0.35);
  const cx = 40, cz = 25;
  for (const sx of [-3, 3]) for (const sz of [-3, 3]) b.cyl(cx + sx, cz + sz, 0, 14, 0.25, steel, { seg: 8 });
  for (const y of [5, 10]) {
    b.box(cx - 3, cx + 3, y - 0.1, y + 0.1, cz - 3.1, cz - 2.9, steel, { tile: 1 });
    b.box(cx - 3, cx + 3, y - 0.1, y + 0.1, cz + 2.9, cz + 3.1, steel, { tile: 1 });
    b.box(cx - 3.1, cx - 2.9, y - 0.1, y + 0.1, cz - 3, cz + 3, steel, { tile: 1 });
    b.box(cx + 2.9, cx + 3.1, y - 0.1, y + 0.1, cz - 3, cz + 3, steel, { tile: 1 });
  }
  b.cyl(cx, cz, 14, 20, 4.5, tank, { seg: 24 });
  const cone = b.add(new THREE.Mesh(new THREE.ConeGeometry(4.7, 2.5, 24), tank));
  cone.position.set(cx, 21.25, cz);
  b.coll.addCylinder(cx, cz, 20, 21.6, 3);
}

function buildBridge(b, concrete) {
  // River: banks of dirt below a reflective surface
  b.decal(-400, 400, 44, 63, 0.01, mats.concreteDark(), { tile: 6 });
  b.decal(-400, 400, 45, 62, 0.03, mats.water(), { tile: 20 });
  b.box(-6, 6, 6, 6.6, 38, 69, concrete);
  b.box(-6, -5.7, 6.6, 7.6, 38, 69, concrete, { tile: 2 });
  b.box(5.7, 6, 6.6, 7.6, 38, 69, concrete, { tile: 2 });
  for (const z of [45.5, 53.5, 61.5]) for (const x of [-4, 4]) b.cyl(x, z, 0, 6, 0.8, concrete, { seg: 12 });

  // Ramps up to the deck at both ends
  const ang = Math.atan2(6, 12);
  const len = Math.hypot(12, 6);
  const q1 = new THREE.Quaternion().setFromAxisAngle(X_AXIS, -ang);
  const q2 = new THREE.Quaternion().setFromAxisAngle(X_AXIS, ang);
  b.obb(new THREE.Vector3(0, 3.1, 32), new THREE.Vector3(12, 0.6, len), q1, concrete);
  b.obb(new THREE.Vector3(0, 3.1, 75), new THREE.Vector3(12, 0.6, len), q2, concrete);
}

function buildSkatePark(b, concrete) {
  const wood = mats.wood();
  const cx = -45, cz = 10;
  // Kickers
  for (const [dx, dz, rot, a] of [[0, 0, 0, 0.35], [8, -6, Math.PI / 2, 0.3], [-7, 6, Math.PI, 0.45]]) {
    const q = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, rot).multiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, a));
    const l = 6;
    b.obb(new THREE.Vector3(cx + dx, Math.sin(a) * l / 2, cz + dz), new THREE.Vector3(4, 0.3, l), q, wood, { tile: 1 });
  }
  // Funbox and a rail
  b.box(cx - 3, cx + 3, 0, 1.2, cz + 12, cz + 16, concrete, { tile: 2 });
  b.box(cx - 8, cx + 8, 0.9, 1.0, cz - 14.05, cz - 13.95, wood, { tile: 1 });
  // Half pipe: curved wall approximated with tilted slabs
  for (let i = 0; i < 6; i++) {
    const a = (i + 0.5) * (Math.PI / 2) / 6;
    const R = 5;
    const y = R - Math.cos(a) * R;
    const z = cz - 24 - Math.sin(a) * R;
    const q = new THREE.Quaternion().setFromAxisAngle(X_AXIS, a);
    b.obb(new THREE.Vector3(cx, y, z), new THREE.Vector3(14, 0.3, (Math.PI / 2) * R / 6 + 0.05), q, concrete, { tile: 2 });
  }
}

function buildContainers(b) {
  const colors = [0xa8382b, 0x2d5f8f, 0x2f6e43, 0xb9781d, 0x6a3d7d, 0x566573];
  const metal = mats.metal();
  const cmats = colors.map((c) => {
    const m = metal.clone();
    m.color.setHex(c).multiplyScalar(1.6);
    return m;
  });
  const L = 6, H = 2.6, W = 2.44;
  const place = (x, y, z, rot, m) => {
    if (rot) b.box(x, x + W, y, y + H, z, z + L, cmats[m], { tile: 2.5 });
    else b.box(x, x + L, y, y + H, z, z + W, cmats[m], { tile: 2.5 });
  };
  place(-48, 0, -60, false, 0);
  place(-48, 0, -57.2, false, 1);
  place(-48, H, -60, false, 2);
  place(-40, 0, -60, false, 3);
  place(-40, H, -60, false, 4);
  place(-40, 2 * H, -60, false, 5);
  // Container arch: two stacks with one on top, a gap under it
  place(-32, 0, -66, true, 1);
  place(-32, H, -66, true, 0);
  place(-25.5, 0, -66, true, 3);
  place(-25.5, H, -66, true, 2);
  b.box(-32, -23.06, 2 * H, 3 * H, -66, -63.56, cmats[5], { tile: 2.5 });
}

function buildTunnel(b, concrete) {
  const x0 = -85, x1 = -75, z0 = -40, z1 = 0;
  b.box(x0, x0 + 0.5, 0, 6, z0, z1, concrete);
  b.box(x1 - 0.5, x1, 0, 6, z0, z1, concrete);
  // Roof with a skylight gap
  b.box(x0, x1, 6, 6.6, z0, -24, concrete);
  b.box(x0, x1, 6, 6.6, -18, z1, concrete);
}

function buildLights(b, list) {
  for (const [x, z, dir] of list) streetLight(b, x, z, dir, 9);
}

// Brick factory hall with a tall chimney
function buildFactory(b, r) {
  block(b, { x0: 58, x1: 88, z0: -95, z1: -68, h: 11, style: 'brickDark', r });
  block(b, { x0: 62, x1: 76, z0: -68, z1: -60, h: 6, style: 'officeDark', r });
  b.cyl(97, -80, 0, 46, 2.4, mats.brick(), { rTop: 1.6, seg: 20, tile: 3 });
  b.cyl(97, -80, 46, 47, 1.85, mats.concreteDark(), { seg: 20 });
  // Pipe bridge from the hall to the chimney
  b.box(88, 95, 8, 8.8, -80.6, -79.4, mats.steel(), { tile: 2 });
}

function buildHouses(b, r) {
  const styles = ['house', 'houseWhite'];
  const list = [-62, -46, -30, 22, 38, 54];
  list.forEach((x, i) => {
    house(b, { x, z: 96, w: 9 + r() * 2, d: 8, style: styles[i % 2], r });
    // Garden hedge
    b.trees([{ x: x - 5.5, z: 89, h: 1.4, kind: 'bush', rot: r() * 6 }, { x: x + 5.5, z: 89, h: 1.2, kind: 'bush', rot: r() * 6 }]);
  });
  // Street in front of the houses
  b.decal(-80, 80, 84, 89, 0.015, mats.asphalt(), { tile: 8 });
  cars(b, [{ x: -38, z: 86.5, rot: 0 }, { x: 30, z: 86.5, rot: Math.PI }, { x: 46, z: 86.5, rot: 0.02 }], 2);
}

// Floating targets: through the bando, under the sky bridge and the bridge,
// above the chimney, inside the parking garage, over the river...
const FREESTYLE_TARGETS = [
  { x: 6, y: 5, z: -10, move: 'bob', amp: 1.5, speed: 0.8 },
  { x: 0, y: 6.2, z: -38 },
  { x: -9, y: 2.1, z: -46 },
  { x: 45, y: 13.5, z: -35 },
  { x: 36, y: 38, z: -35, move: 'bob', amp: 2 },
  { x: 54, y: 30, z: -35 },
  { x: 40, y: 7, z: 25 },
  { x: 40, y: 26, z: 25 },
  { x: 0, y: 3, z: 49.5 },
  { x: 60, y: 4, z: 53.5, move: 'slide', axis: 'x', amp: 10, speed: 0.4 },
  { x: -80, y: 3, z: -32 },
  { x: -45, y: 5, z: 8 },
  { x: -27.5, y: 2.6, z: -64.8 },
  { x: 80, y: 4.65, z: 2 },
  { x: 92, y: 17, z: 2 },
  { x: 97, y: 51, z: -80 },
  { x: 74 + Math.cos(Math.PI * 0.85) * 26, y: 34, z: 30 - Math.sin(Math.PI * 0.85) * 26 },
  { x: -40, y: 28, z: -20, move: 'orbit', amp: 9, speed: 0.25 },
  { x: -60, y: 18, z: 55 },
  { x: -38, y: 9, z: 96 },
];

export function buildFreestyle(b) {
  const concrete = mats.concrete();
  const dark = mats.concreteDark();
  const r = rng(11);
  b.decal(-30, 25, -62, 18, 0.015, mats.asphalt(), { tile: 8 });

  // Parking lines and a few parked cars
  for (let i = 0; i < 9; i++) b.decal(-28 + i * 3 - 0.06, -28 + i * 3 + 0.06, -16, -11, 0.02, mats.lineWhite());
  cars(b, [{ x: -23.5, z: -13.5, rot: Math.PI / 2 }, { x: -14.5, z: -13.5, rot: Math.PI / 2 + 0.05 }, { x: -11.5, z: -13.5, rot: -Math.PI / 2 }], 5);

  buildBando(b, concrete, dark);
  buildTowers(b, r);
  buildWaterTower(b);
  buildBridge(b, concrete);
  buildSkatePark(b, concrete);
  buildContainers(b);
  buildTunnel(b, concrete);
  buildLights(b, [[-22, -8, 0], [20, -8, Math.PI], [-22, 12, 0], [20, 12, Math.PI]]);
  parkingGarage(b, { x0: 70, x1: 102, z0: -10, z1: 14, levels: 4, r });
  b.decal(66, 106, -14, 18, 0.012, mats.asphalt(), { tile: 8 });
  buildFactory(b, r);
  crane(b, { x: 74, z: 30, h: 44, jib: 34, rot: Math.PI * 0.85 });
  buildHouses(b, r);

  // Trees outside the built-up area
  const keepOut = [
    [-35, 28, -70, 20], [25, 65, -50, -20], [32, 48, 17, 33], [-10, 10, 20, 85],
    [-62, -28, -32, 28], [-90, -70, -45, 5], [-55, -20, -70, -50], [-400, 400, 43, 64],
    [62, 108, -16, 20], [54, 102, -98, -56], [62, 90, 18, 42], [-80, 80, 82, 104],
  ];
  const trees = [];
  let tries = 0;
  while (trees.length < 170 && tries < 5000) {
    tries++;
    const x = (r() - 0.5) * 380, z = (r() - 0.5) * 380;
    let ok = !keepOut.some(([a, c, d, e]) => x > a - 4 && x < c + 4 && z > d - 4 && z < e + 4);
    for (const t of trees) if (ok && Math.hypot(t.x - x, t.z - z) < 5) ok = false;
    if (!ok) continue;
    const k = r();
    const kind = k < 0.4 ? 'pine' : k < 0.82 ? 'leafy' : k < 0.94 ? 'bush' : 'rock';
    const h = kind === 'pine' ? 8 + r() * 9 : kind === 'leafy' ? 6 + r() * 6 : kind === 'bush' ? 1.2 + r() * 1.3 : 0.8 + r() * 1.5;
    trees.push({ x, z, h, kind, rot: r() * 6, hue: r(), light: r() });
  }
  // Willows along the river bank
  for (let x = -150; x < 150; x += 14 + r() * 10) {
    if (Math.abs(x) < 16) continue;
    trees.push({ x, z: 41 - r() * 3, h: 7 + r() * 4, kind: 'leafy', rot: r() * 6, hue: r() * 0.8, light: r() });
    if (r() < 0.6) trees.push({ x: x + 6, z: 66 + r() * 3, h: 6 + r() * 4, kind: 'leafy', rot: r() * 6, hue: r() * 0.8, light: r() });
  }
  b.trees(trees);

  const targets = new TargetField(b, FREESTYLE_TARGETS, 'freestyle-targets');

  return {
    name: 'Freestyle Alanı',
    spawn: { pos: new THREE.Vector3(0, 0, -4), yaw: 0 },
    course: null,
    targets,
    orbit: { center: new THREE.Vector3(10, 5, -20), radius: 95, height: 40 },
  };
}
