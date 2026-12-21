// 图形化条件构建器: 嵌套 AND/OR 组、字段/运算符/值/类型、预设模板、Filter JSON 生成
// 字段列表来自登录后动态采样的 state.fieldDefs, 不写死任何集合字段

import { OPS, VALUE_TYPES, CUSTOM_FIELD } from './constants.js';
import { $, esc, bus, toast } from './utils.js';
import { state, nextId } from './store.js';
import { loadPresets, presetLabel } from './presets.js';

function fieldDefs() {
  return Array.isArray(state.fieldDefs) ? state.fieldDefs : [];
}

function hasField(name) {
  return fieldDefs().some((d) => d.name === name);
}

function isNumericType(t) {
  return ['int', 'long', 'double', 'decimal', 'number'].includes(String(t || '').toLowerCase());
}

function isBoolType(t) {
  return ['bool', 'boolean'].includes(String(t || '').toLowerCase());
}

// ---------------- 数据模型 ----------------
export function newGroup(logic = 'and', items = []) {
  return { id: nextId(), kind: 'group', logic, items };
}

export function newCond(field = '', custom = false) {
  const defs = fieldDefs();
  let f = field || '';
  if (!f && !custom && defs.length) f = defs[0].name;
  const isCustom = custom || !f || !defs.some((d) => d.name === f);
  return {
    id: nextId(),
    kind: 'cond',
    field: f,
    op: 'eq',
    value: '',
    valueType: 'auto',
    custom: isCustom,
    enabled: true,
  };
}

export function newCondWith(field, op, value, valueType = 'auto') {
  const c = newCond(field);
  c.op = op;
  c.value = value;
  c.valueType = valueType;
  if (op === 'exists') c.value = value || 'true';
  return c;
}

function availablePresets() {
  return loadPresets().filter((p) => p && p.field && hasField(p.field));
}

function renderPresets() {
  const sel = $('#presetSelect');
  if (!sel) return;
  const list = availablePresets();
  if (!list.length) {
    sel.innerHTML = '<option value="">预设模板（当前字段无匹配项）</option>';
    return;
  }
  sel.innerHTML = '<option value="">预设模板…</option>' +
    list.map((p) => `<option value="${esc(p.id)}">${esc(presetLabel(p))}</option>`).join('');
}

// ---------------- 树查找 ----------------
function walkGroups(g, fn, parent = null) {
  if (!g) return;
  fn(g, parent);
  for (const it of g.items || []) {
    if (it.kind === 'group') walkGroups(it, fn, g);
  }
}

export function findCond(id) {
  let found = null;
  walkGroups(state.rootGroup, (g) => {
    for (const it of g.items || []) {
      if (it.kind === 'cond' && it.id === id) found = it;
    }
  });
  return found;
}

function findGroup(id) {
  let found = null;
  let parent = null;
  walkGroups(state.rootGroup, (g, p) => {
    if (g.id === id) {
      found = g;
      parent = p;
    }
  });
  return { group: found, parent };
}

function removeCond(id) {
  let removed = false;
  walkGroups(state.rootGroup, (g) => {
    const i = (g.items || []).findIndex((it) => it.kind === 'cond' && it.id === id);
    if (i >= 0) {
      g.items.splice(i, 1);
      removed = true;
    }
  });
  return removed;
}

function removeGroup(id) {
  const { group, parent } = findGroup(id);
  if (!group || !parent) return false;
  const i = parent.items.findIndex((it) => it.kind === 'group' && it.id === id);
  if (i < 0) return false;
  parent.items.splice(i, 1);
  return true;
}

