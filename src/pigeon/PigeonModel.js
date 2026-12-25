import * as THREE from 'three';
import { resolveMorph } from './Plumage.js';
import { RigidBatch } from './RigidBatch.js';
import { BodyRings, headSDF, EYE, BILL_BASE, BILL_DIR } from './BodySurface.js';
import { makeFeatherMaterials } from './FeatherMaterial.js';
import { buildContour, buildSkin, buildFlight, wingSurface, WING_BONES } from './FeatherLayout.js';
import {
  upperBill, lowerBill, cere, eyeRing, eyeball, irisTexture, scaleTextures, gritTexture, tarsus, phalanx, claw, BILL_LEN,
} from './HardParts.js';
import { clamp, lerp, smoothstep, seeded } from '../utils/math.js';

// =====================================================================================
//  鸽子（原鸽 Columba livia）程序化三维模型
//  单位：米。坐标：鸽子面朝 +Z，+Y 向上，+X 为鸽子的左侧。
//  主要尺寸：体长约 32 cm，翼展约 66 cm，跗跖约 3 cm，喙约 1.8 cm。
//
//  组成：
//   · 体表曲面（BodySurface）：尾基到头是一张连续曲面，颈部每帧重建
//   · 体羽 / 翼羽 / 尾羽（FeatherLayout + FeatherMaterial）：每片都是真实几何，由 GPU 摆放
//   · 喙、蜡膜、眼、腿脚（HardParts）：刚性零件，RigidBatch 合批
// =====================================================================================

const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const C = (hex) => new THREE.Color(hex);
const _v1 = V3(), _v2 = V3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _qTmp = new THREE.Quaternion(), _q3 = new THREE.Quaternion();
const _up = V3(0, 1, 0), _right = V3(1, 0, 0), _fwd = V3(0, 0, 1);
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4();
const ONE = V3(1, 1, 1);

let SHARED = null;
function sharedMaterials() {
  if (SHARED) return SHARED;
  const sc = scaleTextures(), grit = gritTexture();
  SHARED = {
    skin: new THREE.MeshStandardMaterial({ vertexColors: true, map: sc.map, bumpMap: sc.bump, bumpScale: 1.6, roughness: 0.58 }),
    hard: new THREE.MeshPhysicalMaterial({ vertexColors: true, roughness: 0.46, clearcoat: 0.25, clearcoatRoughness: 0.35 }),
    soft: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, bumpMap: grit, bumpScale: 0.35 }),
  };
  return SHARED;
}

const SHOULDER = V3(0.0225, 0.0245, 0.041);
const TIB = 0.046, TAR = 0.031;

export class PigeonModel {
  constructor({ morph = 'blueBar', sex = 'male', seed = 1, size = 1 } = {}) {
    this.seed = seed;
    this.rng = seeded(seed * 7919 + 13);
    this.colors = resolveMorph(morph);
    this.sex = sex;
    this.size = size;
    const mats = sharedMaterials();

    this.root = new THREE.Group();      // 地面位置 + 朝向（由实体控制）
    this.root.name = 'pigeon';
    this.body = new THREE.Group();      // 躯干：高度、俯仰、侧滚
    this.body.rotation.order = 'YXZ';
    this.root.add(this.body);
    this.root.scale.setScalar(size);

    this.skinBatch = new RigidBatch(mats.skin, 'legs');
    this.hardBatch = new RigidBatch(mats.hard, 'keratin');
    this.softBatch = new RigidBatch(mats.soft, 'bare-skin');

    this.neckPuff = 0;
    this.cropInflate = 0;
    this.neckSwallow = 0;
    this._fluff = 0;
    this._breath = 0;

    this._buildPlumage();
    this._buildHead();
    this.wings = [this._buildArm(1), this._buildArm(-1)];
    this.legs = [this._buildLeg(1), this._buildLeg(-1)];

    this.skinBatch.build(this.body, { radius: 0.4 });
    this.hardBatch.build(this.body, { radius: 0.4 });
    this.softBatch.build(this.body, { radius: 0.4 });

    this._invBody = new THREE.Matrix4();
    this.setWing(0, { fold: 1 });
    this.setWing(1, { fold: 1 });
    this.setTail({});
  }

