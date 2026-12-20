// 原始 Filter JSON 编辑: 预览/编辑切换、格式化、校验、应用、从图形同步、取消
// 应用后 state.filterMode='raw'; 图形条件任何修改都会在 builder.js 中自动切回 builder

import { $, toast, bus } from './utils.js';
import { state } from './store.js';
import { buildBuilderFilter, leaveRawFilter, emitFilterChange } from './builder.js';

let editing = false;
let bound = false;

function els() {
  return {
    badge: $('#filterModeBadge'),
    toggle: $('#btnFilterModeToggle'),
    preview: $('#filterPreview'),
    copyRow: $('#btnCopyFilter') ? $('#btnCopyFilter').parentElement : null,
    editor: $('#filterJsonEditor'),
    input: $('#filterJsonInput'),
    error: $('#filterJsonError'),
  };
}

function showError(msg) {
  const { error, input } = els();
  if (error) {
    if (msg) {
      error.style.display = 'block';
      error.textContent = msg;
    } else {
      error.style.display = 'none';
      error.textContent = '';
    }
  }
  if (input) input.classList.toggle('invalid', !!msg);
}

function syncModeUi() {
  const { badge, toggle, preview, copyRow, editor } = els();
  const raw = state.filterMode === 'raw';
  if (badge) {
    badge.textContent = raw ? '原始 JSON 模式' : '图形条件';
    badge.classList.toggle('raw', raw);
    badge.title = raw
      ? '当前生效筛选来自原始 Filter JSON；修改上方图形条件会自动切回图形模式'
      : '当前生效筛选来自图形条件构建器';
  }
  if (toggle) {
    toggle.textContent = editing ? '返回预览' : '✎ 编辑 JSON';
    toggle.title = editing ? '放弃未应用的编辑并返回预览' : '直接编辑原始 Filter JSON';
    toggle.classList.toggle('active', editing);
  }
  if (editor) editor.hidden = !editing;
  if (preview) preview.style.display = editing ? 'none' : '';
  if (copyRow) copyRow.style.display = editing ? 'none' : '';
  const hint = $('#rawModeHint');
  if (hint) hint.hidden = !raw;
}

function setEditing(on) {
  editing = !!on;
  showError('');
  syncModeUi();
}

function parseEditor() {
  const { input } = els();
  const text = input ? input.value.trim() : '';
  if (!text) throw new Error('Filter JSON 不能为空；没有筛选条件时请输入 {}');
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    throw new Error('JSON 解析失败：' + e.message);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('Filter 必须是单个 JSON 对象，例如 {"status": "ok"} 或 {}');
  }
  return obj;
}

function openEditor() {
  const { input } = els();
  if (!input) return;
  const rawActive = state.filterMode === 'raw' && state.rawFilter && typeof state.rawFilter === 'object' && !Array.isArray(state.rawFilter);
  let text = '';
  if (rawActive && typeof state.rawFilterText === 'string' && state.rawFilterText.trim()) {
    try {
      text = JSON.stringify(JSON.parse(state.rawFilterText), null, 2);
    } catch (e) {
      text = JSON.stringify(state.rawFilter, null, 2);
    }
  } else if (rawActive) {
    text = JSON.stringify(state.rawFilter, null, 2);
  } else {
    const bf = buildBuilderFilter();
    text = JSON.stringify(bf.filter || {}, null, 2);
  }
  input.value = text;
  setEditing(true);
  requestAnimationFrame(() => {
    if (input) {
      input.focus();
      try { input.setSelectionRange(0, 0); input.scrollTop = 0; } catch (e) { /* ignore */ }
    }
  });
}

function closeEditor() {
  setEditing(false);
}

function formatEditor() {
  try {
    const obj = parseEditor();
    const { input } = els();
    if (input) input.value = JSON.stringify(obj, null, 2);
    showError('');
    toast('已格式化 Filter JSON');
  } catch (e) {
    showError(e.message);
  }
}

function validateEditor() {
  try {
    const obj = parseEditor();
    showError('');
    const keys = Object.keys(obj).length;
    toast(`校验通过：合法 Filter JSON 对象（${keys} 个顶层键）`);
    return obj;
  } catch (e) {
    showError(e.message);
    return null;
  }
}

function applyEditor() {
  let obj;
  try {
    obj = parseEditor();
  } catch (e) {
    showError(e.message);
    return;
  }
  const { input } = els();
  state.rawFilter = obj;
  state.rawFilterText = input ? input.value : JSON.stringify(obj, null, 2);
  state.filterMode = 'raw';
  editing = false;
  showError('');
  syncModeUi();
  bus.emit('filter-mode-change', { mode: 'raw' });
  bus.emit('filter-change');
  toast('已应用原始 Filter JSON；时间窗仍由服务端自动附加');
}

function syncFromBuilder() {
  const bf = buildBuilderFilter();
  if (bf.error) {
    showError(bf.error);
    return;
  }
  const { input } = els();
  if (input) input.value = JSON.stringify(bf.filter || {}, null, 2);
  showError('');
  const warn = (bf.problems || []).length ? `（图形条件提示：${bf.problems.join('；')}）` : '';
  toast('已从图形条件同步到编辑框，点击「应用 JSON」后生效' + warn);
}

export function initFilterJson() {
  if (bound) return;
  bound = true;
  const { toggle, editor, input } = els();
  if (toggle) {
    toggle.addEventListener('click', () => {
      if (editing) closeEditor();
      else openEditor();
    });
  }
  const fmt = $('#btnFilterFormat');
  if (fmt) fmt.addEventListener('click', formatEditor);
  const val = $('#btnFilterValidate');
  if (val) val.addEventListener('click', validateEditor);
  const applyBtn = $('#btnFilterApply');
  if (applyBtn) applyBtn.addEventListener('click', applyEditor);
  const cancelBtn = $('#btnFilterCancel');
  if (cancelBtn) cancelBtn.addEventListener('click', closeEditor);
  const syncBtn = $('#btnFilterFromBuilder');
  if (syncBtn) syncBtn.addEventListener('click', syncFromBuilder);
  const leaveBtn = $('#btnLeaveRawFilter');
  if (leaveBtn) {
    leaveBtn.addEventListener('click', () => {
      if (state.filterMode !== 'raw') return;
      leaveRawFilter();
      emitFilterChange();
      syncModeUi();
      toast('已切回图形构造；当前生效条件为上方图形条件');
    });
  }
  if (input) {
    input.addEventListener('input', () => showError(''));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeEditor();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        applyEditor();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = input.selectionStart;
        const end = input.selectionEnd;
        input.value = input.value.slice(0, start) + '  ' + input.value.slice(end);
        input.selectionStart = input.selectionEnd = start + 2;
      }
    });
  }
  bus.on('filter-mode-change', () => {
    if (editing) setEditing(false);
    syncModeUi();
  });
  bus.on('workspace-restored', () => {
    editing = false;
    syncModeUi();
  });
  bus.on('history-restored', () => {
    editing = false;
    syncModeUi();
  });
  syncModeUi();
}