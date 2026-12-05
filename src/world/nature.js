import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { textures, rng } from './textures.js';

// Procedural tree / bush / rock meshes. Every tree kind is a single merged
// geometry with baked vertex colours (ambient occlusion, colour variation),
// drawn with one InstancedMesh per kind.

function colorize(geo, fn) {
  const p = geo.attributes.position;
  const col = new Float32Array(p.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    fn(c, p.getX(i), p.getY(i), p.getZ(i), i);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function clean(geo) {
  // Same attribute set on every part so they can be merged
  for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) geo.deleteAttribute(k);
  return geo.index ? geo.toNonIndexed() : geo;
}

// Pushes foliage normals outward from the crown centre: soft, rounded lighting
function crownNormals(geo, cx, cy, cz, amount = 0.7) {
  const p = geo.attributes.position, n = geo.attributes.normal;
  const v = new THREE.Vector3(), w = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.set(p.getX(i) - cx, (p.getY(i) - cy) * 0.8, p.getZ(i) - cz).normalize();
    w.set(n.getX(i), n.getY(i), n.getZ(i)).lerp(v, amount).normalize();
    n.setXYZ(i, w.x, w.y, w.z);
  }
}

// Deterministic per-position hash: vertices shared by several faces move together
function hash3(x, y, z, k) {
  const v = Math.sin(Math.round(x * 1e3) * 12.9898 + Math.round(y * 1e3) * 78.233 + Math.round(z * 1e3) * 37.719 + k * 91.7) * 43758.5453;
  return v - Math.floor(v);
}

function jitter(geo, r, amt) {
  const p = geo.attributes.position;
  const seed = r() * 100;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    p.setXYZ(i, x + (hash3(x, y, z, seed) - 0.5) * amt, y + (hash3(x, y, z, seed + 1) - 0.5) * amt, z + (hash3(x, y, z, seed + 2) - 0.5) * amt);
  }
  geo.computeVertexNormals();
}

function trunk(h, r0, r1, seg = 7) {
  const g = new THREE.CylinderGeometry(r1, r0, h, seg, 3).translate(0, h / 2, 0);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 2, uv.getY(i) * h * 0.6);
  return colorize(g, (c, x, y) => c.setRGB(0.55 + y * 0.03, 0.47 + y * 0.03, 0.4 + y * 0.03));
}

// Unit-height conifer (spruce): jagged drooping layers, darker inside and low
function pineGeometry(seed) {
  const r = rng(seed);
  const parts = [trunk(0.35, 0.035, 0.022)];
  const layers = 7 + Math.floor(r() * 3);
  for (let i = 0; i < layers; i++) {
    const t = i / layers;
    const y0 = 0.12 + t * 0.72;
    const rad = (1 - t) * 0.3 + 0.03;
    const h = 0.22 - t * 0.06;
    const g = new THREE.ConeGeometry(rad, h, 11, 2, true);
    // Jagged, drooping skirt
    const p = g.attributes.position;
    const sd = r() * 100;
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
      const d = Math.hypot(x, z);
      if (d > rad * 0.7) {
        const f = 0.8 + hash3(x, y, z, sd) * 0.45;
        p.setXYZ(k, x * f, y - hash3(x, y, z, sd + 1) * 0.03, z * f);
      }
    }
    g.computeVertexNormals();
    g.rotateY(r() * 6);
    g.translate(0, y0 + h / 2, 0);
    crownNormals(g, 0, y0 + h * 0.2, 0, 0.45);
    colorize(g, (c, x, y, z) => {
      const d = Math.hypot(x, z) / Math.max(rad, 0.05);
      const ao = 0.45 + 0.55 * Math.min(1, d) * (0.6 + 0.4 * y);
      c.setRGB(0.19 * ao, 0.3 * ao, 0.16 * ao).offsetHSL((r() - 0.5) * 0.02, 0, (r() - 0.5) * 0.03);
    });
    parts.push(g);
  }
  // Tip
  const tip = new THREE.ConeGeometry(0.04, 0.12, 6).translate(0, 0.94, 0);
  parts.push(colorize(tip, (c) => c.setRGB(0.2, 0.33, 0.17)));
  return mergeGeometries(parts.map(clean));
}

