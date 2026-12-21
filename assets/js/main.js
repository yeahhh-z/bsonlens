// 应用入口: 组装各模块、Tab 切换与按需加载、统一预览调度、快捷键

import { $, $$, toast, bus, rafThrottle, fmtSpan } from './utils.js';
import { state } from './store.js';
import { initTheme } from './theme.js';
import {
  initTimeWindow,
  buildWindowPreview,
  updateWindowPreview,
} from './timewindow.js';
import {
  initBuilder,
  newGroup,
  newCond,
  renderBuilder,
  buildExtraFilter,
  focusCond,
  leaveRawFilter,
} from './builder.js';
import { renderZone, bindZone, initDrawer, initExport, closeDrawer } from './results.js';
import { initFindQueries, runFind, runCount } from './queries.js';
import { initSidebar } from './sidebar.js';
import { initDocEditor } from './docedit.js';
import { initConnections } from './connections.js';
import { initSettings } from './settings.js';
import { initWorkspace } from './workspace.js';
import { initEffects } from './effects.js';
import { initRunControl } from './runcontrol.js';
import { initHistory } from './history.js';
import { initPanes } from './panes.js';
import { initFilterJson } from './filterjson.js';
import { initSavedQueries } from './savedqueries.js';
import { initWriteSafety } from './writesafety.js';
import { initConfirmDialog } from './confirm.js';
import { refreshRiskUi } from './health.js';

// ---------------- 统一预览刷新 ----------------
function refreshFilterPreview() {
  const warn = $('#previewWarn');
  const pre = $('#filterPreview');
  const scope = $('#statsScope');
  const bf = buildExtraFilter();
  const pv = buildWindowPreview();

  const problems = [];
  if (bf.error) problems.push(bf.error);
  for (const p of bf.problems || []) {
    if (p !== bf.error) problems.push(p);
  }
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

  const parts = [];
  if (bf.filter) parts.push(bf.filter);
  if (!pv.disabled && !pv.error && state.timeField) {
    parts.push({ [state.timeField]: { $gte: pv.beginUtc, $lt: pv.endUtc } });
  }
  let eff = {};
  if (parts.length === 1) eff = parts[0];
  else if (parts.length > 1) eff = { $and: parts };
  if (pre) pre.textContent = JSON.stringify(eff, null, 2);

  if (scope) {
    const bits = [];
    if (pv.disabled) {
      bits.push('时间窗：未启用（全集合范围）');
    } else if (pv.error) {
      bits.push('时间窗：' + pv.error);
    } else {
      bits.push(`时间窗（${state.timeField}）：本地 ${pv.beginLocal} ~ ${pv.endLocal}（${fmtSpan(pv.spanMs)}）`);
    }
    if (bf.filter) bits.push('筛选：' + JSON.stringify(bf.filter));
    else bits.push(pv.disabled ? '筛选：无（全集合查询）' : '筛选：无（仅时间窗）');
    scope.textContent = bits.join(' ｜ ');
  }
  refreshRiskUi();
}

// ---------------- Tab 与按需模块加载 ----------------
let aggMod = null;
let statsMod = null;
let aggPromise = null;
let statsPromise = null;

function loadAgg() {
  if (aggMod) return Promise.resolve(aggMod);
  if (!aggPromise) {
    aggPromise = import('./pipeline.js')
      .then((m) => {
        m.initPipeline();
        aggMod = m;
        return m;
      })
      .catch((err) => {
        aggPromise = null;
        toast('聚合模块加载失败：' + (err && err.message ? err.message : err));
        throw err;
      });
  }
  return aggPromise;
}

function loadStats() {
  if (statsMod) return Promise.resolve(statsMod);
  if (!statsPromise) {
    statsPromise = import('./stats.js')
      .then((m) => {
        m.initStats();
        statsMod = m;
        return m;
      })
      .catch((err) => {
        statsPromise = null;
        toast('统计模块加载失败：' + (err && err.message ? err.message : err));
        throw err;
      });
  }
  return statsPromise;
}

function switchTab(name) {
  state.activePanel = name;
  $$('#tabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.panel').forEach((p) => p.classList.toggle('active', p.id === 'panel-' + name));
  if (name === 'agg') loadAgg().catch(() => {});
  if (name === 'stats') loadStats().catch(() => {});
}

// ---------------- 初始化 ----------------
function bindGlobal() {
  const schedulePreview = rafThrottle(refreshFilterPreview);
  bus.on('filter-change', schedulePreview);
  bus.on('window-change', () => {
    updateWindowPreview();
    schedulePreview();
  });
  bus.on('schema-change', schedulePreview);
  bus.on('schema-change', () => {
    ['find', 'agg', 'stats'].forEach((z) => {
      if (!state.resultState || !state.resultState[z]) renderZone(z);
    });
  });
  bus.on('switch-tab', (name) => switchTab(name));
  bus.on('history-restore-run', (detail) => {
    const kind = detail && detail.kind ? detail.kind : 'find';
    if (kind === 'agg') {
      switchTab('agg');
      loadAgg().then((m) => m.runAgg($('#btnAggRun'))).catch(() => {});
    } else if (kind === 'distinct') {
      switchTab('stats');
      loadStats().then((m) => m.runStatDistinct($('#btnStatDistinct'))).catch(() => {});
    } else if (kind === 'top') {
      switchTab('stats');
      loadStats().then((m) => m.runStatTop($('#btnStatTop'))).catch(() => {});
    } else if (kind === 'count') {
      switchTab('find');
      runCount($('#btnCount'));
    } else {
      switchTab('find');
      runFind($('#btnRun'));
    }
  });

  const tabs = $('#tabs');
  if (tabs) {
    tabs.addEventListener('click', (e) => {
      const tab = e.target.closest('.tab');
      if (tab) switchTab(tab.dataset.tab);
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (document.querySelector('.modal-mask.open')) return;
      closeDrawer();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      if (document.querySelector('.modal-mask.open')) return;
      e.preventDefault();
      const active = $('#tabs .tab.active');
      const name = active ? active.dataset.tab : 'find';
      if (name === 'agg') {
        loadAgg().then((m) => m.runAgg($('#btnAggRun'))).catch(() => {});
      } else if (name === 'stats') {
        // 统计页无默认动作
      } else {
        runFind($('#btnRun'));
      }
    }
  });
}

function init() {
  try {
    if (window.pywebview) document.documentElement.setAttribute('data-desktop', '1');
  } catch (e) { /* ignore */ }
  initConfirmDialog();
  initEffects();
  initRunControl();
  initPanes();
  initWriteSafety();
  initTheme();
  initTimeWindow();
  initBuilder();
  initFilterJson();
  initFindQueries();
  initDrawer();
  initExport();
  initDocEditor();
  initSettings();
  initHistory();
  initSavedQueries();
  bindZone('find');
  bindZone('agg');
  bindZone('stats');

  initSidebar({
    onAddField: (field) => {
      switchTab('find');
      leaveRawFilter();
      const c = newCond(field);
      state.rootGroup.items.push(c);
      renderBuilder();
      focusCond(c.id);
      toast('已添加条件：' + field);
    },
  });

  state.rootGroup = state.rootGroup || newGroup('and', []);
  renderBuilder();
  updateWindowPreview();
  refreshFilterPreview();
  initWorkspace();
  renderZone('find');
  renderZone('agg');
  renderZone('stats');
  initConnections();
}

bindGlobal();
init();