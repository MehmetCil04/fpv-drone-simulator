import * as THREE from 'three';

const MAX_PARTICLES = 700;
const MAX_DEBRIS = 80;
const GROUND = 0.04;

const VERT = /* glsl */ `
attribute vec3 iPos;
attribute vec4 iCol;
attribute vec3 iSR; // size, rotation, noise seed
varying vec2 vUv;
varying vec4 vCol;
varying float vSeed;
varying float vNear;
#include <fog_pars_vertex>
void main() {
  vUv = uv;
  vCol = iCol;
  vSeed = iSR.z;
  // Face the quad toward the camera position (not the view plane), so every
  // face of the fisheye lens' cube camera draws it the same way: no seams
  vec3 center = (modelMatrix * vec4(iPos, 1.0)).xyz;
  vec3 toCam = center - cameraPosition;
  float dist = length(toCam);
  vec3 f = toCam / max(dist, 1e-4);
  vec3 ref = abs(f.y) > 0.99 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  vec3 right = normalize(cross(f, ref));
  vec3 up = cross(right, f);
  float c = cos(iSR.y), s = sin(iSR.y);
  vec2 p = mat2(c, s, -s, c) * position.xy * iSR.x;
  vec4 mvPosition = viewMatrix * vec4(center + right * p.x + up * p.y, 1.0);
  // Fade particles the camera is inside of (or right next to), so a crash
  // doesn't black out the FPV view
  vNear = smoothstep(0.25 * iSR.x, 0.6 * iSR.x + 0.2, dist);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */ `
uniform float uPuff;
varying vec2 vUv;
varying vec4 vCol;
varying float vSeed;
varying float vNear;
#include <fog_pars_fragment>
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
  vec2 d = vUv - 0.5;
  float r = length(d) * 2.0;
  if (r > 1.0) discard;
  float a = 1.0 - r;
  // Billowy, uneven blob for smoke / fireballs
  vec2 q = vUv * 3.5 + vSeed;
  float n = vnoise(q) * 0.65 + vnoise(q * 2.3 + 7.1) * 0.35;
  a = mix(a * a, smoothstep(0.0, 0.75, a * (0.45 + 1.1 * n)), uPuff);
  a *= vNear;
  if (a < 0.002) discard;
  gl_FragColor = vec4(vCol.rgb, vCol.a * a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

// One draw call of camera-facing soft quads (works with the fisheye cube camera too)
class ParticleLayer {
  constructor(blending, puff, renderOrder) {
    const base = new THREE.PlaneGeometry(1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = base.index;
    g.setAttribute('position', base.attributes.position);
    g.setAttribute('uv', base.attributes.uv);
    const attr = (n) => new THREE.InstancedBufferAttribute(new Float32Array(MAX_PARTICLES * n), n).setUsage(THREE.DynamicDrawUsage);
    this.aPos = attr(3);
    this.aCol = attr(4);
    this.aSR = attr(3);
    g.setAttribute('iPos', this.aPos);
    g.setAttribute('iCol', this.aCol);
    g.setAttribute('iSR', this.aSR);
    g.instanceCount = 0;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uPuff: { value: puff } }]),
      transparent: true,
      depthWrite: false,
      blending,
      fog: true,
    });
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.visible = false;
    this.list = [];
  }

  add(p) {
    p.seed = Math.random() * 50;
    if (this.list.length >= MAX_PARTICLES) this.list.shift();
    this.list.push(p);
  }

  update(dt) {
    let n = 0;
    const pos = this.aPos.array, col = this.aCol.array, sr = this.aSR.array;
    for (const p of this.list) {
      p.age += dt;
      if (p.age >= p.life) continue;
      this.list[n] = p;
      if (p.age < 0) {
        n++;
        continue;
      }
      const drag = Math.exp(-p.drag * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.vy = p.vy * drag + p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.y < GROUND + p.s1 * 0.25) {
        p.y = GROUND + p.s1 * 0.25;
        if (p.vy < 0) p.vy *= -0.3;
      }
      p.rot += p.spin * dt;
      n++;
    }
    this.list.length = n;
    let k = 0;
    for (const p of this.list) {
      if (p.age < 0) continue;
      const t = p.age / p.life;
      const c = p.color(t);
      pos[k * 3] = p.x;
      pos[k * 3 + 1] = p.y;
      pos[k * 3 + 2] = p.z;
      col[k * 4] = c[0];
      col[k * 4 + 1] = c[1];
      col[k * 4 + 2] = c[2];
      col[k * 4 + 3] = c[3];
      sr[k * 3] = p.s0 + (p.s1 - p.s0) * (1 - (1 - t) * (1 - t));
      sr[k * 3 + 1] = p.rot;
      sr[k * 3 + 2] = p.seed;
      k++;
    }
    this.mesh.geometry.instanceCount = k;
    this.mesh.visible = k > 0;
    if (k > 0) {
      this.aPos.addUpdateRange(0, k * 3);
      this.aCol.addUpdateRange(0, k * 4);
      this.aSR.addUpdateRange(0, k * 3);
      this.aPos.needsUpdate = this.aCol.needsUpdate = this.aSR.needsUpdate = true;
    }
  }
}

