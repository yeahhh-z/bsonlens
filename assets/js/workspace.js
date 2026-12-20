// 多窗口查询标签: 每个查询窗口独立保存连接上下文、筛选条件、时间窗、聚合阶段与查询结果
// 当前激活窗口直接使用全局 state, 切换时把旧窗口状态快照存入 tab, 再把目标窗口状态恢复到 state 并同步界面
// 本批增强: 双击/F2 重命名、右键菜单、拖拽排序、复制窗口、连接/运行徽标、Alt+数字/方向键、激活自动滚动

import { $, esc, toast, bus, fmtLocalWall } from './utils.js';
import { state } from './store.js';
import { newGroup } from './builder.js';
import { setTimeFields, syncTimeWindowUI } from './timewindow.js';
import { renderZone, closeDrawer } from './results.js';
import { syncWorkspaceConnectionUI } from './connections.js';
import { cancelWorkspaceRuns } from './runcontrol.js';

const WORKSPACE_KEYS = [
  'activeConnId', 'connected', 'serverVersion', 'databases', 'database', 'collection',
  'schema', 'schemaLoading', 'fieldDefs', 'largeFields', 'dateFields', 'indexes',
  'timeField', 'winMode', 'winRel', 'rootGroup', 'filterMode', 'rawFilter', 'rawFilterText', 'aggStages', 'aggTouched',
  'resultState', 'zoneDocs', 'zoneIds', 'view', 'colWidths', 'colOrder', 'colHidden', 'colPin', 'explain',
  'pageSize', 'findPage', 'activePanel',
];

let tabs = [];
let activeId = '';
let tabSeq = 0;
let restoring = false;
let renamingTabId = '';
let dragTabId = '';
let ctxTabId = '';
let bound = false;
const runningByWs = new Map(); // workspaceId -> Set(zone)

function nextWorkspaceId() {
  tabSeq += 1;
  return 'ws' + Date.now().toString(36) + tabSeq;
}

function cloneJson(v) {
  try { return v == null ? null : JSON.parse(JSON.stringify(v)); } catch (e) { return null; }
}

function captureUi() {
  return {
    sort: ($('#optSort') || {}).value || '',
    dir: ($('#optDir') || {}).value || 'asc',
    bodies: $('#optBodies') ? $('#optBodies').checked : true,
    aggUseFilter: $('#aggUseFilter') ? $('#aggUseFilter').checked : true,
    winSince: ($('#winSince') || {}).value || '',
    winUntil: ($('#winUntil') || {}).value || '',
  };
}

function captureWorkspace() {
  const ws = { state: {}, ui: captureUi() };
  for (const k of WORKSPACE_KEYS) ws.state[k] = state[k];
  ws.state.resultState = Object.assign({}, state.resultState || {});
  ws.state.zoneDocs = Object.assign({}, state.zoneDocs || {});
  ws.state.zoneIds = Object.assign({}, state.zoneIds || {});
  ws.state.view = Object.assign({}, state.view || {});
  ws.state.colWidths = Object.assign({}, state.colWidths || {});
  ws.state.colOrder = Array.isArray(state.colOrder) ? state.colOrder.slice() : [];
  ws.state.colHidden = {
    find: (state.colHidden && Array.isArray(state.colHidden.find)) ? state.colHidden.find.slice() : ['_id'],
    agg: (state.colHidden && Array.isArray(state.colHidden.agg)) ? state.colHidden.agg.slice() : [],
  };
  ws.state.colPin = Object.assign({ find: '', agg: '' }, state.colPin || {});
  ws.state.explain = {
    find: state.explain && state.explain.find && !state.explain.find.loading ? Object.assign({}, state.explain.find) : null,
  };
  try {
    ws.state.rawFilter = state.rawFilter && typeof state.rawFilter === 'object' && !Array.isArray(state.rawFilter)
      ? JSON.parse(JSON.stringify(state.rawFilter)) : null;
  } catch (e) {
    ws.state.rawFilter = null;
  }
  ws.state.filterMode = state.filterMode === 'raw' ? 'raw' : 'builder';
  ws.state.rawFilterText = typeof state.rawFilterText === 'string' ? state.rawFilterText : '';
  // 切换窗口时中断进行中的查询展示: 回调会检测 workspaceId 并丢弃过期响应
  ['find', 'agg', 'stats'].forEach((zone) => {
    const st = ws.state.resultState[zone];
    if (st && st.loading) ws.state.resultState[zone] = null;
  });
  return ws;
}

