// 聚合页 (按需懒加载): 阶段编辑器、快捷阶段/配方、预览、执行
// 通用 MongoDB 聚合: 不限制阶段白名单, 不限制 24h, 任意跨度直接执行
// 阶段模板/配方按当前集合采样字段动态生成, 缺少字段的配方自动隐藏

import { $, toast, bus, rafThrottle, fmtMs } from './utils.js';
import { state } from './store.js';
import { safePost } from './api.js';
import { buildExtraFilter } from './builder.js';
import { windowPayload, buildWindowPreview } from './timewindow.js';
import { renderZone } from './results.js';
import { connCtxOrToast } from './queries.js';
import {
  startRun, finishRun, isRunCurrent, payloadWithRun, startButtonBusy,
} from './runcontrol.js';
import { fxClick, fxResult, centerOf } from './effects.js';
import { recordHistory } from './history.js';
import { refreshRiskUi } from './health.js';

let bound = false;
let aggRequestSeq = 0;

const clone = (obj) => JSON.parse(JSON.stringify(obj));

function fieldNames() {
  return (state.fieldDefs || []).map((f) => f.name);
}

function hasField(name) {
  return fieldNames().includes(name);
}

function stageType(obj) {
  const keys = Object.keys(obj || {}).filter((k) => k.startsWith('$'));
  return keys.length ? keys.join(' + ') : '?';
}

function stageTemplate(name) {
  const names = fieldNames();
  const first = names[0] || '_id';
  const groupF = names.find((n) => n !== '_id') || first;
  const dateF = state.dateFields[0] || first;
  const unwindF = (state.fieldDefs.find((f) => f.type === 'array') || {}).name || first;
  const project = {};
  (names.length ? names.slice(0, 4) : ['_id']).forEach((n) => { project[n] = 1; });
  switch (name) {
    case 'match': return { $match: {} };
    case 'group': return { $group: { _id: '$' + groupF, n: { $sum: 1 } } };
    case 'sort': return { $sort: { n: -1 } };
    case 'limit': return { $limit: 10 };
    case 'project': return { $project: project };
    case 'unwind': return { $unwind: '$' + unwindF };
    case 'skip': return { $skip: 0 };
    case 'count': return { $count: 'total' };
    default: return null;
  }
}