  // =================================================================== 羽衣
  _buildPlumage() {
    const col = this.colors;
    this.rings = new BodyRings();
    const base = { uRings: { value: this.rings.tex }, uRad: { value: this.rings.rest.radTex } };
    this.uFluff = { value: 0 };
    this.uLod = { value: 1 };
    this.uIrid = { value: col.iridescence * (this.sex === 'male' ? 1 : 0.8) };

    const ws = wingSurface();
    this.uB = { value: Array.from({ length: 7 }, () => new THREE.Matrix4()) };
    this.uYaw = { value: new Array(7).fill(0) };
    this.uW = { value: [new THREE.Vector4(1, 1, 1, 0), new THREE.Vector4(1, 1, 1, 0)] };
    this.uFoldM = { value: [new THREE.Matrix4(), new THREE.Matrix4()] };
    this.uTail = { value: 0.1 };

    const add = (geo, { mat, depth }, name) => {
      const m = new THREE.Mesh(geo, mat);
      m.name = name;
      m.castShadow = true;
      m.receiveShadow = true;
      if (depth) m.customDepthMaterial = depth;
      this.body.add(m);
      return m;
    };
    this.contourMesh = add(buildContour(col, this.seed), makeFeatherMaterials('contour', { ...base, uFluff: this.uFluff, uLod: this.uLod, uIrid: this.uIrid }), 'contour');
    this.skinMesh = add(buildSkin(col, this.seed), makeFeatherMaterials('skin', base), 'skin');
    this.skinMesh.castShadow = false;
    this.flightMesh = add(buildFlight(col, this.seed), makeFeatherMaterials('flight', {
      uWingP: { value: ws.pos }, uWingN: { value: ws.nrm }, uB: this.uB, uYaw: this.uYaw, uW: this.uW, uFoldM: this.uFoldM, uTail: this.uTail,
    }), 'flight');
    // 按屏幕距离自动减少体羽数量（余下的羽片相应加宽）
    const g = this.contourMesh.geometry;
    this.contourMesh.onBeforeRender = (r, s, cam) => {
      const d = _v2.setFromMatrixPosition(this.contourMesh.matrixWorld).distanceTo(_v1.setFromMatrixPosition(cam.matrixWorld)) * (cam.fov ? cam.fov / 42 : 1);
      const k = d < 1.2 ? 1 : clamp(1.2 / d, 0.12, 1);
      g.instanceCount = Math.floor(g.userData.total * k);
      this.uLod.value = Math.min(2.2, 1 / Math.sqrt(k));
    };
  }