function defaultPickerRange() {
  const now = Date.now();
  const toInput = (ms) => fmtLocalWall(ms).replace(' ', 'T');
  return { winSince: toInput(now - 3600000), winUntil: toInput(now) };
}

function defaultSortField(wsState) {
  const names = (wsState.fieldDefs || []).map((f) => f.name);
  if (wsState.dateFields && wsState.dateFields.length) return wsState.dateFields[0];
  if (names.includes('_id')) return '_id';
  return names[0] || '_id';
}

function createNewWorkspace() {
  const ws = captureWorkspace();
  ws.state.rootGroup = newGroup('and', []);
  ws.state.filterMode = 'builder';
  ws.state.rawFilter = null;
  ws.state.rawFilterText = '';
  ws.state.aggStages = [];
  ws.state.aggTouched = false;
  ws.state.resultState = { find: null, agg: null, stats: null };
  ws.state.zoneDocs = { find: [], agg: [], stats: [] };
  ws.state.zoneIds = { find: [], agg: [], stats: [] };
  ws.state.view = { find: 'table', agg: 'table' };
  ws.state.findPage = null;
  ws.state.winMode = 'relative';
  ws.state.winRel = '1h';
  ws.state.activePanel = 'find';
  ws.state.schemaLoading = false;
  ws.state.fieldDefs = Array.isArray(state.fieldDefs) ? state.fieldDefs.slice() : [];
  ws.state.largeFields = Array.isArray(state.largeFields) ? state.largeFields.slice() : [];
  ws.state.dateFields = Array.isArray(state.dateFields) ? state.dateFields.slice() : [];
  ws.state.indexes = Array.isArray(state.indexes) ? state.indexes.slice() : [];
  if (!ws.state.dateFields.includes(state.timeField)) {
    ws.state.timeField = ws.state.dateFields[0] || '';
  }
  ws.state.colWidths = Object.assign({}, state.colWidths || {});
  ws.state.colOrder = Array.isArray(state.colOrder) ? state.colOrder.slice() : [];
  ws.state.colHidden = {
    find: (state.colHidden && Array.isArray(state.colHidden.find)) ? state.colHidden.find.slice() : ['_id'],
    agg: (state.colHidden && Array.isArray(state.colHidden.agg)) ? state.colHidden.agg.slice() : [],
  };
  ws.state.colPin = Object.assign({ find: '', agg: '' }, state.colPin || {});
  ws.state.explain = { find: null };
  const range = defaultPickerRange();
  ws.ui = {
    sort: defaultSortField(wsStateOf(ws)),
    dir: 'asc',
    bodies: true,
    aggUseFilter: true,
    winSince: range.winSince,
    winUntil: range.winUntil,
  };
  return ws;
}

function wsStateOf(ws) {
  return ws && ws.state ? ws.state : {};
}

function profileName(connId) {
  const profile = (state.connections || []).find((c) => c.id === connId);
  return profile ? profile.name : (connId || '');
}

function workspaceLabel(wsState) {
  if (!wsState) return '查询窗口';
  return wsState.collection || wsState.database || '查询窗口';
}

function compactConnName(name) {
  const s = String(name || '').trim();
  if (!s) return '未连接';
  return s.length > 6 ? s.slice(0, 5) + '…' : s;
}

function tabLabel(tab, wsState) {
  if (tab.customName) return tab.customName;
  return workspaceLabel(wsState);
}

function runningZonesFor(id) {
  return runningByWs.get(id) || null;
}

