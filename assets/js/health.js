// 查询体检: 执行前本地风险分析 + 执行后 Explain 指标展示

import { $, esc, fmtDocs, fmtMs } from './utils.js';
import { state } from './store.js';
import { buildExtraFilter } from './builder.js';
import { buildWindowPreview } from './timewindow.js';

function collectFilterFields(filter, out) {
  if (!filter || typeof filter !== 'object') return;
  for (const k of Object.keys(filter)) {
    if (k === '$and' || k === '$or' || k === '$nor') {
      const arr = filter[k];
      if (Array.isArray(arr)) arr.forEach((x) => collectFilterFields(x, out));
      continue;
    }
    if (k.startsWith('$')) continue;
    if (!out.includes(k)) out.push(k);
  }
}

function indexLeadingFields() {
  const out = new Set(['_id']);
  const list = Array.isArray(state.indexes) ? state.indexes : [];
  for (const ix of list) {
    if (!ix) continue;
    const keys = Array.isArray(ix.keys) ? ix.keys : [];
    const first = keys[0];
    let field = '';
    if (Array.isArray(first)) field = first[0];
    else if (typeof first === 'string') field = first;
    if (typeof field === 'string' && field) out.add(field);
  }
  return out;
}

function estimatedDocs() {
  const dbs = Array.isArray(state.databases) ? state.databases : [];
  const db = dbs.find((d) => d && d.name === state.database);
  if (!db) return null;
  const col = (db.collections || []).find((c) => c && c.name === state.collection);
  const n = col && col.estimated_docs;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

export function assessFindRisk() {
  const messages = [];
  let level = 'ok';
  const push = (lvl, msg) => {
    if (!msg) return;
    messages.push(msg);
    if (lvl === 'danger') level = 'danger';
    else if (lvl === 'warn' && level !== 'danger') level = 'warn';
  };
  if (!state.connected || !state.collection) {
    return { level: 'ok', messages: [] };
  }
  const bf = buildExtraFilter();
  if (bf.error) {
    push('warn', '筛选条件存在错误：' + String(bf.error).split('\n')[0]);
    return { level, messages };
  }
  const pv = buildWindowPreview();
  const winOn = !!state.timeField && !pv.disabled && !pv.error;
  const filterFields = [];
  collectFilterFields(bf.filter, filterFields);
  const indexed = indexLeadingFields();
  const timeIndexed = !!(state.timeField && indexed.has(state.timeField));
  const hitFields = filterFields.filter((f) => indexed.has(f));
  const est = estimatedDocs();
  const estTxt = est != null ? `，估算约 ${fmtDocs(est)} 条文档` : '';

  if (pv.error) push('warn', '时间窗无效：' + pv.error);
  if (!winOn) {
    push('warn', `未启用时间窗（当前为全集合范围${estTxt}）`);
  }
  if (!filterFields.length && !winOn) {
    push('danger', '没有筛选条件且未启用时间窗，可能触发全集合扫描');
  } else if (filterFields.length && !hitFields.length && !timeIndexed) {
    push('warn', `筛选字段（${filterFields.slice(0, 4).join('、')}${filterFields.length > 4 ? '…' : ''}）未命中已知索引前缀，可能需要扫描较多文档`);
  }
  if (est != null && est >= 1000000 && !winOn && !hitFields.length) {
    push('danger', '大集合 + 无时间窗 + 无命中索引，查询可能较慢，请尽量补充索引字段条件或缩小时间窗');
  }
  return { level, messages, filterFields, indexedFields: hitFields, timeIndexed, winOn };
}

export function refreshRiskUi() {
  const box = $('#queryRisk');
  if (!box) return assessFindRisk();
  const risk = assessFindRisk();
  if (!risk.messages.length) {
    box.hidden = true;
    box.className = 'query-risk';
    box.innerHTML = '';
    return risk;
  }
  box.hidden = false;
  box.className = 'query-risk ' + risk.level;
  box.innerHTML = risk.messages.map((m) =>
    `<div class="risk-line">${risk.level === 'danger' ? '⛔' : '⚠'} ${esc(m)}</div>`
  ).join('');
  return risk;
}

export function explainBoxHtml(exp) {
  if (!exp) return '';
  if (exp.loading) {
    return '<div class="explain-box loading"><span class="explain-spinner"></span> 正在请求 MongoDB Explain 体检…</div>';
  }
  if (exp.error) {
    const msg = String(exp.error.message || exp.error || '未知错误').split('\n')[0].slice(0, 180);
    return `<div class="explain-box error">Explain 体检不可用：${esc(msg)}</div>`;
  }
  const d = exp.data || {};
  const indexes = Array.isArray(d.indexNames) ? d.indexNames.filter(Boolean) : [];
  const usedIndex = d.usedIndex || (indexes.length ? indexes[0] : '');
  const isScan = d.isCollectionScan === true || (!usedIndex && !indexes.length);
  const docsExamined = d.docsExamined == null ? '—' : d.docsExamined;
  const keysExamined = d.keysExamined == null ? '—' : d.keysExamined;
  const nReturned = d.nReturned == null ? '—' : d.nReturned;
  const ms = d.executionTimeMillis == null ? (exp.elapsed_ms != null ? exp.elapsed_ms : null) : d.executionTimeMillis;
  const stages = Array.isArray(d.stages) ? d.stages : [];
  const indexTxt = indexes.length ? indexes.join(' / ') : (usedIndex || '');
  const planTxt = stages.length ? stages.join(' → ') : (d.planSummary || '—');
  return `<div class="explain-box ${isScan ? 'warn' : 'ok'}">
    <div class="explain-chips">
      <span class="ex-chip">耗时 <b>${esc(ms == null ? '—' : fmtMs(ms))}</b></span>
      <span class="ex-chip">返回 <b>${esc(String(nReturned))}</b></span>
      <span class="ex-chip">扫描文档 <b>${esc(String(docsExamined))}</b></span>
      <span class="ex-chip">扫描索引键 <b>${esc(String(keysExamined))}</b></span>
      <span class="ex-chip ${isScan ? 'bad' : 'good'}">${isScan ? '未命中索引 · COLLSCAN 全表扫描' : '命中索引 <b>' + esc(indexTxt) + '</b>'}</span>
    </div>
    <details class="explain-details">
      <summary>执行计划详情</summary>
      <div class="explain-plan">
        <div>阶段：${esc(planTxt)}</div>
        <div>索引：${esc(indexTxt || '无（集合扫描）')}</div>
        <div>docsExamined / keysExamined / nReturned：${esc(String(docsExamined))} / ${esc(String(keysExamined))} / ${esc(String(nReturned))}</div>
      </div>
    </details>
  </div>`;
}