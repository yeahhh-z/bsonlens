// 设置面板: 外观模式 / 主题色 / 界面字体 / 自定义预设模板
// 主题色与字体立即生效并持久化; 预设模板绑定字段, 跨连接/集合共享

import { $, $$, esc, toast, bus } from './utils.js';
import { state } from './store.js';
import { THEMES, OPS, VALUE_TYPES } from './constants.js';
import {
  applyTheme, applyAccent, applyFont,
  getStoredAccent, getStoredFont, normalizeHex,
  ACCENT_PRESETS, FONT_OPTIONS,
} from './theme.js';
import {
  loadPresets, savePresets, resetPresets, DEFAULT_PRESETS,
  presetLabel, opLabel, valueTypeLabel, makePresetId,
} from './presets.js';
import { getFxSettings, saveFxSettings, fxPreview, fxThemePulse } from './effects.js';
import { initUpdater, openUpdaterPanel } from './updater.js';
import {
  getHistoryLimit, setHistoryLimit, syncHistoryLimitUi,
  MIN_HISTORY_LIMIT, MAX_HISTORY_LIMIT,
} from './history.js';
import { askConfirm } from './confirm.js';
import {
  getTimeoutSettings, setTimeoutSettings, validateTimeoutSeconds, formatTimeoutSec, timeoutSummary,
  DEFAULT_QUERY_TIMEOUT_SEC, DEFAULT_PIPELINE_TIMEOUT_SEC,
} from './querytimeout.js';

let bound = false;
const FX_MODE_LABEL = { off: '无特效', light: '轻量', standard: '标准', vivid: '炫彩' };
const FX_STYLE_LABEL = { auto: '自动', confetti: '彩带', burst: '爆炸粒子', ripple: '水波纹', sparkle: '星光', data: '数据字符', overdrive: '过载 · 边界流光' };

function syncFxUI() {
  const s = getFxSettings();
  const modeSel = $('#fxMode');
  const styleSel = $('#fxStyle');
  const intensity = $('#fxIntensity');
  const intensityNow = $('#fxIntensityNow');
  const follow = $('#fxFollowReduced');
  const quality = $('#fxQuality');
  const frameMode = $('#fxFrameMode');
  const splashVariant = $('#fxSplashVariant');
  const hover = $('#fxHover');
  const haptics = $('#fxHaptics');
  const now = $('#fxNow');
  if (modeSel) modeSel.value = s.mode;
  if (styleSel) styleSel.value = s.style;
  if (intensity) intensity.value = String(s.intensity);
  if (intensityNow) intensityNow.textContent = s.intensity + '%';
  if (follow) follow.checked = !!s.followReducedMotion;
  if (quality) quality.value = s.quality || 'auto';
  if (frameMode) frameMode.value = s.frameMode || 'native';
  if (splashVariant) splashVariant.value = s.splashVariant || 'cryo';
  if (hover) hover.checked = s.hoverEnabled === true;
  if (haptics) haptics.checked = !!s.hapticsEnabled;
  if (now) {
    if (s.mode === 'off') {
      now.textContent = '当前：无特效';
    } else {
      now.textContent = `当前：${FX_MODE_LABEL[s.mode] || s.mode} · ${FX_STYLE_LABEL[s.style] || s.style} · 强度 ${s.intensity}%`;
    }
  }
}

function applyFxFromUI() {
  saveFxSettings({
    mode: ($('#fxMode') || {}).value || 'standard',
    style: ($('#fxStyle') || {}).value || 'auto',
    intensity: Number(($('#fxIntensity') || {}).value || 60),
    followReducedMotion: !!($('#fxFollowReduced') || {}).checked,
    quality: ($('#fxQuality') || {}).value || 'auto',
    frameMode: ($('#fxFrameMode') || {}).value || 'native',
    hoverEnabled: !!($('#fxHover') || {}).checked,
    hapticsEnabled: !!($('#fxHaptics') || {}).checked,
    splashVariant: ($('#fxSplashVariant') || {}).value || 'cryo',
  });
  syncFxUI();
}

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') || 'dark';
}

