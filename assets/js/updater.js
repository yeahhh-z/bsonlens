// 关于与更新: 展示当前版本, 检查 GitHub Releases, 下载并校验安装包, 确认后静默安装并重启

import { $, toast } from './utils.js';
import { getJson, postJson } from './api.js';
import { askConfirm } from './confirm.js';

const AUTO_CHECK_KEY = 'mqs_update_auto_check';
const ACTIVE_STATES = ['downloading', 'verifying', 'installing'];

let bound = false;
let info = null;
let lastCheck = null;
let download = emptyDownload();
let checking = false;
let actionBusy = false;
let pollTimer = null;
let notifiedVersion = '';

function emptyDownload() {
  return { state: 'idle', version: '', bytes: 0, total: 0, percent: 0, message: '', error: '' };
}

function normalizeDownload(raw) {
  const base = emptyDownload();
  if (!raw || typeof raw !== 'object') return base;
  return {
    state: String(raw.state || 'idle'),
    version: String(raw.version || ''),
    bytes: Number(raw.bytes || 0),
    total: Number(raw.total || 0),
    percent: Number(raw.percent || 0),
    message: String(raw.message || ''),
    error: String(raw.error || ''),
  };
}

function autoCheckEnabled() {
  try {
    return localStorage.getItem(AUTO_CHECK_KEY) !== '0';
  } catch (e) {
    return true;
  }
}

function setAutoCheckEnabled(enabled) {
  try {
    localStorage.setItem(AUTO_CHECK_KEY, enabled ? '1' : '0');
  } catch (e) { /* ignore */ }
}

function fmtMB(bytes) {
  return (Math.max(0, Number(bytes) || 0) / (1024 * 1024)).toFixed(1);
}

function currentInstall() {
  return (info && info.install) || (lastCheck && lastCheck.install) || null;
}

function currentVersion() {
  return (info && info.current_version) || (lastCheck && lastCheck.current_version) || '';
}

function setStatus(text, kind) {
  const el = $('#updateStatus');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'update-status' + (kind ? ' ' + kind : '');
}

function renderInstallInfo() {
  const verEl = $('#updateCurrentVersion');
  if (verEl) {
    const ver = currentVersion();
    verEl.textContent = ver ? 'v' + ver : 'v—';
  }
  const modeEl = $('#updateInstallMode');
  if (modeEl) {
    const inst = currentInstall();
    modeEl.textContent = inst && inst.mode_label ? inst.mode_label : '';
  }
}

function syncUpdateBadge() {
  const btn = $('#btnSettings');
  if (!btn) return;
  const has = !!(lastCheck && lastCheck.ok && lastCheck.has_update);
  btn.classList.toggle('has-update', has);
  btn.title = has
    ? `设置与更新（发现新版本 v${lastCheck.release.version}）`
    : '设置：外观模式 / 主题色 / 界面字体 / 动效 / 预设模板 / 关于与更新';
}