function renderTabs() {
  const box = $('#workspaceTabs');
  if (!box) return;
  const html = tabs.map((tab, idx) => {
    const wsState = tab.id === activeId ? state : wsStateOf(tab.ws);
    const autoLabel = workspaceLabel(wsState);
    const label = tabLabel(tab, wsState);
    const conn = wsState && wsState.activeConnId ? profileName(wsState.activeConnId) : '';
    const connected = !!(wsState && wsState.connected);
    const runSet = runningZonesFor(tab.id);
    const running = !!(runSet && runSet.size);
    const title = `窗口 ${idx + 1}${tab.customName ? ' · ' + autoLabel : ''} · ${conn || '未连接'} · ` +
      `${(wsState && wsState.database) || '—'}.${(wsState && wsState.collection) || '—'}${running ? ' · 查询运行中' : ''}`;
    const active = tab.id === activeId;
    let inner;
    if (renamingTabId === tab.id) {
      inner = `<span class="ws-tab-dot ${connected ? 'is-on' : ''}" aria-hidden="true"></span>
        <input class="ws-tab-rename" data-tab-rename="${esc(tab.id)}" value="${esc(tab.customName || autoLabel)}" maxlength="40" spellcheck="false" autocomplete="off" aria-label="重命名查询窗口">`;
    } else {
      const closeHtml = tabs.length > 1
        ? `<button class="ws-tab-close" type="button" data-tab-close="${esc(tab.id)}" title="关闭窗口" aria-label="关闭窗口 ${esc(label)}">✕</button>`
        : '';
      inner = `<span class="ws-tab-dot ${connected ? 'is-on' : ''}" aria-hidden="true"></span>
        <span class="ws-tab-label">${esc(label)}</span>
        ${running ? '<span class="ws-tab-run" title="查询运行中" aria-label="查询运行中">●</span>' : ''}
        <span class="ws-tab-conn ${connected ? 'is-on' : ''}" title="${connected ? '已连接' : '未连接'}：${esc(conn || '未连接')}">${esc(compactConnName(conn))}</span>
        ${closeHtml}`;
    }
    return `<div class="ws-tab${active ? ' active' : ''}${running ? ' is-running' : ''}" role="tab" tabindex="0" aria-selected="${active ? 'true' : 'false'}"
      draggable="${renamingTabId === tab.id ? 'false' : 'true'}"
      data-tab-id="${esc(tab.id)}" data-tab-idx="${idx + 1}" title="${esc(title)}">
      ${inner}
    </div>`;
  }).join('');
  box.innerHTML = html;
  const input = renamingTabId ? box.querySelector('.ws-tab-rename') : null;
  if (input) {
    requestAnimationFrame(() => {
      if (!input.isConnected) return;
      input.focus();
      try { input.select(); } catch (e) { /* ignore */ }
    });
  }
  scrollActiveTabIntoView(box);
}

function scrollActiveTabIntoView(box) {
  const active = box.querySelector('.ws-tab.active');
  if (!active) return;
  try {
    const ar = active.getBoundingClientRect();
    const br = box.getBoundingClientRect();
    if (ar.left < br.left) box.scrollLeft -= (br.left - ar.left) + 10;
    else if (ar.right > br.right) box.scrollLeft += (ar.right - br.right) + 10;
  } catch (e) { /* ignore */ }
}

function saveActiveTab() {
  const tab = tabs.find((t) => t.id === activeId);
  if (!tab) return;
  tab.ws = captureWorkspace();
}

function restoreWorkspace(ws) {
  if (!ws || !ws.state) return;
  closeDrawer();
  state.lastDoc = null;
  state.lastIdJson = null;
  const saved = ws.state;
  for (const k of WORKSPACE_KEYS) state[k] = saved[k];
  state.workspaceId = activeId;
  if (!state.rootGroup) state.rootGroup = newGroup('and', []);
  state.resultState = state.resultState || { find: null, agg: null, stats: null };
  state.zoneDocs = state.zoneDocs || { find: [], agg: [], stats: [] };
  state.zoneIds = state.zoneIds || { find: [], agg: [], stats: [] };
  state.view = state.view || { find: 'table', agg: 'table' };
  state.colHidden = state.colHidden && typeof state.colHidden === 'object'
    ? {
      find: Array.isArray(state.colHidden.find) ? state.colHidden.find : ['_id'],
      agg: Array.isArray(state.colHidden.agg) ? state.colHidden.agg : [],
    }
    : { find: ['_id'], agg: [] };
  state.colPin = Object.assign({ find: '', agg: '' }, state.colPin || {});
  state.explain = state.explain && typeof state.explain === 'object' ? state.explain : { find: null };
  state.filterMode = state.filterMode === 'raw' ? 'raw' : 'builder';
  if (state.rawFilter !== null && (typeof state.rawFilter !== 'object' || Array.isArray(state.rawFilter))) {
    state.rawFilter = null;
    if (state.filterMode === 'raw') state.filterMode = 'builder';
  }
  state.rawFilterText = typeof state.rawFilterText === 'string' ? state.rawFilterText : '';
  const ui = ws.ui || {};
  const aggUse = $('#aggUseFilter');
  if (aggUse) aggUse.checked = ui.aggUseFilter !== false;

  restoring = true;
  try {
    syncWorkspaceConnectionUI(ui);

    const suggested = state.schema && state.schema.suggested_time_field
      ? state.schema.suggested_time_field
      : '';
    setTimeFields(state.dateFields || [], suggested, false);
    const range = defaultPickerRange();
    const sinceEl = $('#winSince');
    const untilEl = $('#winUntil');
    if (sinceEl) sinceEl.value = ui.winSince || range.winSince;
    if (untilEl) untilEl.value = ui.winUntil || range.winUntil;
    syncTimeWindowUI();

    renderZone('find');
    renderZone('agg');
    renderZone('stats');

    bus.emit('filter-mode-change', { mode: state.filterMode });
    bus.emit('workspace-restored');
    bus.emit('filter-change');
    bus.emit('window-change');
    bus.emit('switch-tab', state.activePanel || 'find');
  } finally {
    restoring = false;
  }
  renderTabs();
}

