import * as THREE from 'three';
import { clamp, lerp, smoothstep, seeded, TAU } from '../utils/math.js';
import {
  BodyRings, torsoSDF, EYE, HEAD0, N_TORSO, N_NECK, N_BODY, N_LEG, N_THETA, N_RINGS,
} from './BodySurface.js';
import { WING_L, WING_A, WING_U0, WING_U1, WING_V0, WING_V1 } from './FeatherMaterial.js';
import { piedMask } from './Plumage.js';

// =====================================================================================
//  布羽：决定每一片羽毛长在哪里、多大、什么颜色
// =====================================================================================

const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// 按 s 分段的查表插值
const table = (rows) => (s) => {
  if (s <= rows[0][0]) return rows[0][1];
  for (let i = 1; i < rows.length; i++) if (s <= rows[i][0]) return lerp(rows[i - 1][1], rows[i][1], smoothstep(rows[i - 1][0], rows[i][0], s));
  return rows[rows.length - 1][1];
};
const H = HEAD0;
// 羽片全长与宽（毫米）；图集中体羽可见长度约为全长的 0.8
const LEN = table([[0, 30], [8, 26], [20, 21], [30, 18], [38, 13.5], [46, 9.5], [54, 7.8], [H, 6.8], [H + 7, 5.9], [H + 15, 4.8], [H + 22, 3.6], [H + 31, 2.4]]);
const WID = table([[0, 20], [8, 19], [20, 16], [30, 13.5], [38, 10], [46, 6.6], [54, 5.2], [H, 4.5], [H + 7, 3.8], [H + 15, 3.0], [H + 22, 2.3], [H + 31, 1.6]]);
const LIFT = table([[0, 0.05], [30, 0.06], [38, 0.09], [46, 0.15], [58, 0.16], [H + 4, 0.10], [H + 12, 0.05], [H + 31, 0.03]]);
const GAP = table([[0, 0.36], [30, 0.33], [40, 0.33], [54, 0.34], [H + 8, 0.31], [H + 31, 0.34]]);   // 行距 / 全长
const PACK = table([[0, 0.60], [38, 0.58], [50, 0.62], [H + 6, 0.62], [H + 31, 0.62]]);               // 列距 / 宽

// 静止姿态（站立）下的参考环，用来量度与上色
let REF = null;
function reference() {
  if (REF) return REF;
  const b = new BodyRings();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.53, 0, 0));
  b.update(V3(0, 0.047, 0.098), q, {});
  const lq = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, 0, 0));
  b.updateLeg(0, V3(0.02, -0.024, -0.008), lq, 0.046);
  b.updateLeg(1, V3(-0.02, -0.024, -0.008), lq, 0.046);
  b.commit();
  REF = b;
  return b;
}

