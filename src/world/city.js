import * as THREE from 'three';
import { rng, mats, textures } from './common.js';
import { buildCourseGates, RaceCourse } from './gates.js';
import { gateMaterials, distToSegment } from './raceTrack.js';
import { tower, block, apartment, house, parkingGarage, crane, cars, streetLight } from './buildings.js';
import { TargetField } from './targets.js';

// Street centre lines (both directions); blocks lie between them.
const S = [-104, -52, 0, 52, 104];
const ROAD = 12, WALK = 3;
const EDGE = 130;

const lot = (i, j) => ({ x0: S[i] + ROAD / 2 + WALK, x1: S[i + 1] - ROAD / 2 - WALK, z0: S[j] + ROAD / 2 + WALK, z1: S[j + 1] - ROAD / 2 - WALK });

// City race: plaza start, up the east avenue, across the north street, a climb
// under the sky bridge, a dive down the central canyon, the park, back home.
const GATES = [
  { x: 26, z: 14, type: 'ground' },
  { x: 52, z: -14, type: 'ground' },
  { x: 52, z: -48, type: 'high', y: 6 },
  { x: 52, z: -90, type: 'ground' },
  { x: 32, z: -104, type: 'ring', y: 10 },
  { x: 0, z: -77, type: 'ring', y: 29 },
  { x: 0, z: -40, type: 'dive', y: 14 },
  { x: 0, z: -12, type: 'ground' },
  { x: -30, z: 0, type: 'high', y: 3 },
  { x: -26, z: 26, type: 'ring', y: 5 },
  { x: -10, z: 52, type: 'ground' },
  { x: 40, z: 52, type: 'ring', y: 4 },
];

const TARGETS = [
  { x: 26, y: 6, z: 4, move: 'bob', amp: 1.5, speed: 0.8 },
  { x: 0, y: 29, z: -77 },
  { x: -26, y: 104, z: -72 },
  { x: 26, y: 85, z: -78 },
  { x: 52, y: 20, z: -78, move: 'slide', axis: 'z', amp: 12, speed: 0.35 },
  { x: 0, y: 12, z: -26, move: 'bob', amp: 3, speed: 0.6 },
  { x: 26, y: 75, z: -17 },
  { x: -12, y: 46, z: -27 },
  { x: 75, y: 4.65, z: -28 },
  { x: 75, y: 11.1, z: -20 },
  { x: 74.5, y: 9, z: 26.5 },
  { x: 63, y: 44, z: 12 },
  { x: -26, y: 2.5, z: 26 },
  { x: -26, y: 16, z: 26, move: 'orbit', amp: 10, speed: 0.3 },
  { x: -78, y: 8, z: -78 },
  { x: -88, y: 34, z: -70 },
  { x: -78, y: 6, z: 26 },
  { x: -52, y: 6, z: 78, move: 'slide', axis: 'z', amp: 10, speed: 0.4 },
  { x: 26, y: 15, z: 78, move: 'bob', amp: 3 },
  { x: 104, y: 25, z: 0, move: 'orbit', amp: 6, speed: 0.35 },
  { x: 78, y: 46, z: -78 },
  { x: 0, y: 8, z: -52 },
  { x: -52, y: 20, z: -52 },
  { x: 52, y: 3, z: 52 },
  { x: 0, y: 45, z: -122, move: 'bob', amp: 4, speed: 0.5 },
];

function streets(b) {
  const road = mats.road();
  const asphalt = mats.asphalt();
  const hw = ROAD / 2;
  for (const c of S) {
    // Segments between intersections, both directions
    const stops = [-EDGE, ...S, EDGE];
    for (let k = 0; k < stops.length - 1; k++) {
      const a = stops[k] + (S.includes(stops[k]) ? hw : 0);
      const e = stops[k + 1] - (S.includes(stops[k + 1]) ? hw : 0);
      if (e - a < 0.5) continue;
      b.decal(c - hw, c + hw, a, e, 0.02, road, { tile: ROAD, tileV: 12 });
      b.decal(a, e, c - hw, c + hw, 0.02, road, { tile: ROAD, tileV: 12, rotUV: true });
    }
    for (const c2 of S) {
      b.decal(c - hw, c + hw, c2 - hw, c2 + hw, 0.02, asphalt, { tile: 8 });
      // Zebra crossings on the four approaches
      for (let s = -1; s <= 1; s += 2) {
        for (let k = -4; k <= 4; k += 1.6) {
          b.decal(c + k - 0.35, c + k + 0.35, c2 + s * (hw + 0.6) - 1.5, c2 + s * (hw + 0.6) + 1.5, 0.025, mats.lineWhite());
          b.decal(c + s * (hw + 0.6) - 1.5, c + s * (hw + 0.6) + 1.5, c2 + k - 0.35, c2 + k + 0.35, 0.025, mats.lineWhite());
        }
      }
    }
  }
}

