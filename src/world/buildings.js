import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats, paint } from './materials.js';
import { textures } from './textures.js';

const Y = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
const Z = new THREE.Vector3(0, 0, 1);

// Facade texture tiles: bays x 3 m wide, floors x 3.2 m (houses 3 m) tall
function facadeTile(style) {
  const f = textures.facade(style);
  return f.house ? { tile: f.bays * 3, tileY: f.floors * 3 } : { tile: f.bays * 3, tileY: f.floors * 3.2 };
}

// Flat roof with a parapet and some rooftop clutter
function flatRoof(b, x0, x1, z0, z1, y, r, { clutter = true, parapet = 1 } = {}) {
  const roof = mats.roofFlat();
  const edge = mats.concreteLight();
  b.box(x0, x1, y, y + 0.2, z0, z1, roof, { tile: 6 });
  const t = 0.3, py = y + 0.2, ph = py + parapet;
  b.box(x0 - 0.1, x1 + 0.1, py, ph, z0 - 0.1, z0 + t, edge, { tile: 3 });
  b.box(x0 - 0.1, x1 + 0.1, py, ph, z1 - t, z1 + 0.1, edge, { tile: 3 });
  b.box(x0 - 0.1, x0 + t, py, ph, z0 + t, z1 - t, edge, { tile: 3 });
  b.box(x1 - t, x1 + 0.1, py, ph, z0 + t, z1 - t, edge, { tile: 3 });
  if (!clutter) return;
  const w = x1 - x0, d = z1 - z0;
  const n = Math.max(1, Math.floor((w * d) / 220));
  for (let i = 0; i < n; i++) {
    const sw = 2 + r() * 4, sd = 2 + r() * 3, sh = 1.2 + r() * 2.2;
    const cx = x0 + 2 + sw / 2 + r() * Math.max(0, w - sw - 4), cz = z0 + 2 + sd / 2 + r() * Math.max(0, d - sd - 4);
    b.box(cx - sw / 2, cx + sw / 2, py, py + sh, cz - sd / 2, cz + sd / 2, r() < 0.5 ? mats.metal() : mats.concreteLight(), { tile: 3 });
  }
  if (r() < 0.5 && w > 10 && d > 10) {
    // Water tank on legs
    const cx = x0 + 3 + r() * (w - 6), cz = z0 + 3 + r() * (d - 6);
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) b.cyl(cx + sx * 1.1, cz + sz * 1.1, py, py + 2.5, 0.1, mats.darkSteel(), { seg: 6, colR: 0.15 });
    b.cyl(cx, cz, py + 2.5, py + 5, 1.6, mats.wood(), { seg: 14, tile: 2 });
    b.cyl(cx, cz, py + 5, py + 5.6, 0.2, mats.darkSteel(), { rTop: 1.7, seg: 14 });
  }
}

// Office / apartment block. Returns the roof height.
export function block(b, { x0, x1, z0, z1, h, style = 'office', shops = false, roof = true, r = Math.random, y0 = 0 }) {
  const ft = facadeTile(style);
  b.box(x0, x1, y0, y0 + h, z0, z1, mats.facade(style), ft);
  if (shops) {
    b.box(x0 - 0.06, x1 + 0.06, y0, y0 + 4.2, z0 - 0.06, z1 + 0.06, mats.shopfront(), { tile: 16, tileY: 4.2, collide: false });
    // Canopy band
    b.box(x0 - 0.9, x1 + 0.9, y0 + 4.2, y0 + 4.6, z0 - 0.9, z1 + 0.9, mats.concreteLight(), { tile: 3 });
  }
  if (roof) flatRoof(b, x0, x1, z0, z1, y0 + h, r);
  return y0 + h + 0.2;
}