function fillPresetSelects() {
  const opSel = $('#presetOp');
  if (opSel) {
    opSel.innerHTML = OPS.map((o) => `<option value="${esc(o.v)}">${esc(o.l)}</option>`).join('');
    opSel.value = 'eq';
  }
  const vtSel = $('#presetValueType');
  if (vtSel) {
    vtSel.innerHTML = VALUE_TYPES.map((t) => `<option value="${esc(t.v)}">${esc(t.l)}</option>`).join('');
    vtSel.value = 'auto';
  }
}

function syncAppearanceUI() {
  const theme = currentTheme();
  $$('#settingsModeBtns .mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeMode === theme);
  });
  const now = $('#settingsModeNow');
  if (now) {
    const t = THEMES.find((x) => x.v === theme);
    now.textContent = t ? `当前：${t.l}` : '';
  }
  const accent = getStoredAccent();
  $$('#accentSwatches .accent-swatch').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.color === accent);
  });
  const picker = $('#accentPicker');
  const hexInput = $('#accentHex');
  const accentNow = $('#accentNow');
  if (accent) {
    if (picker) picker.value = accent;
    if (hexInput) hexInput.value = accent;
    if (accentNow) accentNow.textContent = `当前：${accent}`;
  } else {
    if (picker) picker.value = '#4c9aff';
    if (hexInput) hexInput.value = '';
    if (accentNow) accentNow.textContent = '当前：跟随默认主题色';
  }
}

function syncFontUI() {
  const sel = $('#fontSelect');
  const row = $('#fontCustomRow');
  const input = $('#fontCustomInput');
  if (!sel || !row || !input) return;
  const stored = getStoredFont();
  if (!stored) {
    sel.value = '';
    row.hidden = true;
    input.value = '';
  } else if (FONT_OPTIONS.some((o) => o.v === stored)) {
    sel.value = stored;
    row.hidden = true;
    input.value = '';
  } else {
    sel.value = '__custom__';
    row.hidden = false;
    input.value = stored;
  }
}

function updatePresetFieldHint() {
  const list = $('#presetFieldList');
  const hint = $('#presetFieldHint');
  const names = (state.fieldDefs || []).map((f) => f.name);
  if (list) {
    list.innerHTML = names.map((n) => `<option value="${esc(n)}"></option>`).join('');
  }
  if (hint) {
    hint.textContent = names.length
      ? `当前集合可用字段：${names.join('、')}。可从输入框下拉选择，也可填写其他连接的字段名；切换连接/集合后若包含该字段，模板会自动出现在主页预设下拉中。`
      : '当前尚未登录或未采样字段，可直接输入字段名；模板保存在本机，切换到包含该字段的连接/集合后会自动出现在主页预设下拉中。';
  }
}

function renderPresetList() {
  const box = $('#presetList');
  if (!box) return;
  const presets = loadPresets();
  if (!presets.length) {
    box.innerHTML = '<div class="preset-empty">暂无预设模板，点击「＋ 新增预设」创建一条。</div>';
    return;
  }
  const names = new Set((state.fieldDefs || []).map((f) => f.name));
  box.innerHTML = presets.map((p) => {
    const valTxt = p.op === 'exists'
      ? (p.value === 'false' ? '不存在' : '存在')
      : (p.value || '（空）');
    const bindTxt = `字段 ${p.field} · ${opLabel(p.op)} · ${valTxt} · 类型 ${valueTypeLabel(p.valueType)}`;
    const avail = names.has(p.field);
    return `<div class="preset-row" data-id="${esc(p.id)}">
      <div class="preset-row-main">
        <div class="preset-row-name" title="${esc(presetLabel(p))}">${esc(presetLabel(p))}</div>
        <div class="preset-row-bind">${esc(bindTxt)}${avail ? '' : ' · <span class="preset-unavail">当前集合无此字段</span>'}</div>
      </div>
      <div class="preset-row-actions">
        <button class="btn slim" type="button" data-act="preset-edit" data-id="${esc(p.id)}">编辑</button>
        <button class="btn slim danger" type="button" data-act="preset-del" data-id="${esc(p.id)}">删除</button>
      </div>
    </div>`;
  }).join('');
}

function setPresetOpPlaceholder() {
  const opSel = $('#presetOp');
  const valInput = $('#presetValue');
  const vtSel = $('#presetValueType');
  if (!opSel || !valInput) return;
  const op = opSel.value || 'eq';
  if (op === 'exists') {
    valInput.placeholder = 'true（存在）/ false（不存在）';
    if (!valInput.value) valInput.value = 'true';
    if (vtSel) vtSel.disabled = true;
  } else {
    valInput.placeholder = op === 'contains' ? '要包含的文本' : '例如关键字或数值';
    if (vtSel) vtSel.disabled = false;
  }
}