function switchToTab(id) {
  if (!id || id === activeId) return;
  if (state.schemaLoading) {
    toast('正在读取字段，请稍候切换窗口');
    return;
  }
  const target = tabs.find((t) => t.id === id);
  if (!target) return;
  renamingTabId = '';
  closeWsCtxMenu();
  cancelWorkspaceRuns(activeId);
  saveActiveTab();
  activeId = id;
  if (target.ws) {
    restoreWorkspace(target.ws);
  } else {
    state.workspaceId = activeId;
    renderTabs();
  }
}

function addWorkspaceTab() {
  if (state.schemaLoading) {
    toast('正在读取字段，请稍候再新建窗口');
    return;
  }
  renamingTabId = '';
  closeWsCtxMenu();
  saveActiveTab();
  const ws = createNewWorkspace();
  const id = nextWorkspaceId();
  tabs.push({ id, ws, customName: '' });
  cancelWorkspaceRuns(activeId);
  activeId = id;
  restoreWorkspace(ws);
  toast('已新建查询窗口');
}

function closeWorkspaceTab(id) {
  if (tabs.length <= 1) return;
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  if (id === activeId && state.schemaLoading) {
    toast('正在读取字段，请稍候关闭窗口');
    return;
  }
  renamingTabId = '';
  closeWsCtxMenu();
  cancelWorkspaceRuns(id);
  runningByWs.delete(id);
  if (id !== activeId) {
    tabs.splice(idx, 1);
    renderTabs();
    return;
  }
  tabs.splice(idx, 1);
  const next = tabs[Math.min(idx, tabs.length - 1)];
  activeId = next.id;
  if (next.ws) {
    restoreWorkspace(next.ws);
  } else {
    state.workspaceId = activeId;
    renderTabs();
  }
}

function closeOtherTabs(keepId) {
  const keep = tabs.find((t) => t.id === keepId);
  if (!keep) return;
  renamingTabId = '';
  closeWsCtxMenu();
  tabs.forEach((t) => {
    if (t.id !== keepId) {
      cancelWorkspaceRuns(t.id);
      runningByWs.delete(t.id);
    }
  });
  tabs = [keep];
  if (keepId !== activeId) {
    cancelWorkspaceRuns(activeId);
    activeId = keepId;
    if (keep.ws) restoreWorkspace(keep.ws);
    else { state.workspaceId = activeId; renderTabs(); }
  } else {
    renderTabs();
  }
  toast('已关闭其他查询窗口');
}

function closeTabsToRight(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0 || idx >= tabs.length - 1) return;
  renamingTabId = '';
  closeWsCtxMenu();
  const remove = tabs.slice(idx + 1);
  const activeRemoved = remove.some((t) => t.id === activeId);
  remove.forEach((t) => {
    cancelWorkspaceRuns(t.id);
    runningByWs.delete(t.id);
  });
  tabs = tabs.slice(0, idx + 1);
  if (activeRemoved) {
    const target = tabs.find((t) => t.id === id);
    activeId = id;
    if (target && target.ws) restoreWorkspace(target.ws);
    else { state.workspaceId = activeId; renderTabs(); }
  } else {
    renderTabs();
  }
  toast('已关闭右侧查询窗口');
}

