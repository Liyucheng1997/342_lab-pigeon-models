import * as THREE from 'three';
import { getFeatherAtlas } from './FeatherAtlas.js';
import { N_RINGS, N_THETA } from './BodySurface.js';

// =====================================================================================
//  羽毛材质：在标准 PBR 材质上改写顶点与片元
//   contour —— 体羽：沿体表曲面 (s,θ) 生长，随颈部伸缩扭转、随 fluff 竖起
//   flight  —— 翼羽与尾羽：在“收拢（贴翼面）”和“展开（附骨骼）”两个位姿间连续变形
//   skin    —— 羽毛下面的体表
// =====================================================================================

export const WING_L = 0.21, WING_A = 0.07;   // 收拢翼面坐标 (l,a) 对应的实际尺寸（米）
export const WING_U0 = -0.08, WING_U1 = 1.08, WING_V0 = -0.3, WING_V1 = 1.3;

const SURF = /* glsl */`
uniform sampler2D uRings;
uniform sampler2D uRad;
vec3 surfP(float s, float th, out float rr){
  float si = clamp(floor(s), 0., ${N_RINGS - 2}.);
  float f = s - si;
  ivec2 a = ivec2(int(si), 0), e = ivec2(1, 0);
  vec4 c = mix(texelFetch(uRings, a, 0), texelFetch(uRings, a + e, 0), f);
  a.y = 1; vec4 sd = mix(texelFetch(uRings, a, 0), texelFetch(uRings, a + e, 0), f);
  a.y = 2; vec4 up = mix(texelFetch(uRings, a, 0), texelFetch(uRings, a + e, 0), f);
  float R = textureLod(uRad, vec2((clamp(s, 0., ${N_RINGS - 1}.) + .5) / ${N_RINGS}., th / 6.28318531), 0.).r;
  float ct = cos(th), v = max(0., -ct);
  rr = R * length(sd.xyz);
  return c.xyz + sd.xyz * (sin(th) * R) + up.xyz * (ct * R - sd.w * v * v);
}
float ringGap(float s){
  float si = clamp(floor(s), 0., ${N_RINGS - 2}.);
  return mix(texelFetch(uRings, ivec2(int(si), 0), 0).w, texelFetch(uRings, ivec2(int(si) + 1, 0), 0).w, clamp(s - si, 0., 1.));
}
`;

const CONTOUR_VERT = /* glsl */`
${SURF}
uniform float uFluff;
uniform float uLod;
attribute vec4 aA;   // s, θ, 静止度量下的长度, 宽
attribute vec4 aB;   // 流向偏角, 翘起, 随机, 图集列
attribute vec4 aC;   // 颜色, 环境遮蔽
attribute vec4 aD;   // 虹彩强度, 虹彩相位, 羽尖提亮, 变体行
varying vec2 vF;
varying vec4 vCol;
varying vec4 vPat;
varying vec2 vCell;
varying vec3 vTan;
varying vec3 vMisc;
vec3 fPos, fNrm, fTan;
float gGap, gR0, gCf, gSf, gSlope; vec3 gN;
vec2 contourST(float u, float v){
  float hw = aA.w * .5 * uLod * u;
  return vec2(aA.x - v * aA.z / gGap * gCf + hw * gSf / gGap, aA.y + (hw * gCf + v * aA.z * gSf) / gR0);
}
vec3 contourP(float u, float v){
  float r;
  vec2 st = contourST(u, v);
  float h = .0003 + aA.z * gSlope * (v - .10 * v * v) - aA.w * (.085 + .05 * aB.z) * u * u * (.3 + .7 * v);
  return surfP(st.x, st.y, r) + gN * h;
}
vec3 bodyN(vec2 st){
  float r;
  vec3 ps = surfP(st.x + .4, st.y, r) - surfP(st.x - .4, st.y, r);
  vec3 pt = surfP(st.x, st.y + .06, r) - surfP(st.x, st.y - .06, r);
  return normalize(cross(ps, pt));
}
void buildFeather(){
  float u = position.x, v = position.y;
  surfP(aA.x, aA.y, gR0);
  gR0 = max(gR0, .0035);
  gGap = ringGap(aA.x); gCf = cos(aB.x); gSf = sin(aB.x);
  gSlope = aB.y + max(0., uFluff) * .20 * (.6 + .8 * aB.z) - max(0., -uFluff) * .04;
  gN = bodyN(contourST(u, v));
  fPos = contourP(u, v);
  vF = vec2(u, v);
  vCell = vec2(aB.w, aD.w);
#ifndef FEATHER_DEPTH
  vec3 du = contourP(u + .12, v) - contourP(u - .12, v);
  vec3 dv = contourP(u, v + .08) - contourP(u, v - .08);
  // 胸腹与头部羽毛细密，明暗主要跟随体形；颈羽保留逐片起伏
  float soft = aB.w > 1.5 && aB.w < 2.5 ? .25 : aB.w > 2.5 ? .60 : .66;
  fNrm = normalize(mix(normalize(cross(du, dv)), gN, soft * (1. - .5 * clamp(uFluff, 0., 1.))));
  fTan = normalize(du);
  vCol = aC;
  vPat = aD;
  vMisc = vec3(aB.z, 0., 1.);
#endif
}
`;

