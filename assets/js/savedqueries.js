// 已保存查询: 保存当前查询快照 / 重命名 / 删除 / 载入并执行 / 单条与全部导出 / 导入去重
// 存储键 mqs_saved_queries_v1, 最多 200 条; 列表渲染在历史弹窗的「已保存」页签内

import { $, esc, toast, bus } from './utils.js';
import { state } from './store.js';
import { buildExtraFilter } from './builder.js';
import { restoreEntry } from './history.js';
import { downloadText, safeFileName, stampNow } from './exporter.js';
import { askConfirm } from './confirm.js';

const LS_KEY = 'mqs_saved_queries_v1';
const MAX_SAVED = 200;
const KIND_LABEL = { find: '查找', count: '计数', agg: '聚合', distinct: '去重', top: 'Top N' };

let bound = false;
let savedSearch = '';
let savedTabActive = false;
let dialogMode = 'save'; // save | rename
let renameId = '';
let pendingEntry = null;
let pendingSummary = '';

function clonePlain(v) {
  try { return v == null ? null : JSON.parse(JSON.stringify(v)); } catch (e) { return null; }
}

function fmtTs(ts) {
  try {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  } catch (e) {
    return '—';
  }
}

function fmtShortStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function newId() {
  return 'sq' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function loadSavedQueries() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x) => x && typeof x === 'object' && x.id && x.name && x.query && typeof x.query === 'object')
      .slice(0, MAX_SAVED);
  } catch (e) {
    return [];
  }
}

function saveSavedQueries(list) {
  const pruned = (Array.isArray(list) ? list : []).slice(0, MAX_SAVED);
  try { localStorage.setItem(LS_KEY, JSON.stringify(pruned)); } catch (e) { /* ignore */ }
  return pruned;
}

function connNameById(connId) {
  const p = (state.connections || []).find((c) => c.id === connId);
  return p ? (p.name || p.id) : (connId || '');
}

function filterSummary(entry) {
  const q = entry.query || {};
  if (entry.kind === 'agg') {
    const n = Array.isArray(q.aggStages) ? q.aggStages.length : 0;
    return `聚合 ${n} 个阶段` + (q.aggUseFilter === false ? ' · 不复用筛选' : ' · 复用筛选');
  }
  const filter = q.filter && typeof q.filter === 'object' ? q.filter : (q.rawFilter || {});
  const txt = Object.keys(filter).length ? JSON.stringify(filter) : '无筛选条件';
  const rawTag = q.filterMode === 'raw' ? '原始 JSON · ' : '';
  if (entry.kind === 'distinct' || entry.kind === 'top' || entry.kind === 'count') {
    const bits = [];
    if (q.field) bits.push(`字段：${q.field}`);
    if (entry.kind === 'top' && q.limit) bits.push(`Top ${q.limit}`);
    bits.push(txt);
    return rawTag + bits.join(' · ');
  }
  return rawTag + (txt.length > 140 ? txt.slice(0, 140) + '…' : txt);
}

function captureCurrentQuery(zone) {
  let kind = zone === 'agg' ? 'agg' : 'find';
  const curKind = state.resultState && state.resultState[zone] ? state.resultState[zone].kind : '';
  if (curKind === 'count' || curKind === 'distinct' || curKind === 'top') kind = curKind;
  const bf = buildExtraFilter();
  if (bf.error) return { error: bf.error };
  const q = {
    rootGroup: clonePlain(state.rootGroup),
    filter: clonePlain(bf.filter || {}) || {},
    filterMode: state.filterMode === 'raw' ? 'raw' : 'builder',
    rawFilter: state.filterMode === 'raw' ? clonePlain(state.rawFilter) : null,
    rawFilterText: state.filterMode === 'raw' ? String(state.rawFilterText || '') : '',
    timeField: state.timeField || '',
    winMode: state.winMode,
    winRel: state.winRel,
    winSince: ($('#winSince') || {}).value || '',
    winUntil: ($('#winUntil') || {}).value || '',
    sort: ($('#optSort') || {}).value || '_id',
    dir: ($('#optDir') || {}).value || 'asc',
    bodies: $('#optBodies') ? $('#optBodies').checked : true,
    pageSize: state.pageSize,
    aggStages: clonePlain(state.aggStages || []) || [],
    aggUseFilter: $('#aggUseFilter') ? $('#aggUseFilter').checked : true,
    aggTouched: !!state.aggTouched,
  };
  if (kind === 'distinct') {
    q.field = ($('#statDistinctField') || {}).value || '';
  } else if (kind === 'top') {
    q.field = ($('#statTopField') || {}).value || '';
    const lim = Number(($('#statTopLimit') || {}).value);
    q.limit = Number.isFinite(lim) && lim > 0 ? lim : 10;
  }
  const profileName = connNameById(state.activeConnId);
  return {
    kind,
    connId: state.activeConnId || '',
    connName: profileName,
    database: state.database || '',
    collection: state.collection || '',
    query: q,
  };
}

