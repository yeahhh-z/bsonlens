// 查询历史与收藏: 自动记录查询条件与摘要, 支持收藏、恢复与恢复并执行

import { $, $$, esc, toast, bus, fmtMs } from './utils.js';
import { state, nextId } from './store.js';
import { newGroup, renderBuilder } from './builder.js';
import { syncTimeWindowUI } from './timewindow.js';
import { PAGE_SIZES } from './constants.js';
import { activateContext } from './connections.js';
import { askConfirm } from './confirm.js';

const LS_KEY = 'mqs_query_history_v1';
const LS_LIMIT_KEY = 'mqs_history_limit_v1';
export const DEFAULT_HISTORY_LIMIT = 100;
export const MIN_HISTORY_LIMIT = 1;
export const MAX_HISTORY_LIMIT = 2000;

const KIND_LABEL = { find: '查找', count: '计数', agg: '聚合', distinct: '去重', top: 'Top N' };
const STATUS_LABEL = { ok: '成功', empty: '无结果', error: '失败', cancelled: '已取消' };

let bound = false;
let historyTab = 'all';
let historySearch = '';
let historyCache = [];

function clampHistoryLimit(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_HISTORY_LIMIT;
  return Math.min(MAX_HISTORY_LIMIT, Math.max(MIN_HISTORY_LIMIT, n));
}

export function getHistoryLimit() {
  try {
    const raw = localStorage.getItem(LS_LIMIT_KEY);
    if (raw == null || raw === '') return DEFAULT_HISTORY_LIMIT;
    return clampHistoryLimit(raw);
  } catch (e) {
    return DEFAULT_HISTORY_LIMIT;
  }
}

function readStoredHistory() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => x && typeof x === 'object' && x.id) : [];
  } catch (e) {
    return [];
  }
}

// 仅保留最近 limit 条记录（包含收藏），防止 localStorage 无限增长
function pruneHistory(list) {
  const limit = getHistoryLimit();
  return (Array.isArray(list) ? list : []).slice(0, limit);
}

export function loadHistory() {
  return pruneHistory(readStoredHistory());
}

export function setHistoryLimit(value) {
  const limit = clampHistoryLimit(value);
  try { localStorage.setItem(LS_LIMIT_KEY, String(limit)); } catch (e) { /* ignore */ }
  const before = readStoredHistory();
  const pruned = saveHistory(before);
  bus.emit('history-change');
  bus.emit('history-limit-change', { limit });
  return { limit, before: before.length, after: pruned.length, removed: before.length - pruned.length };
}

export function saveHistory(list) {
  const pruned = pruneHistory(list);
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(pruned));
  } catch (e) { /* ignore */ }
  historyCache = pruned;
  return pruned;
}

export function syncHistoryLimitUi() {
  const limit = getHistoryLimit();
  const badge = $('#historyLimitBadge');
  if (badge) badge.textContent = `上限 ${limit} 条`;
  const input = $('#historyLimitInput');
  if (input && document.activeElement !== input) input.value = String(limit);
  const now = $('#historyLimitNow');
  if (now) now.textContent = `当前上限 ${limit} 条`;
}

function cloneJson(v) {
  try {
    return v == null ? v : JSON.parse(JSON.stringify(v));
  } catch (e) {
    return null;
  }
}

export function recordHistory(draft) {
  if (!draft) return null;
  const profile = (state.connections || []).find((c) => c.id === state.activeConnId) || null;
  const entry = {
    id: 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    ts: Date.now(),
    status: draft.status || 'ok',
    kind: draft.kind || 'find',
    connId: state.activeConnId || '',
    connName: profile ? profile.name : (state.activeConnId || ''),
    database: state.database || '',
    collection: state.collection || '',
    query: cloneJson(draft.query || {}) || {},
    elapsedMs: Math.max(0, Math.round(Number(draft.elapsedMs) || 0)),
    rowCount: draft.rowCount == null ? null : Number(draft.rowCount),
    total: draft.total == null ? null : Number(draft.total),
    errorKind: draft.errorKind ? String(draft.errorKind) : '',
    errorMessage: draft.errorMessage ? String(draft.errorMessage).slice(0, 240) : '',
    favorite: false,
  };
  const list = loadHistory();
  list.unshift(entry);
  saveHistory(list);
  bus.emit('history-change');
  return entry;
}