// Glass tower with optional setback tiers and a crown
export function tower(b, { x0, x1, z0, z1, h, style = 'glass', tiers = 1, crown = 'mech', shops = false, r = Math.random }) {
  let y = 0;
  let rect = [x0, x1, z0, z1];
  let top = rect;
  const ft = facadeTile(style);
  for (let t = 0; t < tiers; t++) {
    const th = t === tiers - 1 ? h - y : Math.round((h * (0.55 + 0.15 * t)) / 3.2) * 3.2 - y;
    const [a, c, d, e] = rect;
    b.box(a, c, y, y + th, d, e, mats.facade(style), ft);
    if (t === 0 && shops) {
      b.box(a - 0.06, c + 0.06, 0, 4.2, d - 0.06, e + 0.06, mats.shopfront(), { tile: 16, tileY: 4.2, collide: false });
      b.box(a - 1, c + 1, 4.2, 4.6, d - 1, e + 1, mats.concreteLight(), { tile: 3 });
    }
    y += th;
    top = rect;
    if (t < tiers - 1) {
      // Ledge, then a narrower tier
      b.box(a - 0.25, c + 0.25, y, y + 0.5, d - 0.25, e + 0.25, mats.concreteLight(), { tile: 3 });
      y += 0.5;
      const inset = Math.min(c - a, e - d) * 0.14;
      rect = [a + inset, c - inset, d + inset, e - inset];
    }
  }
  const [a, c, d, e] = top;
  flatRoof(b, a, c, d, e, y, r, { clutter: crown === 'mech' });
  y += 0.2;
  const cx = (a + c) / 2, cz = (d + e) / 2;
  if (crown === 'antenna') {
    b.box(cx - 2, cx + 2, y, y + 3, cz - 2, cz + 2, mats.concreteLight(), { tile: 2 });
    b.cyl(cx, cz, y + 3, y + 26, 0.35, mats.steel(), { rTop: 0.12, seg: 8, colR: 0.4 });
    b.add(redLight(cx, y + 26.3, cz));
  } else if (crown === 'helipad') {
    b.cyl(cx, cz, y, y + 0.5, Math.min(c - a, e - d) * 0.42, mats.concreteDark(), { seg: 24 });
    const hp = new THREE.Mesh(new THREE.RingGeometry(3.2, 3.8, 32).rotateX(-Math.PI / 2), mats.whitePaint());
    hp.position.set(cx, y + 0.52, cz);
    b.add(hp, false);
    b.box(cx - 1.6, cx - 1.1, y + 0.5, y + 0.53, cz - 2, cz + 2, mats.whitePaint(), { collide: false, cast: false });
    b.box(cx + 1.1, cx + 1.6, y + 0.5, y + 0.53, cz - 2, cz + 2, mats.whitePaint(), { collide: false, cast: false });
    b.box(cx - 1.1, cx + 1.1, y + 0.5, y + 0.53, cz - 0.25, cz + 0.25, mats.whitePaint(), { collide: false, cast: false });
  } else if (crown === 'spire') {
    const s = Math.min(c - a, e - d) * 0.3;
    const g = new THREE.ConeGeometry(s, 18, 4).rotateY(Math.PI / 4);
    const m = new THREE.Mesh(g, mats.facade(style));
    m.position.set(cx, y + 9, cz);
    b.add(m);
    b.coll.addCylinder(cx, cz, y, y + 9, s * 0.6);
    b.cyl(cx, cz, y + 18, y + 30, 0.15, mats.steel(), { rTop: 0.05, seg: 6, colR: 0.2 });
  }
  return y;
}

function redLight(x, y, z) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), new THREE.MeshStandardMaterial({ color: 0xff2a1a, emissive: 0xff2010, emissiveIntensity: 2 }));
  m.position.set(x, y, z);
  return m;
}

// Apartment with balconies on the street side (`face`: '+z' | '-z' | '+x' | '-x')
export function apartment(b, { x0, x1, z0, z1, h, style = 'brick', face = '+z', r = Math.random, shops = false }) {
  block(b, { x0, x1, z0, z1, h, style, shops, r });
  const floor = 3.2;
  const slab = mats.concreteLight();
  const rail = mats.darkSteel();
  const along = face.endsWith('x') ? [z0, z1] : [x0, x1];
  const bays = Math.floor((along[1] - along[0]) / 3);
  for (let f = shops ? 2 : 1; f * floor < h - 1; f++) {
    const y = f * floor;
    for (let i = 0; i < bays; i++) {
      if ((i + f) % 2 === 1 && r() < 0.6) continue;
      const a = along[0] + i * 3 + 0.3, c = a + 2.4;
      const depth = 1.2;
      if (face === '+z') {
        b.box(a, c, y - 0.15, y, z1, z1 + depth, slab, { tile: 2 });
        b.box(a, c, y, y + 1, z1 + depth - 0.06, z1 + depth, rail, { tile: 2 });
      } else if (face === '-z') {
        b.box(a, c, y - 0.15, y, z0 - depth, z0, slab, { tile: 2 });
        b.box(a, c, y, y + 1, z0 - depth, z0 - depth + 0.06, rail, { tile: 2 });
      } else if (face === '+x') {
        b.box(x1, x1 + depth, y - 0.15, y, a, c, slab, { tile: 2 });
        b.box(x1 + depth - 0.06, x1 + depth, y, y + 1, a, c, rail, { tile: 2 });
      } else {
        b.box(x0 - depth, x0, y - 0.15, y, a, c, slab, { tile: 2 });
        b.box(x0 - depth, x0 - depth + 0.06, y, y + 1, a, c, rail, { tile: 2 });
      }
    }
  }
}