const SKIN_VERT = /* glsl */`
${SURF}
attribute vec4 aSkin;  // 颜色 rgb, ao
varying vec4 vCol;
vec3 fPos, fNrm;
void buildFeather(){
  float s = position.x, th = position.y, r;
  vec3 p = surfP(s, th, r);
  vec3 ps = surfP(s + .3, th, r) - surfP(s - .3, th, r);
  vec3 pt = surfP(s, th + .05, r) - surfP(s, th - .05, r);
  fNrm = normalize(cross(ps, pt));
  fPos = p - fNrm * .0006;
  vCol = aSkin;
}
`;

const FLIGHT_VERT = /* glsl */`
uniform sampler2D uWingP;
uniform sampler2D uWingN;
uniform mat4 uB[7];
uniform float uYaw[7];
uniform vec4 uW[2];       // 收拢变形权重, 骨骼收拢度, 初级飞羽张开, 飞羽弯曲
uniform mat4 uFoldM[2];
uniform float uTail;
attribute vec4 fA;   // 收拢：l, a, 偏角, 层高
attribute vec4 fB;   // 展开：骨骼局部根点, 骨骼序号
attribute vec4 fC;   // 展开：偏航, 俯仰, 侧滚, 收拢时缩放
attribute vec4 fD;   // 长, 宽, 外翈占比, 图集列
attribute vec4 fE;   // 底色, 左右(±1)
attribute vec4 fF;   // 斑纹色, 斑纹类型
attribute vec4 fG;   // 斑纹起止, 随机, 模式(0 变形 1 恒贴翼面 2 恒附骨)
varying vec2 vF;
varying vec4 vCol;
varying vec4 vPat;
varying vec2 vCell;
varying vec3 vTan;
varying vec3 vMisc;
vec3 fPos, fNrm, fTan;
mat3 rotX(float a){ float c = cos(a), s = sin(a); return mat3(1.,0.,0., 0.,c,s, 0.,-s,c); }
mat3 rotY(float a){ float c = cos(a), s = sin(a); return mat3(c,0.,-s, 0.,1.,0., s,0.,c); }
mat3 rotZ(float a){ float c = cos(a), s = sin(a); return mat3(c,s,0., -s,c,0., 0.,0.,1.); }
int gB, gS; float gw; mat3 gR; vec3 gRoot; vec2 gLW;
void flightSetup(){
  gB = int(fB.w + .5);
  gS = fE.w < 0. ? 1 : 0;
  vec4 W = uW[gS];
  gw = fG.w > 1.5 ? 0. : fG.w > .5 ? 1. : W.x;
  float al = fC.x, roll = fC.z;
  if (gB == 6) { al *= uTail; roll = fC.z * (abs(fC.z) < 1. ? 1.08 - uTail : 1.) - al * .22; }
  else {
    if (gB == 2 || gB == 5) al = 1.32 - (1.32 - al) * W.z;
    al *= 1. - W.y;
  }
  gR = rotY(-al) * rotX(fC.y) * rotZ(roll);
  gRoot = gB == 6 ? fB.xyz : rotY(uYaw[gB]) * fB.xyz;
  gLW = fD.xy * mix(1., fC.w, gw);
}
vec3 flightP(float u, float v){
  float x = u * gLW.y * (u < 0. ? 1. - fD.z : fD.z);
  float L = gLW.x;
  vec3 pe = vec3(0.), pf = vec3(0.);
  if (gw < .999) {
    float bend = uW[gS].w * (gB == 2 || gB == 5 ? 1. : gB == 6 ? 0. : .25);
    float y = -gLW.y * .16 * u * u - L * .045 * v * v + bend * L * v * v;
    pe = (uB[gB] * vec4(gRoot + gR * vec3(x, y, -v * L), 1.)).xyz;
  }
  if (gw > .001) {
    float cd = cos(fA.z), sd = sin(fA.z);
    vec2 q = fA.xy + vec2((v * L * cd - x * sd) / ${WING_L.toFixed(3)}, (v * L * sd + x * cd) / ${WING_A.toFixed(3)});
    vec2 t = vec2((q.x - (${WING_U0.toFixed(2)})) / ${(WING_U1 - WING_U0).toFixed(2)}, (q.y - (${WING_V0.toFixed(2)})) / ${(WING_V1 - WING_V0).toFixed(2)});
    vec3 n = normalize(textureLod(uWingN, t, 0.).xyz);
    float h = fA.w * mix(.15, 1., smoothstep(-.06, .10, q.x)) + v * L * .035 - gLW.y * .055 * u * u;
    pf = (uFoldM[gS] * vec4(textureLod(uWingP, t, 0.).xyz + n * h, 1.)).xyz;
  }
  return mix(pe, pf, gw);
}
void buildFeather(){
  flightSetup();
  float m = fE.w, u = position.x * m, v = position.y;
  fPos = flightP(u, v);
  vF = vec2(u, v);
  vCell = vec2(fD.w, step(.5, fract(fG.z * 7.3)));
#ifdef FEATHER_DEPTH
  fPos.x *= m;
#else
  vec3 du = flightP(u + .08, v) - flightP(u - .08, v);
  vec3 dv = flightP(u, v + .05) - flightP(u, v - .05);
  fNrm = normalize(cross(du, dv) + 1e-12);
  if (gw > .5) { // 收拢时覆羽平伏，明暗以翼面整体起伏为主
    vec2 t = vec2((fA.x - (${WING_U0.toFixed(2)})) / ${(WING_U1 - WING_U0).toFixed(2)}, (fA.y - (${WING_V0.toFixed(2)})) / ${(WING_V1 - WING_V0).toFixed(2)});
    fNrm = normalize(mix(fNrm, mat3(uFoldM[gS]) * normalize(textureLod(uWingN, t, 0.).xyz), .42));
  }
  fTan = normalize(du + 1e-12);
  vec3 mir = vec3(m, 1., 1.);
  fPos *= mir; fNrm *= mir; fTan *= mir;
  vCol = vec4(fE.rgb, gw);
  vPat = vec4(fF.rgb, fF.w);
  vMisc = vec3(fG.z, fG.x, fG.y);
#endif
}
`;

