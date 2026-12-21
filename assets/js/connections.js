// 连接管理: 多套连接配置 (新增/编辑/删除/本机加密记住密码)、登录、数据库/集合选择、
// 登录后自动采样字段字典并驱动时间字段/排序字段/大字段/预设/聚合模板

import { $, esc, toast, bus, fmtDocs } from './utils.js';
import { state } from './store.js';
import {
  getConnections, getMeta, getSchema, connectConnection,
  saveConnection, deleteConnection,
} from './api.js';
import { renderFieldDict } from './sidebar.js';
import { setTimeFields } from './timewindow.js';
import { askConfirm } from './confirm.js';

const LS_ACTIVE = 'mqs_active_conn';
const LS_SELECTIONS = 'mqs_conn_selection';

let modalBusy = false;
let lastSortKey = '';

function loadActive() {
  try { return localStorage.getItem(LS_ACTIVE) || ''; } catch (e) { return ''; }
}

function saveActive(id) {
  try {
    if (id) localStorage.setItem(LS_ACTIVE, id);
    else localStorage.removeItem(LS_ACTIVE);
  } catch (e) { /* ignore */ }
}

function loadSelectionMap() {
  try {
    const obj = JSON.parse(localStorage.getItem(LS_SELECTIONS) || '{}');
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch (e) {
    return {};
  }
}

function saveSelection(id, sel) {
  if (!id) return;
  try {
    const map = loadSelectionMap();
    map[id] = { database: sel.database || '', collection: sel.collection || '' };
    localStorage.setItem(LS_SELECTIONS, JSON.stringify(map));
  } catch (e) { /* ignore */ }
}

function loadSelection(id) {
  const map = loadSelectionMap();
  const s = map[id];
  return s && typeof s === 'object' ? s : null;
}

export function getActiveProfile() {
  return state.connections.find((c) => c.id === state.activeConnId) || null;
}

function setApiUi(ok, text) {
  const dot = $('#apiDot');
  const label = $('#apiText');
  if (dot) dot.className = 'api-dot' + (ok === true ? ' ok' : ok === false ? ' fail' : '');
  if (label) label.textContent = text;
}

function updateTopStatus(kind, text, title) {
  const pill = $('#connPill');
  const label = $('#connText');
  if (pill) {
    pill.className = 'conn-pill' + (kind ? ' ' + kind : '');
    pill.title = title || text || '';
  }
  if (label) label.textContent = text || '未连接';
}

function currentColInfo() {
  const db = (state.databases || []).find((d) => d.name === state.database);
  if (!db) return null;
  return (db.collections || []).find((c) => c.name === state.collection) || null;
}

function updateTree(message) {
  const dot = $('#connTree .tree-dot');
  if (dot) dot.classList.toggle('off', !state.connected);
  const profile = getActiveProfile();
  const ciName = $('#ciName');
  const ciServer = $('#ciServer');
  const ciDocs = $('#ciDocs');
  const ciIndexes = $('#ciIndexes');
  if (ciName) ciName.textContent = profile ? profile.name : '未连接';
  if (!state.connected) {
    if (ciServer) ciServer.textContent = message || '未连接 — 点击「连接」登录并读取字段';
    if (ciDocs) ciDocs.textContent = '—';
    if (ciIndexes) ciIndexes.textContent = '—';
    return;
  }
  if (ciServer) ciServer.textContent = `MongoDB ${state.serverVersion || '?'} · 可见数据库 ${(state.databases || []).length} 个`;
  const colInfo = currentColInfo();
  if (ciDocs) {
    ciDocs.textContent = state.collection
      ? `${state.database}.${state.collection} · 约 ${fmtDocs(colInfo && colInfo.estimated_docs)} 文档 · 字段 ${state.fieldDefs.length} 个`
      : '未选择集合';
  }
  if (ciIndexes) {
    const idxs = Array.isArray(state.indexes) ? state.indexes : [];
    ciIndexes.textContent = idxs.length
      ? '索引: ' + idxs.map((ix) => `${ix.name}(${(ix.keys || []).join('+')})${ix.unique ? '唯一' : ''}`).join(' / ')
      : '索引: —';
  }
}

function renderConnSelect() {
  const sel = $('#connSelect');
  if (!sel) return;
  if (!state.connections.length) {
    sel.innerHTML = '<option value="">（暂无连接配置，点击 ＋ 新建）</option>';
    sel.value = '';
    return;
  }
  sel.innerHTML = state.connections.map((c) =>
    `<option value="${esc(c.id)}">${esc(c.name)}${c.has_password ? ' 🔒' : ''}</option>`
  ).join('');
  if (state.activeConnId && state.connections.some((c) => c.id === state.activeConnId)) {
    sel.value = state.activeConnId;
  } else {
    state.activeConnId = state.connections[0].id;
    saveActive(state.activeConnId);
    sel.value = state.activeConnId;
  }
}

function updateConnButtons() {
  const has = !!getActiveProfile();
  ['#btnConnEdit', '#btnConnDelete', '#btnConnLogin'].forEach((id) => {
    const btn = $(id);
    if (btn) btn.disabled = !has;
  });
}

function populateDbSelect(selected) {
  const sel = $('#dbSelect');
  if (!sel) return;
  const dbs = state.databases || [];
  if (!dbs.length) {
    sel.innerHTML = '<option value="">（无数据库）</option>';
    sel.value = '';
    return;
  }
  sel.innerHTML = dbs.map((d) => `<option value="${esc(d.name)}">${esc(d.name)}</option>`).join('');
  sel.value = selected && dbs.some((d) => d.name === selected) ? selected : dbs[0].name;
}

function populateColSelect(selected) {
  const sel = $('#colSelect');
  if (!sel) return;
  const db = (state.databases || []).find((d) => d.name === state.database);
  const cols = db && Array.isArray(db.collections) ? db.collections : [];
  if (!cols.length) {
    sel.innerHTML = '<option value="">（无集合）</option>';
    sel.value = '';
    return;
  }
  sel.innerHTML = cols.map((c) => `<option value="${esc(c.name)}">${esc(c.name)}</option>`).join('');
  sel.value = selected && cols.some((c) => c.name === selected) ? selected : cols[0].name;
}

function populateSortOptions() {
  const sel = $('#optSort');
  if (!sel) return;
  const fields = (state.fieldDefs || []).map((f) => f.name);
  if (!fields.length) {
    lastSortKey = '';
    sel.innerHTML = '<option value="_id">_id</option>';
    return;
  }
  const key = `${state.activeConnId}::${state.database}.${state.collection}`;
  const sameCollection = key === lastSortKey;
  lastSortKey = key;
  const prev = sel.value;
  let target = prev;
  if (!sameCollection || !fields.includes(target)) {
    if (state.dateFields.length) target = state.dateFields[0];
    else if (fields.includes('_id')) target = '_id';
    else target = fields[0];
  }
  const dateSet = new Set(state.dateFields || []);
  sel.innerHTML = fields.map((n) => `<option value="${esc(n)}">${esc(n)}${dateSet.has(n) ? '（日期）' : ''}</option>`).join('');
  sel.value = target;
}

function updateBodiesLabel() {
  const label = $('#optBodiesLabel');
  if (!label) return;
  const large = state.largeFields || [];
  if (large.length) {
    label.textContent = `显示大字段内容（${large.join(' / ')}；每页≤50 条）`;
  } else {
    label.textContent = '显示全部字段内容（当前集合未识别到大字段）';
  }
}

function mapSchemaField(f) {
  const typeMap = {
    date: 'datetime',
    datetime: 'datetime',
    int: 'int',
    long: 'int',
    double: 'double',
    decimal: 'decimal',
    string: 'string',
    bool: 'boolean',
    boolean: 'boolean',
    object: 'object',
    array: 'array',
    objectId: 'objectId',
    null: 'null',
    mixed: 'mixed',
    unknown: 'unknown',
  };
  return {
    name: f.name,
    type: typeMap[f.type] || f.type || 'unknown',
    rawType: f.type || 'unknown',
    indexed: !!f.indexed,
    count: f.count || 0,
    isDate: !!f.is_date,
    large: !!f.large,
  };
}

function clearSchemaView(message) {
  state.schema = null;
  state.schemaLoading = false;
  state.fieldDefs = [];
  state.largeFields = [];
  state.dateFields = [];
  state.indexes = [];
  renderFieldDict();
  setTimeFields([], '', true);
  populateSortOptions();
  updateBodiesLabel();
  updateTree(message);
  bus.emit('schema-change');
  bus.emit('window-change');
}

function resetConnectedState(message) {
  state.connected = false;
  state.serverVersion = '';
  state.databases = [];
  state.database = '';
  state.collection = '';
  state.schema = null;
  state.schemaLoading = false;
  state.fieldDefs = [];
  state.largeFields = [];
  state.dateFields = [];
  state.indexes = [];
  populateDbSelect('');
  populateColSelect('');
  renderFieldDict();
  setTimeFields([], '', true);
  populateSortOptions();
  updateBodiesLabel();
  updateTree(message);
  bus.emit('collection-change');
  bus.emit('schema-change');
  bus.emit('window-change');
}

function firstNonSystemDb(databases) {
  const list = Array.isArray(databases) ? databases : [];
  const sys = new Set(['admin', 'local', 'config']);
  return list.find((d) => !sys.has(d.name) && (d.collections || []).length) ||
    list.find((d) => (d.collections || []).length) ||
    list[0] || null;
}

function pickDbCol(dbs, preferredDb, preferredCol) {
  const list = Array.isArray(dbs) ? dbs : [];
  let db = list.find((d) => d.name === preferredDb);
  if (!db) db = firstNonSystemDb(list);
  if (!db) return { database: '', collection: '' };
  const cols = db.collections || [];
  let col = cols.find((c) => c.name === preferredCol);
  if (!col) col = cols[0];
  return { database: db.name, collection: col ? col.name : '' };
}

async function loadSchema(resetTimeDefault = true) {
  const myWorkspace = state.workspaceId;
  const connId = state.activeConnId;
  const db = state.database;
  const col = state.collection;
  if (!state.connected || !connId || !db || !col) {
    clearSchemaView('未选择集合');
    return;
  }
  state.schemaLoading = true;
  renderFieldDict();
  updateTree('正在采样字段…');
  const res = await getSchema(connId, db, col, 200);
  // 请求期间用户又切了集合/连接/查询窗口: 丢弃过期响应
  if (state.workspaceId !== myWorkspace || state.activeConnId !== connId || state.database !== db || state.collection !== col) return;
  state.schemaLoading = false;
  if (!res || !res.ok) {
    const msg = String((res && res.message) || '未知错误').split('\n')[0];
    clearSchemaView('字段读取失败：' + msg);
    toast('字段读取失败：' + msg);
    return;
  }
  const data = res.data || {};
  state.schema = data;
  state.fieldDefs = Array.isArray(data.fields) ? data.fields.map(mapSchemaField) : [];
  state.largeFields = Array.isArray(data.large_fields) ? data.large_fields : [];
  state.indexes = Array.isArray(data.indexes) ? data.indexes : [];
  state.dateFields = Array.isArray(data.date_fields) ? data.date_fields : [];
  setTimeFields(state.dateFields, data.suggested_time_field || '', resetTimeDefault);
  renderFieldDict();
  populateSortOptions();
  updateBodiesLabel();
  updateTree();
  bus.emit('schema-change');
  bus.emit('window-change');
}

// 获取/建立当前连接; 返回 true 表示已连接
async function connectActive(opts = {}) {
  const myWorkspace = state.workspaceId;
  const profile = getActiveProfile();
  if (!profile) {
    updateTopStatus('', '未配置连接');
    toast('请先新建或选择一个连接配置');
    return false;
  }
  if (profile.username && !profile.has_password && !profile.has_session_password) {
    openConnModal(profile, {
      focusPwd: true,
      hint: '该连接配置了用户名但尚未保存密码，请输入密码后点击「保存并登录」。',
    });
    return false;
  }
  updateTopStatus('checking', '连接中…');
  updateTree('正在连接 MongoDB…');
  const res = await connectConnection(profile.id);
  if (state.workspaceId !== myWorkspace) return false;
  if (!res || !res.ok) {
    const full = String((res && res.message) || '未知错误');
    state.connected = false;
    updateTopStatus('fail', '连接失败', full);
    updateTree('连接失败：' + full.split('\n')[0]);
    toast('连接失败：' + full.split('\n')[0]);
    if (res && res.kind === 'AUTH-FAILED') {
      openConnModal(profile, {
        focusPwd: true,
        hint: '登录失败：请检查用户名、密码、authSource 后重新保存并登录。\n' + full.split('\n')[0],
      });
    }
    return false;
  }
  const data = res.data || {};
  state.connected = true;
  state.serverVersion = data.server || '';
  state.databases = Array.isArray(data.databases) ? data.databases : [];

  const saved = loadSelection(profile.id) || {};
  const picked = pickDbCol(
    state.databases,
    opts.targetDb || saved.database || profile.database || state.database || '',
    opts.targetCol || saved.collection || profile.collection || state.collection || ''
  );
  state.database = picked.database;
  state.collection = picked.collection;
  populateDbSelect(state.database);
  populateColSelect(state.collection);
  saveSelection(profile.id, { database: state.database, collection: state.collection });
  updateTopStatus('ok', `已连接 · ${profile.name}`, `MongoDB ${state.serverVersion || '?'} · ${state.database}.${state.collection}`);
  updateTree();
  if (state.database && state.collection) {
    await loadSchema(!opts.preserve);
  } else {
    clearSchemaView('该连接下没有可见的业务集合');
  }
  return true;
}

async function reloadCurrentMeta(manual) {
  const myWorkspace = state.workspaceId;
  const profile = getActiveProfile();
  if (!profile) return;
  const res = await getMeta(profile.id);
  if (state.workspaceId !== myWorkspace) return;
  if (!res || !res.ok) {
    const msg = String((res && res.message) || '未知错误').split('\n')[0];
    state.connected = false;
    updateTopStatus('fail', '刷新失败', msg);
    updateTree('刷新失败：' + msg);
    toast('刷新失败：' + msg);
    return;
  }
  const data = res.data || {};
  state.connected = true;
  state.serverVersion = data.server || state.serverVersion;
  state.databases = Array.isArray(data.databases) ? data.databases : [];

  let picked = pickDbCol(state.databases, state.database, state.collection);
  const changed = picked.database !== state.database || picked.collection !== state.collection;
  state.database = picked.database;
  state.collection = picked.collection;
  populateDbSelect(state.database);
  populateColSelect(state.collection);
  saveSelection(profile.id, { database: state.database, collection: state.collection });
  updateTopStatus('ok', `已连接 · ${profile.name}`, `MongoDB ${state.serverVersion || '?'} · ${state.database}.${state.collection}`);
  if (changed) bus.emit('collection-change');
  if (state.database && state.collection) await loadSchema(false);
  else clearSchemaView('该连接下没有可见的业务集合');
  if (manual) toast('连接信息与字段已刷新');
}

async function refreshConnections(autoConnect, opts = {}) {
  const res = await getConnections();
  if (!res || !res.ok) {
    const msg = String((res && res.message) || '本地桥接服务不可用').split('\n')[0];
    setApiUi(false, '桥接服务不可用');
    updateTopStatus('fail', '本地服务不可用', msg);
    updateTree('桥接服务不可用：' + msg);
    if (opts.manual) toast('读取连接配置失败：' + msg);
    return false;
  }
  setApiUi(true, '本地桥接服务正常' + (state.apiBase ? '（自定义 ' + state.apiBase + '）' : '（同源 /api）'));
  state.connections = Array.isArray(res.data && res.data.connections) ? res.data.connections : [];
  let active = loadActive() || state.activeConnId || '';
  if (!state.connections.some((c) => c.id === active)) active = state.connections[0] ? state.connections[0].id : '';
  state.activeConnId = active;
  saveActive(active);
  renderConnSelect();
  updateConnButtons();
  if (!state.connections.length) {
    if (autoConnect || opts.manual) {
      resetConnectedState('暂无连接配置，点击 ＋ 新建连接');
      updateTopStatus('', '未配置连接');
    }
    return true;
  }
  if (autoConnect) {
    if (!opts.keepState) resetConnectedState('正在连接…');
    await connectActive({ manual: !!opts.manual });
  }
  return true;
}

// ---------------- 连接配置编辑弹窗 ----------------
function setConnModalError(msg) {
  const box = $('#connModalError');
  if (!box) return;
  if (msg) {
    box.style.display = 'block';
    box.textContent = msg;
  } else {
    box.style.display = 'none';
    box.textContent = '';
  }
}

function openConnModal(profile, opts = {}) {
  const modal = $('#connModal');
  if (!modal) return;
  setConnModalError('');
  $('#connModalTitle').textContent = profile ? '编辑连接配置' : '新建连接配置';
  $('#connFieldId').value = profile ? profile.id : '';
  $('#connFieldName').value = profile ? (profile.name || '') : '';
  $('#connFieldUri').value = profile ? (profile.uri || '') : '';
  $('#connFieldUser').value = profile ? (profile.username || '') : '';
  $('#connFieldAuthSource').value = profile ? (profile.auth_source || '') : '';
  $('#connFieldDb').value = profile ? (profile.database || '') : '';
  $('#connFieldCol').value = profile ? (profile.collection || '') : '';
  $('#connFieldTls').checked = !!(profile && profile.tls);
  $('#connFieldDirect').checked = profile ? !!profile.direct : true;
  $('#connFieldRemember').checked = profile ? !!profile.remember_password : true;
  const pwd = $('#connFieldPwd');
  pwd.value = '';
  if (profile && profile.has_password) pwd.placeholder = '已加密保存（留空保持不变）';
  else if (profile && profile.has_session_password) pwd.placeholder = '本次会话已记住（留空保持）';
  else pwd.placeholder = '密码（可选）';
  const hint = $('#connModalHint');
  if (hint) {
    let text = '密码由 Windows DPAPI 以当前登录用户加密后保存在本机 connections.json，页面与接口均不回传明文密码。留空密码表示保持原密码。';
    if (profile && profile.has_password && profile.remember_password) text += ' 当前状态：已记住密码。';
    if (profile && profile.has_session_password && !profile.has_password) text += ' 当前状态：仅本次服务进程内临时记住，重启服务后需重新输入。';
    if (opts.hint) text = opts.hint + '\n' + text;
    hint.textContent = text;
  }
  modal.classList.add('open');
  setTimeout(() => {
    const target = opts.focusPwd ? pwd : $('#connFieldName');
    if (target) target.focus();
  }, 30);
}

function closeConnModal() {
  const modal = $('#connModal');
  if (modal) modal.classList.remove('open');
  setConnModalError('');
}

async function saveFromModal(andLogin) {
  if (modalBusy) return;
  const id = ($('#connFieldId').value || '').trim();
  const name = ($('#connFieldName').value || '').trim();
  const uri = ($('#connFieldUri').value || '').trim();
  if (!name) { setConnModalError('请填写连接名称'); return; }
  if (!uri) { setConnModalError('请填写 MongoDB 地址（例如 127.0.0.1:27017 或 mongodb://host:27017）'); return; }
  const payload = {
    name,
    uri,
    username: ($('#connFieldUser').value || '').trim(),
    auth_source: ($('#connFieldAuthSource').value || '').trim(),
    database: ($('#connFieldDb').value || '').trim(),
    collection: ($('#connFieldCol').value || '').trim(),
    tls: !!$('#connFieldTls').checked,
    direct: !!$('#connFieldDirect').checked,
    remember_password: !!$('#connFieldRemember').checked,
  };
  if (id) payload.id = id;
  const pwdVal = $('#connFieldPwd').value || '';
  if (pwdVal !== '') payload.password = pwdVal;

  modalBusy = true;
  const btn = andLogin ? $('#btnConnModalSaveLogin') : $('#btnConnModalSaveOnly');
  const other = andLogin ? $('#btnConnModalSaveOnly') : $('#btnConnModalSaveLogin');
  const orig = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
  if (other) other.disabled = true;
  try {
    const res = await saveConnection(payload);
    if (!res || !res.ok) {
      setConnModalError(String((res && res.message) || '保存失败'));
      return;
    }
    const saved = res.data && res.data.connection;
    closeConnModal();
    if (saved && saved.id) {
      state.activeConnId = saved.id;
      saveActive(saved.id);
    }
    await refreshConnections(false, { manual: false });
    resetConnectedState('配置已保存 — 点击「连接」登录并读取字段');
    updateTopStatus('', '未连接 · 点击「连接」');
    toast(andLogin ? '已保存，正在登录…' : '连接配置已保存');
    if (andLogin) await connectActive({ manual: true });
  } finally {
    modalBusy = false;
    if (btn) { btn.disabled = false; btn.textContent = orig; }
    if (other) other.disabled = false;
  }
}

async function handleDeleteProfile() {
  const profile = getActiveProfile();
  if (!profile) return;
  const ok = await askConfirm({
    title: '删除连接配置',
    message: `确定删除连接配置「${profile.name}」？\n仅删除本机保存的连接配置与加密密码，不会删除 MongoDB 数据。`,
    confirmText: '删除配置',
    cancelText: '取消',
    danger: true,
  });
  if (!ok) return;
  const res = await deleteConnection(profile.id);
  if (!res || !res.ok) {
    toast('删除失败：' + String((res && res.message) || '未知错误').split('\n')[0]);
    return;
  }
  try {
    const map = loadSelectionMap();
    delete map[profile.id];
    localStorage.setItem(LS_SELECTIONS, JSON.stringify(map));
  } catch (e) { /* ignore */ }
  state.connections = state.connections.filter((c) => c.id !== profile.id);
  state.activeConnId = '';
  saveActive('');
  toast('已删除连接配置：' + profile.name);
  // 切换目标连接前清空旧连接的结果与 schema，避免同库同集合时残留上一套连接的数据
  await refreshConnections(true, { manual: true });
}

async function handleRefresh(manual) {
  await refreshConnections(false, { manual: false });
  if (!state.activeConnId) {
    if (manual) toast('暂无连接配置，请点击 ＋ 新建');
    return;
  }
  if (state.connected && state.collection) {
    await reloadCurrentMeta(manual);
  } else {
    await connectActive({ manual: true });
  }
}

function bindConnEvents() {
  const sel = $('#connSelect');
  if (sel) {
    sel.addEventListener('change', async () => {
      const val = sel.value || '';
      if (!val || val === state.activeConnId) return;
      state.activeConnId = val;
      saveActive(val);
      updateConnButtons();
      resetConnectedState('正在连接…');
      await connectActive({ manual: true });
    });
  }

  const newBtn = $('#btnConnNew');
  if (newBtn) newBtn.addEventListener('click', () => openConnModal(null));
  const editBtn = $('#btnConnEdit');
  if (editBtn) editBtn.addEventListener('click', () => openConnModal(getActiveProfile() || null));
  const delBtn = $('#btnConnDelete');
  if (delBtn) delBtn.addEventListener('click', () => { handleDeleteProfile().catch((e) => toast('删除失败：' + e)); });
  const loginBtn = $('#btnConnLogin');
  if (loginBtn) loginBtn.addEventListener('click', () => { connectActive({ manual: true }); });

  const dbSel = $('#dbSelect');
  if (dbSel) {
    dbSel.addEventListener('change', async () => {
      const val = dbSel.value || '';
      state.database = val;
      const db = (state.databases || []).find((d) => d.name === val);
      const cols = db && Array.isArray(db.collections) ? db.collections : [];
      state.collection = cols.length ? cols[0].name : '';
      populateColSelect(state.collection);
      saveSelection(state.activeConnId, { database: state.database, collection: state.collection });
      bus.emit('collection-change');
      if (state.database && state.collection) await loadSchema(true);
      else clearSchemaView('该数据库没有可见集合');
    });
  }
  const colSel = $('#colSelect');
  if (colSel) {
    colSel.addEventListener('change', async () => {
      state.collection = colSel.value || '';
      saveSelection(state.activeConnId, { database: state.database, collection: state.collection });
      bus.emit('collection-change');
      if (state.database && state.collection) await loadSchema(true);
      else clearSchemaView('请选择集合');
    });
  }

  // 连接弹窗按钮
  const modal = $('#connModal');
  const closeBtn = $('#btnConnModalClose');
  const cancelBtn = $('#btnConnModalCancel');
  const saveOnly = $('#btnConnModalSaveOnly');
  const saveLogin = $('#btnConnModalSaveLogin');
  if (closeBtn) closeBtn.addEventListener('click', closeConnModal);
  if (cancelBtn) cancelBtn.addEventListener('click', closeConnModal);
  if (saveOnly) saveOnly.addEventListener('click', () => { saveFromModal(false); });
  if (saveLogin) saveLogin.addEventListener('click', () => { saveFromModal(true); });
  if (modal) {
    modal.addEventListener('mousedown', (e) => {
      if (e.target === modal) closeConnModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal && modal.classList.contains('open')) {
      e.stopPropagation();
      closeConnModal();
    }
  });

  bus.on('refresh-request', (detail) => {
    handleRefresh(!!(detail && detail.manual)).catch((e) => toast('刷新失败：' + (e && e.message ? e.message : e)));
  });
  bus.on('api-base-change', () => {
    refreshConnections(true, { manual: true }).catch((e) => toast('刷新失败：' + (e && e.message ? e.message : e)));
  });
}

// 切换查询窗口时按当前 state 同步连接区域的全部界面 (不发起网络请求)
export function syncWorkspaceConnectionUI(ui = {}) {
  const prevConnId = state.activeConnId;
  const hadData = !!(state.connected || (state.databases || []).length || (state.fieldDefs || []).length);
  renderConnSelect();
  const profile = getActiveProfile();
  if ((prevConnId && state.activeConnId !== prevConnId) || (!profile && hadData)) {
    // 当前连接配置已被删除: 该窗口回退为未连接，避免残留旧连接的元数据
    state.connected = false;
    state.serverVersion = '';
    state.databases = [];
    state.database = '';
    state.collection = '';
    state.schema = null;
    state.schemaLoading = false;
    state.fieldDefs = [];
    state.largeFields = [];
    state.dateFields = [];
    state.indexes = [];
  }
  updateConnButtons();
  populateDbSelect(state.database);
  populateColSelect(state.collection);
  const activeProfile = getActiveProfile();
  if (state.connected && activeProfile) {
    updateTopStatus(
      'ok',
      `已连接 · ${activeProfile.name}`,
      `MongoDB ${state.serverVersion || '?'} · ${state.database || '—'}.${state.collection || '—'}`
    );
  } else if (activeProfile) {
    updateTopStatus('', '未连接 · 点击「连接」');
  } else {
    updateTopStatus('', '未配置连接');
  }
  updateTree();
  populateSortOptions();
  const sortSel = $('#optSort');
  if (sortSel && ui.sort && Array.from(sortSel.options).some((o) => o.value === ui.sort)) {
    sortSel.value = ui.sort;
  }
  const dirSel = $('#optDir');
  if (dirSel && ui.dir) dirSel.value = ui.dir === 'desc' ? 'desc' : 'asc';
  const bodiesEl = $('#optBodies');
  if (bodiesEl && typeof ui.bodies === 'boolean') bodiesEl.checked = ui.bodies;
  renderFieldDict();
  updateBodiesLabel();
}

export async function activateContext(connId, db, col) {
  const profile = (state.connections || []).find((c) => c.id === connId);
  if (!profile) return { ok: false, message: '该连接配置已不存在' };
  if (state.schemaLoading) return { ok: false, message: '正在读取字段，请稍候再恢复' };
  if (!db || !col) return { ok: false, message: '历史记录缺少数据库或集合信息' };

  if (state.activeConnId !== connId) {
    state.activeConnId = connId;
    saveActive(connId);
    renderConnSelect();
    updateConnButtons();
    resetConnectedState('正在连接…');
  }

  if (!state.connected) {
    const ok = await connectActive({ targetDb: db, targetCol: col });
    if (!ok) return { ok: false, message: '无法连接该连接配置，请先手动登录后重试' };
  }

  if (state.database !== db || state.collection !== col) {
    const dbObj = (state.databases || []).find((d) => d && d.name === db);
    if (!dbObj) return { ok: false, message: `连接「${profile.name}」中不存在数据库 ${db}` };
    const colObj = (dbObj.collections || []).find((c) => c && c.name === col);
    if (!colObj) return { ok: false, message: `数据库 ${db} 中不存在集合 ${col}` };
    state.database = db;
    state.collection = col;
    populateDbSelect(db);
    populateColSelect(col);
    saveSelection(connId, { database: db, collection: col });
    updateTopStatus('ok', `已连接 · ${profile.name}`, `MongoDB ${state.serverVersion || '?'} · ${db}.${col}`);
    updateTree();
    bus.emit('collection-change');
    await loadSchema(true);
  }
  return { ok: true };
}

export async function initConnections() {
  bindConnEvents();
  try {
    await refreshConnections(true, { manual: false, keepState: true });
  } catch (e) {
    updateTopStatus('fail', '初始化失败');
    toast('初始化连接失败：' + (e && e.message ? e.message : e));
  }
}