// 体羽位置表：所有鸽子共用一份，只有颜色按个体计算
let LAYOUT = null;
function contourLayout() {
  if (LAYOUT) return LAYOUT;
  const ref = reference(), rng = seeded(20240611);
  const out = [];
  const a = V3(), b = V3(), p = V3();
  const metricS = (s, th) => { ref.eval(s + 0.4, th, a); ref.eval(s - 0.4, th, b); return a.distanceTo(b) / 0.8; };
  const eyeInv = EYE;
  const { head } = ref.rest;
  let row = 0;
  const pushRow = (s, L, W, pack, leg) => {
    let circ = 0, maxM = 0;
    const M = [];
    for (let k = 0; k < 24; k++) {
      ref.eval(s, (k / 24) * TAU, a); ref.eval(s, ((k + 1) / 24) * TAU, b);
      circ += a.distanceTo(b);
    }
    for (let k = 0; k < 16; k++) { const m = metricS(s, (k / 16) * TAU); M.push(m); maxM = Math.max(maxM, m); }
    const n = Math.max(6, Math.round(circ / (W * pack)));
    for (let k = 0; k < n; k++) {
      const th = ((k + (row % 2) * 0.5 + (rng() - 0.5) * 0.42) / n) * TAU;
      const th01 = ((th % TAU) + TAU) % TAU;
      const m = metricS(s, th01);
      // 弯曲内侧（喉、后颈）环更密，按密度稀疏掉一部分
      if (rng() > clamp(m / maxM + 0.22, 0, 1)) { continue; }
      const ss = s + (rng() - 0.5) * 0.45 * (L * GAP(Math.min(s, 95))) / maxM;
      if (!leg && (ss < 0.4 || ss > N_BODY - 2.2)) continue;
      const sideA = Math.sin(th01), dors = Math.cos(th01);
      let len = L * lerp(0.88, 1.12, rng()), wid = W * lerp(0.9, 1.1, rng());
      ref.eval(ss, th01, p);
      const onHead = !leg && ss > H - 2;
      if (onHead) {
        // 眼眶：绕开裸皮眼环
        const hi = clamp(ss - H, 0, head.length - 1.001), i0 = Math.floor(hi), f = hi - i0;
        const R = headPoint(ref, head, i0, f, th01, ss);
        const dx = Math.abs(R.x) - eyeInv.x, dy = R.y - eyeInv.y, dz = R.z - eyeInv.z;
        const de = Math.hypot(dx, dy, dz);
        const tip = Math.hypot(dx, dy, dz - len * 0.72);
        if (de < 0.0047 || (tip < 0.0043 && dz > 0)) continue;
        if (dz > 0 && Math.abs(dy) < 0.005 && dz < 0.011) len *= 0.7;
        // 面部羽毛更短
        if (R.z > 0.022) { len *= 0.85; }
      }
      const spacing = ref.spacing(ss);
      const gap = clamp(spacing / Math.max(m, 1e-5), 0.5, 2.6);
      const neckness = leg ? 0 : smoothstep(38, 46, ss) * (1 - smoothstep(H + 2, H + 10, ss));
      let cell = 0;
      if (leg) cell = rng() < 0.55 ? 0 : 3;
      else if (ss > H + 8) cell = 3;
      else if (neckness > 0.35 && rng() < neckness * 1.1) cell = 2;
      else if (ss < 14 && dors < -0.2 && rng() < 0.35) cell = 3;
      out.push({
        s: ss, th: th01, len: len * gap, wid: wid * (cell === 2 ? 1.12 : cell === 3 ? 1.18 : 1),
        flow: (rng() - 0.5) * (cell === 3 ? 0.34 : 0.22) + (leg ? 0 : -0.16 * sideA * dors * (1 - smoothstep(34, 44, ss))),
        lift: (leg ? 0.07 : LIFT(ss) + 0.16 * smoothstep(0.55, 0.9, Math.abs(sideA)) * smoothstep(26, 31, ss) * (1 - smoothstep(35, 40, ss))) * lerp(0.75, 1.35, rng()),
        rnd: rng(), cell, vrow: rng() < 0.5 ? 0 : 1, x: p.x, y: p.y, z: p.z, leg, dors, sideA,
      });
    }
    row++;
    return maxM;
  };
  for (let s = N_BODY - 2.6; s > 0.4;) {
    const L = LEN(s) / 1000, W = WID(s) / 1000;
    const m = pushRow(s, L, W, PACK(s), false);
    s -= (L * GAP(s)) / m;
  }
  for (let l = 0; l < 2; l++) {
    const base = N_BODY + l * N_LEG;
    for (let s = base + N_LEG - 1.4; s > base + 1.0;) {
      const t = (s - base) / (N_LEG - 1);
      const m = pushRow(s, lerp(0.0095, 0.018, t), lerp(0.0055, 0.0115, t), 0.6, true);
      s -= (lerp(0.0095, 0.018, t) * 0.34) / m;
    }
  }
  // 随机打散，远处只画前一部分也能均匀覆盖
  const sh = seeded(77);
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(sh() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  LAYOUT = out;
  return out;
}

const _hp = V3();
function headPoint(ref, head, i0, f, th, s) {
  // 头部局部坐标（未旋转）下的体表点
  const A = head[i0], B = head[i0 + 1];
  const C = _hp.copy(A.C).lerp(B.C, f);
  const R = ref.rest.R, j = Math.floor((th / TAU) * N_THETA) % N_THETA;
  const r = lerp(R[(H + i0) * N_THETA + j], R[(H + i0 + 1) * N_THETA + j], f);
  const uy = lerp(A.U.y, B.U.y, f), uz = lerp(A.U.z, B.U.z, f);
  return V3(Math.sin(th) * r, C.y + uy * Math.cos(th) * r, C.z + uz * Math.cos(th) * r);
}

// ---------------------------------------------------------------- 羽区颜色
const _c = new THREE.Color(), _d = new THREE.Color();
const PIED_WHITE = new THREE.Color('#ece9e3');
export function regionColor(col, s, dors, x, y, z, seed, out) {
  if (s >= N_BODY) {
    out.copy(col.belly).lerp(col.breast, 0.3);
    return out;
  }
  const t = s / (N_TORSO - 1);
  // 躯干
  _c.copy(col.belly).lerp(col.breast, smoothstep(0.42, 0.72, t));
  _d.copy(col.back).lerp(col.rump, smoothstep(0.30, 0.22, t) * smoothstep(0.07, 0.13, t) * smoothstep(0.25, 0.6, dors));
  _d.lerp(col.tail, smoothstep(0.10, 0.04, t) * 0.8);
  _c.lerp(_d, smoothstep(-0.12, 0.42, dors));
  _c.lerp(col.tail, smoothstep(0.22, 0.05, t) * smoothstep(0.1, -0.3, dors) * 0.55);
  // 颈：自胸口起逐渐变深
  _c.lerp(col.neck, smoothstep(N_TORSO - 7, N_TORSO + 6, s + dors * 1.5));
  _c.lerp(col.head, smoothstep(H - 5, H + 8, s));
  // 喉部与眼先略浅
  _c.lerp(_d.copy(col.head).multiplyScalar(1.18), smoothstep(H + 12, H + 24, s) * smoothstep(-0.2, -0.8, dors) * 0.6);
  out.copy(_c);
  if (col.pied > 0 && piedMask(x * 4.6, y * 4.6, z * 4.6, seed, s > H - 4 ? col.pied * 0.9 : col.pied)) out.copy(PIED_WHITE);
  return out;
}

const instanced = (geo, name, arr) => geo.setAttribute(name, new THREE.InstancedBufferAttribute(arr, 4));

function featherGrid(cols, rows, v1 = 1) {
  const g = new THREE.PlaneGeometry(2, 1, cols, rows);
  g.translate(0, 0.5, 0);
  if (v1 !== 1) g.scale(1, v1, 1);
  const ig = new THREE.InstancedBufferGeometry();
  ig.setIndex(g.index);
  ig.setAttribute('position', g.attributes.position);
  ig.setAttribute('normal', g.attributes.normal);
  ig.setAttribute('uv', g.attributes.uv);
  return ig;
}

export function buildContour(col, seed) {
  const L = contourLayout();
  const n = L.length, rng = seeded(seed * 131 + 5);
  const A = new Float32Array(n * 4), B = new Float32Array(n * 4), C = new Float32Array(n * 4), D = new Float32Array(n * 4);
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const f = L[i], o = i * 4;
    A.set([f.s, f.th, f.len, f.wid], o);
    B.set([f.flow, f.lift, f.rnd, f.cell], o);
    regionColor(col, f.s, f.dors, f.x, f.y, f.z, seed, c);
    const white = c.r > 0.75;
    const k = lerp(0.965, 1.035, rng());
    // 环境遮蔽：翅膀盖住的体侧、腿间、尾下
    let ao = 1;
    if (!f.leg) {
      const t = f.s / (N_TORSO - 1);
      if (t < 1) {
        ao *= 1 - 0.26 * smoothstep(0.85, 0.2, t) * smoothstep(0.1, -0.9, f.dors) * (t > 0.1 ? 1 : 0.6);
        const underWing = smoothstep(0.35, 0.8, f.sideA < 0 ? -f.sideA : f.sideA) * smoothstep(0.80, 0.66, t);
        ao *= 1 - 0.18 * underWing;
      }
      // 下颌与喉
      if (f.s > H + 3) ao *= 1 - 0.22 * smoothstep(-0.3, -1, f.dors);
    } else ao = 0.8;
    C.set([c.r * k, c.g * k, c.b * k, ao], o);
    // 虹彩：上颈偏绿、下颈与上胸偏紫
    const s = f.s;
    const amt = f.leg || white ? 0 : smoothstep(N_TORSO - 10, N_TORSO + 7, s - f.dors * 1.2 + (rng() - 0.5) * 2) * (1 - smoothstep(H - 3, H + 7, s)) * lerp(0.75, 1, rng());
    const phase = lerp(1.05, 0.02, smoothstep(N_TORSO - 2, N_TORSO + 13, s + f.dors * 1.6)) + (rng() - 0.5) * 0.24;
    D.set([amt * lerp(1, 0.62, clamp(phase, 0, 1)), phase, f.cell === 0 ? 0.5 : 0.25, f.vrow], o);
  }
  const g = featherGrid(2, 4, 0.92);
  instanced(g, 'aA', A); instanced(g, 'aB', B); instanced(g, 'aC', C); instanced(g, 'aD', D);
  g.instanceCount = n;
  g.boundingSphere = new THREE.Sphere(V3(0, 0.02, 0), 0.3);
  g.userData.total = n;
  return g;
}