function toggleFavorite(id) {
  const list = loadHistory();
  const item = list.find((x) => x.id === id);
  if (!item) return;
  item.favorite = !item.favorite;
  saveHistory(list);
  bus.emit('history-change');
}

function deleteHistory(id) {
  const list = loadHistory().filter((x) => x.id !== id);
  saveHistory(list);
  bus.emit('history-change');
}

function clearNonFavorites() {
  const list = loadHistory();
  const kept = list.filter((x) => x.favorite);
  saveHistory(kept);
  bus.emit('history-change');
}

function formatTs(ts) {
  try {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  } catch (e) {
    return '—';
  }
}

function filterSummary(entry) {
  const q = entry.query || {};
  if (entry.kind === 'agg') {
    const n = Array.isArray(q.aggStages) ? q.aggStages.length : 0;
    return `聚合 ${n} 个阶段` + (q.aggUseFilter ? ' · 复用筛选' : ' · 不复用筛选');
  }
  if (entry.kind === 'distinct' || entry.kind === 'top') {
    return `字段 ${q.field || '—'}${q.limit ? ' · Top ' + q.limit : ''}`;
  }
  const filter = q.filter || {};
  const txt = Object.keys(filter).length ? JSON.stringify(filter) : '无筛选条件';
  const rawTag = q.filterMode === 'raw' ? '原始 JSON · ' : '';
  return `${rawTag}${txt.length > 130 ? txt.slice(0, 130) + '…' : txt}`;
}

function windowSummary(entry) {
  const q = entry.query || {};
  if (!q.timeField) return '无时间窗';
  if (q.winMode === 'relative') return `${q.timeField} · 最近 ${q.winRel || '1h'}`;
  return `${q.timeField} · 自定义`;
}

function itemHtml(entry) {
  const isFav = !!entry.favorite;
  const kindTxt = KIND_LABEL[entry.kind] || entry.kind;
  const statusTxt = STATUS_LABEL[entry.status] || entry.status;
  const rows = entry.kind === 'find'
    ? `${entry.rowCount == null ? '—' : entry.rowCount} 行${entry.total != null ? ' / 共 ' + entry.total + ' 条' : ''}`
    : (entry.rowCount == null ? '' : `${entry.rowCount} 条`);
  const err = entry.status === 'error' && entry.errorMessage
    ? `<div class="history-err">${esc(entry.errorKind || '错误')}：${esc(entry.errorMessage)}</div>`
    : '';
  return `<div class="history-item ${isFav ? 'is-fav' : ''}" data-id="${esc(entry.id)}">
    <button class="history-star" type="button" data-h-act="fav" data-id="${esc(entry.id)}"
      title="${isFav ? '取消收藏' : '收藏'}" aria-label="${isFav ? '取消收藏' : '收藏'}">${isFav ? '★' : '☆'}</button>
    <div class="history-main">
      <div class="history-line1">
        <span class="history-time">${esc(formatTs(entry.ts))}</span>
        <span class="history-tag kind">${esc(kindTxt)}</span>
        <span class="history-tag status-${esc(entry.status)}">${esc(statusTxt)}</span>
        <span class="history-conn">${esc(entry.connName || entry.connId || '—')} · ${esc(entry.database || '—')}.${esc(entry.collection || '—')}</span>
      </div>
      <div class="history-line2">${esc(filterSummary(entry))}</div>
      <div class="history-line3">
        <span>${esc(windowSummary(entry))}</span>
        <span>耗时 ${esc(fmtMs(entry.elapsedMs))}</span>
        ${rows ? `<span>${esc(rows)}</span>` : ''}
      </div>
      ${err}
    </div>
    <div class="history-actions">
      <button class="btn slim" type="button" data-h-act="restore" data-id="${esc(entry.id)}" title="只恢复连接/集合/筛选/时间窗等条件，不执行查询">恢复</button>
      <button class="btn slim primary" type="button" data-h-act="restore-run" data-id="${esc(entry.id)}" title="恢复条件并立即重新执行查询">恢复并执行</button>
      <button class="btn slim danger" type="button" data-h-act="delete" data-id="${esc(entry.id)}" title="删除该条历史">删除</button>
    </div>
  </div>`;
}