function buildRecipes() {
  const out = {};
  const dateF = state.dateFields[0] || '';
  if (dateF) {
    out.hour = [
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d %H:00', date: '$' + dateF } }, n: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ];
  }
  return out;
}

function buildDefaultStages() {
  const names = fieldNames();
  if (!names.length) return [{ $match: {} }, { $limit: 10 }];
  const groupF = names.find((n) => n !== '_id') || names[0];
  return [
    { $match: {} },
    { $group: { _id: '$' + groupF, n: { $sum: 1 } } },
    { $sort: { n: -1 } },
    { $limit: 10 },
  ];
}

function renderQuickVisibility() {
  const recipes = buildRecipes();
  document.querySelectorAll('#panel-agg .quick-btn.recipe[data-recipe]').forEach((btn) => {
    const name = btn.dataset.recipe;
    btn.style.display = recipes[name] ? '' : 'none';
  });
}

function renderAggStages() {
  const box = $('#aggStages');
  if (!box) return;
  const stages = state.aggStages || [];
  if (!stages.length) {
    box.innerHTML = '<div class="builder-empty">暂无聚合阶段；点击上方快捷阶段或配方添加（首阶段若不含 $match，服务端会自动补 $match）</div>';
    return;
  }
  box.innerHTML = stages.map((st, i) => `<div class="stage-row" data-idx="${i}">
    <div class="stage-head">
      <span class="stage-idx">#${i + 1}</span>
      <span class="stage-type">${escapeStage(stageType(st))}</span>
      <button class="icon-btn stage-del" data-act="del-stage" data-idx="${i}" title="删除阶段">✕</button>
    </div>
    <textarea class="stage-json" data-idx="${i}" spellcheck="false">${escapeStage(JSON.stringify(st, null, 2))}</textarea>
  </div>`).join('');
}

function escapeStage(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function refreshAggPreview() {
  const box = $('#aggPreview');
  const warn = $('#aggWarn');
  if (!box) return;
  const problems = [];
  const stages = [];
  (state.aggStages || []).forEach((st, i) => {
    if (!st || typeof st !== 'object' || Array.isArray(st)) {
      problems.push(`阶段 #${i + 1} 必须是 JSON 对象`);
      return;
    }
    const keys = Object.keys(st);
    if (keys.length !== 1) {
      problems.push(`阶段 #${i + 1} 应只包含一个顶层键（如 {"$match": {...}}）`);
    } else if (!keys[0].startsWith('$')) {
      problems.push(`阶段 #${i + 1} 的顶层键应以 $ 开头（如 {"$group": {...}}）`);
    }
    stages.push(st);
  });
  const useFilter = $('#aggUseFilter') && $('#aggUseFilter').checked;
  const bf = buildExtraFilter();
  if (bf.error) problems.push(bf.error);
  const pv = buildWindowPreview();
  if (!pv.disabled && pv.error) problems.push(pv.error);
  if (warn) {
    if (problems.length) {
      warn.style.display = 'block';
      warn.textContent = problems.join('\n');
    } else {
      warn.style.display = 'none';
      warn.textContent = '';
    }
  }
  let previewText = JSON.stringify(stages, null, 2);
  const notes = [];
  if (useFilter && bf.filter) notes.push('将复用查找页筛选条件（服务端合并到首阶段 $match）：\n// ' + JSON.stringify(bf.filter));
  if (!pv.disabled && !pv.error) notes.push(`将附加时间窗条件：字段 ${state.timeField} · 本地 ${pv.beginLocal} ~ ${pv.endLocal}（UTC ${pv.beginUtc} ~ ${pv.endUtc}）`);
  if (!pv.disabled && pv.error) notes.push('时间窗无效，执行时会被拒绝：' + pv.error);
  if (notes.length) previewText += '\n\n' + notes.map((n) => '// ' + n).join('\n// ');
  box.textContent = previewText;
}

export function syncPipelineUI() {
  if (!state.aggTouched && (!state.aggStages || !state.aggStages.length)) {
    state.aggStages = clone(buildDefaultStages());
  }
  renderQuickVisibility();
  renderAggStages();
  refreshAggPreview();
}

export async function runAgg(btn, point) {
  const ctx = connCtxOrToast();
  if (!ctx) return;
  const bf = buildExtraFilter();
  if (bf.error) {
    toast(bf.error);
    return;
  }
  const wp = windowPayload();
  if (wp.error) {
    toast(wp.error);
    return;
  }
  const stages = (state.aggStages || []).filter((st) => st && typeof st === 'object' && !Array.isArray(st));
  if (!stages.length) {
    toast('请至少添加一个聚合阶段');
    return;
  }
  for (let i = 0; i < stages.length; i += 1) {
    const keys = Object.keys(stages[i]);
    if (keys.length !== 1) {
      toast(`阶段 #${i + 1} 应只包含一个顶层键`);
      return;
    }
  }
  const useFilter = $('#aggUseFilter') ? $('#aggUseFilter').checked : true;
  const payload = Object.assign({
    op: 'pipeline',
    window: wp.payload,
    filter: useFilter ? (bf.filter || {}) : {},
    stages,
  }, ctx);
  const myWorkspace = state.workspaceId;
  const clickPoint = point || centerOf(btn || $('#btnAggRun'));
  let historyQuery = null;
  try {
    historyQuery = {
      rootGroup: state.rootGroup ? JSON.parse(JSON.stringify(state.rootGroup)) : null,
      filter: useFilter ? JSON.parse(JSON.stringify(bf.filter || {})) : {},
      filterMode: state.filterMode === 'raw' ? 'raw' : 'builder',
      rawFilter: state.filterMode === 'raw' && state.rawFilter ? JSON.parse(JSON.stringify(state.rawFilter)) : null,
      rawFilterText: state.filterMode === 'raw' ? String(state.rawFilterText || '') : '',
      timeField: state.timeField || '',
      winMode: state.winMode,
      winRel: state.winRel,
      winSince: ($('#winSince') || {}).value || '',
      winUntil: ($('#winUntil') || {}).value || '',
      aggStages: JSON.parse(JSON.stringify(stages)),
      aggUseFilter: useFilter,
    };
  } catch (e) {
    historyQuery = null;
  }

  state.resultState.agg = { loading: true, loadingText: '正在执行聚合…' };
  renderZone('agg');
  const aggToken = ++aggRequestSeq;
  const handle = startRun('agg', { stage: '正在执行聚合', conn: ctx.conn });
  const restoreBtn = startButtonBusy(btn || $('#btnAggRun'), '执行中…');
  if (clickPoint) fxClick(clickPoint, { factor: 0.9 });

  const sameCtx = () => state.activeConnId === ctx.conn &&
    state.database === ctx.database && state.collection === ctx.collection;

  try {
    const res = await safePost(payloadWithRun(payload, handle), { signal: handle.controller.signal });
    if (handle.cancelled) {
      if (aggToken === aggRequestSeq && state.workspaceId === myWorkspace && sameCtx()) {
        state.resultState.agg = { kind: 'cancelled', message: '已取消聚合', elapsedMs: handle.elapsed() };
        renderZone('agg');
        recordHistory({
          kind: 'agg',
          status: 'cancelled',
          elapsedMs: handle.elapsed(),
          rowCount: 0,
          query: historyQuery,
        });
      }
      return;
    }
    if (!isRunCurrent(handle) || state.workspaceId !== myWorkspace || !sameCtx()) return;
    if (!res || !res.ok) {
      const err = res || { kind: 'ERROR', message: '无响应' };
      state.resultState.agg = { error: err };
      renderZone('agg');
      recordHistory({
        kind: 'agg',
        status: 'error',
        elapsedMs: err.elapsed_ms != null ? err.elapsed_ms : handle.elapsed(),
        rowCount: 0,
        errorKind: err.kind || 'ERROR',
        errorMessage: err.message || '',
        query: historyQuery,
      });
      fxResult('error', { point: clickPoint, kind: 'agg' });
      return;
    }
    state.resultState.agg = { kind: 'docs', res };
    renderZone('agg');
    toast(`聚合完成：${res.rows} 行 · ${fmtMs(res.elapsed_ms)}`);
    recordHistory({
      kind: 'agg',
      status: (res.rows || 0) === 0 ? 'empty' : 'ok',
      elapsedMs: res.elapsed_ms != null ? res.elapsed_ms : handle.elapsed(),
      rowCount: res.rows || 0,
      total: res.rows || 0,
      query: historyQuery,
    });
    fxResult((res.rows || 0) === 0 ? 'empty' : 'success', { point: clickPoint, kind: 'agg' });
  } finally {
    finishRun(handle);
    restoreBtn();
  }
}

export function initPipeline() {
  if (bound) return;
  bound = true;
  syncPipelineUI();

  const box = $('#aggStages');
  if (box) {
    box.addEventListener('click', (e) => {
      const del = e.target.closest('[data-act="del-stage"]');
      if (!del) return;
      const idx = Number(del.dataset.idx);
      state.aggStages.splice(idx, 1);
      state.aggTouched = true;
      renderAggStages();
      refreshAggPreview();
    });
    box.addEventListener('change', (e) => {
      const ta = e.target.closest('.stage-json');
      if (!ta) return;
      const idx = Number(ta.dataset.idx);
      try {
        const obj = JSON.parse(ta.value);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          throw new Error('阶段必须是 JSON 对象');
        }
        state.aggStages[idx] = obj;
        state.aggTouched = true;
        ta.classList.remove('invalid');
        const row = ta.closest('.stage-row');
        if (row) {
          const t = row.querySelector('.stage-type');
          if (t) t.textContent = stageType(obj);
        }
      } catch (err) {
        ta.classList.add('invalid');
        toast('阶段 JSON 无效：' + (err && err.message ? err.message : err));
      }
      refreshAggPreview();
    });
  }

  const panel = $('#panel-agg');
  if (panel) {
    panel.addEventListener('click', (e) => {
      const qb = e.target.closest('.quick-btn');
      if (!qb) return;
      const stageName = qb.dataset.stage;
      const recipeName = qb.dataset.recipe;
      if (stageName) {
        const tpl = stageTemplate(stageName);
        if (tpl) {
          state.aggStages.push(clone(tpl));
          state.aggTouched = true;
          renderAggStages();
          refreshAggPreview();
        }
      } else if (recipeName) {
        const recipes = buildRecipes();
        if (recipes[recipeName]) {
          state.aggStages = clone(recipes[recipeName]);
          state.aggTouched = true;
          renderAggStages();
          refreshAggPreview();
          toast('已载入配方：' + qb.textContent);
        }
      }
    });
  }

  const useFilter = $('#aggUseFilter');
  if (useFilter) useFilter.addEventListener('change', refreshAggPreview);
  const clearBtn = $('#btnAggClear');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      state.aggStages = [];
      state.aggTouched = true;
      renderAggStages();
      refreshAggPreview();
    });
  }
  const runBtn = $('#btnAggRun');
  if (runBtn) runBtn.addEventListener('click', (e) => runAgg(e.currentTarget, { x: e.clientX, y: e.clientY }));

  const schedule = rafThrottle(() => {
    renderQuickVisibility();
    if (!state.aggTouched) {
      state.aggStages = clone(buildDefaultStages());
      renderAggStages();
    }
    refreshAggPreview();
    refreshRiskUi();
  });
  bus.on('filter-change', rafThrottle(refreshAggPreview));
  bus.on('window-change', rafThrottle(refreshAggPreview));
  bus.on('schema-change', schedule);
  bus.on('workspace-restored', syncPipelineUI);
  refreshAggPreview();
  refreshRiskUi();
}