// ---------------- 渲染 ----------------
function groupHtml(g, nested) {
  const items = g.items || [];
  const body = items.length
    ? items.map((it) => (it.kind === 'group' ? groupHtml(it, true) : condHtml(it))).join('')
    : `<div class="builder-empty">${nested
      ? '空条件组，点击「＋ 条件」添加'
      : '暂无筛选条件；点击「＋ 条件 / ＋ 条件组」或左侧字段字典添加（空条件将按当前时间窗/全集合查询）'}</div>`;
  return `<div class="group ${nested ? 'nested' : ''} ${g.logic === 'or' ? 'group-or' : ''}" data-group="${g.id}">
    <div class="group-head">
      <span class="group-tag">${g.logic === 'or' ? '任一匹配 (OR)' : '全部匹配 (AND)'}</span>
      <button class="btn slim" data-act="toggle-logic" data-id="${g.id}">切换 ${g.logic === 'or' ? 'AND' : 'OR'}</button>
      <button class="btn slim" data-act="add-cond" data-id="${g.id}">＋ 条件</button>
      <button class="btn slim" data-act="add-group" data-id="${g.id}">＋ 条件组</button>
      ${nested ? `<button class="icon-btn" data-act="del-group" data-id="${g.id}" title="删除该组">✕</button>` : ''}
    </div>
    <div class="group-items">${body}</div>
  </div>`;
}

function condHtml(c) {
  const defs = fieldDefs();
  const known = defs.some((d) => d.name === c.field);
  const isCustom = !!c.custom || (!!c.field && !known) || !defs.length;
  const customValue = isCustom ? (known && c.field ? c.field : (c.field || '')) : '';
  const opts = defs.map((f) => `<option value="${esc(f.name)}" ${c.field === f.name && !isCustom ? 'selected' : ''}>${esc(f.name)}（${esc(f.type)}）</option>`).join('') +
    `<option value="${CUSTOM_FIELD}" ${isCustom ? 'selected' : ''}>自定义字段…</option>`;
  const fieldSel = `<select class="select slim f-field" title="字段（来自当前集合采样）">
    ${opts}
  </select>${isCustom ? `<input class="input slim mono f-custom" value="${esc(customValue || '')}" placeholder="自定义字段名">` : ''}`;

  const opSel = `<select class="select slim f-op" title="运算符">
    ${OPS.map((o) => `<option value="${esc(o.v)}" ${c.op === o.v ? 'selected' : ''}>${esc(o.l)}</option>`).join('')}
  </select>`;

  const op = c.op || 'eq';
  let mid = '';
  let valHtml = '';
  if (op === 'exists') {
    valHtml = `<select class="select slim f-val" title="字段是否存在">
      <option value="true" ${c.value !== 'false' ? 'selected' : ''}>存在 true</option>
      <option value="false" ${c.value === 'false' ? 'selected' : ''}>不存在 false</option>
    </select>`;
  } else {
    if (op !== 'regex' && op !== 'contains') {
      mid = `<select class="select slim f-type" title="值类型">
        ${VALUE_TYPES.map((t) => `<option value="${esc(t.v)}" ${(c.valueType || 'auto') === t.v ? 'selected' : ''}>${esc(t.l)}</option>`).join('')}
      </select>`;
    }
    const ph = op === 'regex'
      ? '正则表达式（忽略大小写）'
      : op === 'contains'
        ? '包含的文本（纯文本，忽略大小写）'
        : (op === 'in' || op === 'nin' ? '值1, 值2, ...' : '值');
    valHtml = `<input class="input slim mono f-val" value="${esc(c.value == null ? '' : c.value)}" placeholder="${esc(ph)}">`;
  }
  const enabled = c.enabled !== false;
  return `<div class="cond-row ${enabled ? '' : 'is-disabled'}" data-cond="${c.id}">
    ${fieldSel}${opSel}${mid}${valHtml}
    <button class="cond-toggle ${enabled ? 'on' : 'off'}" type="button" data-act="toggle-cond" data-id="${c.id}"
      aria-pressed="${enabled ? 'true' : 'false'}"
      title="${enabled ? '已选中参与本次查询，点击取消选择' : '未选中，本次查询不包含该条件，点击重新选择'}"
      aria-label="${enabled ? '取消选择该条件' : '选择该条件参与查询'}"><span class="cond-toggle-box" aria-hidden="true"></span></button>
    <button class="icon-btn" data-act="del-cond" data-id="${c.id}" title="删除条件">✕</button>
  </div>`;
}

