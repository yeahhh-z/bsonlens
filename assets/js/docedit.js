// 文档读写弹窗: 新增文档 / 编辑文档 (Extended JSON) / 删除文档
// 与 results.js 通过事件总线解耦: doc-insert-request / doc-edit-request / doc-delete-request

import { $, toast, bus } from './utils.js';
import { state } from './store.js';
import { safePost } from './api.js';
import { closeDrawer } from './results.js';
import { canWrite, getWriteMode, requestWriteConfirm } from './writesafety.js';

let openToken = 0;
let mode = '';        // insert | edit
let editingId = null; // Extended JSON _id 字符串
let busy = false;
let deleting = false;

function connCtx() {
  if (!state.activeConnId || !state.connected) {
    toast('请先登录连接并选择集合');
    return null;
  }
  if (!state.database || !state.collection) {
    toast('请先选择数据库与集合');
    return null;
  }
  return { conn: state.activeConnId, database: state.database, collection: state.collection };
}

function setDocError(msg) {
  const box = $('#docModalError');
  if (!box) return;
  if (msg) {
    box.style.display = 'block';
    box.textContent = msg;
  } else {
    box.style.display = 'none';
    box.textContent = '';
  }
}

function setDocHint(text) {
  const box = $('#docModalHint');
  if (box) box.textContent = text;
}

function setDocBusy(on) {
  busy = on;
  ['#btnDocSave', '#btnDocDelete', '#btnDocModalClose', '#btnDocCancel'].forEach((id) => {
    const el = $(id);
    if (el) el.disabled = on;
  });
}

function showDocModal() {
  const modal = $('#docModal');
  if (modal) modal.classList.add('open');
}

function closeDocModal() {
  const modal = $('#docModal');
  if (modal) modal.classList.remove('open');
  openToken += 1;
  busy = false;
  setDocError('');
}

function setDeleteVisible(visible) {
  const btn = $('#btnDocDelete');
  if (btn) btn.style.display = visible ? '' : 'none';
}

function openInsertModal() {
  const ctx = connCtx();
  if (!ctx) return;
  if (!canWrite('新增文档')) return;
  mode = 'insert';
  editingId = null;
  openToken += 1;
  const ta = $('#docJsonInput');
  const title = $('#docModalTitle');
  const saveBtn = $('#btnDocSave');
  if (title) title.textContent = '新增文档';
  if (saveBtn) saveBtn.textContent = '保存新增';
  setDocHint('输入一个 JSON 对象即可新增一条文档；也可以输入 JSON 数组批量插入。支持 MongoDB Extended JSON（如 {"$date": "2026-12-18T00:00:00Z"}、{"$oid": "..."}），保存到 ' +
    `${state.database}.${state.collection}。`);
  setDeleteVisible(false);
  setDocBusy(false);
  setDocError('');
  if (ta) {
    ta.disabled = false;
    ta.value = '{\n  \n}';
    ta.classList.remove('invalid');
  }
  showDocModal();
  setTimeout(() => { if (ta) { ta.focus(); ta.setSelectionRange(3, 3); } }, 30);
}

async function openEditModal(payload) {
  const ctx = connCtx();
  if (!ctx) return;
  if (!canWrite('编辑文档')) return;
  const id = payload && payload.id ? payload.id : state.lastIdJson;
  if (!id) {
    toast('当前文档缺少 _id，无法编辑');
    return;
  }
  mode = 'edit';
  editingId = id;
  const myToken = ++openToken;
  const ta = $('#docJsonInput');
  const title = $('#docModalTitle');
  const saveBtn = $('#btnDocSave');
  if (title) title.textContent = '编辑文档';
  if (saveBtn) saveBtn.textContent = '保存修改';
  setDocHint(`正在按 Extended JSON 读取文档完整内容（${state.database}.${state.collection}）；保存时会整体替换该文档，不能修改 _id。`);
  setDeleteVisible(true);
  setDocError('');
  setDocBusy(true);
  if (ta) {
    ta.disabled = true;
    ta.value = '// 加载中…';
    ta.classList.remove('invalid');
  }
  showDocModal();
  const res = await safePost(Object.assign({ op: 'get_doc', id }, ctx));
  if (myToken !== openToken) return;
  setDocBusy(false);
  if (!res || !res.ok) {
    const msg = String((res && res.message) || '读取文档失败');
    setDocError(msg);
    if (ta) { ta.value = '// 读取失败\n// ' + msg.split('\n')[0]; ta.classList.add('invalid'); }
    return;
  }
  if (ta) {
    ta.disabled = false;
    ta.value = res.doc_json || '{}';
    ta.classList.remove('invalid');
    ta.focus();
  }
  setDocHint('已加载文档的 Extended JSON（保留 ObjectId / Date 等类型）。保存将整体替换除 _id 外的内容；使用 Ctrl+Enter 可快速保存。');
}