function renderProgress(targetVersion) {
  const box = $('#updateProgress');
  const fill = $('#updateProgressFill');
  const text = $('#updateProgressText');
  if (!box || !fill || !text) return;
  const sameVersion = download.version && download.version === targetVersion;
  if (!sameVersion || download.state === 'idle') {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const pct = Math.max(0, Math.min(100, Number(download.percent) || 0));
  fill.style.width = pct + '%';
  box.classList.toggle('error', download.state === 'error');
  box.classList.toggle('ready', download.state === 'ready' || download.state === 'installing');
  if (download.state === 'downloading') {
    const total = download.total ? ` / ${fmtMB(download.total)} MB` : '';
    text.textContent = `正在下载 ${download.filename || '安装包'}：${fmtMB(download.bytes)}${total}（${pct.toFixed(1)}%）`;
  } else if (download.state === 'verifying') {
    text.textContent = download.message || '正在校验安装包 SHA-256…';
  } else if (download.state === 'ready') {
    text.textContent = `${download.message || '安装包已下载并通过 SHA-256 校验'}（${fmtMB(download.total)} MB）`;
  } else if (download.state === 'installing') {
    text.textContent = download.message || '正在启动安装程序…';
  } else if (download.state === 'error') {
    fill.style.width = '0%';
    text.textContent = download.error || download.message || '下载更新失败';
  }
}

function render() {
  renderInstallInfo();
  syncUpdateBadge();

  const checkBtn = $('#btnUpdateCheck');
  if (checkBtn) {
    checkBtn.disabled = checking;
    checkBtn.textContent = checking ? '检查中…' : '检查更新';
  }
  const autoCb = $('#updateAutoCheck');
  if (autoCb) autoCb.checked = autoCheckEnabled();

  const notesEl = $('#updateNotes');
  const actionRow = $('#updateActionRow');
  const primaryBtn = $('#btnUpdatePrimary');
  const actionHint = $('#updateActionHint');
  const progressBox = $('#updateProgress');
  if (notesEl) {
    notesEl.hidden = true;
    notesEl.textContent = '';
  }
  if (actionRow) actionRow.hidden = true;
  if (primaryBtn) {
    primaryBtn.hidden = true;
    primaryBtn.disabled = false;
    primaryBtn.textContent = '下载并安装更新';
  }
  if (actionHint) {
    actionHint.textContent = '';
    actionHint.className = 'modal-hint update-action-hint';
  }
  if (progressBox) progressBox.hidden = true;

  if (checking) {
    setStatus('正在检查更新…', 'checking');
    return;
  }
  if (!lastCheck) {
    setStatus('点击「检查更新」查看 GitHub Releases 是否有新版本。', 'muted');
    return;
  }
  if (!lastCheck.ok) {
    setStatus(lastCheck.message || '检查更新失败，请稍后重试或打开 Releases 页面手动下载。', 'error');
    return;
  }
  if (!lastCheck.has_update) {
    const ver = lastCheck.latest_version || currentVersion();
    setStatus(`当前已是最新版本（v${ver || '—'}）。`, 'ok');
    return;
  }

  const rel = lastCheck.release || {};
  const version = rel.version || '';
  const inst = currentInstall();
  const autoInstall = !!(inst && inst.auto_install_supported);
  setStatus(`发现新版本 v${version}（当前 v${currentVersion() || '—'}）`, 'available');

  if (notesEl) {
    const notes = String(rel.notes || '').trim();
    notesEl.hidden = false;
    notesEl.textContent = notes ? notes : '该版本未提供更新说明。';
  }

  renderProgress(version);
  if (!actionRow) return;
  actionRow.hidden = false;
  if (actionHint) {
    actionHint.className = 'modal-hint update-action-hint';
  }

  if (!autoInstall) {
    if (actionHint) {
      actionHint.textContent = (inst && inst.reason ? inst.reason + ' ' : '') + '请点击上方「Releases 页面」手动下载。';
    }
    return;
  }

  if (!primaryBtn) return;
  primaryBtn.hidden = false;
  const sameVersion = download.version === version;
  const state = sameVersion ? download.state : 'idle';
  if (state === 'downloading' || state === 'verifying') {
    primaryBtn.disabled = true;
    primaryBtn.textContent = state === 'verifying' ? '校验中…' : `下载中 ${(Number(download.percent) || 0).toFixed(0)}%`;
    if (actionHint) actionHint.textContent = '下载过程不会阻塞其他功能，完成后请点击「立即安装并重启」。';
  } else if (state === 'ready') {
    primaryBtn.disabled = !!actionBusy;
    primaryBtn.textContent = actionBusy ? '处理中…' : '立即安装并重启';
    if (actionHint) {
      actionHint.textContent = inst.mode === 'installed-all' && inst.reason
        ? inst.reason
        : '安装包已通过 SHA-256 校验；安装过程会保留连接配置与本地设置。';
    }
  } else if (state === 'installing') {
    primaryBtn.disabled = true;
    primaryBtn.textContent = '正在启动安装…';
    if (actionHint) actionHint.textContent = 'BsonLens 即将退出，安装完成后会自动重新启动。';
  } else if (state === 'error') {
    primaryBtn.disabled = !!actionBusy;
    primaryBtn.textContent = '重试下载';
    if (actionHint) {
      actionHint.textContent = download.error || '下载失败，请重试。';
      actionHint.className = 'modal-hint update-action-hint error';
    }
  } else {
    primaryBtn.disabled = !!actionBusy;
    primaryBtn.textContent = actionBusy ? '准备下载…' : '下载并安装更新';
    if (actionHint) {
      actionHint.textContent = inst.mode === 'installed-all' && inst.reason
        ? inst.reason
        : '从 GitHub 官方 Release 下载安装包，校验 SHA-256 后由你确认安装，不会自动覆盖运行中的程序。';
    }
  }
}

function stopPolling() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

async function pollDownloadStatus() {
  stopPolling();
  const res = await getJson('/api/update/status');
  if (res && res.ok) {
    if (res.install) {
      info = info || {};
      info.install = res.install;
    }
    if (res.download) download = normalizeDownload(res.download);
    render();
    if (ACTIVE_STATES.includes(download.state)) {
      pollTimer = setTimeout(pollDownloadStatus, 500);
    }
  } else if (ACTIVE_STATES.includes(download.state)) {
    pollTimer = setTimeout(pollDownloadStatus, 1500);
  }
}

function ensurePolling() {
  if (ACTIVE_STATES.includes(download.state) && !pollTimer) {
    pollDownloadStatus();
  } else if (!ACTIVE_STATES.includes(download.state)) {
    stopPolling();
  }
}

async function openReleasePage(version) {
  const ver = version || (lastCheck && lastCheck.ok && lastCheck.has_update && lastCheck.release ? lastCheck.release.version : '');
  const res = await postJson('/api/update/open-release', { version: ver });
  if (res && res.ok) toast(res.message || '已打开下载页面');
  else toast((res && res.message) || '打开下载页面失败，请手动访问 GitHub Releases 页面');
}

async function startDownload(version) {
  if (actionBusy || !version) return;
  actionBusy = true;
  render();
  const res = await postJson('/api/update/download', { version });
  actionBusy = false;
  if (res && res.ok) {
    if (res.download) download = normalizeDownload(res.download);
    else download = { ...emptyDownload(), state: 'downloading', version };
    render();
    ensurePolling();
  } else {
    const msg = (res && res.message) || '启动下载失败';
    toast(msg);
    download = { ...emptyDownload(), state: 'error', version, error: msg };
    render();
  }
}

function closeForUpdate() {
  const api = window.pywebview && window.pywebview.api;
  if (api && typeof api.close_for_update === 'function') {
    setTimeout(() => {
      try {
        Promise.resolve(api.close_for_update()).catch(() => {});
      } catch (e) { /* ignore */ }
    }, 450);
  } else {
    setTimeout(() => {
      setStatus('安装程序已启动，请手动关闭并重新打开 BsonLens。', 'ok');
    }, 700);
  }
}

async function installNow(version) {
  if (actionBusy || !version) return;
  const inst = currentInstall();
  const uacTip = inst && inst.mode === 'installed-all'
    ? '当前为所有用户安装，Windows 可能弹出管理员权限（UAC）确认，请选择“是”。\n\n'
    : '';
  const ok = await askConfirm({
    title: `安装更新 v${version}`,
    message: `即将退出 BsonLens 并安装 v${version}。\n\n${uacTip}安装完成后应用会自动重新启动，连接配置与本地设置会保留。\n\n是否继续？`,
    confirmText: '立即安装并重启',
    cancelText: '取消',
    danger: false,
  });
  if (!ok) return;
  actionBusy = true;
  render();
  const res = await postJson('/api/update/install', { version });
  actionBusy = false;
  if (res && res.ok) {
    download = {
      ...download,
      state: 'installing',
      version,
      message: res.message || '正在启动安装程序，应用即将退出并自动重启…',
      error: '',
    };
    render();
    toast('安装程序即将启动，BsonLens 将退出并自动重启');
    closeForUpdate();
  } else {
    const msg = (res && res.message) || '启动安装程序失败';
    toast(msg);
    if (download.version === version || download.state === 'ready') {
      download = { ...download, state: 'error', version, error: msg };
    }
    render();
  }
}

function onPrimaryClick() {
  const rel = lastCheck && lastCheck.ok && lastCheck.has_update ? lastCheck.release : null;
  if (!rel || actionBusy) return;
  const inst = currentInstall();
  if (!inst || !inst.auto_install_supported) {
    openReleasePage(rel.version);
    return;
  }
  const version = rel.version;
  if (download.version === version && download.state === 'ready') {
    installNow(version);
  } else if (download.version === version && ACTIVE_STATES.includes(download.state)) {
    return;
  } else {
    startDownload(version);
  }
}

async function checkForUpdates(force, opts = {}) {
  if (checking) return;
  checking = true;
  render();
  let res = null;
  try {
    res = await getJson('/api/update/check?force=' + (force ? '1' : '0'));
  } catch (e) {
    res = { ok: false, message: '检查更新失败：' + (e && e.message ? e.message : String(e)) };
  }
  checking = false;
  if (!res || typeof res !== 'object') res = { ok: false, message: '检查更新失败：服务端返回异常' };
  lastCheck = res;
  if (res.install) {
    info = info || {};
    info.install = res.install;
    info.current_version = res.current_version || info.current_version;
  }
  render();
  const hasUpdate = !!(res.ok && res.has_update && res.release);
  if (hasUpdate && opts.auto && notifiedVersion !== res.release.version) {
    notifiedVersion = res.release.version;
    toast(`发现新版本 v${res.release.version}，可在「设置 → 关于与更新」中查看`);
  }
  if (hasUpdate) {
    const status = await getJson('/api/update/status');
    if (status && status.ok && status.download) {
      download = normalizeDownload(status.download);
      render();
      ensurePolling();
    }
  }
}

export function openUpdaterPanel() {
  const autoCb = $('#updateAutoCheck');
  if (autoCb) autoCb.checked = autoCheckEnabled();
  renderInstallInfo();
  render();
  getJson('/api/update/info').then((res) => {
    if (!res || !res.ok) {
      if (!info) setStatus(res && res.message ? res.message : '无法读取版本信息', 'error');
      return;
    }
    info = res;
    if (res.download) download = normalizeDownload(res.download);
    if (!lastCheck && res.last_check) lastCheck = res.last_check;
    render();
    ensurePolling();
  }).catch(() => {
    if (!info) setStatus('无法读取版本信息，请确认本地服务已启动。', 'error');
  });
}

export function initUpdater() {
  if (bound) return;
  bound = true;

  const autoCb = $('#updateAutoCheck');
  if (autoCb) {
    autoCb.checked = autoCheckEnabled();
    autoCb.addEventListener('change', () => {
      setAutoCheckEnabled(autoCb.checked);
      toast(autoCb.checked ? '已开启启动时后台检查更新' : '已关闭启动时自动检查更新（仍可手动检查）');
    });
  }
  const checkBtn = $('#btnUpdateCheck');
  if (checkBtn) checkBtn.addEventListener('click', () => checkForUpdates(true));
  const releaseBtn = $('#btnUpdateReleasePage');
  if (releaseBtn) releaseBtn.addEventListener('click', () => openReleasePage());
  const primaryBtn = $('#btnUpdatePrimary');
  if (primaryBtn) primaryBtn.addEventListener('click', onPrimaryClick);

  setTimeout(() => {
    if (autoCheckEnabled()) checkForUpdates(false, { auto: true });
  }, 1200);
}