import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { textures, rng } from './textures.js';

// Sun: ~42° above the horizon, from the south-west (matches the old light)
export const SUN_DIR = new THREE.Vector3(-0.45, 0.75, 0.35).normalize();
export const FOG_COLOR = new THREE.Color(0x9fb4c8);
// The sky's reflection map, for materials that want stronger reflections
export const envState = { texture: null };

// Where the flat playing field ends and the rolling terrain begins
const FIELD_R = 520;

// ---------- Ground material: two-scale grass, macro colour variation, dirt patches ----------
let groundMat = null;
export function groundMaterial() {
  if (groundMat) return groundMat;
  const g = textures.grass();
  const map = g.map.clone();
  map.repeat.set(1 / 7, 1 / 7);
  map.needsUpdate = true;
  const nrm = g.normalMap.clone();
  nrm.repeat.set(1 / 7, 1 / 7);
  nrm.needsUpdate = true;
  groundMat = new THREE.MeshStandardMaterial({
    map,
    normalMap: nrm,
    normalScale: new THREE.Vector2(0.6, 0.6),
    roughness: 0.95,
    vertexColors: true,
    envMapIntensity: 0.6,
  });
  const uniforms = {
    tNoise: { value: textures.noise() },
    tDirt: { value: textures.dirt().map },
  };
  groundMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGW;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvGW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGW;\nuniform sampler2D tNoise;\nuniform sampler2D tDirt;')
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        vec2 wp = vGW.xz;
        vec3 g1 = texture2D(map, wp / 7.0).rgb;
        vec3 g2 = texture2D(map, wp * 0.031 + 0.5).rgb;
        vec3 col = mix(g1, g2, 0.45);
        float m1 = texture2D(tNoise, wp * 0.0045).r;
        float m2 = texture2D(tNoise, wp * 0.0012 + 0.37).r;
        col *= mix(vec3(0.80, 0.90, 0.74), vec3(1.12, 1.06, 0.90), smoothstep(0.3, 0.72, m1));
        col = mix(col, col * vec3(1.22, 1.06, 0.70), smoothstep(0.55, 0.82, m2) * 0.55);
        float dm = texture2D(tNoise, wp * 0.007 + 0.71).r;
        float d = smoothstep(0.70, 0.78, dm);
        col = mix(col, texture2D(tDirt, wp * 0.2).rgb * 0.95, d * 0.85);
        diffuseColor.rgb *= col;
        `,
      );
  };
  groundMat.customProgramCacheKey = () => 'ground-v1';
  return groundMat;
}

// Rolling hills from the edge of the field out to the horizon
function hillHeight(x, z, n) {
  const r = Math.hypot(x, z);
  const t = Math.min(Math.max((r - FIELD_R) / 900, 0), 1);
  const rise = t * t * (3 - 2 * t);
  const a = Math.atan2(z, x);
  let h = 0;
  h += Math.sin(a * 3 + 1.3) * 0.5 + Math.sin(a * 7 + r * 0.004) * 0.3 + Math.sin(a * 13 - r * 0.009) * 0.15;
  h += n(x * 0.004, z * 0.004) * 0.9 + n(x * 0.011, z * 0.011) * 0.35;
  return -0.6 + rise * (60 + (h + 1.2) * 150 * Math.min(1, (r - FIELD_R) / 1400 + 0.3));
}

function valueNoise2(seed) {
  const r = rng(seed);
  const P = 256;
  const g = new Float32Array(P * P);
  for (let i = 0; i < g.length; i++) g[i] = r() * 2 - 1;
  return (x, y) => {
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const tx = x - x0, ty = y - y0;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const i = (a, b) => g[(((b % P) + P) % P) * P + (((a % P) + P) % P)];
    const a = i(x0, y0), b = i(x0 + 1, y0), c = i(x0, y0 + 1), d = i(x0 + 1, y0 + 1);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
}

function buildTerrain() {
  const n = valueNoise2(91);
  const RINGS = 70, SEG = 160, R1 = 3200;
  const pos = [], col = [], uv = [], idx = [];
  const c = new THREE.Color();
  for (let i = 0; i <= RINGS; i++) {
    const t = i / RINGS;
    const r = FIELD_R - 30 + (R1 - FIELD_R) * t * t;
    for (let j = 0; j <= SEG; j++) {
      const a = (j / SEG) * Math.PI * 2;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const h = hillHeight(x, z, n);
      pos.push(x, h, z);
      uv.push(x / 7, z / 7);
      // Forest patches on the slopes, rock on the tops
      const forest = n(x * 0.008 + 3, z * 0.008) * 0.5 + 0.5;
      const k = Math.min(1, Math.max(0, h / 380));
      c.setRGB(1, 1, 1);
      if (h > 5) c.lerp(new THREE.Color(0.42, 0.55, 0.38), Math.min(1, forest * 1.4) * (1 - k));
      c.lerp(new THREE.Color(0.75, 0.72, 0.66), Math.max(0, (k - 0.55) * 2));
      col.push(c.r, c.g, c.b);
    }
  }
  for (let i = 0; i < RINGS; i++) {
    for (let j = 0; j < SEG; j++) {
      const a = i * (SEG + 1) + j, b = a + SEG + 1;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, groundMaterial());
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  // Distant forests: cheap instanced conifers on the hills
  const treeGeo = new THREE.ConeGeometry(1, 1, 6).translate(0, 0.5, 0);
  const treeMat = new THREE.MeshStandardMaterial({ color: 0x2f4426, roughness: 1, envMapIntensity: 0.4 });
  const r = rng(5);
  const N = 2600;
  const forest = new THREE.InstancedMesh(treeGeo, treeMat, N);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const tint = new THREE.Color();
  let k = 0;
  for (let tries = 0; tries < N * 8 && k < N; tries++) {
    const a = r() * Math.PI * 2, rad = FIELD_R + 40 + Math.pow(r(), 1.4) * 1300;
    const x = Math.cos(a) * rad, z = Math.sin(a) * rad;
    const f = n(x * 0.008 + 3, z * 0.008) * 0.5 + 0.5;
    if (r() > f * 1.3) continue;
    const h = hillHeight(x, z, n);
    if (h > 260) continue;
    const H = 9 + r() * 10;
    p.set(x, h - 1, z);
    s.set(H * 0.28, H, H * 0.28);
    m.compose(p, q, s);
    forest.setMatrixAt(k, m);
    tint.setHSL(0.27 + r() * 0.06, 0.35, 0.5 + r() * 0.35);
    forest.setColorAt(k, tint);
    k++;
  }
  forest.count = k;
  forest.frustumCulled = false;
  forest.castShadow = false;
  return [mesh, forest];
}

// ---------- Environment shared by every map ----------
export function createEnvironment(scene, renderer) {
  scene.fog = new THREE.FogExp2(FOG_COLOR, 0.00075);
  scene.background = FOG_COLOR.clone();

  const sky = new Sky();
  sky.scale.setScalar(3000);
  sky.frustumCulled = false;
  const u = sky.material.uniforms;
  u.turbidity.value = 4;
  u.rayleigh.value = 1.4;
  u.mieCoefficient.value = 0.004;
  u.mieDirectionalG.value = 0.82;
  u.sunPosition.value.copy(SUN_DIR);
  u.cloudCoverage.value = 0.42;
  u.cloudDensity.value = 0.5;
  u.cloudElevation.value = 0.55;
  u.cloudScale.value = 0.00018;
  u.cloudSpeed.value = 0.00003;
  scene.add(sky);

  // Image-based lighting from the same sky (no sun disc: the light does that)
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(100);
  Object.assign(envSky.material.uniforms, THREE.UniformsUtils.clone(sky.material.uniforms));
  envSky.material.uniforms.showSunDisc.value = 0;
  envScene.add(envSky);
  // A dark ground half so reflections aren't lit from below
  const envGround = new THREE.Mesh(
    new THREE.SphereGeometry(90, 32, 16, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x3c4a33, side: THREE.BackSide }),
  );
  envScene.add(envGround);
  const envRT = pmrem.fromScene(envScene, 0, 0.1, 1000);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.5;
  envState.texture = envRT.texture;
  pmrem.dispose();

  const hemi = new THREE.HemisphereLight(0xbfd6ff, 0x5a6a40, 0.12);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff2e0, 6.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -70; sc.right = 70; sc.top = 70; sc.bottom = -70;
  sc.near = 1; sc.far = 500;
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.04;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);

  // Field (flat, collides) + hills beyond it
  const fieldGeo = new THREE.CircleGeometry(FIELD_R + 10, 96).rotateX(-Math.PI / 2);
  const fc = new Float32Array(fieldGeo.attributes.position.count * 3).fill(1);
  fieldGeo.setAttribute('color', new THREE.BufferAttribute(fc, 3));
  const field = new THREE.Mesh(fieldGeo, groundMaterial());
  field.receiveShadow = true;
  scene.add(field);
  for (const o of buildTerrain()) scene.add(o);

  return {
    sun,
    sky,
    setShadowSize(n) {
      if (sun.shadow.mapSize.x === n) return;
      sun.shadow.mapSize.set(n, n);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    },
    update(cameraPos, focus, dt = 0) {
      sky.position.copy(cameraPos);
      u.time.value += dt;
      // Snap the shadow camera to its texel grid to stop shimmering
      const texel = (sc.right - sc.left) / sun.shadow.mapSize.x;
      const snap = (v) => Math.round(v / texel) * texel;
      const fx = snap(focus.x), fy = snap(focus.y), fz = snap(focus.z);
      sun.target.position.set(fx, fy, fz);
      sun.position.set(fx + SUN_DIR.x * 200, fy + SUN_DIR.y * 200, fz + SUN_DIR.z * 200);
      sun.target.updateMatrixWorld();
    },
  };
}