// Unit-height broadleaf tree: forked trunk and a lumpy crown of blobs
function leafyGeometry(seed) {
  const r = rng(seed);
  const parts = [trunk(0.5, 0.05, 0.03)];
  // Branches
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + r();
    const b = new THREE.CylinderGeometry(0.012, 0.022, 0.28, 5).translate(0, 0.14, 0);
    b.rotateZ(0.6 + r() * 0.3);
    b.rotateY(a);
    b.translate(0, 0.38, 0);
    parts.push(colorize(b, (c) => c.setRGB(0.5, 0.42, 0.36)));
  }
  const cx = 0, cy = 0.66, cz = 0;
  const blobs = 9 + Math.floor(r() * 4);
  const crown = [];
  for (let i = 0; i < blobs; i++) {
    const a = r() * Math.PI * 2, e = (r() - 0.3) * 1.2;
    const d = i === 0 ? 0 : 0.14 + r() * 0.1;
    const s = i === 0 ? 0.24 : 0.12 + r() * 0.08;
    const g = new THREE.IcosahedronGeometry(s, 1);
    jitter(g, r, s * 0.4);
    g.translate(Math.cos(a) * Math.cos(e) * d, cy + Math.sin(e) * d * 0.8, Math.sin(a) * Math.cos(e) * d);
    crown.push(g);
  }
  for (const g of crown) {
    crownNormals(g, cx, cy, cz, 0.75);
    colorize(g, (c, x, y, z) => {
      const d = Math.hypot(x - cx, (y - cy) * 1.2, z - cz) / 0.32;
      const ao = 0.4 + 0.6 * Math.min(1, d) * (0.65 + 0.5 * (y - 0.4));
      c.setRGB(0.24 * ao, 0.36 * ao, 0.13 * ao).offsetHSL((r() - 0.5) * 0.03, 0, (r() - 0.5) * 0.04);
    });
    parts.push(g);
  }
  return mergeGeometries(parts.map(clean));
}

function bushGeometry(seed) {
  const r = rng(seed);
  const parts = [];
  for (let i = 0; i < 5; i++) {
    const s = 0.3 + r() * 0.25;
    const g = new THREE.IcosahedronGeometry(s, 1);
    jitter(g, r, s * 0.35);
    g.scale(1, 0.75, 1);
    g.translate((r() - 0.5) * 0.6, s * 0.55, (r() - 0.5) * 0.6);
    parts.push(g);
  }
  for (const g of parts) {
    crownNormals(g, 0, 0.2, 0, 0.6);
    colorize(g, (c, x, y) => {
      const ao = 0.45 + 0.55 * Math.min(1, y / 0.6);
      c.setRGB(0.22 * ao, 0.33 * ao, 0.12 * ao);
    });
  }
  return mergeGeometries(parts.map(clean));
}

function rockGeometry(seed) {
  const r = rng(seed);
  const g = new THREE.DodecahedronGeometry(1, 1);
  jitter(g, r, 0.45);
  g.scale(1, 0.6, 0.85);
  g.translate(0, 0.25, 0);
  return clean(colorize(g, (c, x, y) => {
    const v = 0.5 + r() * 0.12 + y * 0.12;
    c.setRGB(v, v * 0.98, v * 0.93);
  }));
}

// ---------- Materials ----------
let mats = null;
function materials() {
  if (mats) return mats;
  const b = textures.bark();
  const f = textures.foliage();
  mats = {
    tree: new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: f.map,
      normalMap: f.normalMap,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughness: 0.9,
      envMapIntensity: 0.55,
    }),
    rock: new THREE.MeshStandardMaterial({ vertexColors: true, map: textures.concrete().map, roughness: 0.95 }),
  };
  // Trunks share the crown material: the foliage texture reads as bark at this scale
  void b;
  return mats;
}

