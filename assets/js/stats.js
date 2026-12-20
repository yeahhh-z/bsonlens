// 统计页 (按需懒加载): Count / Distinct / Top N, 任意时间窗直接查询
// 字段下拉完全来自当前集合采样到的 state.fieldDefs

import { $, esc, toast, clampInt, fmtMs, bus } from './utils.js';
import { state } from './store.js';
import { safePost } from './api.js';
import { renderZone } from './results.js';
import { connCtxOrToast, currentFilterOrToast, currentWindowOrToast, countInto } from './queries.js';
import {
  startRun, finishRun, isRunCurrent, payloadWithRun, startButtonBusy,
} from './runcontrol.js';
import { fxClick, fxResult, centerOf } from './effects.js';
import { recordHistory } from './history.js';

let bound = false;
let statsRequestSeq = 0;

function setZone(st) {
  state.resultState.stats = st;
  renderZone('stats');
}

function clonePlain(v) {
  try { return v == null ? null : JSON.parse(JSON.stringify(v)); } catch (e) { return null; }
}

function captureStatQuery(filter, field, limit) {
  const q = {
    rootGroup: clonePlain(state.rootGroup),
    filter: clonePlain(filter || {}) || {},
    filterMode: state.filterMode === 'raw' ? 'raw' : 'builder',
    rawFilter: state.filterMode === 'raw' ? clonePlain(state.rawFilter) : null,
    rawFilterText: state.filterMode === 'raw' ? String(state.rawFilterText || '') : '',
    timeField: state.timeField || '',
    winMode: state.winMode,
    winRel: state.winRel,
    winSince: ($('#winSince') || {}).value || '',
    winUntil: ($('#winUntil') || {}).value || '',
    field: field || '',
  };
  if (limit != null) q.limit = limit;
  return q;
}

function sameContext(ctx) {
  return state.activeConnId === ctx.conn &&
    state.database === ctx.database &&
    state.collection === ctx.collection;
}

async function runStatsRequest(opts) {
  const {
    kind, btn, point, payload, historyQuery, loadingText, stage, successTone, formatToast,
  } = opts;
  const myWorkspace = state.workspaceId;
  const clickPoint = point || centerOf(btn);
  setZone({ loading: true, loadingText });
  const statsToken = ++statsRequestSeq;
  const handle = startRun('stats', { stage, conn: payload.conn });
  const restoreBtn = startButtonBusy(btn, '处理中…');
  if (clickPoint) fxClick(clickPoint, { factor: 0.8 });
  try {
    const res = await safePost(payloadWithRun(payload, handle), { signal: handle.controller.signal });
    if (handle.cancelled) {
      if (statsToken === statsRequestSeq && state.workspaceId === myWorkspace && sameContext(payload)) {
        setZone({ kind: 'cancelled', message: '已取消统计', elapsedMs: handle.elapsed() });
        recordHistory({
          kind,
          status: 'cancelled',
          elapsedMs: handle.elapsed(),
          rowCount: 0,
          query: historyQuery,
        });
      }
      return;
    }
    if (!isRunCurrent(handle) || state.workspaceId !== myWorkspace || !sameContext(payload)) return;
    if (!res || !res.ok) {
      const err = res || { kind: 'ERROR', message: '无响应' };
      setZone({ error: err });
      recordHistory({
        kind,
        status: 'error',
        elapsedMs: err.elapsed_ms != null ? err.elapsed_ms : handle.elapsed(),
        rowCount: 0,
        errorKind: err.kind || 'ERROR',
        errorMessage: err.message || '',
        query: historyQuery,
      });
      fxResult('error', { point: clickPoint, kind });
      return;
    }
    const tone = successTone(res);
    setZone({ kind: kind === 'distinct' ? 'distinct' : 'top', res });
    toast(formatToast(res));
    const count = kind === 'distinct' ? (Number(res.values) || 0) : (Number(res.rows) || 0);
    recordHistory({
      kind,
      status: count === 0 ? 'empty' : 'ok',
      elapsedMs: res.elapsed_ms != null ? res.elapsed_ms : handle.elapsed(),
      rowCount: count,
      total: count,
      query: historyQuery,
    });
    fxResult(count === 0 ? 'empty' : tone, { point: clickPoint, kind });
  } finally {
    finishRun(handle);
    restoreBtn();
  }
}