export function emitFilterChange() {
  bus.emit('filter-change');
}

// 原始 Filter JSON 生效时, 任何图形化修改都自动切回图形模式
export function leaveRawFilter() {
  if (state.filterMode !== 'raw') return;
  state.filterMode = 'builder';
  state.rawFilter = null;
  state.rawFilterText = '';
  bus.emit('filter-mode-change', { mode: 'builder' });
}

export function applyCellFilter(detail) {
  const d = detail || {};
  const field = d.field == null ? '' : String(d.field);
  if (!field) return;
  leaveRawFilter();
  const op = d.op || 'eq';
  const valueType = d.valueType || 'auto';
  const value = d.value == null ? '' : String(d.value);
  const c = newCondWith(field, op, value, valueType);
  c.custom = !hasField(field);
  if (d.mode === 'replace') {
    state.rootGroup = newGroup('and', [c]);
    bus.emit('switch-tab', 'find');
    renderBuilder();
    focusCond(c.id, '.f-val');
    toast(`已设置筛选条件：${field}，点击「执行查询」生效`);
    return;
  }
  if (!state.rootGroup || state.rootGroup.kind !== 'group') {
    state.rootGroup = newGroup('and', []);
  }
  state.rootGroup.items.push(c);
  bus.emit('switch-tab', 'find');
  renderBuilder();
  toast(d.mode === 'exclude' ? `已加入排除条件：${field} ≠ 当前值` : `已加入条件：${field} = 当前值`);
}

export function renderBuilder() {
  const root = $('#builderRoot');
  if (!root) return;
  if (!state.rootGroup) state.rootGroup = newGroup('and', []);
  root.innerHTML = groupHtml(state.rootGroup, false);
  emitFilterChange();
}

export function focusCond(id, selector) {
  requestAnimationFrame(() => {
    const row = document.querySelector(`.cond-row[data-cond="${id}"]`);
    if (!row) return;
    let el = selector ? row.querySelector(selector) : null;
    if (!el) {
      const cond = findCond(id);
      el = row.querySelector(cond && cond.field ? '.f-val' : '.f-field');
    }
    if (el) el.focus();
  });
}

// ---------------- 事件处理 ----------------
function onClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  const id = Number(btn.dataset.id);
  if (act === 'add-cond') {
    const { group } = findGroup(id);
    if (!group) return;
    leaveRawFilter();
    const c = newCond('');
    group.items.push(c);
    renderBuilder();
    focusCond(c.id, c.custom ? '.f-custom' : '.f-field');
  } else if (act === 'add-group') {
    const { group } = findGroup(id);
    if (!group) return;
    leaveRawFilter();
    const g = newGroup('and', [newCond('')]);
    group.items.push(g);
    renderBuilder();
  } else if (act === 'toggle-cond') {
    const cond = findCond(id);
    if (!cond) return;
    leaveRawFilter();
    cond.enabled = cond.enabled === false;
    renderBuilder();
    toast(cond.enabled ? '已选择该条件，参与本次查询' : '已取消选择，本次查询不包含该条件');
  } else if (act === 'del-cond') {
    if (removeCond(id)) { leaveRawFilter(); renderBuilder(); }
  } else if (act === 'del-group') {
    if (removeGroup(id)) { leaveRawFilter(); renderBuilder(); }
  } else if (act === 'toggle-logic') {
    const { group } = findGroup(id);
    if (!group) return;
    leaveRawFilter();
    group.logic = group.logic === 'or' ? 'and' : 'or';
    renderBuilder();
  }
}

function onInput(e) {
  const row = e.target.closest('.cond-row');
  if (!row) return;
  const cond = findCond(Number(row.dataset.cond));
  if (!cond) return;
  const t = e.target;
  if (t.classList.contains('f-custom')) {
    leaveRawFilter();
    cond.field = t.value;
    emitFilterChange();
  } else if (t.classList.contains('f-val')) {
    leaveRawFilter();
    cond.value = t.value;
    emitFilterChange();
  }
}

