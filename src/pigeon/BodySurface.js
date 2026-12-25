import * as THREE from 'three';
import { clamp, lerp, smoothstep, TAU } from '../utils/math.js';

// =====================================================================================
//  连续体表曲面：尾基 → 躯干 → 颈 → 头 是同一张“弯曲的管”，没有拼接缝。
//
//  · 沿身体排列一串截面环，每个环有中心 C、侧向 S、背向 U；体表点 = C + R(s,θ)·(sinθ·S + cosθ·U)
//    θ=0 为背中线，θ=π 为腹中线，θ=π/2 为身体左侧（+X）。
//  · R(s,θ) 由隐式雕刻体（若干椭球平滑并集：龙骨突、腹、腰、颅骨、颊、喉……）逐射线求交烘焙而成，所有鸽子共享。
//  · 躯干环刚性跟随躯干，头部环刚性跟随头，颈部环每帧由贝塞尔中心线重建；两条小腿（羽裤）是附加的管。
//  · 羽毛在 GPU 上直接沿 (s,θ) 生长，因此颈部怎样伸缩扭转羽毛都贴体不穿插。
// =====================================================================================

export const N_TORSO = 40, N_NECK = 24, N_HEAD = 32;
export const N_BODY = N_TORSO + N_NECK + N_HEAD;      // 96
export const N_LEG = 8;
export const N_RINGS = N_BODY + N_LEG * 2;            // 112
export const N_THETA = 64;
export const HEAD0 = N_TORSO + N_NECK;                // 头部第一环

