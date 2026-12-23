// 查询超时设置: 普通查询与聚合管道分别配置, 0 表示无限制（不向服务端发送 maxTimeMS）

export const DEFAULT_QUERY_TIMEOUT_SEC = 30;
export const DEFAULT_PIPELINE_TIMEOUT_SEC = 60;
export const MAX_TIMEOUT_SEC = 86400;

const LS_KEY = 'mqs_query_timeout_v1';
const QUERY_OPS = new Set(['find', 'count', 'distinct', 'top', 'explain']);

function normalizeStored(raw, fallback) {
  if (raw === 0) return 0;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_TIMEOUT_SEC) return fallback;
  return n;
}

export function getTimeoutSettings() {
  const fallback = {
    querySec: DEFAULT_QUERY_TIMEOUT_SEC,
    pipelineSec: DEFAULT_PIPELINE_TIMEOUT_SEC,
  };
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return fallback;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return fallback;
    return {
      querySec: normalizeStored(obj.querySec, DEFAULT_QUERY_TIMEOUT_SEC),
      pipelineSec: normalizeStored(obj.pipelineSec, DEFAULT_PIPELINE_TIMEOUT_SEC),
    };
  } catch (e) {
    return fallback;
  }
}

export function setTimeoutSettings(next) {
  const o = next || {};
  const saved = {
    querySec: normalizeStored(o.querySec, DEFAULT_QUERY_TIMEOUT_SEC),
    pipelineSec: normalizeStored(o.pipelineSec, DEFAULT_PIPELINE_TIMEOUT_SEC),
  };
  try { localStorage.setItem(LS_KEY, JSON.stringify(saved)); } catch (e) { /* ignore */ }
  return saved;
}

export function validateTimeoutSeconds(raw) {
  const text = String(raw == null ? '' : raw).trim();
  if (!/^\d+$/.test(text)) {
    return { ok: false, error: `请输入 1–${MAX_TIMEOUT_SEC} 之间的整数秒` };
  }
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 1 || n > MAX_TIMEOUT_SEC) {
    return { ok: false, error: `请输入 1–${MAX_TIMEOUT_SEC} 之间的整数秒` };
  }
  return { ok: true, value: n };
}

export function formatTimeoutSec(sec) {
  return sec === 0 ? '无限制' : `${sec} 秒`;
}

export function timeoutSummary(settings) {
  const s = settings || getTimeoutSettings();
  return `普通查询 ${formatTimeoutSec(s.querySec)} / 聚合管道 ${formatTimeoutSec(s.pipelineSec)}`;
}

export function getTimeoutMsForOp(op, settings) {
  const s = settings || getTimeoutSettings();
  const key = String(op || '');
  let sec = null;
  if (key === 'pipeline') sec = s.pipelineSec;
  else if (QUERY_OPS.has(key)) sec = s.querySec;
  if (sec === null) return undefined;
  return sec === 0 ? 0 : sec * 1000;
}