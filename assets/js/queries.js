// 查找页 / 计数: 执行 find 与 count, 翻页, 取消, Explain 体检, 历史记录与动效反馈
// 所有请求都会携带当前连接/数据库/集合与时间字段; 切换集合时清空旧结果

import { $, toast, bus, copyText, clampInt, fmtMs } from './utils.js';
import { state } from './store.js';
import { PAGE_SIZES, DEFAULT_PAGE_SIZE } from './constants.js';
import { safePost } from './api.js';
import { buildExtraFilter } from './builder.js';
import { windowPayload, buildWindowPreview } from './timewindow.js';
import { renderZone, refreshExplainBox } from './results.js';
import {
  startRun, finishRun, isRunCurrent, payloadWithRun, startButtonBusy,
} from './runcontrol.js';
import { fxClick, fxResult, centerOf } from './effects.js';
import { recordHistory } from './history.js';

const LS_PAGE_SIZE = 'mqs_page_size';
const LS_AUTO_EXPLAIN = 'mqs_auto_explain';

function loadPageSize() {
  try {
    const n = clampInt(localStorage.getItem(LS_PAGE_SIZE), 1, 200, DEFAULT_PAGE_SIZE);
    if (PAGE_SIZES.includes(n)) return n;
  } catch (e) { /* ignore */ }
  return DEFAULT_PAGE_SIZE;
}

function savePageSize(n) {
  try {
    localStorage.setItem(LS_PAGE_SIZE, String(n));
  } catch (e) { /* ignore */ }
}

function loadAutoExplain() {
  try {
    const v = localStorage.getItem(LS_AUTO_EXPLAIN);
    return v == null ? true : v === '1';
  } catch (e) {
    return true;
  }
}

function saveAutoExplain(checked) {
  try {
    localStorage.setItem(LS_AUTO_EXPLAIN, checked ? '1' : '0');
  } catch (e) { /* ignore */ }
}

function setZone(zone, st) {
  state.resultState[zone] = st;
  renderZone(zone);
}

function sameContext(obj) {
  return !!obj &&
    state.activeConnId === obj.conn &&
    state.database === obj.database &&
    state.collection === obj.collection;
}

// 每次翻页/重查递增, 防止被新请求取消的旧请求回写当前界面
let pageRequestSeq = 0;
let countToken = { find: 0, stats: 0 };

function clonePlain(v) {
  try { return v == null ? v : JSON.parse(JSON.stringify(v)); } catch (e) { return null; }
}

function captureBaseQuery(filter) {
  return {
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
    sort: ($('#optSort') || {}).value || '_id',
    dir: ($('#optDir') || {}).value || 'asc',
    bodies: $('#optBodies') ? $('#optBodies').checked : true,
    pageSize: state.pageSize,
  };
}

// 统一取当前连接上下文; 未登录/未选集合时给出提示并返回 null
export function connCtxOrToast() {
  if (!state.activeConnId || !state.connected) {
    toast('请先在左侧选择连接并点击「连接」登录');
    return null;
  }
  if (!state.database || !state.collection) {
    toast('请先在左侧选择数据库与集合');
    return null;
  }
  return {
    conn: state.activeConnId,
    database: state.database,
    collection: state.collection,
    time_field: state.timeField || '',
  };
}

export function currentFilterOrToast() {
  const bf = buildExtraFilter();
  if (bf.error) {
    toast(bf.error);
    return null;
  }
  return bf;
}

export function currentWindowOrToast() {
  const wp = windowPayload();
  if (wp.error) {
    toast(wp.error);
    return null;
  }
  return wp;
}

// 查找翻页需要固定时间窗: 首次执行时把相对/自定义时间窗冻结为绝对本地时间, 后续翻页复用同一区间
function findFrozenWindowOrToast() {
  if (!state.timeField) {
    const wp = windowPayload();
    if (wp.error) { toast(wp.error); return null; }
    return { mode: 'none' };
  }
  const wp = currentWindowOrToast();
  if (!wp) return null;
  if (wp.payload && wp.payload.mode === 'none') return { mode: 'none' };
  const pv = buildWindowPreview();
  if (pv.error) {
    toast(pv.error);
    return null;
  }
  return { mode: 'absolute', since: pv.beginLocal, until: pv.endLocal };
}