function resetPresetForm() {
  $('#presetEditId').value = '';
  $('#presetName').value = '';
  $('#presetField').value = '';
  const opSel = $('#presetOp');
  if (opSel) opSel.value = 'eq';
  $('#presetValue').value = '';
  const vtSel = $('#presetValueType');
  if (vtSel) {
    vtSel.disabled = false;
    vtSel.value = 'auto';
  }
  $('#presetEditorTitle').textContent = '新增预设模板';
  $('#btnPresetSave').textContent = '保存预设';
  $('#btnPresetCancelEdit').hidden = true;
  setPresetOpPlaceholder();
}

function fillPresetForm(p) {
  $('#presetEditId').value = p.id;
  $('#presetName').value = p.name || '';
  $('#presetField').value = p.field || '';
  $('#presetOp').value = OPS.some((o) => o.v === p.op) ? p.op : 'eq';
  $('#presetValue').value = p.value == null ? '' : String(p.value);
  $('#presetValueType').value = VALUE_TYPES.some((t) => t.v === p.valueType) ? p.valueType : 'auto';
  $('#presetEditorTitle').textContent = '编辑预设模板';
  $('#btnPresetSave').textContent = '更新预设';
  $('#btnPresetCancelEdit').hidden = false;
  setPresetOpPlaceholder();
  $('#presetEditor').scrollIntoView({ block: 'nearest' });
}

function savePresetForm() {
  const id = ($('#presetEditId').value || '').trim();
  const name = ($('#presetName').value || '').trim();
  const field = ($('#presetField').value || '').trim();
  const op = $('#presetOp').value || 'eq';
  let value = ($('#presetValue').value || '').trim();
  const valueType = op === 'exists' ? 'auto' : ($('#presetValueType').value || 'auto');
  if (!field) {
    toast('请填写模板绑定的字段名');
    $('#presetField').focus();
    return;
  }
  if (/[\s$]/.test(field)) {
    toast('字段名不能包含空格或 $ 符号');
    $('#presetField').focus();
    return;
  }
  if (op === 'exists') {
    value = value === 'false' ? 'false' : 'true';
  } else if (!value) {
    toast('请填写筛选值');
    $('#presetValue').focus();
    return;
  }
  let list = loadPresets();
  if (id) {
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) {
      toast('该预设模板已不存在，请重新编辑');
      resetPresetForm();
      renderPresetList();
      return;
    }
    list[idx] = { id, name, field, op, value, valueType };
  } else {
    list.push({ id: makePresetId(), name, field, op, value, valueType });
  }
  list = savePresets(list);
  resetPresetForm();
  renderPresetList();
  bus.emit('presets-change');
  toast(id ? '预设模板已更新' : '预设模板已新增');
}

function applyHistoryLimitFromUI() {
  const input = $('#historyLimitInput');
  if (!input) return;
  const raw = String(input.value == null ? '' : input.value).trim();
  if (raw === '' || !Number.isFinite(Number(raw))) {
    toast(`请输入 ${MIN_HISTORY_LIMIT}–${MAX_HISTORY_LIMIT} 之间的整数`);
    input.value = String(getHistoryLimit());
    return;
  }
  const res = setHistoryLimit(raw);
  input.value = String(res.limit);
  syncHistoryLimitUi();
  toast(res.removed > 0
    ? `已设置上限为 ${res.limit} 条，清理了 ${res.removed} 条旧记录`
    : `已设置查询历史上限为 ${res.limit} 条`);
}

function syncTimeoutUI() {
  const s = getTimeoutSettings();
  const qInput = $('#queryTimeoutInput');
  const qChk = $('#queryTimeoutUnlimited');
  const pInput = $('#pipelineTimeoutInput');
  const pChk = $('#pipelineTimeoutUnlimited');
  const now = $('#queryTimeoutNow');
  if (qInput) {
    qInput.value = String(s.querySec === 0 ? DEFAULT_QUERY_TIMEOUT_SEC : s.querySec);
    qInput.disabled = s.querySec === 0;
  }
  if (qChk) qChk.checked = s.querySec === 0;
  if (pInput) {
    pInput.value = String(s.pipelineSec === 0 ? DEFAULT_PIPELINE_TIMEOUT_SEC : s.pipelineSec);
    pInput.disabled = s.pipelineSec === 0;
  }
  if (pChk) pChk.checked = s.pipelineSec === 0;
  if (now) now.textContent = `当前：${timeoutSummary(s)}`;
}

