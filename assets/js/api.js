// 本地桥接服务 HTTP 封装 (默认同源 /api, 也允许侧栏自定义 apiBase)

import { state } from './store.js';
import { getTimeoutMsForOp } from './querytimeout.js';

export function apiBase() {
  return (state.apiBase || '').replace(/\/+$/, '');
}

export function isDesktopMode() {
  try {
    return document.documentElement.getAttribute('data-desktop') === '1' || !!window.pywebview;
  } catch (e) {
    return false;
  }
}

function networkErrorMessage(err) {
  const msg = err && err.message ? err.message : String(err);
  if (isDesktopMode()) {
    return '无法连接桌面内置本地服务：' + msg +
      '\n请重启 BsonLens 桌面程序；如仍失败，请查看 %LOCALAPPDATA%\\BsonLens\\bsonlens.log。';
  }
  return '无法连接本地桥接服务：' + msg +
    '\n请确认 mongo_query_server.py 已启动（双击 start_bsonlens.bat 或运行 python mongo_query_server.py --open）。';
}

function cancelledResult() {
  return { ok: false, kind: 'CANCELLED', message: '查询已取消' };
}

function isAbortError(err) {
  return !!err && (err.name === 'AbortError' || err.code === 20);
}

export function loadApiBase() {
  if (isDesktopMode()) return '';
  try {
    return localStorage.getItem('mqs_api_base') || '';
  } catch (e) {
    return '';
  }
}

export function saveApiBase(v) {
  if (isDesktopMode()) return;
  try {
    localStorage.setItem('mqs_api_base', v || '');
  } catch (e) { /* ignore */ }
}

export async function getJson(path, opts = {}) {
  try {
    const fetchOpts = { method: 'GET', cache: 'no-store' };
    if (opts && opts.signal) fetchOpts.signal = opts.signal;
    const res = await fetch(apiBase() + path, fetchOpts);
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      return { ok: false, kind: 'PARSE', message: '服务端返回非 JSON (HTTP ' + res.status + ')' };
    }
    if (!res.ok && (!data || data.ok !== false)) {
      return { ok: false, kind: 'SERVER-ERROR', message: 'HTTP ' + res.status, raw: data };
    }
    return data;
  } catch (err) {
    if (isAbortError(err)) return cancelledResult();
    return { ok: false, kind: 'NETWORK', message: networkErrorMessage(err) };
  }
}

export async function postJson(path, body, opts = {}) {
  try {
    const fetchOpts = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    };
    if (opts && opts.signal) fetchOpts.signal = opts.signal;
    const res = await fetch(apiBase() + path, fetchOpts);
    let data = null;
    try {
      data = await res.json();
    } catch (e) {
      return { ok: false, kind: 'PARSE', message: '服务端返回无法解析的响应 (HTTP ' + res.status + ')' };
    }
    if (!res.ok && data && data.ok !== false) {
      return { ok: false, kind: 'SERVER-ERROR', message: 'HTTP ' + res.status, raw: data };
    }
    return data;
  } catch (err) {
    if (isAbortError(err)) return cancelledResult();
    return { ok: false, kind: 'NETWORK', message: networkErrorMessage(err) };
  }
}

export function safePost(body, opts = {}) {
  const payload = body && typeof body === 'object' ? { ...body } : body;
  if (payload && typeof payload === 'object') {
    const timeoutMs = getTimeoutMsForOp(payload.op);
    if (timeoutMs !== undefined) payload.timeout_ms = timeoutMs;
  }
  return postJson('/api/query', payload, opts);
}

export async function cancelQuery(requestId, conn) {
  if (!requestId) return null;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) { /* ignore */ } }, 1500);
    try {
      const res = await fetch(apiBase() + '/api/query/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ request_id: requestId, conn: conn || '' }),
        signal: ctrl.signal,
      });
      if (!res.ok) return null;
      try { return await res.json(); } catch (e) { return null; }
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return null;
  }
}

export function getConnections() {
  return getJson('/api/connections');
}

export function saveConnection(profile) {
  return postJson('/api/connections/save', profile);
}

export function deleteConnection(id) {
  return postJson('/api/connections/delete', { id });
}

export function connectConnection(id, password) {
  const body = { id };
  if (password !== undefined && password !== null && password !== '') body.password = password;
  return postJson('/api/connect', body);
}

export function getMeta(conn) {
  return getJson('/api/meta?conn=' + encodeURIComponent(conn || ''));
}

export function getSchema(conn, db, col, sample) {
  const q = [
    'conn=' + encodeURIComponent(conn || ''),
    'db=' + encodeURIComponent(db || ''),
    'col=' + encodeURIComponent(col || ''),
    'sample=' + encodeURIComponent(String(sample || 200)),
  ].join('&');
  return getJson('/api/schema?' + q);
}

export async function withBusy(btn, fn) {
  if (!btn) {
    await fn();
    return;
  }
  if (btn.disabled) return;
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '处理中…';
  try {
    await fn();
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
}