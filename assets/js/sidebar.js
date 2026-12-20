// 侧栏: 字段字典 (来自登录后自动采样的 schema)、本地服务 API 地址
// 连接配置 / 数据库 / 集合的选择与登录逻辑在 connections.js

import { $, esc, toast, bus } from './utils.js';
import { state } from './store.js';
import { loadApiBase, saveApiBase, isDesktopMode } from './api.js';

export function renderFieldDict() {
  const box = $('#fieldDict');
  if (!box) return;
  if (state.schemaLoading) {
    box.innerHTML = '<div class="field-empty">正在采样集合字段…</div>';
    return;
  }
  const fields = Array.isArray(state.fieldDefs) ? state.fieldDefs : [];
  if (!fields.length) {
    box.innerHTML = '<div class="field-empty">登录并选择集合后自动读取字段</div>';
    return;
  }
  const sampled = state.schema && state.schema.sampled ? state.schema.sampled : 0;
  box.innerHTML = fields.map((f) => {
    const flags = [];
    if (f.indexed) flags.push('索引');
    if (f.isDate) flags.push('日期');
    if (f.large) flags.push('大字段');
    const tip = `${f.name} · ${f.rawType || f.type} · 采样命中 ${f.count || 0}/${sampled}` +
      (flags.length ? ' · ' + flags.join(' / ') : '');
    return `<button class="field-item" data-field="${esc(f.name)}" title="${esc(tip)}">
      <span class="field-name">${esc(f.name)}</span><span class="field-type">${esc(f.type)}${f.large ? ' · 大' : ''}</span>
    </button>`;
  }).join('');
}

function updateApiState(ok, text) {
  const dot = $('#apiDot');
  const label = $('#apiText');
  if (dot) {
    dot.className = 'api-dot' + (ok === true ? ' ok' : ok === false ? ' fail' : '');
  }
  if (label) label.textContent = text;
}

export function initSidebar(opts) {
  renderFieldDict();
  const desktop = isDesktopMode();
  if (desktop) {
    // 桌面版使用内置本地服务, 不展示“本地服务”配置区
    state.apiBase = '';
  } else {
    const base = loadApiBase();
    state.apiBase = base;
    const input = $('#apiBaseInput');
    if (input) input.value = base;
    updateApiState(null, base ? '自定义：' + base : '/api 相对同源');

    const applyBtn = $('#btnApiBase');
    if (applyBtn) {
      applyBtn.addEventListener('click', () => {
        const v = (input ? input.value : '').trim().replace(/\/+$/, '');
        saveApiBase(v);
        state.apiBase = v;
        updateApiState(v ? true : null, v ? '已切换：' + v : '/api 相对同源');
        toast(v ? 'API 地址已更新：' + v : '已恢复为同源 /api');
        bus.emit('api-base-change', { base: v });
      });
    }
  }

  const fieldBox = $('#fieldDict');
  if (fieldBox) {
    fieldBox.addEventListener('click', (e) => {
      const it = e.target.closest('.field-item');
      if (!it) return;
      if (opts && typeof opts.onAddField === 'function') opts.onAddField(it.dataset.field);
    });
  }

  const refreshBtn = $('#btnRefreshMeta');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      bus.emit('refresh-request', { manual: true });
    });
  }
}