  // =================================================================== 头
  _buildHead() {
    const col = this.colors, light = col.key === 'white' || col.key === 'red';
    this.head = new THREE.Group();        // 头的枢轴（颈部连接点，位于后脑下方）
    this.head.rotation.order = 'YXZ';
    this.body.add(this.head);

    // ---- 喙 ----
    this.beak = new THREE.Object3D();
    this.beak.position.copy(BILL_BASE);
    this.beak.rotation.x = Math.atan2(-BILL_DIR.y, BILL_DIR.z) + 0.05;
    this.head.add(this.beak);
    const horn = C('#8d8782'), pink = C('#b98a7e');
    this.hardBatch.add(this.beak, upperBill(), (x, y, z) => {
      const c = col.beak.clone();
      c.lerp(horn, smoothstep(0.011, 0.017, z) * 0.35 + smoothstep(0.0012, -0.0006, y) * 0.18);
      return c.lerp(pink, smoothstep(0.003, -0.003, z) * 0.35);
    });
    this.lowerJaw = new THREE.Object3D();
    this.lowerJaw.position.set(0, -0.0004, -0.001);
    this.beak.add(this.lowerJaw);
    this.hardBatch.add(this.lowerJaw, lowerBill(), (x, y, z) => col.beak.clone().multiplyScalar(1.12).lerp(horn, smoothstep(0.009, 0.015, z) * 0.35).lerp(pink, smoothstep(0.004, -0.003, z) * 0.35));
    // 蜡膜
    this.cereNode = new THREE.Object3D();
    this.cereNode.position.set(0, 0.0002, 0.0004);
    const cs = this.sex === 'male' ? 0.94 : 0.82;
    this.cereNode.scale.set(cs, cs * 0.86, cs * 1.04);
    this.beak.add(this.cereNode);
    this.softBatch.add(this.cereNode, cere(), (x, y, z) => {
      const g = col.cere.clone().multiplyScalar(0.50);
      const groove = Math.exp(-((x / 0.0005) ** 2)) * smoothstep(0.003, 0.0045, y);
      g.multiplyScalar(1 - 0.35 * groove - 0.25 * smoothstep(0.0018, 0.0002, y));
      return g.lerp(col.beak, smoothstep(0.0054, 0.0068, z) * 0.45);
    });
    for (const s of [1, -1]) {
      const n = new THREE.Object3D();
      n.position.set(s * 0.00295, 0.0011, 0.0046);
      n.rotation.set(0.16, s * -0.12, 0);
      this.beak.add(n);
      this.softBatch.add(n, new THREE.SphereGeometry(1, 10, 8).scale(0.0005, 0.00042, 0.0019), C('#120e0d'));
    }

    // ---- 眼 ----
    this.eyes = [];
    this.lids = [];
    const R = 0.0044, irisR = 0.00345;
    this.eyeMaterial = new THREE.MeshPhysicalMaterial({
      map: irisTexture(col.key === 'white' ? 'bull' : col.key === 'red' ? 'pearl' : 'orange'),
      roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.2,
    });
    const eyeGeo = eyeball(R, irisR);
    const orbit = light ? C('#c99d92') : C('#6d6c71');
    for (const s of [1, -1]) {
      // 沿眼轴求头面交点
      const o = V3(0, EYE.y - EYE.dir.y * 0.008, EYE.z - EYE.dir.z * 0.008);
      let t = 0.004;
      while (t < 0.02 && headSDF(o.x + EYE.dir.x * t, o.y + EYE.dir.y * t, o.z + EYE.dir.z * t) < 0) t += 0.0001;
      const dir = V3(s * EYE.dir.x, EYE.dir.y, EYE.dir.z);
      const e = new THREE.Object3D();
      e.position.set(s * (o.x + EYE.dir.x * t), o.y + EYE.dir.y * t, o.z + EYE.dir.z * t).addScaledVector(dir, 0.0012 - R);
      e.quaternion.setFromUnitVectors(_fwd, dir);
      this.head.add(e);
      const eye = new THREE.Mesh(eyeGeo, this.eyeMaterial);
      eye.castShadow = false;
      eye.receiveShadow = true;
      e.add(eye);
      const ring = new THREE.Object3D();
      ring.position.z = R - 0.0012;
      e.add(ring);
      this.softBatch.add(ring, eyeRing(0.00305, 0.0058), (x, y) => {
        const r = Math.hypot(x, y);
        return orbit.clone().multiplyScalar(lerp(0.42, 1.0, smoothstep(0.0030, 0.0038, r)) * (0.88 + 0.16 * Math.sin(r * 11000))).lerp(col.head, smoothstep(0.0047, 0.0056, r) * 0.8);
      });
      // 眼睑：上半球壳，绕 X 轴旋转合上
      const lid = new THREE.Object3D();
      e.add(lid);
      this.softBatch.add(lid, new THREE.SphereGeometry(R * 1.035, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), orbit.clone().lerp(col.head, 0.4).multiplyScalar(0.95));
      this.eyes.push(e);
      this.lids.push(lid);
    }
    this.setEyelids(0);
  }

  // 幼鸽：颈部几乎没有金属光泽，虹膜偏暗，蜡膜小
  setJuvenile() {
    this.uIrid.value = 0.12;
    this.eyeMaterial.color.set('#8a7468');
    this.cereNode.scale.setScalar(0.72);
  }

  // =================================================================== 翅膀骨骼（羽毛在 GPU 端附着）
  _buildArm(side) {
    // 翼骨外的肌肉与翼膜：展开时给翼前缘以厚度
    const flesh = [];
    const { HUM, ULNA, HAND } = WING_BONES;
    const tint = this.colors.shield.clone().multiplyScalar(0.8);
    for (const [len, r] of [[HUM, 0.0085], [ULNA, 0.0058], [HAND, 0.0036]]) {
      const n = new THREE.Object3D();
      n.matrixAutoUpdate = false;
      this.body.add(n);
      const g = new THREE.SphereGeometry(1, 14, 10);
      g.scale(len / 2 + r * 0.8, r * 0.62, r);
      g.translate(len / 2, -0.0005, 0.0015);
      this.softBatch.add(n, g, tint);
      flesh.push(n);
    }
    return {
      side, flesh,
      state: { fold: 1, flap: 0, sweep: 0, twist: 0, spread: 1, droop: 0, flex: 0, raise: 0, bend: 0 },
    };
  }