// 异步 Explain 体检: 不阻塞主结果展示, 使用 runcontrol 以支持取消与状态展示
function requestExplain(snap, fp) {
  if (!snap || !fp || state.findPage !== fp || !sameContext(snap)) return;
  const myWorkspace = state.workspaceId;
  const token = (fp._explainToken || 0) + 1;
  fp._explainToken = token;
  state.explain = state.explain && typeof state.explain === 'object' ? state.explain : { find: null };
  state.explain.find = { loading: true };
  refreshExplainBox();

  const handle = startRun('find', { stage: '正在 Explain 体检', conn: snap.conn });
  const payload = payloadWithRun({
    op: 'explain',
    conn: snap.conn,
    database: snap.database,
    collection: snap.collection,
    time_field: snap.timeField || '',
    window: snap.window,
    filter: snap.filter || {},
    sort: snap.sort || '_id',
    asc: !!snap.asc,
    skip: fp.skip || 0,
    limit: fp.limit || 50,
    omit_fields: snap.omitFields || [],
  }, handle);

  (async () => {
    try {
      const res = await safePost(payload, { signal: handle.controller.signal });
      if (handle.cancelled) {
        if (state.workspaceId === myWorkspace && fp._explainToken === token && state.findPage === fp) {
          state.explain.find = { error: { message: '已取消 Explain 体检' } };
          refreshExplainBox();
        }
        return;
      }
      if (!isRunCurrent(handle) || state.workspaceId !== myWorkspace || state.findPage !== fp || !sameContext(snap) || fp._explainToken !== token) return;
      if (!res || !res.ok) {
        state.explain.find = { error: res || { message: '无响应' } };
      } else {
        state.explain.find = { data: res.data || {}, elapsed_ms: res.elapsed_ms };
      }
      refreshExplainBox();
    } catch (err) {
      if (state.workspaceId === myWorkspace && fp._explainToken === token && state.findPage === fp) {
        state.explain.find = { error: { message: err && err.message ? err.message : String(err) } };
        refreshExplainBox();
      }
    } finally {
      finishRun(handle);
    }
  })();
}

function maybeAutoExplain(snap, fp) {
  const el = $('#optExplain');
  if (!el || !el.checked) return;
  setTimeout(() => {
    if (state.findPage === fp && sameContext(snap)) requestExplain(snap, fp);
  }, 0);
}

async function fetchFindTotal(btn) {
  const fp = state.findPage;
  if (!fp) return null;
  const myWorkspace = state.workspaceId;
  const snap = fp.snapshot;
  let disabledBefore = false;
  const origText = btn ? btn.textContent : '';
  if (btn) {
    disabledBefore = btn.disabled;
    btn.disabled = true;
    btn.textContent = '统计中…';
  }
  const handle = startRun('find', { stage: '正在统计总数', conn: snap.conn });
  try {
    const res = await safePost(payloadWithRun({
      op: 'count',
      conn: snap.conn,
      database: snap.database,
      collection: snap.collection,
      time_field: snap.timeField || '',
      window: snap.window,
      filter: snap.filter,
    }, handle), { signal: handle.controller.signal });
    if (handle.cancelled) {
      if (state.workspaceId === myWorkspace) toast('已取消统计总数');
      return null;
    }
    if (!isRunCurrent(handle) || state.workspaceId !== myWorkspace) return null;
    if (!res || !res.ok) {
      const msg = String((res && res.message) || '未知错误').split('\n')[0].slice(0, 140);
      toast('统计总条数失败：' + msg);
      return null;
    }
    fp.total = Number(res.count) || 0;
    return fp.total;
  } finally {
    finishRun(handle);
    if (btn && btn.isConnected) {
      btn.disabled = disabledBefore;
      btn.textContent = origText;
    }
  }
}