// 羽毛下的体表网格，position = (s, θ, 0)
export function buildSkin(col, seed) {
  const pos = [], data = [], idx = [];
  const ref = reference(), p = V3(), c = new THREE.Color();
  const NT = 36;
  const add = (from, to, steps, leg) => {
    const base = pos.length / 3;
    for (let i = 0; i <= steps; i++) {
      const s = lerp(from, to, i / steps);
      for (let j = 0; j <= NT; j++) {
        const th = (j / NT) * TAU;
        pos.push(s, th, 0);
        ref.eval(s, th, p);
        regionColor(col, s, Math.cos(th), p.x, p.y, p.z, seed, c);
        data.push(c.r, c.g, c.b, leg ? 0.7 : s > H ? 1.4 : 0.9);
      }
    }
    for (let i = 0; i < steps; i++) for (let j = 0; j < NT; j++) {
      const a = base + i * (NT + 1) + j, b = a + NT + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
  };
  add(0, N_BODY - 1, 76, false);
  add(N_BODY + 1.0, N_BODY + N_LEG - 1, 8, true);
  add(N_BODY + N_LEG + 1.0, N_RINGS - 1, 8, true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length), 3));
  g.setAttribute('aSkin', new THREE.Float32BufferAttribute(data, 4));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(V3(0, 0.02, 0), 0.3);
  return g;
}

