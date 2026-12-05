import * as THREE from 'three';

// ---------- Random ----------
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

// ---------- Canvas helpers ----------
const texCache = new Map();

function makeCanvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function toTex(canvas, color = true) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  return t;
}

// Draws a colour canvas and (optionally) a height canvas with the same
// random sequence, then turns the height into a normal map.
function cached(key, build) {
  if (!texCache.has(key)) texCache.set(key, build(rng(hashSeed(key))));
  return texCache.get(key);
}

function speckle(g, s, r, n, colorFn, w = 2, h = 2) {
  for (let i = 0; i < n; i++) {
    g.fillStyle = colorFn(r);
    g.fillRect(r() * s, r() * s, w, h + r() * h);
  }
}

function blotches(g, s, r, n, color, alpha, minR = 10, maxR = s * 0.25) {
  for (let i = 0; i < n; i++) {
    const x = r() * s, y = r() * s, rad = minR + r() * (maxR - minR);
    for (const ox of [-s, 0, s]) for (const oy of [-s, 0, s]) {
      const cx = x + ox, cy = y + oy;
      if (cx + rad < 0 || cy + rad < 0 || cx - rad > s || cy - rad > s) continue;
      const grd = g.createRadialGradient(cx, cy, 0, cx, cy, rad);
      grd.addColorStop(0, color.replace('A', alpha));
      grd.addColorStop(1, color.replace('A', 0));
      g.fillStyle = grd;
      g.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
    }
  }
}

// Tileable value noise rendered into a canvas (0..255 grey), several octaves.
function noiseCanvas(size, r, cells = 8, octaves = 4, contrast = 1) {
  const c = makeCanvas(size);
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  const out = new Float32Array(size * size);
  let amp = 1, total = 0, n = cells;
  for (let o = 0; o < octaves; o++) {
    const grid = new Float32Array(n * n);
    for (let i = 0; i < grid.length; i++) grid[i] = r();
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * n, y0 = Math.floor(fy), ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * n, x0 = Math.floor(fx), tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const a = grid[(y0 % n) * n + (x0 % n)], b = grid[(y0 % n) * n + ((x0 + 1) % n)];
        const cc = grid[((y0 + 1) % n) * n + (x0 % n)], d = grid[((y0 + 1) % n) * n + ((x0 + 1) % n)];
        out[y * size + x] += amp * (a + (b - a) * sx + (cc - a + (a - b - cc + d) * sx) * sy);
      }
    }
    total += amp;
    amp *= 0.5;
    n *= 2;
  }
  for (let i = 0; i < out.length; i++) {
    const v = Math.max(0, Math.min(1, (out[i] / total - 0.5) * contrast + 0.5)) * 255;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}