async function executeFindPage(skip, btn, opts = {}) {
  const fp = state.findPage;
  if (!fp) return;
  const myWorkspace = state.workspaceId;
  const snap = fp.snapshot;
  const limit = fp.limit;
  const prevRes = fp.res || null;
  const pageNo = Math.floor(skip / limit) + 1;
  const point = opts.point || centerOf(btn || $('#btnRun'));
  const payload = {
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
    bodies: snap.bodies,
    omit_fields: snap.omitFields || [],
    skip,
  };

  bus.emit('switch-tab', 'find');
  setZone('find', { loading: true, loadingText: skip > 0 ? `正在加载第 ${pageNo} 页…` : '正在查询文档…' });
  const reqToken = ++pageRequestSeq;
  const handle = startRun('find', {
    stage: skip > 0 ? `正在加载第 ${pageNo} 页` : '正在查询文档',
    conn: snap.conn,
  });
  const restoreBtn = startButtonBusy(btn || $('#btnRun'), skip > 0 ? '加载中…' : '查询中…');
  let explainTarget = null;

  try {
    const res = await safePost(payloadWithRun(payload, handle), { signal: handle.controller.signal });

    if (handle.cancelled) {
      if (reqToken === pageRequestSeq && state.workspaceId === myWorkspace && sameContext(snap) && state.findPage === fp) {
        if (skip === 0 && opts.record) {
          state.findPage = null;
          state.explain = { find: null };
          setZone('find', { kind: 'cancelled', message: '已取消本次查询', elapsedMs: handle.elapsed() });
          if (opts.historyQuery) {
            recordHistory({
              kind: 'find',
              status: 'cancelled',
              elapsedMs: handle.elapsed(),
              rowCount: 0,
              query: opts.historyQuery,
            });
          }
        } else if (prevRes) {
          setZone('find', { kind: 'docs', res: prevRes });
          toast(skip > 0 ? '已取消翻页' : '已取消加载');
        } else {
          renderZone('find');
        }
      }
      return;
    }
    if (!isRunCurrent(handle) || state.workspaceId !== myWorkspace || !sameContext(snap)) return;
    if (!res || !res.ok) {
      const err = res || { kind: 'ERROR', message: '无响应' };
      setZone('find', { error: err });
      if (opts.record && opts.historyQuery) {
        recordHistory({
          kind: 'find',
          status: 'error',
          elapsedMs: err.elapsed_ms != null ? err.elapsed_ms : handle.elapsed(),
          rowCount: 0,
          errorKind: err.kind || 'ERROR',
          errorMessage: err.message || '',
          query: opts.historyQuery,
        });
      }
      fxResult('error', { point, kind: 'find' });
      return;
    }
    const rows = Array.isArray(res.data) ? res.data.length : 0;
    if (skip > 0 && rows === 0) {
      fp.atEnd = true;
      if (prevRes) setZone('find', { kind: 'docs', res: prevRes });
      else renderZone('find');
      toast('已经是最后一页');
      return;
    }
    fp.skip = skip;
    fp.res = res;
    fp.rows = rows;
    if (typeof fp.total === 'number') {
      fp.atEnd = skip + rows >= fp.total;
    } else {
      fp.atEnd = rows < limit;
    }
    setZone('find', { kind: 'docs', res });
    const extra = res.split ? `（分片 ${res.chunks ? res.chunks.length : 1}/${res.chunk_total || 1}）` : '';
    toast(`第 ${pageNo} 页：${rows} 行${extra} · ${fmtMs(res.elapsed_ms)}`);
    if (opts.record) {
      if (opts.historyQuery) {
        recordHistory({
          kind: 'find',
          status: rows === 0 ? 'empty' : 'ok',
          elapsedMs: res.elapsed_ms != null ? res.elapsed_ms : handle.elapsed(),
          rowCount: rows,
          total: fp.total,
          query: opts.historyQuery,
        });
      }
      fxResult(rows === 0 ? 'empty' : 'success', { point, kind: 'find' });
      if (skip === 0) explainTarget = { snap, fp };
    }
  } finally {
    finishRun(handle);
    restoreBtn();
    if (explainTarget) maybeAutoExplain(explainTarget.snap, explainTarget.fp);
  }
}

export async function runFind(btn, point) {
  const ctx = connCtxOrToast();
  if (!ctx) return;
  const bf = currentFilterOrToast();
  if (!bf) return;
  const frozenWin = findFrozenWindowOrToast();
  if (!frozenWin) return;

  const bodiesEl = $('#optBodies');
  const bodies = bodiesEl ? bodiesEl.checked : true;
  const hasLarge = (state.largeFields || []).length > 0;
  let limit = clampInt(state.pageSize, 1, 200, DEFAULT_PAGE_SIZE);
  if (!PAGE_SIZES.includes(limit)) limit = DEFAULT_PAGE_SIZE;
  if (bodies && hasLarge && limit > 50) {
    limit = 50;
    state.pageSize = 50;
    savePageSize(50);
    toast('显示大字段时每页最多 50 条，已自动调为 50');
  }
  state.pageSize = limit;

  const omitFields = (!bodies && hasLarge) ? state.largeFields.slice() : [];
  const snapshot = {
    conn: ctx.conn,
    database: ctx.database,
    collection: ctx.collection,
    timeField: ctx.time_field,
    window: frozenWin,
    filter: bf.filter || {},
    sort: ($('#optSort') && $('#optSort').value) || '_id',
    asc: (($('#optDir') && $('#optDir').value) || 'asc') === 'asc',
    bodies,
    hasLarge,
    omitFields,
  };
  const clickPoint = point || centerOf(btn || $('#btnRun'));
  const historyQuery = captureBaseQuery(snapshot.filter);
  state.explain = { find: null };
  state.findPage = {
    snapshot,
    limit,
    skip: 0,
    total: null,
    atEnd: false,
    rows: 0,
    res: null,
  };
  if (clickPoint) fxClick(clickPoint, { factor: 0.85 });
  await executeFindPage(0, btn, { record: true, point: clickPoint, historyQuery });
}

