import * as THREE from 'three';
import { textures, rng, mats, paint } from './common.js';
import { buildCourseGates, RaceCourse } from './gates.js';
import { gateMaterials, distToSegment } from './raceTrack.js';
import { tower, block, parkingGarage, crane, hangar, grandstand, streetLight, cars } from './buildings.js';

// Shared multiplayer map. Everyone gets their own take-off pad; the course
// starts with a sprint between two towers, under their sky bridge.
const GATES = [
  { x: 0, z: -24, type: 'ground' },
  { x: 0, z: -87, type: 'ring', y: 9 },
  { x: 5, z: -150, type: 'high', y: 4 },
  { x: 60, z: -135, type: 'ring', y: 7 },
  { x: 85, z: -80, type: 'dive', y: 9 },
  { x: 60, z: -35, type: 'ground' },
  { x: 32, z: -12, type: 'ground' },
];

// 16 pads in two rows behind the start gate, centre pads first
export const ARENA_PADS = (() => {
  const list = [];
  for (const z of [4, 10]) for (let i = 0; i < 8; i++) list.push({ x: -21 + i * 6, z });
  list.sort((a, b) => Math.abs(a.x) - Math.abs(b.x) || a.z - b.z || a.x - b.x);
  return list;
})();

function containers(b, x0, z0) {
  const colors = [0xa8382b, 0x2d5f8f, 0x2f6e43, 0xb9781d, 0x6a3d7d, 0x566573];
  const metal = mats.metal();
  const cm = colors.map((c) => {
    const m = metal.clone();
    m.color.setHex(c).multiplyScalar(1.6);
    return m;
  });
  const L = 6, H = 2.6, W = 2.44;
  const place = (x, y, z, m) => b.box(x, x + L, y, y + H, z, z + W, cm[m], { tile: 2.5 });
  place(x0, 0, z0, 0);
  place(x0, H, z0, 1);
  place(x0 + 8, 0, z0, 2);
  place(x0 + 8, H, z0, 3);
  place(x0 + 8, 2 * H, z0, 4);
  // Arch: a gap to fly under
  place(x0, 0, z0 + 8, 5);
  place(x0 + 9, 0, z0 + 8, 1);
  b.box(x0, x0 + 15, H, 2 * H, z0 + 8, z0 + 8 + W, cm[3], { tile: 2.5 });
}

export function buildArena(b) {
  const r = rng(23);

  // Paved pit area with a pad for every pilot
  b.decal(-32, 42, -30, 16, 0.015, mats.asphalt(), { tile: 8 });
  const padMat = new THREE.MeshStandardMaterial({ map: textures.startPad(), roughness: 0.9, polygonOffset: true, polygonOffsetFactor: -2 });
  for (const p of ARENA_PADS) b.decal(p.x - 1.5, p.x + 1.5, p.z - 1.5, p.z + 1.5, 0.02, padMat);
  for (const [x, z] of [[-27, -2], [27, -2], [-27, 14], [27, 14]]) streetLight(b, x, z, x < 0 ? 0 : Math.PI, 8);
  grandstand(b, { x: 0, z: 22, w: 46, rows: 8 });

  // Course
  const course = new RaceCourse(buildCourseGates(b, GATES, gateMaterials()), 'arena');
  const flagColors = [0xff4d4d, 0x2ec4ff, 0xffd23f, 0x7cff6b];
  GATES.forEach((g, i) => {
    if (g.type === 'ground') b.flag(g.x + 3.2, g.z + 1.5, flagColors[i % flagColors.length], 3.6);
  });

  // Twin towers with a sky bridge; the course runs through the gap below it
  tower(b, { x0: -15, x1: -4, z0: -100, z1: -75, h: 36, style: 'glass', crown: 'antenna', r });
  tower(b, { x0: 4, x1: 15, z0: -100, z1: -75, h: 28, style: 'office', crown: 'mech', r });
  b.box(-4, 4, 17, 18.6, -89, -86, mats.facade('glass'), { tile: 6, tileY: 3.2 });
  b.box(-4, 4, 16.8, 17, -89.2, -85.8, mats.concreteLight(), { tile: 2 });

  // Industrial corner: crane, containers, a chimney
  crane(b, { x: -40, z: -125, h: 44, jib: 30, rot: Math.PI * 0.2 });
  containers(b, 30, -100);
  b.cyl(115, -150, 0, 46, 2.4, mats.brick(), { rTop: 1.6, seg: 20, tile: 3 });
  b.cyl(115, -150, 46, 47, 1.85, mats.concreteDark(), { seg: 20 });
  block(b, { x0: 98, x1: 128, z0: -135, z1: -112, h: 11, style: 'brickDark', r });

  // West side: open parking garage to fly through and a hangar
  parkingGarage(b, { x0: -95, x1: -63, z0: -100, z1: -76, levels: 4, r });
  b.decal(-99, -59, -104, -72, 0.012, mats.asphalt(), { tile: 8 });
  hangar(b, { x: -55, z: -30, w: 22, d: 26, h: 10 });
  b.decal(-70, -40, -46, -14, 0.015, mats.asphalt(), { tile: 8 });
  cars(b, [{ x: -36, z: -8, rot: Math.PI / 2 }, { x: -36, z: -14, rot: Math.PI / 2 + 0.05 }, { x: 38, z: 4, rot: -Math.PI / 2 }], 4);

  // Tall marker poles to slalom around in the open field east of the pits
  const pole = paint(0xff5a1f, 0.6, 0.1);
  for (let i = 0; i < 6; i++) b.cyl(110 + (i % 2) * 8, -20 - i * 14, 0, 12, 0.35, pole, { seg: 10 });

  // Trees away from the course and buildings
  const keepOut = [
    [-34, 44, -32, 34], [-17, 17, -102, -73], [-50, -30, -135, -115], [28, 46, -102, -88],
    [96, 130, -155, -110], [-97, -57, -104, -72], [-68, -42, -45, -15], [104, 122, -95, -15],
  ];
  const trees = [];
  let tries = 0;
  while (trees.length < 180 && tries < 6000) {
    tries++;
    const x = 20 + (r() - 0.5) * 420, z = -70 + (r() - 0.5) * 420;
    let ok = !keepOut.some(([a, c, d, e]) => x > a - 4 && x < c + 4 && z > d - 4 && z < e + 4);
    for (let i = 0; ok && i < GATES.length; i++) {
      if (distToSegment(x, z, GATES[i], GATES[(i + 1) % GATES.length]) < 14) ok = false;
    }
    for (const t of trees) if (ok && Math.hypot(t.x - x, t.z - z) < 5) ok = false;
    if (!ok) continue;
    const k = r();
    const kind = k < 0.45 ? 'pine' : k < 0.85 ? 'leafy' : k < 0.95 ? 'bush' : 'rock';
    const h = kind === 'pine' ? 9 + r() * 9 : kind === 'leafy' ? 7 + r() * 6 : kind === 'bush' ? 1.2 + r() * 1.2 : 0.8 + r() * 1.4;
    trees.push({ x, z, h, kind, rot: r() * 6, hue: r(), light: r() });
  }
  b.trees(trees);

  const spawns = ARENA_PADS.map((p) => ({ pos: new THREE.Vector3(p.x, 0, p.z), yaw: 0 }));
  return {
    name: 'Sunucu Arenası',
    spawn: spawns[0],
    spawns,
    course,
    multiplayer: true,
    windsock: { x: -30, z: 6 },
    orbit: { center: new THREE.Vector3(15, 6, -70), radius: 125, height: 50 },
  };
}