// ---------------------------------------------------------------- 收拢翼面（左翼，躯干坐标系）
let WING_TEX = null;
export function wingSurface() {
  if (WING_TEX) return WING_TEX;
  const NU = 96, NV = 48;
  const P = new Float32Array(NU * NV * 3);
  const zs = table([[-0.19, -0.19], [0.06, 0.06]]);
  void zs;
  const T = (rows) => table(rows.slice().reverse().map(([a, b]) => [a, b]));
  const phiTop = T([[0.056, 0.62], [0.02, 0.44], [-0.02, 0.30], [-0.06, 0.20], [-0.10, 0.12], [-0.14, 0.08], [-0.18, 0.06]]);
  const phiBot = T([[0.056, 2.10], [0.02, 2.06], [-0.02, 1.95], [-0.06, 1.78], [-0.10, 1.62], [-0.14, 1.55], [-0.18, 1.5]]);
  const cyT = T([[0.056, 0.004], [0.0, 0.002], [-0.05, 0.005], [-0.08, 0.0105], [-0.11, 0.0155], [-0.14, 0.019], [-0.18, 0.022]]);
  const ex = T([[-0.06, 0.036], [-0.09, 0.0325], [-0.12, 0.0265], [-0.15, 0.0205], [-0.19, 0.0145]]);
  const ey = T([[-0.06, 0.028], [-0.09, 0.0235], [-0.12, 0.0190], [-0.15, 0.0145], [-0.19, 0.0100]]);
  const ray = (cy, z, dx, dy) => {
    if (torsoSDF(0, cy, z) > 0) return 0;
    let a = 0, b = 0.08;
    for (let t = 0.001; t < 0.08; t += 0.001) if (torsoSDF(dx * t, cy + dy * t, z) > 0) { b = t; break; } else a = t;
    for (let i = 0; i < 12; i++) { const m = (a + b) / 2; if (torsoSDF(dx * m, cy + dy * m, z) > 0) b = m; else a = m; }
    return a;
  };
  for (let i = 0; i < NU; i++) {
    const l = lerp(WING_U0, WING_U1, (i + 0.5) / NU);
    const z = 0.054 - l * WING_L;
    for (let j = 0; j < NV; j++) {
      const a = lerp(WING_V0, WING_V1, (j + 0.5) / NV);
      const phi = lerp(phiTop(z), phiBot(z), a);
      const cy = cyT(z), dx = Math.sin(phi), dy = Math.cos(phi);
      const k = smoothstep(-0.052, -0.092, z);
      const re = 1 / Math.hypot(dx / ex(z), dy / ey(z));
      const rt = k < 1 ? ray(cy, z, dx, dy) : 0;
      const ac = clamp(a, 0, 1);
      const out = a < 0 ? -a : a > 1 ? a - 1 : 0;
      const bump = Math.pow(Math.max(0, Math.sin(Math.PI * clamp(ac * 0.92 + 0.05, 0, 1))), 0.55);
      const th = lerp(-0.0025, 0.0014 + 0.0078 * bump, smoothstep(-0.02, 0.27, l)) - out * 0.010;
      const r = lerp(rt + th, re - out * 0.006, k);
      const o = (i * NV + j) * 3;
      P[o] = dx * r; P[o + 1] = cy + dy * r; P[o + 2] = z;
    }
  }
  const S = new Float32Array(P.length);
  for (let pass = 0; pass < 10; pass++) {
    S.set(P);
    for (let i = 1; i < NU - 1; i++) for (let j = 1; j < NV - 1; j++) for (let c = 0; c < 2; c++) {
      const o = (i * NV + j) * 3 + c;
      P[o] = S[o] * 0.4 + (S[o - NV * 3] + S[o + NV * 3] + S[o - 3] + S[o + 3]) * 0.15;
    }
  }
  const N = new Float32Array(P.length), u = V3(), v = V3();
  const at = (i, j, t) => { const o = (clamp(i, 0, NU - 1) * NV + clamp(j, 0, NV - 1)) * 3; return t.set(P[o], P[o + 1], P[o + 2]); };
  const q = V3();
  for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) {
    at(i + 1, j, u).sub(at(i - 1, j, q)); at(i, j + 1, v).sub(at(i, j - 1, q));
    v.cross(u).normalize();
    N.set([v.x, v.y, v.z], (i * NV + j) * 3);
  }
  const mk = (F) => {
    const h = new Uint16Array(NU * NV * 4);
    for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) for (let c = 0; c < 4; c++) h[(j * NU + i) * 4 + c] = THREE.DataUtils.toHalfFloat(c < 3 ? F[(i * NV + j) * 3 + c] : 1);
    const t = new THREE.DataTexture(h, NU, NV, THREE.RGBAFormat, THREE.HalfFloatType);
    t.magFilter = t.minFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  };
  WING_TEX = { pos: mk(P), nrm: mk(N) };
  return WING_TEX;
}