const _c = [0, 0, 0, 0];
const lerp = (a, b, t) => a + (b - a) * t;
const ramp = (t, a, b) => Math.min(Math.max((t - a) / (b - a), 0), 1);

// Colour over life (HDR values: the scene is tone-mapped)
function fireColor(t) {
  const hot = ramp(t, 0, 0.3);
  _c[0] = lerp(3.2, 1.6, hot);
  _c[1] = lerp(1.6, 0.38, hot);
  _c[2] = lerp(0.55, 0.04, hot);
  _c[3] = (1 - ramp(t, 0.3, 1)) * 0.45;
  return _c;
}
function sparkColor(t) {
  _c[0] = 4;
  _c[1] = lerp(2.4, 0.6, t);
  _c[2] = lerp(0.6, 0.05, t);
  _c[3] = 1 - t * t;
  return _c;
}
function flashColor(t) {
  _c[0] = 3.5;
  _c[1] = 2.6;
  _c[2] = 1.4;
  _c[3] = (1 - t) * 0.8;
  return _c;
}
function smokeColor(t) {
  const g = lerp(0.05, 0.16, t);
  _c[0] = g;
  _c[1] = g * 0.97;
  _c[2] = g * 0.94;
  _c[3] = ramp(t, 0, 0.12) * (1 - ramp(t, 0.35, 1)) * 0.7;
  return _c;
}

