// 结果导出: CSV (UTF-8 BOM / RFC4180) / JSON / NDJSON
// 浏览器走 Blob 下载; 下载被环境拦截时降级复制到剪贴板

import { copyText } from './utils.js';
import { isDesktopMode } from './api.js';

function pad2(n) { return String(n).padStart(2, '0'); }

export function stampNow(d = new Date()) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

export function safeFileName(name) {
  return String(name || 'export').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80) || 'export';
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s;
  if (typeof v === 'object') {
    try { s = JSON.stringify(v); } catch (e) { s = String(v); }
  } else {
    s = String(v);
  }
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function docsToCsv(docs, fields) {
  const rows = Array.isArray(docs) ? docs : [];
  let cols = Array.isArray(fields) && fields.length ? fields.slice() : null;
  if (!cols) {
    const seen = new Set();
    cols = [];
    rows.forEach((d) => {
      if (!d || typeof d !== 'object') return;
      Object.keys(d).forEach((k) => {
        if (!seen.has(k)) { seen.add(k); cols.push(k); }
      });
    });
  }
  const head = cols.map(csvCell).join(',');
  const body = rows.map((d) => cols.map((c) => csvCell(d && typeof d === 'object' ? d[c] : '')).join(',')).join('\r\n');
  return '\uFEFF' + head + (rows.length ? '\r\n' + body : '') + '\r\n';
}

export function docsToJson(docs) {
  return JSON.stringify(Array.isArray(docs) ? docs : [], null, 2);
}

export function docsToNdjson(docs) {
  const rows = Array.isArray(docs) ? docs : [];
  return rows.map((d) => JSON.stringify(d)).join('\n') + (rows.length ? '\n' : '');
}

export function buildExport(docs, format, fields) {
  const fmt = String(format || 'json').toLowerCase();
  if (fmt === 'csv') return { content: docsToCsv(docs, fields), mime: 'text/csv;charset=utf-8', ext: 'csv' };
  if (fmt === 'ndjson') return { content: docsToNdjson(docs), mime: 'application/x-ndjson;charset=utf-8', ext: 'ndjson' };
  return { content: docsToJson(docs), mime: 'application/json;charset=utf-8', ext: 'json' };
}

export async function downloadText(filename, content, mime) {
  const name = safeFileName(filename);
  try {
    const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 4000);
    return { ok: true, method: 'download', filename: name, desktop: isDesktopMode() };
  } catch (e) {
    const ok = await copyText(String(content));
    return { ok, method: ok ? 'clipboard' : 'failed', filename: name, error: e && e.message ? e.message : String(e) };
  }
}

export async function exportDocs(docs, opts) {
  const o = opts || {};
  const built = buildExport(docs, o.format, o.fields);
  const base = o.basename || 'mongo_export';
  const filename = `${safeFileName(base)}.${built.ext}`;
  const res = await downloadText(filename, built.content, built.mime);
  return Object.assign({ count: Array.isArray(docs) ? docs.length : 0, format: built.ext, filename }, res);
}

export async function exportSingleDoc(doc, opts) {
  const o = opts || {};
  const base = o.basename || 'document';
  const filename = `${safeFileName(base)}.json`;
  const content = JSON.stringify(doc, null, 2);
  const res = await downloadText(filename, content, 'application/json;charset=utf-8');
  return Object.assign({ count: 1, format: 'json', filename }, res);
}