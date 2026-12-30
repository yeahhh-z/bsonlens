// 外观: 明暗主题 + 自定义主题色 (强调色) + 界面字体, 全部持久化到 localStorage

import { THEMES } from './constants.js';
import { $, fillSelect, bus } from './utils.js';

const STORAGE_KEY = 'mqs_theme';
const ACCENT_KEY = 'mqs_accent';
const FONT_KEY = 'mqs_font';

export const ACCENT_PRESETS = [
  { v: '#4c9aff', l: '经典蓝' },
  { v: '#20c997', l: '青绿' },
  { v: '#a78bfa', l: '紫罗兰' },
  { v: '#f472b6', l: '玫红' },
  { v: '#fb923c', l: '活力橙' },
  { v: '#f87171', l: '珊瑚红' },
  { v: '#eab308', l: '琥珀金' },
  { v: '#4ade80', l: '森绿' },
];

export const FONT_OPTIONS = [
  { v: '', l: '系统默认' },
  { v: '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif', l: '微软雅黑' },
  { v: '"DengXian", "Microsoft YaHei", sans-serif', l: '等线' },
  { v: '"SimHei", "Microsoft YaHei", sans-serif', l: '黑体' },
  { v: '"KaiTi", "Microsoft YaHei", serif', l: '楷体' },
  { v: '"FangSong", "Microsoft YaHei", serif', l: '仿宋' },
  { v: '"SimSun", "Microsoft YaHei", serif', l: '宋体' },
  { v: 'ui-monospace, "Cascadia Code", Consolas, "Microsoft YaHei", monospace', l: '等宽风格（Consolas）' },
];

const ACCENT_VARS = [
  '--accent', '--accent-text', '--accent-soft', '--num-text',
  '--focus-ring', '--row-hover', '--selection',
  '--primary-a', '--primary-b', '--primary-border', '--primary-shadow',
  '--brand-a', '--brand-b', '--brand-c', '--brand-shadow', '--bg-glow-1',
];

export function normalizeHex(value) {
  let h = String(value || '').trim();
  if (!h) return '';
  if (!h.startsWith('#')) h = '#' + h;
  if (/^#[0-9a-fA-F]{3}$/.test(h)) {
    h = '#' + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(h)) return '';
  return h.toLowerCase();
}

function hexToRgb(hex) {
  const h = normalizeHex(hex) || '#4c9aff';
  return {
    r: parseInt(h.slice(1, 3), 16),
    g: parseInt(h.slice(3, 5), 16),
    b: parseInt(h.slice(5, 7), 16),
  };
}

function rgbToHex(c) {
  const part = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return '#' + part(c.r) + part(c.g) + part(c.b);
}

function mix(hex, targetHex, ratio) {
  const a = hexToRgb(hex);
  const b = hexToRgb(targetHex);
  const t = Math.max(0, Math.min(1, Number(ratio) || 0));
  return rgbToHex({
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  });
}

function rgba(hex, alpha) {
  const c = hexToRgb(hex);
  return `rgba(${c.r}, ${c.g}, ${c.b}, ${alpha})`;
}