function duplicateWorkspaceTab(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  if (state.schemaLoading) {
    toast('正在读取字段，请稍候复制窗口');
    return;
  }
  renamingTabId = '';
  closeWsCtxMenu();
  const source = tabs[idx];
  let base;
  if (id === activeId) {
    base = captureWorkspace();
  } else {
    base = cloneJson(source.ws);
  }
  if (!base || !base.state) {
    toast('该窗口暂无可复制的状态');
    return;
  }
  let copied;
  try {
    copied = cloneJson(base);
  } catch (e) {
    toast('复制窗口失败：无法序列化窗口状态');
    return;
  }
  if (!copied || !copied.state) {
    toast('复制窗口失败');
    return;
  }
  // 复制窗口只保留连接、字段、筛选条件、时间窗与聚合阶段; 结果与运行态清空
  copied.state.resultState = { find: null, agg: null, stats: null };
  copied.state.zoneDocs = { find: [], agg: [], stats: [] };
  copied.state.zoneIds = { find: [], agg: [], stats: [] };
  copied.state.view = { find: 'table', agg: 'table' };
  copied.state.findPage = null;
  copied.state.explain = { find: null };
  copied.state.schemaLoading = false;
  copied.state.activePanel = 'find';
  const newId = nextWorkspaceId();
  const copyTab = {
    id: newId,
    ws: copied,
    customName: source.customName ? `${source.customName} 副本` : '',
  };
  const prevActive = activeId;
  saveActiveTab();
  cancelWorkspaceRuns(prevActive);
  tabs.splice(idx + 1, 0, copyTab);
  activeId = newId;
  restoreWorkspace(copied);
  toast('已复制查询窗口（已清空结果与运行状态）');
}

function startRenameTab(id) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  closeWsCtxMenu();
  renamingTabId = id;
  renderTabs();
}

function commitRenameTab(id, value) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) {
    renamingTabId = '';
    renderTabs();
    return;
  }
  const wsState = tab.id === activeId ? state : wsStateOf(tab.ws);
  const auto = workspaceLabel(wsState);
  const v = String(value == null ? '' : value).trim().slice(0, 40);
  tab.customName = v && v !== auto ? v : '';
  renamingTabId = '';
  renderTabs();
  if (tab.customName) toast(`已重命名查询窗口：${tab.customName}`);
}

function cancelRenameTab() {
  renamingTabId = '';
  renderTabs();
}

// ---------------- 标签右键菜单 ----------------
function closeWsCtxMenu() {
  const menu = $('#wsCtxMenu');
  if (menu) menu.hidden = true;
  ctxTabId = '';
}

function openWsCtxMenu(id, x, y) {
  const menu = $('#wsCtxMenu');
  if (!menu) return;
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  ctxTabId = id;
  const noOthers = tabs.length <= 1;
  const isLast = idx >= tabs.length - 1;
  menu.innerHTML = `
    <button class="ctx-item" type="button" data-ws-act="rename">✎ 重命名 <span class="ctx-key">F2</span></button>
    <button class="ctx-item" type="button" data-ws-act="duplicate">⧉ 复制窗口</button>
    <div class="ctx-sep"></div>
    <button class="ctx-item" type="button" data-ws-act="close" ${noOthers ? 'disabled' : ''}>✕ 关闭 <span class="ctx-key">中键</span></button>
    <button class="ctx-item" type="button" data-ws-act="close-others" ${noOthers ? 'disabled' : ''}>关闭其他窗口</button>
    <button class="ctx-item" type="button" data-ws-act="close-right" ${isLast ? 'disabled' : ''}>关闭右侧窗口</button>`;
  menu.hidden = false;
  menu.style.left = '0px';
  menu.style.top = '0px';
  const w = menu.offsetWidth || 180;
  const h = menu.offsetHeight || 180;
  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  menu.style.left = Math.max(6, Math.min(x, vw - w - 8)) + 'px';
  menu.style.top = Math.max(6, Math.min(y, vh - h - 8)) + 'px';
}

