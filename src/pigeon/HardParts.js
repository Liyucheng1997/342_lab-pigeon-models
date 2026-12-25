import * as THREE from 'three';
import { clamp, lerp, smoothstep, seeded, TAU } from '../utils/math.js';
import { loftSDF, ell, smin } from './BodySurface.js';

// =====================================================================================
//  喙、蜡膜、眼、腿脚的几何与贴图
// =====================================================================================

export const BILL_LEN = 0.0180;

const knots = (rows) => (t) => {
  if (t <= rows[0][0]) return rows[0][1];
  for (let i = 1; i < rows.length; i++) if (t <= rows[i][0]) return lerp(rows[i - 1][1], rows[i][1], smoothstep(rows[i - 1][0], rows[i][0], t));
  return rows[rows.length - 1][1];
};

// 沿 +Z 放样：fn(t, θ) → [x, y]，θ=0 为上方
export function sweep(z0, z1, rings, radial, fn, { capEnd = true } = {}) {
  const pos = [], uv = [], idx = [];
  const W = radial + 1;
  for (let i = 0; i <= rings; i++) {
    const t = i / rings;
    for (let j = 0; j <= radial; j++) {
      const th = (j / radial) * TAU;
      const [x, y, dz = 0] = fn(t, th);
      pos.push(x, y, lerp(z0, z1, t) + dz);
      uv.push(j / radial, t);
    }
  }
  for (let i = 0; i < rings; i++) for (let j = 0; j < radial; j++) {
    const a = i * W + j, b = a + W;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  if (capEnd) {
    const c = pos.length / 3, o = rings * W;
    let sx = 0, sy = 0, sz = 0;
    for (let j = 0; j < radial; j++) { sx += pos[(o + j) * 3]; sy += pos[(o + j) * 3 + 1]; sz += pos[(o + j) * 3 + 2]; }
    pos.push(sx / radial, sy / radial, sz / radial); uv.push(0.5, 1);
    for (let j = 0; j < radial; j++) idx.push(o + j, c, o + j + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const n = g.attributes.normal;
  for (let i = 0; i <= rings; i++) {
    const a = i * W, b = a + radial;
    const x = n.getX(a) + n.getX(b), y = n.getY(a) + n.getY(b), z = n.getZ(a) + n.getZ(b), l = Math.hypot(x, y, z) || 1;
    n.setXYZ(a, x / l, y / l, z / l); n.setXYZ(b, x / l, y / l, z / l);
  }
  return g;
}

export function upperBill() {
  const w = knots([[0, 0.0034], [0.30, 0.0026], [0.55, 0.0020], [0.80, 0.00175], [0.93, 0.0012], [1, 0.0002]]);
  const top = knots([[0, 0.0034], [0.35, 0.0026], [0.58, 0.0021], [0.76, 0.0019], [0.90, 0.0009], [1, -0.0014]]);
  const bot = knots([[0, -0.0002], [0.70, -0.0001], [0.86, -0.0005], [1, -0.0019]]);
  return sweep(-0.004, BILL_LEN, 34, 20, (t, th) => {
    const c = Math.cos(th), s = Math.sin(th);
    const T = top(t), B = bot(t);
    const y = c > 0 ? B + (T - B) * Math.pow(c, 0.85) : B + 0.0003 * c;
    return [s * w(t) * (c > 0 ? 1 : 1 - 0.1 * c * c), y];
  });
}

export function lowerBill() {
  const w = knots([[0, 0.0031], [0.35, 0.0023], [0.75, 0.0015], [0.93, 0.0010], [1, 0.0002]]);
  const bot = knots([[0, -0.0026], [0.4, -0.0021], [0.75, -0.0016], [1, -0.0004]]);
  return sweep(-0.004, BILL_LEN * 0.9, 24, 18, (t, th) => {
    const c = Math.cos(th), s = Math.sin(th);
    const y = c > 0 ? 0.0002 * c - 0.0001 : -0.0001 + (0.0001 - bot(t)) * -Math.pow(-c, 0.8);
    return [s * w(t), y];
  });
}

// 蜡膜：两瓣粉白色隆起，中间有沟，覆盖鼻孔
export function cere() {
  const sdf = (x, y, z) => {
    const ax = Math.abs(x);
    let d = ell(ax, y + (z - 0.001) * 0.18, z, 0.00165, 0.0028, 0.0014, 0.0021, 0.0020, 0.0050);
    d = smin(d, ell(ax, y, z, 0.0020, 0.0018, 0.0042, 0.0014, 0.0014, 0.0030), 0.0010);
    return d;
  };
  const g = loftSDF((x, y, z) => Math.min(sdf(x, y, z), ell(x, y, z, 0, 0.0022, 0.0012, 0.0009, 0.0013, 0.0050)), (t) => [0.0021, lerp(-0.0034, 0.0066, t)], { rings: 30, radial: 32, max: 0.008 });
  return g;
}

// 眼周裸皮：同心褶皱的薄环，朝 +Z
export function eyeRing(r0, r1) {
  const NR = 20, NA = 48, pos = [], idx = [], uv = [];
  for (let i = 0; i <= NR; i++) {
    const t = i / NR, r = lerp(r0, r1, t);
    for (let j = 0; j <= NA; j++) {
      const a = (j / NA) * TAU;
      const wr = Math.sin(t * Math.PI * 6.5 + Math.sin(a * 3 + 1) * 0.5) * 0.00010 * Math.sin(Math.PI * t);
      const h = lerp(0.00065, -0.0009, Math.pow(t, 1.4)) + wr - (i === 0 ? 0.0006 : 0);
      const squash = 1 - 0.03 * Math.abs(Math.sin(a));
      pos.push(Math.cos(a) * r * 1.02, Math.sin(a) * r * squash, h - 0.012 * 0); uv.push(j / NA, t);
    }
  }
  const W = NA + 1;
  for (let i = 0; i < NR; i++) for (let j = 0; j < NA; j++) { const a = i * W + j, b = a + W; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export function eyeball(R, irisR) {
  const g = new THREE.SphereGeometry(R, 40, 28);
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    if (p.getZ(i) > 0) uv.setXY(i, (p.getX(i) / irisR) * 0.5 + 0.5, (p.getY(i) / irisR) * 0.5 + 0.5);
    else uv.setXY(i, 0.001, 0.001);
  }
  return g;
}

// 虹膜：内圈金黄、外圈橙红、暗色角膜缘；放射状纤维
const IRIS = new Map();
export function irisTexture(kind) {
  if (IRIS.has(kind)) return IRIS.get(kind);
  const S = 512, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d'), c = S / 2, rng = seeded(91);
  const pal = kind === 'bull' ? ['#4a2c1c', '#2e1a11', '#1d100a'] : kind === 'pearl' ? ['#f1dcc0', '#dba184', '#a4553c'] : ['#f3a838', '#e2601a', '#b5290c'];
  g.fillStyle = '#0c0705'; g.fillRect(0, 0, S, S);
  const gr = g.createRadialGradient(c, c, S * 0.17, c, c, S * 0.47);
  gr.addColorStop(0, pal[0]); gr.addColorStop(0.36, pal[1]); gr.addColorStop(0.85, pal[2]); gr.addColorStop(1, '#2a0c05');
  g.fillStyle = gr; g.beginPath(); g.arc(c, c, S * 0.47, 0, TAU); g.fill();
  for (let i = 0; i < 1500; i++) {
    const a = rng() * TAU, r0 = S * (0.18 + rng() * 0.18), r1 = r0 + S * (0.02 + rng() * 0.10);
    const da = (rng() - 0.5) * 0.09;
    g.strokeStyle = rng() < 0.5 ? `rgba(255,214,130,${0.05 + rng() * 0.16})` : `rgba(90,16,0,${0.05 + rng() * 0.2})`;
    g.lineWidth = 0.6 + rng() * 1.6;
    g.beginPath(); g.moveTo(c + Math.cos(a) * r0, c + Math.sin(a) * r0);
    g.quadraticCurveTo(c + Math.cos(a + da) * (r0 + r1) / 2, c + Math.sin(a + da) * (r0 + r1) / 2, c + Math.cos(a) * r1, c + Math.sin(a) * r1);
    g.stroke();
  }
  const lim = g.createRadialGradient(c, c, S * 0.36, c, c, S * 0.475);
  lim.addColorStop(0, 'rgba(20,4,0,0)'); lim.addColorStop(1, 'rgba(12,3,0,0.92)');
  g.fillStyle = lim; g.beginPath(); g.arc(c, c, S * 0.5, 0, TAU); g.fill();
  const pu = g.createRadialGradient(c, c, S * 0.165, c, c, S * 0.198);
  pu.addColorStop(0, '#030202'); pu.addColorStop(0.6, 'rgba(6,3,2,0.95)'); pu.addColorStop(1, 'rgba(40,14,4,0)');
  g.fillStyle = pu; g.beginPath(); g.arc(c, c, S * 0.2, 0, TAU); g.fill();
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  IRIS.set(kind, t);
  return t;
}

// 跗跖与趾：前面横列盾鳞，后面网状小鳞。返回 {map, bump}
let SCALE = null;
export function scaleTextures() {
  if (SCALE) return SCALE;
  const W = 512, H = 1024;
  const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return [c, c.getContext('2d')]; };
  const [cc, g] = mk(), [cb, b] = mk();
  const rng = seeded(5150);
  g.fillStyle = '#93302f'; g.fillRect(0, 0, W, H);
  b.fillStyle = '#202020'; b.fillRect(0, 0, W, H);
  const plate = (x, y, w, h, r, big) => {
    const v = rng();
    const base = `rgb(${lerp(172, 206, v) | 0},${lerp(70, 108, v) | 0},${lerp(72, 106, v) | 0})`;
    for (const ox of [-W, 0, W]) {
      if (x + ox > W || x + ox + w < 0) continue;
      const gr = g.createLinearGradient(0, y, 0, y + h);
      gr.addColorStop(0, base); gr.addColorStop(0.7, base); gr.addColorStop(1, '#cf9a94');
      g.fillStyle = gr; g.beginPath(); g.roundRect(x + ox, y, w, h, r); g.fill();
      const gb = b.createLinearGradient(0, y, 0, y + h);
      gb.addColorStop(0, '#6a6a6a'); gb.addColorStop(0.8, big ? '#f0f0f0' : '#c8c8c8'); gb.addColorStop(1, '#808080');
      b.fillStyle = gb; b.beginPath(); b.roundRect(x + ox + 1, y + 1, w - 2, h - 2, r); b.fill();
    }
  };
  // u=0/1 为上（前）侧：大盾鳞；其余为小网鳞
  const cell = 20;
  for (let y = 0, r = 0; y < H; y += cell * 0.86, r++) for (let x = W * 0.16; x < W * 0.84; x += cell) plate(x + (r % 2) * cell * 0.5 + rng() * 3, y + rng() * 3, cell * 0.9, cell * 0.8, 7, false);
  const n = 15;
  for (let i = 0; i < n; i++) {
    const h = H / n, y = i * h + (rng() - 0.5) * 6;
    plate(-W * 0.175, y + 2, W * 0.345, h - 4, 12, true);
  }
  // 粉尘与污渍
  for (let i = 0; i < 2600; i++) {
    const a = rng();
    g.fillStyle = a < 0.6 ? `rgba(235,205,195,${rng() * 0.12})` : `rgba(70,26,22,${rng() * 0.16})`;
    g.fillRect(rng() * W, rng() * H, 1 + rng() * 5, 1 + rng() * 4);
  }
  const map = new THREE.CanvasTexture(cc), bump = new THREE.CanvasTexture(cb);
  map.colorSpace = THREE.SRGBColorSpace;
  for (const t of [map, bump]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; }
  SCALE = { map, bump };
  return SCALE;
}

// 角质与裸皮的细噪声凹凸
let GRIT = null;
export function gritTexture() {
  if (GRIT) return GRIT;
  const S = 256, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d'), im = g.createImageData(S, S), rng = seeded(8);
  for (let i = 0; i < S * S; i++) { const v = 110 + rng() * 90; im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v; im.data[i * 4 + 3] = 255; }
  g.putImageData(im, 0, 0);
  GRIT = new THREE.CanvasTexture(c);
  GRIT.wrapS = GRIT.wrapT = THREE.RepeatWrapping;
  GRIT.repeat.set(1, 1);
  return GRIT;
}

// 跗跖（沿 +Z，从踝到趾根）；r 前后略厚
export function tarsus(len) {
  const rx = knots([[0, 0.0036], [0.10, 0.0034], [0.30, 0.00245], [0.70, 0.0023], [0.90, 0.0029], [1, 0.0034]]);
  const ry = knots([[0, 0.0042], [0.10, 0.0039], [0.30, 0.0029], [0.70, 0.0027], [0.90, 0.0032], [1, 0.0036]]);
  const g = sweep(-0.0015, len + 0.0005, 26, 18, (t, th) => {
    const c = Math.cos(th), s = Math.sin(th);
    const scute = Math.max(0, c) * 0.00012 * Math.cos(t * TAU * 11);
    return [s * rx(t), c * (ry(t) + scute)];
  });
  return g;
}

// 一节趾骨：下方有趾垫，关节处略鼓
export function phalanx(len, r0, r1, pads = 2) {
  return sweep(-r0 * 0.5, len + r1 * 0.4, 12, 14, (t, th) => {
    const c = Math.cos(th), s = Math.sin(th);
    const r = lerp(r0, r1, t) * (1 - 0.10 * Math.sin(Math.PI * t));
    const pad = c < 0 ? 1 + 0.16 * Math.pow(Math.abs(Math.cos(t * Math.PI * pads)), 2) : 1 + 0.03 * Math.cos(t * TAU * 5);
    const end = t < 0.06 ? 0.75 + t * 4 : t > 0.94 ? 1 - (t - 0.94) * 5 : 1;
    return [s * r * 0.98 * end, (c < 0 ? c * 0.86 * pad : c * pad) * r * end];
  });
}

export function claw(len, r) {
  return sweep(-0.0012, len, 14, 10, (t, th) => {
    const k = Math.pow(1 - t, 0.75) * r + 0.00006;
    const drop = -len * 0.42 * t * t;
    return [Math.sin(th) * k * 0.72, Math.cos(th) * k + drop + 0.0006 * Math.sin(Math.PI * t)];
  });
}

export { clamp };
