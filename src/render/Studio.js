import * as THREE from 'three';
import { seeded } from '../utils/math.js';

// =====================================================================================
//  摄影级展示：程序化户外环境光、石材地面、浅景深后期
// =====================================================================================

const SKY = /* glsl */`
varying vec3 vDir;
uniform vec3 uSun, uZenith, uHorizon, uGround;
uniform float uTrees, uBokeh, uGain;
float h2(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float n2(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f);
  return mix(mix(h2(i), h2(i+vec2(1,0)), f.x), mix(h2(i+vec2(0,1)), h2(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ return .5*n2(p) + .28*n2(p*2.1+7.) + .15*n2(p*4.3+3.) + .07*n2(p*9.+1.); }
// 远处失焦的树丛与光斑（az 方向首尾由调用处交叉淡化，避免接缝）
vec4 trees(float az, float y){
  vec2 q = vec2(az * 3.0, y * 6.);
  float edge = .16 + .20 * fbm(vec2(az * 2.2, 1.)) + .05 * fbm(vec2(az * 14., 4.));
  float tr = (1. - smoothstep(edge - .05, edge + .03, y)) * uTrees;
  float f = fbm(q * 2.5), g = fbm(q * 6. + 9.);
  vec3 leaf = mix(vec3(.030, .042, .018), vec3(.16, .18, .070), smoothstep(.35, .72, f) * (.5 + .5 * smoothstep(-.02, .28, y)));
  leaf = mix(leaf, vec3(.30, .24, .13), smoothstep(.62, .8, fbm(q * 1.3 + 20.)) * .55);
  leaf += vec3(.9, .85, .55) * smoothstep(.70, .82, g) * .10;
  if (uBokeh > 0.) for (int k = 0; k < 2; k++) {
    float s = k == 0 ? 16. : 27.;
    vec2 u = vec2(az * s, y * s); vec2 i = floor(u);
    float r = h2(i + float(k) * 17.);
    vec2 c = i + .5 + (vec2(h2(i + 3.), h2(i + 8.)) - .5) * .3;
    float disc = smoothstep(.33, .25, length(u - c)) * (.75 + .25 * smoothstep(.2, .32, length(u - c)));
    leaf += mix(vec3(.75, .8, .45), vec3(1., .86, .6), h2(i + 5.)) * disc * step(.90, r) * uBokeh * .13 * smoothstep(.0, .1, y);
  }
  return vec4(leaf, tr);
}
void main(){
  vec3 d = normalize(vDir);
  float az = atan(d.x, d.z), y = d.y;
  vec3 col = mix(uHorizon, uZenith, pow(clamp(y, 0., 1.), .55));
  float cl = smoothstep(.50, .78, fbm(vec2(az * 1.7, y * 5.) + 3.)) * smoothstep(.02, .25, y);
  col = mix(col, uHorizon * 1.25, cl * .6);
  float sd = max(dot(d, uSun), 0.);
  col += vec3(1.0, .82, .58) * (pow(sd, 90.) * 3.0 + pow(sd, 8.) * .35);
  vec4 tc = trees(az, y);
  tc = mix(tc, trees(az - 6.2831853, y), smoothstep(2.4, 3.1415927, az));
  col = mix(col, tc.rgb, tc.a);
  // 地面反光
  vec3 gr = uGround * (.8 + .4 * fbm(d.xz / max(-y, .05) * .7));
  col = mix(col, gr, smoothstep(.05, -.05, y));
  gl_FragColor = vec4(col * uGain, 1.);
}
`;

export const LIGHT_PRESETS = {
  sun: {
    label: '户外晴天', sun: [0.62, 0.62, 0.52], sunColor: '#ffe9cb', sunI: 3.3, zenith: '#3d6fb0', horizon: '#b9cfe2', ground: '#8d8270', trees: 1, gain: 1.05, env: 0.85, rim: 0, exposure: 1.12,
  },
  shade: {
    label: '阴天柔光', sun: [0.2, 0.95, 0.3], sunColor: '#eef2f6', sunI: 1.1, zenith: '#9fb0c2', horizon: '#c6ced6', ground: '#77736b', trees: 0.9, gain: 1.35, env: 1.15, rim: 0, exposure: 0.95,
  },
  golden: {
    label: '傍晚逆光', sun: [-0.62, 0.30, -0.72], sunColor: '#ffcf9c', sunI: 5.0, zenith: '#5a74a8', horizon: '#e6c6a4', ground: '#7a6a58', trees: 1, gain: 1.05, env: 1.05, rim: 0, exposure: 1.125,
  },
  studio: {
    label: '摄影棚', sun: [0.75, 0.75, 0.60], sunColor: '#fff4e6', sunI: 3.4, zenith: '#8b9097', horizon: '#5d6268', ground: '#3b3d40', trees: 0, gain: 0.9, env: 0.85, rim: 2.2, exposure: 1.0,
  },
};