// Paved ring (sidewalk) around a block, optionally paving the whole block
function sidewalks(b, i, j, full) {
  const x0 = S[i] + ROAD / 2, x1 = S[i + 1] - ROAD / 2, z0 = S[j] + ROAD / 2, z1 = S[j + 1] - ROAD / 2;
  const p = mats.pavers();
  const o = { tile: 2.5, collide: true, cast: false };
  if (full) {
    b.box(x0, x1, 0, 0.15, z0, z1, p, o);
    return;
  }
  b.box(x0, x1, 0, 0.15, z0, z0 + WALK, p, o);
  b.box(x0, x1, 0, 0.15, z1 - WALK, z1, p, o);
  b.box(x0, x0 + WALK, 0, 0.15, z0 + WALK, z1 - WALK, p, o);
  b.box(x1 - WALK, x1, 0, 0.15, z0 + WALK, z1 - WALK, p, o);
}

function skeleton(b, { x0, x1, z0, z1, floors = 6 }, r) {
  const con = mats.concrete();
  const H = 3.6;
  for (let x = x0; x <= x1 + 0.01; x += 7) {
    for (let z = z0; z <= z1 + 0.01; z += 7) {
      const top = (floors - (x > x1 - 8 && z < z0 + 8 ? 2 : 0)) * H;
      b.box(x - 0.25, x + 0.25, 0, top, z - 0.25, z + 0.25, con, { tile: 2 });
    }
  }
  for (let f = 1; f <= floors; f++) {
    const y = f * H;
    // Upper floors only partly poured
    const xe = f > floors - 2 ? x0 + (x1 - x0) * 0.55 : x1;
    b.box(x0 - 0.3, xe + 0.3, y - 0.3, y, z0 - 0.3, z1 + 0.3, con, { tile: 4 });
    if (f < floors - 1 && r() < 0.6) {
      // Rebar-ish rails on the edge
      b.box(x0 - 0.3, xe + 0.3, y, y + 1.1, z1 + 0.25, z1 + 0.3, mats.yellowSteel(), { tile: 2 });
    }
  }
  // Pallets / material piles on the ground
  for (let k = 0; k < 6; k++) {
    const x = x0 + r() * (x1 - x0), z = z0 - 4 - r() * 2;
    b.box(x - 1, x + 1, 0, 0.6 + r() * 0.8, z - 0.6, z + 0.6, r() < 0.5 ? mats.wood() : mats.concreteLight(), { tile: 1 });
  }
}

function fountain(b, x, z) {
  b.cyl(x, z, 0, 0.6, 4, mats.concreteLight(), { rTop: 4, seg: 32 });
  const w = new THREE.Mesh(new THREE.CircleGeometry(3.7, 32).rotateX(-Math.PI / 2), mats.water());
  w.position.set(x, 0.62, z);
  b.add(w, false);
  b.cyl(x, z, 0.6, 2.4, 0.5, mats.concreteLight(), { rTop: 0.3, seg: 16 });
  b.cyl(x, z, 2.4, 2.6, 1.3, mats.concreteLight(), { rTop: 1.3, seg: 20 });
}