const rand = (a, b) => a + Math.random() * (b - a);
const _dir = new THREE.Vector3();
function randomDir(out, upBias = 0) {
  out.set(rand(-1, 1), rand(-1, 1) + upBias, rand(-1, 1));
  if (out.lengthSq() < 1e-4) out.set(0, 1, 0);
  return out.normalize();
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();

// Crash explosions: flash, fireballs, sparks, smoke, flying debris and a light pulse.
export class Explosions {
  constructor(scene) {
    this.smoke = new ParticleLayer(THREE.NormalBlending, 1, 10);
    this.fire = new ParticleLayer(THREE.AdditiveBlending, 0.6, 11);
    scene.add(this.smoke.mesh, this.fire.mesh);

    const debrisGeo = new THREE.BoxGeometry(1, 1, 1);
    const debrisMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0.3 });
    this.debrisMesh = new THREE.InstancedMesh(debrisGeo, debrisMat, MAX_DEBRIS);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    this.debrisMesh.castShadow = true;
    this.debrisMesh.count = 0;
    const white = new THREE.Color(1, 1, 1);
    for (let i = 0; i < MAX_DEBRIS; i++) this.debrisMesh.setColorAt(i, white);
    scene.add(this.debrisMesh);
    this.debris = [];

    // A single light that always exists (adding lights later would recompile every material)
    this.light = new THREE.PointLight(0xffa050, 0, 40, 2);
    this.light.castShadow = false;
    scene.add(this.light);
    this.lightAge = 99;
    this.lightPeak = 0;
  }

  // pos/vel: world vectors; scale ~1 for a 5" quad
  explode(pos, vel, scale = 1, tint = 0x222222) {
    const s = scale;
    const vx = vel ? vel.x * 0.35 : 0, vy = vel ? vel.y * 0.35 : 0, vz = vel ? vel.z * 0.35 : 0;
    const base = (extra) => ({
      x: pos.x, y: pos.y, z: pos.z, vx, vy, vz,
      age: 0, rot: rand(0, Math.PI * 2), spin: rand(-1.5, 1.5),
      drag: 2, grav: 0, ...extra,
    });

    this.fire.add(base({ vx: 0, vy: 0, vz: 0, life: 0.16, s0: 2.5 * s, s1: 5 * s, color: flashColor, drag: 0 }));

    for (let i = 0; i < 28; i++) {
      randomDir(_dir, 0.3).multiplyScalar(rand(1.5, 6) * s);
      this.fire.add(base({
        x: pos.x + _dir.x * 0.05, y: pos.y + _dir.y * 0.05, z: pos.z + _dir.z * 0.05,
        vx: vx + _dir.x, vy: vy + _dir.y, vz: vz + _dir.z,
        age: -rand(0, 0.08), life: rand(0.55, 1.1), s0: rand(0.4, 0.8) * s, s1: rand(1.4, 2.6) * s,
        drag: 3.5, grav: 2.5, color: fireColor,
      }));
    }

    for (let i = 0; i < 45; i++) {
      randomDir(_dir, 0.5).multiplyScalar(rand(5, 17) * Math.sqrt(s));
      this.fire.add(base({
        vx: vx + _dir.x, vy: vy + _dir.y, vz: vz + _dir.z,
        life: rand(0.5, 1.5), s0: rand(0.07, 0.13) * s, s1: 0.03 * s,
        drag: 0.8, grav: -9.8, color: sparkColor, spin: 0,
      }));
    }

    for (let i = 0; i < 26; i++) {
      randomDir(_dir, 0.2).multiplyScalar(rand(0.5, 2.2) * s);
      this.smoke.add(base({
        x: pos.x + _dir.x * 0.2, y: pos.y + _dir.y * 0.2, z: pos.z + _dir.z * 0.2,
        vx: vx * 0.5 + _dir.x, vy: vy * 0.3 + _dir.y + rand(0.8, 2.2), vz: vz * 0.5 + _dir.z,
        age: -rand(0.05, 0.45), life: rand(2.6, 4.8), s0: rand(0.6, 1.1) * s, s1: rand(3, 5.5) * s,
        drag: 1.4, grav: 0.6, spin: rand(-0.4, 0.4), color: smokeColor,
      }));
    }

    const tintColor = new THREE.Color(tint);
    const dark = new THREE.Color(0x1a1a1a);
    for (let i = 0; i < 16; i++) {
      if (this.debris.length >= MAX_DEBRIS) this.debris.shift();
      randomDir(_dir, 0.7).multiplyScalar(rand(3, 10) * Math.sqrt(s));
      const size = rand(0.03, 0.09) * s;
      this.debris.push({
        p: new THREE.Vector3().copy(pos),
        v: new THREE.Vector3(vx + _dir.x, vy + _dir.y, vz + _dir.z),
        r: new THREE.Vector3(rand(0, 6), rand(0, 6), rand(0, 6)),
        w: new THREE.Vector3(rand(-15, 15), rand(-15, 15), rand(-15, 15)),
        size: new THREE.Vector3(size * rand(1, 2.5), size * rand(0.3, 0.6), size * rand(0.8, 1.5)),
        color: i % 3 === 0 ? tintColor : dark,
        age: 0,
        life: rand(4, 7),
      });
    }

    this.light.position.copy(pos);
    this.lightAge = 0;
    this.lightPeak = 160 * s;
  }

  update(dt) {
    this.smoke.update(dt);
    this.fire.update(dt);

    // Light: bright pop, then a flickering fade
    this.lightAge += dt;
    const la = this.lightAge;
    this.light.intensity = la < 0.9 ? this.lightPeak * Math.exp(-la * 5) * (0.8 + 0.2 * Math.random()) : 0;

    let n = 0;
    for (const d of this.debris) {
      d.age += dt;
      if (d.age >= d.life) continue;
      this.debris[n++] = d;
      d.v.y -= 9.8 * dt;
      d.v.multiplyScalar(Math.exp(-0.3 * dt));
      d.p.addScaledVector(d.v, dt);
      d.r.addScaledVector(d.w, dt);
      if (d.p.y < d.size.y) {
        d.p.y = d.size.y;
        if (d.v.y < 0) d.v.y *= -0.35;
        d.v.x *= 0.7;
        d.v.z *= 0.7;
        d.w.multiplyScalar(0.7);
      }
    }
    this.debris.length = n;
    for (let i = 0; i < n; i++) {
      const d = this.debris[i];
      const shrink = Math.min(1, (d.life - d.age) / 0.5);
      _q.setFromEuler(_e.set(d.r.x, d.r.y, d.r.z));
      _m.compose(_p.copy(d.p), _q, _s.copy(d.size).multiplyScalar(shrink));
      this.debrisMesh.setMatrixAt(i, _m);
      this.debrisMesh.setColorAt(i, d.color);
    }
    this.debrisMesh.count = n;
    if (n > 0) {
      this.debrisMesh.instanceMatrix.needsUpdate = true;
      this.debrisMesh.instanceColor.needsUpdate = true;
    }
  }

  clear() {
    this.smoke.list.length = 0;
    this.fire.list.length = 0;
    this.debris.length = 0;
    this.lightAge = 99;
    this.update(0);
  }
}
