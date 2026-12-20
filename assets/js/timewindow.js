// 时间窗: 可选时间字段 + 相对/自定义任意跨度 (不再限制 24h, 也不分片)
// 时间字段由登录后采样 schema 的 date_fields 动态提供; 留空表示不使用时间窗(全集合范围)

import { $, $$, esc, relToMs, fmtLocalWall, fmtUtcWall, fmtSpan, parseLocalToUtcMs, bus } from './utils.js';
import { state } from './store.js';

export function isWindowEnabled() {
  return !!state.timeField;
}

const clean = (v) => String(v || '').trim().replace('T', ' ').replace(/\.\d+$/, '');

export function buildWindowPreview() {
  if (!state.timeField) {
    return {
      disabled: true,
      chunks: 1,
      tooMany: false,
      spanMs: 0,
      relTxt: '',
      beginLocal: '—',
      endLocal: '—',
      beginUtc: '—',
      endUtc: '—',
    };
  }
  const now = Date.now();
  let beginMs = NaN;
  let endMs = NaN;
  let relTxt = '';
  if (state.winMode === 'relative') {
    const span = relToMs(state.winRel);
    if (!span) return { error: '时间窗格式无效（应为 30m / 1h / 24h / 3d 这类）' };
    endMs = now;
    beginMs = now - span;
    relTxt = `最近 ${state.winRel}`;
  } else {
    const s = ($('#winSince') || {}).value || '';
    const u = ($('#winUntil') || {}).value || '';
    beginMs = parseLocalToUtcMs(s);
    endMs = parseLocalToUtcMs(u);
    if (Number.isNaN(beginMs) || Number.isNaN(endMs)) {
      return { error: '请通过开始/结束时间选择框选择完整的日期与时间（按北京时间 UTC+8 解析）' };
    }
    if (beginMs >= endMs) return { error: '开始时间必须早于结束时间' };
  }
  const spanMs = endMs - beginMs;
  return {
    disabled: false,
    beginMs,
    endMs,
    spanMs,
    chunks: 1,
    tooMany: false,
    relTxt,
    beginLocal: fmtLocalWall(beginMs),
    endLocal: fmtLocalWall(endMs),
    beginUtc: fmtUtcWall(beginMs),
    endUtc: fmtUtcWall(endMs),
  };
}

export function windowPayload() {
  if (!state.timeField) return { payload: { mode: 'none' } };
  const pv = buildWindowPreview();
  if (pv.error) return { error: pv.error };
  if (state.winMode === 'relative') {
    return { payload: { mode: 'relative', value: state.winRel } };
  }
  return {
    payload: {
      mode: 'absolute',
      since: clean(($('#winSince') || {}).value),
      until: clean(($('#winUntil') || {}).value),
    },
  };
}

function syncTimeFieldControls() {
  const enabled = !!state.timeField;
  const bar = $('.win-bar');
  if (bar) bar.classList.toggle('win-disabled', !enabled);
  $$('#winPresets .chip').forEach((chip) => {
    chip.disabled = !enabled;
  });
  const sinceEl = $('#winSince');
  const untilEl = $('#winUntil');
  const absBtn = $('#btnWinAbs');
  if (sinceEl) sinceEl.disabled = !enabled;
  if (untilEl) untilEl.disabled = !enabled;
  if (absBtn) absBtn.disabled = !enabled;
}