function park(b, l, r) {
  const cx = (l.x0 + l.x1) / 2, cz = (l.z0 + l.z1) / 2;
  // Pond
  const pond = new THREE.Mesh(new THREE.CircleGeometry(8, 40).rotateX(-Math.PI / 2), mats.water());
  pond.position.set(cx, 0.03, cz);
  b.add(pond, false);
  const bank = new THREE.Mesh(new THREE.RingGeometry(8, 9.2, 40).rotateX(-Math.PI / 2), mats.pavers());
  bank.position.set(cx, 0.035, cz);
  b.add(bank, false);
  b.cover(cx - 9, cx + 9, cz - 9, cz + 9);
  // Paths
  b.decal(l.x0, l.x1, cz - 1.2 + 12, cz + 1.2 + 12, 0.02, mats.pavers(), { tile: 2.5 });
  b.decal(cx - 1.2 - 12, cx + 1.2 - 12, l.z0, l.z1, 0.02, mats.pavers(), { tile: 2.5 });
  const trees = [];
  for (let k = 0; k < 40; k++) {
    const x = l.x0 + 1 + r() * (l.x1 - l.x0 - 2), z = l.z0 + 1 + r() * (l.z1 - l.z0 - 2);
    if (Math.hypot(x - cx, z - cz) < 11) continue;
    if (Math.abs(z - cz - 12) < 2.5 || Math.abs(x - cx + 12) < 2.5) continue;
    if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 4.5)) continue;
    // Keep the race line from the park ring to the south street open
    if (distToSegment(x, z, { x: -26, z: 26 }, { x: -10, z: 52 }) < 6) continue;
    const kind = r() < 0.7 ? 'leafy' : 'pine';
    trees.push({ x, z, h: kind === 'leafy' ? 7 + r() * 5 : 9 + r() * 5, kind, rot: r() * 6, hue: r(), light: r() });
  }
  for (let k = 0; k < 10; k++) {
    const a = r() * Math.PI * 2;
    trees.push({ x: cx + Math.cos(a) * 10, z: cz + Math.sin(a) * 10, h: 0.9 + r() * 0.8, kind: 'bush', rot: r() * 6 });
  }
  b.trees(trees);
}

function suburb(b, l, r, k) {
  const styles = ['house', 'houseWhite'];
  const pos = [[l.x0 + 9, l.z0 + 9], [l.x1 - 9, l.z0 + 9], [l.x0 + 9, l.z1 - 9], [l.x1 - 9, l.z1 - 9]];
  const trees = [];
  pos.forEach(([x, z], n) => {
    house(b, { x, z, w: 9 + r() * 3, d: 8 + r() * 2, style: styles[(n + k) % 2], r });
    trees.push({ x: x + (r() < 0.5 ? -7 : 7), z: z + (r() - 0.5) * 6, h: 6 + r() * 4, kind: 'leafy', rot: r() * 6, hue: r(), light: r() });
    trees.push({ x: x + (r() - 0.5) * 8, z: z + (z < (l.z0 + l.z1) / 2 ? -6.5 : 6.5), h: 1 + r() * 0.6, kind: 'bush', rot: r() * 6 });
  });
  b.trees(trees);
}