function onWsCtxClick(e) {
  const btn = e.target.closest('[data-ws-act]');
  if (!btn || btn.disabled) return;
  const act = btn.dataset.wsAct;
  const id = ctxTabId;
  closeWsCtxMenu();
  if (!id) return;
  if (act === 'rename') startRenameTab(id);
  else if (act === 'duplicate') duplicateWorkspaceTab(id);
  else if (act === 'close') closeWorkspaceTab(id);
  else if (act === 'close-others') closeOtherTabs(id);
  else if (act === 'close-right') closeTabsToRight(id);
}

// ---------------- 拖拽排序 ----------------
function clearDragMarks() {
  const box = $('#workspaceTabs');
  if (!box) return;
  box.querySelectorAll('.dragging, .drag-before, .drag-after').forEach((el) => {
    el.classList.remove('dragging', 'drag-before', 'drag-after');
  });
}

function reorderTabs(dragId, targetId, before) {
  const from = tabs.findIndex((t) => t.id === dragId);
  if (from < 0) return false;
  const dragged = tabs.splice(from, 1)[0];
  let targetIdx = tabs.findIndex((t) => t.id === targetId);
  if (targetIdx < 0) {
    tabs.splice(from, 0, dragged);
    return false;
  }
  if (!before) targetIdx += 1;
  tabs.splice(targetIdx, 0, dragged);
  return true;
}

function onRunState(e) {
  const d = e && e.detail ? e.detail : {};
  const zone = d.zone || 'find';
  const wid = d.workspaceId || activeId;
  if (!wid) return;
  let set = runningByWs.get(wid);
  if (!set) {
    set = new Set();
    runningByWs.set(wid, set);
  }
  if (d.running) set.add(zone);
  else set.delete(zone);
  if (!set.size) runningByWs.delete(wid);
  if (!renamingTabId) renderTabs();
}