function renderHistoryList() {
  const box = $('#historyList');
  if (!box) return;
  let list = loadHistory();
  if (historyTab === 'fav') list = list.filter((x) => x.favorite);
  const q = historySearch.trim().toLowerCase();
  if (q) {
    list = list.filter((entry) => {
      const hay = [
        entry.connName, entry.database, entry.collection, KIND_LABEL[entry.kind] || entry.kind,
        filterSummary(entry), windowSummary(entry), JSON.stringify(entry.query || {}),
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }
  const clearBtn = $('#btnHistoryClear');
  if (clearBtn) clearBtn.disabled = !loadHistory().some((x) => !x.favorite);
  if (!list.length) {
    box.innerHTML = `<div class="history-empty">${historyTab === 'fav' ? '暂无收藏的查询记录' : '暂无查询历史；执行一次查询后会自动记录'}</div>`;
    return;
  }
  box.innerHTML = list.map(itemHtml).join('');
  historyCache = list;
}

function syncHistoryTabUi() {
  const saved = historyTab === 'saved';
  const listEl = $('#historyList');
  const panel = $('#savedQueriesPanel');
  const clearBtn = $('#btnHistoryClear');
  const searchEl = $('#historySearch');
  if (listEl) listEl.style.display = saved ? 'none' : '';
  if (panel) panel.hidden = !saved;
  if (clearBtn) clearBtn.style.display = saved ? 'none' : '';
  if (searchEl) {
    searchEl.placeholder = saved ? '搜索已保存名称 / 集合 / 条件…' : '搜索集合名 / 字段名 / 条件…';
  }
}

function setHistoryTab(tab) {
  historyTab = tab === 'fav' ? 'fav' : (tab === 'saved' ? 'saved' : 'all');
  $$('#historyTabs .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.historyTab === historyTab));
  syncHistoryTabUi();
  if (historyTab === 'saved') {
    bus.emit('saved-queries-open');
  } else {
    renderHistoryList();
  }
}

function openHistoryModal() {
  const modal = $('#historyModal');
  if (!modal) return;
  historyTab = 'all';
  historySearch = '';
  const search = $('#historySearch');
  if (search) search.value = '';
  $$('#historyTabs .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.historyTab === 'all'));
  syncHistoryTabUi();
  renderHistoryList();
  modal.classList.add('open');
}

function closeHistoryModal() {
  const modal = $('#historyModal');
  if (modal) modal.classList.remove('open');
}

function reidNode(it) {
  if (!it || typeof it !== 'object') return null;
  if (it.kind === 'group') return reidGroup(it);
  return {
    id: nextId(),
    kind: 'cond',
    field: it.field == null ? '' : String(it.field),
    op: it.op || 'eq',
    value: it.value == null ? '' : String(it.value),
    valueType: it.valueType || 'auto',
    custom: !!it.custom,
    enabled: it.enabled !== false,
  };
}

function reidGroup(g) {
  if (!g || typeof g !== 'object') return newGroup('and', []);
  const items = Array.isArray(g.items) ? g.items.map(reidNode).filter(Boolean) : [];
  const out = newGroup(g.logic === 'or' ? 'or' : 'and', items);
  if (g.enabled === false) out.enabled = false;
  return out;
}

function ensureSelectOption(sel, value) {
  if (!sel || !value) return;
  if (!Array.from(sel.options).some((o) => o.value === value)) {
    const op = document.createElement('option');
    op.value = value;
    op.textContent = value;
    sel.appendChild(op);
  }
  sel.value = value;
}

function applyEntry(entry) {
  const q = entry.query || {};
  state.rootGroup = reidGroup(q.rootGroup);
  if (q.filterMode === 'raw' && q.rawFilter && typeof q.rawFilter === 'object' && !Array.isArray(q.rawFilter)) {
    state.filterMode = 'raw';
    state.rawFilter = cloneJson(q.rawFilter);
    state.rawFilterText = typeof q.rawFilterText === 'string' && q.rawFilterText
      ? q.rawFilterText
      : JSON.stringify(state.rawFilter, null, 2);
  } else {
    state.filterMode = 'builder';
    state.rawFilter = null;
    state.rawFilterText = '';
  }

  const fields = Array.isArray(state.dateFields) ? state.dateFields.slice() : [];
  if (q.timeField && !fields.includes(q.timeField)) fields.push(q.timeField);
  if (fields.length) {
    fields.forEach((f) => {
      const already = Array.from(($('#winTimeField') || {}).options || []).some((o) => o.value === f);
      if (!already) {
        const sel = $('#winTimeField');
        if (sel) {
          const op = document.createElement('option');
          op.value = f;
          op.textContent = f;
          sel.appendChild(op);
        }
      }
    });
  }
  state.timeField = q.timeField && fields.includes(q.timeField) ? q.timeField : '';
  const tfSel = $('#winTimeField');
  if (tfSel) tfSel.value = state.timeField;
  state.winMode = q.winMode === 'absolute' ? 'absolute' : 'relative';
  state.winRel = q.winRel || '1h';
  const sinceEl = $('#winSince');
  const untilEl = $('#winUntil');
  if (sinceEl && q.winSince) sinceEl.value = q.winSince;
  if (untilEl && q.winUntil) untilEl.value = q.winUntil;
  syncTimeWindowUI();

  const sortSel = $('#optSort');
  if (sortSel && q.sort) ensureSelectOption(sortSel, q.sort);
  if ($('#optDir')) $('#optDir').value = q.dir === 'desc' ? 'desc' : 'asc';
  if ($('#optBodies') && typeof q.bodies === 'boolean') $('#optBodies').checked = q.bodies;
  if (q.pageSize && PAGE_SIZES.includes(Number(q.pageSize))) {
    state.pageSize = Number(q.pageSize);
    try { localStorage.setItem('mqs_page_size', String(state.pageSize)); } catch (e) { /* ignore */ }
  }
  if ($('#aggUseFilter') && typeof q.aggUseFilter === 'boolean') $('#aggUseFilter').checked = q.aggUseFilter;
  if (entry.kind === 'agg') {
    state.aggStages = cloneJson(q.aggStages || []) || [];
    state.aggTouched = true;
  }
  if (entry.kind === 'distinct') {
    ensureSelectOption($('#statDistinctField'), q.field || '');
  }
  if (entry.kind === 'top') {
    ensureSelectOption($('#statTopField'), q.field || '');
    if ($('#statTopLimit') && q.limit) $('#statTopLimit').value = q.limit;
  }

  // 恢复条件会清空当前窗口结果, 避免旧结果与旧分页快照继续显示
  state.findPage = null;
  state.resultState = { find: null, agg: null, stats: null };
  state.zoneDocs = { find: [], agg: [], stats: [] };
  state.zoneIds = { find: [], agg: [], stats: [] };
  state.explain = { find: null };

  const panel = entry.kind === 'agg' ? 'agg' : (entry.kind === 'distinct' || entry.kind === 'top' ? 'stats' : 'find');
  bus.emit('filter-mode-change', { mode: state.filterMode });
  renderBuilder();
  bus.emit('filter-change');
  bus.emit('window-change');
  bus.emit('switch-tab', panel);
  bus.emit('history-restored');
  bus.emit('workspace-result-cleared');
  import('./results.js').then((m) => {
    m.renderZone('find');
    m.renderZone('agg');
    m.renderZone('stats');
  }).catch(() => {});
}

export async function restoreEntry(entry, runAfter) {
  if (!(state.connections || []).some((c) => c.id === entry.connId)) {
    toast('该历史记录对应的连接配置已不存在或已删除');
    return;
  }
  closeHistoryModal();
  toast('正在切换连接与集合…');
  const res = await activateContext(entry.connId, entry.database, entry.collection);
  if (!res || !res.ok) {
    toast('恢复失败：' + ((res && res.message) || '无法打开该连接/集合'));
    return;
  }
  applyEntry(entry);
  toast(runAfter ? '已恢复条件，正在重新执行查询…' : '已恢复查询条件（可在右侧修改后执行）');
  if (runAfter) {
    setTimeout(() => bus.emit('history-restore-run', { entry, kind: entry.kind }), 60);
  }
}

export function initHistory() {
  if (bound) return;
  bound = true;
  // 初始化时按当前上限压缩一次历史存储，避免旧数据长期超出上限
  saveHistory(loadHistory());
  syncHistoryLimitUi();
  const btn = $('#btnHistory');
  const modal = $('#historyModal');
  if (btn) btn.addEventListener('click', openHistoryModal);
  if (modal) {
    ['#btnHistoryClose', '#btnHistoryDone'].forEach((sel) => {
      const el = $(sel);
      if (el) el.addEventListener('click', closeHistoryModal);
    });
    modal.addEventListener('mousedown', (e) => {
      if (e.target === modal) closeHistoryModal();
    });
  }
  const tabs = $('#historyTabs');
  if (tabs) {
    tabs.addEventListener('click', (e) => {
      const b = e.target.closest('[data-history-tab]');
      if (!b) return;
      setHistoryTab(b.dataset.historyTab);
    });
  }
  const search = $('#historySearch');
  if (search) {
    search.addEventListener('input', () => {
      historySearch = search.value || '';
      if (historyTab === 'saved') bus.emit('saved-queries-search', historySearch);
      else renderHistoryList();
    });
  }
  const clearBtn = $('#btnHistoryClear');
  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      if (!loadHistory().some((x) => !x.favorite)) {
        toast('没有可清空的非收藏记录');
        return;
      }
      const ok = await askConfirm({
        title: '清空非收藏历史',
        message: '确定清空所有非收藏的查询历史？\n收藏记录会保留。',
        confirmText: '确认清空',
        cancelText: '取消',
        danger: true,
      });
      if (!ok) return;
      clearNonFavorites();
      renderHistoryList();
      toast('已清空非收藏历史记录');
    });
  }
  const list = $('#historyList');
  if (list) {
    list.addEventListener('click', (e) => {
      const btnEl = e.target.closest('[data-h-act]');
      if (!btnEl) return;
      const act = btnEl.dataset.hAct;
      const id = btnEl.dataset.id;
      const entry = loadHistory().find((x) => x.id === id);
      if (!entry) {
        renderHistoryList();
        return;
      }
      if (act === 'fav') {
        toggleFavorite(id);
        renderHistoryList();
      } else if (act === 'delete') {
        deleteHistory(id);
        renderHistoryList();
        toast('已删除该条历史记录');
      } else if (act === 'restore') {
        restoreEntry(entry, false).catch((err) => toast('恢复失败：' + (err && err.message ? err.message : err)));
      } else if (act === 'restore-run') {
        restoreEntry(entry, true).catch((err) => toast('恢复失败：' + (err && err.message ? err.message : err)));
      }
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal && modal.classList.contains('open')) {
      e.stopPropagation();
      closeHistoryModal();
    }
  });
  bus.on('history-change', () => {
    if (modal && modal.classList.contains('open')) renderHistoryList();
  });
  bus.on('history-limit-change', () => {
    syncHistoryLimitUi();
    if (modal && modal.classList.contains('open')) renderHistoryList();
  });
}