function streetFurniture(b, r) {
  const lights = [];
  const trees = [];
  const parked = [];
  const gateNear = (x, z, d) => GATES.some((g) => Math.hypot(g.x - x, g.z - z) < d);
  for (const c of S) {
    for (let t = -EDGE + 8; t < EDGE - 4; t += 26) {
      if (S.some((s) => Math.abs(s - t) < 10)) continue;
      // Lamps on alternating sides, trees between them
      lights.push([c + ROAD / 2 + 1.2, t, Math.PI]);
      lights.push([c - ROAD / 2 - 1.2, t + 13, 0]);
      lights.push([t, c + ROAD / 2 + 1.2, -Math.PI / 2]);
      lights.push([t + 13, c - ROAD / 2 - 1.2, Math.PI / 2]);
    }
    for (let t = -EDGE + 14; t < EDGE - 4; t += 13) {
      if (S.some((s) => Math.abs(s - t) < 11)) continue;
      // Parked cars in the kerb lanes
      if (r() < 0.45 && !gateNear(c + 4.4, t, 9)) parked.push({ x: c + 4.4, z: t, rot: Math.PI / 2 + (r() - 0.5) * 0.06 });
      if (r() < 0.45 && !gateNear(c - 4.4, t, 9)) parked.push({ x: c - 4.4, z: t, rot: -Math.PI / 2 + (r() - 0.5) * 0.06 });
      if (r() < 0.45 && !gateNear(t, c + 4.4, 9)) parked.push({ x: t, z: c + 4.4, rot: Math.PI + (r() - 0.5) * 0.06 });
      if (r() < 0.45 && !gateNear(t, c - 4.4, 9)) parked.push({ x: t, z: c - 4.4, rot: (r() - 0.5) * 0.06 });
    }
  }
  for (const [x, z, dir] of lights) {
    if (Math.abs(x) > EDGE || Math.abs(z) > EDGE) continue;
    streetLight(b, x, z, dir, 8);
  }
  // Street trees along the southern (residential) streets
  for (const c of [52, 104]) {
    for (let t = -EDGE + 4; t < EDGE; t += 11) {
      if (S.some((s) => Math.abs(s - t) < 10)) continue;
      for (const s of [-1, 1]) trees.push({ x: t, z: c + s * (ROAD / 2 + 1.6), h: 6 + r() * 3, kind: 'leafy', rot: r() * 6, hue: r() * 0.8, light: r() });
    }
  }
  b.trees(trees.filter((t) => !gateNear(t.x, t.z, 7)));
  cars(b, parked, 1);
}

function outskirts(b, r) {
  // Warehouses north of the grid
  for (const [x0, x1, z0, z1] of [[-70, -30, -170, -135], [20, 70, -175, -140], [-140, -110, -100, -40]]) {
    block(b, { x0, x1, z0, z1, h: 9 + r() * 3, style: 'officeDark', r });
  }
  const trees = [];
  let tries = 0;
  while (trees.length < 220 && tries < 6000) {
    tries++;
    const x = (r() - 0.5) * 560, z = (r() - 0.5) * 560;
    if (Math.abs(x) < EDGE + 6 && Math.abs(z) < EDGE + 6) continue;
    if (x > -75 && x < 75 && z > -180 && z < -130) continue;
    if (x > -145 && x < -105 && z > -105 && z < -35) continue;
    if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 6)) continue;
    const k = r();
    const kind = k < 0.55 ? 'pine' : k < 0.9 ? 'leafy' : 'bush';
    trees.push({ x, z, h: kind === 'pine' ? 9 + r() * 9 : kind === 'leafy' ? 7 + r() * 6 : 1.2 + r(), kind, rot: r() * 6, hue: r(), light: r() });
  }
  b.trees(trees);
}

