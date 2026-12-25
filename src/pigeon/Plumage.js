import * as THREE from 'three';

// 原鸽 / 家鸽的常见羽色型（色型由 B/b、C 等位基因及 spread、pied 等修饰基因决定）。
// 所有颜色均为 sRGB 十六进制；模型内部会转换到线性空间。
export const MORPHS = {
  blueBar: {
    label: '灰色双斑（野生型 · 原鸽）',
    head: '#626977', neck: '#4a5160', back: '#7b8390', shield: '#838b97',
    breast: '#868d99', belly: '#90979f', rump: '#e9ecef', flight: '#4b515b',
    bar: '#2a2829', tail: '#646b77', tailBand: '#1d1d21', down: '#c9cfd6',
    iridescence: 1.0, checker: 0, pied: 0, beak: '#2a2a2c', cere: '#f1f0ea',
  },
  checker: {
    label: '灰色雨点（瓦灰斑）',
    head: '#5c6372', neck: '#4b5261', back: '#6f7784', shield: '#7f8794',
    breast: '#717884', belly: '#7e858f', rump: '#6f7784', flight: '#3c414a',
    bar: '#24252a', tail: '#5c636f', tailBand: '#1b1c20', down: '#b8bec6',
    iridescence: 1.0, checker: 0.55, pied: 0, beak: '#2a2a2c', cere: '#f1f0ea',
  },
  red: {
    label: '灰红（红双斑）',
    head: '#b3a39b', neck: '#a58b81', back: '#bfb1a9', shield: '#c9beb6',
    breast: '#b39a90', belly: '#c4b8b0', rump: '#cfc6bf', flight: '#c8b5aa',
    bar: '#7d4534', tail: '#c2b6ae', tailBand: '#b5a69c', down: '#efe7e1',
    iridescence: 0.55, checker: 0, pied: 0, beak: '#d9b3a2', cere: '#f3efe9',
  },
  dark: {
    label: '黑色（spread 扩散型）',
    head: '#2e3138', neck: '#2a2d33', back: '#33363d', shield: '#383b43',
    breast: '#30333a', belly: '#373a41', rump: '#33363d', flight: '#25272c',
    bar: '#25272c', tail: '#2f3238', tailBand: '#1d1e22', down: '#55585f',
    iridescence: 1.0, checker: 0, pied: 0, beak: '#1d1d1f', cere: '#e6e4de',
  },
  white: {
    label: '纯白（隐性白）',
    head: '#dedcd7', neck: '#dad8d3', back: '#dbd9d4', shield: '#dedcd7',
    breast: '#dad8d3', belly: '#dedcd7', rump: '#dfddd8', flight: '#d5d2cc',
    bar: '#d9d6d0', tail: '#dad8d3', tailBand: '#d4d1cb', down: '#e2e0dc',
    iridescence: 0.15, checker: 0, pied: 0, beak: '#e3c5b5', cere: '#f7f4ee',
  },
  pied: {
    label: '花斑（灰色双斑 + 白花）',
    head: '#646b79', neck: '#4e5563', back: '#7f8793', shield: '#8a929e',
    breast: '#80878f', belly: '#90979f', rump: '#e9ecef', flight: '#4b515b',
    bar: '#2a2829', tail: '#646b77', tailBand: '#1d1d21', down: '#c9cfd6',
    iridescence: 0.9, checker: 0, pied: 0.32, beak: '#9b8278', cere: '#f1f0ea',
  },
};

// 把 morph 中的十六进制颜色转换成 THREE.Color（线性空间）
export function resolveMorph(name) {
  const src = MORPHS[name] ?? MORPHS.blueBar;
  const out = { ...src, key: name };
  for (const k of Object.keys(src)) {
    if (typeof src[k] === 'string' && src[k].startsWith('#')) out[k] = new THREE.Color(src[k]);
  }
  return out;
}

// 花斑：根据 3D 位置给出一个确定性的“是否为白羽”判定
export function piedMask(x, y, z, seed, amount) {
  if (amount <= 0) return 0;
  const n =
    Math.sin(x * 37.1 + seed * 1.7) * Math.cos(y * 41.3 - seed) +
    Math.sin(z * 29.7 + y * 13.1 + seed * 2.3) * 0.8;
  return n > 1.25 - amount * 2.6 ? 1 : 0;
}