const FRAG_COMMON = /* glsl */`
uniform sampler2D uAtlas;
uniform sampler2D uAtlasN;
varying vec2 vF;
varying vec4 vCol;
varying vec4 vPat;
varying vec2 vCell;
varying vec3 vTan;
varying vec3 vMisc;
vec2 atlasUv(){ return (floor(vCell + .5) + vec2(clamp(vF.x * .5 + .5, 0., 1.), clamp(vF.y, 0., 1.)) * .92 + .04) / vec2(4., 2.); }
`;

const CONTOUR_COLOR = /* glsl */`
  vec4 fx = texture2D(uAtlas, atlasUv());
  float tone = fx.r / .72;
  vec3 col = vCol.rgb * mix(1., tone, .55);
  col *= .97 + .06 * vMisc.x;
  col = mix(col, col * 1.12 + .006, vPat.z * smoothstep(.45, .8, vF.y));
  col = mix(col, col * .8, fx.g * .5);
  diffuseColor = vec4(col, fx.a);
  float fAO = vCol.a * mix(vCell.x > 2.5 ? .84 : vCell.x > 1.5 ? .52 : .74, 1., smoothstep(.30, .74, vF.y)) * (1. - .30 * fx.b);
  float fThin = .0;
`;

const FLIGHT_COLOR = /* glsl */`
  vec4 fx = texture2D(uAtlas, atlasUv());
  float tone = fx.r / .72;
  vec3 base = vCol.rgb, col = base;
  float v = vF.y, au = abs(vF.x), pid = vPat.w;
  float wob = (tone - .95) * .05;              // 斑纹边缘随羽枝参差
  if (pid < .5) col = mix(base, vPat.rgb, smoothstep(vMisc.y, vMisc.z, v + wob));
  else if (pid < 1.5) col = mix(base, vPat.rgb, smoothstep(vMisc.y - .025, vMisc.y + .025, v + wob - au * .03) * (1. - smoothstep(vMisc.z - .02, vMisc.z + .02, v + wob - au * .03)));
  else if (pid < 2.5) {                         // 雨点：深色羽心，羽端两侧浅斑
    float w = mix(.20, .62, fract(vMisc.x * 5.7)), t = v + au * .10;
    float pale = smoothstep(.65, .73, t + wob) * smoothstep(w, w + .14, au + wob * 2.) * (1. - smoothstep(.93, .99, t));
    vec3 dk = mix(vPat.rgb, base * .55, .38);
    col = mix(dk, base * 1.18, max(pale, .55 * (1. - smoothstep(.10, .40, v))));
    col = mix(col, vPat.rgb * 1.4, 0.);
  } else {                                      // 外侧尾羽：外翈白
    float band = smoothstep(vMisc.y - .025, vMisc.y + .025, v + wob) * (1. - smoothstep(vMisc.z - .02, vMisc.z + .03, v + wob) * .6);
    float o = pid < 3.5 ? smoothstep(-.02, .06, vF.x) : smoothstep(-.02, .06, -vF.x);
    col = mix(base, vec3(.72, .74, .76), o * .6 * smoothstep(.12, .45, uTail) * (1. - smoothstep(vMisc.y - .1, vMisc.y, v)));
    col = mix(col, vPat.rgb, band);
  }
  col *= mix(1., tone, .42) * (.94 + .12 * vMisc.x);
  col = mix(col, col * .55 + .01, fx.g * .75);
  col = mix(col, col * 1.18 + .006, smoothstep(.80, .97, au) * .6);
  if (!gl_FrontFacing) {                        // 翼下明显更浅
    float l = dot(col, vec3(.3, .59, .11));
    col = mix(col, vec3(l), .55) * 1.25 + .035;
  }
  diffuseColor = vec4(col, fx.a);
  float fold = vCol.a;
  float fAO = mix(mix(.62, 1., smoothstep(.05, .35, v)), mix(.60, 1., smoothstep(.15, .60, v)), fold);
  fAO *= 1. - .22 * smoothstep(.55, 1., au) * fold;
  float fThin = (1. - fold);
`;