export function updateWindowPreview() {
  const box = $('#winPreview');
  if (!box) return;
  const pv = buildWindowPreview();
  if (pv.disabled) {
    box.innerHTML = '<span class="win-off">未启用时间窗（查询整个集合，不附加时间条件）· 可在左侧时间字段下拉中选择日期字段启用</span>';
    return;
  }
  if (pv.error) {
    box.innerHTML = `<span class="win-err">⚠ ${esc(pv.error)}</span>`;
    return;
  }
  const parts = [];
  parts.push(`<span class="wp-field">字段：${esc(state.timeField)}</span>`);
  if (pv.relTxt) parts.push(`<span class="wp-local">相对：${esc(pv.relTxt)}</span>`);
  parts.push(`<span class="wp-local">本地 ${esc(pv.beginLocal)} ~ ${esc(pv.endLocal)}</span>`);
  parts.push(`<span class="wp-utc">UTC ${esc(pv.beginUtc)} ~ ${esc(pv.endUtc)}</span>`);
  parts.push(`<span class="wp-span">跨度 ${esc(fmtSpan(pv.spanMs))}</span>`);
  box.innerHTML = parts.join('');
}

// 由 connections.js 在 schema 加载完成后调用, 动态填充时间字段下拉
// resetDefault=true(首次加载/切换集合): 优先 suggested_time_field, 否则首个 date 字段
// resetDefault=false(同集合手动刷新): 保留用户当前选择(含显式“不使用时间窗”)
export function setTimeFields(fields, suggested, resetDefault = true) {
  const list = Array.isArray(fields) ? fields.slice() : [];
  const sel = $('#winTimeField');
  const prev = state.timeField || '';
  let target = '';
  if (resetDefault) {
    if (suggested && list.includes(suggested)) target = suggested;
    else target = list[0] || '';
  } else if (prev && list.includes(prev)) {
    target = prev;
  } else if (prev === '') {
    target = '';
  } else {
    target = (suggested && list.includes(suggested)) ? suggested : (list[0] || '');
  }
  state.timeField = target;
  state.dateFields = list;
  if (sel) {
    sel.innerHTML = '<option value="">（不使用时间窗 · 全集合范围）</option>' +
      list.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    sel.value = target;
  }
  syncTimeFieldControls();
  updateWindowPreview();
  return target;
}

function syncChips() {
  $$('#winPresets .chip').forEach((chip) => {
    chip.classList.toggle('active', state.winMode === 'relative' && chip.dataset.rel === state.winRel);
  });
}

export function syncTimeWindowUI() {
  syncTimeFieldControls();
  syncChips();
  updateWindowPreview();
}

export function initTimeWindow() {
  const now = Date.now();
  const sinceEl = $('#winSince');
  const untilEl = $('#winUntil');
  const toInputValue = (ms) => fmtLocalWall(ms).replace(' ', 'T');
  if (sinceEl && !sinceEl.value) sinceEl.value = toInputValue(now - 3600000);
  if (untilEl && !untilEl.value) untilEl.value = toInputValue(now);
  syncTimeFieldControls();

  const applyAbsolute = () => {
    if (!state.timeField) return;
    state.winMode = 'absolute';
    syncChips();
    updateWindowPreview();
    bus.emit('window-change');
  };

  const fieldSel = $('#winTimeField');
  if (fieldSel) {
    fieldSel.addEventListener('change', () => {
      state.timeField = fieldSel.value || '';
      syncTimeFieldControls();
      updateWindowPreview();
      bus.emit('window-change');
    });
  }

  const chips = $('#winPresets');
  if (chips) {
    chips.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip || chip.disabled || !state.timeField) return;
      state.winMode = 'relative';
      state.winRel = chip.dataset.rel;
      syncChips();
      updateWindowPreview();
      bus.emit('window-change');
    });
  }

  const absBtn = $('#btnWinAbs');
  if (absBtn) {
    absBtn.addEventListener('click', applyAbsolute);
  }

  [sinceEl, untilEl].forEach((el) => {
    if (!el) return;
    // 使用时间选择框选定/修改时间后自动切换到自定义时间窗并刷新预览
    el.addEventListener('input', () => {
      if (state.timeField && state.winMode === 'absolute') {
        updateWindowPreview();
        bus.emit('window-change');
      }
    });
    el.addEventListener('change', () => {
      if (el.value) applyAbsolute();
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyAbsolute();
      }
    });
  });

  syncChips();
}