export function buildCity(b, { mode = 'race' } = {}) {
  const r = rng(2024);
  streets(b);

  // Downtown: twin towers joined by a glass sky bridge over the central avenue
  const A = lot(1, 0), B = lot(2, 0), C = lot(2, 1), D = lot(1, 1);
  tower(b, { x0: A.x0 + 3, x1: A.x1 - 3, z0: A.z0 + 3, z1: A.z1 - 3, h: 96, style: 'glass', tiers: 3, crown: 'antenna', shops: true, r });
  tower(b, { x0: B.x0 + 3, x1: B.x1 - 3, z0: B.z0 + 3, z1: B.z1 - 3, h: 78, style: 'glassGreen', tiers: 2, crown: 'helipad', shops: true, r });
  b.box(-12, 12, 34, 38, -80, -74, mats.facade('glass'), { tile: 12, tileY: 12.8 });
  b.box(-12, 12, 33.6, 34, -80.3, -73.7, mats.concreteLight(), { tile: 3 });
  b.box(-12, 12, 38, 38.4, -80.3, -73.7, mats.concreteLight(), { tile: 3 });
  tower(b, { x0: C.x0 + 3, x1: C.x1 - 3, z0: C.z0 + 3, z1: C.z1 - 3, h: 64, style: 'officeDark', tiers: 2, crown: 'spire', shops: true, r });
  tower(b, { x0: D.x0 + 3, x1: D.x1 - 3, z0: D.z0 + 3, z1: D.z1 - 3, h: 72, style: 'glass', tiers: 2, crown: 'mech', shops: true, r });

  // West: apartments with an alley, an L-shaped office, a courtyard
  const W0 = lot(0, 0), W1 = lot(0, 1), W2 = lot(0, 2);
  apartment(b, { x0: W0.x0, x1: W0.x0 + 15, z0: W0.z0, z1: W0.z1, h: 25.6, style: 'brick', face: '-x', r });
  apartment(b, { x0: W0.x1 - 15, x1: W0.x1, z0: W0.z0, z1: W0.z1, h: 19.2, style: 'plaster', face: '+x', r });
  block(b, { x0: W1.x0, x1: W1.x1, z0: W1.z0, z1: W1.z0 + 13, h: 28.8, style: 'office', shops: true, r });
  block(b, { x0: W1.x0, x1: W1.x0 + 13, z0: W1.z0 + 13, z1: W1.z1, h: 16, style: 'officeDark', r });
  apartment(b, { x0: W2.x0, x1: W2.x1, z0: W2.z0, z1: W2.z0 + 13, h: 22.4, style: 'plasterBlue', face: '+z', shops: true, r });
  apartment(b, { x0: W2.x0, x1: W2.x1, z0: W2.z1 - 13, z1: W2.z1, h: 16, style: 'brickDark', face: '-z', r });
  b.trees([{ x: -85, z: 26, h: 8, kind: 'leafy', rot: 1 }, { x: -68, z: 26, h: 7, kind: 'leafy', rot: 2 }]);

  // East: offices, the parking garage, a construction site with a crane
  const E0 = lot(3, 0), E1 = lot(3, 1), E2 = lot(3, 2);
  block(b, { x0: E0.x0, x1: E0.x1, z0: E0.z0, z1: E0.z1, h: 35.2, style: 'ribbon', shops: true, r });
  parkingGarage(b, { x0: E1.x0 + 2, x1: E1.x1, z0: E1.z0 + 3, z1: E1.z1 - 3, levels: 5, r });
  skeleton(b, { x0: E2.x0 + 3, x1: E2.x0 + 24, z0: E2.z0 + 7, z1: E2.z1 - 3, floors: 6 }, r);
  crane(b, { x: E2.x1 - 4, z: E2.z0 + 3, h: 50, jib: 34, rot: Math.PI });

  // Centre: plaza (start) and the park
  const P = lot(2, 2);
  fountain(b, P.x0 + 5, P.z1 - 7);
  b.trees([
    { x: P.x0 + 1.5, z: P.z0 + 1.5, h: 8, kind: 'leafy', rot: 0.4 },
    { x: P.x1 - 1.5, z: P.z1 - 1.5, h: 8, kind: 'leafy', rot: 1.4 },
    { x: P.x0 + 1.5, z: P.z1 - 1.5, h: 7, kind: 'leafy', rot: 2.4 },
  ]);
  park(b, lot(1, 2), r);

  // South: suburbs
  for (let i = 0; i < 4; i++) suburb(b, lot(i, 3), r, i);

  // Sidewalks / paving
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const parkOrHouses = (i === 1 && j === 2) || j === 3;
      sidewalks(b, i, j, !parkOrHouses);
    }
  }
  streetFurniture(b, r);
  outskirts(b, r);

  // Start pad in the plaza
  b.decal(24.5, 27.5, 30.5, 33.5, 0.17, new THREE.MeshStandardMaterial({ map: textures.startPad(), roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2 }));

  const info = {
    spawn: { pos: new THREE.Vector3(26, 0.3, 32), yaw: 0 },
    windsock: { x: 12, z: 18 },
    linkLoss: 0.3,
    orbit: { center: new THREE.Vector3(0, 25, -30), radius: 150, height: 75 },
  };
  if (mode === 'race') {
    const course = new RaceCourse(buildCourseGates(b, GATES, gateMaterials()), 'city');
    return { ...info, name: 'Şehir Parkuru', course };
  }
  return { ...info, name: 'Hedef Avı', course: null, targets: new TargetField(b, TARGETS, 'hunt') };
}

export const buildCityRace = (b) => buildCity(b, { mode: 'race' });
export const buildCityTargets = (b) => buildCity(b, { mode: 'targets' });