async function handleFindPageAction(action) {
  const fp = state.findPage;
  if (!fp) return;
  const limit = fp.limit;
  const skip = fp.skip || 0;
  if (action === 'first') {
    if (skip > 0) await executeFindPage(0, null);
    return;
  }
  if (action === 'prev') {
    if (skip > 0) await executeFindPage(Math.max(0, skip - limit), null);
    return;
  }
  if (action === 'next') {
    if (fp.atEnd) { toast('已经是最后一页'); return; }
    if (typeof fp.total === 'number' && skip + (fp.rows || 0) >= fp.total) {
      fp.atEnd = true;
      renderZone('find');
      toast('已经是最后一页');
      return;
    }
    await executeFindPage(skip + limit, null);
    return;
  }
  if (action === 'last') {
    if (fp.atEnd) { toast('已经是最后一页'); return; }
    if (typeof fp.total !== 'number') {
      const btn = document.querySelector('#findResult [data-page="last"]');
      const cnt = await fetchFindTotal(btn);
      if (cnt == null) return;
    }
    const total = typeof fp.total === 'number' ? fp.total : 0;
    if (total <= 0) { toast('没有可翻页的数据'); return; }
    const pages = Math.max(1, Math.ceil(total / limit));
    const targetSkip = (pages - 1) * limit;
    if (targetSkip === skip) {
      fp.atEnd = true;
      renderZone('find');
      toast(`共 ${total} 条，已经是最后一页`);
      return;
    }
    await executeFindPage(targetSkip, null);
    if (typeof fp.total === 'number' && !fp.atEnd) toast(`已到最后一页（共 ${fp.total} 条）`);
  }
}

function handleFindPageSize(size) {
  let n = clampInt(size, 1, 200, DEFAULT_PAGE_SIZE);
  if (!PAGE_SIZES.includes(n)) n = DEFAULT_PAGE_SIZE;
  const fp = state.findPage;
  if (fp && fp.snapshot && fp.snapshot.bodies && fp.snapshot.hasLarge && n > 50) {
    toast('显示大字段时每页最多 50 条');
    renderZone('find');
    return;
  }
  state.pageSize = n;
  savePageSize(n);
  if (!fp) return;
  fp.limit = n;
  fp.atEnd = false;
  fp.skip = 0;
  state.explain = { find: null };
  executeFindPage(0, null);
}