const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------- 隐式雕刻
const ell = (x, y, z, cx, cy, cz, rx, ry, rz) => {
  const a = (x - cx) / rx, b = (y - cy) / ry, c = (z - cz) / rz;
  const k0 = Math.hypot(a, b, c);
  const k1 = Math.hypot(a / rx, b / ry, c / rz);
  return k1 < 1e-9 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
};
const capsule = (x, y, z, ax, ay, az, bx, by, bz, ra, rb) => {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const h = clamp(((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / (dx * dx + dy * dy + dz * dz), 0, 1);
  return Math.hypot(x - ax - dx * h, y - ay - dy * h, z - az - dz * h) - lerp(ra, rb, h);
};
const smin = (a, b, k) => {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return lerp(b, a, h) - k * h * (1 - h);
};

// 躯干（躯干坐标系，米）
export function torsoSDF(x, y, z) {
  let d = ell(x, y, z, 0, -0.005, 0.030, 0.0460, 0.0420, 0.0470);            // 胸肌 + 龙骨突
  d = smin(d, ell(x, y, z, 0, -0.006, -0.018, 0.0445, 0.0415, 0.0600), 0.02); // 腹部
  d = smin(d, ell(x, y, z, 0, 0.0115, -0.070, 0.0270, 0.0225, 0.0560), 0.02); // 腰
  d = smin(d, ell(x, y, z, 0, 0.0165, -0.108, 0.0170, 0.0130, 0.0320), 0.014); // 尾基（尾综骨与尾脂腺）
  d = smin(d, capsule(x, y, z, 0, 0.012, 0.036, 0, 0.040, 0.070, 0.031, 0.020), 0.018); // 颈根
  return d;
}

// 头部（头枢轴坐标系：+Z 喙的方向，+Y 头顶）
export const EYE = { x: 0.0101, y: 0.0142, z: 0.0202, r: 0.0046, dir: V3(0.93, 0.13, 0.34).normalize() };
export function headSDF(x, y, z) {
  const ax = Math.abs(x);
  let d = ell(ax, y, z, 0, 0.0126, 0.0098, 0.0115, 0.0130, 0.0160);             // 颅顶
  d = smin(d, ell(ax, y, z, 0, 0.0112, 0.0202, 0.0086, 0.0098, 0.0122), 0.007); // 面部
  d = smin(d, ell(ax, y, z, 0.0042, 0.0052, 0.0135, 0.0066, 0.0072, 0.0110), 0.006); // 颊与耳区
  d = smin(d, ell(ax, y, z, 0, 0.0052, 0.0300, 0.0044, 0.0046, 0.0082), 0.006); // 喙基
  d = smin(d, capsule(ax, y, z, 0, 0.004, 0.004, 0, -0.022, -0.011, 0.0118, 0.0142), 0.011); // 颈
  // 眼窝：略微内凹；上方眉脊
  const e = Math.hypot(ax - EYE.x, y - EYE.y, z - EYE.z);
  d += 0.0011 * Math.exp(-((e / 0.0050) ** 2));
  return d;
}

function castRay(sdf, C, dir, max) {
  let a = 0, b = 0;
  const f = (t) => sdf(C.x + dir.x * t, C.y + dir.y * t, C.z + dir.z * t);
  for (let t = 0.0005; t < max; t += 0.0007) {
    if (f(t) > 0) { b = t; break; }
    a = t;
  }
  if (b === 0) return max;
  for (let i = 0; i < 14; i++) {
    const m = (a + b) / 2;
    if (f(m) > 0) b = m; else a = m;
  }
  return (a + b) / 2;
}

// ---------------------------------------------------------------- 静止环（躯干、头）
function catmull(pts, t) {
  const n = pts.length - 1;
  const x = clamp(t, 0, 1) * n;
  const i = Math.min(n - 1, Math.floor(x)), f = x - i;
  // 端点外推，保证首尾切向自然
  const p = (k) => (k < 0 ? pts[0].map((v, c) => 2 * v - pts[1][c]) : k > n ? pts[n].map((v, c) => 2 * v - pts[n - 1][c]) : pts[k]);
  const out = [];
  for (let c = 0; c < pts[0].length; c++) {
    const a = p(i - 1)[c], b = p(i)[c], d = p(i + 1)[c], e = p(i + 2)[c];
    out.push(0.5 * (2 * b + (d - a) * f + (2 * a - 5 * b + 4 * d - e) * f * f + (3 * b - a - 3 * d + e) * f * f * f));
  }
  return out;
}

export const NECK_BASE = V3(0, 0.0175, 0.0465);
export const NECK_DIR = V3(0, 0.63, 0.777).normalize();
const TORSO_PATH = [[0.0185, -0.124], [0.0125, -0.088], [0.0055, -0.052], [0.0010, -0.017], [0.0025, 0.013], [0.0085, 0.0335], [0.0175, 0.0465]];
const SKULL = V3(0, 0.0085, 0.0105);
const HEAD_ENTRY = V3(0, -0.0060, -0.0005);
const HEAD_ENTRY_DIR = V3(0, 0.86, 0.51).normalize();
export const BILL_BASE = V3(0, 0.0062, 0.0338);
export const BILL_DIR = V3(0, -0.24, 0.97).normalize();

function ringsFromCurve(n, fn) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const e = 1e-3;
    const [y, z] = fn(t), [y0, z0] = fn(Math.max(0, t - e)), [y1, z1] = fn(Math.min(1, t + e));
    const l = Math.hypot(y1 - y0, z1 - z0);
    const ty = (y1 - y0) / l, tz = (z1 - z0) / l;
    out.push({ C: V3(0, y, z), S: V3(1, 0, 0), U: V3(0, tz, -ty) });
  }
  return out;
}