const KINDS = {
  pine: { make: pineGeometry, variants: 3 },
  leafy: { make: leafyGeometry, variants: 3 },
  bush: { make: bushGeometry, variants: 2 },
  rock: { make: rockGeometry, variants: 3 },
};
const geoCache = new Map();
function kindGeo(kind, v) {
  const key = kind + v;
  if (!geoCache.has(key)) {
    const g = KINDS[kind].make(1000 + v * 77 + kind.length * 13);
    // Spherical-ish UVs for the foliage detail texture
    const p = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      uv.setXY(i, (Math.atan2(z, x) / Math.PI) * 3, y * 4);
    }
    geoCache.set(key, g);
  }
  return geoCache.get(key);
}

// list: [{ x, z, h, kind?: 'pine' | 'leafy' | 'bush' | 'rock', rot, hue, light }]
// Adds instanced meshes to `group` and colliders to `coll`.
export function addVegetation(group, coll, list) {
  const m = materials();
  const buckets = new Map();
  list.forEach((t, i) => {
    const kind = t.kind || 'pine';
    const v = (t.variant ?? i) % KINDS[kind].variants;
    const key = kind + ':' + v;
    if (!buckets.has(key)) buckets.set(key, { kind, v, items: [] });
    buckets.get(key).items.push(t);
  });
  const mat4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const Y = new THREE.Vector3(0, 1, 0);
  const col = new THREE.Color();
  for (const { kind, v, items } of buckets.values()) {
    const im = new THREE.InstancedMesh(kindGeo(kind, v), kind === 'rock' ? m.rock : m.tree, items.length);
    items.forEach((t, i) => {
      const H = t.h;
      q.setFromAxisAngle(Y, t.rot ?? 0);
      const wScale = kind === 'pine' ? 1 : kind === 'leafy' ? 0.9 + (t.light ?? 0.5) * 0.3 : 1;
      p.set(t.x, kind === 'rock' ? -H * 0.15 : 0, t.z);
      s.set(H * wScale, H, H * wScale);
      if (kind === 'rock') s.set(H * (1 + (t.hue ?? 0)), H, H * (1 + (t.light ?? 0) * 0.6));
      mat4.compose(p, q, s);
      im.setMatrixAt(i, mat4);
      const hue = (t.hue ?? 0.5) - 0.5, light = (t.light ?? 0.5) - 0.5;
      col.setRGB(1, 1, 1).offsetHSL(hue * 0.04, 0, light * 0.25);
      if (kind === 'leafy' && (t.hue ?? 0) > 0.85) col.setRGB(1.35, 1.1, 0.7); // the odd yellowing tree
      im.setColorAt(i, col);
      // Colliders
      if (kind === 'pine') {
        coll.addCylinder(t.x, t.z, 0, H * 0.3, Math.max(0.12, H * 0.025));
        coll.addCylinder(t.x, t.z, H * 0.15, H * 0.45, H * 0.24);
        coll.addCylinder(t.x, t.z, H * 0.45, H * 0.8, H * 0.13);
      } else if (kind === 'leafy') {
        coll.addCylinder(t.x, t.z, 0, H * 0.45, Math.max(0.12, H * 0.04));
        coll.addSphere(new THREE.Vector3(t.x, H * 0.66, t.z), H * 0.3 * wScale);
      } else if (kind === 'bush') {
        coll.addSphere(new THREE.Vector3(t.x, H * 0.35, t.z), H * 0.55);
      } else {
        coll.addSphere(new THREE.Vector3(t.x, H * 0.15, t.z), H * 0.75);
      }
    });
    im.castShadow = kind !== 'rock' || items.length < 50;
    im.receiveShadow = true;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }
}

// ---------- Grass blades (visual only) ----------
// One fixed set of grass clumps that wraps around the camera (like a treadmill),
// fading out at the edge. A per-map mask texture hides it on roads, pads and
// under buildings.
const MASK_SIZE = 1024; // px, 1 px = 1 m
const MASK_HALF = 512;

