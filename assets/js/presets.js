// 预设模板存储: 全局共享 (跨连接/集合), 绑定字段
// 主页预设下拉只展示“当前集合采样字段中包含绑定字段”的模板

import { OPS, VALUE_TYPES } from './constants.js';

const STORAGE_KEY = 'mqs_presets_v1';

export const DEFAULT_PRESETS = [];

let memo = null;

export function makePresetId() {
  return 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

export function opLabel(v) {
  const o = OPS.find((x) => x.v === v);
  return o ? o.l : String(v || '');
}

export function valueTypeLabel(v) {
  const t = VALUE_TYPES.find((x) => x.v === v);
  return t ? t.l : '自动';
}

export function presetLabel(p) {
  if (!p) return '';
  const name = String(p.name || '').trim();
  if (name) return name;
  const val = p.op === 'exists' ? (p.value === 'false' ? '不存在' : '存在') : String(p.value == null ? '' : p.value);
  return `${p.field} ${opLabel(p.op)} ${val}`.trim();
}

function normalizePreset(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const field = String(raw.field || '').trim();
  if (!field) return null;
  const op = OPS.some((o) => o.v === raw.op) ? raw.op : 'eq';
  const valueType = VALUE_TYPES.some((t) => t.v === raw.valueType) ? raw.valueType : 'auto';
  let value = raw.value == null ? '' : String(raw.value);
  if (op === 'exists') value = value === 'false' ? 'false' : 'true';
  return {
    id: String(raw.id || '').trim() || makePresetId(),
    name: String(raw.name || '').trim(),
    field,
    op,
    value,
    valueType: op === 'exists' ? 'auto' : valueType,
  };
}

function defaultsCopy() {
  return DEFAULT_PRESETS.map((p) => ({ ...p }));
}

export function loadPresets() {
  if (memo) return memo.map((p) => ({ ...p }));
  let list;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) {
      list = defaultsCopy();
    } else {
      const arr = JSON.parse(raw);
      list = Array.isArray(arr) ? arr.map(normalizePreset).filter(Boolean) : defaultsCopy();
    }
  } catch (e) {
    list = defaultsCopy();
  }
  memo = list;
  return list.map((p) => ({ ...p }));
}

export function savePresets(list) {
  const norm = (Array.isArray(list) ? list : []).map(normalizePreset).filter(Boolean);
  memo = norm;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(norm));
  } catch (e) { /* ignore */ }
  return norm.map((p) => ({ ...p }));
}

export function resetPresets() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (e) { /* ignore */ }
  memo = null;
  return loadPresets();
}