function setSaveError(msg) {
  const box = $('#saveQueryError');
  if (!box) return;
  if (msg) {
    box.style.display = 'block';
    box.textContent = msg;
  } else {
    box.style.display = 'none';
    box.textContent = '';
  }
}

function openNameModal() {
  const modal = $('#saveQueryModal');
  if (!modal) return;
  setSaveError('');
  modal.classList.add('open');
  const input = $('#saveQueryName');
  setTimeout(() => {
    if (!input) return;
    input.focus();
    try { input.select(); } catch (e) { /* ignore */ }
  }, 30);
}

function closeSaveModal() {
  const modal = $('#saveQueryModal');
  if (modal) modal.classList.remove('open');
  pendingEntry = null;
  pendingSummary = '';
  setSaveError('');
}

export function openSaveQueryDialog(opts) {
  const zone = opts && opts.zone ? opts.zone : 'find';
  if (!state.activeConnId || !state.connected) {
    toast('请先登录连接并选择集合');
    return;
  }
  if (!state.database || !state.collection) {
    toast('请先选择数据库与集合');
    return;
  }
  const cap = captureCurrentQuery(zone);
  if (cap.error) {
    toast('当前筛选条件有误，无法保存：' + cap.error);
    return;
  }
  dialogMode = 'save';
  renameId = '';
  pendingEntry = cap;
  const kindTxt = KIND_LABEL[cap.kind] || cap.kind;
  pendingSummary = `${cap.connName} · ${cap.database}.${cap.collection} · ${kindTxt}\n条件：${filterSummary(cap)}`;
  const title = $('#saveQueryTitle');
  const label = $('#saveQueryLabel');
  const ok = $('#btnSaveQueryOk');
  const nameInput = $('#saveQueryName');
  const summary = $('#saveQuerySummary');
  if (title) title.textContent = '💾 保存查询';
  if (label) label.textContent = '查询名称 *';
  if (ok) ok.textContent = '保存';
  if (nameInput) nameInput.value = `${cap.collection || '查询'} ${kindTxt} ${fmtShortStamp()}`;
  if (summary) summary.textContent = pendingSummary;
  openNameModal();
}

function openRenameDialog(entry) {
  if (!entry) return;
  dialogMode = 'rename';
  renameId = entry.id;
  pendingEntry = null;
  pendingSummary = `${entry.connName || connNameById(entry.connId) || '—'} · ${entry.database || '—'}.${entry.collection || '—'} · ${KIND_LABEL[entry.kind] || entry.kind || ''}`;
  const title = $('#saveQueryTitle');
  const label = $('#saveQueryLabel');
  const ok = $('#btnSaveQueryOk');
  const nameInput = $('#saveQueryName');
  const summary = $('#saveQuerySummary');
  if (title) title.textContent = '✎ 重命名保存的查询';
  if (label) label.textContent = '新的查询名称 *';
  if (ok) ok.textContent = '保存名称';
  if (nameInput) nameInput.value = entry.name || '';
  if (summary) summary.textContent = pendingSummary;
  openNameModal();
}