  // fold: 1=收拢 0=展开；flap: 拍动角（弧度，向上为正）；sweep: 后掠修正；twist: 攻角；
  // spread: 初级飞羽张开程度；flex: 上扑时的肘/腕弯曲；raise: 翅膀向上翘起；bend: 飞羽受力弯曲
  setWing(index, params) {
    const w = this.wings[index], s = Object.assign(w.state, params), i0 = index * 3;
    const f = clamp(s.fold, 0, 1), flex = clamp(s.flex, 0, 1);
    const fe = Math.max(f, flex * 0.55);
    const ext = 1 - f;
    const { HUM, ULNA, ext: XE, fold: XF } = WING_BONES;
    const yaw = [0, 1, 2].map((k) => lerp(XE[k], XF[k], fe) + [0.5, 0.2, 0.9][k] * s.sweep * ext);
    // 翼平面在左侧空间中的姿态（右翼由着色器镜像）
    const lift = s.raise + s.flap - s.droop;
    const Q = _q1.setFromAxisAngle(_fwd, lift).multiply(_qTmp.setFromAxisAngle(_right, s.twist * ext));
    const O = _v1.copy(SHOULDER);
    const lens = [HUM, ULNA];
    const bendZ = [0, s.flap * 0.16 * ext - 0.05 * ext, s.flap * 0.22 * ext - 0.08 * ext + s.bend * 0.8 * ext];
    for (let k = 0; k < 3; k++) {
      if (k) Q.multiply(_qTmp.setFromAxisAngle(_fwd, bendZ[k]));
      const M = this.uB.value[i0 + k];
      M.compose(O, Q, ONE);
      this.uYaw.value[i0 + k] = yaw[k];
      // 肌肉节点（躯干空间，右侧镜像）
      const n = w.flesh[k];
      const vis = smoothstep(0.75, 0.35, f);
      n.visible = vis > 0.01;
      if (n.visible) {
        _m.makeRotationY(yaw[k]).premultiply(M).scale(_v2.set(1, vis, vis));
        if (w.side < 0) _m.premultiply(_m2.makeScale(-1, 1, 1));
        n.matrix.copy(_m);
      }
      if (k < 2) O.add(_v2.set(Math.cos(yaw[k]) * lens[k], 0, -Math.sin(yaw[k]) * lens[k]).applyQuaternion(Q));
    }
    this.uW.value[index].set(smoothstep(0.5, 0.97, f), fe, clamp(s.spread, 0, 1.2), s.bend * ext);
    // 收拢翼面整体随抬翼绕肩转动
    const M = this.uFoldM.value[index];
    M.makeTranslation(SHOULDER.x, SHOULDER.y, SHOULDER.z)
      .multiply(_m.makeRotationZ((s.raise - s.droop) * 0.9))
      .multiply(_m2.makeTranslation(-SHOULDER.x, -SHOULDER.y, -SHOULDER.z));
  }

  // =================================================================== 尾
  setTail(params) {
    this.tailState = Object.assign(this.tailState ?? { spread: 0, pitch: 0, yaw: 0 }, params);
    const s = this.tailState;
    this.uTail.value = lerp(0.085, 1.0, clamp(s.spread, 0, 1));
    _q1.setFromEuler(new THREE.Euler(s.pitch - 0.03, s.yaw, 0, 'YXZ'));
    this.uB.value[6].compose(_v1.set(0, 0.0165, -0.100), _q1, ONE);
  }