// ---------------------------------------------------------------- 翼骨（展开时，翼平面内的绝对偏航角；+ 向后）
export const WING_BONES = {
  HUM: 0.045, ULNA: 0.053, HAND: 0.058,
  ext: [0.45, -0.30, 0.12],
  fold: [1.36, -1.22, 1.46],
};

function wingFeathers(col, side, rng, seed) {
  const { HUM, ULNA, HAND, ext } = WING_BONES;
  const E = { x: HUM * Math.cos(ext[0]), z: -HUM * Math.sin(ext[0]) };
  const Wr = { x: E.x + ULNA * Math.cos(ext[1]), z: E.z - ULNA * Math.sin(ext[1]) };
  const O = [{ x: 0, z: 0 }, E, Wr];
  const list = [];
  // 翼平面坐标 → 骨骼局部坐标
  const toBone = (x, z, force = -1) => {
    const b = force >= 0 ? force : x > Wr.x ? 2 : x > E.x ? 1 : 0;
    const dx = x - O[b].x, dz = z - O[b].z, c = Math.cos(ext[b]), s = Math.sin(ext[b]);
    return { b, x: dx * c - dz * s, z: dx * s + dz * c };
  };
  const boneZ = (x) => (x > Wr.x ? Wr.z - (x - Wr.x) * Math.tan(ext[2]) : x > E.x ? E.z - (x - E.x) * Math.tan(ext[1]) : -x * Math.tan(ext[0]));
  const leadZ = (x) => 0.0055 * Math.sin(Math.PI * clamp(x / Wr.x, 0, 1)) + lerp(0.004, Wr.z + 0.006, clamp(x / Wr.x, 0, 1));
  const shield = col.shield, flight = col.flight, bar = col.bar;
  const isChecker = col.checker > 0;
  const c1 = new THREE.Color();
  const add = (o) => {
    const p = o.b2 ?? toBone(o.x, o.z, o.bone);
    let base = o.color, pat = o.pat ?? o.color, pid = o.pid ?? 0;
    if (col.pied > 0) {
      const w = piedMask(o.l * 0.95, o.a * 0.36, side * 0.3, seed + 3, col.pied) || (o.remex && rng() < col.pied * 0.3);
      if (w) { base = PIED_WHITE; pat = PIED_WHITE; pid = 0; }
    }
    const k = lerp(0.95, 1.05, rng());
    list.push({
      A: [o.l, o.a, o.d ?? 0, o.h], B: [p.x, o.y, p.z, p.b + (side < 0 ? 3 : 0)],
      C: [o.al, o.pitch ?? 0, o.roll ?? 0, o.fs ?? 1], D: [o.L, o.W, o.asym ?? 0.5, o.cell],
      E: [base.r * k, base.g * k, base.b * k, side], F: [pat.r, pat.g, pat.b, pid],
      G: [o.b0 ?? 0.5, o.b1 ?? 1, rng(), o.mode ?? 0],
    });
  };
  const jit = (v) => (rng() - 0.5) * v;

  // ---- 初级飞羽 P1–P10 ----
  const pL = [0.108, 0.114, 0.121, 0.129, 0.138, 0.148, 0.158, 0.167, 0.171, 0.160];
  const pT = [0.665, 0.695, 0.735, 0.785, 0.835, 0.890, 0.945, 0.995, 1.035, 1.030];
  for (let i = 0; i < 10; i++) {
    const t = i / 9, L = pL[i] * 1.05;
    const r = toBone(Wr.x + 0.001, 0, 2);
    void r;
    const a0 = lerp(0.70, 0.96, t), a1 = lerp(0.52, 0.80, t);
    add({
      remex: 1, b2: { b: 2, x: HAND * Math.pow(t, 0.72), z: -0.002 }, x: 0, z: 0, y: -0.0008 - i * 0.00055,
      l: pT[i] - (L * 0.97) / WING_L, a: a0, d: ((a1 - a0) * WING_A) / L, h: -0.0004 - t * 0.0016,
      L, W: lerp(0.0265, 0.0200, t), asym: lerp(0.40, 0.22, t), cell: 1,
      al: lerp(0.10, 1.32, Math.pow(t, 1.12)), pitch: 0.0,
      color: c1.copy(shield).lerp(flight, 0.45 + 0.45 * t).clone(), pat: flight.clone().multiplyScalar(0.62), pid: 0, b0: 0.35, b1: 0.95,
    });
  }
  // ---- 次级飞羽 S1–S10 + 三级飞羽 ----
  const nS = 13;
  for (let i = 0; i < nS; i++) {
    const t = i / (nS - 1), ter = i >= 9;
    const x = lerp(Wr.x - 0.002, 0.013, t);
    const L = lerp(0.092, 0.082, t);
    const tip = 0.575 + 0.145 * Math.pow(t, 0.9);
    const dark = lerp(0.55, 0.12, t);
    add({
      remex: 1, x, z: boneZ(x) - 0.002, y: -0.0002 + i * 0.00022, l: tip - (L * 0.965) / WING_L, a: lerp(0.93, 0.07, Math.pow(t, 0.92)), d: jit(0.03) - 0.02,
      h: 0.0004 + i * 0.00022, L, W: ter ? 0.0270 : 0.0235, asym: ter ? 0.48 : 0.36, cell: 1, al: lerp(0.05, -0.10, t),
      color: c1.copy(shield).lerp(flight, dark * 0.35).clone(), pat: bar, pid: 1, b0: lerp(0.60, 0.65, t), b1: lerp(0.90, 0.83, t),
    });
  }
  // ---- 大覆羽 ----
  for (let i = 0; i < nS; i++) {
    const t = i / (nS - 1), x = lerp(Wr.x - 0.003, 0.012, t), L = lerp(0.052, 0.056, t);
    const tip = 0.350 + 0.150 * t;
    add({
      x, z: boneZ(x) + 0.003, y: 0.0024 + i * 0.0001, l: tip - (L * 0.93) / WING_L, a: lerp(0.95, 0.08, Math.pow(t, 0.95)) + jit(0.02), d: jit(0.06),
      h: 0.0022 + i * 0.00012, L, W: 0.0215, cell: 0, al: lerp(0.06, -0.06, t), pitch: -0.035,
      color: shield, pat: bar, pid: isChecker && t > 0.35 && rng() < 0.6 ? 2 : 1, b0: 0.50, b1: 0.80,
    });
  }
  // ---- 中覆羽 ----
  for (let i = 0; i < nS; i++) {
    const t = (i + 0.5) / nS, x = lerp(Wr.x - 0.002, 0.010, t), L = 0.036;
    add({
      x, z: boneZ(x) + lerp(0.007, 0.016, Math.sin(Math.PI * t)), y: 0.0046, l: 0.255 + 0.140 * t - (L * 0.93) / WING_L, a: lerp(0.97, 0.10, t) + jit(0.025), d: jit(0.1),
      h: 0.0036 + jit(0.0003), L, W: 0.0190, cell: 0, al: jit(0.08), pitch: -0.07,
      color: shield, pat: bar, pid: isChecker ? 2 : 0, b0: 0.5, b1: 2,
    });
  }
  // ---- 小覆羽 ----
  const rows = 7;
  for (let r = 0; r < rows; r++) {
    const rr = r / (rows - 1), n = 13;
    for (let i = 0; i < n; i++) {
      const t = clamp((i + 0.5 + (r % 2) * 0.5 - 0.25 + jit(0.35)) / n, 0, 1);
      const x = lerp(Wr.x + 0.001, 0.008, t), L = lerp(0.0175, 0.0245, rr);
      const a = lerp(1.02, 0.10, t);
      const round = 0.075 * Math.pow(Math.abs(2 * a - 0.95), 3);
      const zl = leadZ(x), zb = boneZ(x) + lerp(0.009, 0.020, Math.sin(Math.PI * t));
      add({
        x, z: lerp(zl, Math.min(zb, zl), Math.pow(rr, 0.9)), y: lerp(0.0035, 0.0062, Math.sin(Math.PI * Math.min(1, rr + 0.25))), a: a + jit(0.03),
        l: lerp(0.020, 0.215, rr) + 0.125 * t * lerp(0.35, 1, rr) + round * (1 - rr) + jit(0.012) - (L * 0.93) / WING_L * 0.6, d: jit(0.16) + (a > 0.6 ? 0.10 * (1 - rr) : 0),
        h: 0.0046 + (rows - r) * 0.00018, L, W: lerp(0.0135, 0.0165, rr), cell: 0, al: jit(0.14), pitch: -0.10,
        color: shield, pat: bar, pid: isChecker ? 2 : 0, b0: 0.5, b1: 2,
      });
    }
  }
  // ---- 初级覆羽、手部小覆羽、小翼羽 ----
  for (let i = 0; i < 10; i++) {
    const t = i / 9, L = lerp(0.045, 0.040, t);
    add({
      b2: { b: 2, x: HAND * Math.pow(t, 0.8) * 0.97, z: 0.0015 }, x: 0, z: 0, y: 0.0016 - i * 0.0001, l: 0.40 + t * 0.03 - (L * 0.93) / WING_L, a: lerp(0.84, 1.02, t), d: -0.06, h: 0.0006,
      L, W: 0.0165, asym: 0.42, cell: 0, al: lerp(0.12, 1.22, Math.pow(t, 1.1)), pitch: -0.03,
      color: c1.copy(shield).lerp(flight, 0.35 + 0.3 * t).clone(), pid: 0, b1: 2,
    });
  }
  for (let r = 0; r < 2; r++) for (let i = 0; i < 9; i++) {
    const t = (i + 0.5 * r) / 9;
    add({
      b2: { b: 2, x: HAND * t * 0.95, z: lerp(0.008, 0.004, r) - t * 0.002 }, x: 0, z: 0, y: 0.0032 - r * 0.0005, l: 0.03 + r * 0.08 + t * 0.10, a: 1.0 + 0.03 * t, d: -0.1, h: 0.0022,
      L: 0.020, W: 0.0125, cell: 0, al: lerp(0.15, 1.05, t), pitch: -0.10, fs: 0.8, color: shield, pid: 0, b1: 2,
    });
  }
  for (let i = 0; i < 3; i++) {
    add({
      b2: { b: 2, x: 0.004 + i * 0.003, z: 0.005 }, x: 0, z: 0, y: 0.0042 - i * 0.0005, l: 0.20 + i * 0.02, a: 1.0, d: -0.12, h: 0.0014,
      L: 0.034 - i * 0.005, W: 0.0105, asym: 0.3, cell: 1, al: 1.18 - i * 0.16, pitch: 0.02, color: c1.copy(flight).lerp(shield, 0.25).clone(), pid: 0, b1: 2,
    });
  }
  // ---- 肩羽：始终贴在背上 ----
  const sc = c1.copy(col.back).lerp(shield, 0.55).clone();
  for (let r = 0; r < 5; r++) for (let i = 0; i < 4; i++) {
    const L = lerp(0.028, 0.050, r / 4);
    add({
      x: 0.01, z: 0, y: 0.004, bone: 0, l: 0.035 + r * 0.062 + i * 0.010 + jit(0.015), a: -0.20 + i * 0.125 + (r % 2) * 0.05 + jit(0.03), d: 0.05 + jit(0.1), h: lerp(0.0008, 0.0062, smoothstep(-0.24, 0.12, -0.20 + i * 0.125)) - r * 0.0003 + jit(0.0002),
      L, W: lerp(0.0185, 0.0255, r / 4), cell: 0, al: 0, mode: 1, color: sc, pat: bar, pid: isChecker ? 2 : 0, b1: 2,
    });
  }
  // ---- 翼下覆羽（朝下；收拢时缩进翼内）----
  const under = c1.copy(col.down).clone();
  for (let r = 0; r < 4; r++) for (let i = 0; i < 12; i++) {
    const t = (i + (r % 2) * 0.5) / 12, x = lerp(Wr.x, 0.006, t), L = [0.022, 0.026, 0.032, 0.046][r];
    const zl = leadZ(x), zb = boneZ(x);
    add({
      x, z: lerp(zl - 0.002, zb, r / 3), y: -0.0042 - (3 - r) * 0.0006, l: 0.3, a: 0.5, h: -0.004, L, W: 0.0195, cell: 0, al: jit(0.08), pitch: 0.0, roll: Math.PI, fs: 0.05, color: under, b1: 2,
    });
  }
  for (let r = 0; r < 2; r++) for (let i = 0; i < 9; i++) {
    const t = i / 8;
    add({
      b2: { b: 2, x: HAND * t * 0.96, z: 0.005 - r * 0.004 }, x: 0, z: 0, y: -0.0060 + r * 0.0008 - t * 0.0035, l: 0.3, a: 0.6, h: -0.004, L: r ? 0.042 : 0.024, W: 0.0165, cell: 0,
      al: lerp(0.12, 1.18, t), pitch: 0.0, roll: Math.PI, fs: 0.05, color: under, b1: 2,
    });
  }
  return list;
}