function luminance(hex) {
  const c = hexToRgb(hex);
  const chan = (v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * chan(c.r) + 0.7152 * chan(c.g) + 0.0722 * chan(c.b);
}

function isLightTheme() {
  const t = document.documentElement.getAttribute('data-theme') || 'dark';
  return t === 'light' || t === 'sepia';
}

export function getStoredAccent() {
  try {
    return normalizeHex(localStorage.getItem(ACCENT_KEY) || '');
  } catch (e) {
    return '';
  }
}

export function getStoredFont() {
  try {
    return String(localStorage.getItem(FONT_KEY) || '').trim();
  } catch (e) {
    return '';
  }
}

function applyAccentVars(rawHex) {
  const root = document.documentElement;
  ACCENT_VARS.forEach((v) => root.style.removeProperty(v));
  const hex = normalizeHex(rawHex);
  if (!hex) return;
  const light = isLightTheme();
  const lum = luminance(hex);
  const bright = lum > 0.56;

  const accent = light ? mix(hex, '#000000', 0.06) : mix(hex, '#ffffff', 0.12);
  const accentText = light ? mix(hex, '#000000', 0.34) : mix(hex, '#ffffff', 0.42);
  const primaryA = bright ? mix(hex, '#000000', 0.22) : (light ? mix(hex, '#ffffff', 0.10) : mix(hex, '#ffffff', 0.12));
  const primaryB = bright ? mix(hex, '#000000', 0.42) : mix(hex, '#000000', 0.16);
  const primaryBorder = bright ? mix(hex, '#000000', 0.32) : mix(hex, '#000000', 0.04);

  const set = (k, v) => root.style.setProperty(k, v);
  set('--accent', accent);
  set('--accent-text', accentText);
  set('--accent-soft', rgba(hex, light ? 0.13 : 0.16));
  set('--num-text', accentText);
  set('--focus-ring', rgba(hex, light ? 0.20 : 0.24));
  set('--row-hover', rgba(hex, light ? 0.07 : 0.09));
  set('--selection', rgba(hex, light ? 0.25 : 0.36));
  set('--primary-a', primaryA);
  set('--primary-b', primaryB);
  set('--primary-border', primaryBorder);
  set('--primary-shadow', rgba(primaryB, 0.34));
  set('--brand-a', mix(hex, '#000000', 0.16));
  set('--brand-b', mix(hex, '#ffffff', 0.12));
  set('--brand-c', mix(hex, '#ffffff', 0.42));
  set('--brand-shadow', rgba(hex, 0.32));
  set('--bg-glow-1', rgba(hex, light ? 0.10 : 0.08));
}

function cleanFont(value) {
  return String(value || '').replace(/[;{}<>]/g, '').trim().slice(0, 180);
}

export function applyFont(value, persist = true) {
  const font = cleanFont(value);
  const root = document.documentElement;
  if (font) root.style.setProperty('--font-sans', font);
  else root.style.removeProperty('--font-sans');
  if (persist) {
    try {
      if (font) localStorage.setItem(FONT_KEY, font);
      else localStorage.removeItem(FONT_KEY);
    } catch (e) { /* ignore */ }
  }
  return font;
}

export function applyAccent(value, persist = true) {
  const hex = normalizeHex(value);
  applyAccentVars(hex);
  if (persist) {
    try {
      if (hex) localStorage.setItem(ACCENT_KEY, hex);
      else localStorage.removeItem(ACCENT_KEY);
    } catch (e) { /* ignore */ }
  }
  return hex;
}

// 桌面端: 把当前主题同步给原生标题栏(dark/light/midnight/sepia), 浏览器环境静默跳过
const DESKTOP_THEMES = ['dark', 'light', 'midnight', 'sepia'];

export function syncDesktopTitlebar(themeName) {
  try {
    const api = window.pywebview && window.pywebview.api;
    if (!api || typeof api.set_window_theme !== 'function') return false;
    const name = DESKTOP_THEMES.includes(themeName) ? themeName : 'dark';
    Promise.resolve(api.set_window_theme(name)).catch(() => {});
    return true;
  } catch (e) {
    return false;
  }
}

export function applyTheme(name, persist = true) {
  const valid = THEMES.some((t) => t.v === name) ? name : 'dark';
  document.documentElement.setAttribute('data-theme', valid);
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, valid);
    } catch (e) { /* ignore */ }
  }
  applyAccentVars(getStoredAccent());
  const sel = $('#themeSelect');
  if (sel && sel.value !== valid) sel.value = valid;
  syncDesktopTitlebar(valid);
  bus.emit('theme-change', valid);
  return valid;
}

export function initTheme() {
  const sel = $('#themeSelect');
  fillSelect(sel, THEMES, 'dark');
  const saved = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(saved, false);
  applyFont(getStoredFont(), false);
  if (sel) {
    sel.addEventListener('change', () => applyTheme(sel.value, true));
  }
  try {
    window.addEventListener('pywebviewready', () => {
      syncDesktopTitlebar(document.documentElement.getAttribute('data-theme') || 'dark');
    });
  } catch (e) { /* ignore */ }
  // 系统深浅色变化时, 仅当用户从未手动选择过主题才跟随
  try {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener('change', (ev) => {
      let stored = '';
      try { stored = localStorage.getItem(STORAGE_KEY) || ''; } catch (e) { /* ignore */ }
      if (!stored) applyTheme(ev.matches ? 'light' : 'dark');
    });
  } catch (e) { /* ignore */ }
}