// Gabled roof prism over [x0,x1]x[z0,z1] at height y; ridge along the longer side
function gableRoof(b, x0, x1, z0, z1, y, rise, over = 0.5) {
  const alongX = x1 - x0 >= z1 - z0;
  const L = (alongX ? x1 - x0 : z1 - z0) + over * 2;
  const W = (alongX ? z1 - z0 : x1 - x0) + over * 2;
  const hw = W / 2, hl = L / 2;
  // Local frame: ridge along local X, slopes toward ±Z
  const slope = Math.hypot(hw, rise);
  const pos = [
    // +Z slope
    -hl, 0, hw, hl, 0, hw, hl, rise, 0, -hl, 0, hw, hl, rise, 0, -hl, rise, 0,
    // -Z slope
    hl, 0, -hw, -hl, 0, -hw, -hl, rise, 0, hl, 0, -hw, -hl, rise, 0, hl, rise, 0,
  ];
  const t = 4;
  const uv = [0, 0, L / t, 0, L / t, slope / t, 0, 0, L / t, slope / t, 0, slope / t];
  const roofGeo = new THREE.BufferGeometry();
  roofGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  roofGeo.setAttribute('uv', new THREE.Float32BufferAttribute([...uv, ...uv], 2));
  roofGeo.computeVertexNormals();
  // Gable ends
  const gw = hw - over, gl = hl - over;
  const gPos = [-gl, 0, -gw, -gl, 0, gw, -gl, rise * (gw / hw), 0, gl, 0, gw, gl, 0, -gw, gl, rise * (gw / hw), 0];
  const gableGeo = new THREE.BufferGeometry();
  gableGeo.setAttribute('position', new THREE.Float32BufferAttribute(gPos, 3));
  gableGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 0.5, 0, 0, 1, 0, 0.5, 0.5], 2));
  gableGeo.computeVertexNormals();
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const q = new THREE.Quaternion().setFromAxisAngle(Y, alongX ? 0 : Math.PI / 2);
  for (const [geo, mat] of [[roofGeo, mats.roofTiles()], [gableGeo, mats.concreteLight()]]) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(cx, y, cz);
    m.quaternion.copy(q);
    b.add(m);
  }
  // Collision: one slab under each slope
  const ang = Math.atan2(rise, hw);
  for (const s of [1, -1]) {
    const qq = q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(X, s * ang));
    const c = new THREE.Vector3(0, rise / 2 - 0.15, (s * hw) / 2).applyQuaternion(q).add(new THREE.Vector3(cx, y, cz));
    b.coll.addBox(c, new THREE.Vector3(hl, 0.2, slope / 2), qq);
  }
}

// Detached house: two storeys, tiled gable roof, chimney
export function house(b, { x, z, w = 9, d = 8, floors = 2, style = 'house', r = Math.random }) {
  const x0 = x - w / 2, x1 = x + w / 2, z0 = z - d / 2, z1 = z + d / 2;
  const h = floors * 3;
  b.box(x0, x1, 0, h, z0, z1, mats.facade(style), facadeTile(style));
  // Plinth
  b.box(x0 - 0.05, x1 + 0.05, 0, 0.5, z0 - 0.05, z1 + 0.05, mats.concreteDark(), { tile: 2, collide: false });
  const rise = Math.min(w, d) * (0.35 + r() * 0.15);
  gableRoof(b, x0, x1, z0, z1, h, rise);
  // Chimney
  const cx = x0 + 1.5 + r() * (w - 3), cz = z0 + 1.5 + r() * (d - 3);
  b.box(cx - 0.4, cx + 0.4, h, h + rise + 1, cz - 0.4, cz + 0.4, mats.brick(), { tile: 2 });
  return h + rise;
}