function tailFeathers(col, rng, seed) {
  const list = [];
  const add = (o) => list.push({
    A: [0, 0, 0, 0], B: [o.x, o.y, o.z, 6], C: [o.al, o.pitch ?? 0, o.roll ?? 0, 1], D: [o.L, o.W, o.asym ?? 0.5, o.cell],
    E: [o.color.r, o.color.g, o.color.b, 1], F: [(o.pat ?? o.color).r, (o.pat ?? o.color).g, (o.pat ?? o.color).b, o.pid ?? 0], G: [o.b0 ?? 0.5, o.b1 ?? 2, rng(), 2],
  });
  const plain = col.tail.clone().lerp(col.tailBand, 0.02);
  for (let i = 0; i < 12; i++) {
    const c = (i - 5.5) / 5.5, e = Math.abs(c);
    const outer = e > 0.95;
    const wh = col.pied > 0 && rng() < col.pied * 0.5;
    add({
      x: c * 0.0115, y: -e * e * 0.0075, z: 0.004, al: c, roll: -c * 0.42, L: 0.122 - 0.006 * e * e, W: 0.0285, asym: 0.5 + c * 0.16 * (c > 0 ? -1 : -1) * 1, cell: 1,
      color: wh ? PIED_WHITE : plain, pat: wh ? PIED_WHITE : col.tailBand, pid: outer && !wh ? (c > 0 ? 3 : 4) : 1, b0: 0.735, b1: 0.955,
    });
  }
  for (const [n, L, y, z, k] of [[8, 0.066, 0.0032, 0.010, 0.55], [7, 0.050, 0.0056, 0.018, 0.48], [6, 0.038, 0.0078, 0.024, 0.40]]) {
    for (let i = 0; i < n; i++) {
      const c = (i / (n - 1)) * 2 - 1;
      add({ x: c * 0.0125, y: y - Math.abs(c) * 0.0045, z, al: c * k, pitch: -0.05, L, W: 0.0245, cell: 0, color: col.back.clone().lerp(col.tail, 0.7), roll: -c * 0.35 });
    }
  }
  for (const [n, L, y, z, k] of [[7, 0.078, -0.0048, 0.012, 0.42], [7, 0.060, -0.0072, 0.020, 0.40], [6, 0.044, -0.0096, 0.026, 0.36]]) {
    for (let i = 0; i < n; i++) {
      const c = (i / (n - 1)) * 2 - 1;
      add({ x: c * 0.0115, y: y + Math.abs(c) * 0.004, z, al: c * k, pitch: 0.05, L, W: 0.0245, cell: 0, color: col.tail.clone().lerp(col.belly, 0.45), roll: Math.PI + c * 0.35 });
    }
  }
  void seed;
  return list;
}

export function buildFlight(col, seed) {
  const rng = seeded(seed * 977 + 3);
  const list = [...wingFeathers(col, 1, rng, seed), ...wingFeathers(col, -1, rng, seed), ...tailFeathers(col, rng, seed)];
  const g = featherGrid(4, 10);
  for (const k of ['A', 'B', 'C', 'D', 'E', 'F', 'G']) {
    const arr = new Float32Array(list.length * 4);
    list.forEach((f, i) => arr.set(f[k], i * 4));
    instanced(g, 'f' + k, arr);
  }
  g.instanceCount = list.length;
  g.boundingSphere = new THREE.Sphere(V3(0, 0.02, 0), 0.6);
  return g;
}

void N_NECK;