function readTimeoutField(inputSel, checkSel, label) {
  const chk = $(checkSel);
  if (chk && chk.checked) return { ok: true, value: 0 };
  const input = $(inputSel);
  const res = validateTimeoutSeconds(input ? input.value : '');
  if (!res.ok) return { ok: false, error: `${label}：${res.error}` };
  return res;
}

function applyTimeoutFromUI() {
  const q = readTimeoutField('#queryTimeoutInput', '#queryTimeoutUnlimited', '普通查询超时');
  if (!q.ok) {
    toast(q.error);
    const input = $('#queryTimeoutInput');
    if (input) input.focus();
    return;
  }
  const p = readTimeoutField('#pipelineTimeoutInput', '#pipelineTimeoutUnlimited', '聚合管道超时');
  if (!p.ok) {
    toast(p.error);
    const input = $('#pipelineTimeoutInput');
    if (input) input.focus();
    return;
  }
  const saved = setTimeoutSettings({ querySec: q.value, pipelineSec: p.value });
  syncTimeoutUI();
  toast(`已应用超时设置：普通查询 ${formatTimeoutSec(saved.querySec)} / 聚合管道 ${formatTimeoutSec(saved.pipelineSec)}`);
}

function openSettings() {
  const modal = $('#settingsModal');
  if (!modal) return;
  syncAppearanceUI();
  syncFontUI();
  syncFxUI();
  updatePresetFieldHint();
  renderPresetList();
  resetPresetForm();
  syncHistoryLimitUi();
  syncTimeoutUI();
  const limitInput = $('#historyLimitInput');
  if (limitInput) limitInput.value = String(getHistoryLimit());
  modal.classList.add('open');
  openUpdaterPanel();
}

function closeSettings() {
  const modal = $('#settingsModal');
  if (modal) modal.classList.remove('open');
}