// Open parking garage: thin slabs on a column grid, parapets, a ramp.
// Levels are 3.2 m apart, so a quad can fly through each floor.
export function parkingGarage(b, { x0, x1, z0, z1, levels = 4, r = Math.random }) {
  const H = 3.2, T = 0.3;
  const con = mats.concrete();
  const light = mats.concreteLight();
  for (let l = 1; l <= levels; l++) {
    const y = l * H;
    // Ramp hole on the lower levels
    if (l < levels) {
      b.box(x0, x1 - 7, y - T, y, z0, z1, con, { tile: 4 });
      b.box(x1 - 7, x1, y - T, y, z0 + 14, z1, con, { tile: 4 });
    } else {
      b.box(x0, x1, y - T, y, z0, z1, con, { tile: 4 });
    }
    // Parapets with yellow stripe
    for (const [a, c, d, e] of [[x0, x1, z0, z0 + 0.25], [x0, x1, z1 - 0.25, z1], [x0, x0 + 0.25, z0, z1], [x1 - 0.25, x1, z0, z1]]) {
      b.box(a, c, y, y + 1.0, d, e, light, { tile: 3 });
    }
    b.box(x0 - 0.01, x1 + 0.01, y + 0.85, y + 0.95, z0 - 0.01, z0 + 0.26, mats.yellowSteel(), { collide: false, cast: false });
  }
  // Ground-level parapet only on two sides (entrances on the others)
  for (let x = x0; x <= x1 + 0.01; x += 8) {
    for (let z = z0; z <= z1 + 0.01; z += 8) {
      const cx = Math.min(Math.max(x, x0 + 0.3), x1 - 0.3), cz = Math.min(Math.max(z, z0 + 0.3), z1 - 0.3);
      b.box(cx - 0.3, cx + 0.3, 0, levels * H, cz - 0.3, cz + 0.3, con, { tile: 2 });
    }
  }
  // Ramps between levels (inside the hole)
  const len = 14, ang = Math.atan2(H, len);
  for (let l = 0; l < levels - 1; l++) {
    const q = new THREE.Quaternion().setFromAxisAngle(X, ang);
    b.obb(new THREE.Vector3(x1 - 3.5, l * H + H / 2 - 0.1, z0 + 7), new THREE.Vector3(6.5, 0.3, Math.hypot(len, H)), q, con, { tile: 4 });
  }
  // Stair core with a sign
  b.box(x0 - 4, x0, 0, levels * H + 2.5, z0, z0 + 5, mats.brick(), { tile: 4 });
  b.box(x0 - 4.05, x0 - 3.95, levels * H - 1, levels * H + 1.5, z0 + 0.8, z0 + 4.2, parkingSign(), { collide: false, tile: 3.4, tileY: 2.5 });
  void r;
}

let signMat = null;
function parkingSign() {
  if (signMat) return signMat;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 192;
  const g = c.getContext('2d');
  g.fillStyle = '#1f5fbf';
  g.fillRect(0, 0, 256, 192);
  g.strokeStyle = '#fff';
  g.lineWidth = 8;
  g.strokeRect(10, 10, 236, 172);
  g.fillStyle = '#fff';
  g.font = 'bold 150px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('P', 128, 104);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  signMat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.4, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 0.25 });
  return signMat;
}

