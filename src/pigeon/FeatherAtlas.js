import * as THREE from 'three';

// =====================================================================================
//  羽片图集：在 GPU 上按羽毛的真实结构逐根“长”出羽枝，一次烘焙，所有羽毛共用。
//
//  羽枝从羽轴斜向羽尖伸出，羽片轮廓由每根羽枝的长度决定，所以边缘自然带有毛边、裂口与分叉。
//  列：0 体羽  1 飞羽/尾羽  2 颈羽（末端分叉、羽枝松散）  3 面部短羽/绒羽
//  行：两种随机变体
//  颜色图：R=明度  G=羽轴  B=羽枝间隙  A=轮廓；法线图：羽枝与羽轴的微起伏
// =====================================================================================

const FRAG = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform float uMode;
float h11(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float h21(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(float x){ float i = floor(x), f = fract(x); f = f*f*(3.-2.*f); return mix(h11(i), h11(i+1.), f); }

// 羽片外缘：高度 y 处的半宽（0 羽根 → 1 羽尖）
float tipR(float y, float a, float b, float e){ return pow(max(0., 1. - pow(max(0., y - a) / (b - a), e)), .5); }
float profile(int t, float y){
  if (t == 0) return smoothstep(-.03, .34, y) * tipR(y, .40, .955, 2.1) * .97;
  if (t == 1) return mix(.30, 1., smoothstep(.03, .30, y)) * tipR(y, .84, .975, 2.2) * .97;
  if (t == 2) return smoothstep(-.03, .30, y) * tipR(y, .42, .97, 2.6) * .94;
  return smoothstep(-.03, .22, y) * pow(max(0., 1. - pow(y / .97, 2.2)), .8) * .90;
}

// 返回 (高度, 明度, 间隙, 不透明度)，g.x = 羽轴
vec4 feather(int t, float seed, vec2 p, out float shaft){
  float Nb = t == 0 ? 46. : t == 1 ? 190. : t == 2 ? 40. : 24.;
  float k  = t == 0 ? .29 : t == 1 ? .045 : t == 2 ? .34 : .26;
  float fray = t == 0 ? .035 : t == 1 ? .012 : t == 2 ? .15 : .50;
  float loose = t == 0 ? .22 : t == 1 ? .05 : t == 2 ? .45 : .90;
  float side = p.x < 0. ? 0. : 1.;
  float ax = abs(p.x);
  // 羽轴略有弯曲
  // 羽枝弯曲：从羽轴出发先斜伸，末端朝羽尖弯
  float y0 = p.y - k * (ax * .72 + .28 * ax * ax);
  // 羽枝成束：束与束之间偶有裂口，越靠边缘越明显
  float nc = t == 1 ? 11. : 7.;
  float cy = y0 * nc + h11(seed + side * 7.) * 3.;
  float cid = floor(cy) + side * 57. + seed * 13.;
  float cr = h11(cid * 1.37);
  y0 += (cr - .5) * (t == 1 ? .010 : .045) * ax * ax;
  y0 += (vn(y0 * 30. + ax * 5. + seed * 9.) - .5) * (t == 1 ? .002 : .012) * ax;
  float bi = floor(y0 * Nb), bf = fract(y0 * Nb);
  float br = h21(vec2(bi + side * 311., seed * 17. + float(t)));
  float len = profile(t, p.y) * (1. - fray * br * br);
  float d = ax / max(len, 1e-4);
  float inside = 1. - smoothstep(1. - (t == 1 ? .02 : .10), 1., d);
  // 羽枝截面与间隙
  float cs = abs(bf - .5) * 2.;
  float gapAmt = loose * smoothstep(t == 1 ? .85 : .25, 1., d);
  float gap = smoothstep(1. - gapAmt * .95, 1.02 - gapAmt * .62, cs) * step(.001, gapAmt);
  float split = 0.;
  if (h11(cid * 3.1 + 2.) > (t == 1 ? .80 : .45)) {
    float cf = fract(cy);
    float w = (t == 1 ? .06 : .16) * smoothstep(.35, 1., ax);
    split = 1. - smoothstep(w * .5, w, min(cf, 1. - cf) * 1.);
    split *= step(.02, w);
  }
  float root = smoothstep(0., .03, p.y);
  float a = inside * (1. - gap) * (1. - split) * root * step(0., y0);
  // 羽轴
  float sw = (t == 1 ? .050 : .026) * (1. - .75 * p.y) ;
  float tipY = t == 0 ? .90 : t == 1 ? .965 : t == 2 ? .86 : .80;
  shaft = (1. - smoothstep(sw * .55, sw, ax)) * step(p.y, tipY);
  a = max(a, shaft * step(.0, p.y));
  float tone = .80 + .26 * br + .10 * (vn(bi * .21 + seed) - .5) - .16 * cs * cs;
  float hgt = (1. - cs * cs) * .55 + br * .12;
  hgt = mix(hgt, 1.6 * (1. - pow(ax / max(sw, 1e-3), 2.)), shaft);
  return vec4(hgt, tone, max(gap, split), a);
}

void main(){
  vec2 g = vUv * vec2(4., 2.);
  ivec2 c = ivec2(floor(g));
  vec2 q = (fract(g) - .04) / .92;
  float seed = float(c.y) * 5.3 + float(c.x) * 1.7 + 1.;
  vec2 p = vec2(q.x * 2. - 1., q.y);
  float sh;
  vec4 f = feather(c.x, seed, p, sh);
  if (q.x < 0. || q.x > 1. || q.y < 0. || q.y > 1.) f.a = 0.;
  if (uMode < .5) {
    gl_FragColor = vec4(f.y * .72, sh, f.z, f.a);
  } else {
    float e = 1. / 940.; float s1;
    float hx = feather(c.x, seed, p + vec2(e * 4., 0.), s1).x - feather(c.x, seed, p - vec2(e * 4., 0.), s1).x;
    float hy = feather(c.x, seed, p + vec2(0., e), s1).x - feather(c.x, seed, p - vec2(0., e), s1).x;
    vec3 n = normalize(vec3(-hx * .8, -hy * .8, 1.));
    gl_FragColor = vec4(n * .5 + .5, 1.);
  }
}`;

let ATLAS = null;

// 需要在创建第一只鸽子之前用渲染器初始化一次
export function initFeatherAtlas(renderer, size = 2048) {
  if (ATLAS) return ATLAS;
  const rts = [0, 1].map(() => new THREE.WebGLRenderTarget(size, size, {
    generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
    anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
  }));
  bake(renderer, rts);
  // 显卡上下文丢失后（驱动重置、显存紧张），烘焙结果不会自动恢复，需要重画一次
  renderer.domElement.addEventListener('webglcontextrestored', () => setTimeout(() => bake(renderer, rts)));
  ATLAS = { map: rts[0].texture, normal: rts[1].texture };
  return ATLAS;
}

function bake(renderer, rts) {
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const scene = new THREE.Scene();
  const mat = new THREE.ShaderMaterial({
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: FRAG, uniforms: { uMode: { value: 0 } }, depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  scene.add(quad);
  rts.forEach((rt, mode) => {
    mat.uniforms.uMode.value = mode;
    const prev = renderer.getRenderTarget(), tm = renderer.toneMapping;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setRenderTarget(rt);
    renderer.render(scene, cam);
    renderer.setRenderTarget(prev);
    renderer.toneMapping = tm;
  });
  mat.dispose();
  quad.geometry.dispose();
}

export function getFeatherAtlas() {
  if (!ATLAS) throw new Error('请先调用 initFeatherAtlas(renderer)');
  return ATLAS;
}
