import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PigeonModel } from './pigeon/PigeonModel.js';
import { PigeonAnimator } from './pigeon/PigeonAnimator.js';
import { initFeatherAtlas } from './pigeon/FeatherAtlas.js';
import { applyPose, PREEN_SPOTS } from './pigeon/Poses.js';
import { MORPHS } from './pigeon/Plumage.js';
import { LIGHT_PRESETS, PhotoPipeline, applySky, bakeEnvironment, makeSky, detailStone, scatterGrit, stoneTextures } from './render/Studio.js';

// =====================================================================================
//  模型检视页：像拍鸟一样近距离观察单只鸽子的各种姿态与动作
// =====================================================================================
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.getElementById('app').appendChild(renderer.domElement);
initFeatherAtlas(renderer);
const photo = new PhotoPipeline(renderer);

const scene = new THREE.Scene();
const sky = makeSky();
sky.material.uniforms.uBokeh.value = 1;
scene.add(sky);

const camera = new THREE.PerspectiveCamera(20, innerWidth / innerHeight, 0.03, 60);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.autoRotateSpeed = 0.9;
controls.minDistance = 0.16;
controls.maxDistance = 4;
controls.maxPolarAngle = Math.PI * 0.62;

const key = new THREE.DirectionalLight('#ffffff', 3);
key.castShadow = true;
key.shadow.mapSize.set(4096, 4096);
Object.assign(key.shadow.camera, { left: -0.42, right: 0.42, top: 0.42, bottom: -0.42, near: 0.5, far: 5 });
key.shadow.bias = -0.00025;
key.shadow.normalBias = 0.0006;
key.shadow.radius = 2.2;
const rim = new THREE.DirectionalLight('#b9d2ff', 0);
rim.position.set(-1.4, 1.1, -1.7);
scene.add(key, key.target, rim);

// 地面：旧石板，外圈渐隐到远景
const stone = stoneTextures();
for (const t of [stone.map, stone.bump]) t.repeat.set(26, 26);
const ground = new THREE.Mesh(
  new THREE.CircleGeometry(9, 96).rotateX(-Math.PI / 2),
  detailStone(new THREE.MeshStandardMaterial({ map: stone.map, bumpMap: stone.bump, bumpScale: 2.2, roughness: 0.88, color: '#fff3e2' })),
);
ground.receiveShadow = true;
const grit = scatterGrit();
scene.add(ground, grit);
const water = new THREE.Mesh(new THREE.CircleGeometry(0.15, 64).rotateX(-Math.PI / 2), new THREE.MeshPhysicalMaterial({ color: '#2f3a3d', roughness: 0.03, clearcoat: 1, transparent: true, opacity: 0.72 }));
water.position.set(0, 0.004, 0.19);
water.visible = false;
scene.add(water);

let lightKey = 'sun', envRT = null;
function setLight(k) {
  lightKey = k;
  const p = LIGHT_PRESETS[k];
  applySky(sky, p);
  envRT?.dispose();
  envRT = bakeEnvironment(renderer, p);
  scene.environment = envRT.texture;
  scene.environmentIntensity = p.env;
  key.color.set(p.sunColor); key.intensity = p.sunI;
  key.userData.dir = new THREE.Vector3(...p.sun).normalize();
  rim.intensity = p.rim;
  renderer.toneMappingExposure = p.exposure;
  scene.fog = new THREE.Fog(new THREE.Color(p.ground).lerp(new THREE.Color(p.horizon), 0.12).multiplyScalar(0.55 * p.gain), 2.5, 9);
}
setLight('sun');
renderer.domElement.addEventListener('webglcontextrestored', () => setTimeout(() => setLight(lightKey)));

let model = null, anim = null;
let morph = 'blueBar', sex = 'male';
let poseKey = 'stand';
let poseT = 0;