export function makeSky() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
    uniforms: {
      uSun: { value: new THREE.Vector3(0, 1, 0) }, uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uGround: { value: new THREE.Color() },
      uTrees: { value: 1 }, uBokeh: { value: 0 }, uGain: { value: 1 },
    },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = (modelMatrix * vec4(position, 0.)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(mat3(modelMatrix) * position + cameraPosition, 1.); }',
    fragmentShader: SKY,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(20, 48, 32), mat);
  m.frustumCulled = false;
  m.renderOrder = -10;
  return m;
}

export function applySky(sky, p) {
  const u = sky.material.uniforms;
  u.uSun.value.set(...p.sun).normalize();
  u.uZenith.value.set(p.zenith); u.uHorizon.value.set(p.horizon); u.uGround.value.set(p.ground);
  u.uTrees.value = p.trees; u.uGain.value = p.gain;
}

// 由天空生成环境光照
export function bakeEnvironment(renderer, p) {
  const s = new THREE.Scene(), sky = makeSky();
  applySky(sky, p);
  s.add(sky);
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(s, 0.02, 0.1, 100);
  pm.dispose();
  sky.geometry.dispose(); sky.material.dispose();
  return rt;
}

// 旧石板地面：粗糙的磨损石面 + 填缝；返回 {map, bump, rough}
// 近看时补上毫米级颗粒细节
export function detailStone(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      { float k = clamp(1.4 - vViewPosition.z * .55, 0., 1.);
        float a = texture2D(map, vMapUv * 7.3).g, b = texture2D(map, vMapUv * 19.7 + .37).g;
        diffuseColor.rgb *= mix(1., clamp(.62 + (a * .9 + b * .8) * 1.0, .72, 1.34), k); }`);
  };
  return mat;
}

export function stoneTextures(S = 1024, seed = 3) {
  const rng = seeded(seed), T = 256, tab = new Float32Array(T * T).map(() => rng());
  const vn = (x, y, w) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const g = (a, b) => tab[(((b % w) + w) % w) * T + (((a % w) + w) % w)];
    return (g(xi, yi) * (1 - u) + g(xi + 1, yi) * u) * (1 - v) + (g(xi, yi + 1) * (1 - u) + g(xi + 1, yi + 1) * u) * v;
  };
  const mk = () => { const c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d'); return [c, g, g.createImageData(S, S)]; };
  const [cc, gc, ic] = mk(), [cb, gb, ib] = mk();
  const rows = 4, tone = Array.from({ length: 64 }, () => rng());
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S;
    const w1 = vn(u * 8, v * 8, 8), w2 = vn(u * 24, v * 24, 24), w3 = vn(u * 80, v * 80, 80), w4 = vn(u * 240, v * 240, 240);
    const r = Math.floor(v * rows), fv = v * rows - r;
    const cu = u * 2 + (r % 2) * 0.5 + (r === 2 ? 0.17 : 0), ci = ((Math.floor(cu) % 2) + 2) % 2, fu = cu - Math.floor(cu);
    const ex = Math.min(fu, 1 - fu) / 2, ey = Math.min(fv, 1 - fv) / rows;
    const e = Math.min(ex, ey) + (w3 - 0.5) * 0.004 + (w2 - 0.5) * 0.004;
    const stone = Math.min(1, Math.max(0, (e - 0.0028) / 0.0045));
    const t = tone[r * 4 + ci];
    const speck = tab[((y * 7) % T) * T + ((x * 3 + y) % T)];
    let l = 0.50 + (t - 0.5) * 0.10 + (w1 - 0.5) * 0.16 + (w2 - 0.5) * 0.12 + (w3 - 0.5) * 0.13 + (w4 - 0.5) * 0.12;
    if (speck > 0.985) l += 0.12; else if (speck < 0.02) l -= 0.16;
    l = l * stone + (0.33 + (w4 - 0.5) * 0.18 + (w3 - 0.5) * 0.1) * (1 - stone);
    const warm = 0.02 + (w1 - 0.4) * 0.05 + (t - 0.5) * 0.03;
    const o = (y * S + x) * 4;
    ic.data[o] = 255 * Math.min(1, l * (1 + warm * 1.5)); ic.data[o + 1] = 255 * Math.min(1, l * (1 + warm * 0.4)); ic.data[o + 2] = 255 * Math.min(1, l * (0.95 - warm)); ic.data[o + 3] = 255;
    const h = (0.62 + (w2 - 0.5) * 0.2 + (w3 - 0.5) * 0.30 + (w4 - 0.5) * 0.28) * (0.35 + 0.65 * stone);
    ib.data[o] = ib.data[o + 1] = ib.data[o + 2] = 255 * Math.min(1, Math.max(0, h)); ib.data[o + 3] = 255;
  }
  gc.putImageData(ic, 0, 0); gb.putImageData(ib, 0, 0);
  const map = new THREE.CanvasTexture(cc), bump = new THREE.CanvasTexture(cb);
  map.colorSpace = THREE.SRGBColorSpace;
  for (const t of [map, bump]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 16; }
  return { map, bump };
}

// 地上的碎谷粒与小石子，给画面真实的尺度感
export function scatterGrit(count = 900, radius = 1.1, seed = 12) {
  const rng = seeded(seed);
  const g = new THREE.IcosahedronGeometry(1, 1);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const k = 0.82 + 0.3 * Math.abs(Math.sin(p.getX(i) * 7 + p.getY(i) * 5 + p.getZ(i) * 9)); p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i) * k); }
  g.computeVertexNormals();
  const m = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ roughness: 0.82 }), count);
  const M = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), c = new THREE.Color();
  const pal = ['#c9a469', '#b98f54', '#d8c39a', '#8c8377', '#6f675d', '#a59b8c'];
  for (let i = 0; i < count; i++) {
    const a = rng() * Math.PI * 2, r = Math.sqrt(rng()) * radius;
    const seedy = rng() < 0.45, s = seedy ? 0.0016 + rng() * 0.0008 : 0.0005 + rng() * rng() * 0.0026;
    e.set(rng() * 6, rng() * 6, rng() * 6);
    M.compose(new THREE.Vector3(Math.cos(a) * r, s * 0.45, Math.sin(a) * r), q.setFromEuler(e), new THREE.Vector3(s, s * 0.8, seedy ? s * 1.5 : s * (0.8 + rng() * 0.6)));
    m.setMatrixAt(i, M);
    m.setColorAt(i, c.set(pal[seedy ? Math.floor(rng() * 3) : 3 + Math.floor(rng() * 3)]));
  }
  m.castShadow = m.receiveShadow = true;
  return m;
}

// ---------------------------------------------------------------- 浅景深 + 输出
export class PhotoPipeline {
  constructor(renderer) {
    this.r = renderer;
    this.enabled = true;
    this.aperture = 1;
    this.rt = null;
    this.mat = new THREE.ShaderMaterial({
      depthTest: false, depthWrite: false,
      uniforms: {
        tC: { value: null }, tD: { value: null }, uNF: { value: new THREE.Vector2() }, uPx: { value: new THREE.Vector2() },
        uFocus: { value: 1 }, uK: { value: 1 }, uMax: { value: 24 }, uT: { value: 0 }, uAspect: { value: 1 },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: /* glsl */`
      varying vec2 vUv;
      uniform sampler2D tC, tD; uniform vec2 uNF, uPx; uniform float uFocus, uK, uMax, uT, uAspect;
      float dist(vec2 uv){ float z = texture2D(tD, uv).r; return uNF.x * uNF.y / (uNF.y - z * (uNF.y - uNF.x)); }
      float coc(float d){ return clamp(abs(d - uFocus) / d * uK - uK * .035, 0., uMax); }
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main(){
        float dc = dist(vUv), cc = coc(dc);
        vec3 col = min(texture2D(tC, vUv).rgb, vec3(24.)); float tot = 1.;
        if (uK > 0.) {
          float a = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) * 1.3;
          for (int i = 0; i < 96; i++) {
            float r = sqrt((float(i) + .5) / 96.) * uMax; a += 2.39996323;
            vec2 uv = vUv + vec2(cos(a), sin(a)) * r * uPx;
            float ds = dist(uv), cs = coc(ds);
            if (ds > dc) cs = min(cs, cc * 1.6);
            float m = smoothstep(r - .8, r + .8, cs);
            vec3 s = min(texture2D(tC, uv).rgb, vec3(24.));
            col += mix(col / tot, s, m); tot += 1.;
          }
          col /= tot;
        }
        vec2 q = (vUv - .5) * vec2(uAspect, 1.);
        col *= 1. - .26 * smoothstep(.25, 1.15, length(q));
        gl_FragColor = vec4(col, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        gl_FragColor.rgb += (h(vUv * 917. + uT) - .5) * .016;
      }`,
    });
    this.scene = new THREE.Scene();
    this.scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat));
    this.scene.children[0].frustumCulled = false;
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this._s = new THREE.Vector2();
  }

  render(scene, camera, focus) {
    const r = this.r;
    r.getDrawingBufferSize(this._s);
    const w = this._s.x, h = this._s.y;
    if (!this.rt || this.rt.width !== w || this.rt.height !== h) {
      this.rt?.dispose();
      this.rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType) });
    }
    r.setRenderTarget(this.rt);
    r.render(scene, camera);
    r.setRenderTarget(null);
    const u = this.mat.uniforms;
    u.tC.value = this.rt.texture; u.tD.value = this.rt.depthTexture;
    u.uNF.value.set(camera.near, camera.far); u.uPx.value.set(1 / w, 1 / h); u.uAspect.value = w / h;
    u.uFocus.value = focus;
    // 视场越窄、对焦越近，景深越浅
    u.uK.value = this.enabled ? (this.aperture * h * 0.034 * (0.62 / Math.tan((camera.fov * Math.PI) / 360) / 2)) / Math.pow(Math.max(focus, 0.15), 0.35) : 0;
    u.uMax.value = Math.min(36, h * 0.026);
    u.uT.value = (u.uT.value + 0.37) % 10;
    r.render(this.scene, this.cam);
  }
}