function renderSavedPanel() {
  const panel = $('#savedQueriesPanel');
  if (!panel) return;
  const all = loadSavedQueries();
  const q = savedSearch.trim().toLowerCase();
  let list = all;
  if (q) {
    list = all.filter((e) => {
      const hay = [
        e.name, e.connName, e.connId, e.database, e.collection,
        KIND_LABEL[e.kind] || e.kind, filterSummary(e), JSON.stringify(e.query || {}),
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }
  const toolbar = `<div class="sq-toolbar">
    <span class="sq-count">已保存 ${all.length} / ${MAX_SAVED} 条${q ? ` · 匹配 ${list.length} 条` : ''}</span>
    <span class="flex-spacer"></span>
    <button class="btn slim" type="button" data-sq-act="import" title="从 JSON 文件导入保存的查询（按查询内容去重）">⤒ 导入 JSON</button>
    <button class="btn slim" type="button" data-sq-act="export-all" ${all.length ? '' : 'disabled'} title="导出全部已保存查询为 JSON">⤓ 导出全部</button>
  </div>`;
  if (!list.length) {
    panel.innerHTML = toolbar + `<div class="history-empty">${all.length
      ? '没有匹配的已保存查询'
      : '暂无保存的查询；在结果工具栏点击「💾 保存查询」即可保存当前条件'}</div>`;
    return;
  }
  const items = list.map((entry) => {
    const kindTxt = KIND_LABEL[entry.kind] || entry.kind || '查询';
    const connTxt = entry.connName || connNameById(entry.connId) || '—';
    return `<div class="history-item saved-item" data-id="${esc(entry.id)}">
      <div class="saved-star" aria-hidden="true">💾</div>
      <div class="history-main">
        <div class="history-line1">
          <span class="saved-name">${esc(entry.name)}</span>
          <span class="history-tag kind">${esc(kindTxt)}</span>
          <span class="history-conn">${esc(connTxt)} · ${esc(entry.database || '—')}.${esc(entry.collection || '—')}</span>
        </div>
        <div class="history-line2">${esc(filterSummary(entry))}</div>
        <div class="history-line3"><span>创建 ${esc(fmtTs(entry.createdAt))}</span>${entry.updatedAt && entry.updatedAt !== entry.createdAt ? `<span>更新 ${esc(fmtTs(entry.updatedAt))}</span>` : ''}</div>
      </div>
      <div class="history-actions">
        <button class="btn slim" type="button" data-sq-act="restore" data-id="${esc(entry.id)}" title="只载入条件，不执行查询">载入</button>
        <button class="btn slim primary" type="button" data-sq-act="restore-run" data-id="${esc(entry.id)}" title="载入条件并立即执行查询">载入并执行</button>
        <button class="btn slim" type="button" data-sq-act="rename" data-id="${esc(entry.id)}">重命名</button>
        <button class="btn slim" type="button" data-sq-act="export" data-id="${esc(entry.id)}" title="导出这条保存的查询为 JSON">导出</button>
        <button class="btn slim danger" type="button" data-sq-act="delete" data-id="${esc(entry.id)}">删除</button>
      </div>
    </div>`;
  }).join('');
  panel.innerHTML = toolbar + `<div class="saved-list">${items}</div>`;
}

function emitChange() {
  bus.emit('saved-queries-change');
  if (savedTabActive) renderSavedPanel();
}

async function commitName() {
  const input = $('#saveQueryName');
  const name = String(input ? input.value : '').trim();
  if (!name) {
    setSaveError('请输入查询名称');
    if (input) input.focus();
    return;
  }
  if (name.length > 120) {
    setSaveError('查询名称不能超过 120 个字符');
    return;
  }
  if (dialogMode === 'rename') {
    const list = loadSavedQueries();
    const item = list.find((x) => x.id === renameId);
    if (!item) {
      setSaveError('该保存的查询已不存在');
      return;
    }
    item.name = name;
    item.updatedAt = Date.now();
    saveSavedQueries(list);
    closeSaveModal();
    emitChange();
    toast(`已重命名为：${name}`);
    return;
  }
  if (!pendingEntry) {
    setSaveError('没有可保存的查询内容');
    return;
  }
  const list = loadSavedQueries();
  if (list.length >= MAX_SAVED) {
    setSaveError(`最多保存 ${MAX_SAVED} 条查询，请先删除不需要的已保存查询`);
    return;
  }
  const now = Date.now();
  const entry = {
    id: newId(),
    name,
    createdAt: now,
    updatedAt: now,
    kind: pendingEntry.kind,
    connId: pendingEntry.connId,
    connName: pendingEntry.connName,
    database: pendingEntry.database,
    collection: pendingEntry.collection,
    query: pendingEntry.query,
  };
  list.unshift(entry);
  saveSavedQueries(list);
  closeSaveModal();
  emitChange();
  toast(`已保存查询：${name}`);
}

function normValue(v) {
  if (Array.isArray(v)) return v.map(normValue);
  if (v && typeof v === 'object') {
    const out = {};
    Object.keys(v).sort().forEach((k) => { out[k] = normValue(v[k]); });
    return out;
  }
  return v;
}

function entrySignature(e) {
  let q = e && e.query ? e.query : {};
  try { q = normValue(JSON.parse(JSON.stringify(q))); } catch (err) { /* ignore */ }
  try {
    return JSON.stringify([
      e.connId || '', e.database || '', e.collection || '', e.kind || 'find', q,
    ]);
  } catch (err) {
    return '';
  }
}

async function exportOne(entry) {
  const payload = { app: 'BsonLens', type: 'mqs-saved-query', version: 1, exportedAt: new Date().toISOString(), entries: [entry] };
  const filename = `${safeFileName(entry.name || 'saved_query')}.saved-query.json`;
  const res = await downloadText(filename, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  if (res.method === 'clipboard' && res.ok) toast('当前环境下载受限，已复制该查询 JSON 到剪贴板');
  else if (res.ok) toast(`已导出查询：${res.filename}`);
  else toast('导出失败');
}

async function exportAll() {
  const list = loadSavedQueries();
  if (!list.length) { toast('暂无已保存的查询可导出'); return; }
  const payload = { app: 'BsonLens', type: 'mqs-saved-queries', version: 1, exportedAt: new Date().toISOString(), entries: list };
  const filename = `mqs_saved_queries_${stampNow()}.json`;
  const res = await downloadText(filename, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  if (res.method === 'clipboard' && res.ok) toast('当前环境下载受限，已复制全部已保存查询 JSON 到剪贴板');
  else if (res.ok) toast(`已导出 ${list.length} 条到 ${res.filename}`);
  else toast('导出失败');
}

function extractImportEntries(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return [];
  if (Array.isArray(data.entries)) return data.entries;
  if (data.entry && typeof data.entry === 'object') return [data.entry];
  if (data.name && data.query && typeof data.query === 'object') return [data];
  return [];
}

async function importFromText(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    toast('导入失败：文件不是合法 JSON（' + e.message + '）');
    return;
  }
  const rawEntries = extractImportEntries(data);
  if (!rawEntries.length) {
    toast('导入失败：未在文件中找到已保存查询条目');
    return;
  }
  let list = loadSavedQueries();
  const seen = new Set(list.map(entrySignature));
  let imported = 0;
  let duplicates = 0;
  let invalid = 0;
  let limited = 0;
  for (const raw of rawEntries) {
    if (!raw || typeof raw !== 'object' || !raw.query || typeof raw.query !== 'object' || Array.isArray(raw.query)) {
      invalid += 1;
      continue;
    }
    const kind = Object.prototype.hasOwnProperty.call(KIND_LABEL, raw.kind) ? raw.kind : 'find';
    const name = String(raw.name || '未命名查询').trim().slice(0, 120) || '未命名查询';
    const now = Date.now();
    const entry = {
      id: newId(),
      name,
      createdAt: Number.isFinite(Number(raw.createdAt)) && Number(raw.createdAt) > 0 ? Number(raw.createdAt) : now,
      updatedAt: Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0 ? Number(raw.updatedAt) : now,
      kind,
      connId: String(raw.connId || ''),
      connName: String(raw.connName || connNameById(String(raw.connId || '')) || ''),
      database: String(raw.database || ''),
      collection: String(raw.collection || ''),
      query: clonePlain(raw.query) || {},
    };
    const sig = entrySignature(entry);
    if (seen.has(sig)) {
      duplicates += 1;
      continue;
    }
    if (list.length >= MAX_SAVED) {
      limited += 1;
      continue;
    }
    seen.add(sig);
    list.push(entry);
    imported += 1;
  }
  if (imported) {
    saveSavedQueries(list);
    emitChange();
  }
  const bits = [`导入 ${imported} 条`];
  if (duplicates) bits.push(`跳过重复 ${duplicates} 条`);
  if (invalid) bits.push(`跳过无效 ${invalid} 条`);
  if (limited) bits.push(`超出上限 ${limited} 条`);
  toast(bits.join('，'));
}

export function initSavedQueries() {
  if (bound) return;
  bound = true;
  const modal = $('#saveQueryModal');
  if (modal) {
    modal.addEventListener('mousedown', (e) => { if (e.target === modal) closeSaveModal(); });
  }
  const input = $('#saveQueryName');
  if (input) {
    input.addEventListener('input', () => setSaveError(''));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeSaveModal();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        commitName();
      }
    });
  }
  ['#btnSaveQueryCancel', '#btnSaveQueryX'].forEach((id) => {
    const el = $(id);
    if (el) el.addEventListener('click', closeSaveModal);
  });
  const okBtn = $('#btnSaveQueryOk');
  if (okBtn) okBtn.addEventListener('click', commitName);

  const panel = $('#savedQueriesPanel');
  if (panel) {
    panel.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-sq-act]');
      if (!btn) return;
      const act = btn.dataset.sqAct;
      if (act === 'import') {
        const fileEl = $('#savedImportFile');
        if (fileEl) { fileEl.value = ''; fileEl.click(); }
        return;
      }
      if (act === 'export-all') {
        await exportAll();
        return;
      }
      const id = btn.dataset.id;
      const entry = loadSavedQueries().find((x) => x.id === id);
      if (!entry) {
        renderSavedPanel();
        toast('该保存的查询已不存在');
        return;
      }
      if (act === 'restore') {
        restoreEntry(entry, false).catch((err) => toast('载入失败：' + (err && err.message ? err.message : err)));
      } else if (act === 'restore-run') {
        restoreEntry(entry, true).catch((err) => toast('载入失败：' + (err && err.message ? err.message : err)));
      } else if (act === 'rename') {
        openRenameDialog(entry);
      } else if (act === 'export') {
        await exportOne(entry);
      } else if (act === 'delete') {
        const ok = await askConfirm({
          title: '删除已保存的查询',
          message: `确定删除已保存的查询「${entry.name}」？`,
          confirmText: '删除',
          cancelText: '取消',
          danger: true,
        });
        if (!ok) return;
        const list = loadSavedQueries().filter((x) => x.id !== id);
        saveSavedQueries(list);
        emitChange();
        toast('已删除保存的查询');
      }
    });
  }
  const fileEl = $('#savedImportFile');
  if (fileEl) {
    fileEl.addEventListener('change', async () => {
      const f = fileEl.files && fileEl.files[0];
      fileEl.value = '';
      if (!f) return;
      try {
        const text = await f.text();
        await importFromText(text);
      } catch (err) {
        toast('导入失败：' + (err && err.message ? err.message : err));
      }
    });
  }
  bus.on('saved-queries-open', () => {
    savedTabActive = true;
    const searchEl = $('#historySearch');
    savedSearch = searchEl ? (searchEl.value || '') : '';
    renderSavedPanel();
  });
  bus.on('saved-queries-search', (q) => {
    savedSearch = q || '';
    if (savedTabActive) renderSavedPanel();
  });
  bus.on('history-change', () => {
    if (savedTabActive && panel && !panel.hidden) renderSavedPanel();
  });
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || !e.shiftKey || e.altKey) return;
    if (String(e.key || '').toLowerCase() !== 's') return;
    const ae = document.activeElement || {};
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName || '') || ae.isContentEditable) return;
    if (document.querySelector('.modal-mask.open')) return;
    e.preventDefault();
    const zone = ['agg', 'stats'].includes(state.activePanel) ? state.activePanel : 'find';
    openSaveQueryDialog({ zone });
  });
}