function build() {
  const yaw = model?.root.rotation.y ?? 0;
  if (model) { scene.remove(model.root); model.dispose(); }
  model = new PigeonModel({ morph, sex, seed: 7, size: sex === 'male' ? 1.04 : 0.97 });
  anim = new PigeonAnimator(model);
  anim.groundY = () => 0;
  scene.add(model.root);
  setPose(poseKey);
  model.root.rotation.y = yaw;
  anim.snap();
}

const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

// ---------------------------------------------------------------- 姿态库
const POSE_LIST = {
  stand: {
    label: '站立', note: '静息站姿：身体约 30° 上仰，颈部收短呈 S 形，尾羽略下垂。头部会不时快速转动，用一侧眼睛观察（鸽子单眼视野约 170°）。',
    enter() { applyPose(anim, 'stand'); },
  },
  walk: {
    label: '行走点头', note: '两足交替迈步，脚掌着地不打滑（两骨 IK）。头部先在空间中“定住”，身体前移后再快速前冲——这就是鸽子走路点头的原理。',
    enter() { applyPose(anim, 'walk'); },
    update(t, dt) {
      const r = 0.42, w = 0.3 / r;
      const a = t * w;
      model.root.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
      model.root.rotation.y = -a;
      anim.walkSpeed = 0.3;
      anim.localVel.set(0, 0, 0.3);
      controls.target.lerp(V3(model.root.position.x, 0.13, model.root.position.z), 0.08);
    },
  },
  peck: {
    label: '啄食', note: '低头快速啄击，最后一瞬闭眼并张开喙；食物整粒吞下后沿食道进入嗉囊（可见颈部的吞咽波动）。',
    enter() { applyPose(anim, 'forage'); this.t = 0; },
    update(t, dt) {
      this.t -= dt;
      if (this.t <= 0 && !anim.pecking) {
        this.t = 0.9;
        const g = V3((Math.random() - 0.5) * 0.04, 0.003, 0.115);
        model.root.localToWorld(g);
        anim.peck(g);
        setTimeout(() => (anim.swallow = 1), 380);
      }
    },
  },
  spread: {
    label: '展翅', note: '双翅完全展开（翼展约 65 cm）：外侧 10 枚初级飞羽构成尖形翼尖，内侧为次级飞羽，上方覆盖大、中、小覆羽，腕部前缘有小翼羽。翼下颜色明显较浅。',
    enter() { applyPose(anim, 'stand', { foldL: 0, foldR: 0, raiseL: 0.35, raiseR: 0.35, tailSpread: 1, bodyPitch: -0.45, headPitch: 0.1 }); },
  },
  fly: {
    label: '平飞振翅', note: '平飞时每秒振翅约 6–7 次：下扑时翅膀完全伸展并内旋，上挥时肘、腕弯曲收拢以减小阻力；双脚收向后方，尾羽略张开用于转向。',
    enter() { model.root.position.y = 0.2; anim.legMode = 'air'; anim.set({ bodyPitch: 0.05, bodyHeight: 0.1, head: V3(0, 0.114, 0.106), headPitch: 0.02, tailSpread: 0.2, tailPitch: 0, foldL: 0, foldR: 0 }); anim.startFlap({ freq: 6.5, amp: 0.78, bias: 0.08, flexAmt: 0.45, glide: 0 }); anim.lookAround = false; },
  },
  takeoff: {
    label: '起飞拍翅', note: '起飞时振翅频率更高、幅度更大，翼尖在背部上方相互拍击发出清脆的“啪啪”声；受惊起飞时这声音也是给同伴的警报。',
    enter() { model.root.position.y = 0.12; anim.legMode = 'air'; anim.set({ bodyPitch: -0.6, head: V3(0, 0.150, 0.098), headPitch: 0.1, tailSpread: 0.9, tailPitch: 0.15, foldL: 0, foldR: 0 }); anim.startFlap({ freq: 9, amp: 1.15, bias: 0.15, flexAmt: 0.6, clap: true }); anim.lookAround = false; },
  },
  glide: {
    label: 'V 形滑翔', note: '雄鸽的炫耀飞行：用力拍翅后双翅上举成 V 字形滑翔，尾羽张开。',
    enter() { model.root.position.y = 0.2; anim.legMode = 'air'; anim.set({ bodyPitch: 0.05, head: V3(0, 0.114, 0.106), headPitch: 0.02, tailSpread: 0.75, tailPitch: 0, foldL: 0, foldR: 0, sweep: 0.15 }); anim.startFlap({ freq: 6, amp: 0, bias: 0.5, glide: 1 }); anim.lookAround = false; },
  },
  land: {
    label: '着陆拉平', note: '降落前身体大角度上仰，尾羽完全张开当作减速板，翅膀快速向前扑动，双腿前伸准备着地。',
    enter() { model.root.position.y = 0.12; anim.legMode = 'land'; anim.set({ bodyPitch: -0.95, head: V3(0, 0.158, 0.088), headPitch: 0.35, tailSpread: 1, tailPitch: -0.25, foldL: 0, foldR: 0, sweep: -0.25, spread: 1.1 }); anim.startFlap({ freq: 8.5, amp: 1.05, bias: 0.2, flexAmt: 0.55 }); anim.lookAround = false; },
  },
  court: {
    label: '求偶鞠躬', note: '雄鸽颈羽蓬起、嗉囊充气鼓胀，尾羽展开拖在地上，一边“鞠躬”一边发出咕咕声，还会原地转圈。',
    update(t) {
      const cyc = (t % 1.7) / 1.7;
      const bow = Math.sin(cyc * Math.PI);
      applyPose(anim, 'stand', { neckPuff: 1, crop: 0.8, tailSpread: 0.85, tailPitch: -0.3, fluff: 0.35, bodyPitch: -0.3 + bow * 0.25, head: V3(0, 0.185 - bow * 0.06, 0.08 + bow * 0.02), headPitch: 0.1 + bow * 0.9 });
      anim.lookAround = false;
      if (t % 6 > 4) model.root.rotation.y += 0.05;
    },
  },
  drink: {
    label: '吸吮饮水', note: '把喙插入水中像吸管一样连续吸水，喉部有节奏地抽动，整个过程不需要抬头——这是鸠鸽类特有的饮水方式。',
    enter() { water.visible = true; this.p = 0; },
    update(t, dt) {
      const tip = PigeonModel.billTip(1.22);
      applyPose(anim, 'stand', { bodyPitch: -0.02, bodyHeight: 0.092, head: V3(0, -0.002 - tip.y, 0.118 - tip.z), headPitch: 1.22, tailPitch: 0.05 });
      anim.lookAround = false; anim.headBob = false;
      this.p -= dt;
      if (this.p <= 0) { this.p = 0.55; anim.swallow = 1; }
    },
    exit() { water.visible = false; anim.headBob = true; },
  },
  preen: {
    label: '理羽', note: '用喙依次梳理翼覆羽、胸羽、翼下、背部与飞羽，把散开的羽小钩重新扣合。颈部可以扭转近 180°。',
    enter() { this.i = 0; this.t = 0; },
    update(t, dt) {
      this.t -= dt;
      if (this.t <= 0) {
        const s = PREEN_SPOTS[this.i++ % PREEN_SPOTS.length];
        this.t = 2.2;
        applyPose(anim, 'stand', { fluff: 0.35, head: s.head, headYaw: s.yaw, headPitch: s.pitch, headRoll: s.roll, raiseL: s.raiseL || 0, raiseR: s.raiseR || 0, foldL: s.foldL ?? 1, foldR: s.foldR ?? 1 });
        setNote(`理羽：${s.name}`);
      }
      anim.nibble = 1;
      anim.lookAround = false; anim.headBob = false;
    },
    exit() { anim.nibble = 0; anim.headBob = true; },
  },
  sunbathe: {
    label: '日光浴', note: '侧卧在地上，把朝阳一侧的翅膀高高张开、尾羽展开，眼睛半闭，让阳光照进羽毛之间。',
    enter() { applyPose(anim, 'sit', { bodyHeight: 0.06, bodyRoll: 0.5, fluff: 0.8, raiseL: 0.75, foldL: 0.2, tailSpread: 0.85, head: V3(-0.02, 0.150, 0.062), headRoll: 0.5, lid: 0.6 }); anim.legMode = 'sit'; },
  },
  sleep: {
    label: '睡眠', note: '夜间单脚站立或伏卧，把头缩进蓬松的颈羽与肩羽中，全身羽毛蓬起保温，双眼闭合。',
    enter() { applyPose(anim, 'oneLeg', { lid: 1, fluff: 1 }); anim.legMode = 'oneLeg'; anim.lookAround = false; },
  },
  stretch: {
    label: '伸展', note: '“单侧翼腿伸展”：一侧翅膀连同同侧的腿一起向后伸展，尾羽张开；醒来或长时间休息后常见。',
    update(t) {
      const k = Math.sin(((t % 3) / 3) * Math.PI);
      applyPose(anim, 'stand', { raiseL: -0.25 * k, foldL: 1 - 0.9 * k, sweep: 0.5 * k, tailSpread: 0.7 * k, bodyRoll: 0.08 * k });
    },
  },
};