export function renderStatFields() {
  const names = (state.fieldDefs || []).map((f) => f.name);
  ['statDistinctField', 'statTopField'].forEach((id) => {
    const sel = document.getElementById(id);
    if (!sel) return;
    if (!names.length) {
      sel.innerHTML = '<option value="">（请先登录并选择集合）</option>';
      return;
    }
    const prev = sel.value;
    sel.innerHTML = names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    if (names.includes(prev)) sel.value = prev;
    else {
      const preferred = names.find((n) => n !== '_id') || names[0];
      sel.value = preferred;
    }
  });
}

export async function runStatDistinct(btn, point) {
  const ctx = connCtxOrToast();
  if (!ctx) return;
  const bf = currentFilterOrToast();
  if (!bf) return;
  const wp = currentWindowOrToast();
  if (!wp) return;
  const field = ($('#statDistinctField') || {}).value || '';
  if (!field) { toast('请先选择去重字段'); return; }
  const payload = Object.assign({ op: 'distinct', window: wp.payload, filter: bf.filter || {}, field }, ctx);
  const historyQuery = captureStatQuery(bf.filter, field, null);
  await runStatsRequest({
    kind: 'distinct',
    btn,
    point,
    payload,
    historyQuery,
    loadingText: '正在去重统计…',
    stage: '正在去重统计',
    successTone: () => 'success',
    formatToast: (res) => {
      const extra = res.split ? `（分片 ${res.chunks ? res.chunks.length : 1}/${res.chunk_total || 1}）` : '';
      return `去重完成：${res.values} 个取值${extra} · ${fmtMs(res.elapsed_ms)}`;
    },
  });
}

export async function runStatTop(btn, point) {
  const ctx = connCtxOrToast();
  if (!ctx) return;
  const bf = currentFilterOrToast();
  if (!bf) return;
  const wp = currentWindowOrToast();
  if (!wp) return;
  const limEl = $('#statTopLimit');
  const limit = clampInt(limEl.value, 1, 200, 10);
  limEl.value = limit;
  const field = ($('#statTopField') || {}).value || '';
  if (!field) { toast('请先选择分组字段'); return; }
  const payload = Object.assign({ op: 'top', window: wp.payload, filter: bf.filter || {}, field, limit }, ctx);
  const historyQuery = captureStatQuery(bf.filter, field, limit);
  await runStatsRequest({
    kind: 'top',
    btn,
    point,
    payload,
    historyQuery,
    loadingText: '正在统计 Top N…',
    stage: '正在统计 Top N',
    successTone: () => 'success',
    formatToast: (res) => {
      const extra = res.split ? `（分片 ${res.chunks ? res.chunks.length : 1}/${res.chunk_total || 1}）` : '';
      return `Top N 完成：${res.rows} 项${extra} · ${fmtMs(res.elapsed_ms)}`;
    },
  });
}

export function initStats() {
  if (bound) return;
  bound = true;
  renderStatFields();
  const countBtn = $('#btnStatCount');
  if (countBtn) countBtn.addEventListener('click', (e) => countInto('stats', e.currentTarget, { x: e.clientX, y: e.clientY }));
  const distinctBtn = $('#btnStatDistinct');
  if (distinctBtn) distinctBtn.addEventListener('click', (e) => runStatDistinct(e.currentTarget, { x: e.clientX, y: e.clientY }));
  const topBtn = $('#btnStatTop');
  if (topBtn) topBtn.addEventListener('click', (e) => runStatTop(e.currentTarget, { x: e.clientX, y: e.clientY }));
  bus.on('schema-change', renderStatFields);
  bus.on('workspace-restored', renderStatFields);
}