  // =================================================================== 腿与脚
  _buildLeg(side) {
    const hip = new THREE.Group();
    hip.rotation.order = 'ZXY';
    hip.position.set(side * 0.0180, -0.023, -0.010);
    this.body.add(hip);
    const ankle = new THREE.Group();
    ankle.position.y = -TIB;
    hip.add(ankle);
    // 跗跖：红色，前缘盾鳞
    const tar = new THREE.Object3D();
    tar.rotation.x = Math.PI / 2; // 沿 +Z → 指向 -Y；θ=0（盾鳞）朝前
    ankle.add(tar);
    const white = C('#ffffff');
    this.skinBatch.add(tar, tarsus(TAR), (x, y, z) => white.clone().lerp(C('#c9a9a4'), smoothstep(0.004, 0, z) * 0.35));
    const foot = new THREE.Group();
    foot.position.y = -TAR;
    ankle.add(foot);
    const palm = new THREE.Object3D();
    foot.add(palm);
    this.skinBatch.add(palm, new THREE.SphereGeometry(1, 14, 10).scale(0.0039, 0.0026, 0.0044).translate(0, 0.0004, 0.0006), C('#f0d6d2'));
    // 四趾：三前一后（不等趾足），每趾两段，末端为角质爪。左脚 side=+1，内侧为 -X
    const defs = [
      { yaw: 0.0, len: 0.0325, r: 0.00215 },                // 中趾（第三趾）
      { yaw: -side * 0.50, len: 0.0245, r: 0.0020 },        // 内趾（第二趾）
      { yaw: side * 0.56, len: 0.0265, r: 0.0019 },         // 外趾（第四趾）
      { yaw: Math.PI - side * 0.12, len: 0.0175, r: 0.0019, hallux: true }, // 后趾（第一趾）
    ];
    const toes = [];
    for (const d of defs) {
      const base = new THREE.Group();
      base.rotation.order = 'YXZ';
      base.rotation.y = d.yaw;
      if (d.hallux) base.position.y = 0.0006;
      foot.add(base);
      const l1 = d.len * 0.5, l2 = d.len * 0.5;
      const seg1 = new THREE.Object3D();
      base.add(seg1);
      const toeCol = (x, y) => white.clone().lerp(C('#d8b7a8'), smoothstep(0, -d.r, y) * 0.6);
      const g1 = phalanx(l1, d.r * 1.08, d.r * 0.94, 2);
      scaleUv(g1, 0.42);
      this.skinBatch.add(seg1, g1, toeCol);
      const j = new THREE.Group();
      j.position.z = l1;
      base.add(j);
      const seg2 = new THREE.Object3D();
      j.add(seg2);
      const g2 = phalanx(l2, d.r * 0.95, d.r * 0.72, 2);
      scaleUv(g2, 0.42);
      this.skinBatch.add(seg2, g2, toeCol);
      const cl = new THREE.Object3D();
      cl.position.set(0, 0.0004, l2 - 0.0002);
      j.add(cl);
      this.hardBatch.add(cl, claw(d.hallux ? 0.0062 : 0.0070, 0.00125), (x, y, z) => C('#1d1a19').lerp(C('#5e5551'), smoothstep(0.004, 0.007, z) * 0.5));
      toes.push({ base, j, def: d });
    }
    return { side, hip, ankle, foot, toes, TIB, TAR, curl: 0 };
  }

  // 设置脚趾弯曲（0=平放，1=抓握/收起）
  setToeCurl(index, curl) {
    const leg = this.legs[index];
    leg.curl = curl;
    for (const t of leg.toes) {
      t.base.rotation.x = t.def.hallux ? -0.02 + curl * 0.5 : -0.02 + curl * 0.55;
      t.j.rotation.x = 0.03 + curl * 1.25;
    }
  }

  // 直接设置关节角（飞行收腿等）
  setLegAngles(index, hipPitch, anklePitch, roll = 0) {
    const leg = this.legs[index];
    leg.hip.rotation.set(hipPitch, 0, roll);
    leg.ankle.rotation.set(anklePitch, 0, 0);
  }

