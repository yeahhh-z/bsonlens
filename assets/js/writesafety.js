// 写入安全模式: 按连接记忆 只读锁定 / 安全确认(默认) / 自由写入
// 所有写操作统一走 requestWriteConfirm, 顶栏胶囊可随时切换

import { $, esc, toast, bus } from './utils.js';
import { state } from './store.js';
import { askConfirm } from './confirm.js';

const LS_KEY = 'mqs_write_safety_v1';
const DEFAULT_MODE = 'safe';
const MODE_META = {
  readonly: {
    icon: '🔒',
    short: '只读锁定',
    label: '只读锁定',
    desc: '禁用新增、编辑、删除入口，后端同时拒绝写入请求。',
  },
  safe: {
    icon: '🛡',
    short: '安全写入',
    label: '安全确认（默认）',
    desc: '每次写入前确认目标连接与集合；删除和批量写入需输入集合名。',
  },
  free: {
    icon: '⚠',
    short: '自由写入',
    label: '自由写入',
    desc: '写入不再弹安全确认框；删除仍保留不可撤销基础确认。',
  },
};

let confirmResolver = null;
let popOpen = false;
let bound = false;

function readMap() {
  try {
    const obj = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch (e) {
    return {};
  }
}

function writeMap(map) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(map)); } catch (e) { /* ignore */ }
}

function connKey() {
  return state.activeConnId || '_default';
}

export function getWriteMode(connId) {
  const key = connId !== undefined ? (connId || '_default') : connKey();
  const m = readMap()[key];
  return MODE_META[m] ? m : DEFAULT_MODE;
}

export function isReadOnly() {
  return getWriteMode() === 'readonly';
}

function connName() {
  const c = (state.connections || []).find((x) => x.id === state.activeConnId);
  return c ? c.name || c.id : (state.activeConnId || '未选择连接');
}

function updateButton() {
  const btn = $('#btnWriteMode');
  if (!btn) return;
  const m = getWriteMode();
  const meta = MODE_META[m];
  btn.className = 'btn write-mode-btn ' + m;
  btn.textContent = `${meta.icon} ${meta.short}`;
  btn.title = `写入安全模式：${meta.label}（点击切换）`;
  btn.setAttribute('data-mode', m);
}

export function syncWriteMode() {
  const m = getWriteMode();
  state.writeMode = m;
  updateButton();
  renderPop();
  if (bound) syncDocModalForMode();
}

export function canWrite(actionLabel) {
  const m = getWriteMode();
  state.writeMode = m;
  if (m === 'readonly') {
    toast(`当前连接处于只读锁定模式，已禁用${actionLabel || '写入操作'}；请先在顶栏切换写入模式`);
    return false;
  }
  return true;
}

function syncDocModalForMode() {
  const modal = $('#docModal');
  if (!modal || !modal.classList.contains('open')) return;
  if (isReadOnly()) {
    const box = $('#docModalError');
    if (box) {
      box.style.display = 'block';
      box.textContent = '当前连接已切换为只读锁定模式，无法保存或删除；请先切换写入模式或关闭弹窗。';
    }
  }
}

function renderPop() {
  const pop = $('#writeModePop');
  if (!pop) return;
  const current = getWriteMode();
  pop.innerHTML = Object.keys(MODE_META).map((key) => {
    const m = MODE_META[key];
    const active = key === current;
    return `<button type="button" class="write-mode-item ${active ? 'active' : ''}" data-write-mode="${key}" role="menuitemradio" aria-checked="${active ? 'true' : 'false'}">
      <span class="wm-ico">${m.icon}</span>
      <span class="wm-text"><b>${esc(m.label)}${active ? ' · 当前' : ''}</b><small>${esc(m.desc)}</small></span>
    </button>`;
  }).join('') + `<div class="write-mode-foot">当前连接：${esc(connName())} · 模式按连接单独记忆</div>`;
}

function setPopOpen(open) {
  popOpen = !!open;
  const pop = $('#writeModePop');
  const btn = $('#btnWriteMode');
  if (pop) pop.hidden = !popOpen;
  if (btn) btn.setAttribute('aria-expanded', popOpen ? 'true' : 'false');
  if (popOpen) renderPop();
}

export function setWriteMode(mode, connId) {
  if (!MODE_META[mode]) return;
  const key = connId !== undefined ? (connId || '_default') : connKey();
  const map = readMap();
  map[key] = mode;
  writeMap(map);
  state.writeMode = getWriteMode();
  updateButton();
  renderPop();
  syncDocModalForMode();
  bus.emit('write-mode-change', { mode: state.writeMode });
  const meta = MODE_META[state.writeMode];
  toast(`写入安全模式已切换为：${meta.label}`);
}

function updateConfirmOk() {
  const chk = $('#writeConfirmCheck');
  const input = $('#writeConfirmTypeInput');
  const row = $('#writeConfirmTypeRow');
  const ok = $('#btnWriteConfirmOk');
  if (!ok) return;
  const needName = row && !row.hidden;
  const name = (input && input.value || '').trim();
  const typedOk = !needName || name === String(row.dataset.collection || '');
  ok.disabled = !(chk && chk.checked && typedOk);
}

function settleConfirm(val) {
  const modal = $('#writeConfirmModal');
  const r = confirmResolver;
  confirmResolver = null;
  if (modal) modal.classList.remove('open');
  if (r) r(!!val);
}