let REST = null;
export function restSurface() {
  if (REST) return REST;
  // 躯干中心线按弧长均匀取环，末端朝向严格对接颈部
  const fine = Array.from({ length: 401 }, (_, i) => catmull(TORSO_PATH, i / 400)), acc = [0];
  for (let i = 1; i < fine.length; i++) acc.push(acc[i - 1] + Math.hypot(fine[i][0] - fine[i - 1][0], fine[i][1] - fine[i - 1][1]));
  const byArc = (t) => {
    const d = t * acc[400];
    let i = 1;
    while (i < 400 && acc[i] < d) i++;
    const f = (d - acc[i - 1]) / (acc[i] - acc[i - 1] || 1);
    return [lerp(fine[i - 1][0], fine[i][0], f), lerp(fine[i - 1][1], fine[i][1], f)];
  };
  const torso = ringsFromCurve(N_TORSO, byArc);
  let ang = torso.map((r) => Math.atan2(-r.U.z, r.U.y));
  ang[N_TORSO - 1] = Math.atan2(NECK_DIR.y, NECK_DIR.z);
  for (let k = 0; k < 40; k++) ang = ang.map((a, i) => (i === 0 || i === N_TORSO - 1 ? a : (ang[i - 1] + ang[i + 1] + 2 * a) / 4));
  torso.forEach((r, i) => r.U.set(0, Math.cos(ang[i]), -Math.sin(ang[i])));
  const A = HEAD_ENTRY, D = BILL_BASE;
  const B = A.clone().addScaledVector(HEAD_ENTRY_DIR, 0.015), C = D.clone().addScaledVector(BILL_DIR, -0.013);
  const bez = (t) => {
    const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    return [a * A.y + b * B.y + c * C.y + d * D.y, a * A.z + b * B.z + c * C.z + d * D.z];
  };
  const head = ringsFromCurve(N_HEAD, bez);

  const R = new Float32Array(N_RINGS * N_THETA).fill(1);
  const dir = V3();
  const bake = (ring, idx, sdf, max) => {
    for (let j = 0; j < N_THETA; j++) {
      const th = ((j + 0.5) / N_THETA) * TAU;
      dir.copy(ring.S).multiplyScalar(Math.sin(th)).addScaledVector(ring.U, Math.cos(th));
      R[idx * N_THETA + j] = castRay(sdf, ring.C, dir, max);
    }
  };
  torso.forEach((r, i) => bake(r, i, torsoSDF, 0.07));
  head.forEach((r, i) => bake(r, HEAD0 + i, headSDF, 0.032));
  // 颈：由颈根截面收细到头部入口截面
  for (let i = 0; i < N_NECK; i++) {
    const t = (i + 1) / (N_NECK + 1);
    for (let j = 0; j < N_THETA; j++) {
      const ventral = Math.max(0, -Math.cos(((j + 0.5) / N_THETA) * TAU));
      const k = 1 - Math.pow(1 - t, lerp(2.0, 2.3, ventral));
      R[(N_TORSO + i) * N_THETA + j] = lerp(R[(N_TORSO - 1) * N_THETA + j], R[HEAD0 * N_THETA + j], k);
    }
  }
  // 沿身体方向与环向平滑，去掉隐式体并集处的细小折痕（喙基、眼窝保持锐利）
  const T = new Float32Array(R.length);
  for (let pass = 0; pass < 3; pass++) {
    T.set(R);
    for (let i = 1; i < N_BODY - 1; i++) {
      const k = i > HEAD0 + 4 ? 0.12 : 0.5;
      for (let j = 0; j < N_THETA; j++) {
        const o = i * N_THETA + j;
        const jp = i * N_THETA + ((j + 1) % N_THETA), jm = i * N_THETA + ((j + N_THETA - 1) % N_THETA);
        const avg = (T[o - N_THETA] + T[o + N_THETA] + T[jp] + T[jm]) / 4;
        R[o] = lerp(T[o], avg, k);
      }
    }
  }

  // 颈根过渡区再沿身体方向抹匀，胸到颈是一条连续的弧
  for (let pass = 0; pass < 26; pass++) {
    T.set(R);
    for (let i = N_TORSO - 9; i < N_TORSO + 9; i++) for (let j = 0; j < N_THETA; j++) {
      const o = i * N_THETA + j;
      R[o] = T[o] * 0.4 + (T[o - N_THETA] + T[o + N_THETA]) * 0.3;
    }
  }
  // 头部末端收口，藏进喙基
  for (let i = N_HEAD - 3; i < N_HEAD; i++) for (let j = 0; j < N_THETA; j++) R[(HEAD0 + i) * N_THETA + j] *= [0.92, 0.72, 0.30][i - N_HEAD + 3];

  const half = new Uint16Array(R.length);
  // 纹理：x = 环，y = θ
  for (let i = 0; i < N_RINGS; i++) for (let j = 0; j < N_THETA; j++) half[j * N_RINGS + i] = THREE.DataUtils.toHalfFloat(R[i * N_THETA + j]);
  const tex = new THREE.DataTexture(half, N_RINGS, N_THETA, THREE.RedFormat, THREE.HalfFloatType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  REST = { torso, head, R, radTex: tex };
  return REST;
}

function radius(R, s, th) {
  const x = clamp(s, 0, N_RINGS - 1), i = Math.min(N_RINGS - 2, Math.floor(x)), f = x - i;
  let y = (th / TAU) * N_THETA - 0.5;
  y = ((y % N_THETA) + N_THETA) % N_THETA;
  const j = Math.floor(y), g = y - j, j1 = (j + 1) % N_THETA, j0 = j % N_THETA;
  const a = lerp(R[i * N_THETA + j0], R[i * N_THETA + j1], g);
  const b = lerp(R[(i + 1) * N_THETA + j0], R[(i + 1) * N_THETA + j1], g);
  return lerp(a, b, f);
}

const _t = {
  p1: V3(), p2: V3(), p3: V3(), side: V3(), sd: V3(), T: V3(), up: V3(), hs: V3(), q: new THREE.Quaternion(), c: V3(), s: V3(), u: V3(),
};

// 每只鸽子一份的环数据（RGBA32F，宽 N_RINGS × 3 行：C+间距 / S+腹侧鼓胀 / U）
export class BodyRings {
  constructor() {
    this.rest = restSurface();
    this.data = new Float32Array(N_RINGS * 3 * 4);
    this.tex = new THREE.DataTexture(this.data, N_RINGS, 3, THREE.RGBAFormat, THREE.FloatType);
    this.tex.magFilter = this.tex.minFilter = THREE.NearestFilter;
    this.tex.needsUpdate = true;
    this._ct = new Float32Array(N_NECK * 6);
  }

  _put(i, C, S, U, kx, ky, vent) {
    const d = this.data;
    let o = i * 4;
    d[o] = C.x; d[o + 1] = C.y; d[o + 2] = C.z;
    o += N_RINGS * 4;
    d[o] = S.x * kx; d[o + 1] = S.y * kx; d[o + 2] = S.z * kx; d[o + 3] = vent;
    o += N_RINGS * 4;
    d[o] = U.x * ky; d[o + 1] = U.y * ky; d[o + 2] = U.z * ky; d[o + 3] = 0;
  }

  // headPos/headQ：头枢轴在躯干坐标系中的位姿
  update(headPos, headQ, { fluff = 0, breath = 0, puff = 0, crop = 0, swallow = 0 } = {}) {
    const { torso, head } = this.rest;
    const base = 1 + 0.085 * fluff;
    const P0 = NECK_BASE;
    // 寰枕关节：颈从不同方向接入时，后脑到喉的前几环绕颅骨中心转过去，头本身保持水平
    const d = _t.c.copy(P0).sub(headPos).applyQuaternion(_t.q.copy(headQ).invert());
    d.set(HEAD_ENTRY.x - d.x, HEAD_ENTRY.y - d.y, HEAD_ENTRY.z - d.z);
    const lat = Math.abs(d.x) / (d.length() || 1);
    const nod = clamp((Math.atan2(HEAD_ENTRY_DIR.y, HEAD_ENTRY_DIR.z) - Math.atan2(d.y, d.z)) * 0.8, -0.35, 1.0) * (1 - smoothstep(0.35, 0.9, lat));
    const nodRing = (r, w, C, U) => {
      const c = Math.cos(nod * w), s = Math.sin(nod * w), y = r.C.y - SKULL.y, z = r.C.z - SKULL.z;
      C.set(0, SKULL.y + y * c - z * s, SKULL.z + y * s + z * c);
      U.set(0, r.U.y * c - r.U.z * s, r.U.y * s + r.U.z * c);
    };
    nodRing(head[0], 1, _t.p3, _t.u);
    const entryDir = _t.p2.set(0, -_t.u.z, _t.u.y).applyQuaternion(headQ);
    const P3 = _t.p3.applyQuaternion(headQ).add(headPos);
    const a0 = Math.atan2(NECK_DIR.y, NECK_DIR.z);
    const want = Math.atan2(P3.y - P0.y, Math.hypot(P3.z - P0.z, P3.x * 0.5) * (P3.z >= P0.z ? 1 : -1));
    const bend = clamp((want - a0) * 0.6, -0.62, 0.42);   // + 仰，- 俯
    for (let i = 0; i < N_TORSO; i++) {
      const r = torso[i], t = i / (N_TORSO - 1);
      const chest = smoothstep(0.35, 0.75, t);
      const near = smoothstep(0.78, 1, t);
      const k = base + breath * chest + 0.1 * puff * near;
      // 颈根随头的方位俯仰：伸颈向前飞与昂首时，胸口都保持连续的弧
      const b = bend * smoothstep(0.55, 1, t), c = Math.cos(b), s = Math.sin(b);
      _t.u.set(0, r.U.y * c - r.U.z * -s, r.U.z * c - r.U.y * s);
      this._put(i, r.C, r.S, _t.u, k, k, crop * 0.009 * near * near);
    }
    // ---- 颈 ----
    const dist = P3.distanceTo(P0);
    const h = clamp(dist * 0.42, 0.012, 0.04);
    const P1 = _t.p1.set(0, Math.sin(a0 + bend), Math.cos(a0 + bend)).multiplyScalar(h).add(P0);
    const P2 = entryDir.multiplyScalar(-h * 0.8).add(P3);
    const CT = this._ct;
    for (let i = 0; i < N_NECK; i++) {
      const s = (i + 1) / (N_NECK + 1), u = 1 - s;
      const b0 = u * u * u, b1 = 3 * u * u * s, b2 = 3 * u * s * s, b3 = s * s * s;
      const d0 = 3 * u * u, d1 = 6 * u * s, d2 = 3 * s * s;
      const o = i * 6;
      for (let c = 0; c < 3; c++) {
        const a = P0.getComponent(c), b = P1.getComponent(c), d = P2.getComponent(c), e = P3.getComponent(c);
        CT[o + c] = b0 * a + b1 * b + b2 * d + b3 * e;
        CT[o + 3 + c] = d0 * (b - a) + d1 * (d - b) + d2 * (e - d);
      }
      const l = 1 / (Math.hypot(CT[o + 3], CT[o + 4], CT[o + 5]) || 1);
      CT[o + 3] *= l; CT[o + 4] *= l; CT[o + 5] *= l;
    }
    // 平行传输，再把头的扭转沿颈均匀分配
    const side = _t.side.set(1, 0, 0), T = _t.T;
    for (let i = 0; i < N_NECK; i++) {
      T.set(CT[i * 6 + 3], CT[i * 6 + 4], CT[i * 6 + 5]);
      side.addScaledVector(T, -side.dot(T)).normalize();
    }
    const hs = _t.hs.set(1, 0, 0).applyQuaternion(headQ);
    hs.addScaledVector(T, -hs.dot(T)).normalize();
    const twist = Math.atan2(_t.up.crossVectors(side, hs).dot(T), side.dot(hs));
    side.set(1, 0, 0);
    for (let i = 0; i < N_NECK; i++) {
      const s = (i + 1) / (N_NECK + 1), o = i * 6;
      T.set(CT[o + 3], CT[o + 4], CT[o + 5]);
      side.addScaledVector(T, -side.dot(T)).normalize();
      const sd = _t.sd.copy(side).applyAxisAngle(T, twist * smoothstep(0, 1, s));
      const up = _t.up.crossVectors(T, sd).normalize();
      // 颈缩短时变粗（体积守恒），伸长时变细
      const squash = clamp(Math.pow(0.062 / Math.max(dist, 0.02), 0.32), 0.86, 1.3);
      const mid = Math.sin(Math.PI * Math.min(1, s * 1.05));
      const k = lerp(base, 1, s * 0.75) * lerp(1, squash, mid) * (1 + 0.1 * puff * (1 - s) + 0.36 * puff * Math.pow(Math.max(0, mid), 0.8));
      const vent = crop * 0.013 * Math.exp(-((s - 0.22) ** 2) / 0.05)
        + (swallow > 0 ? 0.0028 * Math.exp(-((s - (1 - swallow)) ** 2) / 0.004) : 0);
      this._put(N_TORSO + i, _t.c.set(CT[o], CT[o + 1], CT[o + 2]), sd, up, k, k, vent);
    }
    // ---- 头 ----
    for (let i = 0; i < N_HEAD; i++) {
      const r = head[i];
      const k = 1 + 0.05 * fluff * (1 - i / N_HEAD);
      nodRing(r, 1 - smoothstep(0, 15, i), _t.c, _t.u);
      this._put(HEAD0 + i, _t.c.applyQuaternion(headQ).add(headPos), _t.s.copy(r.S).applyQuaternion(headQ), _t.u.applyQuaternion(headQ), k, k, 0);
    }
  }

  // 羽裤：从踝上方到髋。hip 为髋关节在躯干坐标系的位置，q 为其朝向，len 为小腿长
  updateLeg(index, hip, q, len, fluff = 0) {
    const o = N_BODY + index * N_LEG;
    for (let i = 0; i < N_LEG; i++) {
      const t = i / (N_LEG - 1);                 // 0 = 踝下，1 = 髋上
      const d = lerp(len + 0.006, -0.012, t);
      const w = d / len;
      const r = lerp(0.0190, 0.0046, smoothstep(-0.1, 0.92, w)) * (1 + 0.12 * fluff);
      _t.c.set(0, -d, lerp(0.004, 0, smoothstep(0, 1, w))).applyQuaternion(q).add(hip);
      _t.s.set(1, 0, 0).applyQuaternion(q);
      _t.u.set(0, 0, -1).applyQuaternion(q);
      this._put(o + i, _t.c, _t.s, _t.u, r * 0.86, r * 1.12, 0);
    }
  }

  commit() {
    const d = this.data;
    const gap = (a, b) => Math.hypot(d[a * 4] - d[b * 4], d[a * 4 + 1] - d[b * 4 + 1], d[a * 4 + 2] - d[b * 4 + 2]);
    const seg = (from, n) => {
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
        d[(from + i) * 4 + 3] = gap(from + a, from + b) / (b - a);
      }
    };
    seg(0, N_BODY); seg(N_BODY, N_LEG); seg(N_BODY + N_LEG, N_LEG);
    this.tex.needsUpdate = true;
  }

  // CPU 端求体表点（布羽、附着物定位用）
  eval(s, th, out) {
    const d = this.data;
    const i = clamp(Math.floor(s), 0, N_RINGS - 2), f = s - i;
    const r = radius(this.rest.R, s, th);
    const st = Math.sin(th) * r;
    const g = (row, c) => { const o = (row * N_RINGS + i) * 4 + c; return d[o] + (d[o + 4] - d[o]) * f; };
    const v = Math.max(0, -Math.cos(th));
    const ct = Math.cos(th) * r;
    const vent = g(1, 3) * v * v;
    return out.set(
      g(0, 0) + g(1, 0) * st + g(2, 0) * (ct - vent),
      g(0, 1) + g(1, 1) * st + g(2, 1) * (ct - vent),
      g(0, 2) + g(1, 2) * st + g(2, 2) * (ct - vent),
    );
  }

  spacing(s) {
    const i = clamp(Math.floor(s), 0, N_RINGS - 2), f = s - i;
    return lerp(this.data[i * 4 + 3], this.data[i * 4 + 7], f);
  }

  dispose() { this.tex.dispose(); }
}

