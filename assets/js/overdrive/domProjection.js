// DOM 投影与可见区域裁剪: 把元素/点映射到画布 CSS 坐标, 供渲染器转 NDC
// 读矩形时使用调用方传入的 out 对象, 避免在渲染/悬停热路径创建临时对象

export function readRect(el, out) {
  if (!el || !el.getBoundingClientRect) return false;
  const r = el.getBoundingClientRect();
  if (!(r.width > 0.5 && r.height > 0.5)) return false;
  out.left = r.left;
  out.top = r.top;
  out.right = r.right;
  out.bottom = r.bottom;
  out.width = r.width;
  out.height = r.height;
  return true;
}

export function rectCenter(el, out) {
  if (!readRect(el, out)) {
    out.x = (window.innerWidth || 1280) * 0.5;
    out.y = (window.innerHeight || 800) * 0.5;
    return out;
  }
  out.x = out.left + out.width * 0.5;
  out.y = out.top + out.height * 0.5;
  return out;
}

export function pointToCanvas(x, y, out) {
  out.x = Number.isFinite(x) ? x : (window.innerWidth || 1280) * 0.5;
  out.y = Number.isFinite(y) ? y : (window.innerHeight || 800) * 0.5;
  return out;
}

// 行矩形与滚动容器可视矩形求交, 并避开吸顶表头与固定首列
export function clipRowRect(rowRect, wrapRect, out, headerH, pinnedW) {
  const pad = 2;
  const left = Math.max(rowRect.left, wrapRect.left + (pinnedW || 0) + pad);
  const right = Math.min(rowRect.right, wrapRect.right - pad);
  const top = Math.max(rowRect.top, wrapRect.top + (headerH || 0) + pad);
  const bottom = Math.min(rowRect.bottom, wrapRect.bottom - pad);
  if (right - left < 8 || bottom - top < 4) return false;
  out.left = left;
  out.top = top;
  out.right = right;
  out.bottom = bottom;
  out.width = right - left;
  out.height = bottom - top;
  return true;
}

export function zoneElement(kind) {
  let id = 'findResult';
  if (kind === 'agg') id = 'aggResult';
  else if (kind === 'distinct' || kind === 'top') id = 'statsResult';
  const el = document.getElementById(id);
  if (el) return el;
  const active = document.querySelector('.panel.active .result-card');
  return active || document.getElementById('findResult');
}

export function resultCardOf(el) {
  if (!el) return null;
  if (el.classList && el.classList.contains('result-card')) return el;
  return el.closest ? el.closest('.result-card') : null;
}

export function runButtonForZone(kind) {
  if (kind === 'agg') return document.getElementById('btnAggRun');
  if (kind === 'distinct') return document.getElementById('btnStatDistinct');
  if (kind === 'top') return document.getElementById('btnStatTop');
  return document.getElementById('btnRun');
}