function parseEditorJson() {
  const ta = $('#docJsonInput');
  const raw = ta ? ta.value : '';
  if (!raw || !raw.trim()) throw new Error('文档 JSON 不能为空');
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch (e) {
    throw new Error('JSON 解析失败：' + e.message);
  }
  if (Array.isArray(obj)) {
    if (!obj.length) throw new Error('文档数组不能为空');
    if (obj.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) {
      throw new Error('文档数组中的每个元素都必须是 JSON 对象');
    }
    return obj;
  }
  if (!obj || typeof obj !== 'object') throw new Error('文档必须是 JSON 对象（或对象数组）');
  return obj;
}

async function saveDocument() {
  if (busy) return;
  const ctx = connCtx();
  if (!ctx) return;
  if (!canWrite('写入文档')) return;
  let parsed;
  try {
    parsed = parseEditorJson();
  } catch (e) {
    setDocError(e.message);
    const ta = $('#docJsonInput');
    if (ta) { ta.classList.add('invalid'); ta.focus(); }
    return;
  }
  setDocError('');
  const isBatchInsert = mode === 'insert' && Array.isArray(parsed);
  const detailLines = [];
  if (mode === 'insert') {
    if (isBatchInsert) {
      detailLines.push(`批量插入 ${parsed.length} 条文档`);
      detailLines.push(`首条字段：${Object.keys(parsed[0] || {}).slice(0, 12).join(', ') || '(空对象)'}`);
    } else {
      detailLines.push('新增 1 条文档');
      detailLines.push(`字段：${Object.keys(parsed).slice(0, 12).join(', ') || '(空对象)'}`);
    }
  } else {
    detailLines.push('整体替换该文档（保留 _id，其余字段以编辑内容为准）');
    detailLines.push(`_id: ${editingId}`);
  }
  const saveBtn = $('#btnDocSave');
  const origText = saveBtn ? saveBtn.textContent : '';
  setDocBusy(true);
  if (saveBtn) saveBtn.textContent = '待确认…';
  try {
    const ok = await requestWriteConfirm({
      op: mode === 'insert' ? 'insert' : 'replace',
      database: ctx.database,
      collection: ctx.collection,
      detailLines,
      requireCollectionName: isBatchInsert,
    });
    if (!ok) return;
    if (!canWrite('写入文档')) return;
    let payload;
    if (mode === 'insert') {
      payload = Array.isArray(parsed)
        ? Object.assign({ op: 'insert', documents: parsed }, ctx)
        : Object.assign({ op: 'insert', document: parsed }, ctx);
    } else {
      if (Array.isArray(parsed)) {
        setDocError('编辑文档时只能提交单个 JSON 对象');
        return;
      }
      payload = Object.assign({ op: 'replace', id: editingId, document: parsed }, ctx);
    }
    payload.write_mode = getWriteMode();
    if (saveBtn) saveBtn.textContent = '保存中…';
    const res = await safePost(payload);
    if (!res || !res.ok) {
      const msg = String((res && res.message) || '保存失败');
      setDocError(msg);
      toast('保存失败：' + msg.split('\n')[0]);
      return;
    }
    if (mode === 'insert') {
      const n = res.inserted_count != null ? res.inserted_count : 1;
      toast(`已新增 ${n} 条文档`);
      closeDocModal();
      bus.emit('docs-mutated', { op: 'insert', count: n });
    } else {
      toast('文档已更新');
      closeDocModal();
      closeDrawer();
      bus.emit('docs-mutated', { op: 'replace', id: editingId });
    }
  } finally {
    busy = false;
    if (saveBtn && saveBtn.isConnected) saveBtn.textContent = origText;
    ['#btnDocSave', '#btnDocDelete', '#btnDocModalClose', '#btnDocCancel'].forEach((id) => {
      const el = $(id);
      if (el) el.disabled = false;
    });
    if (mode === 'insert') {
      const del = $('#btnDocDelete');
      if (del) del.style.display = 'none';
    }
  }
}

