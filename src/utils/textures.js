import * as THREE from 'three';

// 所有纹理都用 Canvas 程序化生成，无需外部图片资源

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')];
}

function finish(c, { srgb = true, repeat = false } = {}) {
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

// 砖墙
export function makeBrickTexture() {
  const W = 512, H = 512;
  const [c, g] = canvas(W, H);
  g.fillStyle = '#c9bfae';
  g.fillRect(0, 0, W, H);
  const bh = 32, bw = 96;
  for (let r = 0; r < H / bh; r++) {
    const off = (r % 2) * bw * 0.5;
    for (let k = -1; k < W / bw + 1; k++) {
      const v = 150 + Math.random() * 30;
      g.fillStyle = `rgb(${v + 40},${v - 10},${v - 35})`;
      g.fillRect(k * bw + off + 2, r * bh + 2, bw - 4, bh - 4);
    }
  }
  return finish(c, { repeat: true });
}

// 简单的软阴影/光斑贴图
export function makeRadialTexture(inner = 'rgba(0,0,0,0.55)', outer = 'rgba(0,0,0,0)') {
  const S = 64;
  const [c, g] = canvas(S, S);
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  gr.addColorStop(0, inner);
  gr.addColorStop(1, outer);
  g.fillStyle = gr;
  g.fillRect(0, 0, S, S);
  return finish(c);
}

let _cache = null;
export function getTextures() {
  if (!_cache) {
    _cache = {
      brick: makeBrickTexture(),
      blob: makeRadialTexture(),
      glow: makeRadialTexture('rgba(255,230,170,1)', 'rgba(255,200,120,0)'),
    };
  }
  return _cache;
}