// 用任意中心线 + 隐式体生成放样网格（喙、蜡膜等硬部件）
export function loftSDF(sdf, path, { rings = 24, radial = 24, max = 0.02 } = {}) {
  const pos = [], idx = [], uv = [];
  const dir = V3();
  const rs = ringsFromCurve(rings, path);
  rs.forEach((r, i) => {
    for (let j = 0; j <= radial; j++) {
      const th = (j / radial) * TAU;
      dir.copy(r.S).multiplyScalar(Math.sin(th)).addScaledVector(r.U, Math.cos(th));
      const d = castRay(sdf, r.C, dir, max);
      const inside = sdf(r.C.x, r.C.y, r.C.z) < 0;
      const k = inside ? d : 0;
      pos.push(r.C.x + dir.x * k, r.C.y + dir.y * k, r.C.z + dir.z * k);
      uv.push(j / radial, i / (rings - 1));
    }
  });
  const W = radial + 1;
  for (let i = 0; i < rings - 1; i++) for (let j = 0; j < radial; j++) {
    const a = i * W + j, b = a + W;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  // 缝合 θ=0/2π 处的法线
  const n = g.attributes.normal;
  for (let i = 0; i < rings; i++) {
    const a = i * W, b = a + radial;
    const x = n.getX(a) + n.getX(b), y = n.getY(a) + n.getY(b), z = n.getZ(a) + n.getZ(b), l = Math.hypot(x, y, z) || 1;
    n.setXYZ(a, x / l, y / l, z / l); n.setXYZ(b, x / l, y / l, z / l);
  }
  return g;
}

export { ell, capsule, smin };
