// 预烘焙查找表与无缝噪声: 仅在初始化/重建上下文时生成一次
// lut: 256x4 RGBA8
//   row0 火焰黑体色温, row1 水体, row2 冷雾/冰晶, row3 曲线(R=尺寸曲线, G=生命周期透明度包络)
// noise: 256x256 RGBA8
//   RG = 无缝旋度流场(无散度旋转), B/A = 两路独立烟团腐蚀噪声

function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
function smooth(a, b, x) {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

function sampleRamp(stops, t, out) {
  let a = stops[0];
  let b = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i += 1) {
    if (t >= stops[i][0] && t <= stops[i + 1][0]) {
      a = stops[i];
      b = stops[i + 1];
      break;
    }
  }
  const span = Math.max(1e-5, b[0] - a[0]);
  const k = clamp01((t - a[0]) / span);
  out[0] = a[1][0] + (b[1][0] - a[1][0]) * k;
  out[1] = a[1][1] + (b[1][1] - a[1][1]) * k;
  out[2] = a[1][2] + (b[1][2] - a[1][2]) * k;
  return out;
}

const FIRE_RAMP = [
  [0.00, [255, 224, 150]],
  [0.16, [255, 178, 66]],
  [0.40, [255, 96, 12]],
  [0.66, [158, 27, 6]],
  [0.86, [58, 10, 0]],
  [1.00, [20, 8, 6]],
];
const WATER_RAMP = [
  [0.00, [224, 250, 255]],
  [0.24, [127, 216, 255]],
  [0.58, [46, 133, 186]],
  [0.84, [26, 79, 122]],
  [1.00, [12, 42, 68]],
];
const CRYO_RAMP = [
  [0.00, [245, 253, 255]],
  [0.28, [201, 247, 255]],
  [0.60, [107, 199, 232]],
  [0.84, [82, 141, 176]],
  [1.00, [40, 88, 120]],
];

export function createLutTextureData(size = 256) {
  const out = new Uint8Array(size * 4 * 4);
  const rgb = [0, 0, 0];
  for (let x = 0; x < size; x += 1) {
    const t = x / (size - 1);
    sampleRamp(FIRE_RAMP, t, rgb);
    out[(0 * size + x) * 4 + 0] = rgb[0];
    out[(0 * size + x) * 4 + 1] = rgb[1];
    out[(0 * size + x) * 4 + 2] = rgb[2];
    out[(0 * size + x) * 4 + 3] = 255;

    sampleRamp(WATER_RAMP, t, rgb);
    out[(1 * size + x) * 4 + 0] = rgb[0];
    out[(1 * size + x) * 4 + 1] = rgb[1];
    out[(1 * size + x) * 4 + 2] = rgb[2];
    out[(1 * size + x) * 4 + 3] = 255;

    sampleRamp(CRYO_RAMP, t, rgb);
    out[(2 * size + x) * 4 + 0] = rgb[0];
    out[(2 * size + x) * 4 + 1] = rgb[1];
    out[(2 * size + x) * 4 + 2] = rgb[2];
    out[(2 * size + x) * 4 + 3] = 255;

    const sizeCurve = 0.55 + 0.45 * Math.sin(Math.PI * t);
    const env = smooth(0, 0.06, t) * (1 - smooth(0.52, 1.0, t));
    const row = (3 * size + x) * 4;
    out[row + 0] = Math.round(clamp01(sizeCurve) * 255);
    out[row + 1] = Math.round(clamp01(env) * 255);
    out[row + 2] = 255;
    out[row + 3] = 255;
  }
  return out;
}

function potential(x, y) {
  const tx = x * Math.PI * 2;
  const ty = y * Math.PI * 2;
  return Math.sin(tx + 1.25 * Math.cos(ty))
    + 0.55 * Math.sin(2 * tx - ty + 0.7)
    + 0.35 * Math.cos(3 * ty + tx);
}

function noiseA(x, y) {
  const tx = x * Math.PI * 2;
  const ty = y * Math.PI * 2;
  return 0.5 + 0.5 * (
    0.55 * Math.sin(tx + 0.8 * Math.sin(ty))
    + 0.3 * Math.cos(2 * ty - tx + 1.1)
    + 0.15 * Math.sin(3 * tx + 2 * ty)
  );
}

function noiseB(x, y) {
  const tx = x * Math.PI * 2;
  const ty = y * Math.PI * 2;
  return 0.5 + 0.5 * (
    0.5 * Math.cos(ty + 1.1 * Math.sin(tx + 0.4))
    + 0.32 * Math.sin(2 * tx + ty + 2.3)
    + 0.18 * Math.cos(3 * ty - 2 * tx)
  );
}

export function createNoiseTextureData(size = 256) {
  const out = new Uint8Array(size * size * 4);
  const eps = 1 / size;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const dx = (potential(u + eps, v) - potential(u - eps, v)) / (2 * eps);
      const dy = (potential(u, v + eps) - potential(u, v - eps)) / (2 * eps);
      let vx = dy;
      let vy = -dx;
      const len = Math.hypot(vx, vy) || 1;
      vx = vx / len * 0.5 + 0.5;
      vy = vy / len * 0.5 + 0.5;
      const idx = (y * size + x) * 4;
      out[idx + 0] = Math.round(clamp01(vx) * 255);
      out[idx + 1] = Math.round(clamp01(vy) * 255);
      out[idx + 2] = Math.round(clamp01(noiseA(u, v)) * 255);
      out[idx + 3] = Math.round(clamp01(noiseB(u, v)) * 255);
    }
  }
  return out;
}