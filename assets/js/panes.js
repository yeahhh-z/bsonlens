// 左右栏折叠与拖拽: 宽度/折叠状态全局记忆, 窄屏(<=1180px)回退单列堆叠

import { $, toast } from './utils.js';

const LS_KEY = 'mqs_layout_v1';
const LIMITS = {
  left: { min: 200, max: 380, def: 252, cssVar: '--left-w' },
  right: { min: 300, max: 640, def: 390, cssVar: '--right-w' },
};
const WIDE_MIN = 1181;

let prefs = loadPrefs();
let bound = false;
let resizeRaf = 0;

function loadPrefs() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    const obj = raw ? JSON.parse(raw) : {};
    return {
      leftW: Number.isFinite(Number(obj.leftW)) && obj.leftW != null ? Number(obj.leftW) : null,
      rightW: Number.isFinite(Number(obj.rightW)) && obj.rightW != null ? Number(obj.rightW) : null,
      leftCollapsed: !!obj.leftCollapsed,
      rightCollapsed: !!obj.rightCollapsed,
    };
  } catch (e) {
    return { leftW: null, rightW: null, leftCollapsed: false, rightCollapsed: false };
  }
}

function savePrefs() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(prefs)); } catch (e) { /* ignore */ }
}

function layoutEl() {
  return document.querySelector('.layout');
}

function paneEl(which) {
  return which === 'left' ? document.querySelector('.sidebar') : $('#filterPanel');
}

function contentWidth(layout) {
  const cs = getComputedStyle(layout);
  const total = layout.getBoundingClientRect().width;
  return Math.max(0, total - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0));
}

function effectiveWidth(which) {
  const layout = layoutEl();
  const p = LIMITS[which];
  if (!layout) return p.def;
  const raw = prefs[which + 'W'];
  const el = paneEl(which);
  const measured = el ? el.getBoundingClientRect().width : 0;
  if (raw == null && measured > 0) return measured;
  return raw == null ? p.def : raw;
}

function clampWidth(which, value) {
  const layout = layoutEl();
  const p = LIMITS[which];
  if (!layout) return p.def;
  const gap = parseFloat(getComputedStyle(layout).getPropertyValue('--pane-gap')) || 12;
  const otherKey = which === 'left' ? 'right' : 'left';
  const other = effectiveWidth(otherKey);
  const minCenter = 340;
  const maxByCenter = contentWidth(layout) - other - gap * 2 - minCenter;
  const max = Math.max(p.min, Math.min(p.max, maxByCenter));
  return Math.max(p.min, Math.min(max, Math.round(value)));
}

function applyLayout() {
  const layout = layoutEl();
  if (!layout) return;
  const wide = window.innerWidth >= WIDE_MIN;
  for (const which of ['left', 'right']) {
    const p = LIMITS[which];
    if (prefs[which + 'W'] != null) {
      const w = wide ? clampWidth(which, prefs[which + 'W']) : prefs[which + 'W'];
      layout.style.setProperty(p.cssVar, w + 'px');
    } else {
      layout.style.removeProperty(p.cssVar);
    }
  }
  layout.classList.toggle('is-left-collapsed', !!prefs.leftCollapsed);
  layout.classList.toggle('is-right-collapsed', !!prefs.rightCollapsed);
  const leftBtn = $('#btnToggleLeft');
  const rightBtn = $('#btnToggleRight');
  if (leftBtn) {
    leftBtn.setAttribute('aria-pressed', prefs.leftCollapsed ? 'false' : 'true');
    leftBtn.title = (prefs.leftCollapsed ? '展开' : '折叠') + '左栏（连接与字段字典）';
  }
  if (rightBtn) {
    rightBtn.setAttribute('aria-pressed', prefs.rightCollapsed ? 'false' : 'true');
    rightBtn.title = (prefs.rightCollapsed ? '展开' : '折叠') + '右栏（筛选条件与执行选项）';
  }
}

function bindResizer(which) {
  const el = which === 'left' ? $('#resizeLeft') : $('#resizeRight');
  const layout = layoutEl();
  if (!el || !layout) return;
  let drag = null;

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || window.innerWidth < WIDE_MIN) return;
    if (prefs[which + 'Collapsed']) return;
    e.preventDefault();
    drag = { id: e.pointerId, startX: e.clientX, startW: effectiveWidth(which), latest: effectiveWidth(which) };
    try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    el.classList.add('dragging');
    document.body.classList.add('pane-resizing');
  });

  el.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const p = LIMITS[which];
    const dx = which === 'left' ? (e.clientX - drag.startX) : (drag.startX - e.clientX);
    drag.latest = clampWidth(which, drag.startW + dx);
    layout.style.setProperty(p.cssVar, drag.latest + 'px');
  });

  const finish = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const latest = drag.latest;
    const startW = drag.startW;
    drag = null;
    try { el.releasePointerCapture(e ? e.pointerId : 0); } catch (err) { /* ignore */ }
    el.classList.remove('dragging');
    document.body.classList.remove('pane-resizing');
    if (latest && latest !== startW) {
      prefs[which + 'W'] = latest;
      savePrefs();
    }
    applyLayout();
  };
  el.addEventListener('pointerup', finish);
  el.addEventListener('pointercancel', finish);
  el.addEventListener('dblclick', (e) => {
    e.preventDefault();
    prefs[which + 'W'] = null;
    savePrefs();
    applyLayout();
    toast(which === 'left' ? '左栏已恢复默认宽度' : '右栏已恢复默认宽度');
  });
}

export function initPanes() {
  if (bound) return;
  bound = true;
  applyLayout();
  bindResizer('left');
  bindResizer('right');
  const leftBtn = $('#btnToggleLeft');
  const rightBtn = $('#btnToggleRight');
  if (leftBtn) {
    leftBtn.addEventListener('click', () => {
      prefs.leftCollapsed = !prefs.leftCollapsed;
      savePrefs();
      applyLayout();
    });
  }
  if (rightBtn) {
    rightBtn.addEventListener('click', () => {
      prefs.rightCollapsed = !prefs.rightCollapsed;
      savePrefs();
      applyLayout();
    });
  }
  window.addEventListener('resize', () => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      applyLayout();
    });
  });
}