function grassClump() {
  const r = rng(3);
  const pos = [], col = [];
  for (let i = 0; i < 16; i++) {
    const a = r() * Math.PI * 2, h = 0.07 + r() * 0.15, w = 0.014 + r() * 0.01;
    const x = (r() - 0.5) * 0.5, z = (r() - 0.5) * 0.5;
    const lean = (r() - 0.5) * 0.14;
    const dx = Math.cos(a) * w, dz = Math.sin(a) * w;
    pos.push(x - dx, 0, z - dz, x + dx, 0, z + dz, x + lean * Math.cos(a + 1.5), h, z + lean * Math.sin(a + 1.5));
    const g = 0.7 + r() * 0.4;
    const dry = r() < 0.15 ? 1.3 : 1;
    col.push(0.05 * g, 0.08 * g, 0.02 * g, 0.05 * g, 0.08 * g, 0.02 * g, 0.13 * g * dry, 0.19 * g, 0.045 * g);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

export function createGrass(scene, radius = 34, density = 3) {
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = maskCanvas.height = MASK_SIZE;
  const maskTex = new THREE.CanvasTexture(maskCanvas);
  maskTex.colorSpace = THREE.NoColorSpace;
  maskTex.minFilter = maskTex.magFilter = THREE.LinearFilter;
  maskTex.generateMipmaps = false;
  maskTex.flipY = false;

  const uniforms = {
    time: { value: 0 },
    camPos: { value: new THREE.Vector3() },
    gRadius: { value: radius },
    gMask: { value: maskTex },
  };
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float time;\nuniform vec3 camPos;\nuniform float gRadius;\nuniform sampler2D gMask;')
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        vec2 off = vec2(instanceMatrix[3][0], instanceMatrix[3][2]);
        float tile = gRadius * 2.0;
        vec2 base = camPos.xz - gRadius;
        vec2 wp = base + mod(off - base, tile);
        float dist = length(wp - camPos.xz);
        float fade = smoothstep(gRadius, gRadius * 0.55, dist);
        float mask = texture2D(gMask, (wp + ${MASK_HALF.toFixed(1)}) / ${MASK_SIZE.toFixed(1)}).r;
        float k = fade * mask;
        float sway = sin(time * 1.7 + wp.x * 0.21 + wp.y * 0.17) + 0.5 * sin(time * 3.3 + wp.x * 0.5 - wp.y * 0.3);
        transformed *= k;
        transformed.x += sway * 0.07 * position.y * position.y * k;
        transformed.z += sway * 0.035 * position.y * position.y * k;
        transformed += inverse(mat3(instanceMatrix)) * vec3(wp.x - off.x, 0.0, wp.y - off.y);`,
      );
    // Both faces of a blade use the same (upward) normal
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      THREE.ShaderChunk.normal_fragment_begin.replace('normal *= faceDirection;', ''),
    );
  };
  mat.customProgramCacheKey = () => 'grass-wrap-v3';

  const r = rng(17);
  const tile = radius * 2;
  const n = Math.floor(tile * tile * density);
  const im = new THREE.InstancedMesh(grassClump(), mat, n);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  const Yax = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < n; i++) {
    q.setFromAxisAngle(Yax, r() * 6.28);
    const k = 0.7 + r() * 0.9;
    sc.set(k, k * (0.8 + r() * 0.5), k);
    p.set(r() * tile, 0, r() * tile);
    m.compose(p, q, sc);
    im.setMatrixAt(i, m);
  }
  im.frustumCulled = false;
  im.receiveShadow = true;
  im.castShadow = false;
  scene.add(im);

  return {
    mesh: im,
    // rects: [[x0, x1, z0, z1], ...] where no grass grows
    setMask(rects) {
      const g = maskCanvas.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, MASK_SIZE, MASK_SIZE);
      g.fillStyle = '#000';
      for (const [x0, x1, z0, z1] of rects) {
        g.fillRect(x0 + MASK_HALF - 0.5, z0 + MASK_HALF - 0.5, x1 - x0 + 1, z1 - z0 + 1);
      }
      maskTex.needsUpdate = true;
    },
    update(dt, camPos, enabled) {
      uniforms.time.value += dt;
      uniforms.camPos.value.copy(camPos);
      im.visible = enabled && camPos.y < 30;
    },
  };
}