// Tower crane: square lattice mast, jib and counter-jib — a quad can fly
// between the lattice members.
export function crane(b, { x, z, h = 50, jib = 38, rot = 0 }) {
  const steel = mats.yellowSteel();
  const m = 1.0; // half mast width
  const t = 0.12;
  // Mast chords
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) b.box(x + sx * m - t, x + sx * m + t, 0, h, z + sz * m - t, z + sz * m + t, steel, { tile: 2 });
  // Bracing every 2.5 m: horizontal rings + one diagonal per face
  for (let y = 2.5; y < h; y += 2.5) {
    b.box(x - m, x + m, y - t / 2, y + t / 2, z - m - t / 2, z - m + t / 2, steel, { tile: 2 });
    b.box(x - m, x + m, y - t / 2, y + t / 2, z + m - t / 2, z + m + t / 2, steel, { tile: 2 });
    b.box(x - m - t / 2, x - m + t / 2, y - t / 2, y + t / 2, z - m, z + m, steel, { tile: 2 });
    b.box(x + m - t / 2, x + m + t / 2, y - t / 2, y + t / 2, z - m, z + m, steel, { tile: 2 });
    const diag = Math.hypot(2 * m, 2.5), a = Math.atan2(2.5, 2 * m);
    for (const s of [1, -1]) {
      const qx = new THREE.Quaternion().setFromAxisAngle(Z, s * a);
      b.obb(new THREE.Vector3(x, y - 1.25, z + s * m), new THREE.Vector3(diag, t, t), qx, steel, { tile: 2 });
      const qz = new THREE.Quaternion().setFromAxisAngle(X, -s * a);
      b.obb(new THREE.Vector3(x + s * m, y - 1.25, z), new THREE.Vector3(t, t, diag), qz, steel, { tile: 2 });
    }
  }
  // Slewing unit + cab
  const q = new THREE.Quaternion().setFromAxisAngle(Y, rot);
  const at = (lx, ly, lz) => new THREE.Vector3(lx, ly, lz).applyQuaternion(q).add(new THREE.Vector3(x, 0, z));
  b.obb(at(0, h + 0.6, 0), new THREE.Vector3(2.6, 1.2, 2.6), q, steel);
  b.obb(at(1.8, h - 0.4, 1.4), new THREE.Vector3(1.6, 2, 1.6), q, mats.whitePaint());
  // Jib (local +X): a triangular lattice as three chords + struts
  const jy = h + 1.2;
  for (const [lz, ly] of [[-0.7, 0], [0.7, 0], [0, 1.4]]) b.obb(at(jib / 2, jy + ly, lz), new THREE.Vector3(jib, t * 1.2, t * 1.2), q, steel, { tile: 2 });
  for (let s = 2; s < jib; s += 2.5) b.obb(at(s, jy + 0.7, 0), new THREE.Vector3(t, 1.4, 1.4), q, steel, { tile: 2 });
  // Counter-jib with concrete weights
  b.obb(at(-7, jy + 0.2, 0), new THREE.Vector3(14, 0.4, 2), q, steel);
  b.obb(at(-12, jy - 0.8, 0), new THREE.Vector3(3, 2, 2), q, mats.concreteDark());
  // Peak + tie bars
  b.obb(at(0, h + 5, 0), new THREE.Vector3(0.5, 8, 0.5), q, steel);
  const tie = (lx) => {
    const dx = lx, dy = jy + 1.4 - (h + 9);
    const len = Math.hypot(dx, dy);
    const qq = q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(Z, Math.atan2(dy, dx)));
    b.obb(at(dx / 2, h + 9 + dy / 2, 0), new THREE.Vector3(len, 0.08, 0.08), qq, mats.darkSteel(), { collide: false });
  };
  tie(jib * 0.7);
  tie(-13);
  // Hook block hanging from a trolley
  const hx = jib * 0.55;
  b.obb(at(hx, jy - 0.3, 0), new THREE.Vector3(1.2, 0.5, 1.2), q, mats.darkSteel());
  b.obb(at(hx, jy - 12, 0), new THREE.Vector3(0.05, 23, 0.05), q, mats.darkSteel(), { collide: false });
  b.obb(at(hx, jy - 24, 0), new THREE.Vector3(0.8, 1.2, 0.5), q, mats.yellowSteel());
}

