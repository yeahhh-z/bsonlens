// 结果渲染: 表格/JSON 视图、服务端回显、分片明细、错误卡片、统计结果、文档详情抽屉

import { ZONE_EL, ZONE_EMPTY, PAGE_SIZES } from './constants.js';
import { $, esc, toast, bus, copyText, fmtMs, utcStrToLocalStr } from './utils.js';
import { state } from './store.js';
import { explainBoxHtml } from './health.js';
import { isReadOnly } from './writesafety.js';
import { exportSingleDoc, exportDocs, safeFileName, stampNow } from './exporter.js';
import { safePost } from './api.js';
import { startRun, finishRun, isRunCurrent, payloadWithRun, cancelRun } from './runcontrol.js';
import { openSaveQueryDialog } from './savedqueries.js';
import { XML_AUTO_FORMAT_LIMIT, looksLikeXmlString, tryPrettyXmlString } from './xmlformat.js';

// ---------------- 列宽 / 列顺序 / 抽屉宽度 (支持拖拽调整并持久化) ----------------
const COL_MIN = 44;
const COL_MAX = 900;
const COL_DEFAULT = {};
// 默认列顺序按当前集合采样字段动态展示, 不内置特定业务字段顺序; _id 保留在列管理中可手动显示
const COL_ORDER = [];
const FULL_COL_ORDER = ['_id'].concat(COL_ORDER);
const HIDDEN_COLS = new Set(['_id']);
// 列宽/列序按 连接ID::数据库.集合 隔离记忆; 未保存时使用统一默认列宽
const LS_COLS_PREFIX = 'mqs_col_widths::';
const LS_COL_ORDER_PREFIX = 'mqs_col_order::';
const LS_COL_HIDDEN_PREFIX = 'mqs_col_hidden::';
const LS_COL_PIN_PREFIX = 'mqs_col_pin::';
const LS_DRAWER = 'mqs_drawer_w';
const DRAWER_MIN = 380;
const DRAWER_DEFAULT = 880;

function prefKey() {
  return `${state.activeConnId || ''}::${state.database || ''}.${state.collection || ''}`;
}

function clampColWidth(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 0;
  return Math.max(COL_MIN, Math.min(COL_MAX, n));
}

function normalizeZoneCols(obj, fallback) {
  const out = { find: (fallback && fallback.find ? fallback.find.slice() : ['_id']), agg: (fallback && fallback.agg ? fallback.agg.slice() : []) };
  if (!obj || typeof obj !== 'object') return out;
  ['find', 'agg'].forEach((zone) => {
    if (Array.isArray(obj[zone])) {
      out[zone] = Array.from(new Set(obj[zone].filter((k) => typeof k === 'string' && k)));
    }
  });
  return out;
}

function normalizeZonePin(obj) {
  const out = { find: '', agg: '' };
  if (!obj || typeof obj !== 'object') return out;
  ['find', 'agg'].forEach((zone) => {
    if (typeof obj[zone] === 'string') out[zone] = obj[zone];
  });
  return out;
}

function loadColPrefs() {
  state.colWidths = {};
  state.colOrder = [];
  state.colHidden = { find: ['_id'], agg: [] };
  state.colPin = { find: '', agg: '' };
  if (!state.collection) return;
  const key = prefKey();
  try {
    const raw = localStorage.getItem(LS_COLS_PREFIX + key);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') {
        for (const k of Object.keys(obj)) {
          const w = clampColWidth(obj[k]);
          if (w) state.colWidths[k] = w;
        }
      }
    }
  } catch (e) { /* ignore */ }
  try {
    const raw = localStorage.getItem(LS_COL_ORDER_PREFIX + key);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        const seen = new Set();
        const out = [];
        for (const k of arr) {
          if (typeof k !== 'string' || !k || seen.has(k)) continue;
          seen.add(k);
          out.push(k);
        }
        if (out.length) state.colOrder = out;
      }
    }
  } catch (e) { /* ignore */ }
  try {
    const raw = localStorage.getItem(LS_COL_HIDDEN_PREFIX + key);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') state.colHidden = normalizeZoneCols(obj, null);
    }
  } catch (e) { /* ignore */ }
  try {
    const raw = localStorage.getItem(LS_COL_PIN_PREFIX + key);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object') state.colPin = normalizeZonePin(obj);
    }
  } catch (e) { /* ignore */ }
}

function saveColWidths() {
  try {
    const key = prefKey();
    if (!state.collection) return;
    localStorage.setItem(LS_COLS_PREFIX + key, JSON.stringify(state.colWidths || {}));
  } catch (e) { /* ignore */ }
}

function saveColOrder() {
  try {
    const key = prefKey();
    if (!state.collection) return;
    localStorage.setItem(LS_COL_ORDER_PREFIX + key, JSON.stringify(state.colOrder || []));
  } catch (e) { /* ignore */ }
}

function saveColHidden() {
  try {
    const key = prefKey();
    if (!state.collection) return;
    localStorage.setItem(LS_COL_HIDDEN_PREFIX + key, JSON.stringify(state.colHidden || { find: ['_id'], agg: [] }));
  } catch (e) { /* ignore */ }
}

function saveColPin() {
  try {
    const key = prefKey();
    if (!state.collection) return;
    localStorage.setItem(LS_COL_PIN_PREFIX + key, JSON.stringify(state.colPin || { find: '', agg: '' }));
  } catch (e) { /* ignore */ }
}

function hiddenForZone(zone) {
  const src = state.colHidden && Array.isArray(state.colHidden[zone]) ? state.colHidden[zone] : (zone === 'find' ? ['_id'] : []);
  return new Set(src);
}

function pinForZone(zone) {
  return (state.colPin && typeof state.colPin[zone] === 'string') ? state.colPin[zone] : '';
}

function colWidth(key) {
  const saved = clampColWidth(state.colWidths && state.colWidths[key]);
  return saved || COL_DEFAULT[key] || 150;
}

function loadDrawerWidth() {
  try {
    const v = Number(localStorage.getItem(LS_DRAWER));
    if (Number.isFinite(v) && v >= DRAWER_MIN) return Math.round(v);
  } catch (e) { /* ignore */ }
  return 0;
}

function saveDrawerWidth(w) {
  try {
    localStorage.setItem(LS_DRAWER, String(Math.round(w)));
  } catch (e) { /* ignore */ }
}

function clampDrawerWidth(w) {
  const max = Math.max(DRAWER_MIN, Math.floor(window.innerWidth * 0.96));
  return Math.max(DRAWER_MIN, Math.min(max, Math.round(w)));
}

loadColPrefs();

// ---------------- 通用 HTML 片段 ----------------
function echoLinesHtml(echo) {
  if (!echo) return '';
  const lines = [];
  if (echo.window) {
    lines.push(`<div class="echo-line"><span class="echo-k">[WINDOW]</span><span class="echo-v win">${esc(echo.window)}</span></div>`);
  }
  if (echo.filter != null) {
    const filterStr = typeof echo.filter === 'string' ? echo.filter : JSON.stringify(echo.filter, null, 2);
    lines.push(`<div class="echo-line"><span class="echo-k">[FILTER]</span><details class="echo-sub"><summary>服务端实际 filter（含时间窗条件）</summary><pre>${esc(filterStr)}</pre></details></div>`);
  }
  if (echo.stages != null) {
    const stStr = typeof echo.stages === 'string' ? echo.stages : JSON.stringify(echo.stages, null, 2);
    lines.push(`<div class="echo-line"><span class="echo-k">[STAGES]</span><details class="echo-sub"><summary>服务端实际 stages</summary><pre>${esc(stStr)}</pre></details></div>`);
  }
  (echo.notes || []).forEach((n) => {
    lines.push(`<div class="echo-line"><span class="echo-k">[NOTE]</span><span class="echo-v note">${esc(n)}</span></div>`);
  });
  return lines.join('');
}

function echoTriggerHtml(echo, zone) {
  if (!echoLinesHtml(echo)) return '';
  return `<button class="echo-link" type="button" data-act="show-echo" data-zone="${esc(zone)}" title="查看服务端回显（[WINDOW] / [FILTER] / [NOTE]），不占用结果区高度">ⓘ 回显</button>`;
}

function ensureEchoModalBindings() {
  if (echoModalBound) return;
  echoModalBound = true;
  const modal = $('#echoModal');
  if (!modal) return;
  const close = () => modal.classList.remove('open');
  ['#btnEchoClose', '#btnEchoDone'].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('click', close);
  });
  modal.addEventListener('mousedown', (e) => {
    if (e.target === modal) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('open')) {
      e.stopPropagation();
      close();
    }
  });
}

function openEchoModal(zone) {
  const echo = zoneEcho[zone] || null;
  const html = echoLinesHtml(echo);
  if (!html) {
    toast('当前结果没有服务端回显信息');
    return;
  }
  ensureEchoModalBindings();
  const modal = $('#echoModal');
  const body = $('#echoModalBody');
  if (!modal || !body) return;
  body.innerHTML = html;
  modal.classList.add('open');
}

export function chunkInfoHtml(res) {
  if (!res || !res.chunks || res.chunks.length <= 1) return '';
  const rows = res.chunks.map((c) => {
    let metric = '';
    if (c.rows != null) metric = c.rows + ' 行';
    else if (c.count != null) metric = c.count + ' 条';
    else if (c.values != null) metric = c.values + ' 个值';
    else if (c.groups != null) metric = c.groups + ' 组';
    return `<div class="chunk-row">
      <span class="ci">#${esc(c.index)}</span>
      <span>${esc(c.since)} ~ ${esc(c.until)}</span>
      <span>${esc(metric)}</span>
      <span class="ct">${esc(fmtMs(c.elapsed_ms))}</span>
    </div>`;
  }).join('');
  const planned = res.chunk_total || res.chunks.length;
  return `<details class="echo-box"><summary>🧩 执行明细 · 实际执行 ${esc(res.chunks.length)} 次</summary>
    <div class="echo-body"><div class="chunk-list">${rows}</div></div>
  </details>`;
}

const ERROR_META = {
  DENIED: {
    cls: '',
    title: '操作被拒绝',
    hint: '请调整筛选条件 / 时间窗 / 聚合阶段后重试。',
  },
  'AUTH-FAILED': {
    cls: '',
    title: 'MongoDB 认证失败',
    hint: '请在左侧「连接」区域点击「编辑」，检查用户名、密码与 authSource（认证库）后保存并登录。',
  },
  'NEED-PASSWORD': {
    cls: 'warn',
    title: '需要登录密码',
    hint: '请在左侧连接配置中输入密码并保存/登录。',
  },
  'PROFILE-NOT-FOUND': {
    cls: 'warn',
    title: '连接配置不存在',
    hint: '请点击顶部「刷新连接」重新读取本机连接列表，或新建一个连接配置。',
  },
  'CONNECTION-FAILED': {
    cls: '',
    title: '连接 MongoDB 失败',
    hint: '请检查连接配置中的地址、端口、网络或 VPN 是否可达（例如 PowerShell: Test-NetConnection <host> -Port <port>），以及是否启用了正确的 TLS/直连选项。',
  },
  TIMEOUT: {
    cls: 'warn',
    title: '查询超时',
    hint: '请缩小时间窗、增加过滤条件/索引字段，或减少返回行数后重试。',
  },
  'MONGO-ERROR': {
    cls: '',
    title: 'MongoDB 返回错误',
    hint: '请检查筛选 JSON / 聚合阶段语法、字段名与文档内容。',
  },
  'WRITE-ERROR': {
    cls: '',
    title: '写操作失败',
    hint: '请检查文档 JSON 格式、唯一索引/校验规则约束，以及当前账号是否有写入权限。',
  },
  'SERVER-ERROR': {
    cls: '',
    title: '本地桥接服务出错',
    hint: '可展开下方原始信息查看详情，或重启 start_bsonlens.bat。',
  },
  'BAD-REQUEST': {
    cls: 'warn',
    title: '请求参数有误',
    hint: '请检查时间窗、时间字段、筛选条件、聚合阶段或文档 JSON。',
  },
  PARSE: {
    cls: 'warn',
    title: '结果解析失败',
    hint: '服务端返回不是合法 JSON，请查看下方原始信息。',
  },
  NETWORK: {
    cls: '',
    title: '无法连接本地服务',
    hint: '请确认已双击 start_bsonlens.bat 启动桥接服务（默认 127.0.0.1:8765），且端口未被占用。',
  },
  ENV: {
    cls: 'warn',
    title: '运行环境异常',
    hint: '请检查 Python 环境与 pymongo 是否已安装（python -m pip install pymongo）。',
  },
};

