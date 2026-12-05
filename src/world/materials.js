import * as THREE from 'three';
import { textures } from './textures.js';
import { envState } from './env.js';

// Explicit env map: these surfaces reflect the sky more than the scene default
function shiny(m, k) {
  m.envMap = envState.texture;
  m.envMapIntensity = k;
  return m;
}

// Shared PBR materials. Sharing one instance per look lets the builder merge
// all static meshes that use it into a single draw call.
const cache = new Map();
function get(key, make) {
  if (!cache.has(key)) cache.set(key, make());
  return cache.get(key);
}

const std = (o) => new THREE.MeshStandardMaterial(o);
const decalOpts = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 };

export const mats = {
  concrete: () => get('concrete', () => std({ ...textures.concrete(), roughness: 0.92 })),
  concreteDark: () => get('concreteDark', () => std({ ...textures.concrete(), color: 0x8c8780, roughness: 0.95 })),
  concreteLight: () => get('concreteLight', () => std({ ...textures.concrete(), color: 0xd8d4cc, roughness: 0.9 })),
  asphalt: () => get('asphalt', () => std({ ...textures.asphalt(), roughness: 0.96, ...decalOpts })),
  road: () => get('road', () => std({ map: textures.road(), normalMap: textures.asphalt().normalMap, roughness: 0.93, ...decalOpts })),
  pavers: () => get('pavers', () => std({ ...textures.pavers(), roughness: 0.9, ...decalOpts })),
  curb: () => get('curb', () => std({ ...textures.concrete(), color: 0xc9c6c0, roughness: 0.85 })),
  brick: () => get('brick', () => std({ ...textures.brick(), roughness: 0.92 })),
  roofTiles: () => get('roofTiles', () => std({ ...textures.roofTiles(), roughness: 0.8 })),
  roofFlat: () => get('roofFlat', () => std({ ...textures.asphalt(), color: 0x8d8d8d, roughness: 0.95 })),
  metal: () => get('metal', () => std({ ...textures.metal(), roughness: 0.45, metalness: 0.6 })),
  metalRed: () => get('metalRed', () => std({ ...textures.metalRed(), roughness: 0.5, metalness: 0.4 })),
  steel: () => get('steel', () => std({ color: 0x8e979e, roughness: 0.38, metalness: 0.85 })),
  darkSteel: () => get('darkSteel', () => std({ color: 0x3d4247, roughness: 0.5, metalness: 0.7 })),
  yellowSteel: () => get('yellowSteel', () => std({ color: 0xe0a91c, roughness: 0.5, metalness: 0.35 })),
  whitePaint: () => get('whitePaint', () => std({ color: 0xf0f0ec, roughness: 0.6 })),
  wood: () => get('wood', () => std({ color: 0xa57a4c, roughness: 0.8 })),
  water: () => get('water', () => shiny(new THREE.MeshPhysicalMaterial({
    color: 0x1c4a5e,
    roughness: 0.06,
    metalness: 0,
    normalMap: textures.dirt().normalMap,
    normalScale: new THREE.Vector2(0.15, 0.15),
    clearcoat: 1,
    clearcoatRoughness: 0.05,
    ...decalOpts,
  }), 1.1)),
  lineWhite: () => get('lineWhite', () => std({ color: 0xe6e6e2, roughness: 0.7, ...decalOpts, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })),
  glassDark: () => get('glassDark', () => shiny(std({ color: 0x1d2730, roughness: 0.05, metalness: 0.9 }), 1.6)),
  lamp: () => get('lamp', () => std({ color: 0xffffff, emissive: 0xfff1c0, emissiveIntensity: 0.8, roughness: 0.3 })),
  red: () => get('red', () => std({ color: 0xc0392b, roughness: 0.55 })),
  // Facades: G channel of `orm` = roughness, B = metalness
  facade: (style) => get('facade-' + style, () => {
    const f = textures.facade(style);
    return shiny(std({ map: f.map, roughnessMap: f.orm, metalnessMap: f.orm, roughness: 1, metalness: 1 }), 1.5);
  }),
  shopfront: () => get('shopfront', () => {
    const f = textures.shopfront();
    return shiny(std({ map: f.map, roughnessMap: f.orm, metalnessMap: f.orm, roughness: 1, metalness: 1 }), 1.2);
  }),
  carPaint: () => get('carPaint', () => shiny(std({ color: 0xffffff, roughness: 0.22, metalness: 0.5 }), 1.4)),
  steelShiny: () => get('steelShiny', () => shiny(std({ color: 0x9aa3ab, roughness: 0.3, metalness: 0.9 }), 1.3)),
};

// Paint colours for cars, containers etc.
export function paint(hex, rough = 0.35, metal = 0.4) {
  return get(`paint-${hex}-${rough}-${metal}`, () => std({ color: hex, roughness: rough, metalness: metal }));
}