// Arched hangar (open on the -z end)
export function hangar(b, { x, z, w = 24, d = 30, h = 10 }) {
  const R = w / 2;
  const g = new THREE.CylinderGeometry(R, R, d, 24, 1, true, -Math.PI / 2, Math.PI);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * Math.PI * R) / 4, (uv.getY(i) * d) / 4);
  // Half cylinder lying along z, arching up over the floor
  g.rotateX(-Math.PI / 2);
  g.scale(1, h / R, 1);
  const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ ...textures.metal(), roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide }));
  m.position.set(x, 0, z);
  b.add(m);
  // Back wall
  const shape = new THREE.Shape();
  shape.absellipse(0, 0, R, h, 0, Math.PI, false);
  const wg = new THREE.ShapeGeometry(shape, 24);
  const wuv = wg.attributes.uv;
  for (let i = 0; i < wuv.count; i++) wuv.setXY(i, wuv.getX(i) / 4, wuv.getY(i) / 4);
  // Visible from inside the hangar too
  const wallMat = mats.metal().clone();
  wallMat.side = THREE.DoubleSide;
  const wall = new THREE.Mesh(wg, wallMat);
  wall.position.set(x, 0, z + d / 2);
  b.add(wall);
  // Big sliding door and a band of skylights on the back wall
  b.box(x - R * 0.55, x + R * 0.55, 0, h * 0.62, z + d / 2 + 0.02, z + d / 2 + 0.25, paint(0x3b4652, 0.6, 0.3), { tile: 3, collide: false });
  b.box(x - R * 0.6, x + R * 0.6, h * 0.62, h * 0.68, z + d / 2 + 0.02, z + d / 2 + 0.3, mats.darkSteel(), { tile: 3, collide: false });
  // Colliders: arch approximated by slabs
  for (let i = 0; i < 8; i++) {
    const a0 = (i / 8) * Math.PI, a1 = ((i + 1) / 8) * Math.PI;
    const p0 = new THREE.Vector3(Math.cos(a0) * R, Math.sin(a0) * h, 0), p1 = new THREE.Vector3(Math.cos(a1) * R, Math.sin(a1) * h, 0);
    const c = p0.clone().add(p1).multiplyScalar(0.5).add(new THREE.Vector3(x, 0, z));
    const len = p0.distanceTo(p1);
    const q = new THREE.Quaternion().setFromAxisAngle(Z, Math.atan2(p1.y - p0.y, p1.x - p0.x));
    b.coll.addBox(c, new THREE.Vector3(len / 2, 0.15, d / 2), q);
  }
  b.coll.addBox(new THREE.Vector3(x, h / 2, z + d / 2), new THREE.Vector3(R * 0.8, h / 2, 0.1));
  // Floor slab inside
  b.decal(x - R, x + R, z - d / 2, z + d / 2, 0.02, mats.pavers(), { tile: 4 });
}

// Covered grandstand facing -z (spectators look toward the track)
export function grandstand(b, { x, z, w = 40, rows = 8 }) {
  const con = mats.concrete();
  const seatColors = [paint(0x1f5fbf, 0.6, 0), paint(0xd23b2a, 0.6, 0)];
  for (let i = 0; i < rows; i++) {
    const y = i * 0.45;
    const zz = z + i * 0.8;
    b.box(x - w / 2, x + w / 2, 0, y + 0.45, zz, zz + 0.8, con, { tile: 3 });
    b.box(x - w / 2 + 0.3, x + w / 2 - 0.3, y + 0.45, y + 0.8, zz + 0.35, zz + 0.7, seatColors[i % 2], { tile: 2, collide: false });
  }
  const back = z + rows * 0.8;
  const top = rows * 0.45 + 4;
  for (let i = 0; i <= 4; i++) {
    const cx = x - w / 2 + (i * w) / 4;
    b.box(cx - 0.2, cx + 0.2, 0, top, back - 0.4, back, mats.steel(), { tile: 2 });
  }
  // Cantilevered roof
  const q = new THREE.Quaternion().setFromAxisAngle(X, -0.12);
  b.obb(new THREE.Vector3(x, top + 0.2, back - rows * 0.45), new THREE.Vector3(w + 1, 0.25, rows * 0.8 + 2), q, mats.metal());
  b.box(x - w / 2, x + w / 2, 0, top, back, back + 0.3, mats.brick(), { tile: 4 });
}

export function streetLight(b, x, z, dir = 0, h = 8) {
  b.cyl(x, z, 0, h, 0.09, mats.darkSteel(), { rTop: 0.06, seg: 8, colR: 0.14 });
  const dx = Math.cos(dir), dz = Math.sin(dir);
  const q = new THREE.Quaternion().setFromAxisAngle(Y, -dir);
  b.obb(new THREE.Vector3(x + dx * 0.8, h - 0.05, z + dz * 0.8), new THREE.Vector3(1.6, 0.08, 0.08), q, mats.darkSteel(), { collide: false });
  b.obb(new THREE.Vector3(x + dx * 1.6, h - 0.15, z + dz * 1.6), new THREE.Vector3(0.7, 0.18, 0.3), q, mats.lamp(), { collide: false });
}