function setNote(text) {
  document.getElementById('pose-note').textContent = text;
}

function setPose(key) {
  const prev = POSE_LIST[poseKey];
  prev?.exit?.call(prev);
  poseKey = key;
  poseT = 0;
  // 复位
  anim.reset();
  anim.stopFlap();
  anim.legMode = 'ground';
  anim.lookAround = true;
  anim.headBob = true;
  anim.nibble = 0;
  anim.walkSpeed = 0;
  anim.localVel.set(0, 0, 0);
  model.root.position.set(0, 0, 0);
  model.root.rotation.y = 0;
  if (prev && prev !== POSE_LIST[key]) setView(['fly', 'glide', 'takeoff', 'land', 'spread'].includes(key) ? 'wide' : 'body');
  const P = POSE_LIST[key];
  P.enter?.call(P);
  setNote(P.note);
  for (const b of document.querySelectorAll('#poses button')) b.classList.toggle('on', b.dataset.k === key);
}

// ---------------------------------------------------------------- UI
const posesEl = document.getElementById('poses');
for (const [k, v] of Object.entries(POSE_LIST)) {
  const b = document.createElement('button');
  b.textContent = v.label;
  b.dataset.k = k;
  b.onclick = () => setPose(k);
  posesEl.appendChild(b);
}
const morphsEl = document.getElementById('morphs');
for (const [k, v] of Object.entries(MORPHS)) {
  const b = document.createElement('button');
  b.textContent = v.label.replace(/（.*?）/, '');
  b.title = v.label;
  b.dataset.k = k;
  b.classList.toggle('on', k === morph);
  b.onclick = () => {
    morph = k;
    for (const o of morphsEl.children) o.classList.toggle('on', o === b);
    build();
  };
  morphsEl.appendChild(b);
}
const sexEl = document.getElementById('sexes');
for (const [k, label] of [['male', '♂ 雄鸽'], ['female', '♀ 雌鸽']]) {
  const b = document.createElement('button');
  b.textContent = label;
  b.classList.toggle('on', k === sex);
  b.onclick = () => {
    sex = k;
    for (const o of sexEl.children) o.classList.toggle('on', o === b);
    build();
  };
  sexEl.appendChild(b);
}
// ---- 镜头 ----
const VIEWS = {
  body: { label: '全身', pos: [1.02, 0.17, 0.52], at: [0, 0.112, -0.012], fov: 20 },
  head: { label: '头部', pos: [0.40, 0.215, 0.17], at: [0, 0.188, 0.082], fov: 18 },
  wing: { label: '翼羽', pos: [0.52, 0.20, -0.12], at: [0.02, 0.115, -0.03], fov: 20 },
  foot: { label: '脚', pos: [0.36, 0.055, 0.30], at: [0, 0.022, 0.015], fov: 18 },
  front: { label: '正面', pos: [0.18, 0.15, 1.15], at: [0, 0.115, 0], fov: 19 },
  back: { label: '背面', pos: [0.35, 0.55, -1.0], at: [0, 0.11, -0.04], fov: 20 },
  wide: { label: '展翅', pos: [1.05, 0.62, -1.35], at: [0, 0.13, -0.02], fov: 26 },
};
let viewKey = 'body';
function setView(k) {
  const v = VIEWS[k];
  viewKey = k;
  const up = model ? model.root.position.y : 0;
  camera.position.set(...v.pos); controls.target.set(...v.at);
  camera.position.y += up; controls.target.y += up;
  camera.fov = v.fov;
  camera.updateProjectionMatrix();
  controls.update();
  for (const b of document.querySelectorAll('#views button')) b.classList.toggle('on', b.dataset.k === k);
}
const chips = (id, entries, current, pick) => {
  const el = document.getElementById(id);
  for (const [k, v] of Object.entries(entries)) {
    const b = document.createElement('button');
    b.textContent = v.label; b.dataset.k = k;
    b.classList.toggle('on', k === current);
    b.onclick = () => { for (const o of el.children) o.classList.toggle('on', o === b); pick(k); };
    el.appendChild(b);
  }
};
chips('views', VIEWS, viewKey, setView);
chips('lights', LIGHT_PRESETS, lightKey, setLight);
document.getElementById('turntable').onchange = (e) => (controls.autoRotate = e.target.checked);
let slow = 1;
document.getElementById('slowmo').onchange = (e) => (slow = e.target.checked ? 0.25 : 1);
document.getElementById('dof').onchange = (e) => (photo.enabled = e.target.checked);