export function initSettings() {
  if (bound) return;
  bound = true;
  const btn = $('#btnSettings');
  const modal = $('#settingsModal');
  if (!modal) return;

  fillPresetSelects();
  const swatches = $('#accentSwatches');
  if (swatches) {
    swatches.innerHTML = ACCENT_PRESETS.map((a) =>
      `<button type="button" class="accent-swatch" data-color="${esc(a.v)}" title="${esc(a.l)} ${esc(a.v)}" aria-label="${esc(a.l)}" style="background:${esc(a.v)}"></button>`
    ).join('');
  }
  const fontSel = $('#fontSelect');
  if (fontSel) {
    fontSel.innerHTML = FONT_OPTIONS.map((o) => `<option value="${esc(o.v)}">${esc(o.l)}</option>`).join('') +
      '<option value="__custom__">自定义字体…</option>';
  }

  if (btn) btn.addEventListener('click', openSettings);
  ['#btnSettingsClose', '#btnSettingsDone'].forEach((sel) => {
    const el = $(sel);
    if (el) el.addEventListener('click', closeSettings);
  });
  modal.addEventListener('mousedown', (e) => {
    if (e.target === modal) closeSettings();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('open')) {
      e.stopPropagation();
      closeSettings();
    }
  });

  // 明暗模式
  const modeBox = $('#settingsModeBtns');
  if (modeBox) {
    modeBox.addEventListener('click', (e) => {
      const b = e.target.closest('.mode-btn');
      if (!b || !b.dataset.themeMode) return;
      applyTheme(b.dataset.themeMode, true);
      syncAppearanceUI();
      fxThemePulse(b);
      toast(b.dataset.themeMode === 'dark' ? '已切换到黑夜模式' : '已切换到白天模式');
    });
  }

  // 主题色预设
  if (swatches) {
    swatches.addEventListener('click', (e) => {
      const b = e.target.closest('.accent-swatch');
      if (!b) return;
      const hex = normalizeHex(b.dataset.color);
      if (!hex) return;
      applyAccent(hex, true);
      syncAppearanceUI();
      fxThemePulse(b);
      const item = ACCENT_PRESETS.find((a) => a.v === hex);
      toast('已切换主题色：' + (item ? item.l : hex));
    });
  }
  const picker = $('#accentPicker');
  if (picker) {
    picker.addEventListener('input', () => {
      const hex = normalizeHex(picker.value);
      if (!hex) return;
      applyAccent(hex, false);
      const hexInput = $('#accentHex');
      if (hexInput) hexInput.value = hex;
      const accentNow = $('#accentNow');
      if (accentNow) accentNow.textContent = `当前：${hex}`;
    });
    picker.addEventListener('change', () => {
      applyAccent(picker.value, true);
      syncAppearanceUI();
      fxThemePulse(picker);
      toast('已应用自定义主题色');
    });
  }
  const applyHex = () => {
    const hexInput = $('#accentHex');
    const hex = normalizeHex(hexInput ? hexInput.value : '');
    if (!hex) {
      toast('请输入有效的十六进制颜色，例如 #4c9aff');
      if (hexInput) hexInput.focus();
      return;
    }
    applyAccent(hex, true);
    syncAppearanceUI();
    fxThemePulse(btnAccentApply);
    toast('已应用主题色：' + hex);
  };
  const btnAccentApply = $('#btnAccentApply');
  if (btnAccentApply) btnAccentApply.addEventListener('click', applyHex);
  const accentHex = $('#accentHex');
  if (accentHex) {
    accentHex.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyHex();
      }
    });
  }
  const btnAccentReset = $('#btnAccentReset');
  if (btnAccentReset) {
    btnAccentReset.addEventListener('click', () => {
      applyAccent('', true);
      syncAppearanceUI();
      fxThemePulse(btnAccentReset);
      toast('已恢复默认主题色');
    });
  }

  // 字体
  if (fontSel) {
    fontSel.addEventListener('change', () => {
      const row = $('#fontCustomRow');
      const val = fontSel.value || '';
      if (val === '__custom__') {
        if (row) row.hidden = false;
        const input = $('#fontCustomInput');
        if (input) input.focus();
        return;
      }
      if (row) row.hidden = true;
      applyFont(val, true);
      const item = FONT_OPTIONS.find((o) => o.v === val);
      toast('已切换界面字体：' + (item ? item.l : '系统默认'));
    });
  }
  const applyCustomFont = () => {
    const input = $('#fontCustomInput');
    const raw = input ? input.value : '';
    const applied = applyFont(raw, true);
    if (!applied) {
      toast('请输入自定义字体名称或 CSS font-family');
      if (input) input.focus();
      return;
    }
    syncFontUI();
    toast('已应用自定义字体');
  };
  const btnFontApply = $('#btnFontCustomApply');
  if (btnFontApply) btnFontApply.addEventListener('click', applyCustomFont);
  const fontInput = $('#fontCustomInput');
  if (fontInput) {
    fontInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyCustomFont();
      }
    });
  }

  // 动效与反馈
  const fxMode = $('#fxMode');
  const fxStyle = $('#fxStyle');
  const fxIntensity = $('#fxIntensity');
  const fxFollow = $('#fxFollowReduced');
  const fxQuality = $('#fxQuality');
  const fxFrameMode = $('#fxFrameMode');
  const fxSplashVariant = $('#fxSplashVariant');
  const fxHover = $('#fxHover');
  const fxHaptics = $('#fxHaptics');
  [fxMode, fxStyle, fxFollow, fxQuality, fxFrameMode, fxSplashVariant, fxHover, fxHaptics].forEach((el) => {
    if (el) el.addEventListener('change', applyFxFromUI);
  });
  if (fxIntensity) {
    fxIntensity.addEventListener('input', applyFxFromUI);
  }
  const btnFxPreview = $('#btnFxPreview');
  if (btnFxPreview) {
    btnFxPreview.addEventListener('click', () => {
      applyFxFromUI();
      const s = getFxSettings();
      if (s.mode === 'off') {
        toast('当前为「无特效」模式，可在上方切换为轻量/标准/炫彩后预览');
        return;
      }
      const rect = btnFxPreview.getBoundingClientRect();
      let played = false;
      try {
        played = fxPreview({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
      } catch (e) {
        played = false;
      }
      Promise.resolve(played).then((ok) => {
        if (!ok) toast('已按减少动态效果或当前模式跳过预览');
      }).catch(() => {
        toast('当前环境无法预览特效（WebGL2 不可用时会自动回退经典特效）');
      });
    });
  }

  // 查询历史与收藏保存数量
  const btnHistoryLimitSave = $('#btnHistoryLimitSave');
  if (btnHistoryLimitSave) btnHistoryLimitSave.addEventListener('click', applyHistoryLimitFromUI);
  const historyLimitInput = $('#historyLimitInput');
  if (historyLimitInput) {
    historyLimitInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyHistoryLimitFromUI();
      }
    });
  }

  // 查询超时
  const btnTimeoutSave = $('#btnTimeoutSave');
  if (btnTimeoutSave) btnTimeoutSave.addEventListener('click', applyTimeoutFromUI);
  ['#queryTimeoutInput', '#pipelineTimeoutInput'].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyTimeoutFromUI();
      }
    });
  });
  [['#queryTimeoutUnlimited', '#queryTimeoutInput'], ['#pipelineTimeoutUnlimited', '#pipelineTimeoutInput']].forEach(([chkSel, inputSel]) => {
    const chk = $(chkSel);
    const input = $(inputSel);
    if (!chk || !input) return;
    chk.addEventListener('change', () => {
      input.disabled = chk.checked;
      if (!chk.checked) {
        input.focus();
        input.select();
      }
    });
  });

  // 预设模板
  const presetList = $('#presetList');
  if (presetList) {
    presetList.addEventListener('click', async (e) => {
      const btnEl = e.target.closest('[data-act]');
      if (!btnEl) return;
      const id = btnEl.dataset.id;
      const list = loadPresets();
      const p = list.find((x) => x.id === id);
      if (!p) return;
      if (btnEl.dataset.act === 'preset-edit') {
        fillPresetForm(p);
      } else if (btnEl.dataset.act === 'preset-del') {
        const ok = await askConfirm({
          title: '删除预设模板',
          message: `确定删除预设模板「${presetLabel(p)}」？`,
          confirmText: '删除',
          cancelText: '取消',
          danger: true,
        });
        if (!ok) return;
        const next = savePresets(list.filter((x) => x.id !== id));
        if (($('#presetEditId').value || '') === id) resetPresetForm();
        renderPresetList();
        bus.emit('presets-change');
        toast('预设模板已删除' + (next.length ? '' : '（当前无预设模板）'));
      }
    });
  }
  const btnPresetAdd = $('#btnPresetAdd');
  if (btnPresetAdd) {
    btnPresetAdd.addEventListener('click', () => {
      resetPresetForm();
      $('#presetField').focus();
    });
  }
  const btnPresetCancel = $('#btnPresetCancelEdit');
  if (btnPresetCancel) btnPresetCancel.addEventListener('click', resetPresetForm);
  const btnPresetSave = $('#btnPresetSave');
  if (btnPresetSave) btnPresetSave.addEventListener('click', savePresetForm);
  const presetOp = $('#presetOp');
  if (presetOp) {
    presetOp.addEventListener('change', () => {
      if (presetOp.value === 'exists' && !$('#presetValue').value.trim()) $('#presetValue').value = 'true';
      setPresetOpPlaceholder();
    });
  }
  ['#presetName', '#presetField', '#presetValue'].forEach((sel) => {
    const el = $(sel);
    if (el) {
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          savePresetForm();
        }
      });
    }
  });
  const btnPresetReset = $('#btnPresetReset');
  if (btnPresetReset) {
    if (!DEFAULT_PRESETS.length) btnPresetReset.hidden = true;
    btnPresetReset.addEventListener('click', async () => {
      const ok = await askConfirm({
        title: '恢复默认预设模板',
        message: '恢复默认预设模板？\n你自定义的预设将被默认列表替换。',
        confirmText: '恢复默认',
        cancelText: '取消',
        danger: true,
      });
      if (!ok) return;
      resetPresets();
      resetPresetForm();
      renderPresetList();
      bus.emit('presets-change');
      toast('已恢复默认预设模板');
    });
  }

  bus.on('theme-change', () => {
    if (modal.classList.contains('open')) syncAppearanceUI();
  });
  bus.on('schema-change', () => {
    updatePresetFieldHint();
    if (modal.classList.contains('open')) renderPresetList();
  });
  initUpdater();
}