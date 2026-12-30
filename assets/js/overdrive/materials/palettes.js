// 主题与材质色板: 四套主题共用一套光学参数, 浅色/暖纸走颜料对比模型
// 这里只做纯数值转换, 不读 DOM, 不分配渲染期对象

export const THEME_LIST = ['dark', 'light', 'midnight', 'sepia'];

function hexToRgb(hex, out) {
  let h = String(hex || '').trim();
  if (h[0] !== '#') h = '#' + h;
  if (h.length === 4) h = '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
  if (!/^#[0-9a-fA-F]{6}$/.test(h)) {
    out[0] = 0.298; out[1] = 0.604; out[2] = 1.0;
    return out;
  }
  out[0] = parseInt(h.slice(1, 3), 16) / 255;
  out[1] = parseInt(h.slice(3, 5), 16) / 255;
  out[2] = parseInt(h.slice(5, 7), 16) / 255;
  return out;
}

const rgbScratch = [0, 0, 0];

// 解析 CSS 颜色(#rgb / #rrggbb / rgb(r,g,b))到 out[0..2](0..1), 不分配临时数组
export function cssColorToRgbInto(value, out) {
  if (typeof value !== 'string') return false;
  let s = value.trim();
  if (s.charAt(0) === '#') {
    const hex = s.slice(1);
    if (!/^[0-9a-fA-F]{3}$/.test(hex) && !/^[0-9a-fA-F]{6}$/.test(hex)) return false;
    if (hex.length === 3) {
      out[0] = parseInt(hex.charAt(0) + hex.charAt(0), 16) / 255;
      out[1] = parseInt(hex.charAt(1) + hex.charAt(1), 16) / 255;
      out[2] = parseInt(hex.charAt(2) + hex.charAt(2), 16) / 255;
    } else {
      out[0] = parseInt(hex.slice(0, 2), 16) / 255;
      out[1] = parseInt(hex.slice(2, 4), 16) / 255;
      out[2] = parseInt(hex.slice(4, 6), 16) / 255;
    }
    return true;
  }
  if (s.slice(0, 4) === 'rgb(' && s.charAt(s.length - 1) === ')') {
    const inner = s.slice(4, -1).replace(/\//g, ',').replace(/\s+/g, ',').split(',');
    const parts = [];
    for (let i = 0; i < inner.length; i += 1) { if (inner[i] !== '') parts.push(inner[i]); }
    if (parts.length !== 3) return false;
    const r = Number(parts[0]); const g = Number(parts[1]); const b = Number(parts[2]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return false;
    out[0] = clamp01(r / 255); out[1] = clamp01(g / 255); out[2] = clamp01(b / 255);
    return true;
  }
  return false;
}

function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

export function createPalette() {
  return {
    theme: 'dark',
    light: 0,
    accent: [0.298, 0.604, 1.0],
    accentHex: '#4c9aff',
    ok: [0.35, 0.8, 0.55],
    err: [1.0, 0.48, 0.44],
    smoke: [0.17, 0.115, 0.085],
    cryo: [0.72, 0.9, 0.98],
    water: [0.5, 0.85, 1.0],
    bloom: 0.34,
    exposure: 1.0,
    volAlpha: 0.55,
    firePower: 1.0,
  };
}

export function updatePalette(palette, themeName, accentCss, isLightTheme) {
  const theme = THEME_LIST.includes(themeName) ? themeName : 'dark';
  palette.theme = theme;
  const light = theme === 'light' || theme === 'sepia' || !!isLightTheme;
  palette.light = light ? 1 : 0;
  const accent = String(accentCss || '').trim() || '#4c9aff';
  palette.accentHex = accent;
  hexToRgb(accent, rgbScratch);
  palette.accent[0] = rgbScratch[0];
  palette.accent[1] = rgbScratch[1];
  palette.accent[2] = rgbScratch[2];

  if (theme === 'midnight') {
    palette.smoke[0] = 0.22; palette.smoke[1] = 0.19; palette.smoke[2] = 0.18;
    palette.cryo[0] = 0.74; palette.cryo[1] = 0.92; palette.cryo[2] = 1.0;
    palette.water[0] = 0.45; palette.water[1] = 0.82; palette.water[2] = 1.0;
    palette.ok[0] = 0.38; palette.ok[1] = 0.83; palette.ok[2] = 0.44;
    palette.err[0] = 1.0; palette.err[1] = 0.47; palette.err[2] = 0.43;
    palette.bloom = 0.36;
    palette.exposure = 1.0;
    palette.volAlpha = 0.55;
    palette.firePower = 1.08;
  } else if (theme === 'light') {
    palette.smoke[0] = 0.36; palette.smoke[1] = 0.31; palette.smoke[2] = 0.28;
    palette.cryo[0] = 0.48; palette.cryo[1] = 0.7; palette.cryo[2] = 0.82;
    palette.water[0] = 0.16; palette.water[1] = 0.48; palette.water[2] = 0.68;
    palette.ok[0] = 0.09; palette.ok[1] = 0.48; palette.ok[2] = 0.24;
    palette.err[0] = 0.75; palette.err[1] = 0.2; palette.err[2] = 0.17;
    palette.bloom = 0.1;
    palette.exposure = 0.98;
    palette.volAlpha = 0.55;
    palette.firePower = 0.9;
  } else if (theme === 'sepia') {
    palette.smoke[0] = 0.33; palette.smoke[1] = 0.26; palette.smoke[2] = 0.19;
    palette.cryo[0] = 0.46; palette.cryo[1] = 0.64; palette.cryo[2] = 0.72;
    palette.water[0] = 0.19; palette.water[1] = 0.44; palette.water[2] = 0.56;
    palette.ok[0] = 0.24; palette.ok[1] = 0.44; palette.ok[2] = 0.18;
    palette.err[0] = 0.72; palette.err[1] = 0.22; palette.err[2] = 0.16;
    palette.bloom = 0.1;
    palette.exposure = 0.96;
    palette.volAlpha = 0.55;
    palette.firePower = 0.88;
  } else {
    palette.smoke[0] = 0.26; palette.smoke[1] = 0.22; palette.smoke[2] = 0.2;
    palette.cryo[0] = 0.72; palette.cryo[1] = 0.9; palette.cryo[2] = 0.98;
    palette.water[0] = 0.3; palette.water[1] = 0.72; palette.water[2] = 0.95;
    palette.ok[0] = 0.56; palette.ok[1] = 0.89; palette.ok[2] = 0.74;
    palette.err[0] = 1.0; palette.err[1] = 0.545; palette.err[2] = 0.51;
    palette.bloom = 0.34;
    palette.exposure = 1.0;
    palette.volAlpha = 0.55;
    palette.firePower = 1.0;
  }
  return palette;
}