async function deleteDocument(idJson, fromModal) {
  if (deleting) return;
  const ctx = connCtx();
  if (!ctx) return;
  if (!canWrite('删除文档')) return;
  const id = idJson || editingId || state.lastIdJson;
  if (!id) {
    toast('当前文档缺少 _id，无法删除');
    return;
  }
  deleting = true;
  const delBtn = fromModal ? $('#btnDocDelete') : null;
  const origDelText = delBtn ? delBtn.textContent : '';
  if (delBtn) { delBtn.disabled = true; delBtn.textContent = '待确认…'; }
  let res = null;
  let sent = false;
  try {
    const ok = await requestWriteConfirm({
      op: 'delete',
      database: ctx.database,
      collection: ctx.collection,
      detailLines: ['永久删除该文档，此操作不可撤销', `_id: ${id}`],
      requireCollectionName: true,
    });
    if (!ok) return;
    if (!canWrite('删除文档')) return;
    if (delBtn) delBtn.textContent = '删除中…';
    sent = true;
    res = await safePost(Object.assign({ op: 'delete', ids: [id] }, ctx, { write_mode: getWriteMode() }));
    if (!res || !res.ok) {
      const msg = String((res && res.message) || '删除失败');
      if (fromModal) setDocError(msg);
      toast('删除失败：' + msg.split('\n')[0]);
      return;
    }
    const n = res.deleted_count != null ? res.deleted_count : 1;
    toast(n ? '文档已删除' : '文档不存在或已被删除');
    if (fromModal) closeDocModal();
    closeDrawer();
    bus.emit('docs-mutated', { op: 'delete', id });
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    if (fromModal) setDocError(msg);
    if (sent) toast('删除失败：' + msg.split('\n')[0]);
  } finally {
    deleting = false;
    if (delBtn) { delBtn.disabled = false; delBtn.textContent = origDelText; }
  }
}

export function initDocEditor() {
  const modal = $('#docModal');
  if (!modal) return;
  const saveBtn = $('#btnDocSave');
  const delBtn = $('#btnDocDelete');
  const closeBtn = $('#btnDocModalClose');
  const cancelBtn = $('#btnDocCancel');
  const textarea = $('#docJsonInput');

  if (saveBtn) saveBtn.addEventListener('click', () => { saveDocument(); });
  if (delBtn) {
    delBtn.addEventListener('click', () => {
      if (mode === 'edit') deleteDocument(editingId, true);
    });
  }
  if (closeBtn) closeBtn.addEventListener('click', closeDocModal);
  if (cancelBtn) cancelBtn.addEventListener('click', closeDocModal);
  modal.addEventListener('mousedown', (e) => {
    if (e.target === modal) closeDocModal();
  });
  if (textarea) {
    textarea.addEventListener('input', () => {
      textarea.classList.remove('invalid');
      setDocError('');
    });
    textarea.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        saveDocument();
      }
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('open')) {
      e.stopPropagation();
      closeDocModal();
    }
  });

  bus.on('doc-insert-request', () => openInsertModal());
  bus.on('doc-edit-request', (payload) => {
    openEditModal(payload || {}).catch((e) => {
      setDocError('读取文档失败：' + (e && e.message ? e.message : e));
    });
  });
  bus.on('doc-delete-request', (payload) => {
    deleteDocument(payload && payload.id, false).catch((e) => {
      toast('删除失败：' + (e && e.message ? e.message : e));
    });
  });
}