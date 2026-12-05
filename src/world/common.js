import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { addVegetation } from './nature.js';
import { mats } from './materials.js';

export { rng, textures } from './textures.js';
export { mats, paint } from './materials.js';

// Scales box UVs so a texture tiles once per `tile` meters (horizontally) and
// `tileY` meters (vertically) on the side faces, `tile` on top / bottom.
export function boxUV(geo, w, h, d, tile, tileY = tile) {
  const uv = geo.attributes.uv;
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let f = 0; f < 6; f++) {
    const ty = f === 2 || f === 3 ? tile : tileY;
    for (let i = 0; i < 4; i++) {
      const idx = f * 4 + i;
      uv.setXY(idx, (uv.getX(idx) * dims[f][0]) / tile, (uv.getY(idx) * dims[f][1]) / ty);
    }
  }
  uv.needsUpdate = true;
}

const MERGE_CELL = 70;

// Soft dark band on the ground around a building's footprint (fake ambient occlusion)
let aoMat = null;
function aoMaterial() {
  if (!aoMat) aoMat = new THREE.MeshBasicMaterial({ color: 0x000000, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
  return aoMat;
}

function aoSkirt(x0, x1, z0, z1, y, w, a) {
  const pos = [], col = [];
  const quad = (p, q) => {
    // p: inner edge (2 points), q: outer edge (2 points)
    pos.push(...p[0], ...q[0], ...q[1], ...p[0], ...q[1], ...p[1]);
    col.push(0, 0, 0, a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, a, 0, 0, 0, 0, 0, 0, 0, a);
  };
  const I = [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]];
  const O = [[x0 - w, y, z0 - w], [x1 + w, y, z0 - w], [x1 + w, y, z1 + w], [x0 - w, y, z1 + w]];
  for (let k = 0; k < 4; k++) {
    const n = (k + 1) % 4;
    quad([I[n], I[k]], [O[n], O[k]]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  return g;
}

// ---------- Builder: adds meshes + matching colliders ----------
export class Builder {
  constructor(group, collision) {
    this.group = group;
    this.coll = collision;
    // Ground rectangles covered by something (no grass there)
    this.noGrass = [];
  }

  cover(x0, x1, z0, z1) {
    this.noGrass.push([Math.min(x0, x1), Math.max(x0, x1), Math.min(z0, z1), Math.max(z0, z1)]);
  }

  // dynamic: keep as its own mesh (material swaps, animation)
  add(mesh, cast = true, dynamic = false) {
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    if (dynamic) mesh.userData.dynamic = true;
    this.group.add(mesh);
    return mesh;
  }

  mesh(geo, mat, { cast = true, dynamic = false } = {}) {
    return this.add(new THREE.Mesh(geo, mat), cast, dynamic);
  }

  // Axis-aligned box from min/max corners.
  box(x0, x1, y0, y1, z0, z1, mat, { collide = true, tile = 4, tileY = tile, cast = true, dynamic = false } = {}) {
    const w = x1 - x0, h = y1 - y0, d = z1 - z0;
    if (w <= 0.001 || h <= 0.001 || d <= 0.001) return null;
    const geo = new THREE.BoxGeometry(w, h, d);
    boxUV(geo, w, h, d, tile, tileY);
    const m = this.add(new THREE.Mesh(geo, mat), cast, dynamic);
    m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    if (collide) this.coll.addBox(m.position, new THREE.Vector3(w / 2, h / 2, d / 2));
    if (y0 < 0.4) this.cover(x0, x1, z0, z1);
    if (y0 < 0.4 && h > 2.5 && w > 1.5 && d > 1.5 && cast && collide) {
      const ao = new THREE.Mesh(aoSkirt(x0, x1, z0, z1, 0.165, Math.min(2.2, 0.25 * h + 0.5), 0.5), aoMaterial());
      ao.renderOrder = 1;
      this.group.add(ao);
    }
    return m;
  }

  // Oriented box from centre, full size and rotation.
  obb(center, size, quat, mat, { collide = true, tile = 4, tileY = tile, cast = true, dynamic = false } = {}) {
    const geo = new THREE.BoxGeometry(size.x, size.y, size.z);
    boxUV(geo, size.x, size.y, size.z, tile, tileY);
    const m = this.add(new THREE.Mesh(geo, mat), cast, dynamic);
    m.position.copy(center);
    m.quaternion.copy(quat);
    if (collide) this.coll.addBox(center, size.clone().multiplyScalar(0.5), quat);
    return m;
  }

  // Vertical cylinder.
  cyl(x, z, y0, y1, r, mat, { collide = true, rTop = r, seg = 16, colR = Math.max(r, rTop), cast = true, tile = 0 } = {}) {
    const geo = new THREE.CylinderGeometry(rTop, r, y1 - y0, seg);
    if (tile > 0) {
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) * 2 * Math.PI * r) / tile, (uv.getY(i) * (y1 - y0)) / tile);
    }
    const m = this.add(new THREE.Mesh(geo, mat), cast);
    m.position.set(x, (y0 + y1) / 2, z);
    if (collide) this.coll.addCylinder(x, z, y0, y1, colR);
    if (y0 < 0.4 && r > 0.5) this.cover(x - r, x + r, z - r, z + r);
    return m;
  }

  // Flat visual-only ground decal (asphalt, water, start pad).
  // tile: meters per texture repeat (0 = stretch once); rot: quarter turns of the UVs
  decal(x0, x1, z0, z1, y, mat, { tile = 0, tileV = tile, rotUV = false } = {}) {
    const w = x1 - x0, d = z1 - z0;
    const geo = new THREE.PlaneGeometry(w, d);
    geo.rotateX(-Math.PI / 2);
    if (tile > 0) {
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) {
        const u = uv.getX(i), v = uv.getY(i);
        if (rotUV) uv.setXY(i, (v * d) / tile, (u * w) / tileV);
        else uv.setXY(i, (u * w) / tile, (v * d) / tileV);
      }
    }
    const m = new THREE.Mesh(geo, mat);
    m.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
    m.receiveShadow = true;
    this.group.add(m);
    this.cover(x0, x1, z0, z1);
    return m;
  }

  // Trees, bushes and rocks (instanced, with colliders).
  trees(list) {
    if (list.length) addVegetation(this.group, this.coll, list);
  }

  flag(x, z, color, h = 4) {
    const pole = mats.steel();
    this.cyl(x, z, 0, h, 0.04, pole, { seg: 6, colR: 0.08 });
    const shape = new THREE.Shape();
    shape.moveTo(0, 0);
    shape.quadraticCurveTo(0.5, -0.2, 0.7, -1.6);
    shape.lineTo(0, -h * 0.75);
    shape.lineTo(0, 0);
    const geo = new THREE.ShapeGeometry(shape);
    const m = this.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, side: THREE.DoubleSide, roughness: 0.8 })));
    m.position.set(x + 0.04, h - 0.1, z);
    m.rotation.y = Math.atan2(x, z);
  }

  // Merges static meshes that share a material (per ~70 m cell) into single
  // draw calls. Call once when the map is complete.
  finish() {
    const buckets = new Map();
    for (const child of this.group.children) {
      if (!child.isMesh || child.isInstancedMesh || child.userData.dynamic || Array.isArray(child.material)) continue;
      const g = child.geometry;
      child.updateMatrix();
      const cx = Math.floor(child.position.x / MERGE_CELL), cz = Math.floor(child.position.z / MERGE_CELL);
      const attrs = Object.keys(g.attributes).sort().join(',');
      const key = `${child.material.uuid}|${child.castShadow}|${attrs}|${cx},${cz}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(child);
    }
    for (const list of buckets.values()) {
      if (list.length < 2) continue;
      const geos = list.map((m) => {
        const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
        g.applyMatrix4(m.matrix);
        return g;
      });
      const merged = mergeGeometries(geos);
      for (const g of geos) g.dispose();
      if (!merged) continue;
      const first = list[0];
      const mesh = new THREE.Mesh(merged, first.material);
      mesh.castShadow = first.castShadow;
      mesh.receiveShadow = first.receiveShadow;
      for (const m of list) {
        this.group.remove(m);
        m.geometry.dispose();
      }
      this.group.add(mesh);
    }
  }
}

export function disposeGroup(group) {
  group.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
  });
}