export function initWorkspace() {
  if (bound) return;
  bound = true;
  const box = $('#workspaceTabs');
  if (!box) return;
  const firstId = nextWorkspaceId();
  tabs = [{ id: firstId, ws: null, customName: '' }];
  activeId = firstId;
  state.workspaceId = firstId;
  renderTabs();

  const addBtn = $('#btnWorkspaceAdd');
  if (addBtn) addBtn.addEventListener('click', addWorkspaceTab);
  box.addEventListener('wheel', (e) => {
    if (box.scrollWidth <= box.clientWidth + 1) return;
    const delta = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (!delta) return;
    const atStart = box.scrollLeft <= 0 && delta < 0;
    const atEnd = box.scrollLeft + box.clientWidth >= box.scrollWidth - 1 && delta > 0;
    if (atStart || atEnd) return;
    e.preventDefault();
    box.scrollLeft += delta;
  }, { passive: false });
  window.addEventListener('resize', () => scrollActiveTabIntoView(box));
  box.addEventListener('click', (e) => {
    if (e.target.closest('.ws-tab-rename')) return;
    const close = e.target.closest('[data-tab-close]');
    if (close) {
      e.stopPropagation();
      closeWorkspaceTab(close.dataset.tabClose);
      return;
    }
    const tab = e.target.closest('.ws-tab');
    if (tab) switchToTab(tab.dataset.tabId);
  });
  box.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    const tab = e.target.closest('.ws-tab');
    if (!tab) return;
    e.preventDefault();
    closeWorkspaceTab(tab.dataset.tabId);
  });
  box.addEventListener('dblclick', (e) => {
    if (e.target.closest('[data-tab-close]') || e.target.closest('.ws-tab-rename') || e.target.closest('[data-tab-add]')) return;
    const tab = e.target.closest('.ws-tab');
    if (!tab) return;
    e.preventDefault();
    startRenameTab(tab.dataset.tabId);
  });
  box.addEventListener('contextmenu', (e) => {
    const tab = e.target.closest('.ws-tab');
    if (!tab) return;
    e.preventDefault();
    e.stopPropagation();
    openWsCtxMenu(tab.dataset.tabId, e.clientX, e.clientY);
  });
  box.addEventListener('keydown', (e) => {
    const inp = e.target.closest('.ws-tab-rename');
    if (inp) {
      const id = inp.dataset.tabRename;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        commitRenameTab(id, inp.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelRenameTab();
      } else if (e.key === 'F2') {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    const tab = e.target.closest('.ws-tab');
    if (!tab) return;
    if (e.key === 'F2') {
      e.preventDefault();
      e.stopPropagation();
      startRenameTab(tab.dataset.tabId);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      switchToTab(tab.dataset.tabId);
    }
  });
  box.addEventListener('focusout', (e) => {
    const inp = e.target.closest('.ws-tab-rename');
    if (!inp) return;
    const id = inp.dataset.tabRename;
    if (renamingTabId === id) commitRenameTab(id, inp.value);
  });

  // 拖拽排序
  box.addEventListener('dragstart', (e) => {
    if (renamingTabId) { e.preventDefault(); return; }
    const tab = e.target.closest('.ws-tab');
    if (!tab) return;
    dragTabId = tab.dataset.tabId;
    tab.classList.add('dragging');
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragTabId);
    } catch (err) { /* ignore */ }
    closeWsCtxMenu();
  });
  box.addEventListener('dragover', (e) => {
    if (!dragTabId) return;
    const tab = e.target.closest('.ws-tab');
    if (!tab) return;
    const id = tab.dataset.tabId;
    if (id === dragTabId) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'move'; } catch (err) { /* ignore */ }
    const r = tab.getBoundingClientRect();
    const before = e.clientX < r.left + r.width / 2;
    box.querySelectorAll('.drag-before, .drag-after').forEach((el) => el.classList.remove('drag-before', 'drag-after'));
    tab.classList.add(before ? 'drag-before' : 'drag-after');
  });
  box.addEventListener('dragleave', (e) => {
    if (!dragTabId) return;
    const to = e.relatedTarget;
    if (!to || !box.contains(to)) {
      box.querySelectorAll('.drag-before, .drag-after').forEach((el) => el.classList.remove('drag-before', 'drag-after'));
    }
  });
  box.addEventListener('drop', (e) => {
    if (!dragTabId) return;
    const tab = e.target.closest('.ws-tab');
    if (!tab) return;
    e.preventDefault();
    const targetId = tab.dataset.tabId;
    const dragId = dragTabId;
    dragTabId = '';
    if (targetId === dragId) {
      clearDragMarks();
      return;
    }
    const r = tab.getBoundingClientRect();
    const before = e.clientX < r.left + r.width / 2;
    const changed = reorderTabs(dragId, targetId, before);
    clearDragMarks();
    if (changed) {
      renderTabs();
      toast('已调整查询窗口顺序');
    }
  });
  box.addEventListener('dragend', () => {
    dragTabId = '';
    clearDragMarks();
  });

  // 右键菜单事件
  const menu = $('#wsCtxMenu');
  if (menu) {
    menu.addEventListener('click', onWsCtxClick);
  }
  document.addEventListener('mousedown', (e) => {
    const m = $('#wsCtxMenu');
    if (m && !m.hidden && !e.target.closest('#wsCtxMenu')) closeWsCtxMenu();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const m = $('#wsCtxMenu');
    if (m && !m.hidden) {
      e.stopPropagation();
      closeWsCtxMenu();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (document.querySelector('.modal-mask.open')) return;
    const ae = document.activeElement || {};
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName || '') || ae.isContentEditable) return;
    if (/^[1-9]$/.test(e.key)) {
      const idx = Number(e.key) - 1;
      if (tabs[idx] && tabs[idx].id !== activeId) {
        e.preventDefault();
        switchToTab(tabs[idx].id);
      }
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (!tabs.length) return;
      const cur = tabs.findIndex((t) => t.id === activeId);
      const dir = e.key === 'ArrowLeft' ? -1 : 1;
      const ni = (cur + dir + tabs.length) % tabs.length;
      if (tabs[ni] && tabs[ni].id !== activeId) {
        e.preventDefault();
        switchToTab(tabs[ni].id);
      }
    }
  });
  window.addEventListener('resize', closeWsCtxMenu);
  window.addEventListener('blur', closeWsCtxMenu);

  document.addEventListener('mqs-run-state', onRunState);

  bus.on('schema-change', () => {
    if (!restoring && !renamingTabId) renderTabs();
  });
  bus.on('collection-change', () => {
    if (!restoring && !renamingTabId) renderTabs();
  });
}