build();
setView('body');

const _head = new THREE.Vector3();
let focus = 1;
function draw(dt) {
  controls.update();
  // 阴影相机跟着鸽子走，保证羽毛级别的阴影精度
  const c = model.root.position;
  key.target.position.set(c.x, c.y + 0.1, c.z);
  key.position.copy(key.target.position).addScaledVector(key.userData.dir, 2.4);
  // 对焦在离镜头更近的那只眼睛所在平面；拍局部时对焦画面中心
  model.head.getWorldPosition(_head);
  const dT = camera.position.distanceTo(controls.target), dH = camera.position.distanceTo(_head);
  const nearHead = controls.target.distanceTo(_head) < 0.06;
  focus = THREE.MathUtils.lerp(focus, nearHead ? dH - 0.02 : Math.min(dT, Math.max(dH, dT - 0.06)) - 0.02, dt ? 1 - Math.exp(-dt * 10) : 1);
  photo.render(scene, camera, focus);
}

const clock = new THREE.Clock();
let frozen = false;
function tick(dt) {
  poseT += dt;
  const P = POSE_LIST[poseKey];
  P.update?.call(P, poseT, dt);
  anim.update(dt);
}
const loop = () => {
  if (renderer.getContext().isContextLost()) return;
  const dt = Math.min(clock.getDelta(), 0.05);
  if (!frozen) tick(dt * slow);
  draw(dt);
};
renderer.setAnimationLoop(loop);
renderer.domElement.addEventListener('webglcontextrestored', () => { renderer.setAnimationLoop(null); setTimeout(() => renderer.setAnimationLoop(loop)); });
window.viewer = {
  setPose, setView, setLight, camera, controls, renderer, scene, photo, key,
  get model() { return model; }, get anim() { return anim; },
  setMorph(k) { morph = k; build(); },
  freeze(v = true) { frozen = v; },
  step(s, hz = 60) { for (let i = 0; i < s * hz; i++) tick(1 / hz); draw(0); },
};

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