function onChange(e) {
  const row = e.target.closest('.cond-row');
  if (!row) return;
  const cond = findCond(Number(row.dataset.cond));
  if (!cond) return;
  const t = e.target;
  if (t.classList.contains('f-field')) {
    leaveRawFilter();
    if (t.value === CUSTOM_FIELD) {
      cond.custom = true;
      if (hasField(cond.field)) cond.field = '';
      renderBuilder();
      focusCond(cond.id, '.f-custom');
    } else {
      cond.custom = false;
      cond.field = t.value;
      emitFilterChange();
    }
  } else if (t.classList.contains('f-op')) {
    leaveRawFilter();
    const prevOp = cond.op;
    cond.op = t.value;
    if (cond.op === 'exists') {
      if (prevOp !== 'exists') cond.value = 'true';
    } else if (prevOp === 'exists' && (cond.value === 'true' || cond.value === 'false')) {
      cond.value = '';
    }
    renderBuilder();
  } else if (t.classList.contains('f-type')) {
    leaveRawFilter();
    cond.valueType = t.value;
    emitFilterChange();
  } else if (t.classList.contains('f-val')) {
    leaveRawFilter();
    cond.value = t.value;
    emitFilterChange();
  }
}

// ---------------- Filter JSON 生成 ----------------
function parseScalar(raw, cond) {
  const t = cond.valueType || 'auto';
  const s = raw == null ? '' : String(raw).trim();
  if (t === 'string') return s;
  if (t === 'number') {
    const n = Number(s);
    return s !== '' && !Number.isNaN(n) ? n : s;
  }
  if (t === 'bool') return s === 'true' || s === '1';
  if (t === 'null') return null;
  if (t === 'json') {
    try { return JSON.parse(s); } catch (e) { return s; }
  }
  const def = fieldDefs().find((d) => d.name === cond.field);
  if (def && (isNumericType(def.type) || isNumericType(def.rawType))) {
    const n = Number(s);
    return s !== '' && !Number.isNaN(n) ? n : s;
  }
  if (def && (isBoolType(def.type) || isBoolType(def.rawType))) {
    if (s === 'true' || s === '1') return true;
    if (s === 'false' || s === '0') return false;
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  return s;
}

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function condToFilter(c, ctx) {
  // 未选中的条件不参与本次查询, 也不产生空值/语法提示
  if (c.enabled === false) return null;
  const field = (c.field || '').trim();
  if (!field) {
    if (c.custom && !(c.value == null ? '' : String(c.value)).trim()) ctx.problems.push('存在未填写字段名的条件，已忽略');
    return null;
  }
  const op = c.op || 'eq';
  const raw = c.value == null ? '' : String(c.value).trim();
  if (op === 'exists') {
    return { [field]: { $exists: c.value === 'false' ? false : true } };
  }
  if (raw === '' && (c.valueType || 'auto') !== 'null') {
    ctx.problems.push(`字段 ${field} 的值为空，已忽略该条件`);
    return null;
  }
  if (op === 'contains') {
    // Studio 3T 风格 Contains: 纯文本子串匹配, 自动转义正则元字符, 忽略大小写
    return { [field]: { $regex: escapeRegex(raw), $options: 'i' } };
  }
  if (op === 'regex') {
    try {
      new RegExp(raw);
    } catch (e) {
      const msg = `字段 ${field} 的正则表达式无效：${e.message}`;
      ctx.problems.push(msg);
      ctx.fatal.push(msg);
      return null;
    }
    return { [field]: { $regex: raw, $options: 'i' } };
  }
  if (op === 'in' || op === 'nin') {
    const arr = raw.split(',').map((s) => s.trim()).filter((s) => s !== '').map((s) => parseScalar(s, c));
    if (!arr.length) {
      ctx.problems.push(`字段 ${field} 的列表为空，已忽略该条件`);
      return null;
    }
    return { [field]: { [op === 'in' ? '$in' : '$nin']: arr } };
  }
  const val = parseScalar(raw, c);
  if (op === 'eq') return { [field]: val };
  const cmp = { ne: '$ne', gt: '$gt', gte: '$gte', lt: '$lt', lte: '$lte' }[op];
  if (cmp) return { [field]: { [cmp]: val } };
  return { [field]: val };
}

function groupToFilter(g, ctx) {
  if (!g) return null;
  if (g.enabled === false) return null;
  const items = g.items || [];
  const list = [];
  for (const it of items) {
    let f = null;
    if (it.kind === 'group') f = groupToFilter(it, ctx);
    else f = condToFilter(it, ctx);
    if (f) list.push(f);
  }
  if (!list.length) return null;
  if (g.logic === 'or') {
    return list.length === 1 ? list[0] : { $or: list };
  }
  if (list.length === 1) return list[0];
  // AND: 普通字段映射尽量扁平合并; 键冲突或算子对象(如 $or) 收进 $and
  const flat = {};
  const andList = [];
  for (const f of list) {
    const keys = Object.keys(f);
    const isPlain = keys.every((k) => !k.startsWith('$'));
    if (isPlain) {
      for (const k of keys) {
        if (!(k in flat)) flat[k] = f[k];
        else andList.push({ [k]: f[k] });
      }
    } else {
      andList.push(f);
    }
  }
  const hasFlat = Object.keys(flat).length > 0;
  if (!andList.length) return flat;
  if (!hasFlat) return andList.length === 1 ? andList[0] : { $and: andList };
  return { $and: [flat, ...andList] };
}

export function buildBuilderFilter() {
  const ctx = { problems: [], fatal: [] };
  let filter = null;
  try {
    filter = groupToFilter(state.rootGroup, ctx);
  } catch (e) {
    return { filter: null, problems: ctx.problems, error: '构造筛选条件失败：' + (e && e.message ? e.message : e), raw: false };
  }
  return {
    filter,
    problems: ctx.problems,
    error: ctx.fatal.length ? ctx.fatal.join('\n') : null,
    raw: false,
  };
}

export function buildExtraFilter() {
  if (state.filterMode === 'raw') {
    const raw = state.rawFilter;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { filter: null, problems: [], error: '原始 Filter JSON 尚未应用或不是有效对象，请重新编辑并应用，或切回图形条件模式', raw: true };
    }
    let cloned;
    try { cloned = JSON.parse(JSON.stringify(raw)); } catch (e) { cloned = raw; }
    return { filter: cloned, problems: [], error: null, raw: true };
  }
  return buildBuilderFilter();
}