export function renderErrorCard(err) {
  const e = err || { kind: 'ERROR', message: '未知错误' };
  const meta = ERROR_META[e.kind] || { cls: '', title: '执行失败', hint: '请查看下方原始信息。' };
  const chunkTxt = e.chunk_index ? `（分片 ${esc(e.chunk_index)}/${esc(e.chunk_total || '?')}）` : '';
  return `<div class="error-card ${meta.cls}">
    <div class="error-head"><span>⚠ ${esc(meta.title)}${chunkTxt}</span><span class="error-kind">${esc(e.kind || 'ERROR')}</span></div>
    <pre class="error-msg">${esc(e.message || '未知错误')}</pre>
    <div class="error-hint">${esc(meta.hint)}</div>
  </div>`;
}

// ---------------- 文档表格 ----------------
function schemaFieldNames() {
  return (state.fieldDefs || []).map((f) => f.name).filter(Boolean);
}

function defaultColOrder() {
  return schemaFieldNames();
}

function allTableColumns(rows) {
  const base = defaultColOrder();
  const extra = [];
  for (const r of rows || []) {
    for (const k of Object.keys(r || {})) {
      if (!base.includes(k) && !extra.includes(k)) extra.push(k);
    }
  }
  return base.concat(extra);
}

function isDateField(key) {
  const def = (state.fieldDefs || []).find((f) => f.name === key);
  if (!def) return false;
  return !!def.isDate || def.type === 'datetime';
}

function tableColumns(rows, hideId, zone = 'find') {
  const hidden = hiddenForZone(zone);
  const all = allTableColumns(rows);
  const present = all.filter((k) => {
    if (hidden.has(k)) return false;
    return (rows || []).some((r) => r && r[k] !== undefined && r[k] !== null && r[k] !== '');
  });
  // 所有非隐藏列都为空的极端情况(例如集合只返回 _id): 回退显示行内字段, 避免空表
  if (!present.length) {
    for (const r of rows || []) {
      for (const k of Object.keys(r || {})) {
        if (!present.includes(k) && !hidden.has(k)) present.push(k);
      }
    }
    if (!present.length) {
      for (const r of rows || []) {
        for (const k of Object.keys(r || {})) {
          if (!present.includes(k)) present.push(k);
        }
      }
    }
  }
  const saved = Array.isArray(state.colOrder) ? state.colOrder : [];
  const ordered = saved.filter((k) => present.includes(k));
  for (const k of present) {
    if (!ordered.includes(k)) ordered.push(k);
  }
  const pin = pinForZone(zone);
  if (pin && ordered.includes(pin)) {
    const idx = ordered.indexOf(pin);
    if (idx > 0) {
      ordered.splice(idx, 1);
      ordered.unshift(pin);
    }
  }
  return ordered;
}

function colLabel(key) {
  return isDateField(key) ? `${key} (本地 UTC+8)` : key;
}

function shortTitle(text) {
  return text.length > 240 ? text.slice(0, 240) + '…' : text;
}

function cellHtml(key, value) {
  if (value === undefined || value === null || value === '') return '<span class="cell-empty">—</span>';
  if (isDateField(key)) {
    const local = utcStrToLocalStr(String(value));
    return `<span class="cell-time" title="UTC: ${esc(String(value))}">${esc(local)}</span>`;
  }
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `<span class="cell-clip" title="${esc(shortTitle(text))}">${esc(text)}</span>`;
}