  // 两骨 IK：让脚落在 targetWorld 上；yawWorld 为脚掌朝向（世界坐标偏航角）
  solveLegIK(index, targetWorld, yawWorld) {
    const leg = this.legs[index];
    this.body.updateWorldMatrix(true, false);
    const T = _v1.copy(targetWorld);
    this.body.worldToLocal(T);
    const H = leg.hip.position;
    const dx = T.x - H.x, dy = T.y - H.y, dz = T.z - H.z;
    const l1 = leg.TIB, l2 = leg.TAR;
    const len = Math.hypot(dx, dy, dz);
    const roll = Math.asin(clamp(dx / Math.max(len, 1e-5), -0.6, 0.6));
    const D = clamp(Math.sqrt(Math.max(len * len - dx * dx, 1e-8)), Math.abs(l1 - l2) + 1e-4, l1 + l2 - 1e-4);
    const alpha = Math.atan2(dz, -dy);
    const beta = Math.acos(clamp((l1 * l1 + D * D - l2 * l2) / (2 * l1 * D), -1, 1));
    const gamma = Math.acos(clamp((l1 * l1 + l2 * l2 - D * D) / (2 * l1 * l2), -1, 1));
    // 鸟类的“膝”（实为踝关节/跗间关节）向后弯
    leg.hip.rotation.set(-alpha + beta, 0, roll);
    leg.ankle.rotation.set(-(Math.PI - gamma), 0, 0);
    leg.hip.updateWorldMatrix(true, true);
    leg.ankle.getWorldQuaternion(_q1).invert();
    this.root.getWorldQuaternion(_q2);
    _q2.premultiply(_qTmp.setFromAxisAngle(_up, yawWorld - this.root.rotation.y));
    leg.foot.quaternion.copy(_q1.multiply(_q2));
    return len <= l1 + l2 + 0.004;
  }

  // 脚相对水平面取向（不使用 IK 时也让脚掌正对地面）
  levelFoot(index, extraPitch = 0) {
    const leg = this.legs[index];
    leg.hip.updateWorldMatrix(true, true);
    leg.ankle.getWorldQuaternion(_q1).invert();
    this.root.getWorldQuaternion(_q2);
    _q2.multiply(_qTmp.setFromAxisAngle(_right, extraPitch));
    leg.foot.quaternion.copy(_q1.multiply(_q2));
  }

  // =================================================================== 其它
  // 头部俯仰为 pitch 时，喙尖相对头枢轴的偏移（根空间，y 向上、z 向前）
  static billTip(pitch, out = V3()) {
    const a = Math.atan2(-BILL_DIR.y, BILL_DIR.z) + 0.05;
    const y = BILL_BASE.y - 0.0024 * Math.cos(a) - BILL_LEN * Math.sin(a);
    const z = BILL_BASE.z - 0.0024 * Math.sin(a) + BILL_LEN * Math.cos(a);
    return out.set(0, y * Math.cos(pitch) - z * Math.sin(pitch), y * Math.sin(pitch) + z * Math.cos(pitch));
  }

  setEyelids(v, index = -1) {
    // v: 0=睁开, 1=闭合
    for (let i = 0; i < this.lids.length; i++) {
      if (index >= 0 && i !== index) continue;
      this.lids[i].rotation.x = lerp(-1.35, 1.45, clamp(v, 0, 1));
    }
  }

  setBeak(open) {
    this.lowerJaw.rotation.x = clamp(open, 0, 1) * 0.42;
  }

  setFluff(f, breath = 0) {
    // 蓬松：竖起体羽保温（睡眠、寒冷）；breath 为呼吸引起的胸廓起伏
    this._fluff = f;
    this._breath = breath;
    this.uFluff.value = f;
  }

  // 每帧最后调用：更新矩阵、体表环与刚性零件
  finalize() {
    this.root.updateMatrixWorld(true);
    this.rings.update(this.head.position, this.head.quaternion, {
      fluff: this._fluff, breath: this._breath, puff: this.neckPuff, crop: this.cropInflate, swallow: this.neckSwallow,
    });
    for (let i = 0; i < 2; i++) {
      const l = this.legs[i];
      this.rings.updateLeg(i, l.hip.position, _q3.setFromEuler(l.hip.rotation), TIB, this._fluff);
    }
    this.rings.commit();
    this._invBody.copy(this.body.matrixWorld).invert();
    this.skinBatch.update(this._invBody);
    this.hardBatch.update(this._invBody);
    this.softBatch.update(this._invBody);
  }

  setShadows(on) {
    for (const m of [this.contourMesh, this.flightMesh, this.skinBatch.mesh, this.hardBatch.mesh, this.softBatch.mesh]) m.castShadow = on;
  }

  dispose() {
    for (const m of [this.contourMesh, this.skinMesh, this.flightMesh]) {
      m.geometry.dispose(); m.material.dispose(); m.customDepthMaterial?.dispose();
    }
    this.rings.dispose();
    this.skinBatch.dispose();
    this.hardBatch.dispose();
    this.softBatch.dispose();
    this.eyeMaterial.dispose();
  }
}

function scaleUv(g, k) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, uv.getY(i) * k);
}