// ---------------- 初始化 ----------------
export function initBuilder() {
  if (!state.rootGroup) state.rootGroup = newGroup('and', []);
  const root = $('#builderRoot');
  if (!root) return;
  root.addEventListener('click', onClick);
  root.addEventListener('input', onInput);
  root.addEventListener('change', onChange);

  renderPresets();

  const preset = $('#presetSelect');
  if (preset) {
    preset.addEventListener('change', () => {
      const val = preset.value;
      if (!val) return;
      const p = loadPresets().find((x) => x.id === val);
      if (!p) {
        toast('该预设模板已不存在');
        preset.value = '';
        return;
      }
      if (!hasField(p.field)) {
        toast(`当前集合缺少该模板绑定的字段：${p.field}`);
        preset.value = '';
        return;
      }
      const label = presetLabel(p);
      leaveRawFilter();
      const c = newCondWith(p.field, p.op, p.value, p.valueType || 'auto');
      state.rootGroup = newGroup('and', [c]);
      preset.value = '';
      renderBuilder();
      toast('已载入模板：' + label);
    });
  }
  const clearBtn = $('#btnClearBuilder');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      leaveRawFilter();
      state.rootGroup = newGroup('and', []);
      if (preset) preset.value = '';
      renderBuilder();
    });
  }

  bus.on('schema-change', () => {
    renderPresets();
    renderBuilder();
  });
  bus.on('presets-change', () => {
    renderPresets();
  });
  bus.on('workspace-restored', () => {
    renderPresets();
    renderBuilder();
  });
  bus.on('cell-filter-request', (detail) => applyCellFilter(detail));

  renderBuilder();
}