export async function countInto(zone, btn, point) {
  const ctx = connCtxOrToast();
  if (!ctx) return;
  const bf = currentFilterOrToast();
  if (!bf) return;
  const wp = currentWindowOrToast();
  if (!wp) return;
  const payload = Object.assign({ op: 'count', window: wp.payload, filter: bf.filter || {} }, ctx);
  const myWorkspace = state.workspaceId;
  const clickPoint = point || centerOf(btn);
  const historyQuery = captureBaseQuery(bf.filter);
  if (zone === 'find') {
    state.findPage = null;
    bus.emit('switch-tab', 'find');
  }
  const myCountToken = (countToken[zone] || 0) + 1;
  countToken[zone] = myCountToken;
  setZone(zone, { loading: true, loadingText: '正在计数…' });
  const handle = startRun(zone, { stage: '正在统计 Count', conn: ctx.conn });
  const restoreBtn = startButtonBusy(btn, '计数中…');
  if (clickPoint) fxClick(clickPoint, { factor: 0.75 });
  try {
    const res = await safePost(payloadWithRun(payload, handle), { signal: handle.controller.signal });
    if (handle.cancelled) {
      if (myCountToken === countToken[zone] && state.workspaceId === myWorkspace && sameContext(ctx)) {
        setZone(zone, { kind: 'cancelled', message: '已取消计数', elapsedMs: handle.elapsed() });
        recordHistory({
          kind: 'count',
          status: 'cancelled',
          elapsedMs: handle.elapsed(),
          rowCount: 0,
          query: historyQuery,
        });
      }
      return;
    }
    if (!isRunCurrent(handle) || state.workspaceId !== myWorkspace || !sameContext(ctx)) return;
    if (!res || !res.ok) {
      const err = res || { kind: 'ERROR', message: '无响应' };
      setZone(zone, { error: err });
      recordHistory({
        kind: 'count',
        status: 'error',
        elapsedMs: err.elapsed_ms != null ? err.elapsed_ms : handle.elapsed(),
        rowCount: 0,
        errorKind: err.kind || 'ERROR',
        errorMessage: err.message || '',
        query: historyQuery,
      });
      fxResult('error', { point: clickPoint, kind: 'count' });
      return;
    }
    setZone(zone, { kind: 'count', res });
    const extra = res.split ? `（分片 ${res.chunks ? res.chunks.length : 1}/${res.chunk_total || 1}）` : '';
    toast(`计数完成：${res.count} 条${extra} · ${fmtMs(res.elapsed_ms)}`);
    recordHistory({
      kind: 'count',
      status: 'ok',
      elapsedMs: res.elapsed_ms != null ? res.elapsed_ms : handle.elapsed(),
      rowCount: res.count,
      total: res.count,
      query: historyQuery,
    });
    fxResult('success', { point: clickPoint, kind: 'count' });
  } finally {
    finishRun(handle);
    restoreBtn();
  }
}

export function runCount(btn, point) {
  return countInto('find', btn, point);
}

function resetResultsForCollection() {
  state.findPage = null;
  state.resultState = { find: null, agg: null, stats: null };
  state.zoneDocs = { find: [], agg: [], stats: [] };
  state.zoneIds = { find: [], agg: [], stats: [] };
  state.explain = { find: null };
  renderZone('find');
  renderZone('agg');
  renderZone('stats');
}

export function initFindQueries() {
  state.pageSize = loadPageSize();
  const bodiesEl = $('#optBodies');
  if (bodiesEl) {
    bodiesEl.addEventListener('change', () => {
      const hasLarge = (state.largeFields || []).length > 0;
      if (bodiesEl.checked && hasLarge && state.pageSize > 50) {
        state.pageSize = 50;
        savePageSize(50);
        toast('已把每页条数调为 50（显示大字段限制）');
      }
    });
  }
  const explainOpt = $('#optExplain');
  if (explainOpt) {
    explainOpt.checked = loadAutoExplain();
    explainOpt.addEventListener('change', () => saveAutoExplain(explainOpt.checked));
  }
  const runBtn = $('#btnRun');
  if (runBtn) {
    runBtn.addEventListener('click', (e) => runFind(e.currentTarget, { x: e.clientX, y: e.clientY }));
  }
  const countBtn = $('#btnCount');
  if (countBtn) {
    countBtn.addEventListener('click', (e) => runCount(e.currentTarget, { x: e.clientX, y: e.clientY }));
  }
  const copyBtn = $('#btnCopyFilter');
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      const pre = $('#filterPreview');
      const bf = buildExtraFilter();
      const text = pre ? pre.textContent : JSON.stringify(bf.filter || {}, null, 2);
      const ok = await copyText(text);
      toast(ok ? '已复制 Filter JSON' : '复制失败，请手动选择文本复制');
    });
  }
  bus.on('find-page-action', (action) => {
    handleFindPageAction(action).catch((err) => {
      toast('翻页失败：' + (err && err.message ? err.message : err));
    });
  });
  bus.on('find-page-size', (size) => handleFindPageSize(size));
  bus.on('collection-change', () => resetResultsForCollection());
  bus.on('explain-request', () => {
    const fp = state.findPage;
    if (!fp || !fp.snapshot) {
      toast('请先执行一次查询后再体检');
      return;
    }
    if (!state.resultState.find || state.resultState.find.kind !== 'docs') {
      toast('当前没有可体检的查询结果');
      return;
    }
    requestExplain(fp.snapshot, fp);
  });
  bus.on('docs-mutated', (detail) => {
    const fp = state.findPage;
    if (!fp) return;
    const opText = detail && detail.op === 'insert' ? '新增' : detail && detail.op === 'delete' ? '删除' : '修改';
    executeFindPage(fp.skip || 0, null)
      .then(() => toast(`已刷新当前页（${opText}后）`))
      .catch((err) => toast('刷新当前页失败：' + (err && err.message ? err.message : err)));
  });
}