// Height canvas (grey) -> tangent-space normal map
function normalFromHeight(src, strength = 2) {
  const w = src.width, h = src.height;
  const data = src.getContext('2d').getImageData(0, 0, w, h).data;
  const c = makeCanvas(w, h);
  const g = c.getContext('2d');
  const img = g.createImageData(w, h);
  const H = (x, y) => data[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * w + x) * 4;
      img.data[i] = ((-dx / len) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((dy / len) * 0.5 + 0.5) * 255;
      img.data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return toTex(c, false);
}

// ---------- Ground textures ----------
function grass(r) {
  const s = 1024;
  const c = makeCanvas(s);
  const hc = makeCanvas(s);
  const g = c.getContext('2d');
  const hg = hc.getContext('2d');
  g.fillStyle = '#4d6b2c';
  g.fillRect(0, 0, s, s);
  hg.fillStyle = '#606060';
  hg.fillRect(0, 0, s, s);
  blotches(g, s, r, 30, 'rgba(58,82,30,A)', 0.5, 40, 200);
  blotches(g, s, r, 22, 'rgba(118,128,58,A)', 0.35, 40, 180);
  blotches(g, s, r, 14, 'rgba(92,80,48,A)', 0.25, 20, 90);
  // Blades: short strokes leaning in random directions
  for (let i = 0; i < 52000; i++) {
    const x = r() * s, y = r() * s;
    const len = 3 + r() * 7;
    const a = -Math.PI / 2 + (r() - 0.5) * 1.4;
    const hue = 70 + r() * 35, sat = 30 + r() * 30, lit = 16 + r() * 30;
    g.strokeStyle = `hsla(${hue},${sat}%,${lit}%,0.8)`;
    g.lineWidth = 1 + r() * 1.2;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    g.stroke();
    const hv = (60 + lit * 4) | 0;
    hg.strokeStyle = `rgb(${hv},${hv},${hv})`;
    hg.lineWidth = 1.2;
    hg.beginPath();
    hg.moveTo(x, y);
    hg.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    hg.stroke();
  }
  // Clover / weeds
  for (let i = 0; i < 900; i++) {
    const x = r() * s, y = r() * s;
    g.fillStyle = `hsla(${85 + r() * 25},45%,${28 + r() * 15}%,0.9)`;
    g.beginPath();
    g.arc(x, y, 1.5 + r() * 2, 0, Math.PI * 2);
    g.fill();
  }
  return { map: toTex(c), normalMap: normalFromHeight(hc, 3) };
}

function dirt(r) {
  const s = 512;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  g.drawImage(noiseCanvas(s, r, 6, 5, 1.6), 0, 0);
  g.globalCompositeOperation = 'multiply';
  g.fillStyle = '#8a7356';
  g.fillRect(0, 0, s, s);
  g.globalCompositeOperation = 'source-over';
  speckle(g, s, r, 9000, (r) => `rgba(${70 + r() * 90 | 0},${60 + r() * 70 | 0},${45 + r() * 50 | 0},0.6)`, 1.5, 1.5);
  const hc = noiseCanvas(s, r, 16, 4, 2);
  return { map: toTex(c), normalMap: normalFromHeight(hc, 4) };
}

function asphalt(r) {
  const s = 512;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  const n = noiseCanvas(s, r, 4, 4, 0.9);
  g.fillStyle = '#3a3b3d';
  g.fillRect(0, 0, s, s);
  g.globalAlpha = 0.35;
  g.globalCompositeOperation = 'overlay';
  g.drawImage(n, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  speckle(g, s, r, 22000, (r) => {
    const v = 50 + r() * 110 | 0;
    return `rgba(${v},${v},${v + 4},0.45)`;
  }, 1, 1);
  blotches(g, s, r, 10, 'rgba(18,18,20,A)', 0.35, 20, 90);
  // A few cracks
  g.strokeStyle = 'rgba(15,15,15,0.55)';
  for (let k = 0; k < 6; k++) {
    let x = r() * s, y = r() * s;
    g.lineWidth = 0.8 + r();
    g.beginPath();
    g.moveTo(x, y);
    for (let i = 0; i < 12; i++) {
      x += (r() - 0.5) * 30;
      y += (r() - 0.5) * 30;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  const hc = makeCanvas(s);
  const hg = hc.getContext('2d');
  hg.fillStyle = '#808080';
  hg.fillRect(0, 0, s, s);
  speckle(hg, s, rng(9), 30000, (r) => {
    const v = 60 + r() * 140 | 0;
    return `rgb(${v},${v},${v})`;
  }, 1.5, 1.5);
  return { map: toTex(c), normalMap: normalFromHeight(hc, 1.5) };
}

// 12 m wide two-lane road; u across, v along (one tile = 12 m long)
function road(r) {
  const s = 512;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  g.drawImage(asphalt(r).map.image, 0, 0);
  // Tyre wear in each lane
  for (const u of [0.27, 0.73]) {
    const grd = g.createLinearGradient((u - 0.12) * s, 0, (u + 0.12) * s, 0);
    grd.addColorStop(0, 'rgba(20,20,22,0)');
    grd.addColorStop(0.5, 'rgba(20,20,22,0.25)');
    grd.addColorStop(1, 'rgba(20,20,22,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, s, s);
  }
  const paint = (x0, y0, w, h, col) => {
    g.fillStyle = col;
    g.fillRect(x0, y0, w, h);
    speckle(g, s, r, (w * h) / 40, () => 'rgba(60,60,60,0.35)', 1, 1);
  };
  const m = s / 12;
  paint(0.35 * m, 0, 0.15 * m, s, 'rgba(235,235,230,0.92)');
  paint(s - 0.5 * m, 0, 0.15 * m, s, 'rgba(235,235,230,0.92)');
  paint(s / 2 - 0.075 * m, 0, 0.15 * m, s * 0.5, 'rgba(240,200,60,0.92)');
  return toTex(c);
}

function pavers(r) {
  const s = 512;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  const hc = makeCanvas(s);
  const hg = hc.getContext('2d');
  g.fillStyle = '#5a5753';
  g.fillRect(0, 0, s, s);
  hg.fillStyle = '#202020';
  hg.fillRect(0, 0, s, s);
  const n = 8, t = s / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const v = 112 + r() * 26 | 0;
    g.fillStyle = `rgb(${v},${v - 4},${v - 10})`;
    g.fillRect(i * t + 1.5, j * t + 1.5, t - 3, t - 3);
    hg.fillStyle = '#b0b0b0';
    hg.fillRect(i * t + 2, j * t + 2, t - 4, t - 4);
  }
  speckle(g, s, r, 8000, () => `rgba(40,40,40,${0.1 + r() * 0.15})`, 1, 1);
  blotches(g, s, r, 12, 'rgba(60,55,50,A)', 0.2, 10, 60);
  return { map: toTex(c), normalMap: normalFromHeight(hc, 2) };
}

// ---------- Construction materials ----------
function concrete(r) {
  const s = 512;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  g.fillStyle = '#a19e97';
  g.fillRect(0, 0, s, s);
  g.globalAlpha = 0.45;
  g.globalCompositeOperation = 'overlay';
  g.drawImage(noiseCanvas(s, r, 4, 5, 1.2), 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  blotches(g, s, r, 16, 'rgba(70,68,60,A)', 0.22, 20, 120);
  // Rain streaks
  for (let i = 0; i < 60; i++) {
    const x = r() * s, w = 2 + r() * 10, h = 40 + r() * 200;
    const grd = g.createLinearGradient(0, 0, 0, h);
    grd.addColorStop(0, 'rgba(50,48,44,0.18)');
    grd.addColorStop(1, 'rgba(50,48,44,0)');
    g.fillStyle = grd;
    g.fillRect(x, r() * s * 0.3, w, h);
  }
  speckle(g, s, r, 9000, (r) => `rgba(${60 + r() * 120 | 0},${60 + r() * 115 | 0},${60 + r() * 110 | 0},0.3)`, 1, 1);
  // Formwork panel joints and tie holes
  g.strokeStyle = 'rgba(55,55,50,0.45)';
  g.lineWidth = 2;
  g.strokeRect(1, 1, s - 2, s - 2);
  g.beginPath();
  g.moveTo(0, s / 2);
  g.lineTo(s, s / 2);
  g.stroke();
  g.fillStyle = 'rgba(40,40,38,0.6)';
  for (const x of [0.25, 0.75]) for (const y of [0.25, 0.75]) {
    g.beginPath();
    g.arc(x * s, y * s, 4, 0, Math.PI * 2);
    g.fill();
  }
  const hc = noiseCanvas(s, r, 32, 3, 1.5);
  return { map: toTex(c), normalMap: normalFromHeight(hc, 1.2) };
}

function brick(r, base = [150, 70, 50]) {
  const s = 512;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  const hc = makeCanvas(s);
  const hg = hc.getContext('2d');
  g.fillStyle = '#b8b0a2';
  g.fillRect(0, 0, s, s);
  hg.fillStyle = '#303030';
  hg.fillRect(0, 0, s, s);
  const rows = 32, bh = s / rows, bw = bh * 3.2;
  for (let j = 0; j < rows; j++) {
    const off = (j % 2) * bw * 0.5;
    for (let x = -bw; x < s + bw; x += bw) {
      const k = 0.75 + r() * 0.4;
      g.fillStyle = `rgb(${base[0] * k | 0},${base[1] * k | 0},${base[2] * k | 0})`;
      g.fillRect(x + off + 1.5, j * bh + 1.5, bw - 3, bh - 3);
      hg.fillStyle = '#c0c0c0';
      hg.fillRect(x + off + 2, j * bh + 2, bw - 4, bh - 4);
    }
  }
  speckle(g, s, r, 10000, () => `rgba(0,0,0,${r() * 0.18})`, 1, 1);
  blotches(g, s, r, 10, 'rgba(40,30,25,A)', 0.2, 30, 120);
  return { map: toTex(c), normalMap: normalFromHeight(hc, 2.5) };
}

function roofTiles(r) {
  const s = 512;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  const hc = makeCanvas(s);
  const hg = hc.getContext('2d');
  const rows = 16, h = s / rows, w = s / 12;
  for (let j = 0; j < rows; j++) {
    for (let i = -1; i < 13; i++) {
      const x = i * w + (j % 2) * w * 0.5;
      const k = 0.8 + r() * 0.3;
      const grd = g.createLinearGradient(0, j * h, 0, (j + 1) * h);
      grd.addColorStop(0, `rgb(${120 * k | 0},${48 * k | 0},${32 * k | 0})`);
      grd.addColorStop(1, `rgb(${175 * k | 0},${78 * k | 0},${50 * k | 0})`);
      g.fillStyle = grd;
      g.fillRect(x + 1, j * h, w - 2, h);
      const hgrd = hg.createLinearGradient(0, j * h, 0, (j + 1) * h);
      hgrd.addColorStop(0, '#202020');
      hgrd.addColorStop(1, '#e0e0e0');
      hg.fillStyle = hgrd;
      hg.fillRect(x + 1, j * h, w - 2, h);
    }
  }
  blotches(g, s, r, 14, 'rgba(50,55,40,A)', 0.25, 20, 90);
  return { map: toTex(c), normalMap: normalFromHeight(hc, 3) };
}

function corrugated(r, color = [150, 158, 162]) {
  const s = 256;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  const hc = makeCanvas(s);
  const hg = hc.getContext('2d');
  for (let x = 0; x < s; x++) {
    const v = 0.5 + 0.5 * Math.sin((x / s) * Math.PI * 2 * 16);
    const k = 0.82 + v * 0.18;
    g.fillStyle = `rgb(${color[0] * k | 0},${color[1] * k | 0},${color[2] * k | 0})`;
    g.fillRect(x, 0, 1, s);
    hg.fillStyle = `rgb(${v * 255 | 0},${v * 255 | 0},${v * 255 | 0})`;
    hg.fillRect(x, 0, 1, s);
  }
  blotches(g, s, r, 10, 'rgba(110,70,40,A)', 0.18, 10, 60);
  for (let i = 0; i < 30; i++) {
    const x = r() * s;
    const grd = g.createLinearGradient(0, 0, 0, s);
    grd.addColorStop(0, 'rgba(60,50,40,0.25)');
    grd.addColorStop(1, 'rgba(60,50,40,0)');
    g.fillStyle = grd;
    g.fillRect(x, 0, 2 + r() * 4, s * (0.2 + r() * 0.6));
  }
  return { map: toTex(c), normalMap: normalFromHeight(hc, 2) };
}

// ---------- Building facades ----------
// One texture tile = `bays` window bays x `floors` storeys. ORM-style packed
// map: G = roughness, B = metalness, so glass reflects the sky and walls don't.
const FACADES = {
  glass: { bays: 4, floors: 4, wall: '#2b3540' },
  glassGreen: { bays: 4, floors: 4, wall: '#24332e' },
  office: { bays: 4, floors: 4, wall: '#c9c2b4' },
  officeDark: { bays: 4, floors: 4, wall: '#5d6168' },
  ribbon: { bays: 4, floors: 4, wall: '#e2ded6' },
  brick: { bays: 4, floors: 4, wall: null, brick: [150, 70, 50] },
  brickDark: { bays: 4, floors: 4, wall: null, brick: [95, 55, 45] },
  plaster: { bays: 4, floors: 4, wall: '#e8dcc4' },
  plasterBlue: { bays: 4, floors: 4, wall: '#b9c7cf' },
  house: { bays: 2, floors: 2, wall: '#efe4cf', house: true },
  houseWhite: { bays: 2, floors: 2, wall: '#f1f0ea', house: true },
};

function glassColor(r, tint = [40, 70, 95]) {
  const k = 0.75 + r() * 0.5;
  return [tint[0] * k | 0, tint[1] * k | 0, tint[2] * k | 0];
}

function facade(style, r) {
  const spec = FACADES[style];
  const S = 512;
  const c = makeCanvas(S);
  const g = c.getContext('2d');
  const o = makeCanvas(S);
  const og = o.getContext('2d');
  const bw = S / spec.bays, fh = S / spec.floors;
  const orm = (x, y, w, h, rough, metal) => {
    og.fillStyle = `rgb(255,${rough * 255 | 0},${metal * 255 | 0})`;
    og.fillRect(x, y, w, h);
  };

  // Wall
  if (spec.brick) {
    g.drawImage(brick(r, spec.brick).map.image, 0, 0);
  } else {
    g.fillStyle = spec.wall;
    g.fillRect(0, 0, S, S);
    g.globalAlpha = 0.25;
    g.globalCompositeOperation = 'overlay';
    g.drawImage(noiseCanvas(S, r, 6, 4, 1.4), 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
  }
  orm(0, 0, S, S, 0.85, 0);

  if (style === 'glass' || style === 'glassGreen') {
    const tint = style === 'glass' ? [55, 90, 120] : [50, 95, 85];
    for (let f = 0; f < spec.floors; f++) {
      const y0 = f * fh;
      // Spandrel band
      g.fillStyle = style === 'glass' ? '#2f3a46' : '#2a3833';
      g.fillRect(0, y0 + fh * 0.78, S, fh * 0.22);
      orm(0, y0 + fh * 0.78, S, fh * 0.22, 0.35, 0.7);
      for (let b = 0; b < spec.bays * 2; b++) {
        const x0 = (b * bw) / 2;
        const [cr, cg, cb] = glassColor(r, tint);
        const grd = g.createLinearGradient(0, y0, 0, y0 + fh * 0.78);
        grd.addColorStop(0, `rgb(${cr + 25},${cg + 30},${cb + 35})`);
        grd.addColorStop(1, `rgb(${cr},${cg},${cb})`);
        g.fillStyle = grd;
        g.fillRect(x0 + 2, y0 + 2, bw / 2 - 4, fh * 0.78 - 4);
        // Blinds behind some panes
        if (r() < 0.25) {
          g.fillStyle = 'rgba(190,190,185,0.25)';
          g.fillRect(x0 + 2, y0 + 2, bw / 2 - 4, fh * (0.15 + r() * 0.5));
        }
        orm(x0 + 2, y0 + 2, bw / 2 - 4, fh * 0.78 - 4, 0.04, 0.9);
      }
    }
    // Mullions
    g.fillStyle = '#9aa4ad';
    for (let b = 0; b <= spec.bays * 2; b++) g.fillRect((b * bw) / 2 - 1.5, 0, 3, S);
    for (let f = 0; f <= spec.floors; f++) g.fillRect(0, f * fh - 1.5, S, 3);
    return { map: toTex(c), orm: toTex(o, false), ...spec };
  }

  if (style === 'ribbon') {
    for (let f = 0; f < spec.floors; f++) {
      const y0 = f * fh + fh * 0.22, h = fh * 0.5;
      const [cr, cg, cb] = glassColor(r, [45, 60, 70]);
      g.fillStyle = `rgb(${cr},${cg},${cb})`;
      g.fillRect(0, y0, S, h);
      orm(0, y0, S, h, 0.05, 0.85);
      g.fillStyle = '#6e7378';
      for (let b = 0; b <= spec.bays * 3; b++) g.fillRect((b * S) / (spec.bays * 3) - 1, y0, 2, h);
      g.fillStyle = 'rgba(0,0,0,0.15)';
      g.fillRect(0, y0 + h, S, 4);
    }
    return { map: toTex(c), orm: toTex(o, false), ...spec };
  }

  // Punched windows
  const house = !!spec.house;
  for (let f = 0; f < spec.floors; f++) {
    for (let b = 0; b < spec.bays; b++) {
      const cx = b * bw + bw / 2, y0 = f * fh;
      const ww = bw * (house ? 0.42 : 0.55), wh = fh * (house ? 0.48 : 0.55);
      const wx = cx - ww / 2, wy = y0 + fh * 0.22;
      // Frame
      g.fillStyle = house ? '#f4f4f0' : style.startsWith('brick') ? '#e9e6df' : '#555b62';
      g.fillRect(wx - 5, wy - 5, ww + 10, wh + 10);
      // Glass + interior
      const [cr, cg, cb] = glassColor(r, [38, 52, 64]);
      const grd = g.createLinearGradient(0, wy, 0, wy + wh);
      grd.addColorStop(0, `rgb(${cr + 30},${cg + 35},${cb + 40})`);
      grd.addColorStop(1, `rgb(${cr},${cg},${cb})`);
      g.fillStyle = grd;
      g.fillRect(wx, wy, ww, wh);
      const curtain = r();
      if (curtain < 0.35) {
        g.fillStyle = ['rgba(225,215,190,0.75)', 'rgba(200,180,160,0.7)', 'rgba(235,235,235,0.7)'][(r() * 3) | 0];
        const cw = ww * (0.2 + r() * 0.25);
        g.fillRect(wx, wy, cw, wh);
        g.fillRect(wx + ww - cw, wy, cw, wh);
      } else if (curtain < 0.5) {
        g.fillStyle = 'rgba(210,210,205,0.6)';
        g.fillRect(wx, wy, ww, wh * (0.3 + r() * 0.5));
      }
      orm(wx, wy, ww, wh, 0.05, 0.75);
      // Mullion cross
      g.fillStyle = house ? '#f4f4f0' : '#4a4f55';
      g.fillRect(cx - 2, wy, 4, wh);
      if (house) g.fillRect(wx, wy + wh * 0.4, ww, 4);
      // Sill
      g.fillStyle = 'rgba(230,228,220,0.95)';
      g.fillRect(wx - 8, wy + wh + 5, ww + 16, 6);
      g.fillStyle = 'rgba(0,0,0,0.18)';
      g.fillRect(wx - 8, wy + wh + 11, ww + 16, 4);
      // Shutters on houses
      if (house && r() < 0.7) {
        g.fillStyle = ['#4f6b4a', '#6b4a3a', '#3d5470'][(r() * 3) | 0];
        g.fillRect(wx - 5 - ww * 0.35, wy - 5, ww * 0.33, wh + 10);
        g.fillRect(wx + ww + 5 + ww * 0.02, wy - 5, ww * 0.33, wh + 10);
      }
    }
    // Floor ledge on offices
    if (!house && !spec.brick) {
      g.fillStyle = 'rgba(0,0,0,0.12)';
      g.fillRect(0, f * fh + fh - 6, S, 6);
    }
  }
  // Dirt streaks under the windows
  for (let i = 0; i < 40; i++) {
    const x = r() * S, y = r() * S, h = 30 + r() * 80;
    const grd = g.createLinearGradient(0, y, 0, y + h);
    grd.addColorStop(0, 'rgba(40,38,35,0.12)');
    grd.addColorStop(1, 'rgba(40,38,35,0)');
    g.fillStyle = grd;
    g.fillRect(x, y, 3 + r() * 8, h);
  }
  return { map: toTex(c), orm: toTex(o, false), ...spec };
}

// Shop fronts for the ground floor of city buildings (one tile = 4 shops)
function shopfront(r) {
  const W = 512, H = 128;
  const c = makeCanvas(W, H);
  const g = c.getContext('2d');
  const o = makeCanvas(W, H);
  const og = o.getContext('2d');
  og.fillStyle = 'rgb(255,200,0)';
  og.fillRect(0, 0, W, H);
  g.fillStyle = '#2d2f33';
  g.fillRect(0, 0, W, H);
  const sw = W / 4;
  const signs = ['#b8312f', '#2c6fbb', '#e0a526', '#2f8f5b', '#6b3fa0', '#d9d9d9'];
  for (let i = 0; i < 4; i++) {
    const x = i * sw;
    g.fillStyle = signs[(r() * signs.length) | 0];
    g.fillRect(x + 6, 6, sw - 12, H * 0.2);
    g.fillStyle = 'rgba(255,255,255,0.85)';
    for (let k = 0; k < 5; k++) g.fillRect(x + 20 + k * 18, 12, 12, H * 0.08);
    const [cr, cg, cb] = glassColor(r, [60, 75, 85]);
    g.fillStyle = `rgb(${cr},${cg},${cb})`;
    g.fillRect(x + 8, H * 0.32, sw - 16, H * 0.66);
    og.fillStyle = 'rgb(255,15,200)';
    og.fillRect(x + 8, H * 0.32, sw - 16, H * 0.66);
    // Goods / interior shapes
    for (let k = 0; k < 6; k++) {
      g.fillStyle = `rgba(${150 + r() * 100 | 0},${120 + r() * 100 | 0},${90 + r() * 100 | 0},0.35)`;
      g.fillRect(x + 12 + r() * (sw - 40), H * (0.55 + r() * 0.25), 10 + r() * 20, 6 + r() * 20);
    }
    g.fillStyle = '#1b1c1f';
    g.fillRect(x + sw * 0.62, H * 0.32, 3, H * 0.66);
  }
  return { map: toTex(c), orm: toTex(o, false) };
}

// ---------- Nature ----------
function bark(r) {
  const s = 256;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  g.fillStyle = '#5b4535';
  g.fillRect(0, 0, s, s);
  for (let i = 0; i < 260; i++) {
    const x = r() * s;
    g.fillStyle = `rgba(${25 + r() * 30 | 0},${18 + r() * 20 | 0},${10 + r() * 15 | 0},0.6)`;
    g.fillRect(x, r() * s, 1 + r() * 3, 10 + r() * 60);
  }
  speckle(g, s, r, 1500, () => `rgba(140,120,100,${r() * 0.3})`, 1, 2);
  const hc = noiseCanvas(s, r, 16, 3, 2);
  return { map: toTex(c), normalMap: normalFromHeight(hc, 3) };
}

// Leaf clumps used as a detail map on the tree crowns (grey: multiplied with vertex colour)
function foliage(r) {
  const s = 512;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  const hc = makeCanvas(s);
  const hg = hc.getContext('2d');
  g.fillStyle = '#6a6a6a';
  g.fillRect(0, 0, s, s);
  hg.fillStyle = '#404040';
  hg.fillRect(0, 0, s, s);
  for (let i = 0; i < 9000; i++) {
    const x = r() * s, y = r() * s, rad = 2 + r() * 5, a = r() * Math.PI;
    const v = 120 + r() * 135 | 0;
    g.fillStyle = `rgb(${v},${v},${v})`;
    g.beginPath();
    g.ellipse(x, y, rad, rad * 0.55, a, 0, Math.PI * 2);
    g.fill();
    hg.fillStyle = `rgb(${v},${v},${v})`;
    hg.beginPath();
    hg.ellipse(x, y, rad, rad * 0.55, a, 0, Math.PI * 2);
    hg.fill();
  }
  return { map: toTex(c), normalMap: normalFromHeight(hc, 4) };
}

// ---------- Misc ----------
function checker() {
  const c = makeCanvas(64);
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#4a4a4a';
  g.fillRect(0, 0, 32, 32);
  g.fillRect(32, 32, 32, 32);
  return toTex(c);
}

function startPad() {
  const s = 256, n = 8;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    g.fillStyle = (i + j) % 2 ? '#151515' : '#eeeeee';
    g.fillRect((i * s) / n, (j * s) / n, s / n, s / n);
  }
  return toTex(c);
}

function bullseye() {
  const s = 512;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  const rings = ['#f5f5f0', '#d8261c', '#f5f5f0', '#d8261c', '#f5f5f0', '#ffcc11'];
  rings.forEach((col, i) => {
    g.fillStyle = col;
    g.beginPath();
    g.arc(s / 2, s / 2, (s / 2) * (1 - i / rings.length), 0, Math.PI * 2);
    g.fill();
  });
  g.strokeStyle = 'rgba(20,20,20,0.6)';
  g.lineWidth = 3;
  for (let i = 0; i < rings.length; i++) {
    g.beginPath();
    g.arc(s / 2, s / 2, (s / 2) * (1 - i / rings.length) - 1.5, 0, Math.PI * 2);
    g.stroke();
  }
  const t = toTex(c);
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// Soft round particle (dust / sparks)
function softDot() {
  const s = 64;
  const c = makeCanvas(s);
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.4, 'rgba(255,255,255,0.5)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, s, s);
  return toTex(c);
}

export const textures = {
  grass: () => cached('grass', grass),
  dirt: () => cached('dirt', dirt),
  asphalt: () => cached('asphalt', asphalt),
  road: () => cached('road', road),
  pavers: () => cached('pavers', pavers),
  concrete: () => cached('concrete', concrete),
  brick: () => cached('brick', (r) => brick(r)),
  roofTiles: () => cached('roofTiles', roofTiles),
  metal: () => cached('corrugated', (r) => corrugated(r)),
  metalRed: () => cached('corrugatedRed', (r) => corrugated(r, [150, 60, 45])),
  facade: (style) => cached('facade-' + style, (r) => facade(style, r)),
  shopfront: () => cached('shopfront', shopfront),
  bark: () => cached('bark', bark),
  foliage: () => cached('foliage', foliage),
  noise: () => cached('noise', (r) => toTex(noiseCanvas(256, r, 4, 5, 1.3), false)),
  checker: () => cached('checker', checker),
  startPad: () => cached('startPad', startPad),
  bullseye: () => cached('bullseye', bullseye),
  softDot: () => cached('softDot', softDot),
};

// Clone of a texture set with a different repeat (textures are shared)
export function repeated(set, rx, ry = rx) {
  const out = {};
  for (const [k, t] of Object.entries(set)) {
    if (!t || !t.isTexture) continue;
    const c = t.clone();
    c.repeat.set(rx, ry);
    c.needsUpdate = true;
    out[k] = c;
  }
  return out;
}
