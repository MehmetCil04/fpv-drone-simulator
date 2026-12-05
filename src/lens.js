import * as THREE from 'three';

const DEG = Math.PI / 180;
const _v = new THREE.Vector3();

// Real wide-angle FPV lens. The scene is rendered into a cube map around the
// camera, then every screen pixel is turned into a ray through a fisheye lens
// model and looked up in the cube. This allows fields of view of 180° and more.
//
// Lens model: r = f * tan(a * theta) / a
//   a = 1   -> rectilinear (normal camera)
//   a = 0.5 -> stereographic (typical FPV look)
//   a -> 0  -> equidistant (full fisheye)
// "fisheye" setting 0..1 maps to a = 1 - fisheye.
export class FisheyeLens {
  constructor(renderer) {
    this.renderer = renderer;
    this.aspect = 1;
    this.width = 1;
    this.hfov = 160;
    this.fisheye = 0.5;
    this.size = 0;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tCube: { value: null },
        camRot: { value: new THREE.Matrix3() },
        aspect: { value: 1 },
        f: { value: 1 },
        a: { value: 0.5 },
        vignette: { value: 0.45 },
        // Video link artefacts
        time: { value: 0 },
        snow: { value: 0 },
        tear: { value: 0 },
        desat: { value: 0 },
        blocky: { value: 0 },
        scan: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform samplerCube tCube;
        uniform mat3 camRot;
        uniform float aspect;
        uniform float f;
        uniform float a;
        uniform float vignette;
        uniform float time, snow, tear, desat, blocky, scan;
        varying vec2 vUv;
        float hash(vec2 q) { return fract(sin(dot(q, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          vec2 uv = vUv;
          // Digital link breaking up: macro-blocks
          if (blocky > 0.01) {
            vec2 cells = vec2(aspect, 1.0) * mix(400.0, 18.0, blocky);
            uv = (floor(uv * cells) + 0.5) / cells;
          }
          // Analog: line jitter, torn bands, and the picture rolling when very weak
          if (tear > 0.01) {
            float frame = floor(time * 30.0);
            uv.x += (hash(vec2(floor(uv.y * 240.0), frame)) - 0.5) * tear * 0.025;
            float band = step(0.93 - 0.25 * tear, hash(vec2(floor(uv.y * 18.0), floor(time * 12.0))));
            uv.x += band * (hash(vec2(frame, 3.0)) - 0.5) * tear * 0.25;
            uv.y = fract(uv.y + step(0.75, tear) * (tear - 0.75) * 2.0 * fract(time * 0.7));
          }
          // Isotropic screen coords: horizontal half-width = 1
          vec2 p = vec2(uv.x * 2.0 - 1.0, (uv.y * 2.0 - 1.0) / aspect);
          float r = length(p);
          float theta = a > 0.001 ? atan(r * a / f) / a : r / f;
          vec3 dir = vec3(0.0, 0.0, -1.0);
          if (r > 1e-6) dir = vec3(p / r * sin(theta), -cos(theta));
          vec3 col = textureCube(tCube, camRot * dir).rgb;
          float rc = length(vec2(1.0, 1.0 / aspect));
          col *= 1.0 - vignette * smoothstep(0.55, 1.02, r / rc);
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          // Colour fades, then snow takes over (in display space)
          vec3 c = gl_FragColor.rgb;
          c = mix(c, vec3(dot(c, vec3(0.299, 0.587, 0.114))), desat);
          float n = hash(gl_FragCoord.xy * 0.5 + fract(time * 61.0) * 117.0);
          c = mix(c, vec3(n), snow);
          c *= 1.0 - scan * 0.07 * step(0.5, fract(gl_FragCoord.y * 0.5));
          gl_FragColor.rgb = c;
        }`,
      depthTest: false,
      depthWrite: false,
    });

    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    quad.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(quad);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.update();
  }

  // Video link artefacts for this frame
  setVideo(fx, time) {
    const u = this.material.uniforms;
    u.time.value = time;
    u.snow.value = fx.snow;
    u.tear.value = fx.tear;
    u.desat.value = fx.desat;
    u.blocky.value = fx.blocky;
    u.scan.value = fx.scan;
  }

  setSize(w, h) {
    this.aspect = w / h;
    this.width = w * this.renderer.getPixelRatio();
    this.update();
  }

  // Cube face resolution cap (graphics quality)
  setMaxSize(n) {
    if (this.maxSize === n) return;
    this.maxSize = n;
    this.update();
  }

  setLens(hfov, fisheye) {
    this.hfov = hfov;
    this.fisheye = fisheye;
    this.update();
  }

  update() {
    const half = (this.hfov / 2) * DEG;
    // Rectilinear can't reach 180°: limit how "straight" a very wide lens can be
    let a = Math.max(0, 1 - this.fisheye);
    a = Math.min(a, (85 * DEG) / half);
    this.a = a;
    this.f = a > 0.001 ? a / Math.tan(a * half) : 1 / half;
    const u = this.material.uniforms;
    u.a.value = a;
    u.f.value = this.f;
    u.aspect.value = this.aspect;

    // Match cube face resolution to the screen's centre resolution
    const size = Math.min(this.maxSize || 1536, Math.max(256, Math.round((this.width * this.f) / 64) * 64));
    if (size !== this.size) {
      this.size = size;
      this.cubeRT?.dispose();
      this.cubeRT = new THREE.WebGLCubeRenderTarget(size, {
        type: THREE.HalfFloatType,
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
      });
      this.cubeCam = new THREE.CubeCamera(0.03, 4000, this.cubeRT);
      u.tCube.value = this.cubeRT.texture;
    }
  }

  render(scene, camera) {
    this.cubeCam.position.copy(camera.position);
    this.cubeCam.updateMatrixWorld();
    this.cubeCam.update(this.renderer, scene);
    this.material.uniforms.camRot.value.setFromMatrix4(camera.matrixWorld);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, this.camera);
  }

  // World point -> screen NDC through the lens (for HUD markers).
  project(point, camera) {
    _v.copy(point).applyMatrix4(camera.matrixWorldInverse);
    const len = _v.length() || 1;
    const theta = Math.acos(Math.max(-1, Math.min(1, -_v.z / len)));
    const phi = Math.atan2(_v.y, _v.x);
    let r;
    if (this.a > 0.001) {
      const t = this.a * theta;
      r = t < 1.55 ? (this.f * Math.tan(t)) / this.a : 1000;
    } else {
      r = this.f * theta;
    }
    return [r * Math.cos(phi), r * Math.sin(phi) * this.aspect];
  }
}
