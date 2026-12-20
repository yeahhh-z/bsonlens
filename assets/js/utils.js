// 通用工具: DOM 助手 / 转义 / 时间换算 / 复制 / 轻量事件总线 / rAF 节流

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const pad2 = (n) => String(n).padStart(2, '0');

// ---- 轻量事件总线: 解耦 builder / timewindow / pipeline / main ----
const listeners = new Map();
export const bus = {
  on(evt, fn) {
    if (!listeners.has(evt)) listeners.set(evt, []);
    listeners.get(evt).push(fn);
  },
  emit(evt, detail) {
    const arr = listeners.get(evt);
    if (!arr) return;
    for (const fn of arr) {
      try { fn(detail); } catch (err) { console.error('[bus]', evt, err); }
    }
  },
};

// 合并同一帧内的多次刷新请求 (筛选输入 / 时间窗输入时避免重复重绘)
// 后台标签页/内嵌无头浏览器里 requestAnimationFrame 可能被暂停, 用短定时器兜底保证预览仍会刷新
export function rafThrottle(fn) {
  let pending = false;
  let lastArgs = null;
  let fallbackTimer = null;
  const run = () => {
    if (!pending) return;
    pending = false;
    if (fallbackTimer) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    fn(...lastArgs);
  };
  return function throttled(...args) {
    lastArgs = args;
    if (pending) return;
    pending = true;
    let rafFired = false;
    if (typeof requestAnimationFrame === 'function') {
      const rafId = requestAnimationFrame(() => {
        rafFired = true;
        run();
      });
      fallbackTimer = setTimeout(() => {
        if (!rafFired) {
          try { cancelAnimationFrame(rafId); } catch (e) { /* ignore */ }
          run();
        }
      }, 80);
    } else {
      fallbackTimer = setTimeout(run, 16);
    }
  };
}

let toastTimer = null;
export function toast(msg) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = String(msg == null ? '' : msg);
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2300);
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      // 某些内嵌浏览器/受限环境权限弹窗久挂不决, 超时后走 execCommand 兜底
      await Promise.race([
        navigator.clipboard.writeText(text),
        new Promise((_, reject) => setTimeout(() => reject(new Error('clipboard timeout')), 1200)),
      ]);
      return true;
    }
  } catch (e) { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch (e) {
    return false;
  }
}

export function clampInt(raw, min, max, fallback) {
  let n = parseInt(raw, 10);
  if (Number.isNaN(n)) n = fallback;
  if (n < min) n = min;
  if (n > max) n = max;
  return n;
}

export function fillSelect(el, items, value) {
  if (!el) return;
  el.innerHTML = items.map((it) => `<option value="${esc(it.v)}">${esc(it.l)}</option>`).join('');
  if (value != null) el.value = value;
}

export function fmtMs(ms) {
  if (ms == null || Number.isNaN(Number(ms))) return '—';
  const n = Number(ms);
  if (n < 1000) return `${Math.round(n)} ms`;
  return `${(n / 1000).toFixed(2)} s`;
}

export function fmtSpan(ms) {
  const n = Math.abs(Number(ms) || 0);
  const trim = (x) => x.toFixed(2).replace(/\.?0+$/, '');
  if (n >= 86400000) return `${trim(n / 86400000)} 天`;
  if (n >= 3600000) return `${trim(n / 3600000)} 小时`;
  if (n >= 60000) return `${Math.round(n / 60000)} 分钟`;
  return `${Math.round(n / 1000)} 秒`;
}

export function fmtDocs(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  const v = Number(n);
  if (v >= 1e8) return `${(v / 1e8).toFixed(2).replace(/\.?0+$/, '')} 亿`;
  if (v >= 1e4) return `${(v / 1e4).toFixed(1).replace(/\.?0+$/, '')} 万`;
  return String(v);
}

export function relToMs(rel) {
  const m = String(rel || '').trim().match(/^(\d+)\s*([smhd])$/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2]];
  return n > 0 ? n * unit : null;
}

const BEIJING_OFFSET_MS = 8 * 3600 * 1000;

function fmtShifted(d) {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ` +
    `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

// 本地(北京时间 UTC+8)墙钟
export function fmtLocalWall(value) {
  const ms = value instanceof Date ? value.getTime() : Number(value);
  return fmtShifted(new Date(ms + BEIJING_OFFSET_MS));
}

// UTC 墙钟
export function fmtUtcWall(value) {
  const ms = value instanceof Date ? value.getTime() : Number(value);
  return fmtShifted(new Date(ms));
}

// 把 "YYYY-MM-DD HH:MM[:SS]" 当作北京时间解析为 UTC 毫秒
export function parseLocalToUtcMs(text) {
  const m = String(text || '').trim().replace('T', ' ')
    .match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/);
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - BEIJING_OFFSET_MS;
}

// 文档里 UTC 存储的时间字符串 -> 本地(+8)展示
export function utcStrToLocalStr(text) {
  if (!text) return '';
  const m = String(text).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return String(text);
  const utcMs = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  return fmtShifted(new Date(utcMs + BEIJING_OFFSET_MS));
}