/**
 * 写入前门禁:
 * readonly -> 直接拦截并返回 false
 * free -> 仅删除保留原生确认
 * safe -> 弹出统一确认框; 删除/批量写入要求输入集合名
 */
export function requestWriteConfirm(opts) {
  const o = opts || {};
  const mode = getWriteMode();
  state.writeMode = mode;
  const op = String(o.op || 'write');
  const opLabels = { insert: '新增文档', replace: '更新文档', update: '更新文档', delete: '删除文档' };
  const opLabel = opLabels[op] || '写入';
  const database = String(o.database || state.database || '');
  const collection = String(o.collection || state.collection || '');
  const detailLines = Array.isArray(o.detailLines) ? o.detailLines : [];
  const needName = op === 'delete' || !!o.requireCollectionName;
  const summary = `${state.database || database}.${state.collection || collection}`;

  if (mode === 'readonly') {
    toast(`当前连接处于只读锁定模式，已拦截${opLabel}`);
    return Promise.resolve(false);
  }
  if (mode === 'free') {
    if (op === 'delete') {
      return askConfirm({
        title: '确认删除文档',
        message: `确定删除 ${summary} 中的文档？此操作不可撤销。\n${detailLines.join('\n')}`,
        confirmText: '确认删除',
        cancelText: '取消',
        danger: true,
      });
    }
    return Promise.resolve(true);
  }
  // safe 模式
  if (confirmResolver) {
    toast('已有写入确认框待处理');
    return Promise.resolve(false);
  }
  const modal = $('#writeConfirmModal');
  if (!modal) return Promise.resolve(false);
  const title = $('#writeConfirmTitle');
  const target = $('#writeConfirmTarget');
  const detail = $('#writeConfirmDetail');
  const chk = $('#writeConfirmCheck');
  const row = $('#writeConfirmTypeRow');
  const typeName = $('#writeConfirmTypeName');
  const input = $('#writeConfirmTypeInput');
  const ok = $('#btnWriteConfirmOk');
  const err = $('#writeConfirmError');
  if (title) title.textContent = `确认${opLabel}`;
  if (target) {
    target.innerHTML = `<span class="wc-conn">${esc(connName())}</span><span class="wc-arrow">→</span><code class="wc-target">${esc(summary)}</code>`;
  }
  if (detail) {
    detail.innerHTML = `<div class="wc-op">操作：<b>${esc(opLabel)}</b></div>` +
      detailLines.map((x) => `<div class="wc-line">${esc(x)}</div>`).join('');
  }
  if (chk) chk.checked = false;
  if (row) {
    row.hidden = !needName;
    row.dataset.collection = collection;
  }
  if (typeName) typeName.textContent = collection;
  if (input) input.value = '';
  if (err) { err.style.display = 'none'; err.textContent = ''; }
  if (ok) {
    ok.textContent = op === 'delete' ? '确认删除' : '确认写入';
    ok.disabled = true;
  }
  modal.classList.add('open');
  setTimeout(() => { if (chk) chk.focus(); }, 30);
  return new Promise((resolve) => {
    confirmResolver = resolve;
    updateConfirmOk();
  });
}

export function initWriteSafety() {
  if (bound) return;
  bound = true;
  syncWriteMode();
  const btn = $('#btnWriteMode');
  const pop = $('#writeModePop');
  if (btn) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      syncWriteMode();
      setPopOpen(!popOpen);
    });
  }
  if (pop) {
    pop.addEventListener('click', (e) => {
      const item = e.target.closest('[data-write-mode]');
      if (!item) return;
      e.stopPropagation();
      const mode = item.getAttribute('data-write-mode');
      setPopOpen(false);
      setWriteMode(mode);
    });
  }
  document.addEventListener('click', (e) => {
    if (!popOpen) return;
    if (e.target.closest('#writeModePop') || e.target.closest('#btnWriteMode')) return;
    setPopOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (popOpen) {
      setPopOpen(false);
      e.stopPropagation();
      return;
    }
    if (confirmResolver) {
      e.stopPropagation();
      settleConfirm(false);
    }
  });

  const modal = $('#writeConfirmModal');
  if (modal) {
    const chk = $('#writeConfirmCheck');
    const input = $('#writeConfirmTypeInput');
    if (chk) chk.addEventListener('change', updateConfirmOk);
    if (input) input.addEventListener('input', updateConfirmOk);
    input && input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const okBtn = $('#btnWriteConfirmOk');
        if (okBtn && !okBtn.disabled) settleConfirm(true);
      }
    });
    const cancel = () => settleConfirm(false);
    ['#btnWriteConfirmCancel', '#btnWriteConfirmX'].forEach((id) => {
      const el = $(id);
      if (el) el.addEventListener('click', cancel);
    });
    modal.addEventListener('mousedown', (e) => { if (e.target === modal) cancel(); });
    const ok = $('#btnWriteConfirmOk');
    if (ok) ok.addEventListener('click', () => { if (!ok.disabled) settleConfirm(true); });
  }

  ['schema-change', 'workspace-restored', 'history-restored', 'collection-change'].forEach((ev) => {
    bus.on(ev, () => syncWriteMode());
  });
}

export function writeModeMeta(mode) {
  return MODE_META[mode] || MODE_META[DEFAULT_MODE];
}