function docsTableHtml(rows, zone) {
  // 查找页默认隐藏 _id（可被列管理重新显示）; 聚合/Top 等分组结果的 _id 是业务列, 默认保留
  const hideId = zone === 'find';
  const cols = tableColumns(rows, hideId, zone);
  const pin = pinForZone(zone);
  const widths = cols.map((k) => colWidth(k));
  const totalW = widths.reduce((sum, w) => sum + w, 0);
  const colgroup = `<colgroup>${widths.map((w) => `<col style="width:${w}px">`).join('')}</colgroup>`;
  const head = cols.map((k, i) =>
    `<th data-col="${esc(k)}" class="${k === pin ? 'col-pinned' : ''}" draggable="true" style="width:${widths[i]}px" title="按住拖动可调整列顺序（自动记忆）${k === pin ? ' · 已固定首列' : ''}">${esc(colLabel(k))}<span class="th-resize" draggable="false" data-resize-col="${esc(k)}" title="左右拖动调整列宽（双击恢复默认）"></span></th>`
  ).join('');
  const body = (rows || []).map((r, idx) => `<tr data-doc-idx="${idx}" title="点击查看文档详情，右键筛选/复制">
    ${cols.map((k) => `<td data-col="${esc(k)}" class="${k === pin ? 'col-pinned' : ''}">${cellHtml(k, r ? r[k] : null)}</td>`).join('')}
  </tr>`).join('');
  return `<div class="table-wrap" data-zone="${esc(zone)}"><table class="result-table fixed" style="width:${totalW}px">${colgroup}<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

// ---------------- 结果单元格右键菜单 ----------------
let cellCtxState = null;
let colMgrZone = null;
let globalResultBound = false;
const zoneEcho = { find: null, agg: null, stats: null };
let echoModalBound = false;
let measureCanvas = null;

function copyValueForCell(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') {
    try { return JSON.stringify(v, null, 2); } catch (e) { return String(v); }
  }
  return String(v);
}

function filterValueForCell(field, raw) {
  if (raw === undefined || raw === '') return null;
  if (raw === null) return { value: '', valueType: 'null' };
  if (typeof raw === 'number') return { value: String(raw), valueType: 'number' };
  if (typeof raw === 'boolean') return { value: String(raw), valueType: 'bool' };
  if (typeof raw === 'object') {
    try { return { value: JSON.stringify(raw), valueType: 'json' }; } catch (e) { return null; }
  }
  return { value: String(raw), valueType: 'auto' };
}

function closeCellCtxMenu() {
  const menu = $('#cellCtxMenu');
  if (menu) menu.hidden = true;
  cellCtxState = null;
}

function openCellCtxMenu(e, zone, idx, field, rawValue, doc) {
  ensureGlobalResultBindings();
  const menu = $('#cellCtxMenu');
  if (!menu) return;
  cellCtxState = { zone, idx, field, rawValue, doc };
  const canFilter = filterValueForCell(field, rawValue) !== null;
  const dis = canFilter ? '' : ' disabled';
  menu.innerHTML = `
    <div class="ctx-head" title="${esc(field)}">${esc(field)}</div>
    <button type="button" class="ctx-item" data-ctx="copy-val">📋 复制值</button>
    <button type="button" class="ctx-item" data-ctx="copy-field">🏷 复制字段名</button>
    <div class="ctx-sep"></div>
    <button type="button" class="ctx-item" data-ctx="filter-val"${dis}>🔎 筛选此值</button>
    <button type="button" class="ctx-item" data-ctx="exclude-val"${dis}>🚫 排除此值</button>
    <button type="button" class="ctx-item" data-ctx="add-cond"${dis}>＋ 加入条件</button>
    <div class="ctx-sep"></div>
    <button type="button" class="ctx-item" data-ctx="field-detail">👁 查看字段详情</button>`;
  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  const x = Math.min(e.clientX, Math.max(8, window.innerWidth - rect.width - 8));
  const y = Math.min(e.clientY, Math.max(8, window.innerHeight - rect.height - 8));
  menu.style.left = Math.max(8, x) + 'px';
  menu.style.top = Math.max(8, y) + 'px';
}

function highlightDrawerField(field) {
  const body = $('#drawerBody');
  if (!body) return;
  const list = Array.from(body.querySelectorAll('.kv-key[data-kv-key]'));
  const keyEl = list.find((el) => el.dataset.kvKey === field);
  if (!keyEl) return;
  const valEl = keyEl.nextElementSibling;
  body.querySelectorAll('.kv-target').forEach((el) => el.classList.remove('kv-target'));
  keyEl.classList.add('kv-target');
  if (valEl) valEl.classList.add('kv-target');
  try { keyEl.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { keyEl.scrollIntoView(); }
  setTimeout(() => {
    if (keyEl.isConnected) keyEl.classList.remove('kv-target');
    if (valEl && valEl.isConnected) valEl.classList.remove('kv-target');
  }, 2200);
}

// ---------------- 列管理 ----------------
function currentFullOrder(zone) {
  const rows = state.zoneDocs[zone] || [];
  const all = allTableColumns(rows);
  const saved = Array.isArray(state.colOrder) ? state.colOrder : [];
  const out = saved.filter((k) => all.includes(k));
  for (const k of all) {
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

function closeColManager() {
  const box = $('#colManager');
  if (box) box.hidden = true;
  colMgrZone = null;
}

function colManagerHtml(zone) {
  const order = currentFullOrder(zone);
  const hidden = hiddenForZone(zone);
  const pin = pinForZone(zone);
  const shownCount = order.filter((k) => !hidden.has(k)).length;
  const rows = order.map((k, idx) => {
    const shown = !hidden.has(k);
    const isPin = pin === k;
    return `<div class="cm-row" data-col="${esc(k)}">
      <label class="check cm-show">
        <input type="checkbox" data-cm-act="toggle" data-col="${esc(k)}" ${shown ? 'checked' : ''}>
        <span class="cm-name" title="${esc(colLabel(k))}">${esc(colLabel(k))}</span>
      </label>
      <div class="cm-row-btns">
        <button type="button" class="icon-btn" data-cm-act="up" data-col="${esc(k)}" title="上移" ${idx === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="icon-btn" data-cm-act="down" data-col="${esc(k)}" title="下移" ${idx === order.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="btn slim cm-pin${isPin ? ' active' : ''}" data-cm-act="pin" data-col="${esc(k)}">${isPin ? '📌 已固定' : '📌 固定'}</button>
      </div>
    </div>`;
  }).join('');
  return `<div class="cm-head">
      <span class="cm-title">列管理 · ${esc(state.collection || '当前集合')}</span>
      <span class="cm-sub">${shownCount}/${order.length} 列显示</span>
      <button type="button" class="icon-btn" id="btnColManagerClose" title="关闭">✕</button>
    </div>
    <div class="cm-list">${rows || '<div class="cm-empty">当前没有可用列</div>'}</div>
    <div class="cm-foot">
      <button type="button" class="btn slim" data-cm-footer="fit">自动适应列宽</button>
      <button type="button" class="btn slim" data-cm-footer="reset-width">恢复默认列宽</button>
      <button type="button" class="btn slim" data-cm-footer="reset-order">恢复默认顺序</button>
      <button type="button" class="btn slim danger" data-cm-footer="reset-all">全部恢复默认</button>
    </div>`;
}

function renderColManager(zone) {
  const box = $('#colManager');
  if (!box || !zone) return;
  box.innerHTML = colManagerHtml(zone);
}

function openColManager(zone, anchor) {
  ensureGlobalResultBindings();
  const box = $('#colManager');
  if (!box) return;
  colMgrZone = zone;
  renderColManager(zone);
  box.hidden = false;
  const rect = box.getBoundingClientRect();
  let left = 12;
  let top = 12;
  if (anchor && anchor.getBoundingClientRect) {
    const a = anchor.getBoundingClientRect();
    left = Math.min(Math.max(8, a.left), Math.max(8, window.innerWidth - rect.width - 8));
    top = a.bottom + 6;
    if (top + rect.height > window.innerHeight - 8) top = Math.max(8, a.top - rect.height - 6);
  }
  box.style.left = Math.round(left) + 'px';
  box.style.top = Math.round(top) + 'px';
}

function cellMeasureText(key, value) {
  if (value === undefined || value === null || value === '') return '—';
  if (isDateField(key)) return utcStrToLocalStr(String(value));
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return text.length > 64 ? text.slice(0, 64) + '…' : text;
}

function computeAutoWidths(rows, cols) {
  const out = {};
  try {
    if (!measureCanvas) measureCanvas = document.createElement('canvas');
    const mctx = measureCanvas.getContext('2d');
    if (!mctx) return out;
    const fam = getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() || 'sans-serif';
    for (const key of cols) {
      mctx.font = '600 12px ' + fam;
      let maxW = mctx.measureText(colLabel(key)).width + 26;
      mctx.font = '12px ' + fam;
      for (const r of (rows || []).slice(0, 200)) {
        const t = cellMeasureText(key, r ? r[key] : null);
        maxW = Math.max(maxW, mctx.measureText(t).width + 28);
        if (maxW >= 420) break;
      }
      out[key] = Math.round(Math.max(72, Math.min(420, maxW)));
    }
  } catch (e) { /* ignore */ }
  return out;
}

function appendColOrderAfterMove(zone, col, dir) {
  const order = currentFullOrder(zone);
  const i = order.indexOf(col);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= order.length) return;
  const tmp = order[i];
  order[i] = order[j];
  order[j] = tmp;
  state.colOrder = order;
  saveColOrder();
  renderZone(zone);
  renderColManager(zone);
}

function handleColManagerAction(act, col, checkbox) {
  const zone = colMgrZone;
  if (!zone) return;
  if (act === 'toggle' && checkbox) {
    const hidden = hiddenForZone(zone);
    if (checkbox.checked) hidden.delete(col);
    else hidden.add(col);
    state.colHidden = state.colHidden || { find: ['_id'], agg: [] };
    state.colHidden[zone] = Array.from(hidden);
    saveColHidden();
    if (!checkbox.checked && pinForZone(zone) === col) {
      state.colPin[zone] = '';
      saveColPin();
    }
    renderZone(zone);
    renderColManager(zone);
    return;
  }
  if (act === 'up') {
    appendColOrderAfterMove(zone, col, -1);
    return;
  }
  if (act === 'down') {
    appendColOrderAfterMove(zone, col, 1);
    return;
  }
  if (act === 'pin') {
    const cur = pinForZone(zone);
    state.colPin[zone] = cur === col ? '' : col;
    if (cur !== col) {
      const hidden = hiddenForZone(zone);
      if (hidden.has(col)) {
        hidden.delete(col);
        state.colHidden[zone] = Array.from(hidden);
        saveColHidden();
      }
    }
    saveColPin();
    renderZone(zone);
    renderColManager(zone);
  }
}

function handleColManagerFooter(action) {
  const zone = colMgrZone;
  if (!zone) return;
  const rows = state.zoneDocs[zone] || [];
  const cols = tableColumns(rows, zone === 'find', zone);
  if (action === 'fit') {
    const widths = computeAutoWidths(rows, cols);
    if (!Object.keys(widths).length) {
      toast('当前没有可调整的列');
      return;
    }
    state.colWidths = Object.assign({}, state.colWidths || {}, widths);
    saveColWidths();
    renderZone(zone);
    toast('已按当前内容自动适应列宽');
    return;
  }
  if (action === 'reset-width') {
    state.colWidths = {};
    saveColWidths();
    renderZone(zone);
    toast('已恢复默认列宽');
    return;
  }
  if (action === 'reset-order') {
    state.colOrder = [];
    saveColOrder();
    renderZone(zone);
    renderColManager(zone);
    toast('已恢复默认列顺序');
    return;
  }
  if (action === 'reset-all') {
    state.colWidths = {};
    state.colOrder = [];
    state.colHidden = { find: ['_id'], agg: [] };
    state.colPin = { find: '', agg: '' };
    saveColWidths();
    saveColOrder();
    saveColHidden();
    saveColPin();
    renderZone(zone);
    renderColManager(zone);
    toast('已恢复默认列宽、顺序、显隐与固定列');
  }
}

function ensureGlobalResultBindings() {
  if (globalResultBound) return;
  globalResultBound = true;
  const menu = $('#cellCtxMenu');
  if (menu) {
    menu.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-ctx]');
      if (!btn || btn.disabled) return;
      const c = cellCtxState;
      if (!c) return;
      const act = btn.dataset.ctx;
      closeCellCtxMenu();
      if (act === 'copy-val') {
        const ok = await copyText(copyValueForCell(c.rawValue));
        toast(ok ? '已复制值' : '复制失败，请手动选择文本复制');
      } else if (act === 'copy-field') {
        const ok = await copyText(c.field);
        toast(ok ? '已复制字段名：' + c.field : '复制失败，请手动选择文本复制');
      } else if (act === 'filter-val' || act === 'exclude-val' || act === 'add-cond') {
        const fv = filterValueForCell(c.field, c.rawValue);
        if (!fv) return;
        const mode = act === 'filter-val' ? 'replace' : (act === 'exclude-val' ? 'exclude' : 'append');
        const op = act === 'exclude-val' ? 'ne' : 'eq';
        bus.emit('cell-filter-request', {
          mode,
          field: c.field,
          op,
          value: fv.value,
          valueType: fv.valueType,
        });
      } else if (act === 'field-detail') {
        openDrawer(c.doc, (state.zoneIds[c.zone] && state.zoneIds[c.zone][c.idx]) || null, { zone: c.zone, idx: c.idx });
        setTimeout(() => highlightDrawerField(c.field), 40);
      }
    });
  }
  const cm = $('#colManager');
  if (cm) {
    cm.addEventListener('change', (e) => {
      const cb = e.target.closest('[data-cm-act="toggle"]');
      if (!cb) return;
      handleColManagerAction('toggle', cb.dataset.col, cb);
    });
    cm.addEventListener('click', (e) => {
      if (e.target.closest('#btnColManagerClose')) {
        closeColManager();
        return;
      }
      const footerBtn = e.target.closest('[data-cm-footer]');
      if (footerBtn) {
        handleColManagerFooter(footerBtn.dataset.cmFooter);
        return;
      }
      const btn = e.target.closest('button[data-cm-act]');
      if (!btn || btn.disabled) return;
      handleColManagerAction(btn.dataset.cmAct, btn.dataset.col, null);
    });
  }
  document.addEventListener('mousedown', (e) => {
    if (cellCtxState && !e.target.closest('#cellCtxMenu')) closeCellCtxMenu();
    if (colMgrZone && !e.target.closest('#colManager') && !e.target.closest('[data-act="col-manage"]')) closeColManager();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (cellCtxState) closeCellCtxMenu();
    if (colMgrZone) closeColManager();
  });
  window.addEventListener('resize', () => {
    closeCellCtxMenu();
    closeColManager();
  });
  document.addEventListener('scroll', (e) => {
    if (e.target && e.target.closest && e.target.closest('#colManager')) return;
    if (cellCtxState) closeCellCtxMenu();
  }, true);
}

function pageSizeOptionsHtml(current, capByLarge) {
  const cur = Number(current) || 50;
  const list = PAGE_SIZES.slice();
  if (!list.includes(cur)) list.push(cur);
  list.sort((a, b) => a - b);
  return list.map((n) => `<option value="${n}" ${n === cur ? 'selected' : ''} ${capByLarge && n > 50 ? 'disabled' : ''}>${n} 条/页</option>`).join('');
}

// 翻页工具栏: 第一页 / 上一页 / 下一页 / 最后一页 + 每页条数 + 当前条数范围
function pagerHtml(zone, rowsLen) {
  const fp = state.findPage;
  if (!fp) return '';
  const skip = fp.skip || 0;
  const limit = fp.limit || 50;
  const rows = rowsLen || 0;
  const from = rows ? skip + 1 : 0;
  const to = rows ? skip + rows : 0;
  const pageNo = Math.floor(skip / limit) + 1;
  const totalKnown = typeof fp.total === 'number' && Number.isFinite(fp.total);
  const totalPages = totalKnown ? Math.max(1, Math.ceil(fp.total / limit)) : null;
  const capByLarge = !!(fp.snapshot && fp.snapshot.bodies && fp.snapshot.hasLarge);
  const canPrev = skip > 0;
  let canNext = !fp.atEnd;
  if (totalKnown) canNext = skip + rows < fp.total;
  else if (rows < limit) canNext = false;
  const rangeTxt = rows ? `第 ${from}–${to} 条` : '0 条';
  const totalTxt = totalKnown ? ` / 共 ${fp.total} 条` : '';
  const pageTxt = totalKnown ? `第 ${pageNo} / ${totalPages} 页` : `第 ${pageNo} 页`;
  return `<div class="pager-bar" data-zone="${esc(zone)}">
    <div class="pager-btns" role="group" aria-label="翻页">
      <button class="pager-btn" data-page="first" title="第一页" ${canPrev ? '' : 'disabled'}>|◀</button>
      <button class="pager-btn" data-page="prev" title="上一页" ${canPrev ? '' : 'disabled'}>◀</button>
      <button class="pager-btn" data-page="next" title="下一页" ${canNext ? '' : 'disabled'}>▶</button>
      <button class="pager-btn" data-page="last" title="最后一页（首次点击会先统计总数）" ${canNext ? '' : 'disabled'}>▶|</button>
    </div>
    <select class="select slim pager-size" aria-label="每页条数" title="切换每页条数（从第一页重新加载）">${pageSizeOptionsHtml(limit, capByLarge)}</select>
    <span class="pager-range">${esc(rangeTxt + totalTxt)}</span>
    <span class="pager-page">${esc(pageTxt)}</span>
  </div>`;
}

function renderDocsResult(res, zone) {
  const view = state.view[zone] || 'table';
  const rows = Array.isArray(res.data) ? res.data : [];
  const chunkTxt = res.split ? ` · 分片 ${res.chunks ? res.chunks.length : 1}/${res.chunk_total || 1} · 用时 ${fmtMs(res.elapsed_ms)}` : ` · 用时 ${fmtMs(res.elapsed_ms)}`;
  const earlyTxt = res.early_stop ? ' · 命中上限提前结束' : '';
  const doneLabel = res.op === 'pipeline' ? '聚合完成' : (res.op === 'count' ? '查询完成' : (res.op === 'top' ? 'Top 查询完成' : '查询完成'));
  const status = `<div class="result-status ok"><span class="dot"></span><span class="rs-strong">${doneLabel}</span><span>返回 ${rows.length} 行${esc(chunkTxt)}${esc(earlyTxt)}</span>${echoTriggerHtml(res.echo, zone)}</div>`;
  const pager = (zone === 'find' && state.findPage && (rows.length > 0 || state.findPage.skip > 0))
    ? pagerHtml(zone, rows.length)
    : '';
  const tools = `<div class="result-tools">
    <div class="seg">
      <button class="seg-btn ${view === 'table' ? 'active' : ''}" data-view="table">表格</button>
      <button class="seg-btn ${view === 'json' ? 'active' : ''}" data-view="json">JSON</button>
    </div>
    ${zone === 'find' ? `<button class="btn slim" data-act="doc-insert" ${isReadOnly() ? 'disabled' : ''} title="${isReadOnly() ? '只读锁定模式下已禁用新增文档' : '向当前集合新增文档（支持 Extended JSON）'}">＋ 新增文档</button>` : ''}
    ${rows.length ? '<button class="btn slim" data-act="copy-json">📋 复制 JSON</button>' : ''}
    ${rows.length && view === 'table' ? '<button class="btn slim" data-act="col-manage" title="列显示/隐藏、顺序、固定首列、自动适应列宽">⚙ 列管理</button>' : ''}
    ${rows.length && zone === 'find' ? '<button class="btn slim" data-act="explain-run" title="对当前查询执行 MongoDB Explain 体检">🩺 体检</button>' : ''}
    ${rows.length ? '<button class="btn slim" data-act="save-query" title="保存当前查询快照到「已保存」">💾 保存查询</button>' : ''}
    ${rows.length ? '<button class="btn slim" data-act="export" title="导出当前页结果（CSV / JSON / NDJSON）">⤓ 导出</button>' : ''}
    ${rows.length && view === 'table' ? '<button class="btn slim" data-act="reset-cols" title="恢复默认列宽与列顺序">↺ 重置列宽/顺序</button>' : ''}
    ${pager}
  </div>`;
  const inner = rows.length === 0
    ? '<div class="result-empty">该时间窗内没有匹配的文档</div>'
    : (view === 'json'
      ? `<pre class="json-pre">${esc(JSON.stringify(rows, null, 2))}</pre>`
      : docsTableHtml(rows, zone));
  return status + tools + inner + chunkInfoHtml(res);
}

// ---------------- 结果导出弹窗 ----------------
let exportTargetZone = 'find';
let exportFormat = 'csv';
let exportScope = 'page';
let exportRunning = false;
let exportBound = false;
const LS_EXPORT_FMT = 'mqs_export_format';

function loadExportFormatPref() {
  try {
    const v = localStorage.getItem(LS_EXPORT_FMT);
    if (v === 'csv' || v === 'json' || v === 'ndjson') return v;
  } catch (e) { /* ignore */ }
  return 'csv';
}

function saveExportFormatPref(v) {
  try { localStorage.setItem(LS_EXPORT_FMT, v); } catch (e) { /* ignore */ }
}

function exportSetError(msg) {
  const box = $('#exportError');
  if (!box) return;
  if (msg) {
    box.style.display = 'block';
    box.textContent = msg;
  } else {
    box.style.display = 'none';
    box.textContent = '';
  }
}

function exportSetBusy(busy) {
  exportRunning = !!busy;
  const modal = $('#exportModal');
  if (modal) modal.classList.toggle('is-exporting', exportRunning);
  const go = $('#btnExportGo');
  const cancel = $('#btnExportCancel');
  const x = $('#btnExportX');
  if (go) {
    go.disabled = exportRunning;
    go.textContent = exportRunning ? '导出中…' : '导出';
  }
  if (cancel) cancel.textContent = exportRunning ? '取消导出' : '取消';
  if (x) x.disabled = exportRunning;
  const fmt = $('#exportFormatSeg');
  if (fmt) fmt.querySelectorAll('button').forEach((b) => { b.disabled = exportRunning; });
  const scope = $('#exportScopeSeg');
  if (scope) scope.querySelectorAll('button').forEach((b) => { b.disabled = exportRunning; });
}

function updateExportUi() {
  const zone = exportTargetZone;
  const rows = (state.zoneDocs[zone] || []).length;
  const fp = state.findPage;
  const canAll = zone === 'find' && !!(fp && fp.snapshot);
  if (!canAll) exportScope = 'page';
  const fmtSeg = $('#exportFormatSeg');
  if (fmtSeg) {
    fmtSeg.querySelectorAll('[data-export-format]').forEach((b) => {
      b.classList.toggle('active', b.dataset.exportFormat === exportFormat);
    });
  }
  const scopeRow = $('#exportScopeRow');
  if (scopeRow) scopeRow.hidden = !canAll;
  const scopeSeg = $('#exportScopeSeg');
  if (scopeSeg) {
    scopeSeg.querySelectorAll('[data-export-scope]').forEach((b) => {
      b.classList.toggle('active', b.dataset.exportScope === exportScope);
    });
  }
  const target = $('#exportTarget');
  if (target) {
    const profile = (state.connections || []).find((c) => c.id === state.activeConnId);
    const connTxt = profile ? profile.name : (state.activeConnId || '—');
    const zoneTxt = zone === 'agg' ? '聚合结果' : (zone === 'stats' ? '统计结果' : '查找结果');
    target.innerHTML = `<span class="export-conn">${esc(connTxt)}</span><span class="wc-arrow">→</span><code class="wc-target">${esc(state.database || '—')}.${esc(state.collection || '—')}</code><span class="export-zone">${zoneTxt} · 当前页 ${rows} 行</span>`;
  }
  const hint = $('#exportHint');
  if (hint) {
    const fmtTxt = exportFormat === 'csv'
      ? 'CSV：UTF-8 BOM + RFC4180 转义（嵌套对象存为 JSON 字符串），可直接用 Excel 打开。'
      : (exportFormat === 'json' ? 'JSON：格式化数组，完整保留字段与类型结构。' : 'NDJSON：每行一个文档 JSON，适合流式导入其他工具。');
    let scopeTxt = '';
    if (canAll) {
      scopeTxt = exportScope === 'all'
        ? '范围：当前筛选全部（沿用已执行查询的冻结条件、时间窗与排序），每批 200 行，最多 2000 行；导出期间可用查询状态条或下方「取消导出」中止。'
        : `范围：仅导出当前页显示的 ${rows} 行。`;
    } else {
      scopeTxt = `范围：仅导出当前${zone === 'agg' ? '聚合' : (zone === 'stats' ? '统计' : '查询')}结果中的 ${rows} 行文档。`;
    }
    hint.textContent = fmtTxt + '\n' + scopeTxt;
  }
  if (!exportRunning) {
    const go = $('#btnExportGo');
    if (go) go.disabled = rows <= 0;
  }
}

function openExportModal(zone) {
  const modal = $('#exportModal');
  if (!modal) return;
  exportTargetZone = zone === 'agg' ? 'agg' : (zone === 'stats' ? 'stats' : 'find');
  exportFormat = loadExportFormatPref();
  exportScope = 'page';
  exportSetError('');
  const prog = $('#exportProgress');
  if (prog) prog.hidden = true;
  exportSetBusy(false);
  updateExportUi();
  modal.classList.add('open');
}

function closeExportModal() {
  if (exportRunning) return;
  const modal = $('#exportModal');
  if (modal) modal.classList.remove('open');
  exportSetError('');
  const prog = $('#exportProgress');
  if (prog) prog.hidden = true;
}

function exportFieldsForZone(zone) {
  if (state.view[zone] !== 'table') return undefined;
  try {
    const fields = currentFullOrder(zone).filter((k) => !hiddenForZone(zone).has(k));
    return fields.length ? fields : undefined;
  } catch (e) {
    return undefined;
  }
}

async function runExportToFile(docs, fmt, zone, base) {
  const fields = fmt === 'csv' ? exportFieldsForZone(zone) : undefined;
  return exportDocs(docs, { format: fmt, fields, basename: base });
}

function exportSuccessToast(res) {
  if (res.method === 'clipboard' && res.ok) {
    toast(`当前环境下载受限，已复制 ${res.count} 行 ${String(res.format || '').toUpperCase()} 到剪贴板`);
  } else if (res.ok) {
    toast(`已导出 ${res.count} 行 · ${res.filename}`);
  }
}

async function exportCurrentPage() {
  const zone = exportTargetZone;
  const docs = (state.zoneDocs[zone] || []).slice();
  if (!docs.length) {
    exportSetError('当前页没有可导出的文档');
    return;
  }
  exportSetError('');
  exportSetBusy(true);
  let success = false;
  try {
    const base = `${state.database || 'mongodb'}_${state.collection || 'collection'}_${zone}_${stampNow()}`;
    const res = await runExportToFile(docs, exportFormat, zone, base);
    if (res && res.ok) {
      exportSuccessToast(res);
      success = true;
    } else {
      exportSetError('导出失败，请检查浏览器下载权限或改用复制到剪贴板');
    }
  } catch (e) {
    exportSetError('导出失败：' + (e && e.message ? e.message : e));
  } finally {
    exportSetBusy(false);
    if (success) closeExportModal();
    else updateExportUi();
  }
}

async function exportFindAll() {
  const fp = state.findPage;
  const snap = fp && fp.snapshot;
  if (!snap) {
    exportSetError('当前没有可导出的查询快照，请先执行一次查找查询');
    return;
  }
  const fmt = exportFormat;
  const cap = 2000;
  const batch = 200;
  const prog = $('#exportProgress');
  const fill = $('#exportProgressFill');
  const text = $('#exportProgressText');
  const setProgress = (n, msg) => {
    if (prog) prog.hidden = false;
    if (fill) fill.style.width = Math.max(2, Math.min(100, Math.round((n / cap) * 100))) + '%';
    if (text) text.textContent = msg;
  };
  exportSetError('');
  exportSetBusy(true);
  const handle = startRun('find', { stage: '正在导出当前筛选全部结果', conn: snap.conn });
  const myWorkspace = state.workspaceId;
  let all = [];
  let cancelled = false;
  let success = false;
  try {
    while (all.length < cap) {
      if (handle.cancelled) { cancelled = true; break; }
      const limit = Math.min(batch, cap - all.length);
      const payload = payloadWithRun({
        op: 'find',
        conn: snap.conn,
        database: snap.database,
        collection: snap.collection,
        time_field: snap.timeField || '',
        window: snap.window,
        filter: snap.filter,
        sort: snap.sort,
        asc: snap.asc,
        limit,
        skip: all.length,
        bodies: snap.bodies,
        omit_fields: snap.omitFields || [],
      }, handle);
      const res = await safePost(payload, { signal: handle.controller.signal });
      if (handle.cancelled || (res && res.kind === 'CANCELLED')) { cancelled = true; break; }
      if (!res || !res.ok) {
        throw new Error(String((res && res.message) || '读取数据失败'));
      }
      const data = Array.isArray(res.data) ? res.data : [];
      all = all.concat(data);
      setProgress(all.length, `第 ${Math.ceil(Math.max(1, all.length) / batch)} 批 · 已读取 ${all.length} / ${cap} 行（实际匹配可能更多，导出上限 ${cap} 行）`);
      if (data.length < limit || all.length >= cap) break;
      await new Promise((r) => setTimeout(r, 0));
    }
    if (cancelled || handle.cancelled) {
      cancelled = true;
      toast('已取消导出');
      if (prog) prog.hidden = true;
      updateExportUi();
      return;
    }
    if (!all.length) {
      const msg = '当前筛选条件下没有可导出的文档';
      exportSetError(msg);
      if (prog) prog.hidden = true;
      return;
    }
    setProgress(all.length, `已读取 ${all.length} 行，正在生成 ${fmt.toUpperCase()} 文件…`);
    const base = `${snap.database || 'mongodb'}_${snap.collection || 'collection'}_find_all_${all.length >= cap ? 'max' + cap : 'p' + all.length}_${stampNow()}`;
    const res = await runExportToFile(all, fmt, 'find', base);
    if (res && res.ok) {
      exportSuccessToast(res);
      if (all.length >= cap) toast(`已达到单次导出上限 ${cap} 行；可在筛选条件中缩小范围后分批导出`);
      success = true;
    } else {
      exportSetError('导出失败，请检查浏览器下载权限或改用复制到剪贴板');
      if (prog) prog.hidden = true;
    }
  } catch (e) {
    if (handle.cancelled) {
      toast('已取消导出');
      if (prog) prog.hidden = true;
    } else {
      exportSetError('导出失败：' + (e && e.message ? e.message : e));
      if (prog) prog.hidden = true;
    }
  } finally {
    finishRun(handle);
    exportSetBusy(false);
    if (success) closeExportModal();
    else updateExportUi();
  }
}

export function initExport() {
  if (exportBound) return;
  exportBound = true;
  const modal = $('#exportModal');
  if (!modal) return;
  modal.addEventListener('mousedown', (e) => {
    if (e.target === modal && !exportRunning) closeExportModal();
  });
  const fmtSeg = $('#exportFormatSeg');
  if (fmtSeg) {
    fmtSeg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-export-format]');
      if (!b || exportRunning) return;
      const v = b.dataset.exportFormat;
      if (v !== 'csv' && v !== 'json' && v !== 'ndjson') return;
      exportFormat = v;
      saveExportFormatPref(v);
      updateExportUi();
    });
  }
  const scopeSeg = $('#exportScopeSeg');
  if (scopeSeg) {
    scopeSeg.addEventListener('click', (e) => {
      const b = e.target.closest('[data-export-scope]');
      if (!b || exportRunning) return;
      exportScope = b.dataset.exportScope === 'all' ? 'all' : 'page';
      updateExportUi();
    });
  }
  const x = $('#btnExportX');
  if (x) x.addEventListener('click', closeExportModal);
  const cancel = $('#btnExportCancel');
  if (cancel) {
    cancel.addEventListener('click', () => {
      if (exportRunning) {
        const btn = $('#btnExportCancel');
        if (btn) btn.textContent = '正在取消…';
        cancelRun('find', { silent: true });
        return;
      }
      closeExportModal();
    });
  }
  const go = $('#btnExportGo');
  if (go) {
    go.addEventListener('click', () => {
      if (exportRunning) return;
      if (exportScope === 'all' && exportTargetZone === 'find') exportFindAll();
      else exportCurrentPage();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('open') && !exportRunning) {
      e.stopPropagation();
      closeExportModal();
    }
  });
}

// 查询体检固定显示在左侧栏, 不占用中间结果表格的位置
export function refreshExplainBox() {
  const box = $('#explainBox');
  if (!box) return;
  box.innerHTML = explainBoxHtml(state.explain && state.explain.find);
  const side = $('#explainSide');
  if (side) side.hidden = !box.innerHTML.trim();
}

export function emptyStateText(zone) {
  if (!state.activeConnId || !state.connected) {
    return '尚未连接：请在左侧选择连接并点击「连接」';
  }
  if (!state.database || !state.collection) {
    return '已连接，请在左侧选择数据库与集合';
  }
  if (zone === 'agg') return '已就绪：构造聚合阶段后点击「执行聚合」';
  if (zone === 'stats') return '已就绪：选择统计方式后执行';
  return '已就绪：在右侧设置筛选条件并点击「执行查询」';
}

export function renderCancelledResult(st) {
  const ms = st && st.elapsedMs != null ? fmtMs(st.elapsedMs) : '';
  const msg = (st && st.message) || '已取消本次查询';
  return `<div class="cancel-card">
    <div class="cancel-icon">■</div>
    <div class="cancel-main"><div class="cancel-title">${esc(msg)}</div>
    <div class="cancel-sub">${ms ? '耗时 ' + esc(ms) + ' · ' : ''}已中止等待，结果未写入当前列表</div></div>
  </div>`;
}

function statsToolsHtml(hasData) {
  if (!hasData) return '';
  return `<div class="result-tools">
    <button class="btn slim" data-act="save-query" title="保存当前统计查询快照到「已保存」">💾 保存查询</button>
    <button class="btn slim" data-act="export" title="导出当前统计结果（CSV / JSON / NDJSON）">⤓ 导出</button>
  </div>`;
}

function renderCountResult(res, zone) {
  const chunkTxt = res.split ? ` · 分片 ${res.chunks ? res.chunks.length : 1}/${res.chunk_total || 1}` : '';
  return `<div class="result-status ok"><span class="dot"></span><span class="rs-strong">计数完成</span><span>${esc(chunkTxt.replace(' · ', '') || '单片查询')} · 用时 ${esc(fmtMs(res.elapsed_ms))}</span>${echoTriggerHtml(res.echo, zone)}</div>
    <div class="count-big"><span class="count-num">${esc(String(res.count == null ? 0 : res.count))}</span><span class="count-label">条文档满足当前条件（时间窗内）</span></div>
    ${statsToolsHtml(true)}${chunkInfoHtml(res)}`;
}

function renderDistinctResult(res, zone) {
  const vals = Array.isArray(res.data) ? res.data : [];
  const list = vals.length
    ? `<div class="tag-list">${vals.map((v) => {
      const text = v === null ? 'null' : (typeof v === 'object' ? JSON.stringify(v) : String(v));
      return `<span class="tag-chip">${esc(text)}</span>`;
    }).join('')}</div>`
    : '<div class="result-empty">该字段在此时间窗内没有取值</div>';
  const chunkTxt = res.split ? ` · 分片 ${res.chunks ? res.chunks.length : 1}/${res.chunk_total || 1}` : '';
  return `<div class="result-status ok"><span class="dot"></span><span class="rs-strong">去重完成</span><span>${vals.length} 个取值${esc(chunkTxt)} · 用时 ${esc(fmtMs(res.elapsed_ms))}</span>${echoTriggerHtml(res.echo, zone)}</div>
    ${statsToolsHtml(vals.length > 0)}${list}${chunkInfoHtml(res)}`;
}

function renderTopResult(res, zone) {
  const rows = Array.isArray(res.data) ? res.data : [];
  if (!rows.length) {
    return `<div class="result-status ok"><span class="dot"></span><span class="rs-strong">Top N 完成</span><span>0 行 · 用时 ${esc(fmtMs(res.elapsed_ms))}</span>${echoTriggerHtml(res.echo, zone)}</div><div class="result-empty">没有分组结果</div>${chunkInfoHtml(res)}`;
  }
  const max = Math.max(1, ...rows.map((r) => Number(r.n) || 0));
  const bars = rows.map((r) => {
    const label = r._id === null || r._id === undefined
      ? 'null'
      : (typeof r._id === 'object' ? JSON.stringify(r._id) : String(r._id));
    const n = Number(r.n) || 0;
    const pct = Math.max(2, Math.round((n / max) * 100));
    return `<div class="top-row">
      <span class="top-val" title="${esc(label)}">${esc(label)}</span>
      <div class="top-bar-wrap"><div class="top-bar" style="width:${pct}%"></div></div>
      <span class="top-n">${esc(String(n))}</span>
    </div>`;
  }).join('');
  const chunkTxt = res.split ? ` · 分片 ${res.chunks ? res.chunks.length : 1}/${res.chunk_total || 1}` : '';
  return `<div class="result-status ok"><span class="dot"></span><span class="rs-strong">Top ${rows.length} 完成</span><span>${esc(chunkTxt.replace(' · ', '') || '单片查询')} · 用时 ${esc(fmtMs(res.elapsed_ms))}</span>${echoTriggerHtml(res.echo, zone)}</div>
    ${statsToolsHtml(true)}<div class="top-bars">${bars}</div>
    ${chunkInfoHtml(res)}`;
}

// ---------------- 区域渲染入口 ----------------
export function renderZone(zone) {
  const box = document.getElementById(ZONE_EL[zone]);
  if (!box) return;
  const st = state.resultState[zone];
  zoneEcho[zone] = (st && !st.loading && !st.error && st.res && echoLinesHtml(st.res.echo)) ? st.res.echo : null;
  if (!st) {
    state.zoneDocs[zone] = [];
    state.zoneIds[zone] = [];
    box.innerHTML = `<div class="result-empty">${esc(emptyStateText(zone))}</div>`;
    return;
  }
  if (st.loading) {
    state.zoneIds[zone] = [];
    box.innerHTML = `<div class="result-empty">⏳ ${esc(st.loadingText || '查询中…')}</div>`;
    return;
  }
  if (st.kind === 'cancelled') {
    state.zoneDocs[zone] = [];
    state.zoneIds[zone] = [];
    box.innerHTML = renderCancelledResult(st);
    return;
  }
  if (st.error) {
    state.zoneDocs[zone] = [];
    state.zoneIds[zone] = [];
    box.innerHTML = renderErrorCard(st.error);
    return;
  }
  if (st.kind === 'docs') {
    state.zoneDocs[zone] = Array.isArray(st.res.data) ? st.res.data : [];
    state.zoneIds[zone] = Array.isArray(st.res.ids) ? st.res.ids : [];
    box.innerHTML = renderDocsResult(st.res, zone);
  } else {
    state.zoneIds[zone] = [];
    if (st.kind === 'count') {
      state.zoneDocs[zone] = [{ count: Number(st.res && st.res.count) || 0 }];
      box.innerHTML = renderCountResult(st.res, zone);
    } else if (st.kind === 'distinct') {
      const vals = Array.isArray(st.res && st.res.data) ? st.res.data : [];
      state.zoneDocs[zone] = vals.map((v) => ({ value: v }));
      box.innerHTML = renderDistinctResult(st.res, zone);
    } else if (st.kind === 'top') {
      state.zoneDocs[zone] = Array.isArray(st.res && st.res.data) ? st.res.data : [];
      box.innerHTML = renderTopResult(st.res, zone);
    } else {
      state.zoneDocs[zone] = [];
      box.innerHTML = `<pre class="json-pre">${esc(JSON.stringify(st.res, null, 2))}</pre>`;
    }
  }
}

export function bindZone(zone) {
  const box = document.getElementById(ZONE_EL[zone]);
  if (!box) return;
  ensureGlobalResultBindings();
  box.addEventListener('contextmenu', (e) => {
    const td = e.target.closest('td[data-col]');
    if (!td) return;
    const tr = td.closest('tr[data-doc-idx]');
    if (!tr) return;
    const idx = Number(tr.dataset.docIdx);
    const doc = state.zoneDocs[zone] && state.zoneDocs[zone][idx];
    if (!doc) return;
    e.preventDefault();
    e.stopPropagation();
    const field = td.dataset.col;
    openCellCtxMenu(e, zone, idx, field, doc[field], doc);
  });
  box.addEventListener('click', async (e) => {
    const pageBtn = e.target.closest('.pager-btn[data-page]');
    if (pageBtn && zone === 'find') {
      if (pageBtn.disabled) return;
      bus.emit('find-page-action', pageBtn.dataset.page);
      return;
    }
    const seg = e.target.closest('.seg-btn[data-view]');
    if (seg) {
      state.view[zone] = seg.dataset.view;
      renderZone(zone);
      return;
    }
    const echoBtn = e.target.closest('[data-act="show-echo"]');
    if (echoBtn) {
      openEchoModal(echoBtn.dataset.zone || zone);
      return;
    }
    const copyBtn = e.target.closest('[data-act="copy-json"]');
    if (copyBtn) {
      const st = state.resultState[zone];
      const data = st && st.res ? (st.res.data || []) : [];
      const ok = await copyText(JSON.stringify(data, null, 2));
      toast(ok ? '已复制 JSON' : '复制失败，请手动选中文本复制');
      return;
    }
    const insertBtn = e.target.closest('[data-act="doc-insert"]');
    if (insertBtn) {
      bus.emit('doc-insert-request');
      return;
    }
    const resetBtn = e.target.closest('[data-act="reset-cols"]');
    if (resetBtn) {
      state.colWidths = {};
      state.colOrder = [];
      saveColWidths();
      saveColOrder();
      renderZone(zone);
      toast('已恢复默认列宽与列顺序');
      return;
    }
    const colMgrBtn = e.target.closest('[data-act="col-manage"]');
    if (colMgrBtn) {
      if (colMgrZone) closeColManager();
      else openColManager(zone, colMgrBtn);
      return;
    }
    const explainBtn = e.target.closest('[data-act="explain-run"]');
    if (explainBtn && zone === 'find') {
      bus.emit('explain-request', { zone: 'find' });
      return;
    }
    const saveBtn = e.target.closest('[data-act="save-query"]');
    if (saveBtn) {
      openSaveQueryDialog({ zone });
      return;
    }
    const exportBtn = e.target.closest('[data-act="export"]');
    if (exportBtn) {
      openExportModal(zone);
      return;
    }
    const tr = e.target.closest('tr[data-doc-idx]');
    if (tr) {
      const idx = Number(tr.dataset.docIdx);
      const doc = state.zoneDocs[zone] && state.zoneDocs[zone][idx];
      const idJson = (state.zoneIds[zone] && state.zoneIds[zone][idx]) || null;
      if (doc) openDrawer(doc, idJson, { zone, idx });
    }
  });

  box.addEventListener('change', (e) => {
    const sel = e.target.closest('.pager-size');
    if (sel && zone === 'find') {
      bus.emit('find-page-size', sel.value);
    }
  });

  // 列顺序拖拽: 按住表头左右拖到目标列前/后松开即可重排, 自动写入 localStorage 记忆
  let dragColKey = null;
  let isColResizing = false;
  const clearDragMarks = () => {
    box.querySelectorAll('th.dragging, th.drag-before, th.drag-after').forEach((el) => {
      el.classList.remove('dragging', 'drag-before', 'drag-after');
    });
  };
  box.addEventListener('dragstart', (e) => {
    const th = e.target.closest('th[data-col]');
    if (!th || isColResizing || e.target.closest('.th-resize')) {
      e.preventDefault();
      return;
    }
    dragColKey = th.dataset.col;
    th.classList.add('dragging');
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragColKey);
    } catch (err) { /* ignore */ }
  });
  box.addEventListener('dragover', (e) => {
    const th = e.target.closest('th[data-col]');
    if (!th || !dragColKey) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'move'; } catch (err) { /* ignore */ }
    box.querySelectorAll('th.drag-before, th.drag-after').forEach((el) => {
      if (el !== th) el.classList.remove('drag-before', 'drag-after');
    });
    if (th.dataset.col === dragColKey) {
      th.classList.remove('drag-before', 'drag-after');
      return;
    }
    const rect = th.getBoundingClientRect();
    const after = e.clientX > rect.left + rect.width / 2;
    th.classList.toggle('drag-after', after);
    th.classList.toggle('drag-before', !after);
  });
  box.addEventListener('dragleave', (e) => {
    const th = e.target.closest('th[data-col]');
    if (th) th.classList.remove('drag-before', 'drag-after');
  });
  box.addEventListener('drop', (e) => {
    const th = e.target.closest('th[data-col]');
    if (!th || !dragColKey) return;
    e.preventDefault();
    const targetCol = th.dataset.col;
    const after = th.classList.contains('drag-after');
    const table = th.closest('table');
    const visible = table
      ? Array.from(table.querySelectorAll('thead th[data-col]')).map((x) => x.dataset.col)
      : [];
    if (targetCol && targetCol !== dragColKey && visible.includes(dragColKey)) {
      const arr = visible.filter((c) => c !== dragColKey);
      let idx = arr.indexOf(targetCol);
      if (idx < 0) idx = arr.length;
      else if (after) idx += 1;
      arr.splice(idx, 0, dragColKey);
      const oldOrder = Array.isArray(state.colOrder) ? state.colOrder.slice() : [];
      const merged = arr.slice();
      for (const c of oldOrder) {
        if (c !== dragColKey && !merged.includes(c)) merged.push(c);
      }
      for (const c of allTableColumns(state.zoneDocs[zone] || [])) {
        if (c !== dragColKey && !merged.includes(c)) merged.push(c);
      }
      state.colOrder = merged;
      saveColOrder();
      dragColKey = null;
      clearDragMarks();
      renderZone(zone);
      toast('已调整列顺序并记住');
      return;
    }
    dragColKey = null;
    clearDragMarks();
  });
  box.addEventListener('dragend', () => {
    dragColKey = null;
    clearDragMarks();
  });

  // 列宽拖拽: 在表头右边缘按下左右拖动即可拉长/收窄列宽, 双击恢复默认
  box.addEventListener('mousedown', (e) => {
    const handle = e.target.closest('.th-resize');
    if (!handle) return;
    e.preventDefault();
    e.stopPropagation();
    isColResizing = true;
    const th = handle.closest('th');
    const table = handle.closest('table');
    if (!th || !table) return;
    const colKey = handle.dataset.resizeCol;
    const thIndex = Array.prototype.indexOf.call(th.parentNode.children, th);
    const cols = Array.from(table.querySelectorAll('colgroup col'));
    const colEl = cols[thIndex];
    const startX = e.clientX;
    const startW = th.getBoundingClientRect().width;
    let latestW = Math.round(startW);
    handle.classList.add('dragging');

    const onMove = (ev) => {
      const w = clampColWidth(startW + (ev.clientX - startX));
      if (!w) return;
      latestW = w;
      if (colEl) colEl.style.width = w + 'px';
      th.style.width = w + 'px';
      const total = cols.reduce((sum, c) => sum + (parseFloat(c.style.width) || 0), 0);
      if (total > 0) table.style.width = total + 'px';
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      handle.classList.remove('dragging');
      isColResizing = false;
      if (latestW >= COL_MIN) {
        state.colWidths[colKey] = latestW;
        saveColWidths();
      }
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });

  box.addEventListener('dblclick', (e) => {
    const handle = e.target.closest('.th-resize');
    if (!handle) return;
    delete state.colWidths[handle.dataset.resizeCol];
    saveColWidths();
    renderZone(zone);
    toast('已恢复该列默认宽度');
  });
}

// ---------------- 文档详情抽屉 ----------------
const DOC_ORDER = ['_id'];

function isLargeField(key) {
  if (state.schema) return (state.largeFields || []).includes(key);
  return false;
}

const DRAWER_WRAP_KEY = 'mqs_drawer_wrap';
function loadDrawerWrapPref() {
  try { return localStorage.getItem(DRAWER_WRAP_KEY) !== '0'; } catch (e) { return true; }
}
const drawerState = { search: '', wrap: loadDrawerWrapPref(), collapsed: new Set(), heights: new Map() };
const KV_FIELD_H_MIN = 72;
const KV_FIELD_H_MAX = 8000;
function applyDrawerHeights(body) {
  if (!body) return;
  body.querySelectorAll('.kv-field').forEach((field) => {
    const key = field.getAttribute('data-kv-field') || '';
    const h = drawerState.heights.get(key);
    if (h) {
      field.classList.add('kv-resized');
      field.style.setProperty('--kv-h', `${h}px`);
    }
  });
}

function fieldTypeLabel(v, key) {
  if (v === null || v === undefined) return 'null';
  if (isDateField(key)) return 'date';
  if (Array.isArray(v)) return 'array';
  const t = typeof v;
  if (t === 'string') return 'string';
  if (t === 'number') return 'number';
  if (t === 'boolean') return 'boolean';
  if (t === 'object') return 'object';
  return t;
}

function fieldLenLabel(v) {
  if (v === null || v === undefined) return '0';
  if (typeof v === 'string') return `${v.length} 字符`;
  if (Array.isArray(v)) return `${v.length} 项`;
  if (typeof v === 'object') {
    try { return `${Object.keys(v).length} 键`; } catch (e) { return '0 键'; }
  }
  return String(v).length + ' 字符';
}

function tryPrettyJsonString(raw) {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  if (t.length < 2 || !((t[0] === '{' && t[t.length - 1] === '}') || (t[0] === '[' && t[t.length - 1] === ']'))) return null;
  try {
    const obj = JSON.parse(t);
    if (!obj || typeof obj !== 'object') return null;
    return JSON.stringify(obj, null, 2);
  } catch (e) {
    return null;
  }
}

function tryPrettyStructuredString(raw) {
  const json = tryPrettyJsonString(raw);
  if (json !== null) return { kind: 'json', pretty: json };
  const xml = tryPrettyXmlString(raw);
  if (xml !== null) return { kind: 'xml', pretty: xml };
  return null;
}

function expandablePreHtml(text, extraCls, foldThreshold) {
  const canFold = text.length > (foldThreshold || 800);
  const cls = 'json-pre kv-long ' + (extraCls || '') + (canFold ? ' is-clamped' : '');
  let html = `<pre class="${cls}">${esc(text)}</pre>`;
  if (canFold) {
    const more = `展开全文 · ${text.length} 字符`;
    html += `<button type="button" class="kv-expand-text" data-more="${esc(more)}" data-less="收起全文">${esc(more)}</button>`;
  }
  return html;
}

function renderDocDetailHtml(doc) {
  if (!doc || typeof doc !== 'object') return '<div class="result-empty">空文档</div>';
  const schemaKeys = (state.fieldDefs || []).map((f) => f.name)
    .filter((k) => k in doc && !DOC_ORDER.includes(k));
  const keys = DOC_ORDER.filter((k) => k in doc)
    .concat(schemaKeys)
    .concat(Object.keys(doc).filter((k) => !DOC_ORDER.includes(k) && !schemaKeys.includes(k)));
  const rows = keys.map((k) => {
    const v = doc[k];
    let valHtml = '';
    if (v === undefined || v === null || v === '') {
      valHtml = '<span class="cell-empty">—</span>';
    } else if (isDateField(k)) {
      const s = String(v);
      valHtml = `<span class="kv-utc">UTC&nbsp;&nbsp;${esc(s)}</span><span class="kv-local">本地&nbsp;${esc(utcStrToLocalStr(s))}</span>`;
    } else if (typeof v === 'string') {
      const formatted = tryPrettyStructuredString(v);
      const xmlLazy = !formatted && v.length > XML_AUTO_FORMAT_LIMIT && looksLikeXmlString(v);
      const isLong = (isLargeField(k) && v.length > 160) || v.length > 800;
      if (formatted !== null) {
        const kind = formatted.kind;
        const label = kind === 'xml' ? 'XML' : 'JSON';
        valHtml = `<div class="kv-val-bar"><button type="button" class="kv-json-toggle" data-format-kind="${kind}" aria-pressed="false">格式化 ${label}</button><span class="kv-val-note">字符串内为合法 ${label}</span></div><pre class="json-pre kv-str-raw">${esc(v)}</pre><pre class="json-pre kv-str-pretty" hidden>${esc(formatted.pretty)}</pre>`;
      } else if (xmlLazy) {
        valHtml = `<div class="kv-val-bar"><button type="button" class="kv-json-toggle" data-format-kind="xml" data-xml-lazy="1" aria-pressed="false">格式化 XML</button><span class="kv-val-note kv-xml-note">XML 较长，点击后解析</span></div><pre class="json-pre kv-str-raw">${esc(v)}</pre><pre class="json-pre kv-str-pretty" hidden></pre>`;
      } else if (isLong) {
        valHtml = expandablePreHtml(v, 'kv-long-text', 800);
      } else {
        valHtml = esc(v);
      }
    } else if (typeof v === 'object') {
      let txt = '';
      try { txt = JSON.stringify(v, null, 2); } catch (e) { txt = String(v); }
      valHtml = expandablePreHtml(txt, 'kv-obj', 1400);
    } else {
      valHtml = esc(String(v));
    }
    const collapsed = drawerState.collapsed.has(k);
    const typeLabel = fieldTypeLabel(v, k);
    const lenLabel = fieldLenLabel(v);
    return `<div class="kv-field ${collapsed ? 'collapsed' : ''}" data-kv-field="${esc(k)}">
      <div class="kv-key" data-kv-key="${esc(k)}">
        <div class="kv-key-top">
          <button type="button" class="kv-toggle" data-kv-toggle="${esc(k)}" aria-expanded="${collapsed ? 'false' : 'true'}" title="折叠/展开该字段">${collapsed ? '▸' : '▾'}</button>
          <span class="kv-k-name">${esc(k)}</span>
        </div>
        <div class="kv-meta">${esc(typeLabel)} · ${esc(lenLabel)}</div>
        <button type="button" class="kv-copy-name" data-copy-name="${esc(k)}" title="复制字段名 ${esc(k)}">名称</button>
      </div>
      <div class="kv-val" data-kv-val="${esc(k)}">
        <button type="button" class="kv-copy" data-copy-key="${esc(k)}" title="一键复制 ${esc(k)} 的值">复制</button>
        <div class="kv-val-content">${valHtml}</div>
        <div class="kv-row-resize" data-kv-resize="${esc(k)}" role="separator" aria-orientation="horizontal" aria-label="上下拖动调整 ${esc(k)} 栏高度" title="上下拖动调整该栏高度，双击恢复自适应"></div>
      </div>
    </div>`;
  }).join('');
  return `<div class="kv-table">${rows}</div>
    <div class="drawer-search-empty">没有匹配的字段</div>
    <div class="drawer-sub">提示：Esc 关闭；↑/↓ 切换上一条/下一条文档；点击字段名左侧箭头可折叠单字段；支持搜索字段名/内容、格式化 JSON/XML 字符串与导出当前文档。</div>`;
}

function copyFieldValue(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') return JSON.stringify(v, null, 2);
  return String(v);
}

function updateDrawerActions() {
  const hasId = !!state.lastIdJson;
  const ro = isReadOnly();
  const editBtn = $('#btnDrawerEdit');
  const delBtn = $('#btnDrawerDelete');
  if (editBtn) {
    editBtn.disabled = !hasId || ro;
    editBtn.title = ro ? '只读锁定模式已禁用编辑' : (hasId ? '编辑当前文档（按 Extended JSON 整体替换）' : '当前结果行没有可编辑的文档 _id');
  }
  if (delBtn) {
    delBtn.disabled = !hasId || ro;
    delBtn.title = ro ? '只读锁定模式已禁用删除' : (hasId ? '删除当前文档' : '当前结果行没有可删除的文档 _id');
  }
  const expBtn = $('#btnDrawerExport');
  if (expBtn) expBtn.disabled = !state.lastDoc;
}

function resolveDrawerCtx(doc, ctx) {
  if (ctx && typeof ctx.idx === 'number' && Array.isArray(state.zoneDocs[ctx.zone])) {
    return { zone: ctx.zone, idx: ctx.idx };
  }
  const zones = ['find', 'agg', 'stats'];
  for (const zone of zones) {
    const docs = state.zoneDocs[zone] || [];
    const idx = docs.indexOf(doc);
    if (idx >= 0) return { zone, idx };
  }
  return null;
}

function filterDrawerFields() {
  const body = $('#drawerBody');
  if (!body) return;
  const fields = Array.from(body.querySelectorAll('.kv-field'));
  const q = drawerState.search.trim().toLowerCase();
  let match = 0;
  fields.forEach((el) => {
    const key = String(el.dataset.kvField || '').toLowerCase();
    const valNode = el.querySelector('.kv-val-content') || el.querySelector('.kv-val');
    const val = (valNode ? valNode.textContent : '').toLowerCase();
    const hit = !q || key.includes(q) || val.includes(q);
    el.classList.toggle('is-filtered', !hit);
    el.classList.toggle('is-search-hit', !!q && hit);
    if (hit) match += 1;
  });
  const count = $('#drawerSearchCount');
  if (count) count.textContent = q ? `${match} / ${fields.length} 字段匹配` : `${fields.length} 字段`;
  body.classList.toggle('search-empty', !!q && fields.length > 0 && match === 0);
}

function syncDrawerFoldButton() {
  const body = $('#drawerBody');
  const btn = $('#btnDrawerFoldAll');
  if (!body || !btn) return;
  const fields = Array.from(body.querySelectorAll('.kv-field'));
  const allCollapsed = fields.length > 0 && fields.every((el) => el.classList.contains('collapsed'));
  btn.textContent = allCollapsed ? '展开全部' : '折叠全部';
  btn.dataset.action = allCollapsed ? 'expand' : 'collapse';
}

function syncDrawerNav() {
  const pos = $('#drawerPos');
  const prev = $('#btnDrawerPrev');
  const next = $('#btnDrawerNext');
  const ctx = state.drawerCtx;
  if (!ctx) {
    if (pos) pos.textContent = '— / —';
    if (prev) prev.disabled = true;
    if (next) next.disabled = true;
    return;
  }
  const docs = state.zoneDocs[ctx.zone] || [];
  const total = docs.length;
  if (pos) pos.textContent = total ? `${ctx.idx + 1} / ${total}` : '— / —';
  if (prev) prev.disabled = ctx.idx <= 0;
  if (next) next.disabled = ctx.idx >= total - 1;
}

function syncDrawerRowHighlight() {
  document.querySelectorAll('.result-table tr.drawer-row-active').forEach((tr) => tr.classList.remove('drawer-row-active'));
  const ctx = state.drawerCtx;
  if (!ctx) return;
  const box = document.getElementById(ZONE_EL[ctx.zone]);
  if (!box) return;
  const tr = box.querySelector(`tr[data-doc-idx="${ctx.idx}"]`);
  if (tr) {
    tr.classList.add('drawer-row-active');
    try { tr.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { /* ignore */ }
  }
}

function renderDrawerDoc(doc, idJson, ctx, resetUi) {
  state.lastDoc = doc;
  state.lastIdJson = idJson || null;
  state.drawerCtx = resolveDrawerCtx(doc, ctx);
  if (resetUi) {
    drawerState.search = '';
    drawerState.collapsed = new Set();
    const input = $('#drawerSearch');
    if (input) input.value = '';
  }
  const body = $('#drawerBody');
  const drawer = $('#detailDrawer');
  const mask = $('#drawerMask');
  if (!body || !drawer || !mask) return;
  applyDrawerWidth();
  body.innerHTML = renderDocDetailHtml(doc);
  applyDrawerHeights(body);
  body.classList.toggle('kv-nowrap', !drawerState.wrap);
  const wrapBtn = $('#btnDrawerWrap');
  if (wrapBtn) {
    wrapBtn.classList.toggle('active', drawerState.wrap);
    wrapBtn.setAttribute('aria-pressed', drawerState.wrap ? 'true' : 'false');
  }
  filterDrawerFields();
  syncDrawerFoldButton();
  syncDrawerNav();
  syncDrawerRowHighlight();
  updateDrawerActions();
  if (resetUi) body.scrollTop = 0;
  drawer.classList.add('open');
  mask.classList.add('open');
}

export function openDrawer(doc, idJson = null, ctx = null) {
  renderDrawerDoc(doc, idJson, ctx, true);
}

export function closeDrawer() {
  const drawer = $('#detailDrawer');
  const mask = $('#drawerMask');
  if (drawer) drawer.classList.remove('open');
  if (mask) mask.classList.remove('open');
  document.querySelectorAll('.result-table tr.drawer-row-active').forEach((tr) => tr.classList.remove('drawer-row-active'));
  state.lastIdJson = null;
  state.drawerCtx = null;
}

function applyDrawerWidth() {
  const drawer = $('#detailDrawer');
  if (!drawer) return;
  const saved = state.drawerWidth || loadDrawerWidth();
  if (saved) {
    const w = clampDrawerWidth(saved);
    drawer.style.width = w + 'px';
  }
}

export function initDrawer() {
  const closeBtn = $('#btnDrawerClose');
  const mask = $('#drawerMask');
  const copyBtn = $('#btnDrawerCopy');
  const editBtn = $('#btnDrawerEdit');
  const delBtn = $('#btnDrawerDelete');
  const body = $('#drawerBody');
  if (closeBtn) closeBtn.addEventListener('click', closeDrawer);
  if (mask) mask.addEventListener('click', closeDrawer);
  if (editBtn) {
    editBtn.addEventListener('click', () => {
      if (!state.lastIdJson) { toast('当前文档没有 _id，无法编辑'); return; }
      bus.emit('doc-edit-request', { id: state.lastIdJson });
    });
  }
  if (delBtn) {
    delBtn.addEventListener('click', () => {
      if (!state.lastIdJson) { toast('当前文档没有 _id，无法删除'); return; }
      bus.emit('doc-delete-request', { id: state.lastIdJson });
    });
  }
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      if (!state.lastDoc) return;
      const ok = await copyText(JSON.stringify(state.lastDoc, null, 2));
      toast(ok ? '已复制文档 JSON' : '复制失败，请手动选择文本复制');
    });
  }

  // 抽屉头部搜索 / 折叠 / 换行
  const searchInput = $('#drawerSearch');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      drawerState.search = searchInput.value || '';
      filterDrawerFields();
    });
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && searchInput.value) {
        e.preventDefault();
        e.stopPropagation();
        searchInput.value = '';
        drawerState.search = '';
        filterDrawerFields();
      }
    });
  }
  const foldBtn = $('#btnDrawerFoldAll');
  if (foldBtn) {
    foldBtn.addEventListener('click', () => {
      if (!body) return;
      const fields = Array.from(body.querySelectorAll('.kv-field'));
      if (!fields.length) return;
      const allCollapsed = fields.every((el) => el.classList.contains('collapsed'));
      const collapse = !allCollapsed;
      fields.forEach((el) => {
        el.classList.toggle('collapsed', collapse);
        const t = el.querySelector('.kv-toggle');
        if (t) {
          t.textContent = collapse ? '▸' : '▾';
          t.setAttribute('aria-expanded', collapse ? 'false' : 'true');
        }
      });
      syncDrawerFoldButton();
    });
  }
  const wrapBtn = $('#btnDrawerWrap');
  if (wrapBtn) {
    wrapBtn.addEventListener('click', () => {
      drawerState.wrap = !drawerState.wrap;
      try { localStorage.setItem(DRAWER_WRAP_KEY, drawerState.wrap ? '1' : '0'); } catch (e) { /* ignore */ }
      if (body) body.classList.toggle('kv-nowrap', !drawerState.wrap);
      wrapBtn.classList.toggle('active', drawerState.wrap);
      wrapBtn.setAttribute('aria-pressed', drawerState.wrap ? 'true' : 'false');
    });
  }
  const stepDrawer = (delta) => {
    const ctx = state.drawerCtx;
    if (!ctx) return;
    const docs = state.zoneDocs[ctx.zone] || [];
    const idx = ctx.idx + delta;
    if (idx < 0 || idx >= docs.length) return;
    const ids = state.zoneIds[ctx.zone] || [];
    renderDrawerDoc(docs[idx], ids[idx] || null, { zone: ctx.zone, idx }, true);
  };
  const prevBtn = $('#btnDrawerPrev');
  const nextBtn = $('#btnDrawerNext');
  if (prevBtn) prevBtn.addEventListener('click', () => stepDrawer(-1));
  if (nextBtn) nextBtn.addEventListener('click', () => stepDrawer(1));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const drawer = $('#detailDrawer');
    if (!drawer || !drawer.classList.contains('open')) return;
    if (document.querySelector('.modal-mask.open')) return;
    const ae = document.activeElement || {};
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName || '') || ae.isContentEditable) return;
    e.preventDefault();
    stepDrawer(e.key === 'ArrowUp' ? -1 : 1);
  });
  const expBtn = $('#btnDrawerExport');
  if (expBtn) {
    expBtn.addEventListener('click', async () => {
      if (!state.lastDoc) return;
      const base = `${state.database || 'mongodb'}_${state.collection || 'collection'}_doc_${stampNow()}`;
      const res = await exportSingleDoc(state.lastDoc, { basename: base });
      if (res.method === 'clipboard' && res.ok) toast('当前环境下载受限，已复制文档 JSON 到剪贴板');
      else if (res.ok) toast(`已导出文档：${res.filename}`);
      else toast('导出失败，请使用「复制 JSON」');
    });
  }

  // 文档详情: 字段交互（折叠、JSON 格式化、长文本展开、复制字段名 / 值）
  if (body) {
    body.addEventListener('click', async (e) => {
      const toggle = e.target.closest('.kv-toggle');
      if (toggle) {
        e.preventDefault();
        const field = toggle.closest('.kv-field');
        if (!field) return;
        const collapsed = !field.classList.contains('collapsed');
        field.classList.toggle('collapsed', collapsed);
        toggle.textContent = collapsed ? '▸' : '▾';
        toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        syncDrawerFoldButton();
        return;
      }
      const expText = e.target.closest('.kv-expand-text');
      if (expText) {
        e.preventDefault();
        const val = expText.closest('.kv-val');
        const pre = val ? val.querySelector('.kv-long') : null;
        if (!pre) return;
        // 手动拖过高度的字段先恢复自适应, 否则固定高度会盖住展开/收起效果
        const field = expText.closest('.kv-field');
        if (field && field.classList.contains('kv-resized')) {
          field.classList.remove('kv-resized');
          field.style.removeProperty('--kv-h');
          drawerState.heights.delete(field.getAttribute('data-kv-field') || '');
        }
        const clamped = !pre.classList.contains('is-clamped');
        pre.classList.toggle('is-clamped', clamped);
        expText.textContent = clamped ? (expText.dataset.more || '展开全文') : (expText.dataset.less || '收起全文');
        return;
      }
      const jsonToggle = e.target.closest('.kv-json-toggle');
      if (jsonToggle) {
        e.preventDefault();
        const val = jsonToggle.closest('.kv-val');
        if (!val) return;
        const kind = (jsonToggle.dataset.formatKind || 'json').toUpperCase();
        const rawPre = val.querySelector('.kv-str-raw');
        const prettyPre = val.querySelector('.kv-str-pretty');
        if (jsonToggle.dataset.xmlLazy === '1') {
          const rawText = rawPre ? rawPre.textContent : '';
          const formatted = tryPrettyXmlString(rawText, { ignoreLimit: true });
          if (formatted === null) {
            toast('XML 解析失败，无法格式化');
            const note = val.querySelector('.kv-xml-note');
            if (note) note.textContent = 'XML 格式不完整或包含不支持的声明';
            return;
          }
          if (prettyPre) prettyPre.textContent = formatted;
          delete jsonToggle.dataset.xmlLazy;
          const note = val.querySelector('.kv-xml-note');
          if (note) note.textContent = '字符串内为合法 XML';
        }
        const pretty = !val.classList.contains('show-pretty');
        val.classList.toggle('show-pretty', pretty);
        if (rawPre) rawPre.hidden = pretty;
        if (prettyPre) prettyPre.hidden = !pretty;
        jsonToggle.textContent = pretty ? '查看原文' : `格式化 ${kind}`;
        jsonToggle.setAttribute('aria-pressed', pretty ? 'true' : 'false');
        return;
      }
      const nameBtn = e.target.closest('.kv-copy-name');
      if (nameBtn) {
        e.preventDefault();
        e.stopPropagation();
        const key = nameBtn.dataset.copyName || '';
        const ok = await copyText(key);
        if (!ok) { toast('复制失败，请手动选择文本复制'); return; }
        toast(`已复制字段名 ${key}`);
        const old = nameBtn.textContent;
        nameBtn.textContent = '✓';
        nameBtn.classList.add('copied');
        setTimeout(() => {
          if (nameBtn.isConnected) {
            nameBtn.textContent = old;
            nameBtn.classList.remove('copied');
          }
        }, 1100);
        return;
      }
      const btn = e.target.closest('.kv-copy');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const key = btn.dataset.copyKey;
      if (!state.lastDoc || !(key in state.lastDoc)) return;
      const ok = await copyText(copyFieldValue(state.lastDoc[key]));
      if (!ok) {
        toast('复制失败，请手动选中文本复制');
        return;
      }
      toast(`已复制 ${key}`);
      const old = btn.textContent;
      btn.textContent = '✓';
      btn.classList.add('copied');
      setTimeout(() => {
        if (btn.isConnected) {
          btn.textContent = old;
          btn.classList.remove('copied');
        }
      }, 1100);
    });
  }

  // 文档详情: 字段栏底部上下拖动调整高度, 双击恢复自适应
  if (body) {
    body.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const handle = e.target.closest('.kv-row-resize');
      if (!handle) return;
      const field = handle.closest('.kv-field');
      const val = field ? field.querySelector('.kv-val') : null;
      if (!field || !val) return;
      e.preventDefault();
      e.stopPropagation();
      const key = field.getAttribute('data-kv-field') || '';
      const startH = val.getBoundingClientRect().height;
      let latest = Math.round(startH);
      let lastY = e.clientY;
      let moved = false;
      let dragging = true;
      let rafId = 0;
      const setHeight = (h) => {
        latest = Math.max(KV_FIELD_H_MIN, Math.min(KV_FIELD_H_MAX, Math.round(h)));
        moved = true;
        field.classList.add('kv-resized');
        field.style.setProperty('--kv-h', `${latest}px`);
        handle.dataset.h = `${latest}px`;
      };
      // 拖到窗口底部边缘时自动下滚抽屉并继续拉高, 便于一次拉开展示超长 XML
      const tick = () => {
        rafId = 0;
        if (!dragging) return;
        const pre = val.querySelector('.kv-val-content > .json-pre:not([hidden])');
        const hasMore = !!pre && pre.clientHeight > 0 && pre.scrollHeight > pre.clientHeight + 2;
        if (hasMore && window.innerHeight - lastY < 56 && latest < KV_FIELD_H_MAX && body) {
          const before = body.scrollTop;
          body.scrollTop = Math.min(body.scrollHeight - body.clientHeight, before + 12);
          const scrolled = body.scrollTop - before;
          if (scrolled > 0) setHeight(latest + scrolled);
          if (latest < KV_FIELD_H_MAX) rafId = requestAnimationFrame(tick);
        }
      };
      handle.classList.add('dragging');
      document.body.classList.add('kv-resizing');
      const onMove = (ev) => {
        const dy = ev.clientY - lastY;
        lastY = ev.clientY;
        if (dy !== 0) setHeight(latest + dy);
        if (!rafId && window.innerHeight - lastY < 56) rafId = requestAnimationFrame(tick);
      };
      const onUp = () => {
        dragging = false;
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
        handle.classList.remove('dragging');
        document.body.classList.remove('kv-resizing');
        delete handle.dataset.h;
        if (moved) drawerState.heights.set(key, latest);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
    body.addEventListener('dblclick', (e) => {
      const handle = e.target.closest('.kv-row-resize');
      if (!handle) return;
      const field = handle.closest('.kv-field');
      if (!field) return;
      e.preventDefault();
      field.classList.remove('kv-resized');
      field.style.removeProperty('--kv-h');
      drawerState.heights.delete(field.getAttribute('data-kv-field') || '');
    });
  }

  // 写入安全模式变化时, 实时刷新只读状态下抽屉按钮
  bus.on('write-mode-change', () => {
    updateDrawerActions();
    document.querySelectorAll('[data-act="doc-insert"]').forEach((btn) => {
      const ro = isReadOnly();
      btn.disabled = ro;
      btn.title = ro ? '只读锁定模式下已禁用新增文档' : '向当前集合新增文档（支持 Extended JSON）';
    });
  });

  applyDrawerWidth();

  // 详情抽屉左边缘拖拽: 左右拉宽/拉窄, 宽度持久化
  const resize = $('#drawerResize');
  const drawer = $('#detailDrawer');
  if (resize && drawer) {
    resize.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startW = drawer.getBoundingClientRect().width;
      let latest = startW;
      resize.classList.add('dragging');
      const onMove = (ev) => {
        latest = clampDrawerWidth(startW + (startX - ev.clientX));
        drawer.style.width = latest + 'px';
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        resize.classList.remove('dragging');
        state.drawerWidth = latest;
        saveDrawerWidth(latest);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
    resize.addEventListener('dblclick', () => {
      state.drawerWidth = 0;
      drawer.style.width = '';
      try { localStorage.removeItem(LS_DRAWER); } catch (e) { /* ignore */ }
      toast('已恢复详情窗默认宽度');
    });
  }
}

// 切换连接/数据库/集合时, 重新加载该集合独立的列宽/列序/显隐/固定列记忆并刷新空状态
bus.on('collection-change', () => {
  loadColPrefs();
  closeCellCtxMenu();
  closeColManager();
  ['find', 'agg', 'stats'].forEach((zone) => {
    if (!state.resultState[zone]) renderZone(zone);
  });
});

bus.on('workspace-restored', () => {
  closeCellCtxMenu();
  closeColManager();
  refreshExplainBox();
  ['find', 'agg', 'stats'].forEach((zone) => {
    if (!state.resultState[zone]) renderZone(zone);
  });
});

bus.on('workspace-result-cleared', () => {
  closeCellCtxMenu();
  closeColManager();
  refreshExplainBox();
});