// ---------- Cars (instanced) ----------
let carGeo = null;
function carGeometries() {
  if (carGeo) return carGeo;
  // Body: lower box with a slightly tapered hood, length along X
  const body = new THREE.BoxGeometry(4.3, 0.75, 1.8, 4, 1, 1).translate(0, 0.65, 0);
  const p = body.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    if (y > 0.9 && Math.abs(x) > 1.8) p.setY(i, y - 0.12);
  }
  body.computeVertexNormals();
  const cabin = new THREE.BoxGeometry(2.3, 0.62, 1.6).translate(-0.2, 1.33, 0);
  const cp = cabin.attributes.position;
  for (let i = 0; i < cp.count; i++) {
    const x = cp.getX(i), y = cp.getY(i), zz = cp.getZ(i);
    if (y > 1.4) cp.setXYZ(i, x * 0.72 - 0.1, y, zz * 0.88);
  }
  cabin.computeVertexNormals();
  const wheels = [];
  for (const [wx, wz] of [[1.35, 0.82], [-1.35, 0.82], [1.35, -0.82], [-1.35, -0.82]]) {
    wheels.push(new THREE.CylinderGeometry(0.34, 0.34, 0.26, 14).rotateX(Math.PI / 2).translate(wx, 0.34, wz));
  }
  carGeo = { body, cabin, wheels: mergeGeometries(wheels) };
  return carGeo;
}

const CAR_COLORS = [0xd8d8d8, 0x1d1d1f, 0x8c1c13, 0x2b4c7e, 0x9aa0a6, 0xf2f2f0, 0x3d5a3a, 0xc9a227, 0x5a5f66];

// list: [{ x, z, rot }]
export function cars(b, list, seed = 1) {
  if (!list.length) return;
  const g = carGeometries();
  const bodyMat = mats.carPaint();
  const body = new THREE.InstancedMesh(g.body, bodyMat, list.length);
  const cabin = new THREE.InstancedMesh(g.cabin, mats.glassDark(), list.length);
  const wheels = new THREE.InstancedMesh(g.wheels, paint(0x161616, 0.85, 0), list.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3();
  const c = new THREE.Color();
  list.forEach((car, i) => {
    q.setFromAxisAngle(Y, car.rot);
    p.set(car.x, 0, car.z);
    m.compose(p, q, s);
    body.setMatrixAt(i, m);
    cabin.setMatrixAt(i, m);
    wheels.setMatrixAt(i, m);
    body.setColorAt(i, c.setHex(CAR_COLORS[(i * 7 + seed) % CAR_COLORS.length]));
    const half = new THREE.Vector3(2.15, 0.8, 0.9);
    b.coll.addBox(new THREE.Vector3(car.x, 0.8, car.z), half, q.clone());
  });
  for (const im of [body, cabin, wheels]) {
    im.castShadow = true;
    im.receiveShadow = true;
    im.computeBoundingSphere();
    b.group.add(im);
  }
}

// ---------- Roads ----------
// Straight road strip with markings, plus raised curbs and sidewalks.
// axis 'x': runs along X at z = c; axis 'z': along Z at x = c.
export function road(b, axis, c, from, to, { width = 12, sidewalk = 3, y = 0.02 } = {}) {
  const hw = width / 2;
  if (axis === 'z') b.decal(c - hw, c + hw, from, to, y, mats.road(), { tile: width, tileV: 12 });
  else b.decal(from, to, c - hw, c + hw, y, mats.road(), { tile: width, tileV: 12, rotUV: true });
  if (!sidewalk) return;
  for (const s of [-1, 1]) {
    const a = c + s * hw, e = c + s * (hw + sidewalk);
    const lo = Math.min(a, e), hi = Math.max(a, e);
    if (axis === 'z') {
      b.box(lo, hi, 0, 0.15, from, to, mats.pavers(), { tile: 2.5, collide: false, cast: false });
    } else {
      b.box(from, to, 0, 0.15, lo, hi, mats.pavers(), { tile: 2.5, collide: false, cast: false });
    }
  }
}