const NORMAL_APPLY = /* glsl */`
#include <normal_fragment_begin>
#ifndef FLIGHT
normal *= faceDirection;   // 体羽贴身，掠射时露出的背面仍按体表朝向受光
#endif
{
  vec3 nm = texture2D(uAtlasN, atlasUv()).xyz * 2. - 1.;
  nm.xy *= uBarb;
  vec3 T = normalize(vTan - dot(vTan, normal) * normal);
  vec3 B = cross(normal, T);
  normal = normalize(T * nm.x + B * nm.y + normal * nm.z);
}`;

// 结构色：颈羽羽小枝的薄膜/多层反射。颜色随视线与羽面的夹角在绿 ↔ 紫之间翻转
const IRID = /* glsl */`
#include <lights_physical_fragment>
{
  float nv = saturate(dot(normal, normalize(vViewPosition)));
  float t = vPat.y + (1. - nv) * 1.15 - .22 + (vMisc.x - .5) * .28;
  float w = .5 - .5 * cos(3.14159 * t);
  vec3 ic = mix(vec3(.10, .72, .46), vec3(.66, .27, .55), smoothstep(.25, .75, w)) + vec3(.02, .02, .22) * (1. - abs(w * 2. - 1.));
  float k = vPat.x * smoothstep(.30, .70, vF.y) * uIrid;
  material.specularColor = mix(material.specularColor, ic * .26, k);
  material.diffuseColor = mix(material.diffuseColor, material.diffuseColor * .62 + ic * .022, k);
  material.roughness = mix(material.roughness, .42, k);
}`;

