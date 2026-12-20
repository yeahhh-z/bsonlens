// 查询运行控制: 按 (workspaceId, zone) 隔离的 AbortController / 计时 / 阶段 / 取消

import { state } from './store.js';
import { ZONE_EL } from './constants.js';
import { cancelQuery } from './api.js';

const runs = new Map();
const STATUS_EL = { find: 'runStatusFind', agg: 'runStatusAgg', stats: 'runStatusStats' };
const CANCEL_EL = { find: 'btnCancelFind', agg: 'btnCancelAgg', stats: 'btnCancelStats' };
let bound = false;

function el(id) {
  return document.getElementById(id);
}

function emitRunState(zone, running, workspaceId) {
  try {
    document.dispatchEvent(new CustomEvent('mqs-run-state', {
      detail: { zone, running, workspaceId: workspaceId || state.workspaceId || '' },
    }));
  } catch (e) { /* ignore */ }
}

function updateUi(handle) {
  const status = el(STATUS_EL[handle.zone]);
  const cancelBtn = el(CANCEL_EL[handle.zone]);
  const text = `已耗时 ${(handle.elapsed() / 1000).toFixed(1)} s · ${handle.stage}`;
  if (status) {
    status.textContent = text;
    status.hidden = false;
  }
  if (cancelBtn) {
    cancelBtn.hidden = false;
    cancelBtn.disabled = false;
  }
  const zoneBox = document.getElementById(ZONE_EL[handle.zone] || '');
  const st = state.resultState && state.resultState[handle.zone];
  if (zoneBox && st && st.loading) {
    const loading = zoneBox.querySelector('.result-empty');
    if (loading) loading.textContent = '⏳ ' + text;
    st.loadingText = text;
  }
}

function hideUi(zone) {
  const status = el(STATUS_EL[zone]);
  const cancelBtn = el(CANCEL_EL[zone]);
  if (status) {
    status.hidden = true;
    status.textContent = '';
  }
  if (cancelBtn) {
    cancelBtn.hidden = true;
    cancelBtn.disabled = true;
  }
}

function stopTimer(handle) {
  if (handle && handle.timer) {
    clearInterval(handle.timer);
    handle.timer = null;
  }
}

function newRequestId() {
  return 'q' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function startRun(zone, opts = {}) {
  cancelRun(zone, { silent: true, skipServer: true });
  const ws = state.workspaceId || '';
  const controller = new AbortController();
  const handle = {
    zone,
    workspaceId: ws,
    key: ws + ':' + zone,
    requestId: newRequestId(),
    connId: opts.conn || state.activeConnId || '',
    controller,
    startedAt: Date.now(),
    stage: opts.stage || '正在准备查询',
    cancelled: false,
    done: false,
    timer: null,
    elapsed() {
      return Math.max(0, Date.now() - this.startedAt);
    },
    setStage(text) {
      if (!text || this.done || this.cancelled) return;
      this.stage = String(text);
      updateUi(this);
    },
  };
  runs.set(handle.key, handle);
  updateUi(handle);
  handle.timer = setInterval(() => {
    if (!handle.done && !handle.cancelled) updateUi(handle);
  }, 150);
  emitRunState(zone, true, handle.workspaceId);
  return handle;
}

export function isRunCurrent(handle) {
  if (!handle || handle.done || handle.cancelled) return false;
  return runs.get(handle.key) === handle && state.workspaceId === handle.workspaceId;
}

export function finishRun(handle) {
  if (!handle) return;
  stopTimer(handle);
  const wasCurrent = runs.get(handle.key) === handle;
  if (wasCurrent) runs.delete(handle.key);
  handle.done = true;
  // 已切换到其它查询窗口: 旧窗口请求收尾时不得改动当前窗口的状态条/取消按钮
  if (state.workspaceId !== handle.workspaceId) return;
  const zoneStillRunning = Array.from(runs.values()).some((h) => h.zone === handle.zone && h.workspaceId === state.workspaceId);
  if (!zoneStillRunning) {
    hideUi(handle.zone);
    emitRunState(handle.zone, false, handle.workspaceId);
  }
}

export function cancelRun(zone, opts = {}) {
  const key = (state.workspaceId || '') + ':' + zone;
  const handle = runs.get(key);
  if (!handle || handle.done) return false;
  handle.cancelled = true;
  handle.done = true;
  stopTimer(handle);
  runs.delete(key);
  try { handle.controller.abort(); } catch (e) { /* ignore */ }
  hideUi(zone);
  emitRunState(zone, false, handle.workspaceId);
  if (!opts.skipServer) {
    cancelQuery(handle.requestId, handle.connId).catch(() => {});
  }
  if (!opts.silent) {
    import('./utils.js').then((m) => m.toast('已取消查询')).catch(() => {});
  }
  return true;
}

export function cancelWorkspaceRuns(workspaceId) {
  const prefix = (workspaceId || '') + ':';
  const keys = Array.from(runs.keys()).filter((k) => k.startsWith(prefix));
  keys.forEach((key) => {
    const handle = runs.get(key);
    if (!handle) return;
    handle.cancelled = true;
    handle.done = true;
    stopTimer(handle);
    runs.delete(key);
    try { handle.controller.abort(); } catch (e) { /* ignore */ }
    hideUi(handle.zone);
    emitRunState(handle.zone, false, workspaceId);
    cancelQuery(handle.requestId, handle.connId).catch(() => {});
  });
}

export function payloadWithRun(body, handle) {
  const out = Object.assign({}, body || {});
  if (handle && handle.requestId) out.request_id = handle.requestId;
  return out;
}

export function startButtonBusy(btn, busyText) {
  if (!btn) return () => {};
  const origText = btn.textContent;
  const origDisabled = btn.disabled;
  btn.disabled = true;
  btn.textContent = busyText || '处理中…';
  return () => {
    if (!btn.isConnected) return;
    btn.disabled = origDisabled;
    btn.textContent = origText;
  };
}

export function initRunControl() {
  if (bound) return;
  bound = true;
  Object.keys(CANCEL_EL).forEach((zone) => {
    const btn = el(CANCEL_EL[zone]);
    if (btn) {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        cancelRun(zone);
      });
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !(e.ctrlKey || e.metaKey)) return;
    const active = document.querySelector('.panel.active');
    if (!active) return;
    const zone = active.id === 'panel-agg' ? 'agg' : active.id === 'panel-stats' ? 'stats' : 'find';
    if (runs.has((state.workspaceId || '') + ':' + zone)) {
      e.preventDefault();
      cancelRun(zone);
    }
  });
}