const AO_APPLY = /* glsl */`
reflectedLight.indirectDiffuse *= fAO;
reflectedLight.indirectSpecular *= fAO * fAO;
reflectedLight.directDiffuse *= mix(1., fAO, .55);
reflectedLight.directSpecular *= fAO;
{ // 羽面绒毛的掠射柔光
  float g = 1. - saturate(dot(normal, normalize(vViewPosition)));
  reflectedLight.indirectDiffuse *= 1. + .35 * g * g * g;
}
#if defined(FLIGHT) && NUM_DIR_LIGHTS > 0
if (fThin > .01) { // 逆光时飞羽透光
  float bt = saturate(-dot(normal, directionalLights[0].direction));
  reflectedLight.directDiffuse += directionalLights[0].color * diffuseColor.rgb * bt * .10 * fThin;
}
#endif
`;

const DEPTH_FRAG_MAP = /* glsl */`diffuseColor.a = texture2D(uAtlas, atlasUv()).a;`;

function patch(mat, kind, uniforms, vert) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    const isDepth = mat.isMeshDepthMaterial;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${vert}`)
      .replace('#include <begin_vertex>', isDepth ? 'buildFeather(); vec3 transformed = fPos;' : 'vec3 transformed = fPos;');
    if (!isDepth) {
      sh.vertexShader = sh.vertexShader
        .replace('#include <beginnormal_vertex>', 'buildFeather(); vec3 objectNormal = fNrm;')
        .replace('#include <normal_vertex>', `#include <normal_vertex>\n${kind === 'skin' ? '' : 'vTan = normalMatrix * fTan;'}`);
    }
    let f = sh.fragmentShader;
    if (kind === 'skin') {
      f = f.replace('#include <common>', '#include <common>\nvarying vec4 vCol;')
        .replace('#include <color_fragment>', 'diffuseColor.rgb = vCol.rgb * .95; float fAO = vCol.a;')
        .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= fAO; reflectedLight.indirectSpecular *= fAO * .3; reflectedLight.directSpecular *= .2;');
    } else {
      f = f.replace('#include <common>', `#include <common>\n${FRAG_COMMON}\nuniform float uBarb;\nuniform float uIrid;\n${kind === 'flight' ? 'uniform float uTail;' : ''}`);
      if (isDepth) f = f.replace('#include <map_fragment>', DEPTH_FRAG_MAP);
      else {
        f = f.replace('#include <color_fragment>', kind === 'contour' ? CONTOUR_COLOR : FLIGHT_COLOR)
          .replace('#include <normal_fragment_begin>', NORMAL_APPLY)
          .replace('#include <aomap_fragment>', AO_APPLY);
        if (kind === 'contour') f = f.replace('#include <lights_physical_fragment>', IRID);
      }
    }
    sh.fragmentShader = f;
  };
  mat.customProgramCacheKey = () => `pigeon-${kind}`;
  return mat;
}

export function makeFeatherMaterials(kind, uniforms) {
  const atlas = getFeatherAtlas();
  const u = { ...uniforms, uAtlas: { value: atlas.map }, uAtlasN: { value: atlas.normal }, uBarb: { value: kind === 'flight' ? 0.5 : 0.7 } };
  u.uIrid ??= { value: 1 };
  const vert = kind === 'contour' ? CONTOUR_VERT : kind === 'flight' ? FLIGHT_VERT : SKIN_VERT;
  const mat = new THREE.MeshStandardMaterial({ roughness: kind === 'flight' ? 0.62 : 0.74, metalness: 0 });
  if (kind !== 'skin') {
    mat.alphaTest = 0.4;
    mat.alphaToCoverage = true;
    mat.side = THREE.DoubleSide;
  }
  if (kind === 'flight') mat.defines = { ...mat.defines, FLIGHT: 1 };
  patch(mat, kind, u, vert);
  let depth = null;
  if (kind !== 'skin') {
    depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide, alphaTest: 0.4 });
    depth.defines = { FEATHER_DEPTH: 1 };
    patch(depth, kind, u, vert);
    depth.customProgramCacheKey = () => `pigeon-depth-${kind}`;
  }
  return { mat, depth };
}

export { N_THETA };
